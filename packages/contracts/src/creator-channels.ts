import { z } from 'zod';

export const CREATOR_PLATFORMS = [
  'xiaohongshu',
  'douyin',
  'x',
  'bilibili',
  'wechat_oa',
] as const;
export type CreatorPlatform = (typeof CREATOR_PLATFORMS)[number];

export const CHANNEL_INGEST_TRACKS = ['official_api', 'csv_webhook'] as const;
export type ChannelIngestTrack = (typeof CHANNEL_INGEST_TRACKS)[number];

export const CHANNEL_ACCOUNT_STATUSES = ['active', 'paused', 'error'] as const;
export type ChannelAccountStatus = (typeof CHANNEL_ACCOUNT_STATUSES)[number];

export const CHANNEL_SYNC_SOURCES = [
  'official_api',
  'csv_import',
  'json_import',
  'webhook',
] as const;
export type ChannelSyncSource = (typeof CHANNEL_SYNC_SOURCES)[number];

export interface CreatorPlatformMeta {
  key: CreatorPlatform;
  name: string;
  defaultTrack: ChannelIngestTrack;
  supportsOfficialApi: boolean;
  officialApiHosts: readonly string[];
  guideHint: string;
}

export const CREATOR_PLATFORM_META: Record<CreatorPlatform, CreatorPlatformMeta> = {
  xiaohongshu: {
    key: 'xiaohongshu',
    name: '小红书',
    defaultTrack: 'csv_webhook',
    supportsOfficialApi: false,
    officialApiHosts: [],
    guideHint: '建议通过创作者后台导出 CSV/JSON 导入或使用加密 Webhook 同步。',
  },
  douyin: {
    key: 'douyin',
    name: '抖音',
    defaultTrack: 'official_api',
    supportsOfficialApi: true,
    officialApiHosts: ['open.douyin.com'],
    guideHint: '支持抖音开放平台 Access Token 同步，也可通过 CSV/Webhook 导入。',
  },
  x: {
    key: 'x',
    name: 'X',
    defaultTrack: 'official_api',
    supportsOfficialApi: true,
    officialApiHosts: ['api.x.com', 'api.twitter.com'],
    guideHint: '支持 X API v2 Bearer Token 同步，也可通过 CSV/Webhook 导入。',
  },
  bilibili: {
    key: 'bilibili',
    name: '哔哩哔哩',
    defaultTrack: 'official_api',
    supportsOfficialApi: true,
    officialApiHosts: ['api.bilibili.com', 'member.bilibili.com'],
    guideHint: '支持哔哩哔哩开放平台凭证同步，也可通过 CSV/Webhook 导入。',
  },
  wechat_oa: {
    key: 'wechat_oa',
    name: '微信公众号',
    defaultTrack: 'official_api',
    supportsOfficialApi: true,
    officialApiHosts: ['api.weixin.qq.com'],
    guideHint: '支持微信公众号接口 Access Token 同步，也可通过 CSV/Webhook 导入。',
  },
};

export interface CreatorChannelAccountRecord {
  id: string;
  enterpriseId: string;
  platform: CreatorPlatform;
  displayName: string;
  accountHandle: string | null;
  externalAccountId: string | null;
  ingestTrack: ChannelIngestTrack;
  status: ChannelAccountStatus;
  hasCredentials: boolean;
  credentialHint: string | null;
  webhookTokenHint: string | null;
  webhookPath: string;
  lastSyncAt: string | null;
  lastSyncStatus: 'success' | 'failed' | null;
  lastSyncError: string | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelMetricSnapshotRecord {
  id: string;
  enterpriseId: string;
  accountId: string;
  platform: CreatorPlatform;
  snapshotDate: string;
  followers: number;
  views: number;
  likes: number;
  bookmarks: number;
  comments: number;
  shares: number;
  clicks: number;
  source: ChannelSyncSource;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelContentItemRecord {
  id: string;
  enterpriseId: string;
  accountId: string;
  accountName: string;
  platform: CreatorPlatform;
  externalContentId: string;
  title: string;
  contentUrl: string | null;
  publishedAt: string | null;
  views: number;
  likes: number;
  bookmarks: number;
  comments: number;
  shares: number;
  clicks: number;
  linkedCampaignId: string | null;
  source: ChannelSyncSource;
  updatedAt: string;
}

export interface ChannelSyncRunRecord {
  id: string;
  accountId: string;
  accountName: string;
  platform: CreatorPlatform;
  triggerSource: ChannelSyncSource;
  status: 'success' | 'failed';
  snapshotsUpserted: number;
  contentsUpserted: number;
  errorMessage: string | null;
  triggeredByUserId: string | null;
  createdAt: string;
}

export interface ChannelPlatformSummary {
  platform: CreatorPlatform;
  accountCount: number;
  followers: number;
  views: number;
  interactions: number;
  clicks: number;
}

export interface ChannelDailyTrendPoint {
  date: string;
  views: number;
  interactions: number;
  clicks: number;
  followers: number;
}

export interface ChannelDashboardResponse {
  days: number;
  totals: {
    accountCount: number;
    followers: number;
    views: number;
    likes: number;
    bookmarks: number;
    comments: number;
    shares: number;
    clicks: number;
    interactions: number;
  };
  platforms: ChannelPlatformSummary[];
  trends: ChannelDailyTrendPoint[];
  contents: ChannelContentItemRecord[];
  syncRuns: ChannelSyncRunRecord[];
}

const nonNegativeInt = z.coerce.number().int().min(0).max(1_000_000_000).default(0);

const safeOptionalUrl = z
  .string()
  .trim()
  .max(500)
  .refine(
    (val) => {
      if (!val) return true;
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
      } catch {
        return false;
      }
    },
    { message: '链接必须为合法的 http/https 地址' },
  )
  .nullable()
  .optional();

export const createChannelAccountSchema = z.object({
  platform: z.enum(CREATOR_PLATFORMS),
  displayName: z.string().trim().min(1, '账号名称不能为空').max(100, '账号名称最多 100 个字符'),
  accountHandle: z.string().trim().max(120).nullable().optional(),
  externalAccountId: z.string().trim().max(160).nullable().optional(),
  ingestTrack: z.enum(CHANNEL_INGEST_TRACKS),
  apiCredential: z.string().trim().max(4000).nullable().optional(),
}).superRefine((val, ctx) => {
  if (val.ingestTrack === 'official_api' && !CREATOR_PLATFORM_META[val.platform].supportsOfficialApi) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['ingestTrack'],
      message: `${CREATOR_PLATFORM_META[val.platform].name}暂不支持官方 API 直连，请选择 CSV / Webhook 轨道`,
    });
  }
});

export const updateChannelAccountSchema = z.object({
  displayName: z.string().trim().min(1, '账号名称不能为空').max(100).optional(),
  accountHandle: z.string().trim().max(120).nullable().optional(),
  externalAccountId: z.string().trim().max(160).nullable().optional(),
  status: z.enum(CHANNEL_ACCOUNT_STATUSES).optional(),
  ingestTrack: z.enum(CHANNEL_INGEST_TRACKS).optional(),
  apiCredential: z.string().trim().max(4000).nullable().optional(),
});

export const channelSnapshotInputSchema = z.object({
  snapshotDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式必须为 YYYY-MM-DD'),
  followers: nonNegativeInt,
  views: nonNegativeInt,
  likes: nonNegativeInt,
  bookmarks: nonNegativeInt,
  comments: nonNegativeInt,
  shares: nonNegativeInt,
  clicks: nonNegativeInt,
});

export const channelContentInputSchema = z.object({
  externalContentId: z.string().trim().min(1, '作品ID不能为空').max(160),
  title: z.string().trim().min(1, '作品标题不能为空').max(240),
  contentUrl: safeOptionalUrl,
  publishedAt: z.string().trim().max(64).nullable().optional(),
  views: nonNegativeInt,
  likes: nonNegativeInt,
  bookmarks: nonNegativeInt,
  comments: nonNegativeInt,
  shares: nonNegativeInt,
  clicks: nonNegativeInt,
  linkedCampaignId: z.string().uuid().nullable().optional(),
  snapshotDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式必须为 YYYY-MM-DD').optional(),
  snapshotAt: z.string().trim().max(64).nullable().optional(),
});

export const importChannelDataSchema = z.object({
  format: z.enum(['csv', 'json']),
  csvText: z.string().max(500_000).optional(),
  snapshots: z.array(channelSnapshotInputSchema).max(500).optional(),
  contents: z.array(channelContentInputSchema).max(500).optional(),
});

export const CHANNEL_EXTENSION_PROTOCOL_VERSION = 1 as const;

export const webhookClientMetaSchema = z.object({
  sourceApp: z.enum(['chrome_extension', 'script', 'workflow']).default('script'),
  extensionVersion: z.string().trim().max(32).optional(),
  pageHost: z.string().trim().max(120).optional(),
});

export interface ChannelWebhookPingResponse {
  ok: true;
  protocolVersion: typeof CHANNEL_EXTENSION_PROTOCOL_VERSION;
  enterprise: {
    id: string;
    name: string;
  };
  account: {
    id: string;
    platform: CreatorPlatform;
    displayName: string;
    accountHandle: string | null;
    status: ChannelAccountStatus;
    lastSyncAt: string | null;
  };
  capabilities: {
    maxSnapshotsPerPush: number;
    maxContentsPerPush: number;
    supportsSubmissionId: boolean;
  };
}

export interface ChannelExtensionPairingConfig {
  protocolVersion: typeof CHANNEL_EXTENSION_PROTOCOL_VERSION;
  platform: CreatorPlatform;
  accountName: string;
  endpoint: string;
  pingEndpoint: string;
  token: string;
}

export const webhookChannelPayloadSchema = z.object({
  submissionId: z.string().trim().min(1).max(120).optional(),
  clientMeta: webhookClientMetaSchema.optional(),
  snapshots: z.array(channelSnapshotInputSchema).max(200).default([]),
  contents: z.array(channelContentInputSchema).max(200).default([]),
});

export const channelDashboardQuerySchema = z.object({
  platform: z.enum(CREATOR_PLATFORMS).optional(),
  accountId: z.string().uuid().optional(),
  days: z.coerce.number().int().min(1).max(365).default(30),
});
