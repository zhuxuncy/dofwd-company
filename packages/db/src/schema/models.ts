import type { ModelPricing } from '@dofwd-company/contracts';
import { bigint, boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { enterprises } from './enterprise.js';
import { campaigns } from './marketing.js';
import { webSearchProviders } from './web-search.js';

export const modelConnections = pgTable(
  'model_connections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    scope: text('scope').notNull(),
    enterpriseId: uuid('enterprise_id').references(() => enterprises.id, { onDelete: 'cascade' }),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'cascade' }),
    providerKind: text('provider_kind').notNull(),
    vendor: text('vendor').notNull().default('custom'),
    region: text('region').notNull().default('default'),
    name: text('name').notNull(),
    baseUrl: text('base_url').notNull().default(''),
    encryptedApiKey: text('encrypted_api_key'),
    keyHint: text('key_hint'),
    enabled: boolean('enabled').notNull().default(true),
    discoveredModelsJson: jsonb('discovered_models_json').$type<string[]>().notNull().default([]),
    discoveredModelCapsJson: jsonb('discovered_model_caps_json').$type<Record<string, string[]>>().notNull().default({}),
    modelsSyncedAt: timestamp('models_synced_at', { withTimezone: true }),
    lastTestedAt: timestamp('last_tested_at', { withTimezone: true }),
    lastTestOk: boolean('last_test_ok'),
    lastTestMessage: text('last_test_message'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdById: text('created_by_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('model_connections_scope_ent_idx').on(table.scope, table.enterpriseId),
    index('model_connections_scope_owner_idx').on(table.scope, table.ownerUserId),
  ],
);

export const modelProviders = pgTable(
  'model_providers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    connectionId: uuid('connection_id').references(() => modelConnections.id, { onDelete: 'cascade' }),
    scope: text('scope').notNull(),
    enterpriseId: uuid('enterprise_id').references(() => enterprises.id, { onDelete: 'cascade' }),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'cascade' }),
    providerKind: text('provider_kind').notNull(),
    vendor: text('vendor').notNull().default('custom'),
    region: text('region').notNull().default('default'),
    purposeScope: text('purpose_scope').notNull().default('chat'),
    reasoningMode: text('reasoning_mode').notNull().default('auto'),
    name: text('name').notNull(),
    baseUrl: text('base_url').notNull().default(''),
    defaultModel: text('default_model').notNull(),
    encryptedApiKey: text('encrypted_api_key'),
    keyHint: text('key_hint'),
    pricingJson: jsonb('pricing_json').$type<ModelPricing | null>(),
    enabled: boolean('enabled').notNull().default(true),
    isDefault: boolean('is_default').notNull().default(false),
    isReasoningDefault: boolean('is_reasoning_default').notNull().default(false),
    isVisionDefault: boolean('is_vision_default').notNull().default(false),
    isImageDefault: boolean('is_image_default').notNull().default(false),
    isVideoDefault: boolean('is_video_default').notNull().default(false),
    isAudioDefault: boolean('is_audio_default').notNull().default(false),
    createdById: text('created_by_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('model_providers_scope_ent_idx').on(table.scope, table.enterpriseId),
    index('model_providers_scope_owner_idx').on(table.scope, table.ownerUserId),
    index('model_providers_connection_idx').on(table.connectionId),
  ],
);

export const accountModelDefaults = pgTable('account_model_defaults', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  version: integer('version').notNull().default(1),
  mode: text('mode').notNull(),
  chatProviderId: uuid('chat_provider_id').references(() => modelProviders.id, { onDelete: 'set null' }),
  reasoningProviderId: uuid('reasoning_provider_id').references(() => modelProviders.id, { onDelete: 'set null' }),
  visionProviderId: uuid('vision_provider_id').references(() => modelProviders.id, { onDelete: 'set null' }),
  imageProviderId: uuid('image_provider_id').references(() => modelProviders.id, { onDelete: 'set null' }),
  videoProviderId: uuid('video_provider_id').references(() => modelProviders.id, { onDelete: 'set null' }),
  audioProviderId: uuid('audio_provider_id').references(() => modelProviders.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const enterpriseModelDefaults = pgTable('enterprise_model_defaults', {
  enterpriseId: uuid('enterprise_id')
    .primaryKey()
    .references(() => enterprises.id, { onDelete: 'cascade' }),
  version: integer('version').notNull().default(1),
  mode: text('mode').notNull().default('platform'),
  chatProviderId: uuid('chat_provider_id').references(() => modelProviders.id, { onDelete: 'set null' }),
  reasoningProviderId: uuid('reasoning_provider_id').references(() => modelProviders.id, { onDelete: 'set null' }),
  visionProviderId: uuid('vision_provider_id').references(() => modelProviders.id, { onDelete: 'set null' }),
  imageProviderId: uuid('image_provider_id').references(() => modelProviders.id, { onDelete: 'set null' }),
  videoProviderId: uuid('video_provider_id').references(() => modelProviders.id, { onDelete: 'set null' }),
  audioProviderId: uuid('audio_provider_id').references(() => modelProviders.id, { onDelete: 'set null' }),
  webSearchMode: text('web_search_mode')
    .$type<'auto' | 'provider' | 'native_model' | 'disabled'>()
    .notNull()
    .default('auto'),
  webSearchProviderId: uuid('web_search_provider_id').references(() => webSearchProviders.id, {
    onDelete: 'set null',
  }),
  webSearchModelProviderId: uuid('web_search_model_provider_id').references(() => modelProviders.id, {
    onDelete: 'set null',
  }),
  updatedByUserId: uuid('updated_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const modelRequests = pgTable(
  'model_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    providerId: uuid('provider_id')
      .notNull()
      .references(() => modelProviders.id, { onDelete: 'restrict' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    providerScope: text('provider_scope').notNull().default('platform'),
    vendor: text('vendor').notNull().default('custom'),
    requestKind: text('request_kind').notNull().default('chat'),
    projectCode: text('project_code'),
    campaignId: uuid('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    requestId: text('request_id').notNull(),
    purpose: text('purpose').notNull(),
    model: text('model').notNull(),
    status: text('status').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
    cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
    reasoningTokens: integer('reasoning_tokens').notNull().default(0),
    imageCount: integer('image_count').notNull().default(0),
    mediaDurationSec: integer('media_duration_sec').notNull().default(0),
    audioChars: integer('audio_chars').notNull().default(0),
    latencyMs: integer('latency_ms').notNull().default(0),
    billingCurrency: text('billing_currency'),
    costMicroCny: bigint('cost_micro_cny', { mode: 'number' }).notNull().default(0),
    costMicroUsd: bigint('cost_micro_usd', { mode: 'number' }).notNull().default(0),
    pricingSource: text('pricing_source').notNull().default('unpriced'),
    pricingSnapshotJson: jsonb('pricing_snapshot_json').$type<ModelPricing | null>(),
    finishReason: text('finish_reason'),
    responseText: text('response_text'),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('model_requests_ent_req_idx').on(table.enterpriseId, table.requestId),
    index('model_requests_ent_created_idx').on(table.enterpriseId, table.createdAt),
    index('model_requests_user_created_idx').on(table.userId, table.createdAt),
    index('model_requests_scope_created_idx').on(table.providerScope, table.createdAt),
    index('model_requests_ent_campaign_idx').on(table.enterpriseId, table.campaignId),
    index('model_requests_billing_idx').on(table.status, table.providerScope, table.billingCurrency, table.createdAt),
  ],
);
