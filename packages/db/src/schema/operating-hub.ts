import type {
  OperatingAnnotationStance,
  OperatingAnnotationStatus,
  OperatingBacklogPriority,
  OperatingBacklogStatus,
  OperatingBriefingKind,
  OperatingBriefingSeverity,
  OperatingControlMode,
  OperatingCycleDecisionSnapshot,
  OperatingCyclePhase,
  OperatingCycleStage,
  OperatingCycleStatus,
  OperatingGoalKpi,
  OperatingGoalStatus,
  OperatingNodeKind,
  OperatingNodeStatus,
  OperatingNodeTokenUsage,
  OperatingQaStatus,
  OperatingReviewVerdict,
  OperatingRevisionTrigger,
  OperatingWatchCondition,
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
import { users } from './auth.js';
import { enterprises } from './enterprise.js';

export const operatingGoals = pgTable(
  'operating_goals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    objective: text('objective').notNull(),
    kpisJson: jsonb('kpis_json').$type<OperatingGoalKpi[]>().notNull().default([]),
    projectCodesJson: jsonb('project_codes_json').$type<string[]>().notNull().default([]),
    channelAccountIdsJson: jsonb('channel_account_ids_json').$type<string[]>().notNull().default([]),
    budgetCapRmb: doublePrecision('budget_cap_rmb').notNull().default(200),
    spentRmb: doublePrecision('spent_rmb').notNull().default(0),
    reviewIntervalDays: integer('review_interval_days').notNull().default(7),
    rollingIntervalDays: integer('rolling_interval_days').notNull().default(3),
    maxConcurrentCycles: integer('max_concurrent_cycles').notNull().default(2),
    controlMode: text('control_mode').$type<OperatingControlMode>().notNull().default('checkpoint'),
    controlRevision: integer('control_revision').notNull().default(1),
    principlesJson: jsonb('principles_json').$type<string[]>().notNull().default([]),
    status: text('status').$type<OperatingGoalStatus>().notNull().default('active'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('operating_goals_ent_status_updated_idx').on(
      table.enterpriseId,
      table.status,
      table.updatedAt,
    ),
  ],
);

export const operatingCycles = pgTable(
  'operating_cycles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    goalId: uuid('goal_id')
      .notNull()
      .references(() => operatingGoals.id, { onDelete: 'cascade' }),
    cycleNo: integer('cycle_no').notNull(),
    stage: text('stage').$type<OperatingCycleStage>().notNull().default('plan'),
    planVersion: integer('plan_version').notNull().default(1),
    summary: text('summary').notNull().default(''),
    metricsSnapshotJson: jsonb('metrics_snapshot_json').$type<Record<string, unknown>>().notNull().default({}),
    decisionSnapshotJson: jsonb('decision_snapshot_json').$type<OperatingCycleDecisionSnapshot | null>(),
    nextReviewAt: timestamp('next_review_at', { withTimezone: true }),
    status: text('status').$type<OperatingCycleStatus>().notNull().default('active'),
    phase: text('phase').$type<OperatingCyclePhase>().notNull().default('producing'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    parentCycleId: uuid('parent_cycle_id'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('operating_cycles_goal_cycle_uq').on(table.goalId, table.cycleNo),
    index('operating_cycles_ent_goal_cycle_idx').on(table.enterpriseId, table.goalId, table.cycleNo),
  ],
);

export const operatingNodes = pgTable(
  'operating_nodes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    goalId: uuid('goal_id')
      .notNull()
      .references(() => operatingGoals.id, { onDelete: 'cascade' }),
    cycleId: uuid('cycle_id')
      .notNull()
      .references(() => operatingCycles.id, { onDelete: 'cascade' }),
    nodeKey: text('node_key').notNull(),
    nodeKind: text('node_kind').$type<OperatingNodeKind>().notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    dependsOnJson: jsonb('depends_on_json').$type<string[]>().notNull().default([]),
    sortOrder: integer('sort_order').notNull().default(0),
    ownerRoleKey: text('owner_role_key').notNull().default('coordinator'),
    status: text('status').$type<OperatingNodeStatus>().notNull().default('pending'),
    inputContextJson: jsonb('input_context_json').$type<Record<string, unknown>>().notNull().default({}),
    outputSummary: text('output_summary').notNull().default(''),
    outputMetricsJson: jsonb('output_metrics_json').$type<Record<string, unknown>>().notNull().default({}),
    artifactRefsJson: jsonb('artifact_refs_json').$type<Array<Record<string, unknown>>>().notNull().default([]),
    dshSessionId: text('dsh_session_id'),
    watchConditionJson: jsonb('watch_condition_json')
      .$type<OperatingWatchCondition>()
      .notNull()
      .default({}),
    nextCheckAt: timestamp('next_check_at', { withTimezone: true }),
    qaStatus: text('qa_status').$type<OperatingQaStatus>().notNull().default('none'),
    qaScore: integer('qa_score'),
    qaRounds: integer('qa_rounds').notNull().default(0),
    gmApprovedAt: timestamp('gm_approved_at', { withTimezone: true }),
    costRmb: doublePrecision('cost_rmb').notNull().default(0),
    tokenUsageJson: jsonb('token_usage_json')
      .$type<OperatingNodeTokenUsage>()
      .notNull()
      .default({}),
    durationMs: integer('duration_ms').notNull().default(0),
    revisionNo: integer('revision_no').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('operating_nodes_cycle_key_uq').on(table.cycleId, table.nodeKey),
    index('operating_nodes_ent_status_idx').on(table.enterpriseId, table.status),
    index('operating_nodes_cycle_sort_idx').on(table.cycleId, table.sortOrder),
    index('operating_nodes_watching_next_check_idx').on(
      table.enterpriseId,
      table.status,
      table.nextCheckAt,
    ),
  ],
);

export const operatingNodeReviews = pgTable(
  'operating_node_reviews',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    goalId: uuid('goal_id')
      .notNull()
      .references(() => operatingGoals.id, { onDelete: 'cascade' }),
    cycleId: uuid('cycle_id')
      .notNull()
      .references(() => operatingCycles.id, { onDelete: 'cascade' }),
    nodeId: uuid('node_id')
      .notNull()
      .references(() => operatingNodes.id, { onDelete: 'cascade' }),
    roundNo: integer('round_no').notNull().default(1),
    reviewerRoleKey: text('reviewer_role_key').notNull().default('role_a09'),
    verdict: text('verdict').$type<OperatingReviewVerdict>().notNull(),
    score: integer('score'),
    findingsJson: jsonb('findings_json').$type<string[]>().notNull().default([]),
    revisionInstructions: text('revision_instructions').notNull().default(''),
    summary: text('summary').notNull().default(''),
    dshSessionId: text('dsh_session_id'),
    costRmb: doublePrecision('cost_rmb').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('operating_node_reviews_node_created_idx').on(
      table.enterpriseId,
      table.nodeId,
      table.createdAt,
    ),
    index('operating_node_reviews_goal_created_idx').on(
      table.enterpriseId,
      table.goalId,
      table.createdAt,
    ),
  ],
);

export const operatingCompanyBriefings = pgTable(
  'operating_company_briefings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    goalId: uuid('goal_id')
      .notNull()
      .references(() => operatingGoals.id, { onDelete: 'cascade' }),
    cycleId: uuid('cycle_id').references(() => operatingCycles.id, { onDelete: 'set null' }),
    nodeId: uuid('node_id').references(() => operatingNodes.id, { onDelete: 'set null' }),
    kind: text('kind').$type<OperatingBriefingKind>().notNull(),
    authorRoleKey: text('author_role_key').notNull().default('role_a01'),
    severity: text('severity').$type<OperatingBriefingSeverity>().notNull().default('info'),
    title: text('title').notNull(),
    summary: text('summary').notNull().default(''),
    highlightsJson: jsonb('highlights_json').$type<string[]>().notNull().default([]),
    actionRequired: boolean('action_required').notNull().default(false),
    dedupeKey: text('dedupe_key'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('operating_company_briefings_goal_created_idx').on(
      table.enterpriseId,
      table.goalId,
      table.createdAt,
    ),
  ],
);

export const operatingAnnotations = pgTable(
  'operating_annotations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    goalId: uuid('goal_id')
      .notNull()
      .references(() => operatingGoals.id, { onDelete: 'cascade' }),
    cycleId: uuid('cycle_id').references(() => operatingCycles.id, { onDelete: 'set null' }),
    nodeId: uuid('node_id').references(() => operatingNodes.id, { onDelete: 'set null' }),
    stance: text('stance').$type<OperatingAnnotationStance>().notNull(),
    content: text('content').notNull(),
    promoteAsPrinciple: boolean('promote_as_principle').notNull().default(false),
    status: text('status').$type<OperatingAnnotationStatus>().notNull().default('open'),
    aiResponseJson: jsonb('ai_response_json').$type<Record<string, unknown> | null>(),
    appliedRevisionId: uuid('applied_revision_id'),
    authorUserId: uuid('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('operating_annotations_ent_goal_created_idx').on(
      table.enterpriseId,
      table.goalId,
      table.createdAt,
    ),
    index('operating_annotations_ent_status_idx').on(table.enterpriseId, table.status),
  ],
);

export const operatingPlanRevisions = pgTable(
  'operating_plan_revisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    goalId: uuid('goal_id')
      .notNull()
      .references(() => operatingGoals.id, { onDelete: 'cascade' }),
    cycleId: uuid('cycle_id')
      .notNull()
      .references(() => operatingCycles.id, { onDelete: 'cascade' }),
    fromVersion: integer('from_version').notNull(),
    toVersion: integer('to_version').notNull(),
    triggerKind: text('trigger_kind').$type<OperatingRevisionTrigger>().notNull(),
    triggerAnnotationId: uuid('trigger_annotation_id').references(() => operatingAnnotations.id, {
      onDelete: 'set null',
    }),
    reason: text('reason').notNull().default(''),
    diffJson: jsonb('diff_json').$type<Record<string, unknown>>().notNull().default({}),
    createdByActorId: text('created_by_actor_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('operating_plan_revisions_cycle_ver_idx').on(table.cycleId, table.toVersion),
  ],
);

export const operatingBacklogItems = pgTable(
  'operating_backlog_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    goalId: uuid('goal_id')
      .notNull()
      .references(() => operatingGoals.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    notes: text('notes').notNull().default(''),
    channel: text('channel'),
    priority: text('priority').$type<OperatingBacklogPriority>().notNull().default('normal'),
    status: text('status').$type<OperatingBacklogStatus>().notNull().default('queued'),
    consumedByCycleId: uuid('consumed_by_cycle_id').references(() => operatingCycles.id, {
      onDelete: 'set null',
    }),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('operating_backlog_items_ent_goal_status_idx').on(
      table.enterpriseId,
      table.goalId,
      table.status,
      table.createdAt,
    ),
  ],
);
