import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { enterprises } from './enterprise.js';
import { campaigns } from './marketing.js';

export const memberWorkspaceItems = pgTable(
  'member_workspace_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    ownerType: text('owner_type').notNull(),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'cascade' }),
    ownerRoleKey: text('owner_role_key'),
    itemType: text('item_type').notNull().default('note'),
    title: text('title').notNull(),
    summary: text('summary').notNull().default(''),
    content: text('content').notNull().default(''),
    tagsJson: jsonb('tags_json').$type<string[]>().notNull().default([]),
    visibility: text('visibility').notNull().default('private'),
    sourceCampaignId: uuid('source_campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('member_ws_items_ent_owner_user_idx').on(table.enterpriseId, table.ownerUserId),
    index('member_ws_items_ent_owner_role_idx').on(table.enterpriseId, table.ownerRoleKey),
    index('member_ws_items_ent_vis_idx').on(table.enterpriseId, table.visibility),
  ],
);

export const memberWorkspaceShares = pgTable(
  'member_workspace_shares',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    itemId: uuid('item_id')
      .notNull()
      .references(() => memberWorkspaceItems.id, { onDelete: 'cascade' }),
    targetType: text('target_type').notNull(),
    targetUserId: uuid('target_user_id').references(() => users.id, { onDelete: 'cascade' }),
    targetRoleKey: text('target_role_key'),
    sharedByUserId: uuid('shared_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('member_ws_shares_item_idx').on(table.itemId),
    index('member_ws_shares_ent_target_user_idx').on(table.enterpriseId, table.targetUserId),
    index('member_ws_shares_ent_target_role_idx').on(table.enterpriseId, table.targetRoleKey),
  ],
);

export const memberWorkspaceFiles = pgTable(
  'member_workspace_files',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    itemId: uuid('item_id')
      .notNull()
      .references(() => memberWorkspaceItems.id, { onDelete: 'cascade' }),
    filename: text('filename').notNull(),
    objectKey: text('object_key').notNull().unique(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    uploadedByUserId: uuid('uploaded_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('member_ws_files_item_idx').on(table.itemId),
    index('member_ws_files_ent_idx').on(table.enterpriseId),
  ],
);
