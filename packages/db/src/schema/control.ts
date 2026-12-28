import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { enterprises } from './enterprise.js';

export const actors = pgTable(
  'actors',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    subjectCode: text('subject_code').notNull(),
    displayName: text('display_name').notNull(),
    principalKey: text('principal_key').notNull(),
    relatedActorIds: jsonb('related_actor_ids').$type<string[]>().notNull().default([]),
    roles: jsonb('roles').$type<string[]>().notNull().default([]),
    capabilities: jsonb('capabilities').$type<string[]>().notNull().default([]),
    rights: jsonb('rights').$type<string[]>().notNull().default([]),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('actors_enterprise_subject_unique_idx').on(table.enterpriseId, table.subjectCode),
    index('actors_enterprise_idx').on(table.enterpriseId),
  ],
);

export const dutyDefinitions = pgTable(
  'duty_definitions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    dutyKey: text('duty_key').notNull(),
    version: integer('version').notNull().default(1),
    name: text('name').notNull(),
    capability: text('capability').notNull(),
    requiredRight: text('required_right').notNull(),
    independentKind: text('independent_kind'),
    outputSpec: text('output_spec').notNull(),
    acceptanceSpec: text('acceptance_spec').notNull(),
    retired: boolean('retired').notNull().default(false),
    suspended: boolean('suspended').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('duty_defs_enterprise_key_ver_idx').on(table.enterpriseId, table.dutyKey, table.version),
  ],
);

export const enterpriseControlState = pgTable('enterprise_control_state', {
  enterpriseId: uuid('enterprise_id')
    .primaryKey()
    .references(() => enterprises.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const enterpriseClockAnchors = pgTable('enterprise_clock_anchors', {
  enterpriseId: uuid('enterprise_id')
    .primaryKey()
    .references(() => enterprises.id, { onDelete: 'cascade' }),
  lastMonotonicEpochMs: bigint('last_monotonic_epoch_ms', { mode: 'number' }).notNull(),
  lastWallClockAt: timestamp('last_wall_clock_at', { withTimezone: true }).notNull(),
  clockSource: text('clock_source').notNull().default('system'),
  clockDegraded: boolean('clock_degraded').notNull().default(false),
  degradedReason: text('degraded_reason'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const roleBindings = pgTable(
  'role_bindings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id, { onDelete: 'cascade' }),
    roleCode: text('role_code').notNull(),
    dutyKey: text('duty_key').notNull(),
    dutyVersion: integer('duty_version').notNull().default(1),
    relation: text('relation').notNull(),
    projectScope: text('project_scope').notNull(),
    purpose: text('purpose').notNull(),
    status: text('status').notNull().default('draft'),
    effectiveFrom: timestamp('effective_from', { withTimezone: true }).notNull(),
    effectiveUntil: timestamp('effective_until', { withTimezone: true }).notNull(),
    expiryProofSource: text('expiry_proof_source').notNull().default('control_commit'),
    requiresManualReauth: boolean('requires_manual_reauth').notNull().default(false),
    controlRevision: integer('control_revision'),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('role_bindings_enterprise_status_idx').on(table.enterpriseId, table.status),
    index('role_bindings_enterprise_duty_idx').on(table.enterpriseId, table.dutyKey),
  ],
);

export const controlStops = pgTable(
  'control_stops',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    projectScope: text('project_scope').notNull(),
    mode: text('mode').notNull(),
    reason: text('reason').notNull(),
    active: boolean('active').notNull().default(true),
    allowPostStopSettlement: boolean('allow_post_stop_settlement').notNull().default(false),
    triggeredByUserId: uuid('triggered_by_user_id')
      .notNull()
      .references(() => users.id),
    controlRevision: integer('control_revision').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    liftedAt: timestamp('lifted_at', { withTimezone: true }),
    liftedByUserId: uuid('lifted_by_user_id').references(() => users.id),
  },
  (table) => [index('control_stops_enterprise_active_idx').on(table.enterpriseId, table.active)],
);

export const controlHistory = pgTable(
  'control_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull(),
    actionType: text('action_type').notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    summary: text('summary').notNull(),
    diffJson: jsonb('diff_json').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('control_history_enterprise_rev_idx').on(table.enterpriseId, table.revision)],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id').references(() => enterprises.id, { onDelete: 'cascade' }),
    scope: text('scope').notNull(),
    actorType: text('actor_type').notNull(),
    actorId: text('actor_id').notNull(),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    outcome: text('outcome').notNull(),
    reason: text('reason'),
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('audit_logs_enterprise_created_idx').on(table.enterpriseId, table.createdAt),
    index('audit_logs_scope_created_idx').on(table.scope, table.createdAt),
  ],
);
