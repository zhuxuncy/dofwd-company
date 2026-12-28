import { sql } from 'drizzle-orm';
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
import { chatRooms } from './chat.js';
import { actors } from './control.js';
import { enterprises } from './enterprise.js';

export const operatingMandates = pgTable(
  'operating_mandates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    objective: text('objective').notNull(),
    goalVersion: integer('goal_version').notNull().default(1),
    projectCodesJson: jsonb('project_codes_json').$type<string[]>().notNull().default([]),
    metricMode: text('metric_mode').notNull().default('autonomous_trial_save'),
    budgetCapUnits: integer('budget_cap_units').notNull(),
    windowDurationSeconds: integer('window_duration_seconds').notNull().default(86_400),
    maxRounds: integer('max_rounds').notNull().default(3),
    completedRounds: integer('completed_rounds').notNull().default(0),
    status: text('status').notNull().default('active'),
    allowedAutoActionsJson: jsonb('allowed_auto_actions_json').$type<string[]>().notNull().default(['recompute', 'pause_new_actions', 'create_inquiry_matter']),
    l3BoundaryJson: jsonb('l3_boundary_json').$type<string[]>().notNull().default(['publish', 'budget_increase', 'formal_verdict', 'ledger_post']),
    releaseDigest: text('release_digest'),
    authorizedByUserId: uuid('authorized_by_user_id')
      .notNull()
      .references(() => users.id),
    authorizedControlRevision: integer('authorized_control_revision').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('operating_mandates_ent_status_idx').on(table.enterpriseId, table.status)],
);

export const portfolioReviews = pgTable(
  'portfolio_reviews',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    mandateId: uuid('mandate_id').references(() => operatingMandates.id, { onDelete: 'set null' }),
    parentReviewId: uuid('parent_review_id'),
    roundNo: integer('round_no').notNull(),
    coordinatorActorId: uuid('coordinator_actor_id')
      .notNull()
      .references(() => actors.id),
    focusNote: text('focus_note'),
    triggerCondition: text('trigger_condition').notNull(),
    decisionKind: text('decision_kind').notNull().default('adjust_proposal'),
    selectedProjectCode: text('selected_project_code'),
    rejectedAlternativesJson: jsonb('rejected_alternatives_json').$type<Record<string, unknown>[]>().notNull().default([]),
    evidenceDeltaJson: jsonb('evidence_delta_json').$type<Record<string, unknown>>().notNull().default({}),
    responsibleSnapshotJson: jsonb('responsible_snapshot_json').$type<Record<string, unknown>>().notNull().default({}),
    followupSnapshotJson: jsonb('followup_snapshot_json').$type<Record<string, unknown>>().notNull().default({}),
    costSnapshotJson: jsonb('cost_snapshot_json').$type<Record<string, unknown>>().notNull().default({}),
    controlRevision: integer('control_revision').notNull().default(0),
    triggeredBy: text('triggered_by').notNull().default('user'),
    recommendationsJson: jsonb('recommendations_json').$type<Record<string, unknown>[]>().notNull().default([]),
    requiresHumanDecision: boolean('requires_human_decision').notNull().default(false),
    nextRevisitAt: timestamp('next_revisit_at', { withTimezone: true }),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('portfolio_reviews_ent_round_idx').on(table.enterpriseId, table.roundNo)],
);

export const operatingMatters = pgTable(
  'operating_matters',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    mandateId: uuid('mandate_id').references(() => operatingMandates.id, { onDelete: 'set null' }),
    projectCode: text('project_code').notNull(),
    originDecisionId: uuid('origin_decision_id'),
    matterKind: text('matter_kind').notNull(),
    problemStatement: text('problem_statement').notNull(),
    status: text('status').notNull().default('open'),
    ownerDutyKey: text('owner_duty_key').notNull(),
    ownerActorId: uuid('owner_actor_id').references(() => actors.id),
    sourceEvidenceVersionsJson: jsonb('source_evidence_versions_json').$type<Record<string, unknown>[]>().notNull().default([]),
    remainingBudgetUnits: integer('remaining_budget_units'),
    linkedCampaignId: uuid('linked_campaign_id'),
    linkedTicketId: uuid('linked_ticket_id'),
    linkedHandoverId: uuid('linked_handover_id'),
    linkedThreadId: uuid('linked_thread_id'),
    revisitCondition: text('revisit_condition'),
    dueAt: timestamp('due_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('operating_matters_ent_status_idx').on(table.enterpriseId, table.status, table.projectCode)],
);

export const matterHandovers = pgTable(
  'matter_handovers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    matterId: uuid('matter_id')
      .notNull()
      .references(() => operatingMatters.id, { onDelete: 'cascade' }),
    sequenceNo: integer('sequence_no').notNull(),
    fromDutyKey: text('from_duty_key').notNull(),
    fromActorId: uuid('from_actor_id')
      .notNull()
      .references(() => actors.id),
    toDutyKey: text('to_duty_key').notNull(),
    toActorId: uuid('to_actor_id').references(() => actors.id),
    acceptanceCriteria: text('acceptance_criteria').notNull(),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default({}),
    evidenceVersionsJson: jsonb('evidence_versions_json').$type<Record<string, unknown>[]>().notNull().default([]),
    status: text('status').notNull().default('pending'),
    rejectionGapNote: text('rejection_gap_note'),
    supplementActorId: uuid('supplement_actor_id').references(() => actors.id),
    verifierActorId: uuid('verifier_actor_id').references(() => actors.id),
    verdictNote: text('verdict_note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('matter_handovers_matter_seq_uq').on(table.matterId, table.sequenceNo),
    index('matter_handovers_ent_status_idx').on(table.enterpriseId, table.status),
  ],
);

export const portfolioRevisitJobs = pgTable(
  'portfolio_revisit_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    mandateId: uuid('mandate_id')
      .notNull()
      .references(() => operatingMandates.id, { onDelete: 'cascade' }),
    parentReviewId: uuid('parent_review_id'),
    triggerVersion: integer('trigger_version').notNull().default(1),
    triggerKind: text('trigger_kind').notNull().default('scheduled_window'),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
    status: text('status').notNull().default('pending'),
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    generation: integer('generation').notNull().default(0),
    resultReviewId: uuid('result_review_id'),
    stopOrPauseReason: text('stop_or_pause_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('portfolio_revisit_due_idx').on(table.status, table.dueAt)],
);

export const researchReports = pgTable(
  'research_reports',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    projectCode: text('project_code'),
    researcherActorId: uuid('researcher_actor_id')
      .notNull()
      .references(() => actors.id),
    topic: text('topic').notNull(),
    summary: text('summary').notNull(),
    sourcesJson: jsonb('sources_json')
      .$type<Array<{ url: string; canonicalUrl: string; title: string; publisher?: string }>>()
      .notNull()
      .default([]),
    rawSourceCount: integer('raw_source_count').notNull(),
    dedupedSourceCount: integer('deduped_source_count').notNull(),
    counterEvidence: text('counter_evidence').notNull(),
    uncertaintyNote: text('uncertainty_note').notNull(),
    canApproveSpec: boolean('can_approve_spec').notNull().default(false),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('research_reports_ent_created_idx').on(table.enterpriseId, table.createdAt)],
);

export const businessHandovers = pgTable(
  'business_handovers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    projectCode: text('project_code').notNull(),
    customerName: text('customer_name').notNull(),
    stage: text('stage').notNull(),
    amountUnits: integer('amount_units').notNull().default(0),
    evidenceSummary: text('evidence_summary').notNull(),
    initiatorActorId: uuid('initiator_actor_id')
      .notNull()
      .references(() => actors.id),
    recipientActorId: uuid('recipient_actor_id').references(() => actors.id),
    status: text('status').notNull().default('pending'),
    decisionNote: text('decision_note'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('business_handovers_ent_status_idx').on(table.enterpriseId, table.status)],
);

export const supportTickets = pgTable(
  'support_tickets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    projectCode: text('project_code').notNull(),
    kind: text('kind').notNull(),
    customerLabel: text('customer_label').notNull(),
    sanitizedCase: text('sanitized_case').notNull(),
    status: text('status').notNull().default('triaged'),
    triageActorId: uuid('triage_actor_id')
      .notNull()
      .references(() => actors.id),
    repairActorId: uuid('repair_actor_id').references(() => actors.id),
    repairRevision: integer('repair_revision').notNull().default(0),
    repairEvidence: text('repair_evidence'),
    impactScope: text('impact_scope'),
    rollbackPlan: text('rollback_plan'),
    qaActorId: uuid('qa_actor_id').references(() => actors.id),
    qaPassed: boolean('qa_passed'),
    qaNote: text('qa_note'),
    qaVerifiedRevision: integer('qa_verified_revision'),
    customerSignoffName: text('customer_signoff_name'),
    customerProofRef: text('customer_proof_ref'),
    customerRetestConfirmed: boolean('customer_retest_confirmed'),
    customerRetestNote: text('customer_retest_note'),
    retestVerificationMode: text('retest_verification_mode').notNull().default('pending'),
    retestVerifiedRevision: integer('retest_verified_revision'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('support_tickets_ent_status_idx').on(table.enterpriseId, table.status)],
);

export const knowledgeDocs = pgTable(
  'knowledge_docs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    category: text('category').notNull().default('industry'),
    summary: text('summary').notNull().default(''),
    content: text('content').notNull(),
    roleKeysJson: jsonb('role_keys_json').$type<string[]>().notNull().default([]),
    tagsJson: jsonb('tags_json').$type<string[]>().notNull().default([]),
    status: text('status').notNull().default('active'),
    version: integer('version').notNull().default(1),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('knowledge_docs_ent_status_idx').on(table.enterpriseId, table.status)],
);

export const experienceMemories = pgTable(
  'experience_memories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    projectCode: text('project_code'),
    roleKey: text('role_key'),
    category: text('category').notNull(),
    title: text('title').notNull(),
    lessonText: text('lesson_text').notNull(),
    applicableScope: text('applicable_scope').notNull().default(''),
    counterExample: text('counter_example').notNull().default(''),
    linkedEvidenceIds: jsonb('linked_evidence_ids').$type<string[]>().notNull().default([]),
    sourceCampaignId: uuid('source_campaign_id'),
    sourceRef: text('source_ref'),
    originKind: text('origin_kind').notNull().default('manual'),
    generationRequestId: text('generation_request_id'),
    sampleSnapshotJson: jsonb('sample_snapshot_json').$type<Record<string, unknown> | null>(),
    status: text('status').notNull().default('candidate'),
    tier: text('tier').notNull().default('archive'),
    supersedesId: uuid('supersedes_id'),
    lastAccessedAt: timestamp('last_accessed_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    expiryProofSource: text('expiry_proof_source').notNull().default('control_commit'),
    requiresManualReauth: boolean('requires_manual_reauth').notNull().default(false),
    approvedByUserId: uuid('approved_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    quarantinedAt: timestamp('quarantined_at', { withTimezone: true }),
    quarantineReason: text('quarantine_reason'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedReason: text('revoked_reason'),
    revokedByUserId: uuid('revoked_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('experience_memories_ent_status_cat_idx').on(table.enterpriseId, table.status, table.category),
    index('experience_memories_ent_status_role_idx').on(table.enterpriseId, table.status, table.roleKey),
    index('experience_memories_ent_tier_idx').on(table.enterpriseId, table.status, table.tier, table.updatedAt),
  ],
);

export const memoryEpisodes = pgTable(
  'memory_episodes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    scope: text('scope').notNull(),
    roomId: uuid('room_id').references(() => chatRooms.id, { onDelete: 'set null' }),
    roleKey: text('role_key'),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'cascade' }),
    sessionId: text('session_id'),
    topic: text('topic').notNull(),
    summary: text('summary').notNull(),
    coveredCount: integer('covered_count').notNull().default(0),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('memory_episodes_ent_scope_idx')
      .on(table.enterpriseId, table.scope, table.roleKey, table.updatedAt)
      .where(sql`archived_at IS NULL`),
    index('memory_episodes_ent_owner_idx')
      .on(table.enterpriseId, table.ownerUserId, table.updatedAt)
      .where(sql`archived_at IS NULL`),
  ],
);

export const enterprisePlugins = pgTable(
  'enterprise_plugins',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    pluginKey: text('plugin_key').notNull(),
    displayName: text('display_name').notNull(),
    enabled: boolean('enabled').notNull().default(false),
    configJson: jsonb('config_json').$type<Record<string, unknown>>().notNull().default({}),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('enterprise_plugins_ent_key_idx').on(table.enterpriseId, table.pluginKey)],
);
