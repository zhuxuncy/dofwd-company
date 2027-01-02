import type {
  ExternalReceiptStatus,
  GovernanceDecisionStatus,
  GovernanceDecisionTargetType,
  GovernancePolicyConflict,
  GovernancePolicyDraft,
  GovernancePolicyScenarioResult,
  InterventionIntent,
  InterventionStatus,
  LaunchClass,
  MatchedRuleRef,
  PolicyAction,
  PolicyAfterMeeting,
  PolicyApplyTo,
  PolicyApproverRole,
  PolicyMaterial,
  PolicyRuleStatus,
  PolicyScope,
  PolicyTemplate,
  PolicyTrigger,
  ResourceConflictSeverity,
  ResourceConflictType,
} from '@dofwd-company/contracts';
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { users } from './auth.js';
import { enterprises } from './enterprise.js';
import { campaigns, channelActions } from './marketing.js';
import { operatingGoals } from './operating-hub.js';

export const governancePolicySets = pgTable('governance_policy_sets', {
  enterpriseId: uuid('enterprise_id')
    .primaryKey()
    .references(() => enterprises.id, { onDelete: 'cascade' }),
  currentRevision: integer('current_revision').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const governancePolicyRules = pgTable(
  'governance_policy_rules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    ruleCode: text('rule_code').notNull(),
    revision: integer('revision').notNull().default(1),
    status: text('status').$type<PolicyRuleStatus>().notNull().default('active'),
    title: text('title').notNull(),
    sourceText: text('source_text').notNull().default(''),
    template: text('template').$type<PolicyTemplate>().notNull(),
    scope: text('scope').$type<PolicyScope>().notNull(),
    triggerEvent: text('trigger_event').$type<PolicyTrigger>().notNull(),
    action: text('action').$type<PolicyAction>().notNull(),
    materialsJson: jsonb('materials_json').$type<PolicyMaterial[]>().notNull().default([]),
    afterMeeting: text('after_meeting').$type<PolicyAfterMeeting>().notNull(),
    approverRole: text('approver_role').$type<PolicyApproverRole | null>(),
    dependsOnRuleCodesJson: jsonb('depends_on_rule_codes_json')
      .$type<string[]>()
      .notNull()
      .default([]),
    applyTo: text('apply_to').$type<PolicyApplyTo>().notNull().default('future'),
    effectiveFrom: timestamp('effective_from', { withTimezone: true }).notNull().defaultNow(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    disabledByUserId: uuid('disabled_by_user_id').references(() => users.id),
    disabledAt: timestamp('disabled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('governance_policy_rules_ent_code_rev_idx').on(
      table.enterpriseId,
      table.ruleCode,
      table.revision,
    ),
    index('governance_policy_rules_ent_status_action_idx').on(
      table.enterpriseId,
      table.status,
      table.action,
    ),
  ],
);

export const governancePolicyPreviews = pgTable(
  'governance_policy_previews',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    baseSetRevision: integer('base_set_revision').notNull(),
    draftJson: jsonb('draft_json').$type<GovernancePolicyDraft>().notNull(),
    draftSha256: text('draft_sha256').notNull(),
    evaluationJson: jsonb('evaluation_json').$type<GovernancePolicyScenarioResult[]>().notNull(),
    conflictsJson: jsonb('conflicts_json')
      .$type<GovernancePolicyConflict[]>()
      .notNull()
      .default([]),
    requiredAckIdsJson: jsonb('required_ack_ids_json').$type<string[]>().notNull().default([]),
    hasHardConflict: boolean('has_hard_conflict').notNull().default(false),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('governance_policy_previews_ent_created_idx').on(table.enterpriseId, table.createdAt),
  ],
);

export const governancePolicyActivations = pgTable(
  'governance_policy_activations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    operatorUserId: uuid('operator_user_id')
      .notNull()
      .references(() => users.id),
    requestId: text('request_id').notNull(),
    previewId: uuid('preview_id')
      .notNull()
      .references(() => governancePolicyPreviews.id, { onDelete: 'cascade' }),
    payloadSha256: text('payload_sha256').notNull(),
    resultingRevision: integer('resulting_revision').notNull(),
    ruleId: uuid('rule_id')
      .notNull()
      .references(() => governancePolicyRules.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('governance_policy_activations_idemp_idx').on(
      table.enterpriseId,
      table.operatorUserId,
      table.requestId,
    ),
  ],
);

export const governanceLaunchItems = pgTable(
  'governance_launch_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    projectCode: text('project_code').notNull(),
    campaignId: uuid('campaign_id').references(() => campaigns.id, { onDelete: 'cascade' }),
    launchClass: text('launch_class').$type<LaunchClass>().notNull().default('unclassified'),
    title: text('title').notNull(),
    planRevision: integer('plan_revision').notNull().default(1),
    materialsStatusJson: jsonb('materials_status_json')
      .$type<{ price?: boolean; inventory?: boolean; risk?: boolean }>()
      .notNull()
      .default({}),
    meetingSummary: text('meeting_summary'),
    evidenceSnapshotJson: jsonb('evidence_snapshot_json')
      .$type<Array<{ label: string; value: string; source?: string }>>()
      .notNull()
      .default([]),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('governance_launch_items_ent_camp_idx')
      .on(table.enterpriseId, table.campaignId)
      .where(sql`${table.campaignId} IS NOT NULL`),
    index('governance_launch_items_ent_project_idx').on(table.enterpriseId, table.projectCode),
  ],
);

export const governanceDecisions = pgTable(
  'governance_decisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    targetType: text('target_type').$type<GovernanceDecisionTargetType>().notNull(),
    targetId: uuid('target_id').notNull(),
    targetRevision: integer('target_revision').notNull(),
    action: text('action').notNull(),
    requirementKey: text('requirement_key').notNull(),
    subject: text('subject').notNull(),
    question: text('question').notNull(),
    reason: text('reason').notNull(),
    proposal: text('proposal').notNull(),
    waitingImpact: text('waiting_impact').notNull(),
    deadlineAt: timestamp('deadline_at', { withTimezone: true }),
    matchedRuleRefsJson: jsonb('matched_rule_refs_json')
      .$type<MatchedRuleRef[]>()
      .notNull()
      .default([]),
    requiredApproverRole: text('required_approver_role')
      .$type<PolicyApproverRole>()
      .notNull()
      .default('owner'),
    status: text('status').$type<GovernanceDecisionStatus>().notNull().default('pending'),
    decidedByUserId: uuid('decided_by_user_id').references(() => users.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionNote: text('decision_note'),
    decisionRequestId: text('decision_request_id'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('governance_decisions_unique_req_idx').on(
      table.enterpriseId,
      table.targetType,
      table.targetId,
      table.targetRevision,
      table.action,
      table.requirementKey,
    ),
    index('governance_decisions_ent_status_idx').on(
      table.enterpriseId,
      table.status,
      table.createdAt,
    ),
  ],
);

// REQ-075: Post-hoc interventions, external stop receipts & cross-goal resource conflicts
export const governanceInterventions = pgTable(
  'governance_interventions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    goalId: uuid('goal_id')
      .notNull()
      .references(() => operatingGoals.id, { onDelete: 'cascade' }),
    intent: text('intent').$type<InterventionIntent>().notNull(),
    message: text('message').notNull(),
    responseSummary: text('response_summary').notNull().default(''),
    impactSnapshotJson: jsonb('impact_snapshot_json')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: text('status').$type<InterventionStatus>().notNull().default('recorded'),
    controlRevisionAtAction: integer('control_revision_at_action').notNull().default(1),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('governance_interventions_ent_goal_idx').on(
      table.enterpriseId,
      table.goalId,
      table.createdAt,
    ),
  ],
);

export const governanceExternalReceipts = pgTable(
  'governance_external_receipts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    interventionId: uuid('intervention_id')
      .notNull()
      .references(() => governanceInterventions.id, { onDelete: 'cascade' }),
    goalId: uuid('goal_id')
      .notNull()
      .references(() => operatingGoals.id, { onDelete: 'cascade' }),
    channelActionId: uuid('channel_action_id').references(() => channelActions.id, {
      onDelete: 'set null',
    }),
    channel: text('channel').notNull(),
    externalRef: text('external_ref').notNull(),
    receiptStatus: text('receipt_status')
      .$type<ExternalReceiptStatus>()
      .notNull()
      .default('external_unknown'),
    note: text('note'),
    verifiedByUserId: uuid('verified_by_user_id').references(() => users.id),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('governance_external_receipts_ent_status_idx').on(
      table.enterpriseId,
      table.receiptStatus,
    ),
    index('governance_external_receipts_intervention_idx').on(table.interventionId),
  ],
);

export const governanceResourceConflicts = pgTable(
  'governance_resource_conflicts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    conflictKey: text('conflict_key').notNull(),
    conflictType: text('conflict_type').$type<ResourceConflictType>().notNull(),
    severity: text('severity').$type<ResourceConflictSeverity>().notNull().default('advisory'),
    resourceLabel: text('resource_label').notNull(),
    availableAmount: doublePrecision('available_amount'),
    requestedAmount: doublePrecision('requested_amount'),
    shortfallAmount: doublePrecision('shortfall_amount'),
    affectedGoalIdsJson: jsonb('affected_goal_ids_json').$type<string[]>().notNull().default([]),
    summary: text('summary').notNull(),
    status: text('status').$type<'open' | 'resolved'>().notNull().default('open'),
    resolutionNote: text('resolution_note'),
    resolvedByUserId: uuid('resolved_by_user_id').references(() => users.id),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('governance_resource_conflicts_ent_key_uq').on(
      table.enterpriseId,
      table.conflictKey,
    ),
    index('governance_resource_conflicts_ent_status_idx').on(table.enterpriseId, table.status),
  ],
);
