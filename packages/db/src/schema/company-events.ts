import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { users } from './auth.js';
import { enterprises } from './enterprise.js';

export const companyFeedbackEvents = pgTable(
  'company_feedback_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    targetUserId: uuid('target_user_id').references(() => users.id, { onDelete: 'cascade' }),
    domainPack: text('domain_pack').notNull().default('marketing_company'),
    category: text('category').notNull(),
    eventCode: text('event_code').notNull(),
    severity: text('severity').notNull().default('info'),
    mood: text('mood').notNull().default('work'),
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    targetHref: text('target_href'),
    dedupeKey: text('dedupe_key'),
    metricsJson: jsonb('metrics_json').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('company_feedback_events_ent_created_idx').on(table.enterpriseId, table.createdAt),
    index('company_feedback_events_ent_cat_created_idx').on(table.enterpriseId, table.category, table.createdAt),
    uniqueIndex('company_feedback_events_ent_dedupe_uidx')
      .on(table.enterpriseId, table.dedupeKey)
      .where(sql`${table.dedupeKey} IS NOT NULL`),
  ],
);
