import { z } from 'zod';

export const COMPANY_EVENT_CATEGORIES = [
  'task_lifecycle',
  'channel_metrics',
  'product_evidence',
  'product_analytics',
  'inbox_todo',
  'budget_alert',
] as const;

export const companyEventCategorySchema = z.enum(COMPANY_EVENT_CATEGORIES);
export type CompanyEventCategory = z.infer<typeof companyEventCategorySchema>;

export const COMPANY_EVENT_SEVERITIES = ['info', 'important', 'critical'] as const;
export const companyEventSeveritySchema = z.enum(COMPANY_EVENT_SEVERITIES);
export type CompanyEventSeverity = z.infer<typeof companyEventSeveritySchema>;

export const COMPANY_EVENT_MOODS = [
  'work',
  'thinking',
  'waiting',
  'celebrate',
  'alert',
  'curious',
  'idle',
] as const;
export const companyEventMoodSchema = z.enum(COMPANY_EVENT_MOODS);
export type CompanyEventMood = z.infer<typeof companyEventMoodSchema>;

export type PetAnimationBucket =
  | 'idle'
  | 'work'
  | 'thinking'
  | 'waiting'
  | 'celebrate'
  | 'alert'
  | 'play';

export const companyEventCategoriesEnabledSchema = z.object({
  task_lifecycle: z.boolean().default(true),
  channel_metrics: z.boolean().default(true),
  product_evidence: z.boolean().default(true),
  product_analytics: z.boolean().default(true),
  inbox_todo: z.boolean().default(true),
  budget_alert: z.boolean().default(true),
});
export type CompanyEventCategoriesEnabled = z.infer<typeof companyEventCategoriesEnabledSchema>;

export const petEventPreferencesSchema = z.object({
  coalesceWindowSec: z.number().int().min(0).max(120).default(15),
  metricDeltaThresholdPct: z.number().finite().min(5).max(200).default(20),
  speakCritical: z.boolean().default(true),
  categories: companyEventCategoriesEnabledSchema.default({
    task_lifecycle: true,
    channel_metrics: true,
    product_evidence: true,
    product_analytics: true,
    inbox_todo: true,
    budget_alert: true,
  }),
});
export type PetEventPreferences = z.infer<typeof petEventPreferencesSchema>;

export const DEFAULT_PET_EVENT_PREFERENCES: PetEventPreferences = petEventPreferencesSchema.parse({});

export const companyEventsQuerySchema = z.object({
  category: companyEventCategorySchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
});

export interface CompanyFeedbackEventRecord {
  id: string;
  enterpriseId: string;
  targetUserId: string | null;
  domainPack: string;
  category: CompanyEventCategory;
  eventCode: string;
  severity: CompanyEventSeverity;
  mood: CompanyEventMood;
  title: string;
  summary: string;
  targetHref: string | null;
  dedupeKey: string | null;
  metrics: Record<string, unknown> | null;
  createdAt: string;
}

export const COMPANY_EVENT_CATEGORY_LABELS: Record<CompanyEventCategory, string> = {
  task_lifecycle: '任务生命周期',
  channel_metrics: '渠道推广监控',
  product_evidence: '产品与证据',
  product_analytics: '产品运营数据',
  inbox_todo: '待办与审批',
  budget_alert: '预算与预警',
};
