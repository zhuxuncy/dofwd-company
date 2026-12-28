import type { DefaultHandoffSettings, EnterprisePermission } from '@dofwd-company/contracts';
import { boolean, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './auth.js';

export const enterprises = pgTable('enterprises', {
  id: uuid('id').defaultRandom().primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  template: text('template').notNull(),
  status: text('status').notNull().default('active'),
  dualReviewEnabled: boolean('dual_review_enabled').notNull().default(false),
  companyBudgetLimit: integer('company_budget_limit'),
  xhsOverseasModelGuardEnabled: boolean('xhs_overseas_model_guard_enabled').notNull().default(false),
  defaultHandoffJson: jsonb('default_handoff_json').$type<DefaultHandoffSettings | null>(),
  logoObjectKey: text('logo_object_key'),
  logoMimeType: text('logo_mime_type'),
  logoUpdatedAt: timestamp('logo_updated_at', { withTimezone: true }),
  createdByUserId: uuid('created_by_user_id')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const enterpriseMemberships = pgTable(
  'enterprise_memberships',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('member'),
    permissionsJson: jsonb('permissions_json').$type<EnterprisePermission[] | null>(),
    invitedByUserId: uuid('invited_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('enterprise_memberships_unique_idx').on(table.enterpriseId, table.userId)],
);

export const enterpriseInvitations = pgTable('enterprise_invitations', {
  id: uuid('id').defaultRandom().primaryKey(),
  enterpriseId: uuid('enterprise_id')
    .notNull()
    .references(() => enterprises.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  targetEmail: text('target_email'),
  tokenHash: text('token_hash').unique(),
  presetLabel: text('preset_label').notNull().default(''),
  permissionsJson: jsonb('permissions_json').$type<EnterprisePermission[]>().notNull(),
  maxUses: integer('max_uses').notNull().default(1),
  usedCount: integer('used_count').notNull().default(0),
  status: text('status').notNull().default('pending'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdByUserId: uuid('created_by_user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  acceptedByUserId: uuid('accepted_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
