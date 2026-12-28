import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  calculateUsageCost,
  computeModelDefaults,
  deriveModelCapabilities,
  detectMediaKind,
  formatMicroMoney,
  getCalendarMonthWindow,
  getVendorPreset,
  normalizeModelDefaultMode,
  normalizeRegionForVendor,
  isNativeWebSearchVendor,
  listSortedNativeWebSearchCandidates,
  resolveNativeSearchModel,
  resolveEffectivePricing,
  resolveVendorBaseUrl,
  type NativeWebSearchVendor,
  type ImageAspectRatio,
  type WebSearchTimeRange,
  type WebSearchTopic,
  type LegacyModelDefaultMode,
  type ModelPricing,
  type ModelPricingCurrency,
  type ModelProviderKind,
  type ModelProviderScope,
  type ModelPurposeScope,
  type ModelReasoningMode,
  type ModelRegion,
  type ModelRequestKind,
  type ModelVendor,
  type ReferencePriceRule,
} from '@dofwd-company/contracts';
import {
  accountModelDefaults,
  enterpriseModelDefaults,
  modelConnections,
  modelProviders,
  modelReferencePrices,
  modelRequests,
  spendBudgets,
  vendorBalanceSnapshots,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, gte, isNull, lt, or, sql } from 'drizzle-orm';
import {
  fetchProviderBalance,
  fetchProviderCatalog,
  invokeProvider,
  invokeProviderStream,
  testProviderConnectivity,
  type ProviderImagePart,
} from './adapters.js';
import { generateProviderImage } from './image-adapters.js';
import { generateProviderAudio, generateProviderVideo } from './media-adapters.js';
import {
  buildSpeechEstimate,
  buildSyntheticTranscript,
  listMacOsVoices,
  normalizeAudioToWav48k,
  sanitizeDelivery,
  synthesizeLocalMacOsSpeech,
  synthesizeSyntheticMockSpeech,
  type SpeechVoiceModelOption,
} from './speech-adapters.js';
import { decryptSecret, encryptSecret, maskApiKeyHint } from './crypto.js';
import { executeNativeModelWebSearch } from './native-web-search.js';
import { handleDshProxyRequest, matchDshProxyRoute } from './dsh-proxy.js';

export interface GatewayServerOptions {
  db: AppDatabase;
  masterKeyHex: string;
  internalToken: string;
  fetchImpl?: typeof fetch;
}

const CONNECTION_PUBLIC_COLUMNS = {
  id: modelConnections.id,
  scope: modelConnections.scope,
  enterpriseId: modelConnections.enterpriseId,
  ownerUserId: modelConnections.ownerUserId,
  providerKind: modelConnections.providerKind,
  vendor: modelConnections.vendor,
  region: modelConnections.region,
  name: modelConnections.name,
  baseUrl: modelConnections.baseUrl,
  keyHint: modelConnections.keyHint,
  enabled: modelConnections.enabled,
  discoveredModelsJson: modelConnections.discoveredModelsJson,
  discoveredModelCapsJson: modelConnections.discoveredModelCapsJson,
  modelsSyncedAt: modelConnections.modelsSyncedAt,
  lastTestedAt: modelConnections.lastTestedAt,
  lastTestOk: modelConnections.lastTestOk,
  lastTestMessage: modelConnections.lastTestMessage,
  createdAt: modelConnections.createdAt,
  updatedAt: modelConnections.updatedAt,
};

const PROVIDER_PUBLIC_COLUMNS = {
  id: modelProviders.id,
  connectionId: modelProviders.connectionId,
  scope: modelProviders.scope,
  enterpriseId: modelProviders.enterpriseId,
  ownerUserId: modelProviders.ownerUserId,
  providerKind: modelProviders.providerKind,
  vendor: modelProviders.vendor,
  region: modelProviders.region,
  purposeScope: modelProviders.purposeScope,
  reasoningMode: modelProviders.reasoningMode,
  name: modelProviders.name,
  baseUrl: modelProviders.baseUrl,
  defaultModel: modelProviders.defaultModel,
  keyHint: modelProviders.keyHint,
  pricingJson: modelProviders.pricingJson,
  enabled: modelProviders.enabled,
  isDefault: modelProviders.isDefault,
  isReasoningDefault: modelProviders.isReasoningDefault,
  isVisionDefault: modelProviders.isVisionDefault,
  isImageDefault: modelProviders.isImageDefault,
  isVideoDefault: modelProviders.isVideoDefault,
  isAudioDefault: modelProviders.isAudioDefault,
  createdAt: modelProviders.createdAt,
  updatedAt: modelProviders.updatedAt,
};

type ProviderRowWithConn = typeof modelProviders.$inferSelect & {
  connectionEnabled: boolean | null;
};

/**
 * Single source of truth for whether a model row can execute.
 * Disabling a parent model_connection immediately disables every child model
 * without mutating each child row's own enabled flag.
 */
function isProviderEffectivelyEnabled(row: {
  enabled: boolean;
  connectionEnabled?: boolean | null;
}): boolean {
  return row.enabled && (row.connectionEnabled ?? true);
}

async function selectProviderWithConnectionById(
  db: AppDatabase,
  providerId: string,
): Promise<ProviderRowWithConn | null> {
  const [joined] = await db
    .select({
      provider: modelProviders,
      connectionEnabled: modelConnections.enabled,
    })
    .from(modelProviders)
    .leftJoin(modelConnections, eq(modelProviders.connectionId, modelConnections.id))
    .where(eq(modelProviders.id, providerId))
    .limit(1);
  if (!joined) return null;
  return { ...joined.provider, connectionEnabled: joined.connectionEnabled };
}

async function selectProvidersWithConnection(
  db: AppDatabase,
  whereClause: ReturnType<typeof and> | ReturnType<typeof or> | ReturnType<typeof eq>,
  orderByClauses: Array<ReturnType<typeof desc>>,
): Promise<ProviderRowWithConn[]> {
  const rows = await db
    .select({
      provider: modelProviders,
      connectionEnabled: modelConnections.enabled,
    })
    .from(modelProviders)
    .leftJoin(modelConnections, eq(modelProviders.connectionId, modelConnections.id))
    .where(whereClause)
    .orderBy(...orderByClauses);
  return rows.map((r) => ({ ...r.provider, connectionEnabled: r.connectionEnabled }));
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { error: { code, message, operation: 'model-gateway' } });
}

function isTokenValid(provided: string | string[] | undefined, expected: string): boolean {
  const token = Array.isArray(provided) ? provided[0] : provided;
  if (!token) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 2 * 1024 * 1024) {
      throw new Error('请求体过大');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return (raw ? JSON.parse(raw) : {}) as T;
}

function isPgUniqueViolation(error: unknown): boolean {
  const pgErr = error as { code?: string; cause?: { code?: string } };
  return pgErr.code === '23505' || pgErr.cause?.code === '23505';
}

function scopeClearCondition(row: {
  scope: string;
  enterpriseId: string | null;
  ownerUserId: string | null;
}) {
  if (row.scope === 'platform') return eq(modelProviders.scope, 'platform');
  if (row.scope === 'personal' && row.ownerUserId) {
    return and(eq(modelProviders.scope, 'personal'), eq(modelProviders.ownerUserId, row.ownerUserId));
  }
  return and(eq(modelProviders.scope, 'enterprise'), eq(modelProviders.enterpriseId, row.enterpriseId!));
}

function isProviderAccessible(
  row: typeof modelProviders.$inferSelect,
  enterpriseId: string,
  userId?: string,
): boolean {
  if (row.scope === 'platform') return true;
  if (row.scope === 'enterprise') return row.enterpriseId === enterpriseId;
  if (row.scope === 'personal') return Boolean(userId && row.ownerUserId === userId);
  return false;
}

type ProviderResolution =
  | { ok: true; provider: typeof modelProviders.$inferSelect }
  | { ok: false; status: number; code: string; message: string };

async function resolveProviderForInfer(
  db: AppDatabase,
  enterpriseId: string,
  options: {
    userId?: string;
    providerId?: string;
    routingPurpose?: 'chat' | 'reasoning' | 'vision';
  },
): Promise<ProviderResolution> {
  const routingPurpose = options.routingPurpose ?? 'chat';

  if (options.providerId) {
    const row = await selectProviderWithConnectionById(db, options.providerId);
    if (!row || !isProviderAccessible(row, enterpriseId, options.userId)) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: '指定的模型提供商不可用或无权访问' };
    }
    if (!isProviderEffectivelyEnabled(row)) {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: row.connectionEnabled === false
          ? '所属供应商已停用，严禁静默切换计费来源，请重新启用供应商或选择其他模型'
          : '指定的模型提供商已停用，严禁静默切换计费来源，请重新启用或选择其他模型',
      };
    }
    const caps = deriveModelCapabilities({
      vendor: row.vendor as ModelVendor,
      model: row.defaultModel,
      purposeScope: row.purposeScope as ModelPurposeScope,
      reasoningMode: row.reasoningMode as ModelReasoningMode,
    });
    if (caps.mediaOnly) {
      const msg = caps.audio
        ? '纯音频/语音模型不能用于文本推理调用'
        : caps.video
          ? '纯视频生成模型不能用于文本推理调用'
          : '纯图片生成模型不能用于文本推理调用';
      return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: msg };
    }
    return { ok: true, provider: row };
  }

  // 1. Company-level defaults take highest precedence (REQ-027).
  const [entSaved] = await db
    .select()
    .from(enterpriseModelDefaults)
    .where(eq(enterpriseModelDefaults.enterpriseId, enterpriseId));

  if (entSaved) {
    const visibleRows = await selectProvidersWithConnection(
      db,
      or(
        and(eq(modelProviders.scope, 'enterprise'), eq(modelProviders.enterpriseId, enterpriseId)),
        and(eq(modelProviders.scope, 'platform'), eq(modelProviders.enabled, true)),
      ),
      [desc(modelProviders.isDefault), desc(modelProviders.createdAt)],
    );

    const computed = computeModelDefaults(
      visibleRows.map((row) => ({
        id: row.id,
        scope: row.scope as ModelProviderScope,
        enabled: isProviderEffectivelyEnabled(row),
        isDefault: row.isDefault,
        isReasoningDefault: row.isReasoningDefault,
        isVisionDefault: row.isVisionDefault,
        isImageDefault: row.isImageDefault,
        isVideoDefault: row.isVideoDefault,
        isAudioDefault: row.isAudioDefault,
        capabilities: deriveModelCapabilities({
          vendor: row.vendor as ModelVendor,
          model: row.defaultModel,
          purposeScope: row.purposeScope as ModelPurposeScope,
          reasoningMode: row.reasoningMode as ModelReasoningMode,
        }),
      })),
      {
        mode: normalizeModelDefaultMode(entSaved.mode),
        version: entSaved.version,
        choices: {
          chat: entSaved.chatProviderId,
          reasoning: entSaved.reasoningProviderId,
          vision: entSaved.visionProviderId,
          image: entSaved.imageProviderId,
          video: entSaved.videoProviderId,
          audio: entSaved.audioProviderId,
        },
      },
    );

    if (computed.invalidPurposes.includes(routingPurpose)) {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: '公司默认模型或其所属供应商已停用或不可用，请在公司模型配置中重新选择后再调用',
      };
    }
    const chosenId = computed.effective[routingPurpose];
    if (chosenId) {
      const chosen = visibleRows.find((r) => r.id === chosenId && isProviderEffectivelyEnabled(r));
      if (chosen) return { ok: true, provider: chosen };
    }
    // When vision is requested and no dedicated vision slot is pinned (and it wasn't disabled),
    // fall back to the company's effective chat model so multimodal chat models work seamlessly.
    if (routingPurpose === 'vision' && computed.effective.chat) {
      const chatChosen = visibleRows.find((r) => r.id === computed.effective.chat && isProviderEffectivelyEnabled(r));
      if (chatChosen) return { ok: true, provider: chatChosen };
    }
    // No pinned model was disabled; allow enabled company providers when this purpose is unset.
    const usableEnt = visibleRows.find((row) => {
      if (row.scope !== 'enterprise' || !isProviderEffectivelyEnabled(row)) return false;
      const caps = deriveModelCapabilities({
        vendor: row.vendor as ModelVendor,
        model: row.defaultModel,
        purposeScope: row.purposeScope as ModelPurposeScope,
        reasoningMode: row.reasoningMode as ModelReasoningMode,
      });
      return !caps.mediaOnly;
    });
    if (usableEnt) return { ok: true, provider: usableEnt };
  } else {
    // 2. Company-owned enabled providers (when enterprise_model_defaults row is not yet initialized).
    const enterpriseRows = await selectProvidersWithConnection(
      db,
      and(
        eq(modelProviders.scope, 'enterprise'),
        eq(modelProviders.enterpriseId, enterpriseId),
        eq(modelProviders.enabled, true),
      ),
      [desc(modelProviders.isDefault), desc(modelProviders.createdAt)],
    );

    const usableEnt = enterpriseRows.find((row) => {
      if (!isProviderEffectivelyEnabled(row)) return false;
      const caps = deriveModelCapabilities({
        vendor: row.vendor as ModelVendor,
        model: row.defaultModel,
        purposeScope: row.purposeScope as ModelPurposeScope,
        reasoningMode: row.reasoningMode as ModelReasoningMode,
      });
      return !caps.mediaOnly;
    });
    if (usableEnt) return { ok: true, provider: usableEnt };
  }

  // 3. Legacy backward-compatible personal defaults / providers (kept for pre-REQ-027 tests & users).
  if (options.userId) {
    const [saved] = await db
      .select()
      .from(accountModelDefaults)
      .where(eq(accountModelDefaults.userId, options.userId));
    if (saved) {
      const visibleRows = await selectProvidersWithConnection(
        db,
        or(
          and(eq(modelProviders.scope, 'personal'), eq(modelProviders.ownerUserId, options.userId)),
          and(eq(modelProviders.scope, 'platform'), eq(modelProviders.enabled, true)),
        ),
        [desc(modelProviders.isDefault), desc(modelProviders.createdAt)],
      );

      const computed = computeModelDefaults(
        visibleRows.map((row) => ({
          id: row.id,
          scope: row.scope as ModelProviderScope,
          enabled: isProviderEffectivelyEnabled(row),
          isDefault: row.isDefault,
          isReasoningDefault: row.isReasoningDefault,
          isVisionDefault: row.isVisionDefault,
          isImageDefault: row.isImageDefault,
          isVideoDefault: row.isVideoDefault,
          isAudioDefault: row.isAudioDefault,
          capabilities: deriveModelCapabilities({
            vendor: row.vendor as ModelVendor,
            model: row.defaultModel,
            purposeScope: row.purposeScope as ModelPurposeScope,
            reasoningMode: row.reasoningMode as ModelReasoningMode,
          }),
        })),
        {
          mode: saved.mode as LegacyModelDefaultMode,
          version: saved.version,
          choices: {
            chat: saved.chatProviderId,
            reasoning: saved.reasoningProviderId,
            vision: saved.visionProviderId,
            image: saved.imageProviderId,
            video: saved.videoProviderId,
            audio: saved.audioProviderId,
          },
        },
      );

      // Never silently switch billing sources when an explicitly pinned model becomes unavailable.
      if (computed.invalidPurposes.includes(routingPurpose)) {
        return {
          ok: false,
          status: 409,
          code: 'CONFLICT',
          message: '账号默认模型或其所属供应商已停用或不可用，请在模型配置中重新选择后再调用',
        };
      }
      const chosenId = computed.effective[routingPurpose];
      if (chosenId) {
        const chosen = visibleRows.find((r) => r.id === chosenId && isProviderEffectivelyEnabled(r));
        if (chosen) return { ok: true, provider: chosen };
      }
    }

    const personalRows = await selectProvidersWithConnection(
      db,
      and(
        eq(modelProviders.scope, 'personal'),
        eq(modelProviders.ownerUserId, options.userId),
        eq(modelProviders.enabled, true),
      ),
      [desc(modelProviders.isDefault), desc(modelProviders.createdAt)],
    );
    const usablePersonal = personalRows.find((row) => {
      if (!isProviderEffectivelyEnabled(row)) return false;
      const caps = deriveModelCapabilities({
        vendor: row.vendor as ModelVendor,
        model: row.defaultModel,
        purposeScope: row.purposeScope as ModelPurposeScope,
        reasoningMode: row.reasoningMode as ModelReasoningMode,
      });
      return !caps.mediaOnly;
    });
    if (usablePersonal) return { ok: true, provider: usablePersonal };
  }

  // 4. Platform shared default fallback.
  const platformRows = await selectProvidersWithConnection(
    db,
    and(eq(modelProviders.scope, 'platform'), eq(modelProviders.enabled, true)),
    [desc(modelProviders.isDefault), desc(modelProviders.createdAt)],
  );

  const usable = platformRows.find((row) => {
    if (!isProviderEffectivelyEnabled(row)) return false;
    const caps = deriveModelCapabilities({
      vendor: row.vendor as ModelVendor,
      model: row.defaultModel,
      purposeScope: row.purposeScope as ModelPurposeScope,
      reasoningMode: row.reasoningMode as ModelReasoningMode,
    });
    return !caps.mediaOnly;
  });

  if (!usable) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: '未找到可用的文本模型提供商，请先在公司模型配置中启用',
    };
  }
  return { ok: true, provider: usable };
}

function isNullableEq<T>(col: unknown, val: T | null) {
  return val === null ? isNull(col as Parameters<typeof isNull>[0]) : eq(col as Parameters<typeof eq>[0], val);
}

function mergeModelLists(existing: readonly string[], incoming: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of [incoming, existing]) {
    for (const raw of list) {
      const id = String(raw ?? '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

async function fetchCatalogBestEffort(target: {
  providerKind: ModelProviderKind;
  vendor: ModelVendor;
  baseUrl: string;
  apiKey: string | null;
}): Promise<{ ok: boolean; models: string[]; modelCaps: Record<string, string[]>; message: string }> {
  try {
    const catalog = await fetchProviderCatalog(target, 'all');
    return {
      ok: true,
      models: catalog.models,
      modelCaps: catalog.modelCaps ?? {},
      message: catalog.models.length > 0
        ? `连通正常，已同步 ${catalog.models.length} 个可用模型`
        : '连通正常，但接口未返回模型列表（可在选型时手动输入模型 ID）',
    };
  } catch (error) {
    return {
      ok: false,
      models: [],
      modelCaps: {},
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

async function handleCreateConnection(
  req: IncomingMessage,
  res: ServerResponse,
  opts: GatewayServerOptions,
): Promise<void> {
  const body = await readJsonBody<{
    scope: ModelProviderScope;
    enterpriseId: string | null;
    ownerUserId?: string | null;
    providerKind?: ModelProviderKind;
    vendor: ModelVendor;
    region?: ModelRegion;
    name: string;
    baseUrl?: string;
    apiKey?: string;
    enabled?: boolean;
    createdById: string;
  }>(req);

  const vendor = body.vendor;
  const preset = getVendorPreset(vendor);
  const providerKind = body.providerKind ?? preset.providerKind;
  const region = normalizeRegionForVendor(vendor, body.region);
  const baseUrl = resolveVendorBaseUrl(vendor, region, body.baseUrl);
  const rawApiKey = body.apiKey?.trim() || '';
  const encryptedApiKey = rawApiKey ? encryptSecret(rawApiKey, opts.masterKeyHex) : null;
  const keyHint = maskApiKeyHint(rawApiKey);

  // Best-effort initial catalog sync (must not block creating a connection if remote is slow/offline).
  let discoveredModels: string[] = [];
  let discoveredModelCaps: Record<string, string[]> = {};
  let modelsSyncedAt: Date | null = null;
  let lastTestedAt: Date | null = null;
  let lastTestOk: boolean | null = null;
  let lastTestMessage: string | null = null;

  if (vendor === 'synthetic_mock') {
    const resCatalog = await fetchCatalogBestEffort({
      providerKind,
      vendor,
      baseUrl,
      apiKey: null,
    });
    discoveredModels = resCatalog.models;
    discoveredModelCaps = resCatalog.modelCaps;
    modelsSyncedAt = new Date();
    lastTestedAt = new Date();
    lastTestOk = true;
    lastTestMessage = resCatalog.message;
  } else if (rawApiKey || !preset.requiresApiKey) {
    const catalogPromise = fetchCatalogBestEffort({
      providerKind,
      vendor,
      baseUrl,
      apiKey: rawApiKey || null,
    });
    const timed = await Promise.race([
      catalogPromise,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 12000)),
    ]);
    if (timed) {
      lastTestedAt = new Date();
      lastTestOk = timed.ok;
      lastTestMessage = timed.message;
      if (timed.ok) {
        discoveredModels = timed.models;
        discoveredModelCaps = timed.modelCaps;
        modelsSyncedAt = new Date();
      }
    }
  }

  const [created] = await opts.db
    .insert(modelConnections)
    .values({
      scope: body.scope,
      enterpriseId: body.scope === 'enterprise' ? body.enterpriseId : null,
      ownerUserId: body.scope === 'personal' ? (body.ownerUserId ?? null) : null,
      providerKind,
      vendor,
      region,
      name: body.name,
      baseUrl,
      encryptedApiKey,
      keyHint,
      enabled: body.enabled ?? true,
      discoveredModelsJson: discoveredModels,
      discoveredModelCapsJson: discoveredModelCaps,
      modelsSyncedAt,
      lastTestedAt,
      lastTestOk,
      lastTestMessage,
      createdById: body.createdById,
    })
    .returning(CONNECTION_PUBLIC_COLUMNS);

  if (!created) {
    sendError(res, 500, 'PERMANENT_FAILURE', '创建供应商连接失败');
    return;
  }

  sendJson(res, 201, { connection: created });
}

async function handleUpdateConnection(
  req: IncomingMessage,
  res: ServerResponse,
  opts: GatewayServerOptions,
  connectionId: string,
): Promise<void> {
  const body = await readJsonBody<{
    vendor?: ModelVendor;
    region?: ModelRegion;
    name?: string;
    baseUrl?: string;
    apiKey?: string;
    enabled?: boolean;
  }>(req);

  const [existing] = await opts.db
    .select()
    .from(modelConnections)
    .where(and(eq(modelConnections.id, connectionId), isNull(modelConnections.deletedAt)));
  if (!existing) {
    sendError(res, 404, 'NOT_FOUND', '供应商连接不存在');
    return;
  }

  const nextVendor = (body.vendor ?? existing.vendor) as ModelVendor;
  const preset = getVendorPreset(nextVendor);
  const nextRegion = normalizeRegionForVendor(nextVendor, (body.region ?? existing.region) as ModelRegion);
  const nextBaseUrl =
    body.baseUrl !== undefined
      ? resolveVendorBaseUrl(nextVendor, nextRegion, body.baseUrl)
      : body.vendor !== undefined || body.region !== undefined
        ? resolveVendorBaseUrl(nextVendor, nextRegion)
        : existing.baseUrl;

  const hasNewKey = body.apiKey !== undefined && body.apiKey.trim() !== '';
  const nextEncryptedKey = hasNewKey
    ? encryptSecret(body.apiKey!.trim(), opts.masterKeyHex)
    : existing.encryptedApiKey;
  const nextKeyHint = hasNewKey ? maskApiKeyHint(body.apiKey) : existing.keyHint;
  const now = new Date();

  const updated = await opts.db.transaction(async (tx) => {
    const [conn] = await tx
      .update(modelConnections)
      .set({
        vendor: nextVendor,
        providerKind: preset.providerKind,
        region: nextRegion,
        name: body.name ?? existing.name,
        baseUrl: nextBaseUrl,
        encryptedApiKey: nextEncryptedKey,
        keyHint: nextKeyHint,
        enabled: body.enabled ?? existing.enabled,
        updatedAt: now,
      })
      .where(eq(modelConnections.id, connectionId))
      .returning(CONNECTION_PUBLIC_COLUMNS);

    // Atomically propagate rotated credentials & endpoint metadata to every child model row.
    const childPatch: Partial<typeof modelProviders.$inferInsert> = {
      updatedAt: now,
      vendor: nextVendor,
      providerKind: preset.providerKind,
      region: nextRegion,
      baseUrl: nextBaseUrl,
    };
    if (hasNewKey) {
      childPatch.encryptedApiKey = nextEncryptedKey;
      childPatch.keyHint = nextKeyHint;
    }
    await tx
      .update(modelProviders)
      .set(childPatch)
      .where(eq(modelProviders.connectionId, connectionId));

    return conn;
  });

  if (!updated) {
    sendError(res, 500, 'PERMANENT_FAILURE', '更新供应商连接失败');
    return;
  }

  sendJson(res, 200, { connection: updated });
}

async function handleTestConnection(
  res: ServerResponse,
  opts: GatewayServerOptions,
  connectionId: string,
): Promise<void> {
  const [conn] = await opts.db
    .select()
    .from(modelConnections)
    .where(and(eq(modelConnections.id, connectionId), isNull(modelConnections.deletedAt)));
  if (!conn) {
    sendError(res, 404, 'NOT_FOUND', '供应商连接不存在');
    return;
  }
  const started = Date.now();
  const apiKey = conn.encryptedApiKey ? decryptSecret(conn.encryptedApiKey, opts.masterKeyHex) : null;
  const vendor = conn.vendor as ModelVendor;
  const providerKind = conn.providerKind as ModelProviderKind;

  const catalogResult = await fetchCatalogBestEffort({
    providerKind,
    vendor,
    baseUrl: conn.baseUrl,
    apiKey,
  });

  let ok = catalogResult.ok;
  let message = catalogResult.message;
  let nextModels = Array.isArray(conn.discoveredModelsJson) ? conn.discoveredModelsJson : [];
  let nextCaps: Record<string, string[]> = { ...(conn.discoveredModelCapsJson ?? {}) };

  if (catalogResult.ok) {
    nextModels = mergeModelLists(nextModels, catalogResult.models);
    nextCaps = { ...nextCaps, ...catalogResult.modelCaps };
  } else {
    // Fallback to a minimal chat probe if the vendor blocks /models listing.
    const sampleModel = getVendorPreset(vendor).sampleModels.chat || nextModels[0] || 'gpt-4o-mini';
    const probe = await testProviderConnectivity({
      providerKind,
      vendor,
      purposeScope: 'chat',
      name: conn.name,
      baseUrl: conn.baseUrl,
      model: sampleModel,
      apiKey,
    });
    ok = probe.ok;
    message = probe.ok ? `连通正常（${probe.message}）` : catalogResult.message;
  }

  const now = new Date();
  const [updated] = await opts.db
    .update(modelConnections)
    .set({
      discoveredModelsJson: nextModels,
      discoveredModelCapsJson: nextCaps,
      modelsSyncedAt: catalogResult.ok ? now : conn.modelsSyncedAt,
      lastTestedAt: now,
      lastTestOk: ok,
      lastTestMessage: message,
      updatedAt: now,
    })
    .where(eq(modelConnections.id, connectionId))
    .returning(CONNECTION_PUBLIC_COLUMNS);

  sendJson(res, 200, {
    ok,
    latencyMs: Date.now() - started,
    message,
    models: nextModels,
    connection: updated,
  });
}

async function handleSyncConnectionModels(
  res: ServerResponse,
  opts: GatewayServerOptions,
  connectionId: string,
): Promise<void> {
  const [conn] = await opts.db
    .select()
    .from(modelConnections)
    .where(and(eq(modelConnections.id, connectionId), isNull(modelConnections.deletedAt)));
  if (!conn) {
    sendError(res, 404, 'NOT_FOUND', '供应商连接不存在');
    return;
  }
  const apiKey = conn.encryptedApiKey ? decryptSecret(conn.encryptedApiKey, opts.masterKeyHex) : null;
  const catalog = await fetchProviderCatalog(
    {
      providerKind: conn.providerKind as ModelProviderKind,
      vendor: conn.vendor as ModelVendor,
      baseUrl: conn.baseUrl,
      apiKey,
    },
    'all',
  );
  const existingModels = Array.isArray(conn.discoveredModelsJson) ? conn.discoveredModelsJson : [];
  const nextModels = mergeModelLists(existingModels, catalog.models);
  const nextCaps: Record<string, string[]> = {
    ...(conn.discoveredModelCapsJson ?? {}),
    ...(catalog.modelCaps ?? {}),
  };
  const now = new Date();
  const [updated] = await opts.db
    .update(modelConnections)
    .set({
      discoveredModelsJson: nextModels,
      discoveredModelCapsJson: nextCaps,
      modelsSyncedAt: now,
      updatedAt: now,
    })
    .where(eq(modelConnections.id, connectionId))
    .returning(CONNECTION_PUBLIC_COLUMNS);

  sendJson(res, 200, { models: nextModels, connection: updated });
}

async function handleProbeConnection(
  req: IncomingMessage,
  res: ServerResponse,
  opts: GatewayServerOptions,
): Promise<void> {
  const body = await readJsonBody<{
    connectionId?: string;
    vendor: ModelVendor;
    region?: ModelRegion;
    baseUrl?: string;
    apiKey?: string;
  }>(req);

  let apiKey = body.apiKey?.trim() || null;
  let storedBaseUrl = '';
  if (body.connectionId) {
    const [existing] = await opts.db
      .select()
      .from(modelConnections)
      .where(and(eq(modelConnections.id, body.connectionId), isNull(modelConnections.deletedAt)));
    if (!existing) {
      sendError(res, 404, 'NOT_FOUND', '指定的供应商连接不存在');
      return;
    }
    if (!apiKey && existing.encryptedApiKey) {
      apiKey = decryptSecret(existing.encryptedApiKey, opts.masterKeyHex);
    }
    storedBaseUrl = existing.baseUrl;
  }

  const preset = getVendorPreset(body.vendor);
  const region = normalizeRegionForVendor(body.vendor, body.region);
  const baseUrl = resolveVendorBaseUrl(body.vendor, region, body.baseUrl || storedBaseUrl);
  const started = Date.now();
  const catalogResult = await fetchCatalogBestEffort({
    providerKind: preset.providerKind,
    vendor: body.vendor,
    baseUrl,
    apiKey,
  });

  if (catalogResult.ok) {
    sendJson(res, 200, {
      ok: true,
      latencyMs: Date.now() - started,
      message: catalogResult.message,
      models: catalogResult.models,
    });
    return;
  }

  const sampleModel = preset.sampleModels.chat || 'gpt-4o-mini';
  const probe = await testProviderConnectivity({
    providerKind: preset.providerKind,
    vendor: body.vendor,
    purposeScope: 'chat',
    name: preset.name,
    baseUrl,
    model: sampleModel,
    apiKey,
  });

  sendJson(res, 200, {
    ok: probe.ok,
    latencyMs: Date.now() - started,
    message: probe.ok ? `连通正常（${probe.message}）` : catalogResult.message,
    models: [],
  });
}

async function handleEnsureConnectionModel(
  req: IncomingMessage,
  res: ServerResponse,
  opts: GatewayServerOptions,
  connectionId: string,
): Promise<void> {
  const body = await readJsonBody<{
    model: string;
    purposeScope?: ModelPurposeScope;
    reasoningMode?: ModelReasoningMode;
    name?: string;
    createdById: string;
  }>(req);

  const modelId = body.model?.trim();
  if (!modelId) {
    sendError(res, 400, 'VALIDATION_ERROR', 'model 不能为空');
    return;
  }

  const [conn] = await opts.db
    .select()
    .from(modelConnections)
    .where(and(eq(modelConnections.id, connectionId), isNull(modelConnections.deletedAt)));
  if (!conn) {
    sendError(res, 404, 'NOT_FOUND', '供应商连接不存在');
    return;
  }
  if (!conn.enabled) {
    sendError(res, 409, 'CONFLICT', '所属供应商已停用，无法选用其模型');
    return;
  }

  const vendor = conn.vendor as ModelVendor;
  const authCaps = conn.discoveredModelCapsJson?.[modelId];
  const authMediaScope: ModelPurposeScope | null =
    authCaps?.includes('audio') && !authCaps.includes('chat')
      ? 'audio'
      : authCaps?.includes('video') && !authCaps.includes('chat')
        ? 'video'
        : authCaps?.includes('image') && !authCaps.includes('chat')
          ? 'image'
          : null;
  const detectedKind = authMediaScope ?? detectMediaKind(vendor, modelId);
  const resolvedPurpose: ModelPurposeScope = detectedKind ?? body.purposeScope ?? 'chat';

  const result = await opts.db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(modelProviders)
      .where(
        and(
          eq(modelProviders.connectionId, connectionId),
          eq(modelProviders.defaultModel, modelId),
          eq(modelProviders.purposeScope, resolvedPurpose),
        ),
      )
      .limit(1);

    const existingDiscovered = Array.isArray(conn.discoveredModelsJson) ? conn.discoveredModelsJson : [];
    const nextDiscovered = mergeModelLists(existingDiscovered, [modelId]);
    if (nextDiscovered.length !== existingDiscovered.length) {
      await tx
        .update(modelConnections)
        .set({ discoveredModelsJson: nextDiscovered, updatedAt: new Date() })
        .where(eq(modelConnections.id, connectionId));
    }

    if (existing) {
      const [updated] = await tx
        .update(modelProviders)
        .set({
          enabled: true,
          vendor: conn.vendor,
          providerKind: conn.providerKind,
          region: conn.region,
          baseUrl: conn.baseUrl,
          encryptedApiKey: conn.encryptedApiKey,
          keyHint: conn.keyHint,
          ...(body.reasoningMode !== undefined ? { reasoningMode: body.reasoningMode } : {}),
          updatedAt: new Date(),
        })
        .where(eq(modelProviders.id, existing.id))
        .returning(PROVIDER_PUBLIC_COLUMNS);
      return { provider: updated!, created: false };
    }

    const displayName = body.name?.trim() || `${conn.name} · ${modelId}`;
    const [created] = await tx
      .insert(modelProviders)
      .values({
        connectionId: conn.id,
        scope: conn.scope,
        enterpriseId: conn.enterpriseId,
        ownerUserId: conn.ownerUserId,
        providerKind: conn.providerKind,
        vendor: conn.vendor,
        region: conn.region,
        purposeScope: resolvedPurpose,
        reasoningMode: body.reasoningMode ?? 'auto',
        name: displayName.slice(0, 80),
        baseUrl: conn.baseUrl,
        defaultModel: modelId,
        encryptedApiKey: conn.encryptedApiKey,
        keyHint: conn.keyHint,
        pricingJson: null,
        enabled: true,
        isDefault: false,
        isReasoningDefault: false,
        isVisionDefault: false,
        isImageDefault: false,
        isVideoDefault: false,
        isAudioDefault: false,
        createdById: body.createdById || conn.createdById,
      })
      .returning(PROVIDER_PUBLIC_COLUMNS);

    return { provider: created!, created: true };
  });

  sendJson(res, result.created ? 201 : 200, result);
}

async function handleCreateProvider(
  req: IncomingMessage,
  res: ServerResponse,
  opts: GatewayServerOptions,
): Promise<void> {
  const body = await readJsonBody<{
    connectionId?: string;
    scope: ModelProviderScope;
    enterpriseId: string | null;
    ownerUserId?: string | null;
    providerKind: ModelProviderKind;
    vendor?: ModelVendor;
    region?: ModelRegion;
    purposeScope?: ModelPurposeScope;
    reasoningMode?: ModelReasoningMode;
    name: string;
    baseUrl?: string;
    defaultModel: string;
    apiKey?: string;
    pricingJson?: ModelPricing | null;
    enabled?: boolean;
    isDefault?: boolean;
    isReasoningDefault?: boolean;
    isVisionDefault?: boolean;
    isImageDefault?: boolean;
    isVideoDefault?: boolean;
    isAudioDefault?: boolean;
    createdById: string;
  }>(req);

  const vendor = body.vendor ?? (body.providerKind === 'synthetic_mock' ? 'synthetic_mock' : 'custom');
  const region = normalizeRegionForVendor(vendor, body.region);
  const detectedKind = detectMediaKind(vendor, body.defaultModel);
  const purposeScope: ModelPurposeScope = detectedKind ?? body.purposeScope ?? 'chat';
  const baseUrl = resolveVendorBaseUrl(vendor, region, body.baseUrl);
  const encryptedApiKey = body.apiKey?.trim()
    ? encryptSecret(body.apiKey.trim(), opts.masterKeyHex)
    : null;
  const keyHint = maskApiKeyHint(body.apiKey);

  const scopeTarget = {
    scope: body.scope,
    enterpriseId: body.scope === 'enterprise' ? body.enterpriseId : null,
    ownerUserId: body.scope === 'personal' ? (body.ownerUserId ?? null) : null,
  };

  const [created] = await opts.db.transaction(async (tx) => {
    // Resolve or auto-create parent model_connection for backward compatibility with legacy callers.
    let connectionId = body.connectionId ?? null;
    let resolvedEncryptedKey = encryptedApiKey;
    let resolvedKeyHint = keyHint;
    let resolvedBaseUrl = baseUrl;
    let resolvedVendor = vendor;
    let resolvedRegion = region;
    let resolvedProviderKind = body.providerKind;

    if (connectionId) {
      const [conn] = await tx
        .select()
        .from(modelConnections)
        .where(and(eq(modelConnections.id, connectionId), isNull(modelConnections.deletedAt)));
      if (!conn) {
        throw Object.assign(new Error('指定的供应商连接不存在'), { status: 404, code: 'NOT_FOUND' });
      }
      resolvedEncryptedKey = resolvedEncryptedKey ?? conn.encryptedApiKey;
      resolvedKeyHint = resolvedKeyHint ?? conn.keyHint;
      resolvedBaseUrl = body.baseUrl?.trim() ? baseUrl : conn.baseUrl;
      resolvedVendor = conn.vendor as ModelVendor;
      resolvedRegion = conn.region as ModelRegion;
      resolvedProviderKind = conn.providerKind as ModelProviderKind;
      const nextModels = mergeModelLists(
        Array.isArray(conn.discoveredModelsJson) ? conn.discoveredModelsJson : [],
        [body.defaultModel],
      );
      await tx
        .update(modelConnections)
        .set({ discoveredModelsJson: nextModels, updatedAt: new Date() })
        .where(eq(modelConnections.id, conn.id));
    } else {
      const [existingConn] = await tx
        .select()
        .from(modelConnections)
        .where(
          and(
            eq(modelConnections.scope, scopeTarget.scope),
            isNullableEq(modelConnections.enterpriseId, scopeTarget.enterpriseId),
            isNullableEq(modelConnections.ownerUserId, scopeTarget.ownerUserId),
            eq(modelConnections.vendor, vendor),
            eq(modelConnections.region, region),
            eq(modelConnections.baseUrl, baseUrl),
            isNullableEq(modelConnections.keyHint, keyHint),
            isNull(modelConnections.deletedAt),
          ),
        )
        .limit(1);
      if (existingConn) {
        connectionId = existingConn.id;
        resolvedEncryptedKey = resolvedEncryptedKey ?? existingConn.encryptedApiKey;
        const nextModels = mergeModelLists(
          Array.isArray(existingConn.discoveredModelsJson) ? existingConn.discoveredModelsJson : [],
          [body.defaultModel],
        );
        await tx
          .update(modelConnections)
          .set({
            discoveredModelsJson: nextModels,
            ...(encryptedApiKey ? { encryptedApiKey } : {}),
            updatedAt: new Date(),
          })
          .where(eq(modelConnections.id, existingConn.id));
      } else {
        const [newConn] = await tx
          .insert(modelConnections)
          .values({
            scope: scopeTarget.scope,
            enterpriseId: scopeTarget.enterpriseId,
            ownerUserId: scopeTarget.ownerUserId,
            providerKind: body.providerKind,
            vendor,
            region,
            name: body.name,
            baseUrl,
            encryptedApiKey,
            keyHint,
            enabled: body.enabled ?? true,
            discoveredModelsJson: [body.defaultModel],
            modelsSyncedAt: new Date(),
            createdById: body.createdById,
          })
          .returning({ id: modelConnections.id });
        connectionId = newConn?.id ?? null;
      }
    }

    const clearCond = scopeClearCondition(scopeTarget);
    if (body.isDefault && purposeScope === 'chat') {
      await tx.update(modelProviders).set({ isDefault: false, updatedAt: new Date() }).where(clearCond);
    }
    if (body.isReasoningDefault && purposeScope === 'chat') {
      await tx.update(modelProviders).set({ isReasoningDefault: false, updatedAt: new Date() }).where(clearCond);
    }
    if (body.isVisionDefault && purposeScope === 'chat') {
      await tx.update(modelProviders).set({ isVisionDefault: false, updatedAt: new Date() }).where(clearCond);
    }
    if (body.isImageDefault && purposeScope === 'image') {
      await tx.update(modelProviders).set({ isImageDefault: false, updatedAt: new Date() }).where(clearCond);
    }
    if (body.isVideoDefault && purposeScope === 'video') {
      await tx.update(modelProviders).set({ isVideoDefault: false, updatedAt: new Date() }).where(clearCond);
    }
    if (body.isAudioDefault && purposeScope === 'audio') {
      await tx.update(modelProviders).set({ isAudioDefault: false, updatedAt: new Date() }).where(clearCond);
    }

    return tx
      .insert(modelProviders)
      .values({
        connectionId,
        scope: scopeTarget.scope,
        enterpriseId: scopeTarget.enterpriseId,
        ownerUserId: scopeTarget.ownerUserId,
        providerKind: resolvedProviderKind,
        vendor: resolvedVendor,
        region: resolvedRegion,
        purposeScope,
        reasoningMode: body.reasoningMode ?? 'auto',
        name: body.name,
        baseUrl: resolvedBaseUrl,
        defaultModel: body.defaultModel,
        encryptedApiKey: resolvedEncryptedKey,
        keyHint: resolvedKeyHint,
        pricingJson:
          (body.scope === 'platform' || body.scope === 'enterprise' || body.scope === 'personal') &&
          purposeScope !== 'video'
            ? (body.pricingJson ?? null)
            : null,
        enabled: body.enabled ?? true,
        isDefault: purposeScope === 'chat' ? (body.isDefault ?? false) : false,
        isReasoningDefault: purposeScope === 'chat' ? (body.isReasoningDefault ?? false) : false,
        isVisionDefault: purposeScope === 'chat' ? (body.isVisionDefault ?? false) : false,
        isImageDefault: purposeScope === 'image' ? (body.isImageDefault ?? false) : false,
        isVideoDefault: purposeScope === 'video' ? (body.isVideoDefault ?? false) : false,
        isAudioDefault: purposeScope === 'audio' ? (body.isAudioDefault ?? false) : false,
        createdById: body.createdById,
      })
      .returning(PROVIDER_PUBLIC_COLUMNS);
  });

  if (!created) {
    sendError(res, 500, 'PERMANENT_FAILURE', '创建模型提供商失败');
    return;
  }

  sendJson(res, 201, { provider: created });
}

async function handleUpdateProvider(
  req: IncomingMessage,
  res: ServerResponse,
  opts: GatewayServerOptions,
  providerId: string,
): Promise<void> {
  const body = await readJsonBody<{
    vendor?: ModelVendor;
    region?: ModelRegion;
    purposeScope?: ModelPurposeScope;
    reasoningMode?: ModelReasoningMode;
    name?: string;
    baseUrl?: string;
    defaultModel?: string;
    apiKey?: string;
    pricingJson?: ModelPricing | null;
    enabled?: boolean;
    isDefault?: boolean;
    isReasoningDefault?: boolean;
    isVisionDefault?: boolean;
    isImageDefault?: boolean;
    isVideoDefault?: boolean;
    isAudioDefault?: boolean;
  }>(req);

  const [existing] = await opts.db.select().from(modelProviders).where(eq(modelProviders.id, providerId));
  if (!existing) {
    sendError(res, 404, 'NOT_FOUND', '模型提供商不存在');
    return;
  }

  const nextVendor = (body.vendor ?? existing.vendor) as ModelVendor;
  const nextModel = body.defaultModel ?? existing.defaultModel;
  const detectedFromModel = body.defaultModel !== undefined ? detectMediaKind(nextVendor, nextModel) : null;
  const requestedPurpose = (body.purposeScope ?? detectedFromModel ?? (body.defaultModel !== undefined ? 'chat' : existing.purposeScope)) as ModelPurposeScope;

  // Prevent changing an existing entry across chat / image / video / audio categories to keep default bindings consistent.
  if (requestedPurpose !== existing.purposeScope) {
    sendError(res, 400, 'VALIDATION_ERROR', '无法跨类别修改已有模型（对话 / 图片生成 / 视频生成 / 音频语音），请另行添加新模型');
    return;
  }

  const nextPurpose = existing.purposeScope as ModelPurposeScope;
  const [updated] = await opts.db.transaction(async (tx) => {
    const clearCond = scopeClearCondition(existing);
    if (body.isDefault && nextPurpose === 'chat') {
      await tx.update(modelProviders).set({ isDefault: false, updatedAt: new Date() }).where(clearCond);
    }
    if (body.isReasoningDefault && nextPurpose === 'chat') {
      await tx.update(modelProviders).set({ isReasoningDefault: false, updatedAt: new Date() }).where(clearCond);
    }
    if (body.isVisionDefault && nextPurpose === 'chat') {
      await tx.update(modelProviders).set({ isVisionDefault: false, updatedAt: new Date() }).where(clearCond);
    }
    if (body.isImageDefault && nextPurpose === 'image') {
      await tx.update(modelProviders).set({ isImageDefault: false, updatedAt: new Date() }).where(clearCond);
    }
    if (body.isVideoDefault && nextPurpose === 'video') {
      await tx.update(modelProviders).set({ isVideoDefault: false, updatedAt: new Date() }).where(clearCond);
    }
    if (body.isAudioDefault && nextPurpose === 'audio') {
      await tx.update(modelProviders).set({ isAudioDefault: false, updatedAt: new Date() }).where(clearCond);
    }

    const patch: Partial<typeof modelProviders.$inferInsert> = { updatedAt: new Date() };
    if (body.vendor !== undefined) {
      patch.vendor = body.vendor;
      patch.providerKind = getVendorPreset(body.vendor).providerKind;
    }
    if (body.region !== undefined) patch.region = body.region;
    if (body.reasoningMode !== undefined) patch.reasoningMode = body.reasoningMode;
    if (body.name !== undefined) patch.name = body.name;
    if (body.baseUrl !== undefined) patch.baseUrl = body.baseUrl;
    if (body.defaultModel !== undefined) patch.defaultModel = body.defaultModel;
    if (
      body.pricingJson !== undefined &&
      (existing.scope === 'platform' || existing.scope === 'enterprise' || existing.scope === 'personal')
    ) {
      patch.pricingJson = body.pricingJson;
    }
    if (body.enabled !== undefined) patch.enabled = body.enabled;
    if (body.isDefault !== undefined) patch.isDefault = nextPurpose === 'chat' ? body.isDefault : false;
    if (body.isReasoningDefault !== undefined) {
      patch.isReasoningDefault = nextPurpose === 'chat' ? body.isReasoningDefault : false;
    }
    if (body.isVisionDefault !== undefined) {
      patch.isVisionDefault = nextPurpose === 'chat' ? body.isVisionDefault : false;
    }
    if (body.isImageDefault !== undefined) {
      patch.isImageDefault = nextPurpose === 'image' ? body.isImageDefault : false;
    }
    if (body.isVideoDefault !== undefined) {
      patch.isVideoDefault = nextPurpose === 'video' ? body.isVideoDefault : false;
    }
    if (body.isAudioDefault !== undefined) {
      patch.isAudioDefault = nextPurpose === 'audio' ? body.isAudioDefault : false;
    }
    if (body.apiKey !== undefined && body.apiKey.trim() !== '') {
      patch.encryptedApiKey = encryptSecret(body.apiKey.trim(), opts.masterKeyHex);
      patch.keyHint = maskApiKeyHint(body.apiKey);
    }

    return tx
      .update(modelProviders)
      .set(patch)
      .where(eq(modelProviders.id, providerId))
      .returning(PROVIDER_PUBLIC_COLUMNS);
  });

  if (!updated) {
    sendError(res, 500, 'PERMANENT_FAILURE', '更新模型提供商失败');
    return;
  }

  sendJson(res, 200, { provider: updated });
}

async function handleTestProvider(
  res: ServerResponse,
  opts: GatewayServerOptions,
  providerId: string,
): Promise<void> {
  const provider = await selectProviderWithConnectionById(opts.db, providerId);
  if (!provider) {
    sendError(res, 404, 'NOT_FOUND', '模型提供商不存在');
    return;
  }
  if (provider.connectionEnabled === false) {
    sendJson(res, 200, {
      ok: false,
      latencyMs: 0,
      message: '所属供应商已停用，请先启用供应商后再测试',
      sampleModel: provider.defaultModel,
    });
    return;
  }
  const apiKey = provider.encryptedApiKey
    ? decryptSecret(provider.encryptedApiKey, opts.masterKeyHex)
    : null;
  const result = await testProviderConnectivity({
    providerKind: provider.providerKind as ModelProviderKind,
    vendor: provider.vendor as ModelVendor,
    purposeScope: provider.purposeScope as ModelPurposeScope,
    name: provider.name,
    baseUrl: provider.baseUrl,
    model: provider.defaultModel,
    apiKey,
  });
  sendJson(res, 200, result);
}

async function resolveAdHocTarget(
  opts: GatewayServerOptions,
  body: {
    providerId?: string;
    vendor: ModelVendor;
    region?: ModelRegion;
    purposeScope?: ModelPurposeScope;
    baseUrl?: string;
    apiKey?: string;
    model?: string;
  },
) {
  let apiKey = body.apiKey?.trim() || null;
  let storedBaseUrl = '';
  let storedModel = '';
  let storedPurpose: ModelPurposeScope = body.purposeScope ?? 'chat';

  if (body.providerId) {
    const [existing] = await opts.db.select().from(modelProviders).where(eq(modelProviders.id, body.providerId));
    if (!existing) {
      throw Object.assign(new Error('指定的模型条目不存在'), { status: 404, code: 'NOT_FOUND' });
    }
    if (!apiKey && existing.encryptedApiKey) {
      apiKey = decryptSecret(existing.encryptedApiKey, opts.masterKeyHex);
    }
    storedBaseUrl = existing.baseUrl;
    storedModel = existing.defaultModel;
    storedPurpose = (body.purposeScope ?? existing.purposeScope) as ModelPurposeScope;
  }

  const preset = getVendorPreset(body.vendor);
  const region = normalizeRegionForVendor(body.vendor, body.region);
  const baseUrl = resolveVendorBaseUrl(body.vendor, region, body.baseUrl || storedBaseUrl);
  return {
    providerKind: preset.providerKind,
    vendor: body.vendor,
    purposeScope: storedPurpose,
    name: preset.name,
    baseUrl,
    model: body.model?.trim() || storedModel || preset.sampleModels[storedPurpose] || preset.sampleModels.chat,
    apiKey,
  };
}

async function handleCatalog(
  req: IncomingMessage,
  res: ServerResponse,
  opts: GatewayServerOptions,
): Promise<void> {
  const body = await readJsonBody<{
    providerId?: string;
    vendor: ModelVendor;
    region?: ModelRegion;
    purposeScope?: 'all' | ModelPurposeScope;
    baseUrl?: string;
    apiKey?: string;
  }>(req);

  const catalogScope = body.purposeScope ?? 'all';
  const target = await resolveAdHocTarget(opts, {
    ...body,
    purposeScope: catalogScope === 'all' ? 'chat' : catalogScope,
  });
  const catalog = await fetchProviderCatalog(target, catalogScope);
  sendJson(res, 200, catalog);
}

async function handleProbe(
  req: IncomingMessage,
  res: ServerResponse,
  opts: GatewayServerOptions,
): Promise<void> {
  const body = await readJsonBody<{
    providerId?: string;
    vendor: ModelVendor;
    region?: ModelRegion;
    purposeScope?: ModelPurposeScope;
    baseUrl?: string;
    model: string;
    apiKey?: string;
  }>(req);

  const target = await resolveAdHocTarget(opts, body);
  const result = await testProviderConnectivity(target);
  sendJson(res, 200, result);
}

async function loadReferencePriceRules(db: AppDatabase): Promise<ReferencePriceRule[]> {
  const rows = await db.select().from(modelReferencePrices);
  return rows.map((row) => ({
    vendor: row.vendor,
    modelPattern: row.modelPattern,
    requestKind: row.requestKind,
    currency: (row.currency === 'USD' ? 'USD' : 'CNY') as ModelPricingCurrency,
    pricingJson: row.pricingJson,
  }));
}

async function enforceSpendBudgetsBeforeCall(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId?: string;
    providerScope: string;
    billingCurrency: ModelPricingCurrency | null;
  },
): Promise<{ ok: true } | { ok: false; status: number; code: string; message: string }> {
  const { start, end } = getCalendarMonthWindow(new Date());
  const budgetConditions = [
    and(eq(spendBudgets.scopeType, 'enterprise'), eq(spendBudgets.targetKey, input.enterpriseId)),
  ];
  if (input.providerScope === 'platform') {
    budgetConditions.push(
      and(eq(spendBudgets.scopeType, 'platform_default'), eq(spendBudgets.targetKey, 'global')),
    );
    if (input.userId) {
      budgetConditions.push(
        and(eq(spendBudgets.scopeType, 'platform_user'), eq(spendBudgets.targetKey, input.userId)),
      );
    }
  }

  const budgetRows = await db
    .select()
    .from(spendBudgets)
    .where(or(...budgetConditions));

  const platformDefault = budgetRows.find((r) => r.scopeType === 'platform_default');
  const platformUser = budgetRows.find((r) => r.scopeType === 'platform_user');
  const enterpriseBudget = budgetRows.find((r) => r.scopeType === 'enterprise');

  // Platform controls MUST NEVER block user-owned personal API keys.
  if (input.providerScope === 'platform') {
    if (platformUser?.platformModelDisabled) {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: '当前账号已被停用平台模型，请切换到个人自带模型或联系管理员',
      };
    }

    if (input.billingCurrency && input.userId) {
      const capMicro =
        input.billingCurrency === 'CNY'
          ? (platformUser?.monthlyCnyCapMicro ?? platformDefault?.monthlyCnyCapMicro ?? null)
          : (platformUser?.monthlyUsdCapMicro ?? platformDefault?.monthlyUsdCapMicro ?? null);
      const blockOnCap = platformUser?.blockOnCap ?? platformDefault?.blockOnCap ?? true;

      if (capMicro !== null && blockOnCap) {
        const spentColumn =
          input.billingCurrency === 'CNY' ? modelRequests.costMicroCny : modelRequests.costMicroUsd;
        const [agg] = await db
          .select({ spent: sql<number>`coalesce(sum(${spentColumn}), 0)::float8` })
          .from(modelRequests)
          .where(
            and(
              eq(modelRequests.userId, input.userId),
              eq(modelRequests.providerScope, 'platform'),
              eq(modelRequests.status, 'succeeded'),
              eq(modelRequests.billingCurrency, input.billingCurrency),
              gte(modelRequests.createdAt, start),
              lt(modelRequests.createdAt, end),
            ),
          );
        const spent = Number(agg?.spent ?? 0);
        if (spent >= capMicro) {
          return {
            ok: false,
            status: 429,
            code: 'QUOTA_EXCEEDED',
            message: `本月平台模型 ${input.billingCurrency} 额度已达上限（已用 ${formatMicroMoney(spent, input.billingCurrency)} / 上限 ${formatMicroMoney(capMicro, input.billingCurrency)}），可切换个人自带模型继续使用`,
          };
        }
      }
    }
  }

  // Enterprise-level budget applies to its own workspace calls according to enterpriseApplyScope.
  if (enterpriseBudget && enterpriseBudget.blockOnCap && input.billingCurrency) {
    const applies =
      enterpriseBudget.enterpriseApplyScope === 'all' || input.providerScope === 'platform';
    if (applies) {
      const capMicro =
        input.billingCurrency === 'CNY'
          ? enterpriseBudget.monthlyCnyCapMicro
          : enterpriseBudget.monthlyUsdCapMicro;
      if (capMicro !== null && capMicro !== undefined) {
        const spentColumn =
          input.billingCurrency === 'CNY' ? modelRequests.costMicroCny : modelRequests.costMicroUsd;
        const spendConds = [
          eq(modelRequests.enterpriseId, input.enterpriseId),
          eq(modelRequests.status, 'succeeded'),
          eq(modelRequests.billingCurrency, input.billingCurrency),
          gte(modelRequests.createdAt, start),
          lt(modelRequests.createdAt, end),
        ];
        if (enterpriseBudget.enterpriseApplyScope === 'platform_only') {
          spendConds.push(eq(modelRequests.providerScope, 'platform'));
        }
        const [agg] = await db
          .select({ spent: sql<number>`coalesce(sum(${spentColumn}), 0)::float8` })
          .from(modelRequests)
          .where(and(...spendConds));
        const spent = Number(agg?.spent ?? 0);
        if (spent >= capMicro) {
          return {
            ok: false,
            status: 429,
            code: 'QUOTA_EXCEEDED',
            message: `当前 AI 公司本月 ${input.billingCurrency} 预算已达上限（已用 ${formatMicroMoney(spent, input.billingCurrency)} / 上限 ${formatMicroMoney(capMicro, input.billingCurrency)}），请调整公司预算后再调用`,
          };
        }
      }
    }
  }

  return { ok: true };
}

async function handleSyncProviderBalance(
  req: IncomingMessage,
  res: ServerResponse,
  opts: GatewayServerOptions,
  providerId: string,
): Promise<void> {
  const body = await readJsonBody<{ fetchedById?: string }>(req);
  const [provider] = await opts.db
    .select()
    .from(modelProviders)
    .where(eq(modelProviders.id, providerId));
  if (!provider) {
    sendError(res, 404, 'NOT_FOUND', '模型提供商不存在');
    return;
  }

  const apiKey = provider.encryptedApiKey
    ? decryptSecret(provider.encryptedApiKey, opts.masterKeyHex)
    : null;
  const result = await fetchProviderBalance({
    providerKind: provider.providerKind as ModelProviderKind,
    vendor: provider.vendor as ModelVendor,
    baseUrl: provider.baseUrl,
    apiKey,
  });

  if (!result.supported) {
    sendJson(res, 200, { supported: false, snapshot: null, message: result.message });
    return;
  }

  const [snapshot] = await opts.db
    .insert(vendorBalanceSnapshots)
    .values({
      providerId: provider.id,
      vendor: provider.vendor,
      currency: result.currency,
      totalBalanceMicro: result.totalBalanceMicro,
      grantedBalanceMicro: result.grantedBalanceMicro,
      toppedUpBalanceMicro: result.toppedUpBalanceMicro,
      rawJson: result.rawJson,
      fetchedById: body.fetchedById ?? 'admin',
    })
    .returning();

  sendJson(res, 200, {
    supported: true,
    snapshot,
    message: result.message,
  });
}

async function handleInfer(
  req: IncomingMessage,
  res: ServerResponse,
  opts: GatewayServerOptions,
): Promise<void> {
  const body = await readJsonBody<{
    enterpriseId: string;
    userId?: string;
    providerId?: string;
    routingPurpose?: 'chat' | 'reasoning' | 'vision';
    requestKind?: ModelRequestKind;
    projectCode?: string;
    campaignId?: string;
    requestId: string;
    purpose: string;
    model?: string;
    systemPrompt?: string;
    prompt: string;
    images?: ProviderImagePart[];
    maxTokens?: number;
    temperature?: number;
  }>(req);

  const [existing] = await opts.db
    .select()
    .from(modelRequests)
    .where(and(eq(modelRequests.enterpriseId, body.enterpriseId), eq(modelRequests.requestId, body.requestId)));

  if (existing) {
    if (existing.status === 'succeeded') {
      sendJson(res, 200, { request: existing, idempotent: true });
      return;
    }
    const reasonMap: Record<string, string> = {
      in_flight: '相同 requestId 正在执行中，请勿重复提交',
      unknown: '相同 requestId 上次调用结果不确定（unknown），需人工核对，禁止盲目重试',
      failed: '相同 requestId 上次调用已失败，请更换新的 requestId 后重试',
    };
    sendError(res, 409, 'CONFLICT', reasonMap[existing.status] ?? 'requestId 已存在');
    return;
  }

  const resolved = await resolveProviderForInfer(opts.db, body.enterpriseId, {
    userId: body.userId,
    providerId: body.providerId,
    routingPurpose: body.routingPurpose,
  });
  if (!resolved.ok) {
    sendError(res, resolved.status, resolved.code, resolved.message);
    return;
  }
  const provider = resolved.provider;
  const targetModel = body.model?.trim() || provider.defaultModel;
  const requestKind: ModelRequestKind = body.requestKind ?? body.routingPurpose ?? 'chat';

  const referenceCatalog = await loadReferencePriceRules(opts.db);
  const resolvedPricing = resolveEffectivePricing({
    vendor: provider.vendor,
    providerKind: provider.providerKind,
    model: targetModel,
    requestKind,
    customPricing: provider.pricingJson,
    referenceCatalog,
  });

  const guard = await enforceSpendBudgetsBeforeCall(opts.db, {
    enterpriseId: body.enterpriseId,
    userId: body.userId,
    providerScope: provider.scope,
    billingCurrency: resolvedPricing.billingCurrency,
  });
  if (!guard.ok) {
    sendError(res, guard.status, guard.code, guard.message);
    return;
  }

  let inFlightRow: typeof modelRequests.$inferSelect;
  try {
    const [inserted] = await opts.db
      .insert(modelRequests)
      .values({
        enterpriseId: body.enterpriseId,
        providerId: provider.id,
        userId: body.userId ?? null,
        providerScope: provider.scope,
        vendor: provider.vendor,
        requestKind,
        projectCode: body.projectCode ?? null,
        campaignId: body.campaignId ?? null,
        requestId: body.requestId,
        purpose: body.purpose,
        model: targetModel,
        status: 'in_flight',
        billingCurrency: resolvedPricing.billingCurrency,
        pricingSource: resolvedPricing.pricingSource,
        pricingSnapshotJson: resolvedPricing.pricingSnapshot,
      })
      .returning();
    if (!inserted) {
      throw new Error('创建推理回执失败');
    }
    inFlightRow = inserted;
  } catch (error) {
    if (isPgUniqueViolation(error)) {
      sendError(res, 409, 'CONFLICT', '相同 requestId 正在并发提交，请稍后查询回执');
      return;
    }
    throw error;
  }

  const apiKey = provider.encryptedApiKey
    ? decryptSecret(provider.encryptedApiKey, opts.masterKeyHex)
    : null;
  const result = await invokeProvider(
    {
      providerKind: provider.providerKind as ModelProviderKind,
      vendor: provider.vendor as ModelVendor,
      purposeScope: provider.purposeScope as ModelPurposeScope,
      name: provider.name,
      baseUrl: provider.baseUrl,
      model: targetModel,
      apiKey,
    },
    {
      systemPrompt: body.systemPrompt,
      prompt: body.prompt,
      images: body.images,
      maxTokens: body.maxTokens,
      temperature: body.temperature,
    },
  );

  const completedAt = new Date();
  let patch: Partial<typeof modelRequests.$inferInsert>;
  if (result.outcome === 'succeeded') {
    const cost = calculateUsageCost(
      {
        requestKind,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        cacheReadTokens: result.cacheReadTokens,
        cacheWriteTokens: result.cacheWriteTokens,
      },
      resolvedPricing,
    );
    patch = {
      status: 'succeeded',
      responseText: result.responseText,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      cacheReadTokens: result.cacheReadTokens,
      cacheWriteTokens: result.cacheWriteTokens,
      reasoningTokens: result.reasoningTokens,
      latencyMs: result.latencyMs,
      billingCurrency: cost.billingCurrency,
      costMicroCny: cost.costMicroCny,
      costMicroUsd: cost.costMicroUsd,
      pricingSource: cost.pricingSource,
      pricingSnapshotJson: cost.pricingSnapshot,
      finishReason: result.finishReason,
      completedAt,
    };
  } else {
    patch = {
      status: result.outcome,
      errorMessage: result.errorMessage,
      completedAt,
    };
  }

  const [finalRow] = await opts.db
    .update(modelRequests)
    .set(patch)
    .where(eq(modelRequests.id, inFlightRow.id))
    .returning();

  const reasoningText = result.outcome === 'succeeded' ? (result.reasoningText ?? null) : null;
  sendJson(res, 200, { request: finalRow, idempotent: false, reasoningText });
}

async function handleInferStream(
  req: IncomingMessage,
  res: ServerResponse,
  opts: GatewayServerOptions,
): Promise<void> {
  const body = await readJsonBody<{
    enterpriseId: string;
    userId?: string;
    providerId?: string;
    routingPurpose?: 'chat' | 'reasoning' | 'vision';
    requestKind?: ModelRequestKind;
    projectCode?: string;
    campaignId?: string;
    requestId: string;
    purpose: string;
    model?: string;
    systemPrompt?: string;
    prompt: string;
    images?: ProviderImagePart[];
    maxTokens?: number;
    temperature?: number;
  }>(req);

  const [existing] = await opts.db
    .select()
    .from(modelRequests)
    .where(and(eq(modelRequests.enterpriseId, body.enterpriseId), eq(modelRequests.requestId, body.requestId)));

  if (existing) {
    if (existing.status === 'succeeded') {
      sendJson(res, 200, { request: existing, idempotent: true });
      return;
    }
    const reasonMap: Record<string, string> = {
      in_flight: '相同 requestId 正在执行中，请勿重复提交',
      unknown: '相同 requestId 上次调用结果不确定（unknown），需人工核对，禁止盲目重试',
      failed: '相同 requestId 上次调用已失败，请更换新的 requestId 后重试',
    };
    sendError(res, 409, 'CONFLICT', reasonMap[existing.status] ?? 'requestId 已存在');
    return;
  }

  const resolved = await resolveProviderForInfer(opts.db, body.enterpriseId, {
    userId: body.userId,
    providerId: body.providerId,
    routingPurpose: body.routingPurpose,
  });
  if (!resolved.ok) {
    sendError(res, resolved.status, resolved.code, resolved.message);
    return;
  }
  const provider = resolved.provider;
  const targetModel = body.model?.trim() || provider.defaultModel;
  const requestKind: ModelRequestKind = body.requestKind ?? body.routingPurpose ?? 'chat';

  const referenceCatalog = await loadReferencePriceRules(opts.db);
  const resolvedPricing = resolveEffectivePricing({
    vendor: provider.vendor,
    providerKind: provider.providerKind,
    model: targetModel,
    requestKind,
    customPricing: provider.pricingJson,
    referenceCatalog,
  });

  const guard = await enforceSpendBudgetsBeforeCall(opts.db, {
    enterpriseId: body.enterpriseId,
    userId: body.userId,
    providerScope: provider.scope,
    billingCurrency: resolvedPricing.billingCurrency,
  });
  if (!guard.ok) {
    sendError(res, guard.status, guard.code, guard.message);
    return;
  }

  let inFlightRow: typeof modelRequests.$inferSelect;
  try {
    const [inserted] = await opts.db
      .insert(modelRequests)
      .values({
        enterpriseId: body.enterpriseId,
        providerId: provider.id,
        userId: body.userId ?? null,
        providerScope: provider.scope,
        vendor: provider.vendor,
        requestKind,
        projectCode: body.projectCode ?? null,
        campaignId: body.campaignId ?? null,
        requestId: body.requestId,
        purpose: body.purpose,
        model: targetModel,
        status: 'in_flight',
        billingCurrency: resolvedPricing.billingCurrency,
        pricingSource: resolvedPricing.pricingSource,
        pricingSnapshotJson: resolvedPricing.pricingSnapshot,
      })
      .returning();
    if (!inserted) {
      throw new Error('创建流式推理回执失败');
    }
    inFlightRow = inserted;
  } catch (error) {
    if (isPgUniqueViolation(error)) {
      sendError(res, 409, 'CONFLICT', '相同 requestId 正在并发提交，请稍后查询回执');
      return;
    }
    throw error;
  }

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  const writeSse = (event: string, data: unknown) => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const apiKey = provider.encryptedApiKey
    ? decryptSecret(provider.encryptedApiKey, opts.masterKeyHex)
    : null;
  const result = await invokeProviderStream(
    {
      providerKind: provider.providerKind as ModelProviderKind,
      vendor: provider.vendor as ModelVendor,
      purposeScope: provider.purposeScope as ModelPurposeScope,
      name: provider.name,
      baseUrl: provider.baseUrl,
      model: targetModel,
      apiKey,
    },
    {
      systemPrompt: body.systemPrompt,
      prompt: body.prompt,
      images: body.images,
      maxTokens: body.maxTokens,
      temperature: body.temperature,
    },
    (delta) => writeSse('delta', delta),
  );

  const completedAt = new Date();
  let patch: Partial<typeof modelRequests.$inferInsert>;
  if (result.outcome === 'succeeded') {
    const cost = calculateUsageCost(
      {
        requestKind,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        cacheReadTokens: result.cacheReadTokens,
        cacheWriteTokens: result.cacheWriteTokens,
      },
      resolvedPricing,
    );
    patch = {
      status: 'succeeded',
      responseText: result.responseText,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      cacheReadTokens: result.cacheReadTokens,
      cacheWriteTokens: result.cacheWriteTokens,
      reasoningTokens: result.reasoningTokens,
      latencyMs: result.latencyMs,
      billingCurrency: cost.billingCurrency,
      costMicroCny: cost.costMicroCny,
      costMicroUsd: cost.costMicroUsd,
      pricingSource: cost.pricingSource,
      pricingSnapshotJson: cost.pricingSnapshot,
      finishReason: result.finishReason,
      completedAt,
    };
  } else {
    patch = {
      status: result.outcome,
      errorMessage: result.errorMessage,
      completedAt,
    };
  }

  const [finalRow] = await opts.db
    .update(modelRequests)
    .set(patch)
    .where(eq(modelRequests.id, inFlightRow.id))
    .returning();

  const reasoningText = result.outcome === 'succeeded' ? (result.reasoningText ?? null) : null;
  writeSse('done', { request: finalRow, idempotent: false, reasoningText });
  res.end();
}

async function resolveMediaProvider(
  db: AppDatabase,
  enterpriseId: string,
  kind: 'audio' | 'video',
  options: { userId?: string; providerId?: string },
): Promise<ProviderResolution> {
  const label = kind === 'audio' ? '音频/语音' : '视频生成';
  const matchesCap = (row: typeof modelProviders.$inferSelect) => {
    const caps = deriveModelCapabilities({
      vendor: row.vendor as ModelVendor,
      model: row.defaultModel,
      purposeScope: row.purposeScope as ModelPurposeScope,
      reasoningMode: row.reasoningMode as ModelReasoningMode,
    });
    return kind === 'audio' ? caps.audio : caps.video;
  };
  const defaultOrder =
    kind === 'audio'
      ? desc(modelProviders.isAudioDefault)
      : desc(modelProviders.isVideoDefault);

  if (options.providerId) {
    const row = await selectProviderWithConnectionById(db, options.providerId);
    if (!row || !isProviderAccessible(row, enterpriseId, options.userId)) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: `无权访问指定的${label}模型` };
    }
    if (!isProviderEffectivelyEnabled(row)) {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: row.connectionEnabled === false
          ? `所属供应商已停用，严禁静默切换计费来源`
          : `指定的${label}模型已停用，严禁静默切换计费来源`,
      };
    }
    if (!matchesCap(row)) {
      return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `指定的模型不支持${label}` };
    }
    return { ok: true, provider: row };
  }

  const [entSaved] = await db
    .select()
    .from(enterpriseModelDefaults)
    .where(eq(enterpriseModelDefaults.enterpriseId, enterpriseId));

  if (entSaved) {
    const visibleRows = await selectProvidersWithConnection(
      db,
      or(
        and(eq(modelProviders.scope, 'enterprise'), eq(modelProviders.enterpriseId, enterpriseId)),
        and(eq(modelProviders.scope, 'platform'), eq(modelProviders.enabled, true)),
      ),
      [defaultOrder, desc(modelProviders.createdAt)],
    );

    const computed = computeModelDefaults(
      visibleRows.map((row) => ({
        id: row.id,
        scope: row.scope as ModelProviderScope,
        enabled: isProviderEffectivelyEnabled(row),
        isDefault: row.isDefault,
        isReasoningDefault: row.isReasoningDefault,
        isVisionDefault: row.isVisionDefault,
        isImageDefault: row.isImageDefault,
        isVideoDefault: row.isVideoDefault,
        isAudioDefault: row.isAudioDefault,
        capabilities: deriveModelCapabilities({
          vendor: row.vendor as ModelVendor,
          model: row.defaultModel,
          purposeScope: row.purposeScope as ModelPurposeScope,
          reasoningMode: row.reasoningMode as ModelReasoningMode,
        }),
      })),
      {
        mode: normalizeModelDefaultMode(entSaved.mode),
        version: entSaved.version,
        choices: {
          chat: entSaved.chatProviderId,
          reasoning: entSaved.reasoningProviderId,
          vision: entSaved.visionProviderId,
          image: entSaved.imageProviderId,
          video: entSaved.videoProviderId,
          audio: entSaved.audioProviderId,
        },
      },
    );

    if (computed.invalidPurposes.includes(kind)) {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: `公司默认${label}模型或其所属供应商已停用或不可用，请在公司模型配置中重新选择`,
      };
    }
    const chosenId = computed.effective[kind];
    if (chosenId) {
      const chosen = visibleRows.find((r) => r.id === chosenId && isProviderEffectivelyEnabled(r));
      if (chosen) return { ok: true, provider: chosen };
    }
    const usableEnt = visibleRows.find((r) => r.scope === 'enterprise' && isProviderEffectivelyEnabled(r) && matchesCap(r));
    if (usableEnt) return { ok: true, provider: usableEnt };
  } else {
    const entRows = await selectProvidersWithConnection(
      db,
      and(
        eq(modelProviders.scope, 'enterprise'),
        eq(modelProviders.enterpriseId, enterpriseId),
        eq(modelProviders.enabled, true),
      ),
      [defaultOrder, desc(modelProviders.createdAt)],
    );
    const usableEnt = entRows.find((r) => isProviderEffectivelyEnabled(r) && matchesCap(r));
    if (usableEnt) return { ok: true, provider: usableEnt };
  }

  const platformRows = await selectProvidersWithConnection(
    db,
    and(eq(modelProviders.scope, 'platform'), eq(modelProviders.enabled, true)),
    [defaultOrder, desc(modelProviders.createdAt)],
  );

  const usable = platformRows.find((r) => isProviderEffectivelyEnabled(r) && matchesCap(r));
  if (!usable) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: `请先在公司模型配置中添加并启用默认${label}模型（支持零费用 synthetic_mock 测试）`,
    };
  }
  return { ok: true, provider: usable };
}

async function handleGenerateMedia(
  req: IncomingMessage,
  res: ServerResponse,
  opts: GatewayServerOptions,
  kind: 'audio' | 'video',
): Promise<void> {
  const body = await readJsonBody<{
    enterpriseId: string;
    userId?: string;
    providerId?: string;
    projectCode?: string;
    campaignId?: string;
    requestId: string;
    purpose: string;
    prompt: string;
    voice?: string;
    delivery?: { speed?: number; emotion?: string };
    durationSeconds?: number;
    firstFrameBase64?: string;
    firstFrameMimeType?: string;
    aspectRatio?: 'landscape' | 'portrait';
  }>(req);

  const [existing] = await opts.db
    .select()
    .from(modelRequests)
    .where(and(eq(modelRequests.enterpriseId, body.enterpriseId), eq(modelRequests.requestId, body.requestId)));
  if (existing) {
    sendError(res, 409, 'CONFLICT', '相同 requestId 的媒体生成请求已存在，请更换新的 requestId');
    return;
  }

  const resolved = await resolveMediaProvider(opts.db, body.enterpriseId, kind, {
    userId: body.userId,
    providerId: body.providerId,
  });
  if (!resolved.ok) {
    sendError(res, resolved.status, resolved.code, resolved.message);
    return;
  }
  const provider = resolved.provider;
  const targetModel = provider.defaultModel;

  const referenceCatalog = await loadReferencePriceRules(opts.db);
  const resolvedPricing = resolveEffectivePricing({
    vendor: provider.vendor,
    providerKind: provider.providerKind,
    model: targetModel,
    requestKind: kind,
    customPricing: provider.pricingJson,
    referenceCatalog,
  });

  const guard = await enforceSpendBudgetsBeforeCall(opts.db, {
    enterpriseId: body.enterpriseId,
    userId: body.userId,
    providerScope: provider.scope,
    billingCurrency: resolvedPricing.billingCurrency,
  });
  if (!guard.ok) {
    sendError(res, guard.status, guard.code, guard.message);
    return;
  }

  let inFlightRow: typeof modelRequests.$inferSelect;
  try {
    const [inserted] = await opts.db
      .insert(modelRequests)
      .values({
        enterpriseId: body.enterpriseId,
        providerId: provider.id,
        userId: body.userId ?? null,
        providerScope: provider.scope,
        vendor: provider.vendor,
        requestKind: kind,
        projectCode: body.projectCode ?? null,
        campaignId: body.campaignId ?? null,
        requestId: body.requestId,
        purpose: body.purpose,
        model: targetModel,
        status: 'in_flight',
        billingCurrency: resolvedPricing.billingCurrency,
        pricingSource: resolvedPricing.pricingSource,
        pricingSnapshotJson: resolvedPricing.pricingSnapshot,
      })
      .returning();
    if (!inserted) throw new Error('创建媒体生成回执失败');
    inFlightRow = inserted;
  } catch (error) {
    if (isPgUniqueViolation(error)) {
      sendError(res, 409, 'CONFLICT', '相同 requestId 正在并发提交，请稍后重试');
      return;
    }
    throw error;
  }

  const apiKey = provider.encryptedApiKey
    ? decryptSecret(provider.encryptedApiKey, opts.masterKeyHex)
    : null;
  const target = {
    providerKind: provider.providerKind as ModelProviderKind,
    vendor: provider.vendor as ModelVendor,
    purposeScope: provider.purposeScope as ModelPurposeScope,
    name: provider.name,
    baseUrl: provider.baseUrl,
    model: targetModel,
    apiKey,
  };

  const result =
    kind === 'audio'
      ? await generateProviderAudio(target, {
          text: body.prompt,
          voice: body.voice,
          delivery: sanitizeDelivery(body.delivery),
        })
      : await generateProviderVideo(target, {
          prompt: body.prompt,
          durationSeconds: body.durationSeconds,
          firstFrameBase64: body.firstFrameBase64,
          firstFrameMimeType: body.firstFrameMimeType,
          aspectRatio: body.aspectRatio,
        });

  const completedAt = new Date();
  if (result.outcome === 'succeeded') {
    const cost = calculateUsageCost(
      {
        requestKind: kind,
        mediaDurationSec: kind === 'video' ? result.durationSeconds : 0,
        audioChars: kind === 'audio' ? body.prompt.length : 0,
      },
      resolvedPricing,
    );
    const [finalRow] = await opts.db
      .update(modelRequests)
      .set({
        status: 'succeeded',
        responseText: `${kind}:${result.mimeType}`,
        mediaDurationSec: kind === 'video' ? result.durationSeconds : 0,
        audioChars: kind === 'audio' ? body.prompt.length : 0,
        latencyMs: result.latencyMs,
        billingCurrency: cost.billingCurrency,
        costMicroCny: cost.costMicroCny,
        costMicroUsd: cost.costMicroUsd,
        pricingSource: cost.pricingSource,
        pricingSnapshotJson: cost.pricingSnapshot,
        finishReason: `${kind}_generated`,
        completedAt,
      })
      .where(eq(modelRequests.id, inFlightRow.id))
      .returning();
    sendJson(res, 200, {
      request: finalRow,
      mediaBase64: result.mediaBase64,
      mimeType: result.mimeType,
      durationSeconds: result.durationSeconds,
    });
    return;
  }

  await opts.db
    .update(modelRequests)
    .set({
      status: result.outcome,
      errorMessage: result.errorMessage,
      completedAt,
    })
    .where(eq(modelRequests.id, inFlightRow.id));

  sendError(
    res,
    result.outcome === 'unknown' ? 504 : 400,
    result.outcome === 'unknown' ? 'RETRYABLE_INFRA_ERROR' : 'PERMANENT_FAILURE',
    result.errorMessage,
  );
}

async function resolveImageProvider(
  db: AppDatabase,
  enterpriseId: string,
  options: { userId?: string; providerId?: string },
): Promise<
  | { ok: true; provider: typeof modelProviders.$inferSelect }
  | { ok: false; status: number; code: string; message: string }
> {
  if (options.providerId) {
    const row = await selectProviderWithConnectionById(db, options.providerId);
    if (!row || !isProviderAccessible(row, enterpriseId, options.userId)) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: '无权访问指定的生图模型' };
    }
    if (!isProviderEffectivelyEnabled(row)) {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: row.connectionEnabled === false
          ? '所属供应商已停用，严禁静默切换计费来源，请重新启用供应商或选择其他生图模型'
          : '指定的生图模型已停用，严禁静默切换计费来源，请重新启用或选择其他生图模型',
      };
    }
    const caps = deriveModelCapabilities({
      vendor: row.vendor as ModelVendor,
      model: row.defaultModel,
      purposeScope: row.purposeScope as ModelPurposeScope,
      reasoningMode: row.reasoningMode as ModelReasoningMode,
    });
    if (!caps.image) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_ERROR',
        message: '指定的模型不支持图片生成，请选择生图模型',
      };
    }
    return { ok: true, provider: row };
  }

  // 1. Company-level defaults take highest precedence (REQ-027).
  const [entSaved] = await db
    .select()
    .from(enterpriseModelDefaults)
    .where(eq(enterpriseModelDefaults.enterpriseId, enterpriseId));

  if (entSaved) {
    const visibleRows = await selectProvidersWithConnection(
      db,
      or(
        and(eq(modelProviders.scope, 'enterprise'), eq(modelProviders.enterpriseId, enterpriseId)),
        and(eq(modelProviders.scope, 'platform'), eq(modelProviders.enabled, true)),
      ),
      [desc(modelProviders.isImageDefault), desc(modelProviders.createdAt)],
    );

    const computed = computeModelDefaults(
      visibleRows.map((row) => ({
        id: row.id,
        scope: row.scope as ModelProviderScope,
        enabled: isProviderEffectivelyEnabled(row),
        isDefault: row.isDefault,
        isReasoningDefault: row.isReasoningDefault,
        isVisionDefault: row.isVisionDefault,
        isImageDefault: row.isImageDefault,
        isVideoDefault: row.isVideoDefault,
        isAudioDefault: row.isAudioDefault,
        capabilities: deriveModelCapabilities({
          vendor: row.vendor as ModelVendor,
          model: row.defaultModel,
          purposeScope: row.purposeScope as ModelPurposeScope,
          reasoningMode: row.reasoningMode as ModelReasoningMode,
        }),
      })),
      {
        mode: normalizeModelDefaultMode(entSaved.mode),
        version: entSaved.version,
        choices: {
          chat: entSaved.chatProviderId,
          reasoning: entSaved.reasoningProviderId,
          vision: entSaved.visionProviderId,
          image: entSaved.imageProviderId,
          video: entSaved.videoProviderId,
          audio: entSaved.audioProviderId,
        },
      },
    );

    if (computed.invalidPurposes.includes('image')) {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: '公司默认生图模型或其所属供应商已停用或不可用，请在公司模型配置中重新选择后再生成',
      };
    }
    const chosenId = computed.effective.image;
    if (chosenId) {
      const chosen = visibleRows.find((r) => r.id === chosenId && isProviderEffectivelyEnabled(r));
      if (chosen) return { ok: true, provider: chosen };
    }
    const usableEnt = visibleRows.find(
      (row) =>
        row.scope === 'enterprise' &&
        isProviderEffectivelyEnabled(row) &&
        deriveModelCapabilities({
          vendor: row.vendor as ModelVendor,
          model: row.defaultModel,
          purposeScope: row.purposeScope as ModelPurposeScope,
          reasoningMode: row.reasoningMode as ModelReasoningMode,
        }).image,
    );
    if (usableEnt) return { ok: true, provider: usableEnt };
  } else {
    const entImageRows = await selectProvidersWithConnection(
      db,
      and(
        eq(modelProviders.scope, 'enterprise'),
        eq(modelProviders.enterpriseId, enterpriseId),
        eq(modelProviders.enabled, true),
      ),
      [desc(modelProviders.isImageDefault), desc(modelProviders.createdAt)],
    );
    const usableEnt = entImageRows.find((row) =>
      isProviderEffectivelyEnabled(row) &&
      deriveModelCapabilities({
        vendor: row.vendor as ModelVendor,
        model: row.defaultModel,
        purposeScope: row.purposeScope as ModelPurposeScope,
        reasoningMode: row.reasoningMode as ModelReasoningMode,
      }).image,
    );
    if (usableEnt) return { ok: true, provider: usableEnt };
  }

  // 2. Legacy backward-compatible personal defaults / providers.
  if (options.userId) {
    const [saved] = await db
      .select()
      .from(accountModelDefaults)
      .where(eq(accountModelDefaults.userId, options.userId));
    if (saved) {
      const visibleRows = await selectProvidersWithConnection(
        db,
        or(
          and(eq(modelProviders.scope, 'personal'), eq(modelProviders.ownerUserId, options.userId)),
          and(eq(modelProviders.scope, 'platform'), eq(modelProviders.enabled, true)),
        ),
        [desc(modelProviders.isImageDefault), desc(modelProviders.createdAt)],
      );

      const computed = computeModelDefaults(
        visibleRows.map((row) => ({
          id: row.id,
          scope: row.scope as ModelProviderScope,
          enabled: isProviderEffectivelyEnabled(row),
          isDefault: row.isDefault,
          isReasoningDefault: row.isReasoningDefault,
          isVisionDefault: row.isVisionDefault,
          isImageDefault: row.isImageDefault,
          isVideoDefault: row.isVideoDefault,
          isAudioDefault: row.isAudioDefault,
          capabilities: deriveModelCapabilities({
            vendor: row.vendor as ModelVendor,
            model: row.defaultModel,
            purposeScope: row.purposeScope as ModelPurposeScope,
            reasoningMode: row.reasoningMode as ModelReasoningMode,
          }),
        })),
        {
          mode: saved.mode as LegacyModelDefaultMode,
          version: saved.version,
          choices: {
            chat: saved.chatProviderId,
            reasoning: saved.reasoningProviderId,
            vision: saved.visionProviderId,
            image: saved.imageProviderId,
            video: saved.videoProviderId,
            audio: saved.audioProviderId,
          },
        },
      );

      // Never silently switch billing sources when an explicitly pinned image model becomes unavailable.
      if (computed.invalidPurposes.includes('image')) {
        return {
          ok: false,
          status: 409,
          code: 'CONFLICT',
          message: '账号默认生图模型或其所属供应商已停用或不可用，请在模型配置中重新选择后再生成',
        };
      }
      const chosenId = computed.effective.image;
      if (chosenId) {
        const chosen = visibleRows.find((r) => r.id === chosenId && isProviderEffectivelyEnabled(r));
        if (chosen) return { ok: true, provider: chosen };
      }
    }

    const personalRows = await selectProvidersWithConnection(
      db,
      and(
        eq(modelProviders.scope, 'personal'),
        eq(modelProviders.ownerUserId, options.userId),
        eq(modelProviders.enabled, true),
      ),
      [desc(modelProviders.isImageDefault), desc(modelProviders.createdAt)],
    );
    const usablePersonal = personalRows.find((row) =>
      isProviderEffectivelyEnabled(row) &&
      deriveModelCapabilities({
        vendor: row.vendor as ModelVendor,
        model: row.defaultModel,
        purposeScope: row.purposeScope as ModelPurposeScope,
        reasoningMode: row.reasoningMode as ModelReasoningMode,
      }).image,
    );
    if (usablePersonal) return { ok: true, provider: usablePersonal };
  }

  const platformRows = await selectProvidersWithConnection(
    db,
    and(eq(modelProviders.scope, 'platform'), eq(modelProviders.enabled, true)),
    [desc(modelProviders.isImageDefault), desc(modelProviders.createdAt)],
  );

  const usable = platformRows.find((row) =>
    isProviderEffectivelyEnabled(row) &&
    deriveModelCapabilities({
      vendor: row.vendor as ModelVendor,
      model: row.defaultModel,
      purposeScope: row.purposeScope as ModelPurposeScope,
      reasoningMode: row.reasoningMode as ModelReasoningMode,
    }).image,
  );

  if (!usable) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: '请先在公司模型配置中添加并选择默认图片生成模型（如千问万相、OpenAI 或零费用合成模拟）',
    };
  }
  return { ok: true, provider: usable };
}

async function handleGenerateImage(
  req: IncomingMessage,
  res: ServerResponse,
  opts: GatewayServerOptions,
) {
  const body = await readJsonBody<{
    enterpriseId: string;
    userId?: string;
    providerId?: string;
    projectCode?: string;
    campaignId?: string;
    requestId: string;
    purpose: string;
    prompt: string;
    aspectRatio?: ImageAspectRatio;
    referenceImageBase64?: string;
    referenceImageMimeType?: 'image/png' | 'image/jpeg' | 'image/webp';
    referenceImages?: Array<{
      base64: string;
      mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
    }>;
  }>(req);

  const allowedRefMime = new Set(['image/png', 'image/jpeg', 'image/webp']);
  const validateRefImage = (base64: unknown, mimeType: unknown, label: string): string | null => {
    if (typeof base64 !== 'string' || !base64) {
      return `${label}数据不能为空`;
    }
    const approxBytes = Math.floor((base64.length * 3) / 4);
    if (approxBytes > 12 * 1024 * 1024) {
      return `${label}体积超过 12MB 上限`;
    }
    if (typeof mimeType !== 'string' || !allowedRefMime.has(mimeType)) {
      return `${label}格式仅支持 PNG / JPG / WebP`;
    }
    return null;
  };

  if (body.referenceImageBase64) {
    const err = validateRefImage(body.referenceImageBase64, body.referenceImageMimeType, '参考图');
    if (err) {
      sendError(res, 400, 'VALIDATION_ERROR', err);
      return;
    }
  }
  if (body.referenceImages !== undefined) {
    if (!Array.isArray(body.referenceImages)) {
      sendError(res, 400, 'VALIDATION_ERROR', 'referenceImages 必须是数组');
      return;
    }
    if (body.referenceImages.length > 4) {
      sendError(res, 400, 'VALIDATION_ERROR', '参考图最多支持 4 张');
      return;
    }
    for (let idx = 0; idx < body.referenceImages.length; idx += 1) {
      const ref = body.referenceImages[idx];
      const err = validateRefImage(ref?.base64, ref?.mimeType, `第 ${idx + 1} 张参考图`);
      if (err) {
        sendError(res, 400, 'VALIDATION_ERROR', err);
        return;
      }
    }
  }

  const [existing] = await opts.db
    .select()
    .from(modelRequests)
    .where(and(eq(modelRequests.enterpriseId, body.enterpriseId), eq(modelRequests.requestId, body.requestId)));
  if (existing) {
    sendError(res, 409, 'CONFLICT', '相同 requestId 的生图请求已存在，请更换新的 requestId');
    return;
  }

  const resolved = await resolveImageProvider(opts.db, body.enterpriseId, {
    userId: body.userId,
    providerId: body.providerId,
  });
  if (!resolved.ok) {
    sendError(res, resolved.status, resolved.code, resolved.message);
    return;
  }
  const provider = resolved.provider;
  const targetModel = provider.defaultModel;

  const referenceCatalog = await loadReferencePriceRules(opts.db);
  const resolvedPricing = resolveEffectivePricing({
    vendor: provider.vendor,
    providerKind: provider.providerKind,
    model: targetModel,
    requestKind: 'image',
    customPricing: provider.pricingJson,
    referenceCatalog,
  });

  const guard = await enforceSpendBudgetsBeforeCall(opts.db, {
    enterpriseId: body.enterpriseId,
    userId: body.userId,
    providerScope: provider.scope,
    billingCurrency: resolvedPricing.billingCurrency,
  });
  if (!guard.ok) {
    sendError(res, guard.status, guard.code, guard.message);
    return;
  }

  let inFlightRow: typeof modelRequests.$inferSelect;
  try {
    const [inserted] = await opts.db
      .insert(modelRequests)
      .values({
        enterpriseId: body.enterpriseId,
        providerId: provider.id,
        userId: body.userId ?? null,
        providerScope: provider.scope,
        vendor: provider.vendor,
        requestKind: 'image',
        projectCode: body.projectCode ?? null,
        campaignId: body.campaignId ?? null,
        requestId: body.requestId,
        purpose: body.purpose,
        model: targetModel,
        status: 'in_flight',
        billingCurrency: resolvedPricing.billingCurrency,
        pricingSource: resolvedPricing.pricingSource,
        pricingSnapshotJson: resolvedPricing.pricingSnapshot,
      })
      .returning();
    if (!inserted) throw new Error('创建生图回执失败');
    inFlightRow = inserted;
  } catch (error) {
    if (isPgUniqueViolation(error)) {
      sendError(res, 409, 'CONFLICT', '相同 requestId 正在并发提交，请稍后重试');
      return;
    }
    throw error;
  }

  const apiKey = provider.encryptedApiKey
    ? decryptSecret(provider.encryptedApiKey, opts.masterKeyHex)
    : null;
  const result = await generateProviderImage(
    {
      providerKind: provider.providerKind as ModelProviderKind,
      vendor: provider.vendor as ModelVendor,
      purposeScope: provider.purposeScope as ModelPurposeScope,
      name: provider.name,
      baseUrl: provider.baseUrl,
      model: targetModel,
      apiKey,
    },
    {
      prompt: body.prompt,
      aspectRatio: body.aspectRatio ?? '3:4',
      referenceImageBase64: body.referenceImageBase64,
      referenceImageMimeType: body.referenceImageMimeType,
      referenceImages: body.referenceImages,
    },
  );

  const completedAt = new Date();
  if (result.outcome === 'succeeded') {
    const imageCount = result.imageCount ?? 1;
    const cost = calculateUsageCost({ requestKind: 'image', imageCount }, resolvedPricing);
    const [finalRow] = await opts.db
      .update(modelRequests)
      .set({
        status: 'succeeded',
        responseText: `image:${result.mimeType}`,
        imageCount,
        latencyMs: result.latencyMs ?? 0,
        billingCurrency: cost.billingCurrency,
        costMicroCny: cost.costMicroCny,
        costMicroUsd: cost.costMicroUsd,
        pricingSource: cost.pricingSource,
        pricingSnapshotJson: cost.pricingSnapshot,
        finishReason: 'image_generated',
        completedAt,
      })
      .where(eq(modelRequests.id, inFlightRow.id))
      .returning();
    sendJson(res, 200, {
      request: finalRow,
      imageBase64: result.imageBase64,
      mimeType: result.mimeType,
      revisedPrompt: result.revisedPrompt ?? null,
    });
    return;
  }

  await opts.db
    .update(modelRequests)
    .set({
      status: result.outcome,
      errorMessage: result.errorMessage,
      completedAt,
    })
    .where(eq(modelRequests.id, inFlightRow.id));

  sendError(
    res,
    result.outcome === 'unknown' ? 504 : 400,
    result.outcome === 'unknown' ? 'RETRYABLE_INFRA_ERROR' : 'PERMANENT_FAILURE',
    result.errorMessage,
  );
}

export function buildGatewayServer(opts: GatewayServerOptions) {
  return createServer(async (req, res) => {
    const url = req.url?.split('?')[0] ?? '';
    const method = req.method ?? 'GET';

    if (url === '/health' && method === 'GET') {
      sendJson(res, 200, {
        status: 'ok',
        service: 'dofwd-company-model-gateway',
        stage: 'm5',
        keyReady: /^[a-f0-9]{64}$/.test(opts.masterKeyHex),
        timestamp: new Date().toISOString(),
      });
      return;
    }

    const proxyRoute = matchDshProxyRoute(url);
    if (proxyRoute) {
      try {
        await handleDshProxyRequest(
          req,
          res,
          {
            db: opts.db,
            masterKeyHex: opts.masterKeyHex,
            fetchImpl: opts.fetchImpl,
            loadReferencePriceRules,
            enforceSpendBudgetsBeforeCall,
          },
          proxyRoute,
        );
      } catch (error) {
        const msg = error instanceof Error ? error.message : '模型网关代理内部错误';
        sendError(res, 500, 'PERMANENT_FAILURE', msg);
      }
      return;
    }

    if (!url.startsWith('/internal/')) {
      sendError(res, 404, 'NOT_FOUND', '未知路径');
      return;
    }

    if (!isTokenValid(req.headers['x-gateway-token'], opts.internalToken)) {
      sendError(res, 401, 'UNAUTHORIZED', '模型网关内部鉴权失败');
      return;
    }

    try {
      if (url === '/internal/connections' && method === 'POST') {
        await handleCreateConnection(req, res, opts);
        return;
      }
      if (url === '/internal/connections/probe' && method === 'POST') {
        await handleProbeConnection(req, res, opts);
        return;
      }
      const connUpdateMatch = /^\/internal\/connections\/([0-9a-f-]+)$/i.exec(url);
      if (connUpdateMatch && connUpdateMatch[1] && method === 'PATCH') {
        await handleUpdateConnection(req, res, opts, connUpdateMatch[1]);
        return;
      }
      const connTestMatch = /^\/internal\/connections\/([0-9a-f-]+)\/test$/i.exec(url);
      if (connTestMatch && connTestMatch[1] && method === 'POST') {
        await handleTestConnection(res, opts, connTestMatch[1]);
        return;
      }
      const connSyncMatch = /^\/internal\/connections\/([0-9a-f-]+)\/sync-models$/i.exec(url);
      if (connSyncMatch && connSyncMatch[1] && method === 'POST') {
        await handleSyncConnectionModels(res, opts, connSyncMatch[1]);
        return;
      }
      const connEnsureMatch = /^\/internal\/connections\/([0-9a-f-]+)\/ensure-model$/i.exec(url);
      if (connEnsureMatch && connEnsureMatch[1] && method === 'POST') {
        await handleEnsureConnectionModel(req, res, opts, connEnsureMatch[1]);
        return;
      }
      if (url === '/internal/providers' && method === 'POST') {
        await handleCreateProvider(req, res, opts);
        return;
      }
      if (url === '/internal/providers/catalog' && method === 'POST') {
        await handleCatalog(req, res, opts);
        return;
      }
      if (url === '/internal/providers/probe' && method === 'POST') {
        await handleProbe(req, res, opts);
        return;
      }
      const updateMatch = /^\/internal\/providers\/([0-9a-f-]+)$/i.exec(url);
      if (updateMatch && updateMatch[1] && method === 'PATCH') {
        await handleUpdateProvider(req, res, opts, updateMatch[1]);
        return;
      }
      const testMatch = /^\/internal\/providers\/([0-9a-f-]+)\/test$/i.exec(url);
      if (testMatch && testMatch[1] && method === 'POST') {
        await handleTestProvider(res, opts, testMatch[1]);
        return;
      }
      const balanceMatch = /^\/internal\/providers\/([0-9a-f-]+)\/balance$/i.exec(url);
      if (balanceMatch && balanceMatch[1] && method === 'POST') {
        await handleSyncProviderBalance(req, res, opts, balanceMatch[1]);
        return;
      }
      if (url === '/internal/infer' && method === 'POST') {
        await handleInfer(req, res, opts);
        return;
      }
      if (url === '/internal/infer-stream' && method === 'POST') {
        await handleInferStream(req, res, opts);
        return;
      }
      if (url === '/internal/generate-image' && method === 'POST') {
        await handleGenerateImage(req, res, opts);
        return;
      }
      if (url === '/internal/generate-audio' && method === 'POST') {
        await handleGenerateMedia(req, res, opts, 'audio');
        return;
      }
      if (url === '/internal/generate-video' && method === 'POST') {
        await handleGenerateMedia(req, res, opts, 'video');
        return;
      }
      if (url === '/internal/speech/options' && method === 'POST') {
        await handleSpeechOptions(req, res, opts);
        return;
      }
      if (url === '/internal/speech/estimate' && method === 'POST') {
        await handleSpeechEstimate(req, res);
        return;
      }
      if (url === '/internal/speech/synthesize' && method === 'POST') {
        await handleSpeechSynthesize(req, res, opts);
        return;
      }
      if (url === '/internal/speech/transcribe' && method === 'POST') {
        await handleSpeechTranscribe(req, res, opts);
        return;
      }
      if (url === '/internal/web-search' && method === 'POST') {
        await handleNativeWebSearch(req, res, opts);
        return;
      }
      sendError(res, 404, 'NOT_FOUND', '未知内部接口');
    } catch (error) {
      const typed = error as { status?: number; code?: string; message?: string };
      const status = typed.status && typed.status >= 400 ? typed.status : 500;
      const code = typed.code ?? 'PERMANENT_FAILURE';
      const msg = error instanceof Error ? error.message : '模型网关内部错误';
      sendError(res, status, code, msg);
    }
  });
}

async function handleSpeechOptions(
  req: IncomingMessage,
  res: ServerResponse,
  opts: GatewayServerOptions,
): Promise<void> {
  const body = await readJsonBody<{ enterpriseId: string }>(req);
  const models: SpeechVoiceModelOption[] = [];

  const macVoices = await listMacOsVoices();
  if (macVoices.length > 0) {
    models.push({
      id: 'macos-speech',
      label: '本机免费语音（macOS say）',
      providerKind: 'local',
      vendor: 'local',
      isLocalFree: true,
      supportsDelivery: true,
      supportsTranscribe: false,
      voices: macVoices,
      rateHint: '本机零费用',
    });
  }

  models.push({
    id: 'synthetic-mock-speech',
    label: '零成本测试语音（合成音）',
    providerKind: 'synthetic_mock',
    vendor: 'synthetic_mock',
    isLocalFree: true,
    supportsDelivery: false,
    supportsTranscribe: true,
    voices: [{ id: 'mock-cn-1', label: '测试音色（CN）', locale: 'zh_CN' }],
    rateHint: '测试零费用',
  });

  const rows = await opts.db
    .select({
      id: modelProviders.id,
      vendor: modelProviders.vendor,
      providerKind: modelProviders.providerKind,
      purposeScope: modelProviders.purposeScope,
      name: modelProviders.name,
      defaultModel: modelProviders.defaultModel,
      connectionEnabled: modelConnections.enabled,
    })
    .from(modelProviders)
    .leftJoin(modelConnections, eq(modelProviders.connectionId, modelConnections.id))
    .where(
      and(
        eq(modelProviders.enabled, true),
        or(
          and(eq(modelProviders.scope, 'enterprise'), eq(modelProviders.enterpriseId, body.enterpriseId)),
          eq(modelProviders.scope, 'platform'),
        ),
      ),
    );

  for (const row of rows) {
    if (row.connectionEnabled === false) continue;
    if (row.purposeScope !== 'audio' && detectMediaKind(row.vendor, row.defaultModel) !== 'audio') {
      continue;
    }
    const vendor = row.vendor;
    const isMinimax = vendor === 'minimax';
    const isQwen = vendor === 'qwen';
    const isOpenai = vendor === 'openai';
    const voices = isMinimax
      ? [
          { id: 'male-qn-qingse', label: '青涩男声', locale: 'zh_CN' },
          { id: 'female-shaonv', label: '少女女声', locale: 'zh_CN' },
          { id: 'presenter_male', label: '播音男声', locale: 'zh_CN' },
          { id: 'presenter_female', label: '播音女声', locale: 'zh_CN' },
        ]
      : isQwen
        ? [
            { id: 'Cherry', label: 'Cherry（温柔女声）', locale: 'zh_CN' },
            { id: 'Ethan', label: 'Ethan（沉稳男声）', locale: 'zh_CN' },
          ]
        : isOpenai
          ? [
              { id: 'alloy', label: 'Alloy', locale: 'multi' },
              { id: 'nova', label: 'Nova', locale: 'multi' },
              { id: 'onyx', label: 'Onyx', locale: 'multi' },
              { id: 'shimmer', label: 'Shimmer', locale: 'multi' },
            ]
          : [{ id: 'default', label: '默认音色' }];

    models.push({
      id: row.defaultModel,
      label: `${row.name}（${row.defaultModel}）`,
      providerKind: row.providerKind === 'synthetic_mock' ? 'synthetic_mock' : 'cloud',
      providerId: row.id,
      vendor,
      isLocalFree: row.providerKind === 'synthetic_mock',
      supportsDelivery: isMinimax,
      supportsTranscribe: row.providerKind === 'synthetic_mock' || vendor === 'azure',
      voices,
      rateHint: row.providerKind === 'synthetic_mock' ? '测试零费用' : '按字符计费（确认后调用）',
    });
  }

  sendJson(res, 200, { models });
}

async function handleSpeechEstimate(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJsonBody<{
    modelId: string;
    text?: string;
    durationMs?: number;
    isLocalFree?: boolean;
  }>(req);
  sendJson(res, 200, buildSpeechEstimate(body));
}

async function handleSpeechSynthesize(
  req: IncomingMessage,
  res: ServerResponse,
  opts: GatewayServerOptions,
): Promise<void> {
  const body = await readJsonBody<{
    enterpriseId: string;
    userId?: string;
    providerId?: string;
    modelId: string;
    voiceId?: string;
    text: string;
    delivery?: { speed?: number; emotion?: string };
    submissionId: string;
    projectCode?: string;
    campaignId?: string;
  }>(req);

  if (body.modelId === 'macos-speech') {
    const out = await synthesizeLocalMacOsSpeech({
      text: body.text,
      voice: body.voiceId,
      delivery: body.delivery,
    });
    sendJson(res, 200, out);
    return;
  }

  if (body.modelId === 'synthetic-mock-speech') {
    const out = await synthesizeSyntheticMockSpeech({
      text: body.text,
      voice: body.voiceId,
    });
    sendJson(res, 200, out);
    return;
  }

  const [existing] = await opts.db
    .select()
    .from(modelRequests)
    .where(
      and(
        eq(modelRequests.enterpriseId, body.enterpriseId),
        eq(modelRequests.requestId, body.submissionId),
      ),
    );
  if (existing) {
    sendError(res, 409, 'CONFLICT', '相同 submissionId 的配音请求已存在，请勿重复扣费提交');
    return;
  }

  const resolved = await resolveMediaProvider(opts.db, body.enterpriseId, 'audio', {
    userId: body.userId,
    providerId: body.providerId,
  });
  if (!resolved.ok) {
    sendError(res, resolved.status, resolved.code, resolved.message);
    return;
  }
  const provider = resolved.provider;
  const referenceCatalog = await loadReferencePriceRules(opts.db);
  const resolvedPricing = resolveEffectivePricing({
    vendor: provider.vendor,
    providerKind: provider.providerKind,
    model: provider.defaultModel,
    requestKind: 'audio',
    customPricing: provider.pricingJson,
    referenceCatalog,
  });
  const guard = await enforceSpendBudgetsBeforeCall(opts.db, {
    enterpriseId: body.enterpriseId,
    userId: body.userId,
    providerScope: provider.scope,
    billingCurrency: resolvedPricing.billingCurrency,
  });
  if (!guard.ok) {
    sendError(res, guard.status, guard.code, guard.message);
    return;
  }

  const [inFlightRow] = await opts.db
    .insert(modelRequests)
    .values({
      enterpriseId: body.enterpriseId,
      providerId: provider.id,
      userId: body.userId ?? null,
      providerScope: provider.scope,
      vendor: provider.vendor,
      requestKind: 'audio',
      projectCode: body.projectCode ?? null,
      campaignId: body.campaignId ?? null,
      requestId: body.submissionId,
      purpose: 'video_studio_tts',
      model: provider.defaultModel,
      status: 'in_flight',
      billingCurrency: resolvedPricing.billingCurrency,
      pricingSource: resolvedPricing.pricingSource,
      pricingSnapshotJson: resolvedPricing.pricingSnapshot,
    })
    .returning();
  if (!inFlightRow) throw new Error('创建语音合成回执失败');

  const apiKey = provider.encryptedApiKey ? decryptSecret(provider.encryptedApiKey, opts.masterKeyHex) : null;
  const result = await generateProviderAudio(
    {
      providerKind: provider.providerKind as ModelProviderKind,
      vendor: provider.vendor as ModelVendor,
      purposeScope: provider.purposeScope as ModelPurposeScope,
      name: provider.name,
      baseUrl: provider.baseUrl,
      model: provider.defaultModel,
      apiKey,
    },
    { text: body.text, voice: body.voiceId, delivery: sanitizeDelivery(body.delivery) },
  );

  if (result.outcome !== 'succeeded') {
    await opts.db
      .update(modelRequests)
      .set({ status: result.outcome, errorMessage: result.errorMessage, completedAt: new Date() })
      .where(eq(modelRequests.id, inFlightRow.id));
    sendError(
      res,
      result.outcome === 'unknown' ? 504 : 400,
      result.outcome === 'unknown' ? 'RETRYABLE_INFRA_ERROR' : 'PERMANENT_FAILURE',
      result.errorMessage,
    );
    return;
  }

  const inputExt = result.mimeType === 'audio/mpeg' ? 'mp3' : 'wav';
  const { wavBuf, durationMs } = await normalizeAudioToWav48k(
    Buffer.from(result.mediaBase64, 'base64'),
    inputExt,
  );
  const cost = calculateUsageCost(
    { requestKind: 'audio', audioChars: body.text.length },
    resolvedPricing,
  );
  await opts.db
    .update(modelRequests)
    .set({
      status: 'succeeded',
      responseText: 'audio:audio/wav',
      audioChars: body.text.length,
      latencyMs: result.latencyMs,
      billingCurrency: cost.billingCurrency,
      costMicroCny: cost.costMicroCny,
      costMicroUsd: cost.costMicroUsd,
      pricingSource: cost.pricingSource,
      pricingSnapshotJson: cost.pricingSnapshot,
      finishReason: 'audio_generated',
      completedAt: new Date(),
    })
    .where(eq(modelRequests.id, inFlightRow.id));

  sendJson(res, 200, {
    wavBase64: wavBuf.toString('base64'),
    mimeType: 'audio/wav',
    durationMs,
    isLocalFree: provider.providerKind === 'synthetic_mock',
    costMicroUsd: cost.costMicroUsd,
    costMicroCny: cost.costMicroCny,
    modelId: provider.defaultModel,
    voiceId: body.voiceId || 'default',
  });
}

async function handleSpeechTranscribe(
  req: IncomingMessage,
  res: ServerResponse,
  opts: GatewayServerOptions,
): Promise<void> {
  const body = await readJsonBody<{
    enterpriseId: string;
    modelId?: string;
    textHint?: string;
    durationMs?: number;
    audioBase64?: string;
    submissionId: string;
  }>(req);

  const azureKey = process.env.AZURE_SPEECH_KEY;
  const azureRegion = process.env.AZURE_SPEECH_REGION;
  if (body.modelId === 'synthetic-mock-stt' || !azureKey || !azureRegion || !body.audioBase64) {
    void opts;
    sendJson(
      res,
      200,
      buildSyntheticTranscript({ text: body.textHint, durationMs: body.durationMs }),
    );
    return;
  }

  const audioBuf = Buffer.from(body.audioBase64, 'base64');
  const form = new FormData();
  form.append('audio', new Blob([audioBuf], { type: 'audio/wav' }), 'audio.wav');
  form.append('definition', JSON.stringify({ locales: ['zh-CN', 'en-US'], profanityFilterMode: 'None' }));
  const endpoint = `https://${azureRegion}.api.cognitive.microsoft.com/speechtotext/transcriptions:transcribe?api-version=2025-10-15`;
  const r = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Ocp-Apim-Subscription-Key': azureKey },
    body: form,
    signal: AbortSignal.timeout(60_000),
  });
  if (!r.ok) {
    const errText = await r.text().catch(() => '');
    sendError(res, 400, 'PERMANENT_FAILURE', `Azure 语音转写失败（HTTP ${r.status}）：${errText.slice(0, 200)}`);
    return;
  }
  const data = (await r.json()) as {
    durationMilliseconds?: number;
    combinedPhrases?: Array<{ text?: string }>;
    phrases?: Array<{
      text?: string;
      offsetMilliseconds?: number;
      durationMilliseconds?: number;
      words?: Array<{ text?: string; offsetMilliseconds?: number; durationMilliseconds?: number }>;
    }>;
  };
  const phrases = data.phrases ?? [];
  const words: Array<{ text: string; startMs: number; endMs: number }> = [];
  const cues: Array<{ startMs: number; endMs: number; text: string }> = [];
  for (const p of phrases) {
    const startMs = Math.max(0, Math.round(p.offsetMilliseconds ?? 0));
    const endMs = Math.max(startMs + 1, Math.round(startMs + (p.durationMilliseconds ?? 0)));
    if (p.text?.trim()) cues.push({ startMs, endMs, text: p.text.trim() });
    for (const w of p.words ?? []) {
      const ws = Math.max(0, Math.round(w.offsetMilliseconds ?? startMs));
      const we = Math.max(ws + 1, Math.round(ws + (w.durationMilliseconds ?? 80)));
      if (w.text) words.push({ text: w.text, startMs: ws, endMs: we });
    }
  }
  const durationMs = Math.max(100, Math.round(data.durationMilliseconds ?? body.durationMs ?? 1000));
  const est = buildSpeechEstimate({ modelId: 'azure-fast-2025-10-15', durationMs });
  sendJson(res, 200, {
    text: data.combinedPhrases?.map((x) => x.text ?? '').join(' ').trim() ?? cues.map((c) => c.text).join(' '),
    words,
    cues,
    durationMs,
    isLocalFree: false,
    costMicroUsd: est.estimatedMicroUsd,
    costMicroCny: est.estimatedMicroCny,
    modelId: 'azure-fast-2025-10-15',
  });
}

async function handleNativeWebSearch(
  req: IncomingMessage,
  res: ServerResponse,
  opts: GatewayServerOptions,
): Promise<void> {
  const body = await readJsonBody<{
    enterpriseId: string;
    userId?: string;
    providerId?: string;
    connectionId?: string;
    query: string;
    maxResults?: number;
    timeRange?: WebSearchTimeRange;
    topic?: WebSearchTopic;
    includeDomains?: string[];
  }>(req);

  const query = typeof body.query === 'string' ? body.query.trim() : '';
  if (!body.enterpriseId || !query) {
    sendError(res, 400, 'VALIDATION_ERROR', 'enterpriseId 和 query 不能为空');
    return;
  }

  const [connRows, provRows] = await Promise.all([
    opts.db
      .select()
      .from(modelConnections)
      .where(
        and(
          eq(modelConnections.enabled, true),
          isNull(modelConnections.deletedAt),
          or(
            and(eq(modelConnections.scope, 'enterprise'), eq(modelConnections.enterpriseId, body.enterpriseId)),
            eq(modelConnections.scope, 'platform'),
          ),
        ),
      ),
    selectProvidersWithConnection(
      opts.db,
      and(
        eq(modelProviders.enabled, true),
        or(
          and(eq(modelProviders.scope, 'enterprise'), eq(modelProviders.enterpriseId, body.enterpriseId)),
          eq(modelProviders.scope, 'platform'),
        ),
      ),
      [desc(modelProviders.isDefault), desc(modelProviders.createdAt)],
    ),
  ]);

  const activeProvRows = provRows.filter((r) => isProviderEffectivelyEnabled(r));

  let target: {
    providerId: string | null;
    connectionId: string | null;
    providerName: string;
    vendor: NativeWebSearchVendor;
    model: string;
    scope: 'enterprise' | 'platform';
    baseUrl: string;
    encryptedApiKey: string;
  } | null = null;

  if (body.connectionId) {
    const conn = connRows.find(
      (c) =>
        c.id === body.connectionId &&
        Boolean(c.encryptedApiKey) &&
        c.providerKind !== 'synthetic_mock' &&
        isNativeWebSearchVendor(c.vendor),
    );
    if (conn && conn.encryptedApiKey && isNativeWebSearchVendor(conn.vendor)) {
      const matchedProv = activeProvRows.find((p) => p.connectionId === conn.id);
      target = {
        providerId: matchedProv?.id ?? null,
        connectionId: conn.id,
        providerName: conn.name,
        vendor: conn.vendor,
        model: resolveNativeSearchModel(
          conn.vendor,
          matchedProv?.purposeScope ?? 'chat',
          matchedProv?.defaultModel ?? '',
        ),
        scope: conn.scope === 'enterprise' ? 'enterprise' : 'platform',
        baseUrl: conn.baseUrl,
        encryptedApiKey: conn.encryptedApiKey,
      };
    }
  } else if (body.providerId) {
    const picked = listSortedNativeWebSearchCandidates(
      activeProvRows.map((r) => ({ ...r, hasApiKey: Boolean(r.encryptedApiKey) })),
    ).find((c) => c.row.id === body.providerId);
    if (picked && picked.row.encryptedApiKey) {
      target = {
        providerId: picked.row.id,
        connectionId: picked.row.connectionId ?? null,
        providerName: picked.row.name,
        vendor: picked.vendor,
        model: picked.model,
        scope: picked.scope,
        baseUrl: picked.row.baseUrl,
        encryptedApiKey: picked.row.encryptedApiKey,
      };
    }
  } else {
    const pickedProv = listSortedNativeWebSearchCandidates(
      activeProvRows.map((r) => ({ ...r, hasApiKey: Boolean(r.encryptedApiKey) })),
    )[0];
    if (pickedProv && pickedProv.row.encryptedApiKey && pickedProv.scope === 'enterprise') {
      target = {
        providerId: pickedProv.row.id,
        connectionId: pickedProv.row.connectionId ?? null,
        providerName: pickedProv.row.name,
        vendor: pickedProv.vendor,
        model: pickedProv.model,
        scope: 'enterprise',
        baseUrl: pickedProv.row.baseUrl,
        encryptedApiKey: pickedProv.row.encryptedApiKey,
      };
    } else {
      const sortedConns = connRows
        .filter((c) => Boolean(c.encryptedApiKey) && c.providerKind !== 'synthetic_mock' && isNativeWebSearchVendor(c.vendor))
        .sort((a, b) => (a.scope === 'enterprise' ? 0 : 1) - (b.scope === 'enterprise' ? 0 : 1));
      const pickedConn = sortedConns[0];
      if (pickedConn && pickedConn.encryptedApiKey && isNativeWebSearchVendor(pickedConn.vendor)) {
        const matchedProv = activeProvRows.find((p) => p.connectionId === pickedConn.id);
        target = {
          providerId: matchedProv?.id ?? null,
          connectionId: pickedConn.id,
          providerName: pickedConn.name,
          vendor: pickedConn.vendor,
          model: resolveNativeSearchModel(
            pickedConn.vendor,
            matchedProv?.purposeScope ?? 'chat',
            matchedProv?.defaultModel ?? '',
          ),
          scope: pickedConn.scope === 'enterprise' ? 'enterprise' : 'platform',
          baseUrl: pickedConn.baseUrl,
          encryptedApiKey: pickedConn.encryptedApiKey,
        };
      } else if (pickedProv && pickedProv.row.encryptedApiKey) {
        target = {
          providerId: pickedProv.row.id,
          connectionId: pickedProv.row.connectionId ?? null,
          providerName: pickedProv.row.name,
          vendor: pickedProv.vendor,
          model: pickedProv.model,
          scope: pickedProv.scope,
          baseUrl: pickedProv.row.baseUrl,
          encryptedApiKey: pickedProv.row.encryptedApiKey,
        };
      }
    }
  }

  if (!target) {
    sendJson(res, 200, {
      available: false,
      conflict: Boolean(body.providerId || body.connectionId),
      query,
      summary: '',
      results: [],
      message: body.providerId || body.connectionId
        ? '指定的自带联网模型或供应商已停用或不可用'
        : '未找到支持自带联网的模型或供应商配置',
    });
    return;
  }

  const apiKey = decryptSecret(target.encryptedApiKey, opts.masterKeyHex);
  const out = await executeNativeModelWebSearch({
    vendor: target.vendor,
    baseUrl: target.baseUrl,
    apiKey,
    model: target.model,
    query,
    maxResults: body.maxResults,
    timeRange: body.timeRange,
    topic: body.topic,
    includeDomains: body.includeDomains,
  });

  sendJson(res, 200, {
    available: true,
    providerId: target.providerId,
    connectionId: target.connectionId,
    providerName: target.providerName,
    vendor: target.vendor,
    model: target.model,
    scope: target.scope,
    query,
    summary: out.summary,
    results: out.results,
    latencyMs: out.latencyMs,
  });
}
