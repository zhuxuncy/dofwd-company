import type {
  ModelPricingCurrency,
  ModelProviderKind,
  ModelRequestKind,
  PricingSource,
} from './domains.js';
import type { ModelPricing } from './models.js';

export interface ReferencePriceRule {
  vendor: string;
  modelPattern: string;
  requestKind: string;
  currency: ModelPricingCurrency;
  pricingJson: ModelPricing;
}

export interface UsageMetricsInput {
  requestKind: ModelRequestKind;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  imageCount?: number;
  mediaDurationSec?: number;
  audioChars?: number;
}

export interface ResolvedPricingResult {
  billingCurrency: ModelPricingCurrency | null;
  pricingSource: PricingSource;
  pricingSnapshot: ModelPricing | null;
}

export interface CalculatedCostResult {
  billingCurrency: ModelPricingCurrency | null;
  costMicroCny: number;
  costMicroUsd: number;
  pricingSource: PricingSource;
  pricingSnapshot: ModelPricing | null;
}

function normalizePriceKind(kind: ModelRequestKind): 'chat' | 'image' | 'video' | 'audio' {
  if (kind === 'image' || kind === 'video' || kind === 'audio') return kind;
  return 'chat';
}

function isPricingValidForKind(pricing: ModelPricing | null | undefined, kind: ModelRequestKind): pricing is ModelPricing {
  if (!pricing || (pricing.currency !== 'CNY' && pricing.currency !== 'USD')) return false;
  const priceKind = normalizePriceKind(kind);
  if (priceKind === 'image') {
    return typeof pricing.perImage === 'number' && Number.isFinite(pricing.perImage) && pricing.perImage >= 0;
  }
  if (priceKind === 'video') {
    return typeof pricing.perSecond === 'number' && Number.isFinite(pricing.perSecond) && pricing.perSecond >= 0;
  }
  if (priceKind === 'audio') {
    const hasChars =
      typeof pricing.perThousandChars === 'number' && Number.isFinite(pricing.perThousandChars) && pricing.perThousandChars >= 0;
    const hasSec = typeof pricing.perSecond === 'number' && Number.isFinite(pricing.perSecond) && pricing.perSecond >= 0;
    return hasChars || hasSec;
  }
  return (
    typeof pricing.inputPerMillion === 'number' &&
    Number.isFinite(pricing.inputPerMillion) &&
    pricing.inputPerMillion >= 0 &&
    typeof pricing.outputPerMillion === 'number' &&
    Number.isFinite(pricing.outputPerMillion) &&
    pricing.outputPerMillion >= 0
  );
}

function matchesWildcardPattern(pattern: string, model: string): { matched: boolean; score: number } {
  const lowerPattern = pattern.trim().toLowerCase();
  const lowerModel = model.trim().toLowerCase();
  if (!lowerPattern || !lowerModel) return { matched: false, score: -1 };
  if (lowerPattern === lowerModel) return { matched: true, score: 100_000 + lowerPattern.length };
  if (!lowerPattern.includes('*')) return { matched: false, score: -1 };

  const escaped = lowerPattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  const regex = new RegExp(`^${escaped}$`);
  if (!regex.test(lowerModel)) return { matched: false, score: -1 };
  const literalLength = lowerPattern.replace(/\*/g, '').length;
  return { matched: true, score: literalLength };
}

/**
 * Matches a model ID against the editable official reference price catalog.
 * Exact matches always outrank wildcard patterns; among wildcards the most specific literal match wins.
 */
export function matchReferencePrice(
  vendor: string,
  model: string,
  requestKind: ModelRequestKind,
  catalog: readonly ReferencePriceRule[],
): ReferencePriceRule | null {
  const lowerVendor = vendor.trim().toLowerCase();
  const priceKind = normalizePriceKind(requestKind);

  let bestRule: ReferencePriceRule | null = null;
  let bestScore = -1;

  for (const rule of catalog) {
    if (rule.vendor.trim().toLowerCase() !== lowerVendor) continue;
    if (rule.requestKind !== priceKind) continue;
    const { matched, score } = matchesWildcardPattern(rule.modelPattern, model);
    if (matched && score > bestScore && isPricingValidForKind(rule.pricingJson, requestKind)) {
      bestScore = score;
      bestRule = rule;
    }
  }

  return bestRule;
}

/**
 * Priority: synthetic_mock (free) -> provider customPricing -> reference catalog -> unpriced.
 */
export function resolveEffectivePricing(input: {
  vendor: string;
  providerKind: ModelProviderKind | string;
  model: string;
  requestKind: ModelRequestKind;
  customPricing?: ModelPricing | null;
  referenceCatalog: readonly ReferencePriceRule[];
}): ResolvedPricingResult {
  if (input.vendor === 'synthetic_mock' || input.providerKind === 'synthetic_mock') {
    return {
      billingCurrency: null,
      pricingSource: 'free_mock',
      pricingSnapshot: null,
    };
  }

  if (isPricingValidForKind(input.customPricing, input.requestKind)) {
    return {
      billingCurrency: input.customPricing.currency,
      pricingSource: 'custom',
      pricingSnapshot: { ...input.customPricing },
    };
  }

  const matched = matchReferencePrice(input.vendor, input.model, input.requestKind, input.referenceCatalog);
  if (matched) {
    return {
      billingCurrency: matched.currency,
      pricingSource: 'reference',
      pricingSnapshot: { ...matched.pricingJson, currency: matched.currency, source: 'official' },
    };
  }

  return {
    billingCurrency: null,
    pricingSource: 'unpriced',
    pricingSnapshot: null,
  };
}

/**
 * Calculates immutable integer micro-currency spend (1 unit = 1,000,000 micro-units).
 * Keeps CNY and USD strictly separate without any FX conversion.
 */
export function calculateUsageCost(
  metrics: UsageMetricsInput,
  resolved: ResolvedPricingResult,
): CalculatedCostResult {
  if (!resolved.billingCurrency || !resolved.pricingSnapshot) {
    return {
      billingCurrency: null,
      costMicroCny: 0,
      costMicroUsd: 0,
      pricingSource: resolved.pricingSource,
      pricingSnapshot: null,
    };
  }

  const snap = resolved.pricingSnapshot;
  const priceKind = normalizePriceKind(metrics.requestKind);
  let costMicro = 0;

  if (priceKind === 'image') {
    const count = Math.max(0, Number(metrics.imageCount ?? 0));
    costMicro = Math.round(count * Number(snap.perImage ?? 0) * 1_000_000);
  } else if (priceKind === 'video') {
    const sec = Math.max(0, Number(metrics.mediaDurationSec ?? 0));
    costMicro = Math.round(sec * Number(snap.perSecond ?? 0) * 1_000_000);
  } else if (priceKind === 'audio') {
    const chars = Math.max(0, Number(metrics.audioChars ?? 0));
    const sec = Math.max(0, Number(metrics.mediaDurationSec ?? 0));
    if (chars > 0 && typeof snap.perThousandChars === 'number') {
      costMicro = Math.round(chars * snap.perThousandChars * 1_000);
    } else if (sec > 0 && typeof snap.perSecond === 'number') {
      costMicro = Math.round(sec * snap.perSecond * 1_000_000);
    }
  } else {
    const inputTokens = Math.max(0, Number(metrics.inputTokens ?? 0));
    const outputTokens = Math.max(0, Number(metrics.outputTokens ?? 0));
    const cacheReadTokens = Math.max(0, Number(metrics.cacheReadTokens ?? 0));
    const cacheWriteTokens = Math.max(0, Number(metrics.cacheWriteTokens ?? 0));
    const uncachedInput = Math.max(0, inputTokens - cacheReadTokens);

    // Since pricing is per 1,000,000 tokens and cost is stored in micro-units (1e6 per unit),
    // tokenCount * pricePerMillion directly yields micro-currency units.
    const cacheReadRate =
      typeof snap.cacheReadPerMillion === 'number' ? snap.cacheReadPerMillion : snap.inputPerMillion;
    const cacheWriteRate =
      typeof snap.cacheWritePerMillion === 'number' ? snap.cacheWritePerMillion : snap.inputPerMillion;

    costMicro = Math.round(
      uncachedInput * snap.inputPerMillion +
        cacheReadTokens * cacheReadRate +
        cacheWriteTokens * cacheWriteRate +
        outputTokens * snap.outputPerMillion,
    );
  }

  return {
    billingCurrency: resolved.billingCurrency,
    costMicroCny: resolved.billingCurrency === 'CNY' ? costMicro : 0,
    costMicroUsd: resolved.billingCurrency === 'USD' ? costMicro : 0,
    pricingSource: resolved.pricingSource,
    pricingSnapshot: { ...snap },
  };
}

/**
 * Returns the exact Asia/Shanghai (UTC+8) calendar month window shared across
 * gateway quota enforcement, dashboards, and monthly settlement generation.
 */
export function getCalendarMonthWindow(date: Date = new Date(), periodKey?: string): {
  periodKey: string;
  start: Date;
  end: Date;
} {
  let year: number;
  let month: number; // 1..12

  if (periodKey && /^\d{4}-(0[1-9]|1[0-2])$/.test(periodKey)) {
    const [y, m] = periodKey.split('-');
    year = Number(y);
    month = Number(m);
  } else {
    const shanghai = new Date(date.getTime() + 8 * 3_600_000);
    year = shanghai.getUTCFullYear();
    month = shanghai.getUTCMonth() + 1;
  }

  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const key = `${year}-${String(month).padStart(2, '0')}`;

  // UTC+8 midnight equals previous day 16:00:00 UTC.
  const start = new Date(Date.UTC(year, month - 1, 1, -8, 0, 0, 0));
  const end = new Date(Date.UTC(nextYear, nextMonth - 1, 1, -8, 0, 0, 0));

  return { periodKey: key, start, end };
}

export function getPreviousMonthPeriodKey(date: Date = new Date()): string {
  const shanghai = new Date(date.getTime() + 8 * 3_600_000);
  const year = shanghai.getUTCFullYear();
  const month = shanghai.getUTCMonth() + 1;
  if (month === 1) return `${year - 1}-12`;
  return `${year}-${String(month - 1).padStart(2, '0')}`;
}

export function formatMicroMoney(micro: number, currency: ModelPricingCurrency): string {
  const amount = micro / 1_000_000;
  const symbol = currency === 'CNY' ? '¥' : '$';
  if (amount === 0) return `${symbol}0.00`;
  if (Math.abs(amount) < 0.01) return `${symbol}${amount.toFixed(4)}`;
  return `${symbol}${amount.toFixed(2)}`;
}
