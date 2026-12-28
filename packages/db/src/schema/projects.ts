import { boolean, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { enterprises } from './enterprise.js';

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    objective: text('objective').notNull(),
    active: boolean('active').notNull().default(false),
    budgetLimit: integer('budget_limit').notNull().default(10),
    targetCount: integer('target_count').notNull().default(1),
    deadlineAt: timestamp('deadline_at', { withTimezone: true }).notNull(),
    channelsJson: jsonb('channels_json').$type<string[]>().notNull().default([]),
    successMetricMode: text('success_metric_mode').notNull().default('autonomous_trial_save'),
    companyBudgetPoolKey: text('company_budget_pool_key'),
    version: integer('version').notNull().default(1),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('projects_enterprise_code_unique_idx').on(table.enterpriseId, table.code)],
);
