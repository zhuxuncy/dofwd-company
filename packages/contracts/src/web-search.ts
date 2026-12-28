import { z } from 'zod';
import { deriveModelCapabilities } from './models.js';
import type { ModelPurposeScope, ModelVendor } from './domains.js';

export const WEB_SEARCH_VENDORS = ['tavily', 'bocha', 'brave', 'serper', 'mock'] as const;
export type WebSearchVendor = (typeof WEB_SEARCH_VENDORS)[number];

export const NATIVE_WEB_SEARCH_VENDORS = ['qwen', 'gemini', 'openai', 'kimi'] as const;
export type NativeWebSearchVendor = (typeof NATIVE_WEB_SEARCH_VENDORS)[number];

const NATIVE_SEARCH_DEFAULT_MODEL: Record<NativeWebSearchVendor, string> = {
  qwen: 'qwen-plus',
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4o-mini',
  kimi: 'moonshot-v1-8k',
};

const NATIVE_SEARCH_VENDOR_RANK: Record<NativeWebSearchVendor, number> = {
  qwen: 0,
  gemini: 1,
  openai: 2,
  kimi: 3,
};

export interface WebSearchNativeFallbackInfo {
  providerId: string;
  connectionId?: string | null;
  providerName: string;
  vendor: NativeWebSearchVendor;
  model: string;
  scope: 'enterprise' | 'platform';
}

export interface NativeWebSearchCandidateRow {
  id: string;
  scope: string;
  vendor: string;
  providerKind: string;
  purposeScope: string;
  name: string;
  defaultModel: string;
  enabled: boolean;
  isDefault: boolean;
  hasApiKey: boolean;
}

export function isNativeWebSearchVendor(vendor: string): vendor is NativeWebSearchVendor {
  return (NATIVE_WEB_SEARCH_VENDORS as readonly string[]).includes(vendor);
}

/**
 * Resolves a chat-capable model ID for native web search on the given vendor.
 * When a vendor key is currently bound to image/video/audio (e.g. DashScope
 * `qwen-image-3.0`), automatically maps to the vendor's standard search model.
 */
export function resolveNativeSearchModel(
  vendor: NativeWebSearchVendor,
  purposeScope: string,
  defaultModel: string,
): string {
  const caps = deriveModelCapabilities({
    vendor: vendor as ModelVendor,
    model: defaultModel,
    purposeScope: purposeScope as ModelPurposeScope,
  });
  if (purposeScope === 'chat' && !caps.mediaOnly && defaultModel.trim()) {
    return defaultModel.trim();
  }
  return NATIVE_SEARCH_DEFAULT_MODEL[vendor];
}

export const WEB_SEARCH_DEFAULT_MODES = ['auto', 'provider', 'native_model', 'disabled'] as const;
export type WebSearchDefaultMode = (typeof WEB_SEARCH_DEFAULT_MODES)[number];

export const saveEnterpriseWebSearchDefaultSchema = z.object({
  mode: z.enum(WEB_SEARCH_DEFAULT_MODES),
  providerId: z.string().uuid().nullable().optional(),
  modelProviderId: z.string().uuid().nullable().optional(),
  connectionId: z.string().uuid().nullable().optional(),
  model: z.string().trim().min(1, '模型 ID 不能为空').max(120).nullable().optional(),
});
export type SaveEnterpriseWebSearchDefaultInput = z.infer<typeof saveEnterpriseWebSearchDefaultSchema>;

export type WebSearchResolvedTarget =
  | { kind: 'provider'; id: string; name: string; vendor: WebSearchVendor; scope: WebSearchProviderScope }
  | {
      kind: 'native_model';
      id: string;
      name: string;
      vendor: NativeWebSearchVendor;
      model: string;
      scope: 'enterprise' | 'platform';
    }
  | { kind: 'disabled' };

export interface WebSearchDefaultSetting {
  mode: WebSearchDefaultMode;
  providerId: string | null;
  modelProviderId: string | null;
  invalid: boolean;
  invalidReason: string | null;
  resolved: WebSearchResolvedTarget | null;
}

/**
 * Returns all eligible native-search-capable model rows sorted by routing preference:
 * enterprise > platform, chat-capable > media key reuse, isDefault, vendor rank (qwen first).
 */
export function listSortedNativeWebSearchCandidates<T extends NativeWebSearchCandidateRow>(
  rows: readonly T[],
): Array<{ row: T; vendor: NativeWebSearchVendor; model: string; scope: 'enterprise' | 'platform' }> {
  const eligible = rows.filter(
    (row) =>
      row.enabled &&
      row.hasApiKey &&
      row.providerKind !== 'synthetic_mock' &&
      (row.scope === 'enterprise' || row.scope === 'platform') &&
      isNativeWebSearchVendor(row.vendor),
  );
  if (eligible.length === 0) return [];

  const isChatCapable = (row: T) => {
    const caps = deriveModelCapabilities({
      vendor: row.vendor as ModelVendor,
      model: row.defaultModel,
      purposeScope: row.purposeScope as ModelPurposeScope,
    });
    return row.purposeScope === 'chat' && !caps.mediaOnly;
  };

  const sorted = [...eligible].sort((a, b) => {
    const scopeDiff = (a.scope === 'enterprise' ? 0 : 1) - (b.scope === 'enterprise' ? 0 : 1);
    if (scopeDiff !== 0) return scopeDiff;
    const chatDiff = (isChatCapable(a) ? 0 : 1) - (isChatCapable(b) ? 0 : 1);
    if (chatDiff !== 0) return chatDiff;
    const defaultDiff = (a.isDefault ? 0 : 1) - (b.isDefault ? 0 : 1);
    if (defaultDiff !== 0) return defaultDiff;
    return (
      NATIVE_SEARCH_VENDOR_RANK[a.vendor as NativeWebSearchVendor] -
      NATIVE_SEARCH_VENDOR_RANK[b.vendor as NativeWebSearchVendor]
    );
  });

  return sorted.map((row) => {
    const vendor = row.vendor as NativeWebSearchVendor;
    return {
      row,
      vendor,
      model: resolveNativeSearchModel(vendor, row.purposeScope, row.defaultModel),
      scope: row.scope === 'enterprise' ? 'enterprise' : 'platform',
    };
  });
}

/**
 * Single source of truth for picking the best native-search-capable model row
 * shared between `governance` (catalog status) and `model-gateway` (execution).
 */
export function selectNativeWebSearchCandidate<T extends NativeWebSearchCandidateRow>(
  rows: readonly T[],
): { row: T; vendor: NativeWebSearchVendor; model: string; scope: 'enterprise' | 'platform' } | null {
  return listSortedNativeWebSearchCandidates(rows)[0] ?? null;
}

export const WEB_SEARCH_PROVIDER_SCOPES = ['platform', 'enterprise'] as const;
export type WebSearchProviderScope = (typeof WEB_SEARCH_PROVIDER_SCOPES)[number];

export const WEB_SEARCH_TIME_RANGES = ['any', 'day', 'week', 'month', 'year'] as const;
export type WebSearchTimeRange = (typeof WEB_SEARCH_TIME_RANGES)[number];

export const WEB_SEARCH_TOPICS = ['general', 'news'] as const;
export type WebSearchTopic = (typeof WEB_SEARCH_TOPICS)[number];

export interface WebSearchVendorPreset {
  vendor: WebSearchVendor;
  label: string;
  region: 'global' | 'cn' | 'local';
  defaultBaseUrl: string;
  description: string;
  requiresApiKey: boolean;
}

export const WEB_SEARCH_VENDOR_PRESETS: readonly WebSearchVendorPreset[] = [
  {
    vendor: 'tavily',
    label: 'Tavily Search',
    region: 'global',
    defaultBaseUrl: 'https://api.tavily.com/search',
    description: 'AI 调研原生搜索，支持摘要与新闻过滤',
    requiresApiKey: true,
  },
  {
    vendor: 'bocha',
    label: '博查 Bocha',
    region: 'cn',
    defaultBaseUrl: 'https://api.bochaai.com/v1/web-search',
    description: '中文全网搜索优化，国内直连无需代理',
    requiresApiKey: true,
  },
  {
    vendor: 'brave',
    label: 'Brave Search',
    region: 'global',
    defaultBaseUrl: 'https://api.search.brave.com/res/v1/web/search',
    description: '独立全球网页索引，低延迟',
    requiresApiKey: true,
  },
  {
    vendor: 'serper',
    label: 'Serper (Google)',
    region: 'global',
    defaultBaseUrl: 'https://google.serper.dev/search',
    description: 'Google 实时搜索结果接口',
    requiresApiKey: true,
  },
  {
    vendor: 'mock',
    label: '合成模拟搜索（仅测试）',
    region: 'local',
    defaultBaseUrl: 'https://mock.local/search',
    description: '离线验收与联调用确定性模拟结果，不作为真实对外依据',
    requiresApiKey: false,
  },
];

export function getWebSearchVendorPreset(vendor: WebSearchVendor): WebSearchVendorPreset {
  const found = WEB_SEARCH_VENDOR_PRESETS.find((item) => item.vendor === vendor);
  if (!found) {
    throw new Error(`未知搜索厂商预设：${vendor}`);
  }
  return found;
}

export const createWebSearchProviderSchema = z.object({
  vendor: z.enum(WEB_SEARCH_VENDORS),
  name: z.string().trim().min(1, '请填写搜索源名称').max(80, '名称不超过 80 字'),
  baseUrl: z.string().trim().min(1, '请填写接口端点').max(300, '端点长度不超过 300 字符').optional(),
  apiKey: z.string().trim().max(500, '密钥长度异常').optional(),
  enabled: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  defaultMaxResults: z.number().int().min(1).max(10).optional(),
  monthlyQuota: z.number().int().min(0).max(1_000_000).nullable().optional(),
});
export type CreateWebSearchProviderInput = z.infer<typeof createWebSearchProviderSchema>;

export const updateWebSearchProviderSchema = z.object({
  name: z.string().trim().min(1, '请填写搜索源名称').max(80, '名称不超过 80 字').optional(),
  baseUrl: z.string().trim().min(1, '请填写接口端点').max(300, '端点长度不超过 300 字符').optional(),
  // Empty string or omitted preserves existing secret; non-empty rotates key.
  apiKey: z.string().trim().max(500, '密钥长度异常').optional(),
  enabled: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  defaultMaxResults: z.number().int().min(1).max(10).optional(),
  monthlyQuota: z.number().int().min(0).max(1_000_000).nullable().optional(),
});
export type UpdateWebSearchProviderInput = z.infer<typeof updateWebSearchProviderSchema>;

export const testWebSearchProviderSchema = z.object({
  query: z.string().trim().min(1).max(120).optional(),
});
export type TestWebSearchProviderInput = z.infer<typeof testWebSearchProviderSchema>;

export const companyWebSearchInputSchema = z.object({
  query: z.string().trim().min(1, '搜索关键词不能为空').max(300, '搜索关键词不超过 300 字'),
  maxResults: z.number().int().min(1).max(10).optional(),
  timeRange: z.enum(WEB_SEARCH_TIME_RANGES).optional(),
  topic: z.enum(WEB_SEARCH_TOPICS).optional(),
  includeDomains: z.array(z.string().trim().min(1).max(120)).max(5).optional(),
});
export type CompanyWebSearchInput = z.infer<typeof companyWebSearchInputSchema>;

export interface WebSearchProviderRecord {
  id: string;
  scope: WebSearchProviderScope;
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
  monthlyUsed: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
  publishedAt: string | null;
  source: string | null;
}

export interface WebSearchExecutionResult {
  vendor: WebSearchVendor;
  providerId: string;
  providerName: string;
  scope: WebSearchProviderScope;
  query: string;
  results: WebSearchResultItem[];
  latencyMs: number;
  isMock: boolean;
}

export interface WebSearchCatalogResponse {
  vendors: WebSearchVendorPreset[];
  canManage: boolean;
  enterprise: WebSearchProviderRecord[];
  platform: WebSearchProviderRecord[];
  effectiveProviderId: string | null;
  monthlyUsed: number;
  nativeFallback?: WebSearchNativeFallbackInfo | null;
  nativeCandidates?: WebSearchNativeFallbackInfo[];
  defaultSetting?: WebSearchDefaultSetting;
}

export interface WebSearchTestResult {
  ok: boolean;
  vendor: WebSearchVendor;
  latencyMs: number;
  resultCount: number;
  sampleTitle: string | null;
  message: string;
  isMock: boolean;
}
