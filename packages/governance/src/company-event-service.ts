import type {
  CompanyEventCategory,
  CompanyEventMood,
  CompanyEventSeverity,
  CompanyFeedbackEventRecord,
} from '@dofwd-company/contracts';
import { companyFeedbackEvents, type AppDatabase } from '@dofwd-company/db';
import { and, desc, eq, isNull, or } from 'drizzle-orm';

export interface RecordCompanyEventInput {
  enterpriseId: string;
  targetUserId?: string | null;
  domainPack?: string;
  category: CompanyEventCategory;
  eventCode: string;
  severity: CompanyEventSeverity;
  mood: CompanyEventMood;
  title: string;
  summary: string;
  targetHref?: string | null;
  dedupeKey?: string | null;
  metrics?: Record<string, unknown> | null;
}

function toEventRecord(row: typeof companyFeedbackEvents.$inferSelect): CompanyFeedbackEventRecord {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    targetUserId: row.targetUserId ?? null,
    domainPack: row.domainPack,
    category: row.category as CompanyEventCategory,
    eventCode: row.eventCode,
    severity: row.severity as CompanyEventSeverity,
    mood: row.mood as CompanyEventMood,
    title: row.title,
    summary: row.summary,
    targetHref: row.targetHref ?? null,
    dedupeKey: row.dedupeKey ?? null,
    metrics: row.metricsJson ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Persists a company feedback event. Returns null when skipped due to dedupeKey collision.
 */
export async function recordCompanyFeedbackEvent(
  db: AppDatabase,
  input: RecordCompanyEventInput,
): Promise<CompanyFeedbackEventRecord | null> {
  const inserted = await db
    .insert(companyFeedbackEvents)
    .values({
      enterpriseId: input.enterpriseId,
      targetUserId: input.targetUserId ?? null,
      domainPack: input.domainPack ?? 'marketing_company',
      category: input.category,
      eventCode: input.eventCode,
      severity: input.severity,
      mood: input.mood,
      title: input.title.slice(0, 120),
      summary: input.summary.slice(0, 400),
      targetHref: input.targetHref ?? null,
      dedupeKey: input.dedupeKey ?? null,
      metricsJson: input.metrics ?? null,
    })
    .onConflictDoNothing()
    .returning();

  const row = inserted[0];
  return row ? toEventRecord(row) : null;
}

/**
 * Lists recent feedback events visible to `userId` inside `enterpriseId`:
 * enterprise-wide broadcasts (`target_user_id IS NULL`) plus events directed to `userId`.
 */
export async function listCompanyFeedbackEvents(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    category?: CompanyEventCategory;
    limit?: number;
  },
): Promise<CompanyFeedbackEventRecord[]> {
  const conds = [
    eq(companyFeedbackEvents.enterpriseId, input.enterpriseId),
    or(
      isNull(companyFeedbackEvents.targetUserId),
      eq(companyFeedbackEvents.targetUserId, input.userId),
    )!,
  ];
  if (input.category) {
    conds.push(eq(companyFeedbackEvents.category, input.category));
  }
  const rows = await db
    .select()
    .from(companyFeedbackEvents)
    .where(and(...conds))
    .orderBy(desc(companyFeedbackEvents.createdAt))
    .limit(Math.min(Math.max(input.limit ?? 40, 1), 100));

  return rows.map(toEventRecord);
}
