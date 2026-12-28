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
import { chatRooms } from './chat.js';
import { enterprises } from './enterprise.js';
import { campaignAssets, campaigns } from './marketing.js';
import { memberWorkspaceItems } from './workspaces.js';

export const videoProjects = pgTable(
  'video_projects',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    roomId: uuid('room_id').references(() => chatRooms.id, { onDelete: 'set null' }),
    campaignId: uuid('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    visibility: text('visibility').notNull().default('private'),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    revision: integer('revision').notNull().default(1),
    format: text('format').notNull().default('portrait'),
    sourceMode: text('source_mode').notNull().default('library'),
    planHash: text('plan_hash').notNull(),
    planJson: jsonb('plan_json').$type<Record<string, unknown>>().notNull().default({}),
    filesJson: jsonb('files_json').$type<Array<Record<string, unknown>>>().notNull().default([]),
    timelineJson: jsonb('timeline_json').$type<Record<string, unknown> | null>(),
    audioSettingsJson: jsonb('audio_settings_json').$type<Record<string, unknown> | null>(),
    castJson: jsonb('cast_json').$type<Array<Record<string, unknown>>>().notNull().default([]),
    editHistoryJson: jsonb('edit_history_json')
      .$type<{ undo: Array<Record<string, unknown>>; redo: Array<Record<string, unknown>> }>()
      .notNull()
      .default({ undo: [], redo: [] }),
    transcriptsJson: jsonb('transcripts_json').$type<Record<string, unknown>>().notNull().default({}),
    previousProjectId: uuid('previous_project_id'),
    previousRevision: integer('previous_revision'),
    activeRenderJobId: uuid('active_render_job_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('video_projects_ent_updated_idx').on(table.enterpriseId, table.updatedAt),
    index('video_projects_ent_room_idx').on(table.enterpriseId, table.roomId, table.updatedAt),
    index('video_projects_ent_campaign_idx').on(table.enterpriseId, table.campaignId, table.updatedAt),
    index('video_projects_ent_creator_idx').on(table.enterpriseId, table.createdByUserId, table.updatedAt),
  ],
);

export const videoShotCandidates = pgTable(
  'video_shot_candidates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => videoProjects.id, { onDelete: 'cascade' }),
    shotId: text('shot_id').notNull(),
    baseRevision: integer('base_revision').notNull(),
    kind: text('kind').notNull(),
    workspaceItemId: uuid('workspace_item_id').references(() => memberWorkspaceItems.id, { onDelete: 'set null' }),
    modelRequestId: uuid('model_request_id'),
    fileJson: jsonb('file_json').$type<Record<string, unknown> | null>(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('video_shot_candidates_proj_shot_idx').on(table.projectId, table.shotId, table.createdAt),
  ],
);

export const videoShotAdoptions = pgTable(
  'video_shot_adoptions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => videoProjects.id, { onDelete: 'cascade' }),
    shotId: text('shot_id').notNull(),
    revision: integer('revision').notNull(),
    previousFileJson: jsonb('previous_file_json').$type<Record<string, unknown> | null>(),
    adoptedFileJson: jsonb('adopted_file_json').$type<Record<string, unknown>>().notNull(),
    closedRevision: integer('closed_revision'),
    closedReason: text('closed_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('video_shot_adoptions_proj_shot_idx').on(table.projectId, table.shotId, table.revision),
  ],
);

export const videoRenderJobs = pgTable(
  'video_render_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => videoProjects.id, { onDelete: 'cascade' }),
    requestId: text('request_id').notNull(),
    studioJobId: text('studio_job_id'),
    status: text('status').notNull().default('materials'),
    stage: text('stage'),
    progressJson: jsonb('progress_json').$type<Record<string, unknown>>().notNull().default({}),
    outputWorkspaceItemId: uuid('output_workspace_item_id').references(() => memberWorkspaceItems.id, {
      onDelete: 'set null',
    }),
    subtitleWorkspaceItemId: uuid('subtitle_workspace_item_id').references(() => memberWorkspaceItems.id, {
      onDelete: 'set null',
    }),
    campaignVideoAssetId: uuid('campaign_video_asset_id').references(() => campaignAssets.id, {
      onDelete: 'set null',
    }),
    campaignSubtitleAssetId: uuid('campaign_subtitle_asset_id').references(() => campaignAssets.id, {
      onDelete: 'set null',
    }),
    resultSha256: text('result_sha256'),
    resultSizeBytes: integer('result_size_bytes'),
    errorMessage: text('error_message'),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('video_render_jobs_ent_req_uq').on(table.enterpriseId, table.requestId),
    index('video_render_jobs_proj_created_idx').on(table.projectId, table.createdAt),
  ],
);

export const videoSpeechRecords = pgTable(
  'video_speech_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => videoProjects.id, { onDelete: 'cascade' }),
    submissionId: text('submission_id').notNull(),
    operation: text('operation').notNull(),
    shotId: text('shot_id'),
    speaker: text('speaker'),
    textContent: text('text_content'),
    modelId: text('model_id').notNull(),
    voiceId: text('voice_id'),
    isLocalFree: boolean('is_local_free').notNull().default(false),
    units: integer('units').notNull().default(0),
    durationMs: integer('duration_ms').notNull().default(0),
    costMicroUsd: bigint('cost_micro_usd', { mode: 'number' }).notNull().default(0),
    costMicroCny: bigint('cost_micro_cny', { mode: 'number' }).notNull().default(0),
    state: text('state').notNull().default('pending'),
    workspaceItemId: uuid('workspace_item_id').references(() => memberWorkspaceItems.id, {
      onDelete: 'set null',
    }),
    resultJson: jsonb('result_json').$type<Record<string, unknown>>().notNull().default({}),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('video_speech_records_ent_sub_uq').on(table.enterpriseId, table.submissionId),
    index('video_speech_records_proj_created_idx').on(table.projectId, table.createdAt),
  ],
);

export const videoWorkbenchPreviews = pgTable(
  'video_workbench_previews',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => videoProjects.id, { onDelete: 'cascade' }),
    roomId: uuid('room_id').references(() => chatRooms.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    baseRevision: integer('base_revision').notNull(),
    operationKind: text('operation_kind').notNull(),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default({}),
    summaryJson: jsonb('summary_json').$type<Record<string, unknown>>().notNull().default({}),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('video_workbench_previews_proj_user_idx').on(table.projectId, table.userId, table.createdAt),
  ],
);
