import {
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { enterprises } from './enterprise.js';
import { campaigns } from './marketing.js';

export const creatorChannelAccounts = pgTable(
  'creator_channel_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    displayName: text('display_name').notNull(),
    accountHandle: text('account_handle'),
    externalAccountId: text('external_account_id'),
    ingestTrack: text('ingest_track').notNull(),
    status: text('status').notNull().default('active'),
    encryptedCredentials: text('encrypted_credentials'),
    credentialHint: text('credential_hint'),
    webhookSecretEncrypted: text('webhook_secret_encrypted').notNull(),
    webhookTokenHash: text('webhook_token_hash').notNull(),
    webhookTokenHint: text('webhook_token_hint'),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
    lastSyncStatus: text('last_sync_status'),
    lastSyncError: text('last_sync_error'),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('creator_channel_accounts_ent_platform_idx').on(table.enterpriseId, table.platform),
    index('creator_channel_accounts_ent_status_idx').on(table.enterpriseId, table.status),
  ],
);

export const channelMetricSnapshots = pgTable(
  'channel_metric_snapshots',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => creatorChannelAccounts.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    snapshotDate: date('snapshot_date', { mode: 'string' }).notNull(),
    followers: integer('followers').notNull().default(0),
    views: integer('views').notNull().default(0),
    likes: integer('likes').notNull().default(0),
    bookmarks: integer('bookmarks').notNull().default(0),
    comments: integer('comments').notNull().default(0),
    shares: integer('shares').notNull().default(0),
    clicks: integer('clicks').notNull().default(0),
    source: text('source').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('channel_metric_snapshots_ent_acc_date_uq').on(
      table.enterpriseId,
      table.accountId,
      table.snapshotDate,
    ),
    index('channel_metric_snapshots_ent_date_idx').on(table.enterpriseId, table.snapshotDate),
  ],
);

export const channelContentItems = pgTable(
  'channel_content_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => creatorChannelAccounts.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    externalContentId: text('external_content_id').notNull(),
    title: text('title').notNull(),
    contentUrl: text('content_url'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    views: integer('views').notNull().default(0),
    likes: integer('likes').notNull().default(0),
    bookmarks: integer('bookmarks').notNull().default(0),
    comments: integer('comments').notNull().default(0),
    shares: integer('shares').notNull().default(0),
    clicks: integer('clicks').notNull().default(0),
    linkedCampaignId: uuid('linked_campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    source: text('source').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('channel_content_items_ent_acc_ext_uq').on(
      table.enterpriseId,
      table.accountId,
      table.externalContentId,
    ),
    index('channel_content_items_ent_platform_views_idx').on(table.enterpriseId, table.platform, table.views),
  ],
);

export const channelContentSnapshots = pgTable(
  'channel_content_snapshots',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => creatorChannelAccounts.id, { onDelete: 'cascade' }),
    contentItemId: uuid('content_item_id')
      .notNull()
      .references(() => channelContentItems.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    snapshotDate: date('snapshot_date', { mode: 'string' }).notNull(),
    snapshotAt: timestamp('snapshot_at', { withTimezone: true }).notNull().defaultNow(),
    views: integer('views').notNull().default(0),
    likes: integer('likes').notNull().default(0),
    bookmarks: integer('bookmarks').notNull().default(0),
    comments: integer('comments').notNull().default(0),
    shares: integer('shares').notNull().default(0),
    clicks: integer('clicks').notNull().default(0),
    source: text('source').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('channel_content_snapshots_ent_item_date_uq').on(
      table.enterpriseId,
      table.contentItemId,
      table.snapshotDate,
    ),
    index('channel_content_snapshots_ent_item_at_idx').on(
      table.enterpriseId,
      table.contentItemId,
      table.snapshotAt,
    ),
  ],
);

export const channelSyncRuns = pgTable(
  'channel_sync_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => creatorChannelAccounts.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    triggerSource: text('trigger_source').notNull(),
    status: text('status').notNull(),
    snapshotsUpserted: integer('snapshots_upserted').notNull().default(0),
    contentsUpserted: integer('contents_upserted').notNull().default(0),
    errorMessage: text('error_message'),
    triggeredByUserId: uuid('triggered_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('channel_sync_runs_ent_created_idx').on(table.enterpriseId, table.createdAt),
    index('channel_sync_runs_acc_created_idx').on(table.accountId, table.createdAt),
  ],
);
