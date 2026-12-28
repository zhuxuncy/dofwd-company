import {
  date,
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

export const productAnalyticsSources = pgTable(
  'product_analytics_sources',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    providerType: text('provider_type').notNull().default('custom_webhook'),
    siteUrl: text('site_url'),
    timezone: text('timezone').notNull().default('Asia/Shanghai'),
    status: text('status').notNull().default('active'),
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
    index('product_analytics_sources_ent_status_idx').on(table.enterpriseId, table.status),
  ],
);

export const productAnalyticsDailySnapshots = pgTable(
  'product_analytics_daily_snapshots',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => productAnalyticsSources.id, { onDelete: 'cascade' }),
    snapshotDate: date('snapshot_date', { mode: 'string' }).notNull(),
    visitors: integer('visitors'),
    pageviews: integer('pageviews'),
    sessions: integer('sessions'),
    downloadViews: integer('download_views'),
    downloadClicks: integer('download_clicks'),
    contactSubmits: integer('contact_submits'),
    bounceRate: doublePrecision('bounce_rate'),
    totalUsers: integer('total_users'),
    newRegistrations: integer('new_registrations'),
    firstActivated: integer('first_activated'),
    activationRate7d: doublePrecision('activation_rate_7d'),
    dau: integer('dau'),
    wau: integer('wau'),
    mau: integer('mau'),
    retentionD1: doublePrecision('retention_d1'),
    retentionD7: doublePrecision('retention_d7'),
    retentionD30: doublePrecision('retention_d30'),
    trafficSourcesJson: jsonb('traffic_sources_json').notNull().default([]),
    utmCampaignsJson: jsonb('utm_campaigns_json').notNull().default([]),
    topPagesJson: jsonb('top_pages_json').notNull().default([]),
    customMetricsJson: jsonb('custom_metrics_json').notNull().default({}),
    ingestSource: text('ingest_source').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('product_analytics_daily_ent_src_date_uq').on(
      table.enterpriseId,
      table.sourceId,
      table.snapshotDate,
    ),
    index('product_analytics_daily_ent_date_idx').on(table.enterpriseId, table.snapshotDate),
  ],
);

export const productAnalyticsSyncRuns = pgTable(
  'product_analytics_sync_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => productAnalyticsSources.id, { onDelete: 'cascade' }),
    triggerSource: text('trigger_source').notNull(),
    status: text('status').notNull(),
    snapshotsUpserted: integer('snapshots_upserted').notNull().default(0),
    errorMessage: text('error_message'),
    triggeredByUserId: uuid('triggered_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('product_analytics_sync_runs_ent_created_idx').on(table.enterpriseId, table.createdAt),
    index('product_analytics_sync_runs_src_created_idx').on(table.sourceId, table.createdAt),
  ],
);
