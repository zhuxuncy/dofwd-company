import {
  calculateUsageCost,
  DomainError,
  getCalendarMonthWindow,
  matchReferencePrice,
  type ModelPricing,
  type ModelPricingCurrency,
  type ModelRequestKind,
  type ReferencePriceRule,
} from '@dofwd-company/contracts';
import {
  billingSettlements,
  modelRequests,
  pricingChangeAlerts,
  pricingRepriceBatches,
  pricingWatchSources,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { appendAuditLog } from './control-service.js';
import {
  buildPricingDiffSummary,
  isSafePublicPricingUrl,
  normalizePricingHtmlToText,
  sha256Text,
} from './pricing-watch-rules.js';
import { generateOrRecalculateSettlement, upsertReferencePrice } from './usage.js';

export interface RepriceInput {
  vendor: string;
  modelPattern: string;
  requestKind: 'chat' | 'image' | 'video' | 'audio';
  currency: ModelPricingCurrency;
  pricingJson: ModelPricing;
  effectiveFrom: Date;
  effectiveUntil?: Date | null;
}

export interface RepricePreviewItem {
  id: string;
  createdAt: string;
  model: string;
  requestKind: string;
  periodKey: string;
  isLocked: boolean;
  oldCurrency: string | null;
  oldCostMicro: number;
  newCostMicro: number;
  deltaMicro: number;
}

export interface RepricePreviewResult {
  vendor: string;
  modelPattern: string;
  requestKind: string;
  currency: ModelPricingCurrency;
  effectiveFrom: string;
  effectiveUntil: string | null;
  affectedUnclosedCount: number;
  unclosedOldMicro: number;
  unclosedNewMicro: number;
  unclosedDeltaMicro: number;
  affectedPeriods: string[];
  lockedPeriodCount: number;
  lockedOldMicro: number;
  lockedNewMicro: number;
  lockedDeltaMicro: number;
  lockedPeriods: string[];
  sampleChanges: RepricePreviewItem[];
}

export async function listPricingWatchState(db: AppDatabase) {
  const [sources, alerts, repriceBatches] = await Promise.all([
    db.select().from(pricingWatchSources).orderBy(pricingWatchSources.vendor, pricingWatchSources.createdAt),
    db.select().from(pricingChangeAlerts).orderBy(desc(pricingChangeAlerts.detectedAt)).limit(50),
    db.select().from(pricingRepriceBatches).orderBy(desc(pricingRepriceBatches.createdAt)).limit(30),
  ]);
  return { sources, alerts, repriceBatches };
}

export async function updatePricingWatchSource(
  db: AppDatabase,
  input: {
    id: string;
    enabled?: boolean;
    pricingUrl?: string;
    checkIntervalHours?: number;
    adminId: string;
  },
) {
  if (input.pricingUrl !== undefined && !isSafePublicPricingUrl(input.pricingUrl)) {
    throw new DomainError('VALIDATION_ERROR', '官方定价页 URL 必须是安全的公网 https:// 地址（禁止内网或本机地址）', {
      operation: 'pricing_watch.update',
      field: 'pricingUrl',
    });
  }
  const patch: Partial<typeof pricingWatchSources.$inferInsert> = { updatedAt: new Date() };
  if (input.enabled !== undefined) patch.enabled = input.enabled;
  if (input.pricingUrl !== undefined) patch.pricingUrl = input.pricingUrl.trim();
  if (input.checkIntervalHours !== undefined) patch.checkIntervalHours = input.checkIntervalHours;

  const [updated] = await db
    .update(pricingWatchSources)
    .set(patch)
    .where(eq(pricingWatchSources.id, input.id))
    .returning();
  if (!updated) {
    throw new DomainError('NOT_FOUND', '监控源不存在', { operation: 'pricing_watch.update' });
  }
  await appendAuditLog(db, {
    enterpriseId: null,
    scope: 'platform',
    actorType: 'admin',
    actorId: input.adminId,
    action: 'usage.pricing_watch_updated',
    targetType: 'pricing_watch_source',
    targetId: updated.id,
    outcome: 'allowed',
    metadata: { enabled: updated.enabled, pricingUrl: updated.pricingUrl },
  });
  return updated;
}

async function defaultFetchPage(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: {
      'user-agent': 'dofwd-company-pricing-watcher/1.0',
      accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const text = await res.text();
  return text.slice(0, 1_500_000);
}

export async function checkPricingWatchSource(
  db: AppDatabase,
  sourceId: string,
  options: {
    fetcher?: (url: string) => Promise<string>;
    allowUnsafeUrlForTest?: boolean;
    actorId?: string;
  } = {},
) {
  const [source] = await db
    .select()
    .from(pricingWatchSources)
    .where(eq(pricingWatchSources.id, sourceId));
  if (!source) {
    throw new DomainError('NOT_FOUND', '定价监控源不存在', { operation: 'pricing_watch.check' });
  }

  if (!options.allowUnsafeUrlForTest && !isSafePublicPricingUrl(source.pricingUrl)) {
    const [errored] = await db
      .update(pricingWatchSources)
      .set({
        lastCheckedAt: new Date(),
        lastStatus: 'error',
        lastError: 'URL 未通过公网安全校验（拒绝内网/非 HTTPS 地址）',
        updatedAt: new Date(),
      })
      .where(eq(pricingWatchSources.id, source.id))
      .returning();
    return { status: 'error' as const, source: errored, alert: null };
  }

  try {
    const fetcher = options.fetcher ?? defaultFetchPage;
    const rawHtml = await fetcher(source.pricingUrl);
    const normalized = normalizePricingHtmlToText(rawHtml);
    const newHash = sha256Text(normalized);
    const excerpt = normalized.slice(0, 20_000);
    const now = new Date();

    // First successful fetch silently establishes the baseline hash without raising an alert.
    if (!source.lastContentHash) {
      const [updated] = await db
        .update(pricingWatchSources)
        .set({
          lastCheckedAt: now,
          lastStatus: 'ok',
          lastError: null,
          lastContentHash: newHash,
          lastExcerpt: excerpt,
          updatedAt: now,
        })
        .where(eq(pricingWatchSources.id, source.id))
        .returning();
      return { status: 'baseline' as const, source: updated, alert: null };
    }

    if (source.lastContentHash === newHash) {
      const [updated] = await db
        .update(pricingWatchSources)
        .set({
          lastCheckedAt: now,
          lastStatus: 'ok',
          lastError: null,
          updatedAt: now,
        })
        .where(eq(pricingWatchSources.id, source.id))
        .returning();
      return { status: 'unchanged' as const, source: updated, alert: null };
    }

    const diffSummary = buildPricingDiffSummary(source.lastExcerpt ?? '', normalized);
    const [updated] = await db
      .update(pricingWatchSources)
      .set({
        lastCheckedAt: now,
        lastStatus: 'changed',
        lastError: null,
        lastContentHash: newHash,
        lastExcerpt: excerpt,
        updatedAt: now,
      })
      .where(eq(pricingWatchSources.id, source.id))
      .returning();

    const [alert] = await db
      .insert(pricingChangeAlerts)
      .values({
        sourceId: source.id,
        vendor: source.vendor,
        previousHash: source.lastContentHash,
        newHash,
        diffSummary,
        excerptSnippet: normalized.slice(0, 4000),
        status: 'pending',
        detectedAt: now,
      })
      .onConflictDoNothing({
        target: [pricingChangeAlerts.sourceId, pricingChangeAlerts.newHash],
      })
      .returning();

    return { status: 'changed' as const, source: updated, alert: alert ?? null };
  } catch (error) {
    // Preserve previous baseline hash/excerpt on transient fetch failures.
    const [errored] = await db
      .update(pricingWatchSources)
      .set({
        lastCheckedAt: new Date(),
        lastStatus: 'error',
        lastError: error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300),
        updatedAt: new Date(),
      })
      .where(eq(pricingWatchSources.id, source.id))
      .returning();
    return { status: 'error' as const, source: errored, alert: null };
  }
}

export async function runDuePricingWatches(
  db: AppDatabase,
  options: { forceAll?: boolean; sourceId?: string; fetcher?: (url: string) => Promise<string> } = {},
) {
  if (options.sourceId) {
    const single = await checkPricingWatchSource(db, options.sourceId, { fetcher: options.fetcher });
    return { checkedCount: 1, changedCount: single.status === 'changed' ? 1 : 0, results: [single] };
  }

  const allSources = await db.select().from(pricingWatchSources);
  const nowMs = Date.now();
  const targets = allSources.filter((s) => {
    if (!s.enabled) return false;
    if (options.forceAll) return true;
    if (!s.lastCheckedAt) return true;
    return nowMs - new Date(s.lastCheckedAt).getTime() >= s.checkIntervalHours * 3_600_000;
  });

  const results = [];
  let changedCount = 0;
  for (const s of targets) {
    const res = await checkPricingWatchSource(db, s.id, { fetcher: options.fetcher });
    if (res.status === 'changed') changedCount += 1;
    results.push(res);
  }
  return { checkedCount: targets.length, changedCount, results };
}

export async function dismissPricingAlert(
  db: AppDatabase,
  input: { alertId: string; note: string; adminId: string },
) {
  const [updated] = await db
    .update(pricingChangeAlerts)
    .set({
      status: 'dismissed',
      resolvedById: input.adminId,
      resolvedAt: new Date(),
      resolutionNote: input.note,
    })
    .where(eq(pricingChangeAlerts.id, input.alertId))
    .returning();
  if (!updated) {
    throw new DomainError('NOT_FOUND', '调价预警不存在', { operation: 'pricing_watch.dismiss' });
  }
  await appendAuditLog(db, {
    enterpriseId: null,
    scope: 'platform',
    actorType: 'admin',
    actorId: input.adminId,
    action: 'usage.pricing_alert_dismissed',
    targetType: 'pricing_change_alert',
    targetId: input.alertId,
    outcome: 'allowed',
    metadata: { vendor: updated.vendor, note: input.note },
  });
  return updated;
}

async function computeRepriceMatches(db: AppDatabase, input: RepriceInput) {
  const conds = [
    eq(modelRequests.status, 'succeeded'),
    eq(modelRequests.vendor, input.vendor.toLowerCase()),
    inArray(modelRequests.pricingSource, ['reference', 'unpriced']),
    gte(modelRequests.createdAt, input.effectiveFrom),
  ];
  if (input.effectiveUntil) {
    conds.push(lt(modelRequests.createdAt, input.effectiveUntil));
  }

  const [rows, lockedRows] = await Promise.all([
    db.select().from(modelRequests).where(and(...conds)),
    db
      .select({ periodKey: billingSettlements.periodKey })
      .from(billingSettlements)
      .where(eq(billingSettlements.status, 'locked')),
  ]);

  const lockedSet = new Set(lockedRows.map((r) => r.periodKey));
  const syntheticRule: ReferencePriceRule = {
    vendor: input.vendor.toLowerCase(),
    modelPattern: input.modelPattern.trim(),
    requestKind: input.requestKind,
    currency: input.currency,
    pricingJson: { ...input.pricingJson, currency: input.currency, source: 'official' },
  };

  const matched: Array<{
    row: typeof modelRequests.$inferSelect;
    periodKey: string;
    isLocked: boolean;
    oldCostMicro: number;
    newCostMicro: number;
    newCostCny: number;
    newCostUsd: number;
    deltaMicro: number;
  }> = [];

  for (const row of rows) {
    const kind = (row.requestKind || 'chat') as ModelRequestKind;
    const hit = matchReferencePrice(row.vendor, row.model, kind, [syntheticRule]);
    if (!hit) continue;

    const cost = calculateUsageCost(
      {
        requestKind: kind,
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        cacheReadTokens: row.cacheReadTokens,
        cacheWriteTokens: row.cacheWriteTokens,
        imageCount: row.imageCount,
        mediaDurationSec: row.mediaDurationSec,
        audioChars: row.audioChars,
      },
      {
        billingCurrency: input.currency,
        pricingSource: 'reference',
        pricingSnapshot: syntheticRule.pricingJson,
      },
    );

    const periodKey = getCalendarMonthWindow(new Date(row.createdAt)).periodKey;
    const isLocked = lockedSet.has(periodKey);
    const oldCostMicro =
      input.currency === 'CNY' ? Number(row.costMicroCny) : Number(row.costMicroUsd);
    const newCostMicro =
      input.currency === 'CNY' ? cost.costMicroCny : cost.costMicroUsd;

    matched.push({
      row,
      periodKey,
      isLocked,
      oldCostMicro,
      newCostMicro,
      newCostCny: cost.costMicroCny,
      newCostUsd: cost.costMicroUsd,
      deltaMicro: newCostMicro - oldCostMicro,
    });
  }

  return matched;
}

export async function previewRepriceWindow(
  db: AppDatabase,
  input: RepriceInput,
): Promise<RepricePreviewResult> {
  const matched = await computeRepriceMatches(db, input);

  let affectedUnclosedCount = 0;
  let unclosedOldMicro = 0;
  let unclosedNewMicro = 0;
  let lockedPeriodCount = 0;
  let lockedOldMicro = 0;
  let lockedNewMicro = 0;
  const affectedPeriodSet = new Set<string>();
  const lockedPeriodSet = new Set<string>();

  for (const m of matched) {
    if (m.isLocked) {
      lockedPeriodCount += 1;
      lockedOldMicro += m.oldCostMicro;
      lockedNewMicro += m.newCostMicro;
      lockedPeriodSet.add(m.periodKey);
    } else {
      affectedUnclosedCount += 1;
      unclosedOldMicro += m.oldCostMicro;
      unclosedNewMicro += m.newCostMicro;
      affectedPeriodSet.add(m.periodKey);
    }
  }

  return {
    vendor: input.vendor.toLowerCase(),
    modelPattern: input.modelPattern.trim(),
    requestKind: input.requestKind,
    currency: input.currency,
    effectiveFrom: input.effectiveFrom.toISOString(),
    effectiveUntil: input.effectiveUntil ? input.effectiveUntil.toISOString() : null,
    affectedUnclosedCount,
    unclosedOldMicro,
    unclosedNewMicro,
    unclosedDeltaMicro: unclosedNewMicro - unclosedOldMicro,
    affectedPeriods: [...affectedPeriodSet].sort(),
    lockedPeriodCount,
    lockedOldMicro,
    lockedNewMicro,
    lockedDeltaMicro: lockedNewMicro - lockedOldMicro,
    lockedPeriods: [...lockedPeriodSet].sort(),
    sampleChanges: matched.slice(0, 10).map((m) => ({
      id: m.row.id,
      createdAt: m.row.createdAt instanceof Date ? m.row.createdAt.toISOString() : String(m.row.createdAt),
      model: m.row.model,
      requestKind: m.row.requestKind,
      periodKey: m.periodKey,
      isLocked: m.isLocked,
      oldCurrency: m.row.billingCurrency,
      oldCostMicro: m.oldCostMicro,
      newCostMicro: m.newCostMicro,
      deltaMicro: m.deltaMicro,
    })),
  };
}

/**
 * Applies an official price change retrospectively from `effectiveFrom`:
 * - Updates reference catalog when `applyReferenceUpdate` is true.
 * - Reprices ONLY unclosed `reference`/`unpriced` rows (NEVER touches `custom` or `free_mock`).
 * - Refreshes existing draft settlements for affected unclosed periods.
 * - Records cross-period adjustment delta into the current open settlement for any locked periods.
 */
export async function applyPriceChangeAndReprice(
  db: AppDatabase,
  input: RepriceInput & {
    applyReferenceUpdate: boolean;
    alertId?: string | null;
    note: string;
    adminId: string;
  },
) {
  if (input.applyReferenceUpdate) {
    await upsertReferencePrice(db, {
      vendor: input.vendor,
      modelPattern: input.modelPattern,
      requestKind: input.requestKind,
      currency: input.currency,
      pricingJson: input.pricingJson,
      note: input.note || `按生效时间 ${input.effectiveFrom.toISOString().slice(0, 10)} 调价更新`,
      adminId: input.adminId,
    });
  }

  const matched = await computeRepriceMatches(db, input);
  const nowIso = new Date().toISOString();

  let affectedUnclosedCount = 0;
  let unclosedDeltaMicro = 0;
  let lockedPeriodCount = 0;
  let lockedDeltaMicro = 0;
  const affectedUnclosedPeriods = new Set<string>();

  for (const m of matched) {
    if (m.isLocked) {
      lockedPeriodCount += 1;
      lockedDeltaMicro += m.deltaMicro;
      continue;
    }

    affectedUnclosedCount += 1;
    unclosedDeltaMicro += m.deltaMicro;
    affectedUnclosedPeriods.add(m.periodKey);

    await db
      .update(modelRequests)
      .set({
        billingCurrency: input.currency,
        costMicroCny: m.newCostCny,
        costMicroUsd: m.newCostUsd,
        pricingSource: 'reference',
        pricingSnapshotJson: {
          ...input.pricingJson,
          currency: input.currency,
          source: 'official',
          repricedAt: nowIso,
          previousCostMicroCny: Number(m.row.costMicroCny),
          previousCostMicroUsd: Number(m.row.costMicroUsd),
        } as unknown as ModelPricing,
      })
      .where(eq(modelRequests.id, m.row.id));
  }

  // Refresh existing draft settlements for affected unclosed periods.
  const refreshedPeriods: string[] = [];
  if (affectedUnclosedPeriods.size > 0) {
    const existingDrafts = await db
      .select({ periodKey: billingSettlements.periodKey })
      .from(billingSettlements)
      .where(
        and(
          eq(billingSettlements.status, 'draft'),
          inArray(billingSettlements.periodKey, [...affectedUnclosedPeriods]),
        ),
      );
    for (const draft of existingDrafts) {
      await generateOrRecalculateSettlement(db, {
        periodKey: draft.periodKey,
        actorId: input.adminId,
        actorType: 'admin',
      });
      refreshedPeriods.push(draft.periodKey);
    }
  }

  // Record cross-period adjustment for locked historical months into the current open settlement.
  if (lockedDeltaMicro !== 0) {
    const currentKey = getCalendarMonthWindow(new Date()).periodKey;
    const [curSet] = await db
      .select()
      .from(billingSettlements)
      .where(eq(billingSettlements.periodKey, currentKey));
    let targetSettlement = curSet;
    if (!targetSettlement) {
      targetSettlement = await generateOrRecalculateSettlement(db, {
        periodKey: currentKey,
        actorId: input.adminId,
        actorType: 'admin',
      });
    }
    if (targetSettlement && targetSettlement.status === 'draft') {
      const recons = [...(targetSettlement.reconciliationsJson ?? [])];
      const vendorKey = `${input.vendor.toLowerCase()}:reprice`;
      const existingIdx = recons.findIndex((r) => r.vendor === vendorKey && r.currency === input.currency);
      const prevAdj = existingIdx >= 0 ? recons[existingIdx]!.officialCostMicro : 0;
      const nextAdj = prevAdj + lockedDeltaMicro;
      const noteText = `跨期调价补差（${input.modelPattern} · 自 ${input.effectiveFrom.toISOString().slice(0, 10)} 生效，涉及已封账 ${lockedPeriodCount} 笔）`;
      const item = {
        vendor: vendorKey,
        currency: input.currency,
        localCostMicro: 0,
        officialCostMicro: nextAdj,
        diffMicro: nextAdj,
        note: noteText,
        source: 'manual' as const,
        updatedById: input.adminId,
        updatedAt: nowIso,
      };
      if (existingIdx >= 0) recons[existingIdx] = item;
      else recons.push(item);

      await db
        .update(billingSettlements)
        .set({ reconciliationsJson: recons, updatedAt: new Date() })
        .where(eq(billingSettlements.id, targetSettlement.id));
      if (!refreshedPeriods.includes(currentKey)) refreshedPeriods.push(currentKey);
    }
  }

  const [batch] = await db
    .insert(pricingRepriceBatches)
    .values({
      vendor: input.vendor.toLowerCase(),
      modelPattern: input.modelPattern.trim(),
      requestKind: input.requestKind,
      effectiveFrom: input.effectiveFrom,
      effectiveUntil: input.effectiveUntil ?? null,
      currency: input.currency,
      newPricingJson: { ...input.pricingJson, currency: input.currency, source: 'official' },
      affectedUnclosedCount,
      unclosedDeltaMicro,
      lockedPeriodCount,
      lockedDeltaMicro,
      refreshedPeriodsJson: refreshedPeriods,
      alertId: input.alertId ?? null,
      note: input.note,
      createdById: input.adminId,
    })
    .returning();

  if (input.alertId) {
    await db
      .update(pricingChangeAlerts)
      .set({
        status: 'applied',
        resolvedById: input.adminId,
        resolvedAt: new Date(),
        resolutionNote: input.note || `已按 ${input.effectiveFrom.toISOString().slice(0, 10)} 生效并修复 ${affectedUnclosedCount} 笔未封账流水`,
      })
      .where(eq(pricingChangeAlerts.id, input.alertId));
  }

  await appendAuditLog(db, {
    enterpriseId: null,
    scope: 'platform',
    actorType: 'admin',
    actorId: input.adminId,
    action: 'usage.pricing_repriced',
    targetType: 'pricing_reprice_batch',
    targetId: batch?.id ?? input.vendor,
    outcome: 'allowed',
    metadata: {
      vendor: input.vendor,
      modelPattern: input.modelPattern,
      effectiveFrom: input.effectiveFrom.toISOString(),
      affectedUnclosedCount,
      unclosedDeltaMicro,
      lockedPeriodCount,
      lockedDeltaMicro,
    },
  });

  // Unused sql import guard (kept minimal via explicit usage if needed later).
  void sql;

  return { batch, affectedUnclosedCount, unclosedDeltaMicro, lockedPeriodCount, lockedDeltaMicro, refreshedPeriods };
}
