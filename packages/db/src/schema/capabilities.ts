import type {
  CapabilityExecutionMode,
  CapabilityPolicyChange,
  CapabilityPolicyMode,
  CapabilityPolicyRule,
  CapabilityPolicyWhen,
  CapabilityRevisionEntry,
} from '@dofwd-company/contracts';
import {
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

export interface CapabilityPolicyDiffItem {
  field: keyof CapabilityPolicyChange;
  label: string;
  currentValue: string;
  proposedValue: string;
}

export interface CapabilityPolicyDiffPreview {
  capabilityName: string;
  scopeText: string;
  impactText: string;
  items: CapabilityPolicyDiffItem[];
}

export const enterpriseCapabilityBindings = pgTable(
  'enterprise_capability_bindings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    capabilityId: text('capability_id').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    mode: text('mode').$type<CapabilityPolicyMode>().notNull().default('confirm_each'),
    baseVersion: text('base_version').notNull().default('1.0.0'),
    revision: integer('revision').notNull().default(0),
    activeRulesJson: jsonb('active_rules_json').$type<CapabilityPolicyRule[]>().notNull().default([]),
    revisionHistoryJson: jsonb('revision_history_json')
      .$type<CapabilityRevisionEntry[]>()
      .notNull()
      .default([]),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('enterprise_capability_bindings_ent_cap_uq').on(
      table.enterpriseId,
      table.capabilityId,
    ),
  ],
);

export const capabilityPolicyProposals = pgTable(
  'capability_policy_proposals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    capabilityId: text('capability_id').notNull(),
    baseVersion: text('base_version').notNull(),
    expectedRevision: integer('expected_revision').notNull(),
    action: text('action').$type<'add_rule' | 'remove_rule' | 'reset_standard'>().notNull().default('add_rule'),
    targetRuleId: text('target_rule_id'),
    title: text('title').notNull(),
    rationale: text('rationale').notNull().default(''),
    whenJson: jsonb('when_json').$type<CapabilityPolicyWhen>().notNull().default({}),
    changeJson: jsonb('change_json').$type<CapabilityPolicyChange>().notNull().default({}),
    diffPreviewJson: jsonb('diff_preview_json')
      .$type<CapabilityPolicyDiffPreview>()
      .notNull()
      .default({ capabilityName: '', scopeText: '', impactText: '', items: [] }),
    contentSha256: text('content_sha256').notNull(),
    source: text('source').$type<'user_confirmed' | 'admin_manual'>().notNull().default('user_confirmed'),
    status: text('status').$type<'pending' | 'applied' | 'rejected' | 'superseded'>().notNull().default('pending'),
    gateId: uuid('gate_id'),
    dshSessionId: text('dsh_session_id'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    decidedByUserId: uuid('decided_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionNote: text('decision_note'),
    appliedRevision: integer('applied_revision'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('capability_policy_proposals_ent_cap_status_idx').on(
      table.enterpriseId,
      table.capabilityId,
      table.status,
      table.createdAt,
    ),
  ],
);

export const capabilityRunRecords = pgTable(
  'capability_run_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    runId: text('run_id').notNull(),
    attemptId: integer('attempt_id').notNull().default(1),
    executionMode: text('execution_mode').$type<CapabilityExecutionMode>().notNull().default('interactive'),
    roleKey: text('role_key').notNull(),
    capabilityId: text('capability_id').notNull(),
    baseVersion: text('base_version').notNull(),
    revision: integer('revision').notNull().default(0),
    projectCode: text('project_code'),
    channel: text('channel'),
    campaignId: uuid('campaign_id'),
    operatingNodeId: uuid('operating_node_id'),
    dshSessionId: text('dsh_session_id'),
    matchedRuleIdsJson: jsonb('matched_rule_ids_json').$type<string[]>().notNull().default([]),
    resolvedPlanSha256: text('resolved_plan_sha256').notNull().default(''),
    loadedSkillKeysJson: jsonb('loaded_skill_keys_json').$type<string[]>().notNull().default([]),
    copySha256: text('copy_sha256'),
    status: text('status').notNull().default('running'),
    reworkReason: text('rework_reason'),
    durationMs: integer('duration_ms'),
    humanWaitMs: integer('human_wait_ms'),
    tokenUsageJson: jsonb('token_usage_json').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('capability_run_records_ent_run_attempt_uq').on(
      table.enterpriseId,
      table.runId,
      table.attemptId,
    ),
    index('capability_run_records_ent_cap_created_idx').on(
      table.enterpriseId,
      table.capabilityId,
      table.createdAt,
    ),
  ],
);
