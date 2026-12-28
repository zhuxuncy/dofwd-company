import type { ModelPricing, ModelPricingCurrency } from '@dofwd-company/contracts';
import { bigint, boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { modelProviders } from './models.js';

export interface SettlementReconciliationItem {
  vendor: string;
  currency: ModelPricingCurrency;
  localCostMicro: number;
  officialCostMicro: number;
  diffMicro: number;
  note: string;
  source: 'manual' | 'balance_api';
  updatedById: string;
  updatedAt: string;
}

export const modelReferencePrices = pgTable(
  'model_reference_prices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    vendor: text('vendor').notNull(),
    modelPattern: text('model_pattern').notNull(),
    requestKind: text('request_kind').notNull().default('chat'),
    currency: text('currency').notNull(),
    pricingJson: jsonb('pricing_json').$type<ModelPricing>().notNull(),
    note: text('note').notNull().default(''),
    updatedById: text('updated_by_id').notNull().default('system'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('model_reference_prices_unique_idx').on(table.vendor, table.modelPattern, table.requestKind),
  ],
);

export const spendBudgets = pgTable(
  'spend_budgets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    scopeType: text('scope_type').notNull(),
    targetKey: text('target_key').notNull(),
    enterpriseApplyScope: text('enterprise_apply_scope').notNull().default('all'),
    monthlyCnyWarnMicro: bigint('monthly_cny_warn_micro', { mode: 'number' }),
    monthlyCnyCapMicro: bigint('monthly_cny_cap_micro', { mode: 'number' }),
    monthlyUsdWarnMicro: bigint('monthly_usd_warn_micro', { mode: 'number' }),
    monthlyUsdCapMicro: bigint('monthly_usd_cap_micro', { mode: 'number' }),
    blockOnCap: boolean('block_on_cap').notNull().default(true),
    platformModelDisabled: boolean('platform_model_disabled').notNull().default(false),
    updatedById: text('updated_by_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('spend_budgets_scope_target_idx').on(table.scopeType, table.targetKey)],
);

export const billingSettlements = pgTable('billing_settlements', {
  id: uuid('id').defaultRandom().primaryKey(),
  periodKey: text('period_key').notNull().unique(),
  periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
  periodEnd: timestamp('period_end', { withTimezone: true }).notNull(),
  status: text('status').notNull().default('draft'),
  summaryJson: jsonb('summary_json').$type<Record<string, unknown>>().notNull(),
  reconciliationsJson: jsonb('reconciliations_json').$type<SettlementReconciliationItem[]>().notNull().default([]),
  generatedById: text('generated_by_id').notNull(),
  generatedAt: timestamp('generated_at', { withTimezone: true }).notNull().defaultNow(),
  lockedById: text('locked_by_id'),
  lockedAt: timestamp('locked_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const vendorBalanceSnapshots = pgTable(
  'vendor_balance_snapshots',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    providerId: uuid('provider_id')
      .notNull()
      .references(() => modelProviders.id, { onDelete: 'cascade' }),
    vendor: text('vendor').notNull(),
    currency: text('currency').notNull(),
    totalBalanceMicro: bigint('total_balance_micro', { mode: 'number' }).notNull(),
    grantedBalanceMicro: bigint('granted_balance_micro', { mode: 'number' }).notNull().default(0),
    toppedUpBalanceMicro: bigint('topped_up_balance_micro', { mode: 'number' }).notNull().default(0),
    rawJson: jsonb('raw_json').$type<Record<string, unknown> | null>(),
    fetchedById: text('fetched_by_id').notNull(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('vendor_balance_snapshots_provider_idx').on(table.providerId, table.fetchedAt)],
);

export const pricingWatchSources = pgTable(
  'pricing_watch_sources',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    vendor: text('vendor').notNull(),
    displayName: text('display_name').notNull(),
    pricingUrl: text('pricing_url').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    checkIntervalHours: integer('check_interval_hours').notNull().default(24),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    lastStatus: text('last_status').notNull().default('never'),
    lastError: text('last_error'),
    lastContentHash: text('last_content_hash'),
    lastExcerpt: text('last_excerpt'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('pricing_watch_sources_vendor_url_idx').on(table.vendor, table.pricingUrl)],
);

export const pricingChangeAlerts = pgTable(
  'pricing_change_alerts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => pricingWatchSources.id, { onDelete: 'cascade' }),
    vendor: text('vendor').notNull(),
    previousHash: text('previous_hash'),
    newHash: text('new_hash').notNull(),
    diffSummary: text('diff_summary').notNull(),
    excerptSnippet: text('excerpt_snippet').notNull(),
    status: text('status').notNull().default('pending'),
    detectedAt: timestamp('detected_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedById: text('resolved_by_id'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolutionNote: text('resolution_note'),
  },
  (table) => [
    index('pricing_change_alerts_status_idx').on(table.status, table.detectedAt),
    uniqueIndex('pricing_change_alerts_source_hash_idx').on(table.sourceId, table.newHash),
  ],
);

export const pricingRepriceBatches = pgTable(
  'pricing_reprice_batches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    vendor: text('vendor').notNull(),
    modelPattern: text('model_pattern').notNull(),
    requestKind: text('request_kind').notNull(),
    effectiveFrom: timestamp('effective_from', { withTimezone: true }).notNull(),
    effectiveUntil: timestamp('effective_until', { withTimezone: true }),
    currency: text('currency').notNull(),
    newPricingJson: jsonb('new_pricing_json').$type<ModelPricing>().notNull(),
    affectedUnclosedCount: integer('affected_unclosed_count').notNull().default(0),
    unclosedDeltaMicro: bigint('unclosed_delta_micro', { mode: 'number' }).notNull().default(0),
    lockedPeriodCount: integer('locked_period_count').notNull().default(0),
    lockedDeltaMicro: bigint('locked_delta_micro', { mode: 'number' }).notNull().default(0),
    refreshedPeriodsJson: jsonb('refreshed_periods_json').$type<string[]>().notNull().default([]),
    alertId: uuid('alert_id').references(() => pricingChangeAlerts.id, { onDelete: 'set null' }),
    note: text('note').notNull().default(''),
    createdById: text('created_by_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('pricing_reprice_batches_created_idx').on(table.createdAt)],
);
