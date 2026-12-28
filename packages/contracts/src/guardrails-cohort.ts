import { z } from 'zod';

export type GuardrailPlatform =
  | 'xiaohongshu'
  | 'douyin'
  | 'bilibili'
  | 'x'
  | 'wechat_article'
  | 'zhihu'
  | 'short_post'
  | 'landing_page'
  | 'other';

export type GuardrailSeverity = 'blocking' | 'warning';

export interface PublishGuardrailIssue {
  id: string;
  platform: GuardrailPlatform;
  severity: GuardrailSeverity;
  title: string;
  detail: string;
  matched?: string;
}

export interface PublishGuardrailReport {
  platform: GuardrailPlatform;
  platformLabel: string;
  checkedAt: string;
  ok: boolean;
  blockingCount: number;
  warningCount: number;
  issues: PublishGuardrailIssue[];
  suggestedUtmUrl: string | null;
  xhsOverseasModelGuardEnabled: boolean;
}

export const COHORT_DAYS = [1, 3, 7] as const;
export type CohortDay = (typeof COHORT_DAYS)[number];

export interface CohortSliceMetrics {
  views: number;
  likes: number;
  bookmarks: number;
  comments: number;
  shares: number;
  clicks: number;
  interactions: number;
  engagementRate: number;
}

export interface CohortSliceResult {
  day: CohortDay;
  status: 'ready' | 'pending' | 'missing';
  snapshotAt: string | null;
  metrics: CohortSliceMetrics | null;
}

export interface CohortComparisonMetrics {
  day: CohortDay;
  currentViews: number | null;
  previousViews: number | null;
  viewsMultiple: number | null;
  currentEngagementRate: number | null;
  previousEngagementRate: number | null;
  engagementRateDelta: number | null;
}

export interface CohortReviewItem {
  id: string;
  sourceKind: 'campaign' | 'content';
  title: string;
  platform: string;
  slug: string | null;
  publishedAt: string;
  slices: Record<CohortDay, CohortSliceResult>;
  ctaClicks: number;
  conversions: number;
  vsPrevDay1Multiple: number | null;
  vsPrevDay3Multiple: number | null;
  vsPrevDay7Multiple: number | null;
}

export interface CohortPlatformShareItem {
  platform: string;
  views: number;
  sharePct: number;
  interactions: number;
  followerDelta7d: number | null;
}

export interface CohortUtmFunnel {
  views: number;
  interactions: number;
  ctaClicks: number;
  conversions: number;
}

export interface CohortReviewReport {
  generatedAt: string;
  hasBaseline: boolean;
  latestItemTitle: string | null;
  previousItemTitle: string | null;
  latestComparison: Record<CohortDay, CohortComparisonMetrics>;
  platformShare: CohortPlatformShareItem[];
  utmFunnel: CohortUtmFunnel;
  items: CohortReviewItem[];
}

export const updateEnterpriseGuardrailsSchema = z.object({
  xhsOverseasModelGuardEnabled: z.boolean(),
});

export const postWeeklyReportCardSchema = z.object({
  focusDay: z.union([z.literal(1), z.literal(3), z.literal(7)]).default(7),
  note: z.string().trim().max(300).optional(),
});
