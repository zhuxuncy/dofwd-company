import {
  computeModelDefaults,
  createModelConnectionSchema,
  createModelProviderSchema,
  CURATED_VENDOR_MODELS,
  deriveModelCapabilities,
  detectMediaKind,
  DomainError,
  inferModelRequestSchema,
  MODEL_PURPOSES,
  modelCatalogRequestSchema,
  modelProbeRequestSchema,
  normalizeModelDefaultMode,
  probeModelConnectionSchema,
  saveAccountModelDefaultsSchema,
  saveEnterpriseModelDefaultsSchema,
  savePlatformModelDefaultsSchema,
  updateModelConnectionSchema,
  updateModelProviderSchema,
  VENDOR_PRESETS,
  type LegacyModelDefaultMode,
  type ModelProviderScope,
  type ModelPurpose,
  type ModelPurposeScope,
  type ModelReasoningMode,
  type ModelVendor,
  type SavedModelDefaults,
} from '@dofwd-company/contracts';
import {
  accountModelDefaults,
  enterpriseModelDefaults,
  modelConnections,
  modelProviders,
  modelRequests,
  type AppDatabase,
} from '@dofwd-company/db';
import { appendAuditLog } from '@dofwd-company/governance';
import { and, count, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  requireAdmin,
  requireEnterpriseMember,
  requireEnterprisePermission,
  requireUser,
} from '../plugins/auth.js';
import type { CompanyDshManager } from '../dsh/manager.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import type { RedisService } from '../services/redis.js';
import { parseOrThrow } from '../utils/validate.js';

// Explicit projections guarantee encrypted_api_key never leaves the database boundary in API reads.
const CONNECTION_SAFE_COLUMNS = {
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
  hasApiKey: sql<boolean>`${modelConnections.encryptedApiKey} IS NOT NULL`,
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

const PROVIDER_SAFE_COLUMNS = {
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

const PROVIDER_WITH_CONN_COLUMNS = {
  ...PROVIDER_SAFE_COLUMNS,
  connectionEnabled: modelConnections.enabled,
  connectionName: modelConnections.name,
};

type SafeConnectionRow = {
  id: string;
  scope: string;
  enterpriseId: string | null;
  ownerUserId: string | null;
  providerKind: string;
  vendor: string;
  region: string;
  name: string;
  baseUrl: string;
  keyHint: string | null;
  hasApiKey?: boolean;
  enabled: boolean;
  discoveredModelsJson: string[];
  discoveredModelCapsJson?: Record<string, string[]>;
  modelsSyncedAt: Date | string | null;
  lastTestedAt: Date | string | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
};

type SafeProviderRow = {
  id: string;
  connectionId?: string | null;
  connectionEnabled?: boolean | null;
  connectionName?: string | null;
  scope: string;
  enterpriseId: string | null;
  ownerUserId: string | null;
  providerKind: string;
  vendor: string;
  region: string;
  purposeScope: string;
  reasoningMode: string;
  name: string;
  baseUrl: string;
  defaultModel: string;
  keyHint: string | null;
  pricingJson: unknown;
  enabled: boolean;
  isDefault: boolean;
  isReasoningDefault?: boolean;
  isVisionDefault?: boolean;
  isImageDefault: boolean;
  isVideoDefault: boolean;
  isAudioDefault: boolean;
  createdAt: Date | string;
  updatedAt: Date | string;
};

function enrichConnection(
  row: SafeConnectionRow,
  options: { hidePlatformKeyHint: boolean; hideEnterpriseKeyHint?: boolean },
) {
  const maskKeyHint =
    (options.hidePlatformKeyHint && row.scope === 'platform') ||
    (Boolean(options.hideEnterpriseKeyHint) && row.scope === 'enterprise');
  return {
    ...row,
    discoveredModelsJson: Array.isArray(row.discoveredModelsJson) ? row.discoveredModelsJson : [],
    discoveredModelCapsJson:
      row.discoveredModelCapsJson && typeof row.discoveredModelCapsJson === 'object'
        ? row.discoveredModelCapsJson
        : {},
    hasApiKey: Boolean(row.hasApiKey ?? row.keyHint),
    keyHint: maskKeyHint ? null : row.keyHint,
  };
}

function enrichProvider(
  row: SafeProviderRow,
  options: { hidePlatformKeyHint: boolean; hideEnterpriseKeyHint?: boolean },
) {
  const capabilities = deriveModelCapabilities({
    vendor: row.vendor as ModelVendor,
    model: row.defaultModel,
    purposeScope: row.purposeScope as ModelPurposeScope,
    reasoningMode: row.reasoningMode as ModelReasoningMode,
  });
  const maskKeyHint =
    (options.hidePlatformKeyHint && row.scope === 'platform') ||
    (Boolean(options.hideEnterpriseKeyHint) && row.scope === 'enterprise');
  const effectiveEnabled = row.enabled && (row.connectionEnabled ?? true);
  return {
    ...row,
    connectionId: row.connectionId ?? null,
    connectionEnabled: row.connectionEnabled ?? true,
    connectionName: row.connectionName ?? null,
    effectiveEnabled,
    isReasoningDefault: Boolean(row.isReasoningDefault),
    isVisionDefault: Boolean(row.isVisionDefault),
    // Platform credential hints never leave admin sessions; enterprise hints require models:manage.
    keyHint: maskKeyHint ? null : row.keyHint,
    capabilities,
  };
}

async function deleteOrArchiveConnection(
  db: AppDatabase,
  connectionId: string,
): Promise<'hard_deleted' | 'soft_deleted'> {
  const childRows = await db
    .select({ id: modelProviders.id })
    .from(modelProviders)
    .where(eq(modelProviders.connectionId, connectionId));
  const childIds = childRows.map((r) => r.id);
  if (childIds.length > 0) {
    const [usage] = await db
      .select({ total: count() })
      .from(modelRequests)
      .where(inArray(modelRequests.providerId, childIds));
    if (Number(usage?.total ?? 0) > 0) {
      // Soft-delete the connection and permanently wipe all encrypted API key material
      // so historical model_requests billing receipts remain intact for audit/reconciliation.
      const now = new Date();
      await db.transaction(async (tx) => {
        await tx
          .update(modelConnections)
          .set({
            enabled: false,
            deletedAt: now,
            encryptedApiKey: null,
            keyHint: null,
            updatedAt: now,
          })
          .where(eq(modelConnections.id, connectionId));
        await tx
          .update(modelProviders)
          .set({
            enabled: false,
            encryptedApiKey: null,
            keyHint: null,
            isDefault: false,
            isReasoningDefault: false,
            isVisionDefault: false,
            isImageDefault: false,
            isVideoDefault: false,
            isAudioDefault: false,
            updatedAt: now,
          })
          .where(eq(modelProviders.connectionId, connectionId));
      });
      return 'soft_deleted';
    }
  }
  await db.delete(modelConnections).where(eq(modelConnections.id, connectionId));
  return 'hard_deleted';
}

async function materializeSelectionsForScope(
  deps: { db: AppDatabase; gateway: ModelGatewayClient },
  options: {
    scope: 'enterprise' | 'platform';
    enterpriseId: string | null;
    actorId: string;
    selections?: Partial<Record<ModelPurpose, { connectionId: string; model: string } | null>>;
  },
): Promise<Partial<Record<ModelPurpose, string>>> {
  const resolved: Partial<Record<ModelPurpose, string>> = {};
  if (!options.selections) return resolved;

  for (const purpose of MODEL_PURPOSES) {
    const sel = options.selections[purpose];
    if (!sel) continue;

    // Security invariant: enterprise admins may ONLY materialize models on their own enabled
    // enterprise connections — never on platform or cross-tenant connections.
    const whereCond =
      options.scope === 'platform'
        ? and(
            eq(modelConnections.id, sel.connectionId),
            eq(modelConnections.scope, 'platform'),
            isNull(modelConnections.deletedAt),
          )
        : and(
            eq(modelConnections.id, sel.connectionId),
            eq(modelConnections.scope, 'enterprise'),
            eq(modelConnections.enterpriseId, options.enterpriseId!),
            isNull(modelConnections.deletedAt),
          );

    const [conn] = await deps.db
      .select(CONNECTION_SAFE_COLUMNS)
      .from(modelConnections)
      .where(whereCond)
      .limit(1);

    if (!conn) {
      throw new DomainError(
        'FORBIDDEN',
        options.scope === 'enterprise'
          ? '只能在本公司自有供应商下选择新模型；平台共享模型请从已开放列表中选择'
          : '指定的平台供应商连接不存在',
        { operation: 'model.selection.resolve', details: { purpose, connectionId: sel.connectionId } },
      );
    }
    if (!conn.enabled) {
      throw new DomainError('CONFLICT', `供应商「${conn.name}」已停用，请先启用后再选择其模型`, {
        operation: 'model.selection.resolve',
      });
    }

    const vendor = conn.vendor as ModelVendor;
    const authCaps = conn.discoveredModelCapsJson?.[sel.model];
    const authMediaScope: ModelPurposeScope | null =
      authCaps?.includes('audio') && !authCaps.includes('chat')
        ? 'audio'
        : authCaps?.includes('video') && !authCaps.includes('chat')
          ? 'video'
          : authCaps?.includes('image') && !authCaps.includes('chat')
            ? 'image'
            : null;
    const detected = authMediaScope ?? detectMediaKind(vendor, sel.model);
    const purposeScope: ModelPurposeScope =
      detected ??
      (purpose === 'image' || purpose === 'video' || purpose === 'audio' ? purpose : 'chat');
    const reasoningMode: ModelReasoningMode =
      purpose === 'reasoning' && vendor === 'custom' ? 'toggle' : 'auto';
    const caps = deriveModelCapabilities({
      vendor,
      model: sel.model,
      purposeScope,
      reasoningMode,
    });
    const capable =
      Array.isArray(authCaps) && authCaps.length > 0
        ? authCaps.includes(purpose)
        : vendor === 'custom' && (purpose === 'chat' || purpose === 'reasoning' || purpose === 'vision')
          ? !caps.mediaOnly
          : caps[purpose];
    if (!capable) {
      throw new DomainError('VALIDATION_ERROR', `模型「${sel.model}」不支持「${purpose}」能力，请重新选择`, {
        operation: 'model.selection.resolve',
        details: { purpose, model: sel.model },
      });
    }

    const ensured = await deps.gateway.ensureConnectionModel(conn.id, {
      model: sel.model,
      purposeScope,
      reasoningMode,
      createdById: options.actorId,
    });
    resolved[purpose] = ensured.provider.id;
  }

  return resolved;
}

async function deleteProviderIfUnused(db: AppDatabase, providerId: string): Promise<void> {
  const [usage] = await db
    .select({ total: count() })
    .from(modelRequests)
    .where(eq(modelRequests.providerId, providerId));
  if (Number(usage?.total ?? 0) > 0) {
    throw new DomainError('CONFLICT', '该提供商已有推理回执记录，请改用「停用」以保留审计追溯', {
      operation: 'model.provider.delete',
    });
  }
  await db.delete(modelProviders).where(eq(modelProviders.id, providerId));
}

async function loadAccountCatalog(db: AppDatabase, userId: string) {
  const [personalRows, platformRows, savedRows] = await Promise.all([
    db
      .select(PROVIDER_SAFE_COLUMNS)
      .from(modelProviders)
      .where(and(eq(modelProviders.scope, 'personal'), eq(modelProviders.ownerUserId, userId)))
      .orderBy(desc(modelProviders.isDefault), desc(modelProviders.createdAt)),
    db
      .select(PROVIDER_SAFE_COLUMNS)
      .from(modelProviders)
      .where(and(eq(modelProviders.scope, 'platform'), eq(modelProviders.enabled, true)))
      .orderBy(desc(modelProviders.isDefault), desc(modelProviders.createdAt)),
    db.select().from(accountModelDefaults).where(eq(accountModelDefaults.userId, userId)),
  ]);

  const personal = personalRows.map((row) => enrichProvider(row, { hidePlatformKeyHint: true }));
  const platform = platformRows.map((row) => enrichProvider(row, { hidePlatformKeyHint: true }));
  const savedRow = savedRows[0];
  const saved: SavedModelDefaults | undefined = savedRow
    ? {
        mode: savedRow.mode as LegacyModelDefaultMode,
        version: savedRow.version,
        choices: {
          chat: savedRow.chatProviderId,
          reasoning: savedRow.reasoningProviderId,
          vision: savedRow.visionProviderId,
          image: savedRow.imageProviderId,
          video: savedRow.videoProviderId,
          audio: savedRow.audioProviderId,
        },
      }
    : undefined;

  return { personal, platform, saved };
}

async function loadEnterpriseModelCatalog(
  db: AppDatabase,
  enterpriseId: string,
  canManageModels: boolean,
) {
  const [entConnRows, platConnRows, enterpriseRows, platformRows, savedRows] = await Promise.all([
    db
      .select(CONNECTION_SAFE_COLUMNS)
      .from(modelConnections)
      .where(
        and(
          eq(modelConnections.scope, 'enterprise'),
          eq(modelConnections.enterpriseId, enterpriseId),
          isNull(modelConnections.deletedAt),
        ),
      )
      .orderBy(desc(modelConnections.createdAt)),
    db
      .select(CONNECTION_SAFE_COLUMNS)
      .from(modelConnections)
      .where(
        and(
          eq(modelConnections.scope, 'platform'),
          eq(modelConnections.enabled, true),
          isNull(modelConnections.deletedAt),
        ),
      )
      .orderBy(desc(modelConnections.createdAt)),
    db
      .select(PROVIDER_WITH_CONN_COLUMNS)
      .from(modelProviders)
      .leftJoin(modelConnections, eq(modelProviders.connectionId, modelConnections.id))
      .where(and(eq(modelProviders.scope, 'enterprise'), eq(modelProviders.enterpriseId, enterpriseId)))
      .orderBy(desc(modelProviders.isDefault), desc(modelProviders.createdAt)),
    db
      .select(PROVIDER_WITH_CONN_COLUMNS)
      .from(modelProviders)
      .leftJoin(modelConnections, eq(modelProviders.connectionId, modelConnections.id))
      .where(and(eq(modelProviders.scope, 'platform'), eq(modelProviders.enabled, true)))
      .orderBy(desc(modelProviders.isDefault), desc(modelProviders.createdAt)),
    db
      .select()
      .from(enterpriseModelDefaults)
      .where(eq(enterpriseModelDefaults.enterpriseId, enterpriseId)),
  ]);

  const maskOpts = { hidePlatformKeyHint: true, hideEnterpriseKeyHint: !canManageModels };
  const enterpriseConnections = entConnRows.map((row) => enrichConnection(row, maskOpts));
  const platformConnections = platConnRows.map((row) => enrichConnection(row, maskOpts));
  const enterprise = enterpriseRows.map((row) => enrichProvider(row, maskOpts));
  const platform = platformRows
    .map((row) => enrichProvider(row, maskOpts))
    .filter((row) => row.effectiveEnabled);
  const savedRow = savedRows[0];
  const saved: SavedModelDefaults | undefined = savedRow
    ? {
        mode: normalizeModelDefaultMode(savedRow.mode),
        version: savedRow.version,
        choices: {
          chat: savedRow.chatProviderId,
          reasoning: savedRow.reasoningProviderId,
          vision: savedRow.visionProviderId,
          image: savedRow.imageProviderId,
          video: savedRow.videoProviderId,
          audio: savedRow.audioProviderId,
        },
      }
    : undefined;

  return { enterpriseConnections, platformConnections, enterprise, platform, saved };
}

function buildDefaultsPayload(
  scopedItems: ReturnType<typeof enrichProvider>[],
  platform: ReturnType<typeof enrichProvider>[],
  saved: SavedModelDefaults | undefined,
) {
  const allVisible = [...scopedItems, ...platform];
  const defaults = computeModelDefaults(
    allVisible.map((item) => ({
      id: item.id,
      scope: item.scope as ModelProviderScope,
      enabled: item.effectiveEnabled,
      isDefault: item.isDefault,
      isReasoningDefault: item.isReasoningDefault,
      isVisionDefault: item.isVisionDefault,
      isImageDefault: item.isImageDefault,
      isVideoDefault: item.isVideoDefault,
      isAudioDefault: item.isAudioDefault,
      capabilities: item.capabilities,
    })),
    saved,
  );
  return {
    ...defaults,
    items: allVisible,
  };
}

export function registerModelRoutes(
  app: FastifyInstance,
  deps: { db: AppDatabase; redis: RedisService; gateway: ModelGatewayClient; dsh?: CompanyDshManager },
): void {
  const triggerDshSync = (enterpriseId: string) => {
    void deps.dsh?.syncCompanyConfig(enterpriseId).catch(() => {});
  };
  /* --- Account-scoped (personal) model management (REQ-013) --- */

  app.get('/api/personal/models/providers', async (request, reply) => {
    const user = await requireUser(request, deps);
    const { personal, platform } = await loadAccountCatalog(deps.db, user.id);
    return reply.send({ vendors: VENDOR_PRESETS, personal, platform });
  });

  app.post('/api/personal/models/providers', async (request, reply) => {
    const user = await requireUser(request, deps);
    const input = parseOrThrow(createModelProviderSchema, request.body, 'personal.model.create');
    const result = await deps.gateway.createProvider({
      scope: 'personal',
      enterpriseId: null,
      ownerUserId: user.id,
      ...input,
      createdById: user.id,
    });
    await appendAuditLog(deps.db, {
      enterpriseId: null,
      scope: 'platform',
      actorType: 'user',
      actorId: user.id,
      action: 'personal.model_provider_created',
      targetType: 'model_provider',
      targetId: result.provider.id,
      outcome: 'allowed',
      metadata: {
        vendor: result.provider.vendor,
        name: result.provider.name,
        defaultModel: result.provider.defaultModel,
        purposeScope: result.provider.purposeScope,
      },
    });
    return reply.code(201).send({
      provider: enrichProvider(result.provider, { hidePlatformKeyHint: true }),
    });
  });

  app.patch<{ Params: { providerId: string } }>(
    '/api/personal/models/providers/:providerId',
    async (request, reply) => {
      const user = await requireUser(request, deps);
      const { providerId } = request.params;
      const [existing] = await deps.db
        .select({ id: modelProviders.id })
        .from(modelProviders)
        .where(
          and(
            eq(modelProviders.id, providerId),
            eq(modelProviders.scope, 'personal'),
            eq(modelProviders.ownerUserId, user.id),
          ),
        );
      if (!existing) {
        throw new DomainError('NOT_FOUND', '个人模型不存在或无权修改', {
          operation: 'personal.model.update',
        });
      }
      const input = parseOrThrow(updateModelProviderSchema, request.body, 'personal.model.update');
      const result = await deps.gateway.updateProvider(providerId, input);
      await appendAuditLog(deps.db, {
        enterpriseId: null,
        scope: 'platform',
        actorType: 'user',
        actorId: user.id,
        action: 'personal.model_provider_updated',
        targetType: 'model_provider',
        targetId: providerId,
        outcome: 'allowed',
        metadata: {
          enabled: result.provider.enabled,
          defaultModel: result.provider.defaultModel,
        },
      });
      return reply.send({
        provider: enrichProvider(result.provider, { hidePlatformKeyHint: true }),
      });
    },
  );

  app.delete<{ Params: { providerId: string } }>(
    '/api/personal/models/providers/:providerId',
    async (request, reply) => {
      const user = await requireUser(request, deps);
      const { providerId } = request.params;
      const [existing] = await deps.db
        .select({ id: modelProviders.id, name: modelProviders.name })
        .from(modelProviders)
        .where(
          and(
            eq(modelProviders.id, providerId),
            eq(modelProviders.scope, 'personal'),
            eq(modelProviders.ownerUserId, user.id),
          ),
        );
      if (!existing) {
        throw new DomainError('NOT_FOUND', '个人模型不存在或无权删除', {
          operation: 'personal.model.delete',
        });
      }
      await deleteProviderIfUnused(deps.db, providerId);
      await appendAuditLog(deps.db, {
        enterpriseId: null,
        scope: 'platform',
        actorType: 'user',
        actorId: user.id,
        action: 'personal.model_provider_deleted',
        targetType: 'model_provider',
        targetId: providerId,
        outcome: 'allowed',
        metadata: { name: existing.name },
      });
      return reply.send({ ok: true });
    },
  );

  app.post<{ Params: { providerId: string } }>(
    '/api/personal/models/providers/:providerId/test',
    async (request, reply) => {
      const user = await requireUser(request, deps);
      const { providerId } = request.params;
      const [existing] = await deps.db
        .select({
          id: modelProviders.id,
          scope: modelProviders.scope,
          ownerUserId: modelProviders.ownerUserId,
          enabled: modelProviders.enabled,
        })
        .from(modelProviders)
        .where(eq(modelProviders.id, providerId));
      const allowed =
        existing &&
        ((existing.scope === 'personal' && existing.ownerUserId === user.id) ||
          (existing.scope === 'platform' && existing.enabled));
      if (!allowed) {
        throw new DomainError('NOT_FOUND', '模型条目不可用或无权测试', {
          operation: 'personal.model.test',
        });
      }
      const result = await deps.gateway.testProvider(providerId);
      return reply.send(result);
    },
  );

  app.post('/api/personal/models/catalog', async (request, reply) => {
    const user = await requireUser(request, deps);
    const input = parseOrThrow(modelCatalogRequestSchema, request.body, 'personal.model.catalog');
    if (input.providerId) {
      const [existing] = await deps.db
        .select({ id: modelProviders.id })
        .from(modelProviders)
        .where(
          and(
            eq(modelProviders.id, input.providerId),
            eq(modelProviders.scope, 'personal'),
            eq(modelProviders.ownerUserId, user.id),
          ),
        );
      if (!existing) {
        throw new DomainError('NOT_FOUND', '个人模型不存在或无权读取其密钥目录', {
          operation: 'personal.model.catalog',
        });
      }
    }
    const result = await deps.gateway.fetchCatalog(input);
    return reply.send(result);
  });

  app.post('/api/personal/models/probe', async (request, reply) => {
    const user = await requireUser(request, deps);
    const input = parseOrThrow(modelProbeRequestSchema, request.body, 'personal.model.probe');
    if (input.providerId) {
      const [existing] = await deps.db
        .select({ id: modelProviders.id })
        .from(modelProviders)
        .where(
          and(
            eq(modelProviders.id, input.providerId),
            eq(modelProviders.scope, 'personal'),
            eq(modelProviders.ownerUserId, user.id),
          ),
        );
      if (!existing) {
        throw new DomainError('NOT_FOUND', '个人模型不存在或无权使用其密钥测试', {
          operation: 'personal.model.probe',
        });
      }
    }
    const result = await deps.gateway.probeProvider(input);
    return reply.send(result);
  });

  app.get('/api/personal/models/defaults', async (request, reply) => {
    const user = await requireUser(request, deps);
    const { personal, platform, saved } = await loadAccountCatalog(deps.db, user.id);
    return reply.send(buildDefaultsPayload(personal, platform, saved));
  });

  app.post('/api/personal/models/defaults', async (request, reply) => {
    const user = await requireUser(request, deps);
    const input = parseOrThrow(saveAccountModelDefaultsSchema, request.body, 'personal.model.defaults');
    const result = await deps.db.transaction(async (tx) => {
      const [personalRows, platformRows, savedRows] = [
        await tx
          .select(PROVIDER_SAFE_COLUMNS)
          .from(modelProviders)
          .where(and(eq(modelProviders.scope, 'personal'), eq(modelProviders.ownerUserId, user.id)))
          .orderBy(desc(modelProviders.isDefault), desc(modelProviders.createdAt)),
        await tx
          .select(PROVIDER_SAFE_COLUMNS)
          .from(modelProviders)
          .where(and(eq(modelProviders.scope, 'platform'), eq(modelProviders.enabled, true)))
          .orderBy(desc(modelProviders.isDefault), desc(modelProviders.createdAt)),
        await tx.select().from(accountModelDefaults).where(eq(accountModelDefaults.userId, user.id)),
      ];

      const personal = personalRows.map((row) => enrichProvider(row, { hidePlatformKeyHint: true }));
      const platform = platformRows.map((row) => enrichProvider(row, { hidePlatformKeyHint: true }));
      const savedRow = savedRows[0];
      const currentSaved: SavedModelDefaults | undefined = savedRow
        ? {
            mode: savedRow.mode as LegacyModelDefaultMode,
            version: savedRow.version,
            choices: {
              chat: savedRow.chatProviderId,
              reasoning: savedRow.reasoningProviderId,
              vision: savedRow.visionProviderId,
              image: savedRow.imageProviderId,
              video: savedRow.videoProviderId,
              audio: savedRow.audioProviderId,
            },
          }
        : undefined;
      const currentVersion = currentSaved?.version ?? 0;

      if (input.version !== currentVersion) {
        throw new DomainError('CONFLICT', '默认模型设置已在其他页面更新，请刷新后再保存', {
          operation: 'personal.model.defaults',
        });
      }

      const resolvedChoices = {
        chat: input.choices.chat,
        reasoning: input.choices.reasoning,
        vision: input.choices.vision,
        image: input.choices.image,
        // Preserve existing video/audio defaults when older clients omit them.
        video: input.choices.video === undefined ? (currentSaved?.choices.video ?? null) : input.choices.video,
        audio: input.choices.audio === undefined ? (currentSaved?.choices.audio ?? null) : input.choices.audio,
      };

      const currentComputed = computeModelDefaults(
        [...personal, ...platform].map((item) => ({
          id: item.id,
          scope: item.scope as ModelProviderScope,
          enabled: item.enabled,
          isDefault: item.isDefault,
          isImageDefault: item.isImageDefault,
          isVideoDefault: item.isVideoDefault,
          isAudioDefault: item.isAudioDefault,
          capabilities: item.capabilities,
        })),
        currentSaved,
      );

      for (const purpose of MODEL_PURPOSES) {
        const omitted =
          (purpose === 'video' && input.choices.video === undefined) ||
          (purpose === 'audio' && input.choices.audio === undefined);
        if (omitted) continue;
        const chosenId = resolvedChoices[purpose];
        if (chosenId !== null && !currentComputed.candidates[purpose].includes(chosenId)) {
          throw new DomainError('VALIDATION_ERROR', `所选模型不可用或不支持「${purpose}」用途，请重新选择`, {
            operation: 'personal.model.defaults',
            details: { purpose, providerId: chosenId },
          });
        }
        if (input.mode === 'platform' && chosenId !== null) {
          throw new DomainError('VALIDATION_ERROR', '跟随平台默认时不能指定具体模型', {
            operation: 'personal.model.defaults',
          });
        }
        if (input.mode === 'personal' && chosenId !== currentComputed.personal[purpose]) {
          throw new DomainError('CONFLICT', '可用个人模型已变化，请重新加载后再保存', {
            operation: 'personal.model.defaults',
          });
        }
      }

      if (
        input.mode === 'personal' &&
        !currentComputed.personal.chat &&
        !currentComputed.personal.image &&
        !currentComputed.personal.video &&
        !currentComputed.personal.audio
      ) {
        throw new DomainError('VALIDATION_ERROR', '请先添加至少一个启用的个人模型', {
          operation: 'personal.model.defaults',
        });
      }

      const nextVersion = currentVersion + 1;
      await tx
        .insert(accountModelDefaults)
        .values({
          userId: user.id,
          version: nextVersion,
          mode: input.mode,
          chatProviderId: resolvedChoices.chat,
          reasoningProviderId: resolvedChoices.reasoning,
          visionProviderId: resolvedChoices.vision,
          imageProviderId: resolvedChoices.image,
          videoProviderId: resolvedChoices.video,
          audioProviderId: resolvedChoices.audio,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: accountModelDefaults.userId,
          set: {
            version: nextVersion,
            mode: input.mode,
            chatProviderId: resolvedChoices.chat,
            reasoningProviderId: resolvedChoices.reasoning,
            visionProviderId: resolvedChoices.vision,
            imageProviderId: resolvedChoices.image,
            videoProviderId: resolvedChoices.video,
            audioProviderId: resolvedChoices.audio,
            updatedAt: new Date(),
          },
        });

      return buildDefaultsPayload(personal, platform, {
        mode: input.mode,
        version: nextVersion,
        choices: resolvedChoices,
      });
    });

    await appendAuditLog(deps.db, {
      enterpriseId: null,
      scope: 'platform',
      actorType: 'user',
      actorId: user.id,
      action: 'personal.model_defaults_updated',
      targetType: 'account_model_defaults',
      targetId: user.id,
      outcome: 'allowed',
      metadata: { mode: result.mode, version: result.version },
    });

    return reply.send(result);
  });

  /* --- Company-scoped 6-purpose model pool (REQ-027) --- */

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/models/catalog',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { permissions } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const canManageModels = permissions.includes('models:manage');
      const { enterpriseConnections, platformConnections, enterprise, platform, saved } =
        await loadEnterpriseModelCatalog(deps.db, enterpriseId, canManageModels);
      return reply.send({
        vendors: VENDOR_PRESETS,
        curatedModels: CURATED_VENDOR_MODELS,
        canManageModels,
        enterpriseConnections,
        platformConnections,
        enterprise,
        platform,
        defaults: buildDefaultsPayload(enterprise, platform, saved),
      });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/models/connections',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'models:manage');
      const input = parseOrThrow(createModelConnectionSchema, request.body, 'enterprise.model.connection.create');
      const res = await deps.gateway.createConnection({
        scope: 'enterprise',
        enterpriseId,
        ...input,
        createdById: user.id,
      });
      await appendAuditLog(deps.db, {
        enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: user.id,
        action: 'model.connection_created',
        targetType: 'model_connection',
        targetId: res.connection.id,
        outcome: 'allowed',
        metadata: {
          vendor: res.connection.vendor,
          region: res.connection.region,
          name: res.connection.name,
        },
      });
      triggerDshSync(enterpriseId);
      return reply.code(201).send({
        connection: enrichConnection(res.connection, { hidePlatformKeyHint: true, hideEnterpriseKeyHint: false }),
      });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/models/connections/probe',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterprisePermission(request, deps, enterpriseId, 'models:manage');
      const input = parseOrThrow(probeModelConnectionSchema, request.body, 'enterprise.model.connection.probe');
      if (input.connectionId) {
        const [existing] = await deps.db
          .select({ id: modelConnections.id })
          .from(modelConnections)
          .where(
            and(
              eq(modelConnections.id, input.connectionId),
              eq(modelConnections.scope, 'enterprise'),
              eq(modelConnections.enterpriseId, enterpriseId),
              isNull(modelConnections.deletedAt),
            ),
          );
        if (!existing) {
          throw new DomainError('NOT_FOUND', '公司供应商连接不存在或无权测试', {
            operation: 'enterprise.model.connection.probe',
          });
        }
      }
      const res = await deps.gateway.probeConnection(input);
      return reply.send(res);
    },
  );

  app.patch<{ Params: { enterpriseId: string; connectionId: string } }>(
    '/api/enterprises/:enterpriseId/models/connections/:connectionId',
    async (request, reply) => {
      const { enterpriseId, connectionId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'models:manage');
      const [existing] = await deps.db
        .select({ id: modelConnections.id })
        .from(modelConnections)
        .where(
          and(
            eq(modelConnections.id, connectionId),
            eq(modelConnections.scope, 'enterprise'),
            eq(modelConnections.enterpriseId, enterpriseId),
            isNull(modelConnections.deletedAt),
          ),
        );
      if (!existing) {
        throw new DomainError('NOT_FOUND', '公司供应商连接不存在或无权修改', {
          operation: 'enterprise.model.connection.update',
        });
      }
      const input = parseOrThrow(updateModelConnectionSchema, request.body, 'enterprise.model.connection.update');
      const res = await deps.gateway.updateConnection(connectionId, input);
      await appendAuditLog(deps.db, {
        enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: user.id,
        action: 'model.connection_updated',
        targetType: 'model_connection',
        targetId: connectionId,
        outcome: 'allowed',
        metadata: {
          enabled: res.connection.enabled,
          keyRotated: Boolean(input.apiKey?.trim()),
        },
      });
      triggerDshSync(enterpriseId);
      return reply.send({
        connection: enrichConnection(res.connection, { hidePlatformKeyHint: true, hideEnterpriseKeyHint: false }),
      });
    },
  );

  app.delete<{ Params: { enterpriseId: string; connectionId: string } }>(
    '/api/enterprises/:enterpriseId/models/connections/:connectionId',
    async (request, reply) => {
      const { enterpriseId, connectionId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'models:manage');
      const [existing] = await deps.db
        .select({ id: modelConnections.id, name: modelConnections.name })
        .from(modelConnections)
        .where(
          and(
            eq(modelConnections.id, connectionId),
            eq(modelConnections.scope, 'enterprise'),
            eq(modelConnections.enterpriseId, enterpriseId),
            isNull(modelConnections.deletedAt),
          ),
        );
      if (!existing) {
        throw new DomainError('NOT_FOUND', '公司供应商连接不存在', {
          operation: 'enterprise.model.connection.delete',
        });
      }
      const mode = await deleteOrArchiveConnection(deps.db, connectionId);
      await appendAuditLog(deps.db, {
        enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: user.id,
        action: 'model.connection_deleted',
        targetType: 'model_connection',
        targetId: connectionId,
        outcome: 'allowed',
        metadata: { name: existing.name, mode },
      });
      triggerDshSync(enterpriseId);
      return reply.send({ ok: true, mode });
    },
  );

  app.post<{ Params: { enterpriseId: string; connectionId: string } }>(
    '/api/enterprises/:enterpriseId/models/connections/:connectionId/test',
    async (request, reply) => {
      const { enterpriseId, connectionId } = request.params;
      await requireEnterprisePermission(request, deps, enterpriseId, 'models:manage');
      const [existing] = await deps.db
        .select({ id: modelConnections.id })
        .from(modelConnections)
        .where(
          and(
            eq(modelConnections.id, connectionId),
            eq(modelConnections.scope, 'enterprise'),
            eq(modelConnections.enterpriseId, enterpriseId),
            isNull(modelConnections.deletedAt),
          ),
        );
      if (!existing) {
        throw new DomainError('NOT_FOUND', '公司供应商连接不存在', {
          operation: 'enterprise.model.connection.test',
        });
      }
      const res = await deps.gateway.testConnection(connectionId);
      return reply.send({
        ...res,
        connection: enrichConnection(res.connection, { hidePlatformKeyHint: true, hideEnterpriseKeyHint: false }),
      });
    },
  );

  app.post<{ Params: { enterpriseId: string; connectionId: string } }>(
    '/api/enterprises/:enterpriseId/models/connections/:connectionId/sync-models',
    async (request, reply) => {
      const { enterpriseId, connectionId } = request.params;
      await requireEnterprisePermission(request, deps, enterpriseId, 'models:manage');
      const [existing] = await deps.db
        .select({ id: modelConnections.id })
        .from(modelConnections)
        .where(
          and(
            eq(modelConnections.id, connectionId),
            eq(modelConnections.scope, 'enterprise'),
            eq(modelConnections.enterpriseId, enterpriseId),
            isNull(modelConnections.deletedAt),
          ),
        );
      if (!existing) {
        throw new DomainError('NOT_FOUND', '公司供应商连接不存在', {
          operation: 'enterprise.model.connection.sync',
        });
      }
      const res = await deps.gateway.syncConnectionModels(connectionId);
      return reply.send({
        ...res,
        connection: enrichConnection(res.connection, { hidePlatformKeyHint: true, hideEnterpriseKeyHint: false }),
      });
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/models/defaults',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { permissions } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const canManageModels = permissions.includes('models:manage');
      const { enterprise, platform, saved } = await loadEnterpriseModelCatalog(
        deps.db,
        enterpriseId,
        canManageModels,
      );
      return reply.send({
        ...buildDefaultsPayload(enterprise, platform, saved),
        canManageModels,
      });
    },
  );

  app.put<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/models/defaults',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'models:manage');
      const input = parseOrThrow(saveEnterpriseModelDefaultsSchema, request.body, 'enterprise.model.defaults');
      const materializedChoices = await materializeSelectionsForScope(deps, {
        scope: 'enterprise',
        enterpriseId,
        actorId: user.id,
        selections: input.selections,
      });

      const result = await deps.db.transaction(async (tx) => {
        const [entRows, platRows, savedRows] = [
          await tx
            .select(PROVIDER_WITH_CONN_COLUMNS)
            .from(modelProviders)
            .leftJoin(modelConnections, eq(modelProviders.connectionId, modelConnections.id))
            .where(and(eq(modelProviders.scope, 'enterprise'), eq(modelProviders.enterpriseId, enterpriseId)))
            .orderBy(desc(modelProviders.isDefault), desc(modelProviders.createdAt)),
          await tx
            .select(PROVIDER_WITH_CONN_COLUMNS)
            .from(modelProviders)
            .leftJoin(modelConnections, eq(modelProviders.connectionId, modelConnections.id))
            .where(and(eq(modelProviders.scope, 'platform'), eq(modelProviders.enabled, true)))
            .orderBy(desc(modelProviders.isDefault), desc(modelProviders.createdAt)),
          await tx
            .select()
            .from(enterpriseModelDefaults)
            .where(eq(enterpriseModelDefaults.enterpriseId, enterpriseId)),
        ];

        const maskOpts = { hidePlatformKeyHint: true, hideEnterpriseKeyHint: false };
        const enterpriseItems = entRows.map((row) => enrichProvider(row, maskOpts));
        const platformItems = platRows
          .map((row) => enrichProvider(row, maskOpts))
          .filter((row) => row.effectiveEnabled);
        const savedRow = savedRows[0];
        const currentSaved: SavedModelDefaults | undefined = savedRow
          ? {
              mode: normalizeModelDefaultMode(savedRow.mode),
              version: savedRow.version,
              choices: {
                chat: savedRow.chatProviderId,
                reasoning: savedRow.reasoningProviderId,
                vision: savedRow.visionProviderId,
                image: savedRow.imageProviderId,
                video: savedRow.videoProviderId,
                audio: savedRow.audioProviderId,
              },
            }
          : undefined;
        const currentVersion = currentSaved?.version ?? 0;

        if (input.version !== currentVersion) {
          throw new DomainError('CONFLICT', '公司默认模型设置已被其他成员更新，请刷新后再保存', {
            operation: 'enterprise.model.defaults',
          });
        }

        const resolvedChoices = {
          chat: materializedChoices.chat ?? input.choices.chat,
          reasoning: materializedChoices.reasoning ?? input.choices.reasoning,
          vision: materializedChoices.vision ?? input.choices.vision,
          image: materializedChoices.image ?? input.choices.image,
          video:
            materializedChoices.video ??
            (input.choices.video === undefined ? (currentSaved?.choices.video ?? null) : input.choices.video),
          audio:
            materializedChoices.audio ??
            (input.choices.audio === undefined ? (currentSaved?.choices.audio ?? null) : input.choices.audio),
        };

        const currentComputed = computeModelDefaults(
          [...enterpriseItems, ...platformItems].map((item) => ({
            id: item.id,
            scope: item.scope as ModelProviderScope,
            enabled: item.effectiveEnabled,
            isDefault: item.isDefault,
            isReasoningDefault: item.isReasoningDefault,
            isVisionDefault: item.isVisionDefault,
            isImageDefault: item.isImageDefault,
            isVideoDefault: item.isVideoDefault,
            isAudioDefault: item.isAudioDefault,
            capabilities: item.capabilities,
          })),
          currentSaved,
        );

        for (const purpose of MODEL_PURPOSES) {
          const omitted =
            (purpose === 'video' && input.choices.video === undefined) ||
            (purpose === 'audio' && input.choices.audio === undefined);
          if (omitted) continue;
          const chosenId = resolvedChoices[purpose];
          if (chosenId !== null && !currentComputed.candidates[purpose].includes(chosenId)) {
            throw new DomainError('VALIDATION_ERROR', `所选模型不可用或不支持「${purpose}」用途，请重新选择`, {
              operation: 'enterprise.model.defaults',
              details: { purpose, providerId: chosenId },
            });
          }
          if (input.mode === 'platform' && chosenId !== null) {
            throw new DomainError('VALIDATION_ERROR', '跟随平台默认时不能指定具体模型', {
              operation: 'enterprise.model.defaults',
            });
          }
          if (input.mode === 'enterprise' && chosenId !== currentComputed.enterprise[purpose]) {
            throw new DomainError('CONFLICT', '可用公司模型已变化，请刷新后再保存', {
              operation: 'enterprise.model.defaults',
            });
          }
        }

        if (
          input.mode === 'enterprise' &&
          !currentComputed.enterprise.chat &&
          !currentComputed.enterprise.image &&
          !currentComputed.enterprise.video &&
          !currentComputed.enterprise.audio
        ) {
          throw new DomainError('VALIDATION_ERROR', '请先添加至少一个启用的公司模型', {
            operation: 'enterprise.model.defaults',
          });
        }

        const nextVersion = currentVersion + 1;
        await tx
          .insert(enterpriseModelDefaults)
          .values({
            enterpriseId,
            version: nextVersion,
            mode: input.mode,
            chatProviderId: resolvedChoices.chat,
            reasoningProviderId: resolvedChoices.reasoning,
            visionProviderId: resolvedChoices.vision,
            imageProviderId: resolvedChoices.image,
            videoProviderId: resolvedChoices.video,
            audioProviderId: resolvedChoices.audio,
            updatedByUserId: user.id,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: enterpriseModelDefaults.enterpriseId,
            set: {
              version: nextVersion,
              mode: input.mode,
              chatProviderId: resolvedChoices.chat,
              reasoningProviderId: resolvedChoices.reasoning,
              visionProviderId: resolvedChoices.vision,
              imageProviderId: resolvedChoices.image,
              videoProviderId: resolvedChoices.video,
              audioProviderId: resolvedChoices.audio,
              updatedByUserId: user.id,
              updatedAt: new Date(),
            },
          });

        return {
          ...buildDefaultsPayload(enterpriseItems, platformItems, {
            mode: input.mode,
            version: nextVersion,
            choices: resolvedChoices,
          }),
          canManageModels: true,
        };
      });

      await appendAuditLog(deps.db, {
        enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: user.id,
        action: 'enterprise.model_defaults_updated',
        targetType: 'enterprise_model_defaults',
        targetId: enterpriseId,
        outcome: 'allowed',
        metadata: { mode: result.mode, version: result.version },
      });
      triggerDshSync(enterpriseId);

      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/models/providers/catalog',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterprisePermission(request, deps, enterpriseId, 'models:manage');
      const input = parseOrThrow(modelCatalogRequestSchema, request.body, 'enterprise.model.catalog');
      if (input.providerId) {
        const [existing] = await deps.db
          .select({ id: modelProviders.id })
          .from(modelProviders)
          .where(
            and(
              eq(modelProviders.id, input.providerId),
              eq(modelProviders.scope, 'enterprise'),
              eq(modelProviders.enterpriseId, enterpriseId),
            ),
          );
        if (!existing) {
          throw new DomainError('NOT_FOUND', '公司模型不存在或无权读取其密钥目录', {
            operation: 'enterprise.model.catalog',
          });
        }
      }
      const result = await deps.gateway.fetchCatalog(input);
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/models/providers/probe',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterprisePermission(request, deps, enterpriseId, 'models:manage');
      const input = parseOrThrow(modelProbeRequestSchema, request.body, 'enterprise.model.probe');
      if (input.providerId) {
        const [existing] = await deps.db
          .select({ id: modelProviders.id })
          .from(modelProviders)
          .where(
            and(
              eq(modelProviders.id, input.providerId),
              eq(modelProviders.scope, 'enterprise'),
              eq(modelProviders.enterpriseId, enterpriseId),
            ),
          );
        if (!existing) {
          throw new DomainError('NOT_FOUND', '公司模型不存在或无权使用其密钥测试', {
            operation: 'enterprise.model.probe',
          });
        }
      }
      const result = await deps.gateway.probeProvider(input);
      return reply.send(result);
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/models/providers',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user, permissions } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const canManageModels = permissions.includes('models:manage');
      const rows = await deps.db
        .select(PROVIDER_SAFE_COLUMNS)
        .from(modelProviders)
        .where(
          or(
            and(eq(modelProviders.scope, 'enterprise'), eq(modelProviders.enterpriseId, enterpriseId)),
            and(eq(modelProviders.scope, 'personal'), eq(modelProviders.ownerUserId, user.id), eq(modelProviders.enabled, true)),
            and(eq(modelProviders.scope, 'platform'), eq(modelProviders.enabled, true)),
          ),
        )
        .orderBy(desc(modelProviders.scope), desc(modelProviders.isDefault), desc(modelProviders.createdAt));
      return reply.send({
        providers: rows.map((row) =>
          enrichProvider(row, {
            hidePlatformKeyHint: true,
            hideEnterpriseKeyHint: !canManageModels,
          }),
        ),
      });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/models/providers',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'models:manage');
      const input = parseOrThrow(createModelProviderSchema, request.body, 'model.provider.create');
      const result = await deps.gateway.createProvider({
        scope: 'enterprise',
        enterpriseId,
        ...input,
        pricingJson: input.pricingJson ?? null,
        createdById: user.id,
      });
      await appendAuditLog(deps.db, {
        enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: user.id,
        action: 'model.provider_created',
        targetType: 'model_provider',
        targetId: result.provider.id,
        outcome: 'allowed',
        metadata: {
          name: result.provider.name,
          vendor: result.provider.vendor,
          providerKind: result.provider.providerKind,
          defaultModel: result.provider.defaultModel,
          purposeScope: result.provider.purposeScope,
        },
      });
      triggerDshSync(enterpriseId);
      return reply.code(201).send({
        provider: enrichProvider(result.provider, { hidePlatformKeyHint: true, hideEnterpriseKeyHint: false }),
      });
    },
  );

  app.patch<{ Params: { enterpriseId: string; providerId: string } }>(
    '/api/enterprises/:enterpriseId/models/providers/:providerId',
    async (request, reply) => {
      const { enterpriseId, providerId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'models:manage');
      const [existing] = await deps.db
        .select({ id: modelProviders.id })
        .from(modelProviders)
        .where(
          and(
            eq(modelProviders.id, providerId),
            eq(modelProviders.scope, 'enterprise'),
            eq(modelProviders.enterpriseId, enterpriseId),
          ),
        );
      if (!existing) {
        throw new DomainError('NOT_FOUND', '企业模型提供商不存在或无权修改平台共享提供商', {
          operation: 'model.provider.update',
        });
      }
      const input = parseOrThrow(updateModelProviderSchema, request.body, 'model.provider.update');
      const result = await deps.gateway.updateProvider(providerId, input);
      await appendAuditLog(deps.db, {
        enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: user.id,
        action: 'model.provider_updated',
        targetType: 'model_provider',
        targetId: providerId,
        outcome: 'allowed',
        metadata: { enabled: result.provider.enabled, isDefault: result.provider.isDefault },
      });
      triggerDshSync(enterpriseId);
      return reply.send({
        provider: enrichProvider(result.provider, { hidePlatformKeyHint: true, hideEnterpriseKeyHint: false }),
      });
    },
  );

  app.delete<{ Params: { enterpriseId: string; providerId: string } }>(
    '/api/enterprises/:enterpriseId/models/providers/:providerId',
    async (request, reply) => {
      const { enterpriseId, providerId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'models:manage');
      const [existing] = await deps.db
        .select({ id: modelProviders.id, name: modelProviders.name })
        .from(modelProviders)
        .where(
          and(
            eq(modelProviders.id, providerId),
            eq(modelProviders.scope, 'enterprise'),
            eq(modelProviders.enterpriseId, enterpriseId),
          ),
        );
      if (!existing) {
        throw new DomainError('NOT_FOUND', '企业模型提供商不存在', { operation: 'model.provider.delete' });
      }
      await deleteProviderIfUnused(deps.db, providerId);
      await appendAuditLog(deps.db, {
        enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: user.id,
        action: 'model.provider_deleted',
        targetType: 'model_provider',
        targetId: providerId,
        outcome: 'allowed',
        metadata: { name: existing.name },
      });
      triggerDshSync(enterpriseId);
      return reply.send({ ok: true });
    },
  );

  app.post<{ Params: { enterpriseId: string; providerId: string } }>(
    '/api/enterprises/:enterpriseId/models/providers/:providerId/test',
    async (request, reply) => {
      const { enterpriseId, providerId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'models:manage');
      const [existing] = await deps.db
        .select({
          id: modelProviders.id,
          scope: modelProviders.scope,
          enterpriseId: modelProviders.enterpriseId,
          ownerUserId: modelProviders.ownerUserId,
          enabled: modelProviders.enabled,
        })
        .from(modelProviders)
        .where(eq(modelProviders.id, providerId));
      const allowed =
        existing &&
        ((existing.scope === 'enterprise' && existing.enterpriseId === enterpriseId) ||
          (existing.scope === 'personal' && existing.ownerUserId === user.id) ||
          (existing.scope === 'platform' && existing.enabled));
      if (!allowed) {
        throw new DomainError('NOT_FOUND', '模型提供商不可用', { operation: 'model.provider.test' });
      }
      const result = await deps.gateway.testProvider(providerId);
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/models/infer',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(inferModelRequestSchema, request.body, 'model.infer');
      const result = await deps.gateway.infer({
        enterpriseId,
        userId: user.id,
        requestKind: input.routingPurpose,
        ...input,
      });
      return reply.send(result);
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/models/requests',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const rows = await deps.db
        .select()
        .from(modelRequests)
        .where(eq(modelRequests.enterpriseId, enterpriseId))
        .orderBy(desc(modelRequests.createdAt))
        .limit(30);
      return reply.send({ requests: rows });
    },
  );
}

export function registerAdminModelRoutes(
  app: FastifyInstance,
  deps: { db: AppDatabase; redis: RedisService; gateway: ModelGatewayClient },
): void {
  app.get('/api/admin/models/catalog', async (request, reply) => {
    await requireAdmin(request, deps);
    const [connRows, provRows] = await Promise.all([
      deps.db
        .select(CONNECTION_SAFE_COLUMNS)
        .from(modelConnections)
        .where(and(eq(modelConnections.scope, 'platform'), isNull(modelConnections.deletedAt)))
        .orderBy(desc(modelConnections.createdAt)),
      deps.db
        .select(PROVIDER_WITH_CONN_COLUMNS)
        .from(modelProviders)
        .leftJoin(modelConnections, eq(modelProviders.connectionId, modelConnections.id))
        .where(eq(modelProviders.scope, 'platform'))
        .orderBy(
          desc(modelProviders.isDefault),
          desc(modelProviders.isImageDefault),
          desc(modelProviders.isVideoDefault),
          desc(modelProviders.isAudioDefault),
          desc(modelProviders.createdAt),
        ),
    ]);
    const connections = connRows.map((row) => enrichConnection(row, { hidePlatformKeyHint: false }));
    const providers = provRows.map((row) => enrichProvider(row, { hidePlatformKeyHint: false }));
    const defaults = computeModelDefaults(
      providers.map((item) => ({
        id: item.id,
        scope: item.scope as ModelProviderScope,
        enabled: item.effectiveEnabled,
        isDefault: item.isDefault,
        isReasoningDefault: item.isReasoningDefault,
        isVisionDefault: item.isVisionDefault,
        isImageDefault: item.isImageDefault,
        isVideoDefault: item.isVideoDefault,
        isAudioDefault: item.isAudioDefault,
        capabilities: item.capabilities,
      })),
    );
    return reply.send({
      vendors: VENDOR_PRESETS,
      curatedModels: CURATED_VENDOR_MODELS,
      connections,
      providers,
      defaults,
    });
  });

  app.post('/api/admin/models/connections', async (request, reply) => {
    const admin = await requireAdmin(request, deps);
    const input = parseOrThrow(createModelConnectionSchema, request.body, 'admin.model.connection.create');
    const res = await deps.gateway.createConnection({
      scope: 'platform',
      enterpriseId: null,
      ...input,
      createdById: admin.id,
    });
    await appendAuditLog(deps.db, {
      enterpriseId: null,
      scope: 'platform',
      actorType: 'admin',
      actorId: admin.id,
      action: 'platform.model_connection_created',
      targetType: 'model_connection',
      targetId: res.connection.id,
      outcome: 'allowed',
      metadata: {
        vendor: res.connection.vendor,
        region: res.connection.region,
        name: res.connection.name,
      },
    });
    return reply.code(201).send({
      connection: enrichConnection(res.connection, { hidePlatformKeyHint: false }),
    });
  });

  app.post('/api/admin/models/connections/probe', async (request, reply) => {
    await requireAdmin(request, deps);
    const input = parseOrThrow(probeModelConnectionSchema, request.body, 'admin.model.connection.probe');
    if (input.connectionId) {
      const [existing] = await deps.db
        .select({ id: modelConnections.id })
        .from(modelConnections)
        .where(
          and(
            eq(modelConnections.id, input.connectionId),
            eq(modelConnections.scope, 'platform'),
            isNull(modelConnections.deletedAt),
          ),
        );
      if (!existing) {
        throw new DomainError('NOT_FOUND', '平台供应商连接不存在', {
          operation: 'admin.model.connection.probe',
        });
      }
    }
    const res = await deps.gateway.probeConnection(input);
    return reply.send(res);
  });

  app.patch<{ Params: { connectionId: string } }>(
    '/api/admin/models/connections/:connectionId',
    async (request, reply) => {
      const admin = await requireAdmin(request, deps);
      const { connectionId } = request.params;
      const [existing] = await deps.db
        .select({ id: modelConnections.id })
        .from(modelConnections)
        .where(
          and(
            eq(modelConnections.id, connectionId),
            eq(modelConnections.scope, 'platform'),
            isNull(modelConnections.deletedAt),
          ),
        );
      if (!existing) {
        throw new DomainError('NOT_FOUND', '平台供应商连接不存在', {
          operation: 'admin.model.connection.update',
        });
      }
      const input = parseOrThrow(updateModelConnectionSchema, request.body, 'admin.model.connection.update');
      const res = await deps.gateway.updateConnection(connectionId, input);
      await appendAuditLog(deps.db, {
        enterpriseId: null,
        scope: 'platform',
        actorType: 'admin',
        actorId: admin.id,
        action: 'platform.model_connection_updated',
        targetType: 'model_connection',
        targetId: connectionId,
        outcome: 'allowed',
        metadata: {
          enabled: res.connection.enabled,
          keyRotated: Boolean(input.apiKey?.trim()),
        },
      });
      return reply.send({
        connection: enrichConnection(res.connection, { hidePlatformKeyHint: false }),
      });
    },
  );

  app.delete<{ Params: { connectionId: string } }>(
    '/api/admin/models/connections/:connectionId',
    async (request, reply) => {
      const admin = await requireAdmin(request, deps);
      const { connectionId } = request.params;
      const [existing] = await deps.db
        .select({ id: modelConnections.id, name: modelConnections.name })
        .from(modelConnections)
        .where(
          and(
            eq(modelConnections.id, connectionId),
            eq(modelConnections.scope, 'platform'),
            isNull(modelConnections.deletedAt),
          ),
        );
      if (!existing) {
        throw new DomainError('NOT_FOUND', '平台供应商连接不存在', {
          operation: 'admin.model.connection.delete',
        });
      }
      const mode = await deleteOrArchiveConnection(deps.db, connectionId);
      await appendAuditLog(deps.db, {
        enterpriseId: null,
        scope: 'platform',
        actorType: 'admin',
        actorId: admin.id,
        action: 'platform.model_connection_deleted',
        targetType: 'model_connection',
        targetId: connectionId,
        outcome: 'allowed',
        metadata: { name: existing.name, mode },
      });
      return reply.send({ ok: true, mode });
    },
  );

  app.post<{ Params: { connectionId: string } }>(
    '/api/admin/models/connections/:connectionId/test',
    async (request, reply) => {
      await requireAdmin(request, deps);
      const { connectionId } = request.params;
      const [existing] = await deps.db
        .select({ id: modelConnections.id })
        .from(modelConnections)
        .where(
          and(
            eq(modelConnections.id, connectionId),
            eq(modelConnections.scope, 'platform'),
            isNull(modelConnections.deletedAt),
          ),
        );
      if (!existing) {
        throw new DomainError('NOT_FOUND', '平台供应商连接不存在', {
          operation: 'admin.model.connection.test',
        });
      }
      const res = await deps.gateway.testConnection(connectionId);
      return reply.send({
        ...res,
        connection: enrichConnection(res.connection, { hidePlatformKeyHint: false }),
      });
    },
  );

  app.post<{ Params: { connectionId: string } }>(
    '/api/admin/models/connections/:connectionId/sync-models',
    async (request, reply) => {
      await requireAdmin(request, deps);
      const { connectionId } = request.params;
      const [existing] = await deps.db
        .select({ id: modelConnections.id })
        .from(modelConnections)
        .where(
          and(
            eq(modelConnections.id, connectionId),
            eq(modelConnections.scope, 'platform'),
            isNull(modelConnections.deletedAt),
          ),
        );
      if (!existing) {
        throw new DomainError('NOT_FOUND', '平台供应商连接不存在', {
          operation: 'admin.model.connection.sync',
        });
      }
      const res = await deps.gateway.syncConnectionModels(connectionId);
      return reply.send({
        ...res,
        connection: enrichConnection(res.connection, { hidePlatformKeyHint: false }),
      });
    },
  );

  app.put('/api/admin/models/defaults', async (request, reply) => {
    const admin = await requireAdmin(request, deps);
    const input = parseOrThrow(savePlatformModelDefaultsSchema, request.body, 'admin.model.defaults');
    const materialized = await materializeSelectionsForScope(deps, {
      scope: 'platform',
      enterpriseId: null,
      actorId: admin.id,
      selections: input.selections,
    });

    const flagColumnMap: Record<
      ModelPurpose,
      'isDefault' | 'isReasoningDefault' | 'isVisionDefault' | 'isImageDefault' | 'isVideoDefault' | 'isAudioDefault'
    > = {
      chat: 'isDefault',
      reasoning: 'isReasoningDefault',
      vision: 'isVisionDefault',
      image: 'isImageDefault',
      video: 'isVideoDefault',
      audio: 'isAudioDefault',
    };

    const result = await deps.db.transaction(async (tx) => {
      const platRows = await tx
        .select(PROVIDER_WITH_CONN_COLUMNS)
        .from(modelProviders)
        .leftJoin(modelConnections, eq(modelProviders.connectionId, modelConnections.id))
        .where(eq(modelProviders.scope, 'platform'));
      const enriched = platRows.map((row) => enrichProvider(row, { hidePlatformKeyHint: false }));

      const resolvedByPurpose: Partial<Record<ModelPurpose, string | null>> = {};
      for (const purpose of MODEL_PURPOSES) {
        const hasSelection = input.selections && Object.prototype.hasOwnProperty.call(input.selections, purpose);
        const hasChoice = input.choices && Object.prototype.hasOwnProperty.call(input.choices, purpose);
        if (!hasSelection && !hasChoice) continue;

        const targetId = materialized[purpose] ?? (hasChoice ? (input.choices![purpose] ?? null) : null);
        if (targetId !== null) {
          const item = enriched.find((p) => p.id === targetId && p.effectiveEnabled);
          if (!item || !item.capabilities[purpose]) {
            throw new DomainError('VALIDATION_ERROR', `所选平台模型不可用或不支持「${purpose}」能力`, {
              operation: 'admin.model.defaults',
            });
          }
        }
        resolvedByPurpose[purpose] = targetId;
      }

      const now = new Date();
      for (const purpose of MODEL_PURPOSES) {
        if (!Object.prototype.hasOwnProperty.call(resolvedByPurpose, purpose)) continue;
        const flagKey = flagColumnMap[purpose];
        await tx
          .update(modelProviders)
          .set({ [flagKey]: false, updatedAt: now })
          .where(eq(modelProviders.scope, 'platform'));
        const chosenId = resolvedByPurpose[purpose];
        if (chosenId) {
          await tx
            .update(modelProviders)
            .set({ [flagKey]: true, updatedAt: now })
            .where(and(eq(modelProviders.id, chosenId), eq(modelProviders.scope, 'platform')));
        }
      }

      const refreshed = await tx
        .select(PROVIDER_WITH_CONN_COLUMNS)
        .from(modelProviders)
        .leftJoin(modelConnections, eq(modelProviders.connectionId, modelConnections.id))
        .where(eq(modelProviders.scope, 'platform'))
        .orderBy(desc(modelProviders.isDefault), desc(modelProviders.createdAt));
      const refreshedEnriched = refreshed.map((row) => enrichProvider(row, { hidePlatformKeyHint: false }));
      return {
        providers: refreshedEnriched,
        defaults: computeModelDefaults(
          refreshedEnriched.map((item) => ({
            id: item.id,
            scope: item.scope as ModelProviderScope,
            enabled: item.effectiveEnabled,
            isDefault: item.isDefault,
            isReasoningDefault: item.isReasoningDefault,
            isVisionDefault: item.isVisionDefault,
            isImageDefault: item.isImageDefault,
            isVideoDefault: item.isVideoDefault,
            isAudioDefault: item.isAudioDefault,
            capabilities: item.capabilities,
          })),
        ),
        resolvedByPurpose,
      };
    });

    await appendAuditLog(deps.db, {
      enterpriseId: null,
      scope: 'platform',
      actorType: 'admin',
      actorId: admin.id,
      action: 'platform.model_defaults_updated',
      targetType: 'model_provider',
      targetId: 'platform',
      outcome: 'allowed',
      metadata: result.resolvedByPurpose,
    });

    return reply.send({ providers: result.providers, defaults: result.defaults });
  });

  app.get('/api/admin/models/providers', async (request, reply) => {
    await requireAdmin(request, deps);
    const rows = await deps.db
      .select(PROVIDER_WITH_CONN_COLUMNS)
      .from(modelProviders)
      .leftJoin(modelConnections, eq(modelProviders.connectionId, modelConnections.id))
      .where(eq(modelProviders.scope, 'platform'))
      .orderBy(
        desc(modelProviders.isDefault),
        desc(modelProviders.isImageDefault),
        desc(modelProviders.isVideoDefault),
        desc(modelProviders.isAudioDefault),
        desc(modelProviders.createdAt),
      );
    return reply.send({
      vendors: VENDOR_PRESETS,
      providers: rows.map((row) => enrichProvider(row, { hidePlatformKeyHint: false })),
    });
  });

  app.post('/api/admin/models/providers', async (request, reply) => {
    const admin = await requireAdmin(request, deps);
    const input = parseOrThrow(createModelProviderSchema, request.body, 'admin.model.provider.create');
    const result = await deps.gateway.createProvider({
      scope: 'platform',
      enterpriseId: null,
      ...input,
      createdById: admin.id,
    });
    await appendAuditLog(deps.db, {
      enterpriseId: null,
      scope: 'platform',
      actorType: 'admin',
      actorId: admin.id,
      action: 'platform.model_provider_created',
      targetType: 'model_provider',
      targetId: result.provider.id,
      outcome: 'allowed',
      metadata: {
        vendor: result.provider.vendor,
        name: result.provider.name,
        providerKind: result.provider.providerKind,
        defaultModel: result.provider.defaultModel,
        purposeScope: result.provider.purposeScope,
      },
    });
    return reply.code(201).send({
      provider: enrichProvider(result.provider, { hidePlatformKeyHint: false }),
    });
  });

  app.patch<{ Params: { providerId: string } }>(
    '/api/admin/models/providers/:providerId',
    async (request, reply) => {
      const admin = await requireAdmin(request, deps);
      const { providerId } = request.params;
      const [existing] = await deps.db
        .select({ id: modelProviders.id })
        .from(modelProviders)
        .where(and(eq(modelProviders.id, providerId), eq(modelProviders.scope, 'platform')));
      if (!existing) {
        throw new DomainError('NOT_FOUND', '平台模型提供商不存在', { operation: 'admin.model.provider.update' });
      }
      const input = parseOrThrow(updateModelProviderSchema, request.body, 'admin.model.provider.update');
      const result = await deps.gateway.updateProvider(providerId, input);
      await appendAuditLog(deps.db, {
        enterpriseId: null,
        scope: 'platform',
        actorType: 'admin',
        actorId: admin.id,
        action: 'platform.model_provider_updated',
        targetType: 'model_provider',
        targetId: providerId,
        outcome: 'allowed',
        metadata: {
          enabled: result.provider.enabled,
          isDefault: result.provider.isDefault,
          isImageDefault: result.provider.isImageDefault,
          isVideoDefault: result.provider.isVideoDefault,
          isAudioDefault: result.provider.isAudioDefault,
          hasPricing: result.provider.pricingJson !== null,
        },
      });
      return reply.send({
        provider: enrichProvider(result.provider, { hidePlatformKeyHint: false }),
      });
    },
  );

  app.delete<{ Params: { providerId: string } }>(
    '/api/admin/models/providers/:providerId',
    async (request, reply) => {
      const admin = await requireAdmin(request, deps);
      const { providerId } = request.params;
      const [existing] = await deps.db
        .select({ id: modelProviders.id, name: modelProviders.name })
        .from(modelProviders)
        .where(and(eq(modelProviders.id, providerId), eq(modelProviders.scope, 'platform')));
      if (!existing) {
        throw new DomainError('NOT_FOUND', '平台模型提供商不存在', { operation: 'admin.model.provider.delete' });
      }
      await deleteProviderIfUnused(deps.db, providerId);
      await appendAuditLog(deps.db, {
        enterpriseId: null,
        scope: 'platform',
        actorType: 'admin',
        actorId: admin.id,
        action: 'platform.model_provider_deleted',
        targetType: 'model_provider',
        targetId: providerId,
        outcome: 'allowed',
        metadata: { name: existing.name },
      });
      return reply.send({ ok: true });
    },
  );

  app.post<{ Params: { providerId: string } }>(
    '/api/admin/models/providers/:providerId/test',
    async (request, reply) => {
      await requireAdmin(request, deps);
      const { providerId } = request.params;
      const [existing] = await deps.db
        .select({ id: modelProviders.id })
        .from(modelProviders)
        .where(and(eq(modelProviders.id, providerId), eq(modelProviders.scope, 'platform')));
      if (!existing) {
        throw new DomainError('NOT_FOUND', '平台模型提供商不存在', { operation: 'admin.model.provider.test' });
      }
      const result = await deps.gateway.testProvider(providerId);
      return reply.send(result);
    },
  );

  app.post('/api/admin/models/catalog', async (request, reply) => {
    await requireAdmin(request, deps);
    const input = parseOrThrow(modelCatalogRequestSchema, request.body, 'admin.model.catalog');
    if (input.providerId) {
      const [existing] = await deps.db
        .select({ id: modelProviders.id })
        .from(modelProviders)
        .where(and(eq(modelProviders.id, input.providerId), eq(modelProviders.scope, 'platform')));
      if (!existing) {
        throw new DomainError('NOT_FOUND', '平台模型提供商不存在', { operation: 'admin.model.catalog' });
      }
    }
    const result = await deps.gateway.fetchCatalog(input);
    return reply.send(result);
  });

  app.post('/api/admin/models/probe', async (request, reply) => {
    await requireAdmin(request, deps);
    const input = parseOrThrow(modelProbeRequestSchema, request.body, 'admin.model.probe');
    if (input.providerId) {
      const [existing] = await deps.db
        .select({ id: modelProviders.id })
        .from(modelProviders)
        .where(and(eq(modelProviders.id, input.providerId), eq(modelProviders.scope, 'platform')));
      if (!existing) {
        throw new DomainError('NOT_FOUND', '平台模型提供商不存在', { operation: 'admin.model.probe' });
      }
    }
    const result = await deps.gateway.probeProvider(input);
    return reply.send(result);
  });
}
