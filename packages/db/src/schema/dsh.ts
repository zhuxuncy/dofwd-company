import { sql } from 'drizzle-orm';
import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { chatRooms } from './chat.js';
import { enterprises } from './enterprise.js';
import { campaigns } from './marketing.js';
import { videoProjects } from './video-studio.js';

export const dshGatewayTokens = pgTable(
  'dsh_gateway_tokens',
  {
    digest: text('digest').primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    instanceId: text('instance_id').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('dsh_gateway_tokens_ent_inst_idx').on(table.enterpriseId, table.instanceId)],
);

export const dshChatSessionBindings = pgTable(
  'dsh_chat_session_bindings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    roomId: uuid('room_id').references(() => chatRooms.id, { onDelete: 'cascade' }),
    roomKind: text('room_kind').notNull(),
    roleKey: text('role_key').notNull(),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
    lastActorUserId: uuid('last_actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    dshSessionId: text('dsh_session_id').notNull(),
    status: text('status').notNull().default('active'),
    sequenceNo: integer('sequence_no').notNull().default(1),
    topicLabel: text('topic_label').notNull().default(''),
    title: text('title').notNull().default('新对话'),
    visibility: text('visibility').notNull().default('private'),
    linkedCampaignId: uuid('linked_campaign_id').references(() => campaigns.id, {
      onDelete: 'set null',
    }),
    linkedVideoProjectId: uuid('linked_video_project_id').references(() => videoProjects.id, {
      onDelete: 'set null',
    }),
    pinnedAt: timestamp('pinned_at', { withTimezone: true }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('dsh_chat_session_bindings_ent_sid_uq').on(table.enterpriseId, table.dshSessionId),
    uniqueIndex('dsh_chat_session_bindings_active_uq')
      .on(table.enterpriseId, table.roomId, table.roleKey)
      .where(sql`status = 'active' AND room_id IS NOT NULL`),
    index('dsh_chat_session_bindings_room_seq_idx').on(
      table.enterpriseId,
      table.roomId,
      table.roleKey,
      table.sequenceNo,
    ),
    index('dsh_chat_session_bindings_ent_owner_idx').on(table.enterpriseId, table.ownerUserId),
    index('dsh_chat_session_bindings_ent_thread_idx').on(
      table.enterpriseId,
      table.visibility,
      table.archivedAt,
      table.updatedAt,
    ),
  ],
);

export const dshConfirmationGates = pgTable(
  'dsh_confirmation_gates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    threadId: uuid('thread_id').references(() => dshChatSessionBindings.id, {
      onDelete: 'set null',
    }),
    dshSessionId: text('dsh_session_id').notNull(),
    requestedByUserId: uuid('requested_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    actionType: text('action_type').notNull(),
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').notNull().default('pending'),
    decidedByUserId: uuid('decided_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionNote: text('decision_note'),
    resultJson: jsonb('result_json').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('dsh_confirmation_gates_ent_thread_idx').on(
      table.enterpriseId,
      table.threadId,
      table.status,
      table.createdAt,
    ),
    index('dsh_confirmation_gates_ent_sid_idx').on(
      table.enterpriseId,
      table.dshSessionId,
      table.status,
      table.createdAt,
    ),
  ],
);

export const baselineChangeProposals = pgTable(
  'baseline_change_proposals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    threadId: uuid('thread_id').references(() => dshChatSessionBindings.id, {
      onDelete: 'set null',
    }),
    dshSessionId: text('dsh_session_id'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    title: text('title').notNull(),
    rationale: text('rationale').notNull().default(''),
    status: text('status').notNull().default('draft'),
    baseProfileUpdatedAt: timestamp('base_profile_updated_at', { withTimezone: true }),
    l1PatchJson: jsonb('l1_patch_json').$type<Record<string, unknown>>().notNull().default({}),
    evidenceOpsJson: jsonb('evidence_ops_json')
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default([]),
    diffPreviewJson: jsonb('diff_preview_json').$type<Record<string, unknown>>().notNull().default({}),
    contentSha256: text('content_sha256').notNull(),
    gateId: uuid('gate_id').references(() => dshConfirmationGates.id, {
      onDelete: 'set null',
    }),
    appliedByUserId: uuid('applied_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    appliedAt: timestamp('applied_at', { withTimezone: true }),
    applyResultJson: jsonb('apply_result_json').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('baseline_change_proposals_ent_status_idx').on(
      table.enterpriseId,
      table.status,
      table.createdAt,
    ),
    index('baseline_change_proposals_ent_thread_idx').on(
      table.enterpriseId,
      table.threadId,
      table.createdAt,
    ),
  ],
);
