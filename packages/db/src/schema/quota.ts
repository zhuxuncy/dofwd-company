import { index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { enterprises } from './enterprise.js';

export const budgetReservations = pgTable(
  'budget_reservations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    projectCode: text('project_code').notNull(),
    taskKey: text('task_key').notNull(),
    units: integer('units').notNull(),
    status: text('status').notNull().default('reserved'),
    reason: text('reason'),
    createdById: text('created_by_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('budget_reservations_ent_task_idx').on(table.enterpriseId, table.taskKey),
    index('budget_reservations_ent_proj_status_idx').on(table.enterpriseId, table.projectCode, table.status),
  ],
);
