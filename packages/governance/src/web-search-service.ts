import net from 'node:net';
import {
  DomainError,
  WEB_SEARCH_VENDOR_PRESETS,
  getWebSearchVendorPreset,
  isNativeWebSearchVendor,
  listSortedNativeWebSearchCandidates,
  resolveNativeSearchModel,
  type CreateWebSearchProviderInput,
  type SaveEnterpriseWebSearchDefaultInput,
  type UpdateWebSearchProviderInput,
  type WebSearchCatalogResponse,
  type WebSearchDefaultMode,
  type WebSearchDefaultSetting,
  type WebSearchNativeFallbackInfo,
  type WebSearchProviderRecord,
  type WebSearchProviderScope,
  type WebSearchVendor,
} from '@dofwd-company/contracts';
import {
  enterpriseModelDefaults,
  modelConnections,
  modelProviders,
  webSearchLogs,
  webSearchProviders,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, count, desc, eq, gte, isNull, or, sql } from 'drizzle-orm';
import {
  decryptWebSearchSecret,
  encryptWebSearchSecret,
  maskWebSearchSecretHint,
} from './web-search-crypto.js';

// Explicit projection guarantees encrypted_api_key never leaves the database boundary in catalog reads.
const SAFE_COLUMNS = {
  id: webSearchProviders.id,
  scope: webSearchProviders.scope,
  enterpriseId: webSearchProviders.enterpriseId,
  vendor: webSearchProviders.vendor,
  name: webSearchProviders.name,
  baseUrl: webSearchProviders.baseUrl,
  keyHint: webSearchProviders.keyHint,
  hasApiKey: sql<boolean>`${webSearchProviders.encryptedApiKey} IS NOT NULL`,
  enabled: webSearchProviders.enabled,
  isDefault: webSearchProviders.isDefault,
  defaultMaxResults: webSearchProviders.defaultMaxResults,
  monthlyQuota: webSearchProviders.monthlyQuota,
  createdBy: webSearchProviders.createdBy,
  createdAt: webSearchProviders.createdAt,
  updatedAt: webSearchProviders.updatedAt,
};

type SafeRow = {
  id: string;
  scope: 'platform' | 'enterprise';
  enterpriseId: string | null;
  vendor: WebSearchVendor;
  name: string;
  baseUrl: string;
  keyHint: string | null;
  hasApiKey: boolean;
  enabled: boolean;
  isDefault: boolean;
  defaultMaxResults: number;
  monthlyQuota: number | null;
  createdBy: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
};

function isPrivateLiteralIp(rawHost: string): boolean {
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  const family = net.isIP(host);
  if (family === 0) return false;
  if (family === 4) {
    const parts = host.split('.').map(Number);
    const [a = 0, b = 0] = parts;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    return false;
  }
  const lower = host.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
  if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
    return true;
  }
  if (lower.startsWith('::ffff:')) return true;
  if (lower.startsWith('2001:2:')) return true;
  return false;
}

export function validateWebSearchBaseUrl(vendor: WebSearchVendor, rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (vendor === 'mock') {
    return trimmed || getWebSearchVendorPreset('mock').defaultBaseUrl;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new DomainError('VALIDATION_ERROR', '请输入合法的搜索接口 HTTPS 地址', {
      operation: 'web_search.validate_url',
      field: 'baseUrl',
    });
  }
  if (parsed.protocol !== 'https:') {
    throw new DomainError('VALIDATION_ERROR', '搜索接口端点必须使用 https:// 协议', {
      operation: 'web_search.validate_url',
      field: 'baseUrl',
    });
  }
  if (parsed.username || parsed.password) {
    throw new DomainError('VALIDATION_ERROR', '搜索接口端点不允许携带账号密码', {
      operation: 'web_search.validate_url',
      field: 'baseUrl',
    });
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new DomainError('VALIDATION_ERROR', '不允许将本地或内网地址配置为搜索端点', {
      operation: 'web_search.validate_url',
      field: 'baseUrl',
    });
  }
  if (isPrivateLiteralIp(hostname)) {
    throw new DomainError('VALIDATION_ERROR', '不允许将私有或保留 IP 配置为搜索端点', {
      operation: 'web_search.validate_url',
      field: 'baseUrl',
    });
  }
  return parsed.toString();
}

function monthStartUtc(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
}

function toRecord(
  row: SafeRow,
  monthlyUsed: number,
  options: { hideKeyHint: boolean },
): WebSearchProviderRecord {
  return {
    id: row.id,
    scope: row.scope,
    enterpriseId: row.enterpriseId,
    vendor: row.vendor,
    name: row.name,
    baseUrl: row.baseUrl,
    keyHint: options.hideKeyHint ? null : row.keyHint,
    hasApiKey: Boolean(row.hasApiKey),
    enabled: row.enabled,
    isDefault: row.isDefault,
    defaultMaxResults: row.defaultMaxResults,
    monthlyQuota: row.monthlyQuota,
    monthlyUsed,
    createdBy: row.createdBy,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt,
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : row.updatedAt,
  };
}

function pickEffectiveProvider<T extends { enabled: boolean; isDefault: boolean }>(
  enterpriseRows: readonly T[],
  platformRows: readonly T[],
): T | null {
  const entEnabled = enterpriseRows.filter((r) => r.enabled);
  const entDefault = entEnabled.find((r) => r.isDefault);
  if (entDefault) return entDefault;
  if (entEnabled.length > 0) return entEnabled[0] ?? null;

  const platEnabled = platformRows.filter((r) => r.enabled);
  const platDefault = platEnabled.find((r) => r.isDefault);
  if (platDefault) return platDefault;
  if (platEnabled.length > 0) return platEnabled[0] ?? null;

  return null;
}

export async function countMonthlyWebSearches(
  db: AppDatabase,
  enterpriseId: string,
  providerId?: string,
): Promise<number> {
  const conditions = [
    eq(webSearchLogs.enterpriseId, enterpriseId),
    gte(webSearchLogs.createdAt, monthStartUtc()),
  ];
  if (providerId) {
    conditions.push(eq(webSearchLogs.providerId, providerId));
  }
  const [row] = await db
    .select({ total: count() })
    .from(webSearchLogs)
    .where(and(...conditions));
  return Number(row?.total ?? 0);
}

async function getMonthlyUsageByProvider(
  db: AppDatabase,
  enterpriseId?: string,
): Promise<Map<string, number>> {
  const conditions = [gte(webSearchLogs.createdAt, monthStartUtc())];
  if (enterpriseId) {
    conditions.push(eq(webSearchLogs.enterpriseId, enterpriseId));
  }
  const rows = await db
    .select({
      providerId: webSearchLogs.providerId,
      total: count(),
    })
    .from(webSearchLogs)
    .where(and(...conditions))
    .groupBy(webSearchLogs.providerId);

  const map = new Map<string, number>();
  for (const row of rows) {
    if (row.providerId) {
      map.set(row.providerId, Number(row.total ?? 0));
    }
  }
  return map;
}

export async function listNativeWebSearchCandidates(
  db: AppDatabase,
  enterpriseId: string,
): Promise<WebSearchNativeFallbackInfo[]> {
  // Explicit projection: never selects encryptedApiKey outside model-gateway.
  const [provRows, connRows] = await Promise.all([
    db
      .select({
        id: modelProviders.id,
        connectionId: modelProviders.connectionId,
        scope: modelProviders.scope,
        vendor: modelProviders.vendor,
        providerKind: modelProviders.providerKind,
        purposeScope: modelProviders.purposeScope,
        name: modelProviders.name,
        defaultModel: modelProviders.defaultModel,
        enabled: modelProviders.enabled,
        connectionEnabled: modelConnections.enabled,
        connectionName: modelConnections.name,
        connectionDeletedAt: modelConnections.deletedAt,
        isDefault: modelProviders.isDefault,
        hasApiKey: sql<boolean>`${modelProviders.encryptedApiKey} IS NOT NULL`,
      })
      .from(modelProviders)
      .leftJoin(modelConnections, eq(modelProviders.connectionId, modelConnections.id))
      .where(
        and(
          eq(modelProviders.enabled, true),
          or(
            and(eq(modelProviders.scope, 'enterprise'), eq(modelProviders.enterpriseId, enterpriseId)),
            eq(modelProviders.scope, 'platform'),
          ),
        ),
      ),
    db
      .select({
        id: modelConnections.id,
        scope: modelConnections.scope,
        vendor: modelConnections.vendor,
        providerKind: modelConnections.providerKind,
        name: modelConnections.name,
        enabled: modelConnections.enabled,
        hasApiKey: sql<boolean>`${modelConnections.encryptedApiKey} IS NOT NULL`,
      })
      .from(modelConnections)
      .where(
        and(
          eq(modelConnections.enabled, true),
          isNull(modelConnections.deletedAt),
          or(
            and(eq(modelConnections.scope, 'enterprise'), eq(modelConnections.enterpriseId, enterpriseId)),
            eq(modelConnections.scope, 'platform'),
          ),
        ),
      ),
  ]);

  const activeConns = connRows.filter(
    (c) =>
      c.hasApiKey &&
      c.providerKind !== 'synthetic_mock' &&
      (c.scope === 'enterprise' || c.scope === 'platform') &&
      isNativeWebSearchVendor(c.vendor),
  );
  // Track which (scope, vendor) pairs already have an active parent connection
  // so orphaned legacy image/video rows (connection_id IS NULL) do not appear as duplicates.
  const activeConnKeys = new Set(activeConns.map((c) => `${c.scope}:${c.vendor}`));

  const effectiveProvRows = provRows.filter((r) => {
    if (r.connectionEnabled === false || r.connectionDeletedAt !== null) return false;
    if (!r.connectionId && activeConnKeys.has(`${r.scope}:${r.vendor}`) && r.purposeScope !== 'chat') {
      return false;
    }
    return true;
  });

  const provCandidates: WebSearchNativeFallbackInfo[] = listSortedNativeWebSearchCandidates(
    effectiveProvRows,
  ).map((picked) => ({
    providerId: picked.row.id,
    connectionId: picked.row.connectionId ?? null,
    providerName: picked.row.connectionName ?? picked.row.name,
    vendor: picked.vendor,
    model: picked.model,
    scope: picked.scope,
  }));

  // Include active connections that support native search even when no child model_providers row exists yet.
  const coveredConnIds = new Set(
    provCandidates.map((c) => c.connectionId).filter((id): id is string => Boolean(id)),
  );
  const connOnlyCandidates: WebSearchNativeFallbackInfo[] = activeConns
    .filter((c) => !coveredConnIds.has(c.id))
    .sort((a, b) => (a.scope === 'enterprise' ? 0 : 1) - (b.scope === 'enterprise' ? 0 : 1))
    .map((c) => {
      const vendor = c.vendor as Parameters<typeof resolveNativeSearchModel>[0];
      return {
        providerId: '',
        connectionId: c.id,
        providerName: c.name,
        vendor,
        model: resolveNativeSearchModel(vendor, 'chat', ''),
        scope: c.scope === 'enterprise' ? 'enterprise' : 'platform',
      };
    });

  return [...provCandidates, ...connOnlyCandidates].sort(
    (a, b) => (a.scope === 'enterprise' ? 0 : 1) - (b.scope === 'enterprise' ? 0 : 1),
  );
}

export async function findNativeWebSearchFallback(
  db: AppDatabase,
  enterpriseId: string,
): Promise<WebSearchNativeFallbackInfo | null> {
  const candidates = await listNativeWebSearchCandidates(db, enterpriseId);
  return candidates[0] ?? null;
}

function computeWebSearchDefaultSetting(
  saved: {
    mode: WebSearchDefaultMode;
    providerId: string | null;
    modelProviderId: string | null;
  },
  enterpriseRows: readonly SafeRow[],
  platformRows: readonly SafeRow[],
  nativeCandidates: readonly WebSearchNativeFallbackInfo[],
): WebSearchDefaultSetting {
  if (saved.mode === 'disabled') {
    return {
      mode: 'disabled',
      providerId: null,
      modelProviderId: null,
      invalid: false,
      invalidReason: null,
      resolved: { kind: 'disabled' },
    };
  }

  if (saved.mode === 'provider') {
    const matched = [...enterpriseRows, ...platformRows].find(
      (r) => r.id === saved.providerId && r.enabled,
    );
    if (!matched) {
      return {
        mode: 'provider',
        providerId: saved.providerId,
        modelProviderId: null,
        invalid: true,
        invalidReason: '原指定的独立搜索源已停用或被删除，请重选',
        resolved: null,
      };
    }
    return {
      mode: 'provider',
      providerId: matched.id,
      modelProviderId: null,
      invalid: false,
      invalidReason: null,
      resolved: {
        kind: 'provider',
        id: matched.id,
        name: matched.name,
        vendor: matched.vendor,
        scope: matched.scope,
      },
    };
  }

  if (saved.mode === 'native_model') {
    const matched = nativeCandidates.find((c) => c.providerId === saved.modelProviderId);
    if (!matched) {
      return {
        mode: 'native_model',
        providerId: null,
        modelProviderId: saved.modelProviderId,
        invalid: true,
        invalidReason: '原指定的自带联网模型已停用或被删除，请重选',
        resolved: null,
      };
    }
    return {
      mode: 'native_model',
      providerId: null,
      modelProviderId: matched.providerId,
      invalid: false,
      invalidReason: null,
      resolved: {
        kind: 'native_model',
        id: matched.providerId,
        name: matched.providerName,
        vendor: matched.vendor,
        model: matched.model,
        scope: matched.scope,
      },
    };
  }

  const effective = pickEffectiveProvider(enterpriseRows, platformRows);
  if (effective) {
    return {
      mode: 'auto',
      providerId: null,
      modelProviderId: null,
      invalid: false,
      invalidReason: null,
      resolved: {
        kind: 'provider',
        id: effective.id,
        name: effective.name,
        vendor: effective.vendor,
        scope: effective.scope,
      },
    };
  }
  const fallback = nativeCandidates[0];
  if (fallback) {
    return {
      mode: 'auto',
      providerId: null,
      modelProviderId: null,
      invalid: false,
      invalidReason: null,
      resolved: {
        kind: 'native_model',
        id: fallback.providerId,
        name: fallback.providerName,
        vendor: fallback.vendor,
        model: fallback.model,
        scope: fallback.scope,
      },
    };
  }
  return {
    mode: 'auto',
    providerId: null,
    modelProviderId: null,
    invalid: false,
    invalidReason: null,
    resolved: null,
  };
}

async function loadSavedWebSearchDefault(db: AppDatabase, enterpriseId: string): Promise<{
  mode: WebSearchDefaultMode;
  providerId: string | null;
  modelProviderId: string | null;
}> {
  const [row] = await db
    .select({
      webSearchMode: enterpriseModelDefaults.webSearchMode,
      webSearchProviderId: enterpriseModelDefaults.webSearchProviderId,
      webSearchModelProviderId: enterpriseModelDefaults.webSearchModelProviderId,
    })
    .from(enterpriseModelDefaults)
    .where(eq(enterpriseModelDefaults.enterpriseId, enterpriseId));

  const mode =
    row?.webSearchMode === 'provider' ||
    row?.webSearchMode === 'native_model' ||
    row?.webSearchMode === 'disabled'
      ? row.webSearchMode
      : 'auto';

  return {
    mode,
    providerId: row?.webSearchProviderId ?? null,
    modelProviderId: row?.webSearchModelProviderId ?? null,
  };
}

export async function listEnterpriseWebSearchCatalog(
  db: AppDatabase,
  enterpriseId: string,
  canManage: boolean,
): Promise<WebSearchCatalogResponse> {
  const [enterpriseRows, platformRows, usageByProvider, monthlyUsed, nativeCandidates, saved] =
    await Promise.all([
      db
        .select(SAFE_COLUMNS)
        .from(webSearchProviders)
        .where(
          and(eq(webSearchProviders.scope, 'enterprise'), eq(webSearchProviders.enterpriseId, enterpriseId)),
        )
        .orderBy(desc(webSearchProviders.isDefault), desc(webSearchProviders.createdAt)),
      db
        .select(SAFE_COLUMNS)
        .from(webSearchProviders)
        .where(and(eq(webSearchProviders.scope, 'platform'), isNull(webSearchProviders.enterpriseId)))
        .orderBy(desc(webSearchProviders.isDefault), desc(webSearchProviders.createdAt)),
      getMonthlyUsageByProvider(db, enterpriseId),
      countMonthlyWebSearches(db, enterpriseId),
      listNativeWebSearchCandidates(db, enterpriseId),
      loadSavedWebSearchDefault(db, enterpriseId),
    ]);

  const defaultSetting = computeWebSearchDefaultSetting(
    saved,
    enterpriseRows,
    platformRows,
    nativeCandidates,
  );
  const effectiveProviderId =
    defaultSetting.resolved?.kind === 'provider' ? defaultSetting.resolved.id : null;

  return {
    vendors: [...WEB_SEARCH_VENDOR_PRESETS],
    canManage,
    enterprise: enterpriseRows.map((row) =>
      toRecord(row, usageByProvider.get(row.id) ?? 0, { hideKeyHint: !canManage }),
    ),
    platform: platformRows.map((row) =>
      toRecord(row, usageByProvider.get(row.id) ?? 0, { hideKeyHint: true }),
    ),
    effectiveProviderId,
    monthlyUsed,
    nativeFallback: nativeCandidates[0] ?? null,
    nativeCandidates,
    defaultSetting,
  };
}

export async function saveEnterpriseWebSearchDefault(
  db: AppDatabase,
  params: {
    enterpriseId: string;
    userId: string;
    input: SaveEnterpriseWebSearchDefaultInput;
  },
): Promise<WebSearchDefaultSetting> {
  const { enterpriseId, userId, input } = params;
  let nextProviderId: string | null = null;
  let nextModelProviderId: string | null = null;

  if (input.mode === 'provider') {
    if (!input.providerId) {
      throw new DomainError('VALIDATION_ERROR', '请选择要指定的独立搜索源', {
        operation: 'web_search.default.save',
        field: 'providerId',
      });
    }
    const [found] = await db
      .select({ id: webSearchProviders.id })
      .from(webSearchProviders)
      .where(
        and(
          eq(webSearchProviders.id, input.providerId),
          eq(webSearchProviders.enabled, true),
          or(
            and(eq(webSearchProviders.scope, 'enterprise'), eq(webSearchProviders.enterpriseId, enterpriseId)),
            and(eq(webSearchProviders.scope, 'platform'), isNull(webSearchProviders.enterpriseId)),
          ),
        ),
      );
    if (!found) {
      throw new DomainError('VALIDATION_ERROR', '所选独立搜索源已停用或无权使用', {
        operation: 'web_search.default.save',
        field: 'providerId',
      });
    }
    nextProviderId = found.id;
  } else if (input.mode === 'native_model') {
    if (!input.modelProviderId) {
      throw new DomainError('VALIDATION_ERROR', '请选择要指定的自带联网模型', {
        operation: 'web_search.default.save',
        field: 'modelProviderId',
      });
    }
    const candidates = await listNativeWebSearchCandidates(db, enterpriseId);
    const matched = candidates.find((c) => c.providerId === input.modelProviderId);
    if (!matched) {
      throw new DomainError('VALIDATION_ERROR', '所选模型不支持自带联网或已停用', {
        operation: 'web_search.default.save',
        field: 'modelProviderId',
      });
    }
    nextModelProviderId = matched.providerId;
  }

  await db
    .insert(enterpriseModelDefaults)
    .values({
      enterpriseId,
      version: 1,
      mode: 'platform',
      webSearchMode: input.mode,
      webSearchProviderId: nextProviderId,
      webSearchModelProviderId: nextModelProviderId,
      updatedByUserId: userId,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: enterpriseModelDefaults.enterpriseId,
      set: {
        webSearchMode: input.mode,
        webSearchProviderId: nextProviderId,
        webSearchModelProviderId: nextModelProviderId,
        updatedByUserId: userId,
        updatedAt: new Date(),
      },
    });

  const catalog = await listEnterpriseWebSearchCatalog(db, enterpriseId, true);
  return catalog.defaultSetting!;
}

export type EnterpriseWebSearchPlan =
  | { kind: 'disabled' }
  | { kind: 'unconfigured'; message: string }
  | { kind: 'provider'; resolved: ResolvedWebSearchProvider }
  | { kind: 'native_model'; fallback: WebSearchNativeFallbackInfo };

/**
 * Authoritative runtime resolver for `company_web_search`.
 * Pinned targets (`provider` or `native_model`) NEVER silently fall back to another billing source.
 */
export async function resolveEnterpriseWebSearchPlan(
  db: AppDatabase,
  enterpriseId: string,
  sessionSecret: string,
): Promise<EnterpriseWebSearchPlan> {
  const saved = await loadSavedWebSearchDefault(db, enterpriseId);

  if (saved.mode === 'disabled') {
    return { kind: 'disabled' };
  }

  if (saved.mode === 'provider') {
    if (!saved.providerId) {
      throw new DomainError(
        'CONFLICT',
        '当前公司指定的默认联网搜索源缺失；为避免静默切换计费来源，请前往「公司模型 → 默认模型」重新选择。',
        { operation: 'web_search.pinned_invalid' },
      );
    }
    const [row] = await db
      .select()
      .from(webSearchProviders)
      .where(
        and(
          eq(webSearchProviders.id, saved.providerId),
          eq(webSearchProviders.enabled, true),
          or(
            and(eq(webSearchProviders.scope, 'enterprise'), eq(webSearchProviders.enterpriseId, enterpriseId)),
            and(eq(webSearchProviders.scope, 'platform'), isNull(webSearchProviders.enterpriseId)),
          ),
        ),
      );
    if (!row) {
      throw new DomainError(
        'CONFLICT',
        '当前公司指定的默认联网搜索源已停用或已删除；为避免静默切换计费来源，请前往「公司模型 → 默认模型」重新选择。',
        { operation: 'web_search.pinned_invalid' },
      );
    }
    if (row.monthlyQuota !== null) {
      const used = await countMonthlyWebSearches(db, enterpriseId, row.id);
      if (used >= row.monthlyQuota) {
        throw new DomainError(
          'QUOTA_EXCEEDED',
          `搜索源「${row.name}」本月调用已达配额上限（${used}/${row.monthlyQuota}），请调整配额或切换其他搜索源。`,
          { operation: 'web_search.quota' },
        );
      }
    }
    return {
      kind: 'provider',
      resolved: {
        provider: {
          id: row.id,
          scope: row.scope,
          enterpriseId: row.enterpriseId,
          vendor: row.vendor,
          name: row.name,
          baseUrl: row.baseUrl,
          defaultMaxResults: row.defaultMaxResults,
          monthlyQuota: row.monthlyQuota,
        },
        apiKey: decryptRowSecret(row, sessionSecret),
      },
    };
  }

  if (saved.mode === 'native_model') {
    const candidates = await listNativeWebSearchCandidates(db, enterpriseId);
    const matched = candidates.find((c) => c.providerId === saved.modelProviderId);
    if (!matched) {
      throw new DomainError(
        'CONFLICT',
        '当前公司指定的自带联网模型已停用或已删除；为避免静默切换计费来源，请前往「公司模型 → 默认模型」重新选择。',
        { operation: 'web_search.pinned_invalid' },
      );
    }
    return { kind: 'native_model', fallback: matched };
  }

  try {
    const resolved = await resolveEffectiveWebSearchProviderWithSecret(db, enterpriseId, sessionSecret);
    return { kind: 'provider', resolved };
  } catch (err) {
    if (err instanceof DomainError && err.operation === 'web_search.resolve') {
      const fallback = await findNativeWebSearchFallback(db, enterpriseId);
      if (fallback) return { kind: 'native_model', fallback };
      return { kind: 'unconfigured', message: err.message };
    }
    throw err;
  }
}

export async function listPlatformWebSearchProviders(db: AppDatabase): Promise<WebSearchProviderRecord[]> {
  const [rows, usageByProvider] = await Promise.all([
    db
      .select(SAFE_COLUMNS)
      .from(webSearchProviders)
      .where(and(eq(webSearchProviders.scope, 'platform'), isNull(webSearchProviders.enterpriseId)))
      .orderBy(desc(webSearchProviders.isDefault), desc(webSearchProviders.createdAt)),
    getMonthlyUsageByProvider(db),
  ]);

  return rows.map((row) => toRecord(row, usageByProvider.get(row.id) ?? 0, { hideKeyHint: false }));
}

export async function createWebSearchProvider(
  db: AppDatabase,
  params: {
    scope: WebSearchProviderScope;
    enterpriseId: string | null;
    createdBy: string | null;
    input: CreateWebSearchProviderInput;
  },
  sessionSecret: string,
): Promise<WebSearchProviderRecord> {
  const { scope, enterpriseId, createdBy, input } = params;
  const preset = getWebSearchVendorPreset(input.vendor);
  const rawApiKey = input.apiKey?.trim() ?? '';
  if (preset.requiresApiKey && !rawApiKey) {
    throw new DomainError('VALIDATION_ERROR', `${preset.label} 需要填写 API Key`, {
      operation: 'web_search.create',
      field: 'apiKey',
    });
  }

  const baseUrl = validateWebSearchBaseUrl(input.vendor, input.baseUrl ?? preset.defaultBaseUrl);
  const encryptedApiKey = rawApiKey ? encryptWebSearchSecret(rawApiKey, sessionSecret) : null;
  const keyHint = rawApiKey ? maskWebSearchSecretHint(rawApiKey) : null;
  const enabled = input.enabled ?? true;
  const isDefault = enabled ? (input.isDefault ?? false) : false;

  const created = await db.transaction(async (tx) => {
    if (isDefault) {
      await tx
        .update(webSearchProviders)
        .set({ isDefault: false, updatedAt: new Date() })
        .where(
          scope === 'platform'
            ? and(eq(webSearchProviders.scope, 'platform'), isNull(webSearchProviders.enterpriseId), eq(webSearchProviders.isDefault, true))
            : and(eq(webSearchProviders.scope, 'enterprise'), eq(webSearchProviders.enterpriseId, enterpriseId!), eq(webSearchProviders.isDefault, true)),
        );
    }

    const [row] = await tx
      .insert(webSearchProviders)
      .values({
        scope,
        enterpriseId: scope === 'platform' ? null : enterpriseId,
        vendor: input.vendor,
        name: input.name.trim(),
        baseUrl,
        encryptedApiKey,
        keyHint,
        enabled,
        isDefault,
        defaultMaxResults: input.defaultMaxResults ?? 5,
        monthlyQuota: input.monthlyQuota ?? null,
        createdBy,
      })
      .returning(SAFE_COLUMNS);

    return row!;
  });

  return toRecord(created, 0, { hideKeyHint: false });
}

export async function updateWebSearchProvider(
  db: AppDatabase,
  params: {
    scope: WebSearchProviderScope;
    enterpriseId: string | null;
    providerId: string;
    input: UpdateWebSearchProviderInput;
  },
  sessionSecret: string,
): Promise<WebSearchProviderRecord> {
  const { scope, enterpriseId, providerId, input } = params;
  const ownerWhere =
    scope === 'platform'
      ? and(
          eq(webSearchProviders.id, providerId),
          eq(webSearchProviders.scope, 'platform'),
          isNull(webSearchProviders.enterpriseId),
        )
      : and(
          eq(webSearchProviders.id, providerId),
          eq(webSearchProviders.scope, 'enterprise'),
          eq(webSearchProviders.enterpriseId, enterpriseId!),
        );

  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(webSearchProviders).where(ownerWhere);
    if (!existing) {
      throw new DomainError('NOT_FOUND', '未找到对应的搜索源配置', {
        operation: 'web_search.update',
      });
    }

    const nextEnabled = input.enabled ?? existing.enabled;
    const nextIsDefault = !nextEnabled ? false : (input.isDefault ?? existing.isDefault);
    const nextBaseUrl =
      input.baseUrl !== undefined
        ? validateWebSearchBaseUrl(existing.vendor, input.baseUrl)
        : existing.baseUrl;

    const rawApiKey = input.apiKey?.trim() ?? '';
    const nextEncryptedKey = rawApiKey
      ? encryptWebSearchSecret(rawApiKey, sessionSecret)
      : existing.encryptedApiKey;
    const nextKeyHint = rawApiKey ? maskWebSearchSecretHint(rawApiKey) : existing.keyHint;

    if (nextIsDefault && !existing.isDefault) {
      await tx
        .update(webSearchProviders)
        .set({ isDefault: false, updatedAt: new Date() })
        .where(
          scope === 'platform'
            ? and(eq(webSearchProviders.scope, 'platform'), isNull(webSearchProviders.enterpriseId), eq(webSearchProviders.isDefault, true))
            : and(eq(webSearchProviders.scope, 'enterprise'), eq(webSearchProviders.enterpriseId, enterpriseId!), eq(webSearchProviders.isDefault, true)),
        );
    }

    const [row] = await tx
      .update(webSearchProviders)
      .set({
        name: input.name?.trim() ?? existing.name,
        baseUrl: nextBaseUrl,
        encryptedApiKey: nextEncryptedKey,
        keyHint: nextKeyHint,
        enabled: nextEnabled,
        isDefault: nextIsDefault,
        defaultMaxResults: input.defaultMaxResults ?? existing.defaultMaxResults,
        monthlyQuota: input.monthlyQuota !== undefined ? input.monthlyQuota : existing.monthlyQuota,
        updatedAt: new Date(),
      })
      .where(ownerWhere)
      .returning(SAFE_COLUMNS);

    return row!;
  });

  const usageByProvider = await getMonthlyUsageByProvider(db, scope === 'enterprise' ? (enterpriseId ?? undefined) : undefined);
  return toRecord(updated, usageByProvider.get(updated.id) ?? 0, { hideKeyHint: false });
}

export async function deleteWebSearchProvider(
  db: AppDatabase,
  params: {
    scope: WebSearchProviderScope;
    enterpriseId: string | null;
    providerId: string;
  },
): Promise<{ id: string; name: string; vendor: WebSearchVendor }> {
  const { scope, enterpriseId, providerId } = params;
  const ownerWhere =
    scope === 'platform'
      ? and(
          eq(webSearchProviders.id, providerId),
          eq(webSearchProviders.scope, 'platform'),
          isNull(webSearchProviders.enterpriseId),
        )
      : and(
          eq(webSearchProviders.id, providerId),
          eq(webSearchProviders.scope, 'enterprise'),
          eq(webSearchProviders.enterpriseId, enterpriseId!),
        );

  const [deleted] = await db
    .delete(webSearchProviders)
    .where(ownerWhere)
    .returning({
      id: webSearchProviders.id,
      name: webSearchProviders.name,
      vendor: webSearchProviders.vendor,
    });

  if (!deleted) {
    throw new DomainError('NOT_FOUND', '未找到对应的搜索源配置', {
      operation: 'web_search.delete',
    });
  }
  return deleted;
}

export interface ResolvedWebSearchProvider {
  provider: {
    id: string;
    scope: WebSearchProviderScope;
    enterpriseId: string | null;
    vendor: WebSearchVendor;
    name: string;
    baseUrl: string;
    defaultMaxResults: number;
    monthlyQuota: number | null;
  };
  apiKey: string;
}

function decryptRowSecret(
  row: { vendor: WebSearchVendor; encryptedApiKey: string | null; name: string },
  sessionSecret: string,
): string {
  const preset = getWebSearchVendorPreset(row.vendor);
  if (!preset.requiresApiKey) return '';
  if (!row.encryptedApiKey) {
    throw new DomainError('VALIDATION_ERROR', `搜索源「${row.name}」缺少 API Key，请重新配置`, {
      operation: 'web_search.secret',
    });
  }
  return decryptWebSearchSecret(row.encryptedApiKey, sessionSecret);
}

export async function getWebSearchProviderWithSecretById(
  db: AppDatabase,
  params: {
    scope: WebSearchProviderScope;
    enterpriseId: string | null;
    providerId: string;
  },
  sessionSecret: string,
): Promise<ResolvedWebSearchProvider> {
  const { scope, enterpriseId, providerId } = params;
  const ownerWhere =
    scope === 'platform'
      ? and(
          eq(webSearchProviders.id, providerId),
          eq(webSearchProviders.scope, 'platform'),
          isNull(webSearchProviders.enterpriseId),
        )
      : and(
          eq(webSearchProviders.id, providerId),
          eq(webSearchProviders.scope, 'enterprise'),
          eq(webSearchProviders.enterpriseId, enterpriseId!),
        );

  const [row] = await db.select().from(webSearchProviders).where(ownerWhere);
  if (!row) {
    throw new DomainError('NOT_FOUND', '未找到对应的搜索源配置', {
      operation: 'web_search.get',
    });
  }
  return {
    provider: {
      id: row.id,
      scope: row.scope,
      enterpriseId: row.enterpriseId,
      vendor: row.vendor,
      name: row.name,
      baseUrl: row.baseUrl,
      defaultMaxResults: row.defaultMaxResults,
      monthlyQuota: row.monthlyQuota,
    },
    apiKey: decryptRowSecret(row, sessionSecret),
  };
}

export async function resolveEffectiveWebSearchProviderWithSecret(
  db: AppDatabase,
  enterpriseId: string,
  sessionSecret: string,
  explicitProviderId?: string,
): Promise<ResolvedWebSearchProvider> {
  const [enterpriseRows, platformRows] = await Promise.all([
    db
      .select()
      .from(webSearchProviders)
      .where(
        and(
          eq(webSearchProviders.scope, 'enterprise'),
          eq(webSearchProviders.enterpriseId, enterpriseId),
          eq(webSearchProviders.enabled, true),
        ),
      )
      .orderBy(desc(webSearchProviders.isDefault), desc(webSearchProviders.createdAt)),
    db
      .select()
      .from(webSearchProviders)
      .where(
        and(
          eq(webSearchProviders.scope, 'platform'),
          isNull(webSearchProviders.enterpriseId),
          eq(webSearchProviders.enabled, true),
        ),
      )
      .orderBy(desc(webSearchProviders.isDefault), desc(webSearchProviders.createdAt)),
  ]);

  const effective = pickEffectiveProvider(enterpriseRows, platformRows);
  const selected = explicitProviderId
    ? [...enterpriseRows, ...platformRows].find((r) => r.id === explicitProviderId) ?? null
    : effective
      ? [...enterpriseRows, ...platformRows].find((r) => r.id === effective.id) ?? null
      : null;

  if (!selected) {
    throw new DomainError(
      'VALIDATION_ERROR',
      '尚未配置可用的联网搜索源，请前往「公司模型 → 联网搜索」添加（支持 Tavily、博查 Bocha、Brave、Serper 或测试用模拟源）。',
      { operation: 'web_search.resolve' },
    );
  }

  if (selected.monthlyQuota !== null) {
    const used = await countMonthlyWebSearches(db, enterpriseId, selected.id);
    if (used >= selected.monthlyQuota) {
      throw new DomainError(
        'QUOTA_EXCEEDED',
        `搜索源「${selected.name}」本月调用已达配额上限（${used}/${selected.monthlyQuota}），请调整配额或切换其他搜索源。`,
        { operation: 'web_search.quota' },
      );
    }
  }

  return {
    provider: {
      id: selected.id,
      scope: selected.scope,
      enterpriseId: selected.enterpriseId,
      vendor: selected.vendor,
      name: selected.name,
      baseUrl: selected.baseUrl,
      defaultMaxResults: selected.defaultMaxResults,
      monthlyQuota: selected.monthlyQuota,
    },
    apiKey: decryptRowSecret(selected, sessionSecret),
  };
}

export async function recordWebSearchLog(
  db: AppDatabase,
  entry: {
    enterpriseId: string;
    providerId: string | null;
    vendor: string;
    actorUserId: string | null;
    query: string;
    resultCount: number;
    status: 'ok' | 'error';
    latencyMs: number;
    errorMessage?: string | null;
  },
): Promise<void> {
  await db.insert(webSearchLogs).values({
    enterpriseId: entry.enterpriseId,
    providerId: entry.providerId,
    vendor: entry.vendor,
    actorUserId: entry.actorUserId,
    query: entry.query.slice(0, 300),
    resultCount: Math.max(0, Math.floor(entry.resultCount)),
    status: entry.status,
    latencyMs: Math.max(0, Math.floor(entry.latencyMs)),
    errorMessage: entry.errorMessage ? entry.errorMessage.slice(0, 500) : null,
  });
}
