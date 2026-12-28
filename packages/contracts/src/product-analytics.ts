import { z } from 'zod';

export const PRODUCT_ANALYTICS_PROTOCOL_VERSION = 1;

export const PRODUCT_ANALYTICS_PROVIDERS = [
  'custom_webhook',
  'ga4',
  'plausible',
  'posthog',
  'umami',
] as const;
export type ProductAnalyticsProvider = (typeof PRODUCT_ANALYTICS_PROVIDERS)[number];

export const PRODUCT_ANALYTICS_INGEST_SOURCES = [
  'webhook',
  'json_import',
  'manual',
] as const;
export type ProductAnalyticsIngestSource = (typeof PRODUCT_ANALYTICS_INGEST_SOURCES)[number];

export const PRODUCT_ANALYTICS_SOURCE_STATUSES = ['active', 'paused'] as const;
export type ProductAnalyticsSourceStatus = (typeof PRODUCT_ANALYTICS_SOURCE_STATUSES)[number];

const dateStrSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式须为 YYYY-MM-DD');
const countSchema = z.number().int().min(0).max(1_000_000_000);
const rateSchema = z.number().finite().min(0).max(100);

const optionalHttpUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine(
    (v) => v === '' || /^https?:\/\//i.test(v),
    'URL 必须以 http:// 或 https:// 开头',
  )
  .optional()
  .nullable();

export const trafficSourceBreakdownSchema = z.object({
  source: z.string().trim().min(1).max(120),
  sessions: countSchema.default(0),
  visitors: countSchema.optional(),
  conversions: countSchema.optional(),
});
export type TrafficSourceBreakdown = z.infer<typeof trafficSourceBreakdownSchema>;

export const utmCampaignBreakdownSchema = z.object({
  campaign: z.string().trim().min(1).max(160),
  source: z.string().trim().max(120).optional(),
  medium: z.string().trim().max(120).optional(),
  sessions: countSchema.default(0),
  clicks: countSchema.optional(),
  conversions: countSchema.optional(),
});
export type UtmCampaignBreakdown = z.infer<typeof utmCampaignBreakdownSchema>;

export const topPageBreakdownSchema = z.object({
  path: z.string().trim().min(1).max(300),
  pageviews: countSchema.default(0),
  visitors: countSchema.optional(),
});
export type TopPageBreakdown = z.infer<typeof topPageBreakdownSchema>;

const customMetricsSchema = z
  .record(z.string().trim().min(1).max(64), z.number().finite())
  .refine((obj) => Object.keys(obj).length <= 40, '自定义指标最多支持 40 个键');

export const createProductAnalyticsSourceSchema = z.object({
  name: z.string().trim().min(1, '请填写数据源名称').max(80),
  providerType: z.enum(PRODUCT_ANALYTICS_PROVIDERS).default('custom_webhook'),
  siteUrl: optionalHttpUrlSchema,
  timezone: z.string().trim().min(1).max(64).default('Asia/Shanghai'),
});
export type CreateProductAnalyticsSourceInput = z.infer<typeof createProductAnalyticsSourceSchema>;

export const updateProductAnalyticsSourceSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  providerType: z.enum(PRODUCT_ANALYTICS_PROVIDERS).optional(),
  siteUrl: optionalHttpUrlSchema,
  timezone: z.string().trim().min(1).max(64).optional(),
  status: z.enum(PRODUCT_ANALYTICS_SOURCE_STATUSES).optional(),
});
export type UpdateProductAnalyticsSourceInput = z.infer<typeof updateProductAnalyticsSourceSchema>;

export const productAnalyticsDailyInputSchema = z.object({
  snapshotDate: dateStrSchema,
  visitors: countSchema.nullable().optional(),
  pageviews: countSchema.nullable().optional(),
  sessions: countSchema.nullable().optional(),
  downloadViews: countSchema.nullable().optional(),
  downloadClicks: countSchema.nullable().optional(),
  contactSubmits: countSchema.nullable().optional(),
  bounceRate: rateSchema.nullable().optional(),
  totalUsers: countSchema.nullable().optional(),
  newRegistrations: countSchema.nullable().optional(),
  firstActivated: countSchema.nullable().optional(),
  activationRate7d: rateSchema.nullable().optional(),
  dau: countSchema.nullable().optional(),
  wau: countSchema.nullable().optional(),
  mau: countSchema.nullable().optional(),
  retentionD1: rateSchema.nullable().optional(),
  retentionD7: rateSchema.nullable().optional(),
  retentionD30: rateSchema.nullable().optional(),
  trafficSources: z.array(trafficSourceBreakdownSchema).max(50).optional(),
  utmCampaigns: z.array(utmCampaignBreakdownSchema).max(50).optional(),
  topPages: z.array(topPageBreakdownSchema).max(50).optional(),
  customMetrics: customMetricsSchema.optional(),
});
export type ProductAnalyticsDailyInput = z.infer<typeof productAnalyticsDailyInputSchema>;

export const productAnalyticsClientMetaSchema = z
  .object({
    appVersion: z.string().trim().max(40).optional(),
    collector: z.string().trim().max(64).optional(),
    sentAt: z.string().trim().max(48).optional(),
  })
  .optional();

export const webhookProductAnalyticsPayloadSchema = z.object({
  submissionId: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[a-zA-Z0-9._:-]+$/, 'submissionId 仅支持字母、数字及 . _ : -')
    .optional(),
  clientMeta: productAnalyticsClientMetaSchema,
  snapshots: z.array(productAnalyticsDailyInputSchema).min(1).max(200),
});
export type WebhookProductAnalyticsPayload = z.infer<typeof webhookProductAnalyticsPayloadSchema>;

export const importProductAnalyticsSchema = z.object({
  source: z.enum(['json_import', 'manual']).default('manual'),
  snapshots: z.array(productAnalyticsDailyInputSchema).min(1).max(200),
});
export type ImportProductAnalyticsInput = z.infer<typeof importProductAnalyticsSchema>;

export const productAnalyticsDashboardQuerySchema = z.object({
  days: z.coerce.number().int().refine((v) => v === 7 || v === 30 || v === 90, 'days 仅支持 7/30/90').default(30),
  sourceId: z.string().uuid().optional(),
});
export type ProductAnalyticsDashboardQuery = z.infer<typeof productAnalyticsDashboardQuerySchema>;

export interface ProductAnalyticsSourceRecord {
  id: string;
  enterpriseId: string;
  name: string;
  providerType: ProductAnalyticsProvider;
  siteUrl: string | null;
  timezone: string;
  status: ProductAnalyticsSourceStatus;
  webhookTokenHint: string | null;
  lastSyncAt: string | null;
  lastSyncStatus: 'success' | 'failed' | null;
  lastSyncError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProductAnalyticsSourceCreatedResponse {
  source: ProductAnalyticsSourceRecord;
  webhookToken: string;
  webhookSecret: string;
}

export interface ProductAnalyticsDailyRecord {
  id: string;
  sourceId: string;
  snapshotDate: string;
  visitors: number | null;
  pageviews: number | null;
  sessions: number | null;
  downloadViews: number | null;
  downloadClicks: number | null;
  contactSubmits: number | null;
  bounceRate: number | null;
  totalUsers: number | null;
  newRegistrations: number | null;
  firstActivated: number | null;
  activationRate7d: number | null;
  dau: number | null;
  wau: number | null;
  mau: number | null;
  retentionD1: number | null;
  retentionD7: number | null;
  retentionD30: number | null;
  trafficSources: TrafficSourceBreakdown[];
  utmCampaigns: UtmCampaignBreakdown[];
  topPages: TopPageBreakdown[];
  customMetrics: Record<string, number>;
  ingestSource: ProductAnalyticsIngestSource;
  updatedAt: string;
}

export interface ProductAnalyticsSyncRunRecord {
  id: string;
  sourceId: string;
  sourceName: string;
  triggerSource: ProductAnalyticsIngestSource;
  status: 'success' | 'failed';
  snapshotsUpserted: number;
  errorMessage: string | null;
  createdAt: string;
}

export interface ProductAnalyticsDashboardResponse {
  rangeDays: 7 | 30 | 90;
  totals: {
    visitors: number | null;
    pageviews: number | null;
    sessions: number | null;
    downloadViews: number | null;
    downloadClicks: number | null;
    contactSubmits: number | null;
    newRegistrations: number | null;
    firstActivated: number | null;
  };
  latest: {
    snapshotDate: string | null;
    totalUsers: number | null;
    dau: number | null;
    wau: number | null;
    mau: number | null;
    activationRate7d: number | null;
    retentionD1: number | null;
    retentionD7: number | null;
    retentionD30: number | null;
    bounceRate: number | null;
  };
  customMetrics: Record<string, number>;
  trafficSources: TrafficSourceBreakdown[];
  utmCampaigns: UtmCampaignBreakdown[];
  topPages: TopPageBreakdown[];
  trend: ProductAnalyticsDailyRecord[];
  sources: ProductAnalyticsSourceRecord[];
  recentRuns: ProductAnalyticsSyncRunRecord[];
}

export interface ProductAnalyticsWebhookPingResponse {
  ok: true;
  protocolVersion: number;
  enterprise: { id: string; name: string };
  source: {
    id: string;
    name: string;
    providerType: ProductAnalyticsProvider;
    status: ProductAnalyticsSourceStatus;
    lastSyncAt: string | null;
  };
  capabilities: {
    maxSnapshotsPerPush: number;
    supportsSubmissionId: boolean;
    supportsPartialMerge: boolean;
  };
}
