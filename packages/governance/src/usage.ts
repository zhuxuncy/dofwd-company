import {
  DomainError,
  getCalendarMonthWindow,
  getPreviousMonthPeriodKey,
  type EnterpriseBudgetApplyScope,
  type ModelPricing,
  type ModelPricingCurrency,
  type ModelRequestKind,
} from '@dofwd-company/contracts';
import {
  billingSettlements,
  campaignConversions,
  campaigns,
  enterprises,
  modelProviders,
  modelReferencePrices,
  modelRequests,
  spendBudgets,
  users,
  vendorBalanceSnapshots,
  type AppDatabase,
  type SettlementReconciliationItem,
} from '@dofwd-company/db';
import { and, count, desc, eq, gte, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import { appendAuditLog } from './control-service.js';

export type UsageRangeKey = '7d' | '30d' | 'month' | 'all';

export interface UsageQueryFilters {
  range?: UsageRangeKey;
  scope?: 'all' | 'platform' | 'personal' | 'enterprise';
  vendor?: string;
  enterpriseId?: string;
  userId?: string;
  includeByUser?: boolean;
  includeByCampaign?: boolean;
  budgetMode?: 'none' | 'personal' | 'enterprise';
  budgetTargetId?: string;
  customStart?: Date;
  customEnd?: Date;
}

export interface CurrencyBudgetProgress {
  currency: ModelPricingCurrency;
  spentMicro: number;
  warnMicro: number | null;
  capMicro: number | null;
  ratio: number;
  state: 'ok' | 'warn' | 'exceeded';
}

export interface UsageSummaryResult {
  range: UsageRangeKey;
  periodStart: string | null;
  periodEnd: string | null;
  totals: {
    platformCnyMicro: number;
    platformUsdMicro: number;
    personalCnyMicro: number;
    personalUsdMicro: number;
    enterpriseCnyMicro: number;
    enterpriseUsdMicro: number;
    requestCount: number;
    succeededCount: number;
    failedCount: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    reasoningTokens: number;
    imageCount: number;
    unpricedCount: number;
  };
  dailyTrend: Array<{
    day: string;
    platformCnyMicro: number;
    platformUsdMicro: number;
    personalCnyMicro: number;
    personalUsdMicro: number;
    requestCount: number;
    imageCount: number;
  }>;
  byEnterprise: Array<{
    enterpriseId: string;
    enterpriseName: string;
    requestCount: number;
    inputTokens: number;
    outputTokens: number;
    imageCount: number;
    platformCnyMicro: number;
    platformUsdMicro: number;
    personalCnyMicro: number;
    personalUsdMicro: number;
  }>;
  byUser: Array<{
    userId: string;
    displayName: string;
    email: string;
    requestCount: number;
    inputTokens: number;
    outputTokens: number;
    imageCount: number;
    platformCnyMicro: number;
    platformUsdMicro: number;
    personalCnyMicro: number;
    personalUsdMicro: number;
  }>;
  byVendorModel: Array<{
    vendor: string;
    model: string;
    requestKind: string;
    providerScope: string;
    requestCount: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    imageCount: number;
    cnyMicro: number;
    usdMicro: number;
    unpricedCount: number;
  }>;
  byKind: Array<{
    requestKind: string;
    requestCount: number;
    inputTokens: number;
    outputTokens: number;
    imageCount: number;
    cnyMicro: number;
    usdMicro: number;
  }>;
  byCampaign: Array<{
    campaignId: string;
    title: string;
    status: string;
    projectCode: string;
    channel: string;
    requestCount: number;
    inputTokens: number;
    outputTokens: number;
    imageCount: number;
    cnyMicro: number;
    usdMicro: number;
    leadsCount: number;
  }>;
  recentRequests: Array<{
    id: string;
    createdAt: string;
    enterpriseId: string;
    enterpriseName: string;
    userId: string | null;
    userName: string | null;
    providerScope: string;
    vendor: string;
    model: string;
    requestKind: string;
    purpose: string;
    projectCode: string | null;
    campaignId: string | null;
    status: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    reasoningTokens: number;
    imageCount: number;
    latencyMs: number;
    billingCurrency: string | null;
    costMicroCny: number;
    costMicroUsd: number;
    pricingSource: string;
  }>;
  budgetStatus: {
    periodKey: string;
    applyScope?: EnterpriseBudgetApplyScope;
    blockOnCap: boolean;
    platformModelDisabled: boolean;
    cny: CurrencyBudgetProgress;
    usd: CurrencyBudgetProgress;
  } | null;
}

function resolveRangeWindow(filters: UsageQueryFilters): { start: Date | null; end: Date | null } {
  if (filters.customStart || filters.customEnd) {
    return { start: filters.customStart ?? null, end: filters.customEnd ?? null };
  }
  const range = filters.range ?? '30d';
  const now = new Date();
  if (range === 'all') return { start: null, end: null };
  if (range === 'month') {
    const win = getCalendarMonthWindow(now);
    return { start: win.start, end: win.end };
  }
  const days = range === '7d' ? 7 : 30;
  return { start: new Date(now.getTime() - days * 86_400_000), end: null };
}

function buildWhereConditions(filters: UsageQueryFilters): SQL[] {
  const conds: SQL[] = [];
  const { start, end } = resolveRangeWindow(filters);
  if (start) conds.push(gte(modelRequests.createdAt, start));
  if (end) conds.push(lt(modelRequests.createdAt, end));
  if (filters.scope && filters.scope !== 'all') {
    conds.push(eq(modelRequests.providerScope, filters.scope));
  }
  if (filters.vendor?.trim()) {
    conds.push(eq(modelRequests.vendor, filters.vendor.trim().toLowerCase()));
  }
  if (filters.enterpriseId) {
    conds.push(eq(modelRequests.enterpriseId, filters.enterpriseId));
  }
  if (filters.userId) {
    conds.push(eq(modelRequests.userId, filters.userId));
  }
  return conds;
}

function makeBudgetProgress(
  currency: ModelPricingCurrency,
  spentMicro: number,
  warnMicro: number | null,
  capMicro: number | null,
): CurrencyBudgetProgress {
  const denom = capMicro ?? warnMicro ?? null;
  const ratio = denom && denom > 0 ? Math.min(2, spentMicro / denom) : 0;
  let state: 'ok' | 'warn' | 'exceeded' = 'ok';
  if (capMicro !== null && spentMicro >= capMicro) state = 'exceeded';
  else if (warnMicro !== null && spentMicro >= warnMicro) state = 'warn';
  return { currency, spentMicro, warnMicro, capMicro, ratio, state };
}

async function computeBudgetStatus(
  db: AppDatabase,
  mode: 'personal' | 'enterprise',
  targetId: string,
): Promise<UsageSummaryResult['budgetStatus']> {
  const { periodKey, start, end } = getCalendarMonthWindow(new Date());

  if (mode === 'personal') {
    const budgetRows = await db
      .select()
      .from(spendBudgets)
      .where(
        or(
          and(eq(spendBudgets.scopeType, 'platform_default'), eq(spendBudgets.targetKey, 'global')),
          and(eq(spendBudgets.scopeType, 'platform_user'), eq(spendBudgets.targetKey, targetId)),
        ),
      );
    const def = budgetRows.find((r) => r.scopeType === 'platform_default');
    const usr = budgetRows.find((r) => r.scopeType === 'platform_user');
    const [spent] = await db
      .select({
        cny: sql<number>`coalesce(sum(${modelRequests.costMicroCny}), 0)::float8`,
        usd: sql<number>`coalesce(sum(${modelRequests.costMicroUsd}), 0)::float8`,
      })
      .from(modelRequests)
      .where(
        and(
          eq(modelRequests.userId, targetId),
          eq(modelRequests.providerScope, 'platform'),
          eq(modelRequests.status, 'succeeded'),
          gte(modelRequests.createdAt, start),
          lt(modelRequests.createdAt, end),
        ),
      );
    return {
      periodKey,
      blockOnCap: usr?.blockOnCap ?? def?.blockOnCap ?? true,
      platformModelDisabled: usr?.platformModelDisabled ?? false,
      cny: makeBudgetProgress(
        'CNY',
        Number(spent?.cny ?? 0),
        usr?.monthlyCnyWarnMicro ?? def?.monthlyCnyWarnMicro ?? null,
        usr?.monthlyCnyCapMicro ?? def?.monthlyCnyCapMicro ?? null,
      ),
      usd: makeBudgetProgress(
        'USD',
        Number(spent?.usd ?? 0),
        usr?.monthlyUsdWarnMicro ?? def?.monthlyUsdWarnMicro ?? null,
        usr?.monthlyUsdCapMicro ?? def?.monthlyUsdCapMicro ?? null,
      ),
    };
  }

  const [entBudget] = await db
    .select()
    .from(spendBudgets)
    .where(and(eq(spendBudgets.scopeType, 'enterprise'), eq(spendBudgets.targetKey, targetId)));
  const applyScope = (entBudget?.enterpriseApplyScope ?? 'all') as EnterpriseBudgetApplyScope;
  const spendConds: SQL[] = [
    eq(modelRequests.enterpriseId, targetId),
    eq(modelRequests.status, 'succeeded'),
    gte(modelRequests.createdAt, start),
    lt(modelRequests.createdAt, end),
  ];
  if (applyScope === 'platform_only') spendConds.push(eq(modelRequests.providerScope, 'platform'));
  const [spent] = await db
    .select({
      cny: sql<number>`coalesce(sum(${modelRequests.costMicroCny}), 0)::float8`,
      usd: sql<number>`coalesce(sum(${modelRequests.costMicroUsd}), 0)::float8`,
    })
    .from(modelRequests)
    .where(and(...spendConds));

  return {
    periodKey,
    applyScope,
    blockOnCap: entBudget?.blockOnCap ?? true,
    platformModelDisabled: false,
    cny: makeBudgetProgress(
      'CNY',
      Number(spent?.cny ?? 0),
      entBudget?.monthlyCnyWarnMicro ?? null,
      entBudget?.monthlyCnyCapMicro ?? null,
    ),
    usd: makeBudgetProgress(
      'USD',
      Number(spent?.usd ?? 0),
      entBudget?.monthlyUsdWarnMicro ?? null,
      entBudget?.monthlyUsdCapMicro ?? null,
    ),
  };
}

/**
 * Shared usage aggregation service for Admin, Personal, and Enterprise views.
 * Never selects or returns `responseText`, prompts, or API key hints/secrets.
 */
export async function getUsageSummary(
  db: AppDatabase,
  filters: UsageQueryFilters,
): Promise<UsageSummaryResult> {
  const { start, end } = resolveRangeWindow(filters);
  const conds = buildWhereConditions(filters);
  const whereClause = conds.length > 0 ? and(...conds) : undefined;
  const okCond = sql`${modelRequests.status} = 'succeeded'`;

  const [
    totalsRows,
    trendRows,
    entRows,
    userRows,
    vendorModelRows,
    kindRows,
    campaignAggRows,
    recentRows,
    budgetStatus,
  ] = await Promise.all([
    db
      .select({
        platformCnyMicro: sql<number>`coalesce(sum(${modelRequests.costMicroCny}) filter (where ${okCond} and ${modelRequests.providerScope} = 'platform'), 0)::float8`,
        platformUsdMicro: sql<number>`coalesce(sum(${modelRequests.costMicroUsd}) filter (where ${okCond} and ${modelRequests.providerScope} = 'platform'), 0)::float8`,
        personalCnyMicro: sql<number>`coalesce(sum(${modelRequests.costMicroCny}) filter (where ${okCond} and ${modelRequests.providerScope} = 'personal'), 0)::float8`,
        personalUsdMicro: sql<number>`coalesce(sum(${modelRequests.costMicroUsd}) filter (where ${okCond} and ${modelRequests.providerScope} = 'personal'), 0)::float8`,
        enterpriseCnyMicro: sql<number>`coalesce(sum(${modelRequests.costMicroCny}) filter (where ${okCond} and ${modelRequests.providerScope} = 'enterprise'), 0)::float8`,
        enterpriseUsdMicro: sql<number>`coalesce(sum(${modelRequests.costMicroUsd}) filter (where ${okCond} and ${modelRequests.providerScope} = 'enterprise'), 0)::float8`,
        requestCount: count(),
        succeededCount: sql<number>`count(*) filter (where ${okCond})::int`,
        failedCount: sql<number>`count(*) filter (where ${modelRequests.status} in ('failed', 'unknown'))::int`,
        inputTokens: sql<number>`coalesce(sum(${modelRequests.inputTokens}) filter (where ${okCond}), 0)::float8`,
        outputTokens: sql<number>`coalesce(sum(${modelRequests.outputTokens}) filter (where ${okCond}), 0)::float8`,
        cacheReadTokens: sql<number>`coalesce(sum(${modelRequests.cacheReadTokens}) filter (where ${okCond}), 0)::float8`,
        cacheWriteTokens: sql<number>`coalesce(sum(${modelRequests.cacheWriteTokens}) filter (where ${okCond}), 0)::float8`,
        reasoningTokens: sql<number>`coalesce(sum(${modelRequests.reasoningTokens}) filter (where ${okCond}), 0)::float8`,
        imageCount: sql<number>`coalesce(sum(${modelRequests.imageCount}) filter (where ${okCond}), 0)::int`,
        unpricedCount: sql<number>`count(*) filter (where ${okCond} and ${modelRequests.pricingSource} = 'unpriced')::int`,
      })
      .from(modelRequests)
      .where(whereClause),

    db
      .select({
        day: sql<string>`to_char(${modelRequests.createdAt} AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')`,
        platformCnyMicro: sql<number>`coalesce(sum(${modelRequests.costMicroCny}) filter (where ${okCond} and ${modelRequests.providerScope} = 'platform'), 0)::float8`,
        platformUsdMicro: sql<number>`coalesce(sum(${modelRequests.costMicroUsd}) filter (where ${okCond} and ${modelRequests.providerScope} = 'platform'), 0)::float8`,
        personalCnyMicro: sql<number>`coalesce(sum(${modelRequests.costMicroCny}) filter (where ${okCond} and ${modelRequests.providerScope} = 'personal'), 0)::float8`,
        personalUsdMicro: sql<number>`coalesce(sum(${modelRequests.costMicroUsd}) filter (where ${okCond} and ${modelRequests.providerScope} = 'personal'), 0)::float8`,
        requestCount: count(),
        imageCount: sql<number>`coalesce(sum(${modelRequests.imageCount}) filter (where ${okCond}), 0)::int`,
      })
      .from(modelRequests)
      .where(whereClause)
      .groupBy(sql`to_char(${modelRequests.createdAt} AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')`)
      .orderBy(sql`to_char(${modelRequests.createdAt} AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') asc`),

    db
      .select({
        enterpriseId: modelRequests.enterpriseId,
        enterpriseName: enterprises.name,
        requestCount: count(),
        inputTokens: sql<number>`coalesce(sum(${modelRequests.inputTokens}) filter (where ${okCond}), 0)::float8`,
        outputTokens: sql<number>`coalesce(sum(${modelRequests.outputTokens}) filter (where ${okCond}), 0)::float8`,
        imageCount: sql<number>`coalesce(sum(${modelRequests.imageCount}) filter (where ${okCond}), 0)::int`,
        platformCnyMicro: sql<number>`coalesce(sum(${modelRequests.costMicroCny}) filter (where ${okCond} and ${modelRequests.providerScope} = 'platform'), 0)::float8`,
        platformUsdMicro: sql<number>`coalesce(sum(${modelRequests.costMicroUsd}) filter (where ${okCond} and ${modelRequests.providerScope} = 'platform'), 0)::float8`,
        personalCnyMicro: sql<number>`coalesce(sum(${modelRequests.costMicroCny}) filter (where ${okCond} and ${modelRequests.providerScope} = 'personal'), 0)::float8`,
        personalUsdMicro: sql<number>`coalesce(sum(${modelRequests.costMicroUsd}) filter (where ${okCond} and ${modelRequests.providerScope} = 'personal'), 0)::float8`,
      })
      .from(modelRequests)
      .innerJoin(enterprises, eq(modelRequests.enterpriseId, enterprises.id))
      .where(whereClause)
      .groupBy(modelRequests.enterpriseId, enterprises.name)
      .orderBy(sql`coalesce(sum(${modelRequests.costMicroCny}), 0) + coalesce(sum(${modelRequests.costMicroUsd}), 0) desc, count(*) desc`)
      .limit(50),

    filters.includeByUser
      ? db
          .select({
            userId: users.id,
            displayName: users.displayName,
            email: users.email,
            requestCount: count(),
            inputTokens: sql<number>`coalesce(sum(${modelRequests.inputTokens}) filter (where ${okCond}), 0)::float8`,
            outputTokens: sql<number>`coalesce(sum(${modelRequests.outputTokens}) filter (where ${okCond}), 0)::float8`,
            imageCount: sql<number>`coalesce(sum(${modelRequests.imageCount}) filter (where ${okCond}), 0)::int`,
            platformCnyMicro: sql<number>`coalesce(sum(${modelRequests.costMicroCny}) filter (where ${okCond} and ${modelRequests.providerScope} = 'platform'), 0)::float8`,
            platformUsdMicro: sql<number>`coalesce(sum(${modelRequests.costMicroUsd}) filter (where ${okCond} and ${modelRequests.providerScope} = 'platform'), 0)::float8`,
            personalCnyMicro: sql<number>`coalesce(sum(${modelRequests.costMicroCny}) filter (where ${okCond} and ${modelRequests.providerScope} = 'personal'), 0)::float8`,
            personalUsdMicro: sql<number>`coalesce(sum(${modelRequests.costMicroUsd}) filter (where ${okCond} and ${modelRequests.providerScope} = 'personal'), 0)::float8`,
          })
          .from(modelRequests)
          .innerJoin(users, eq(modelRequests.userId, users.id))
          .where(whereClause)
          .groupBy(users.id, users.displayName, users.email)
          .orderBy(sql`count(*) desc`)
          .limit(50)
      : Promise.resolve([]),

    db
      .select({
        vendor: modelRequests.vendor,
        model: modelRequests.model,
        requestKind: modelRequests.requestKind,
        providerScope: modelRequests.providerScope,
        requestCount: count(),
        inputTokens: sql<number>`coalesce(sum(${modelRequests.inputTokens}) filter (where ${okCond}), 0)::float8`,
        outputTokens: sql<number>`coalesce(sum(${modelRequests.outputTokens}) filter (where ${okCond}), 0)::float8`,
        cacheReadTokens: sql<number>`coalesce(sum(${modelRequests.cacheReadTokens}) filter (where ${okCond}), 0)::float8`,
        imageCount: sql<number>`coalesce(sum(${modelRequests.imageCount}) filter (where ${okCond}), 0)::int`,
        cnyMicro: sql<number>`coalesce(sum(${modelRequests.costMicroCny}) filter (where ${okCond}), 0)::float8`,
        usdMicro: sql<number>`coalesce(sum(${modelRequests.costMicroUsd}) filter (where ${okCond}), 0)::float8`,
        unpricedCount: sql<number>`count(*) filter (where ${okCond} and ${modelRequests.pricingSource} = 'unpriced')::int`,
      })
      .from(modelRequests)
      .where(whereClause)
      .groupBy(modelRequests.vendor, modelRequests.model, modelRequests.requestKind, modelRequests.providerScope)
      .orderBy(sql`count(*) desc`)
      .limit(80),

    db
      .select({
        requestKind: modelRequests.requestKind,
        requestCount: count(),
        inputTokens: sql<number>`coalesce(sum(${modelRequests.inputTokens}) filter (where ${okCond}), 0)::float8`,
        outputTokens: sql<number>`coalesce(sum(${modelRequests.outputTokens}) filter (where ${okCond}), 0)::float8`,
        imageCount: sql<number>`coalesce(sum(${modelRequests.imageCount}) filter (where ${okCond}), 0)::int`,
        cnyMicro: sql<number>`coalesce(sum(${modelRequests.costMicroCny}) filter (where ${okCond}), 0)::float8`,
        usdMicro: sql<number>`coalesce(sum(${modelRequests.costMicroUsd}) filter (where ${okCond}), 0)::float8`,
      })
      .from(modelRequests)
      .where(whereClause)
      .groupBy(modelRequests.requestKind),

    filters.includeByCampaign && filters.enterpriseId
      ? db
          .select({
            campaignId: campaigns.id,
            title: campaigns.title,
            status: campaigns.status,
            projectCode: campaigns.projectCode,
            channel: campaigns.channel,
            requestCount: count(),
            inputTokens: sql<number>`coalesce(sum(${modelRequests.inputTokens}) filter (where ${okCond}), 0)::float8`,
            outputTokens: sql<number>`coalesce(sum(${modelRequests.outputTokens}) filter (where ${okCond}), 0)::float8`,
            imageCount: sql<number>`coalesce(sum(${modelRequests.imageCount}) filter (where ${okCond}), 0)::int`,
            cnyMicro: sql<number>`coalesce(sum(${modelRequests.costMicroCny}) filter (where ${okCond}), 0)::float8`,
            usdMicro: sql<number>`coalesce(sum(${modelRequests.costMicroUsd}) filter (where ${okCond}), 0)::float8`,
          })
          .from(modelRequests)
          .innerJoin(campaigns, eq(modelRequests.campaignId, campaigns.id))
          .where(whereClause)
          .groupBy(campaigns.id, campaigns.title, campaigns.status, campaigns.projectCode, campaigns.channel)
          .orderBy(sql`coalesce(sum(${modelRequests.costMicroCny}), 0) + coalesce(sum(${modelRequests.costMicroUsd}), 0) desc, count(*) desc`)
          .limit(50)
      : Promise.resolve([]),

    db
      .select({
        id: modelRequests.id,
        createdAt: modelRequests.createdAt,
        enterpriseId: modelRequests.enterpriseId,
        enterpriseName: enterprises.name,
        userId: modelRequests.userId,
        userName: users.displayName,
        providerScope: modelRequests.providerScope,
        vendor: modelRequests.vendor,
        model: modelRequests.model,
        requestKind: modelRequests.requestKind,
        purpose: modelRequests.purpose,
        projectCode: modelRequests.projectCode,
        campaignId: modelRequests.campaignId,
        status: modelRequests.status,
        inputTokens: modelRequests.inputTokens,
        outputTokens: modelRequests.outputTokens,
        cacheReadTokens: modelRequests.cacheReadTokens,
        cacheWriteTokens: modelRequests.cacheWriteTokens,
        reasoningTokens: modelRequests.reasoningTokens,
        imageCount: modelRequests.imageCount,
        latencyMs: modelRequests.latencyMs,
        billingCurrency: modelRequests.billingCurrency,
        costMicroCny: modelRequests.costMicroCny,
        costMicroUsd: modelRequests.costMicroUsd,
        pricingSource: modelRequests.pricingSource,
      })
      .from(modelRequests)
      .innerJoin(enterprises, eq(modelRequests.enterpriseId, enterprises.id))
      .leftJoin(users, eq(modelRequests.userId, users.id))
      .where(whereClause)
      .orderBy(desc(modelRequests.createdAt))
      .limit(40),

    filters.budgetMode && filters.budgetMode !== 'none' && filters.budgetTargetId
      ? computeBudgetStatus(db, filters.budgetMode, filters.budgetTargetId)
      : Promise.resolve(null),
  ]);

  let leadsMap = new Map<string, number>();
  if (campaignAggRows.length > 0 && filters.enterpriseId) {
    const campIds = campaignAggRows.map((c) => c.campaignId);
    const leadRows = await db
      .select({ campaignId: campaignConversions.campaignId, total: count() })
      .from(campaignConversions)
      .where(
        and(
          eq(campaignConversions.enterpriseId, filters.enterpriseId),
          inArray(campaignConversions.campaignId, campIds),
        ),
      )
      .groupBy(campaignConversions.campaignId);
    leadsMap = new Map(leadRows.map((r) => [r.campaignId, Number(r.total)]));
  }

  const t = totalsRows[0];
  return {
    range: filters.range ?? '30d',
    periodStart: start ? start.toISOString() : null,
    periodEnd: end ? end.toISOString() : null,
    totals: {
      platformCnyMicro: Number(t?.platformCnyMicro ?? 0),
      platformUsdMicro: Number(t?.platformUsdMicro ?? 0),
      personalCnyMicro: Number(t?.personalCnyMicro ?? 0),
      personalUsdMicro: Number(t?.personalUsdMicro ?? 0),
      enterpriseCnyMicro: Number(t?.enterpriseCnyMicro ?? 0),
      enterpriseUsdMicro: Number(t?.enterpriseUsdMicro ?? 0),
      requestCount: Number(t?.requestCount ?? 0),
      succeededCount: Number(t?.succeededCount ?? 0),
      failedCount: Number(t?.failedCount ?? 0),
      inputTokens: Number(t?.inputTokens ?? 0),
      outputTokens: Number(t?.outputTokens ?? 0),
      cacheReadTokens: Number(t?.cacheReadTokens ?? 0),
      cacheWriteTokens: Number(t?.cacheWriteTokens ?? 0),
      reasoningTokens: Number(t?.reasoningTokens ?? 0),
      imageCount: Number(t?.imageCount ?? 0),
      unpricedCount: Number(t?.unpricedCount ?? 0),
    },
    dailyTrend: trendRows.map((r) => ({
      day: r.day,
      platformCnyMicro: Number(r.platformCnyMicro),
      platformUsdMicro: Number(r.platformUsdMicro),
      personalCnyMicro: Number(r.personalCnyMicro),
      personalUsdMicro: Number(r.personalUsdMicro),
      requestCount: Number(r.requestCount),
      imageCount: Number(r.imageCount),
    })),
    byEnterprise: entRows.map((r) => ({
      ...r,
      requestCount: Number(r.requestCount),
      inputTokens: Number(r.inputTokens),
      outputTokens: Number(r.outputTokens),
      imageCount: Number(r.imageCount),
      platformCnyMicro: Number(r.platformCnyMicro),
      platformUsdMicro: Number(r.platformUsdMicro),
      personalCnyMicro: Number(r.personalCnyMicro),
      personalUsdMicro: Number(r.personalUsdMicro),
    })),
    byUser: userRows.map((r) => ({
      ...r,
      requestCount: Number(r.requestCount),
      inputTokens: Number(r.inputTokens),
      outputTokens: Number(r.outputTokens),
      imageCount: Number(r.imageCount),
      platformCnyMicro: Number(r.platformCnyMicro),
      platformUsdMicro: Number(r.platformUsdMicro),
      personalCnyMicro: Number(r.personalCnyMicro),
      personalUsdMicro: Number(r.personalUsdMicro),
    })),
    byVendorModel: vendorModelRows.map((r) => ({
      ...r,
      requestCount: Number(r.requestCount),
      inputTokens: Number(r.inputTokens),
      outputTokens: Number(r.outputTokens),
      cacheReadTokens: Number(r.cacheReadTokens),
      imageCount: Number(r.imageCount),
      cnyMicro: Number(r.cnyMicro),
      usdMicro: Number(r.usdMicro),
      unpricedCount: Number(r.unpricedCount),
    })),
    byKind: kindRows.map((r) => ({
      ...r,
      requestCount: Number(r.requestCount),
      inputTokens: Number(r.inputTokens),
      outputTokens: Number(r.outputTokens),
      imageCount: Number(r.imageCount),
      cnyMicro: Number(r.cnyMicro),
      usdMicro: Number(r.usdMicro),
    })),
    byCampaign: campaignAggRows.map((r) => ({
      ...r,
      requestCount: Number(r.requestCount),
      inputTokens: Number(r.inputTokens),
      outputTokens: Number(r.outputTokens),
      imageCount: Number(r.imageCount),
      cnyMicro: Number(r.cnyMicro),
      usdMicro: Number(r.usdMicro),
      leadsCount: leadsMap.get(r.campaignId) ?? 0,
    })),
    recentRequests: recentRows.map((r) => ({
      ...r,
      createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
      costMicroCny: Number(r.costMicroCny),
      costMicroUsd: Number(r.costMicroUsd),
    })),
    budgetStatus,
  };
}

function csvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  // Prevent spreadsheet formula injection while preserving plain negative numbers.
  const safe = /^[=+\-@\t\r]/.test(raw) && !/^-\d+(\.\d+)?$/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export async function exportUsageCsv(db: AppDatabase, filters: UsageQueryFilters): Promise<string> {
  const conds = buildWhereConditions(filters);
  const whereClause = conds.length > 0 ? and(...conds) : undefined;
  const rows = await db
    .select({
      createdAt: modelRequests.createdAt,
      enterpriseName: enterprises.name,
      userEmail: users.email,
      providerScope: modelRequests.providerScope,
      vendor: modelRequests.vendor,
      model: modelRequests.model,
      requestKind: modelRequests.requestKind,
      purpose: modelRequests.purpose,
      projectCode: modelRequests.projectCode,
      campaignId: modelRequests.campaignId,
      status: modelRequests.status,
      inputTokens: modelRequests.inputTokens,
      cacheReadTokens: modelRequests.cacheReadTokens,
      cacheWriteTokens: modelRequests.cacheWriteTokens,
      reasoningTokens: modelRequests.reasoningTokens,
      outputTokens: modelRequests.outputTokens,
      imageCount: modelRequests.imageCount,
      latencyMs: modelRequests.latencyMs,
      billingCurrency: modelRequests.billingCurrency,
      costMicroCny: modelRequests.costMicroCny,
      costMicroUsd: modelRequests.costMicroUsd,
      pricingSource: modelRequests.pricingSource,
    })
    .from(modelRequests)
    .innerJoin(enterprises, eq(modelRequests.enterpriseId, enterprises.id))
    .leftJoin(users, eq(modelRequests.userId, users.id))
    .where(whereClause)
    .orderBy(desc(modelRequests.createdAt))
    .limit(5000);

  const header = [
    '时间',
    'AI公司',
    '用户邮箱',
    '模型来源',
    '厂商',
    '模型',
    '能力类型',
    '用途',
    '项目编号',
    '活动ID',
    '状态',
    '输入Token',
    '缓存命中Token',
    '缓存写入Token',
    '推理Token',
    '输出Token',
    '生图张数',
    '耗时ms',
    '币种',
    '人民币费用(元)',
    '美元费用(USD)',
    '定价来源',
  ];

  const lines = [header.map(csvCell).join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.createdAt instanceof Date ? r.createdAt.toISOString() : r.createdAt,
        r.enterpriseName,
        r.userEmail ?? '',
        r.providerScope,
        r.vendor,
        r.model,
        r.requestKind,
        r.purpose,
        r.projectCode ?? '',
        r.campaignId ?? '',
        r.status,
        r.inputTokens,
        r.cacheReadTokens,
        r.cacheWriteTokens,
        r.reasoningTokens,
        r.outputTokens,
        r.imageCount,
        r.latencyMs,
        r.billingCurrency ?? '',
        (Number(r.costMicroCny) / 1_000_000).toFixed(6),
        (Number(r.costMicroUsd) / 1_000_000).toFixed(6),
        r.pricingSource,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

/* --- Reference Price Catalog --- */

export async function listReferencePrices(db: AppDatabase) {
  return db
    .select()
    .from(modelReferencePrices)
    .orderBy(modelReferencePrices.vendor, modelReferencePrices.requestKind, modelReferencePrices.modelPattern);
}

export async function upsertReferencePrice(
  db: AppDatabase,
  input: {
    vendor: string;
    modelPattern: string;
    requestKind: 'chat' | 'image' | 'video' | 'audio';
    currency: ModelPricingCurrency;
    pricingJson: ModelPricing;
    note: string;
    adminId: string;
  },
) {
  const [row] = await db
    .insert(modelReferencePrices)
    .values({
      vendor: input.vendor.toLowerCase(),
      modelPattern: input.modelPattern.trim(),
      requestKind: input.requestKind,
      currency: input.currency,
      pricingJson: { ...input.pricingJson, currency: input.currency, source: 'official' },
      note: input.note,
      updatedById: input.adminId,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [
        modelReferencePrices.vendor,
        modelReferencePrices.modelPattern,
        modelReferencePrices.requestKind,
      ],
      set: {
        currency: input.currency,
        pricingJson: { ...input.pricingJson, currency: input.currency, source: 'official' },
        note: input.note,
        updatedById: input.adminId,
        updatedAt: new Date(),
      },
    })
    .returning();

  await appendAuditLog(db, {
    enterpriseId: null,
    scope: 'platform',
    actorType: 'admin',
    actorId: input.adminId,
    action: 'usage.reference_price_upserted',
    targetType: 'model_reference_price',
    targetId: row?.id ?? `${input.vendor}:${input.modelPattern}`,
    outcome: 'allowed',
    metadata: { vendor: input.vendor, modelPattern: input.modelPattern, currency: input.currency },
  });
  return row;
}

export async function deleteReferencePrice(db: AppDatabase, id: string, adminId: string) {
  const [deleted] = await db
    .delete(modelReferencePrices)
    .where(eq(modelReferencePrices.id, id))
    .returning();
  if (!deleted) {
    throw new DomainError('NOT_FOUND', '官方参考单价记录不存在', {
      operation: 'usage.reference_price.delete',
    });
  }
  await appendAuditLog(db, {
    enterpriseId: null,
    scope: 'platform',
    actorType: 'admin',
    actorId: adminId,
    action: 'usage.reference_price_deleted',
    targetType: 'model_reference_price',
    targetId: id,
    outcome: 'allowed',
    metadata: { vendor: deleted.vendor, modelPattern: deleted.modelPattern },
  });
  return { deletedId: id };
}

/* --- Spend Budgets --- */

export async function getAdminBudgets(db: AppDatabase) {
  const [budgetRows, userRows] = await Promise.all([
    db
      .select()
      .from(spendBudgets)
      .where(or(eq(spendBudgets.scopeType, 'platform_default'), eq(spendBudgets.scopeType, 'platform_user'))),
    db
      .select({ id: users.id, displayName: users.displayName, email: users.email, status: users.status })
      .from(users)
      .orderBy(users.createdAt),
  ]);

  const platformDefault = budgetRows.find((r) => r.scopeType === 'platform_default') ?? null;
  const userBudgetMap = new Map(
    budgetRows.filter((r) => r.scopeType === 'platform_user').map((r) => [r.targetKey, r]),
  );

  return {
    platformDefault,
    users: userRows.map((u) => ({
      ...u,
      budget: userBudgetMap.get(u.id) ?? null,
    })),
  };
}

export async function upsertAdminBudget(
  db: AppDatabase,
  input: {
    scopeType: 'platform_default' | 'platform_user';
    targetKey: string;
    monthlyCnyWarnMicro?: number | null;
    monthlyCnyCapMicro?: number | null;
    monthlyUsdWarnMicro?: number | null;
    monthlyUsdCapMicro?: number | null;
    blockOnCap: boolean;
    platformModelDisabled: boolean;
    adminId: string;
  },
) {
  const normalizedTarget = input.scopeType === 'platform_default' ? 'global' : input.targetKey;
  const [row] = await db
    .insert(spendBudgets)
    .values({
      scopeType: input.scopeType,
      targetKey: normalizedTarget,
      enterpriseApplyScope: 'platform_only',
      monthlyCnyWarnMicro: input.monthlyCnyWarnMicro ?? null,
      monthlyCnyCapMicro: input.monthlyCnyCapMicro ?? null,
      monthlyUsdWarnMicro: input.monthlyUsdWarnMicro ?? null,
      monthlyUsdCapMicro: input.monthlyUsdCapMicro ?? null,
      blockOnCap: input.blockOnCap,
      platformModelDisabled: input.scopeType === 'platform_user' ? input.platformModelDisabled : false,
      updatedById: input.adminId,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [spendBudgets.scopeType, spendBudgets.targetKey],
      set: {
        monthlyCnyWarnMicro: input.monthlyCnyWarnMicro ?? null,
        monthlyCnyCapMicro: input.monthlyCnyCapMicro ?? null,
        monthlyUsdWarnMicro: input.monthlyUsdWarnMicro ?? null,
        monthlyUsdCapMicro: input.monthlyUsdCapMicro ?? null,
        blockOnCap: input.blockOnCap,
        platformModelDisabled: input.scopeType === 'platform_user' ? input.platformModelDisabled : false,
        updatedById: input.adminId,
        updatedAt: new Date(),
      },
    })
    .returning();

  await appendAuditLog(db, {
    enterpriseId: null,
    scope: 'platform',
    actorType: 'admin',
    actorId: input.adminId,
    action: 'usage.platform_budget_updated',
    targetType: 'spend_budget',
    targetId: `${input.scopeType}:${normalizedTarget}`,
    outcome: 'allowed',
    metadata: {
      monthlyCnyCapMicro: input.monthlyCnyCapMicro ?? null,
      monthlyUsdCapMicro: input.monthlyUsdCapMicro ?? null,
      platformModelDisabled: input.platformModelDisabled,
      blockOnCap: input.blockOnCap,
    },
  });
  return row;
}

export async function getEnterpriseBudget(db: AppDatabase, enterpriseId: string) {
  const [budget] = await db
    .select()
    .from(spendBudgets)
    .where(and(eq(spendBudgets.scopeType, 'enterprise'), eq(spendBudgets.targetKey, enterpriseId)));
  const status = await computeBudgetStatus(db, 'enterprise', enterpriseId);
  return { budget: budget ?? null, status };
}

export async function upsertEnterpriseBudget(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    enterpriseApplyScope: EnterpriseBudgetApplyScope;
    monthlyCnyWarnMicro?: number | null;
    monthlyCnyCapMicro?: number | null;
    monthlyUsdWarnMicro?: number | null;
    monthlyUsdCapMicro?: number | null;
    blockOnCap: boolean;
    userId: string;
  },
) {
  const [row] = await db
    .insert(spendBudgets)
    .values({
      scopeType: 'enterprise',
      targetKey: input.enterpriseId,
      enterpriseApplyScope: input.enterpriseApplyScope,
      monthlyCnyWarnMicro: input.monthlyCnyWarnMicro ?? null,
      monthlyCnyCapMicro: input.monthlyCnyCapMicro ?? null,
      monthlyUsdWarnMicro: input.monthlyUsdWarnMicro ?? null,
      monthlyUsdCapMicro: input.monthlyUsdCapMicro ?? null,
      blockOnCap: input.blockOnCap,
      platformModelDisabled: false,
      updatedById: input.userId,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [spendBudgets.scopeType, spendBudgets.targetKey],
      set: {
        enterpriseApplyScope: input.enterpriseApplyScope,
        monthlyCnyWarnMicro: input.monthlyCnyWarnMicro ?? null,
        monthlyCnyCapMicro: input.monthlyCnyCapMicro ?? null,
        monthlyUsdWarnMicro: input.monthlyUsdWarnMicro ?? null,
        monthlyUsdCapMicro: input.monthlyUsdCapMicro ?? null,
        blockOnCap: input.blockOnCap,
        updatedById: input.userId,
        updatedAt: new Date(),
      },
    })
    .returning();

  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: input.userId,
    action: 'usage.enterprise_budget_updated',
    targetType: 'spend_budget',
    targetId: row?.id ?? input.enterpriseId,
    outcome: 'allowed',
    metadata: {
      enterpriseApplyScope: input.enterpriseApplyScope,
      monthlyCnyCapMicro: input.monthlyCnyCapMicro ?? null,
      monthlyUsdCapMicro: input.monthlyUsdCapMicro ?? null,
      blockOnCap: input.blockOnCap,
    },
  });

  const status = await computeBudgetStatus(db, 'enterprise', input.enterpriseId);
  return { budget: row, status };
}

/* --- Monthly Settlements & Dual-Track Reconciliation --- */

export async function listSettlements(db: AppDatabase) {
  return db
    .select()
    .from(billingSettlements)
    .orderBy(desc(billingSettlements.periodKey))
    .limit(24);
}

export async function generateOrRecalculateSettlement(
  db: AppDatabase,
  input: { periodKey: string; actorId: string; actorType?: 'admin' | 'system' },
) {
  const [existing] = await db
    .select()
    .from(billingSettlements)
    .where(eq(billingSettlements.periodKey, input.periodKey));
  if (existing && existing.status === 'locked') {
    throw new DomainError('CONFLICT', `${input.periodKey} 结算单已封账锁定，禁止重算或覆盖`, {
      operation: 'usage.settlement.generate',
    });
  }

  const win = getCalendarMonthWindow(new Date(), input.periodKey);
  const summary = await getUsageSummary(db, {
    range: 'month',
    customStart: win.start,
    customEnd: win.end,
    includeByUser: true,
  });

  // Roll up platform spend by vendor + currency for straightforward vendor bill reconciliation.
  const vendorTotals = new Map<string, { vendor: string; currency: ModelPricingCurrency; localCostMicro: number }>();
  for (const row of summary.byVendorModel) {
    if (row.providerScope !== 'platform') continue;
    if (row.cnyMicro > 0) {
      const k = `${row.vendor}:CNY`;
      const prev = vendorTotals.get(k) ?? { vendor: row.vendor, currency: 'CNY', localCostMicro: 0 };
      prev.localCostMicro += row.cnyMicro;
      vendorTotals.set(k, prev);
    }
    if (row.usdMicro > 0) {
      const k = `${row.vendor}:USD`;
      const prev = vendorTotals.get(k) ?? { vendor: row.vendor, currency: 'USD', localCostMicro: 0 };
      prev.localCostMicro += row.usdMicro;
      vendorTotals.set(k, prev);
    }
  }

  const prevRecons = new Map(
    (existing?.reconciliationsJson ?? []).map((item) => [`${item.vendor}:${item.currency}`, item]),
  );
  const nextRecons: SettlementReconciliationItem[] = [];
  for (const item of vendorTotals.values()) {
    const prev = prevRecons.get(`${item.vendor}:${item.currency}`);
    const official = prev?.officialCostMicro ?? 0;
    nextRecons.push({
      vendor: item.vendor,
      currency: item.currency,
      localCostMicro: item.localCostMicro,
      officialCostMicro: official,
      diffMicro: prev ? official - item.localCostMicro : 0,
      note: prev?.note ?? '',
      source: prev?.source ?? 'manual',
      updatedById: prev?.updatedById ?? input.actorId,
      updatedAt: prev?.updatedAt ?? new Date().toISOString(),
    });
    prevRecons.delete(`${item.vendor}:${item.currency}`);
  }
  for (const leftover of prevRecons.values()) {
    nextRecons.push(leftover);
  }

  const compactSummary = {
    totals: summary.totals,
    byEnterprise: summary.byEnterprise,
    byUser: summary.byUser,
    byVendorModel: summary.byVendorModel,
    byKind: summary.byKind,
  };

  const [saved] = await db
    .insert(billingSettlements)
    .values({
      periodKey: input.periodKey,
      periodStart: win.start,
      periodEnd: win.end,
      status: 'draft',
      summaryJson: compactSummary,
      reconciliationsJson: nextRecons,
      generatedById: input.actorId,
      generatedAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [billingSettlements.periodKey],
      set: {
        summaryJson: compactSummary,
        reconciliationsJson: nextRecons,
        generatedById: input.actorId,
        generatedAt: new Date(),
        updatedAt: new Date(),
      },
    })
    .returning();

  if (input.actorType !== 'system') {
    await appendAuditLog(db, {
      enterpriseId: null,
      scope: 'platform',
      actorType: 'admin',
      actorId: input.actorId,
      action: 'usage.settlement_generated',
      targetType: 'billing_settlement',
      targetId: saved?.id ?? input.periodKey,
      outcome: 'allowed',
      metadata: {
        periodKey: input.periodKey,
        platformCnyMicro: summary.totals.platformCnyMicro,
        platformUsdMicro: summary.totals.platformUsdMicro,
      },
    });
  }
  return saved;
}

export async function upsertSettlementReconciliation(
  db: AppDatabase,
  input: {
    periodKey: string;
    vendor: string;
    currency: ModelPricingCurrency;
    officialCostMicro: number;
    note: string;
    source: 'manual' | 'balance_api';
    adminId: string;
  },
) {
  const [existing] = await db
    .select()
    .from(billingSettlements)
    .where(eq(billingSettlements.periodKey, input.periodKey));
  if (!existing) {
    throw new DomainError('NOT_FOUND', `未找到 ${input.periodKey} 结算单，请先生成`, {
      operation: 'usage.settlement.reconcile',
    });
  }
  if (existing.status === 'locked') {
    throw new DomainError('CONFLICT', `${input.periodKey} 结算单已封账锁定，禁止修改对账记录`, {
      operation: 'usage.settlement.reconcile',
    });
  }

  const vendorKey = input.vendor.trim().toLowerCase();
  const recons = [...(existing.reconciliationsJson ?? [])];
  const idx = recons.findIndex((r) => r.vendor === vendorKey && r.currency === input.currency);
  const localCostMicro = idx >= 0 ? recons[idx]!.localCostMicro : 0;
  const updatedItem: SettlementReconciliationItem = {
    vendor: vendorKey,
    currency: input.currency,
    localCostMicro,
    officialCostMicro: input.officialCostMicro,
    diffMicro: input.officialCostMicro - localCostMicro,
    note: input.note,
    source: input.source,
    updatedById: input.adminId,
    updatedAt: new Date().toISOString(),
  };
  if (idx >= 0) recons[idx] = updatedItem;
  else recons.push(updatedItem);

  const [saved] = await db
    .update(billingSettlements)
    .set({ reconciliationsJson: recons, updatedAt: new Date() })
    .where(eq(billingSettlements.id, existing.id))
    .returning();

  await appendAuditLog(db, {
    enterpriseId: null,
    scope: 'platform',
    actorType: 'admin',
    actorId: input.adminId,
    action: 'usage.settlement_reconciled',
    targetType: 'billing_settlement',
    targetId: existing.id,
    outcome: 'allowed',
    metadata: {
      periodKey: input.periodKey,
      vendor: vendorKey,
      currency: input.currency,
      officialCostMicro: input.officialCostMicro,
      diffMicro: updatedItem.diffMicro,
    },
  });
  return saved;
}

export async function lockSettlement(db: AppDatabase, periodKey: string, adminId: string) {
  const [existing] = await db
    .select()
    .from(billingSettlements)
    .where(eq(billingSettlements.periodKey, periodKey));
  if (!existing) {
    throw new DomainError('NOT_FOUND', `未找到 ${periodKey} 结算单`, {
      operation: 'usage.settlement.lock',
    });
  }
  if (existing.status === 'locked') {
    return existing;
  }
  const [locked] = await db
    .update(billingSettlements)
    .set({ status: 'locked', lockedById: adminId, lockedAt: new Date(), updatedAt: new Date() })
    .where(eq(billingSettlements.id, existing.id))
    .returning();

  await appendAuditLog(db, {
    enterpriseId: null,
    scope: 'platform',
    actorType: 'admin',
    actorId: adminId,
    action: 'usage.settlement_locked',
    targetType: 'billing_settlement',
    targetId: existing.id,
    outcome: 'allowed',
    metadata: { periodKey },
  });
  return locked;
}

/**
 * Idempotently generates last month's draft settlement once the calendar crosses into a new month.
 */
export async function ensurePreviousMonthSettlement(db: AppDatabase, now: Date = new Date()) {
  const prevKey = getPreviousMonthPeriodKey(now);
  const [existing] = await db
    .select({ id: billingSettlements.id })
    .from(billingSettlements)
    .where(eq(billingSettlements.periodKey, prevKey));
  if (existing) return null;
  return generateOrRecalculateSettlement(db, {
    periodKey: prevKey,
    actorId: 'system-worker',
    actorType: 'system',
  });
}

/* --- Vendor Balance Snapshots --- */

const BALANCE_API_VENDORS = new Set(['deepseek', 'kimi', 'synthetic_mock']);

export async function listBalanceOverview(db: AppDatabase) {
  const [providers, snapshots] = await Promise.all([
    db
      .select({
        id: modelProviders.id,
        name: modelProviders.name,
        vendor: modelProviders.vendor,
        providerKind: modelProviders.providerKind,
        defaultModel: modelProviders.defaultModel,
        enabled: modelProviders.enabled,
      })
      .from(modelProviders)
      .where(eq(modelProviders.scope, 'platform'))
      .orderBy(desc(modelProviders.isDefault), desc(modelProviders.createdAt)),
    db
      .select()
      .from(vendorBalanceSnapshots)
      .orderBy(desc(vendorBalanceSnapshots.fetchedAt))
      .limit(120),
  ]);

  const byProvider = new Map<string, typeof snapshots>();
  for (const snap of snapshots) {
    const arr = byProvider.get(snap.providerId) ?? [];
    arr.push(snap);
    byProvider.set(snap.providerId, arr);
  }

  return providers.map((p) => {
    const list = byProvider.get(p.id) ?? [];
    const latest = list[0] ?? null;
    const previous = list[1] ?? null;
    const deltaMicro =
      latest && previous && latest.currency === previous.currency
        ? latest.totalBalanceMicro - previous.totalBalanceMicro
        : null;
    return {
      providerId: p.id,
      name: p.name,
      vendor: p.vendor,
      defaultModel: p.defaultModel,
      enabled: p.enabled,
      supportsBalanceApi:
        BALANCE_API_VENDORS.has(p.vendor) || p.providerKind === 'synthetic_mock',
      latestSnapshot: latest,
      previousSnapshot: previous,
      deltaMicro,
    };
  });
}

export type { ModelRequestKind };
