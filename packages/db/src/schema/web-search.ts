import { sql } from 'drizzle-orm';
import { boolean, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { enterprises } from './enterprise.js';

export const webSearchProviders = pgTable(
  'web_search_providers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    scope: text('scope').$type<'platform' | 'enterprise'>().notNull(),
    enterpriseId: uuid('enterprise_id').references(() => enterprises.id, { onDelete: 'cascade' }),
    vendor: text('vendor').$type<'tavily' | 'bocha' | 'brave' | 'serper' | 'mock'>().notNull(),
    name: text('name').notNull(),
    baseUrl: text('base_url').notNull(),
    encryptedApiKey: text('encrypted_api_key'),
    keyHint: text('key_hint'),
    enabled: boolean('enabled').notNull().default(true),
    isDefault: boolean('is_default').notNull().default(false),
    defaultMaxResults: integer('default_max_results').notNull().default(5),
    monthlyQuota: integer('monthly_quota'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('web_search_providers_scope_ent_idx').on(table.scope, table.enterpriseId),
    uniqueIndex('web_search_providers_platform_default_uidx')
      .on(table.scope)
      .where(sql`${table.scope} = 'platform' AND ${table.isDefault} = true`),
    uniqueIndex('web_search_providers_enterprise_default_uidx')
      .on(table.enterpriseId)
      .where(sql`${table.scope} = 'enterprise' AND ${table.isDefault} = true`),
  ],
);

export const webSearchLogs = pgTable(
  'web_search_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    providerId: uuid('provider_id').references(() => webSearchProviders.id, { onDelete: 'set null' }),
    vendor: text('vendor').notNull(),
    actorUserId: uuid('actor_user_id'),
    query: text('query').notNull(),
    resultCount: integer('result_count').notNull().default(0),
    status: text('status').$type<'ok' | 'error'>().notNull(),
    latencyMs: integer('latency_ms').notNull().default(0),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('web_search_logs_ent_created_idx').on(table.enterpriseId, table.createdAt),
  ],
);
