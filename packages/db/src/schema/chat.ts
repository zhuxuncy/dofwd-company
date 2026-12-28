import type { ChatMentionEntry } from '@dofwd-company/contracts';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { enterprises } from './enterprise.js';
import { campaigns } from './marketing.js';

export const chatRooms = pgTable(
  'chat_rooms',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    slug: text('slug'),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    icon: text('icon').notNull().default('hash'),
    campaignId: uuid('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    dmAiRoleKey: text('dm_ai_role_key'),
    dmPairKey: text('dm_pair_key'),
    isDefault: boolean('is_default').notNull().default(false),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('chat_rooms_ent_lastmsg_idx').on(table.enterpriseId, table.lastMessageAt),
  ],
);

export const chatRoomMembers = pgTable(
  'chat_room_members',
  {
    roomId: uuid('room_id')
      .notNull()
      .references(() => chatRooms.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    lastReadAt: timestamp('last_read_at', { withTimezone: true }).notNull().defaultNow(),
    mentionUnreadCount: integer('mention_unread_count').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.roomId, table.userId] }),
    index('chat_room_members_user_idx').on(table.userId),
  ],
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    roomId: uuid('room_id')
      .notNull()
      .references(() => chatRooms.id, { onDelete: 'cascade' }),
    senderType: text('sender_type').notNull(),
    senderUserId: uuid('sender_user_id').references(() => users.id, { onDelete: 'set null' }),
    senderRoleKey: text('sender_role_key'),
    content: text('content').notNull(),
    mentionsJson: jsonb('mentions_json').$type<ChatMentionEntry[]>().notNull().default([]),
    cardType: text('card_type'),
    cardPayloadJson: jsonb('card_payload_json').$type<Record<string, unknown> | null>(),
    linkedCampaignId: uuid('linked_campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    replyToMessageId: uuid('reply_to_message_id'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    deletedByUserId: uuid('deleted_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('chat_messages_room_created_idx').on(table.roomId, table.createdAt),
    index('chat_messages_ent_created_idx').on(table.enterpriseId, table.createdAt),
  ],
);

export const memberTasks = pgTable(
  'member_tasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    status: text('status').notNull().default('todo'),
    priority: text('priority').notNull().default('normal'),
    assigneeType: text('assignee_type').notNull(),
    assigneeUserId: uuid('assignee_user_id').references(() => users.id, { onDelete: 'set null' }),
    assigneeRoleKey: text('assignee_role_key'),
    assignerUserId: uuid('assigner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sourceRoomId: uuid('source_room_id').references(() => chatRooms.id, { onDelete: 'set null' }),
    sourceMessageId: uuid('source_message_id').references(() => chatMessages.id, { onDelete: 'set null' }),
    linkedCampaignId: uuid('linked_campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    resultSummary: text('result_summary'),
    dueAt: timestamp('due_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('member_tasks_ent_assignee_idx').on(table.enterpriseId, table.assigneeUserId, table.status),
    index('member_tasks_ent_assigner_idx').on(table.enterpriseId, table.assignerUserId, table.status),
    index('member_tasks_ent_created_idx').on(table.enterpriseId, table.createdAt),
  ],
);
