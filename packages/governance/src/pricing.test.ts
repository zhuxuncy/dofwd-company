import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateUsageCost,
  formatMicroMoney,
  getCalendarMonthWindow,
  getPreviousMonthPeriodKey,
  resolveEffectivePricing,
  type ReferencePriceRule,
} from '@dofwd-company/contracts';

const CATALOG: ReferencePriceRule[] = [
  {
    vendor: 'deepseek',
    modelPattern: 'deepseek-chat',
    requestKind: 'chat',
    currency: 'CNY',
    pricingJson: { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 3, cacheReadPerMillion: 0.2 },
  },
  {
    vendor: 'qwen',
    modelPattern: 'qwen-image-*',
    requestKind: 'image',
    currency: 'CNY',
    pricingJson: { currency: 'CNY', inputPerMillion: 0, outputPerMillion: 0, perImage: 0.2 },
  },
  {
    vendor: 'qwen',
    modelPattern: 'qwen-image-3.0-pro',
    requestKind: 'image',
    currency: 'CNY',
    pricingJson: { currency: 'CNY', inputPerMillion: 0, outputPerMillion: 0, perImage: 0.35 },
  },
  {
    vendor: 'anthropic',
    modelPattern: 'claude-sonnet-4*',
    requestKind: 'chat',
    currency: 'USD',
    pricingJson: {
      currency: 'USD',
      inputPerMillion: 3,
      outputPerMillion: 15,
      cacheReadPerMillion: 0.3,
      cacheWritePerMillion: 3.75,
    },
  },
  {
    vendor: 'qwen',
    modelPattern: 'wan2.*-t2v',
    requestKind: 'video',
    currency: 'CNY',
    pricingJson: { currency: 'CNY', inputPerMillion: 0, outputPerMillion: 0, perSecond: 0.35 },
  },
];

test('synthetic_mock always resolves to free_mock with zero cost', () => {
  const resolved = resolveEffectivePricing({
    vendor: 'synthetic_mock',
    providerKind: 'synthetic_mock',
    model: 'mock-robot-v1',
    requestKind: 'chat',
    customPricing: { currency: 'CNY', inputPerMillion: 100, outputPerMillion: 100 },
    referenceCatalog: CATALOG,
  });
  assert.equal(resolved.pricingSource, 'free_mock');
  assert.equal(resolved.billingCurrency, null);
  const cost = calculateUsageCost({ requestKind: 'chat', inputTokens: 10_000, outputTokens: 5_000 }, resolved);
  assert.equal(cost.costMicroCny, 0);
  assert.equal(cost.costMicroUsd, 0);
});

test('custom pricing overrides official reference catalog and keeps currency strictly separated', () => {
  const resolved = resolveEffectivePricing({
    vendor: 'deepseek',
    providerKind: 'openai_compatible',
    model: 'deepseek-chat',
    requestKind: 'chat',
    customPricing: { currency: 'CNY', inputPerMillion: 1, outputPerMillion: 2, cacheReadPerMillion: 0.1 },
    referenceCatalog: CATALOG,
  });
  assert.equal(resolved.pricingSource, 'custom');
  const cost = calculateUsageCost(
    { requestKind: 'chat', inputTokens: 1_000_000, cacheReadTokens: 400_000, outputTokens: 500_000 },
    resolved,
  );
  // (600_000 * 1) + (400_000 * 0.1) + (500_000 * 2) = 1_640_000 micro CNY = ¥1.64
  assert.equal(cost.billingCurrency, 'CNY');
  assert.equal(cost.costMicroCny, 1_640_000);
  assert.equal(cost.costMicroUsd, 0);
  assert.equal(formatMicroMoney(cost.costMicroCny, 'CNY'), '¥1.64');
});

test('exact match outranks wildcard pattern for image pricing', () => {
  const exact = resolveEffectivePricing({
    vendor: 'qwen',
    providerKind: 'openai_compatible',
    model: 'qwen-image-3.0-pro',
    requestKind: 'image',
    referenceCatalog: CATALOG,
  });
  assert.equal(exact.pricingSource, 'reference');
  assert.equal(exact.pricingSnapshot?.perImage, 0.35);
  assert.equal(calculateUsageCost({ requestKind: 'image', imageCount: 2 }, exact).costMicroCny, 700_000);

  const wild = resolveEffectivePricing({
    vendor: 'qwen',
    providerKind: 'openai_compatible',
    model: 'qwen-image-plus',
    requestKind: 'image',
    referenceCatalog: CATALOG,
  });
  assert.equal(wild.pricingSnapshot?.perImage, 0.2);
  assert.equal(calculateUsageCost({ requestKind: 'image', imageCount: 1 }, wild).costMicroCny, 200_000);
});

test('USD cache read and write pricing computes micro-USD without FX conversion', () => {
  const resolved = resolveEffectivePricing({
    vendor: 'anthropic',
    providerKind: 'anthropic',
    model: 'claude-sonnet-4-5',
    requestKind: 'reasoning',
    referenceCatalog: CATALOG,
  });
  const cost = calculateUsageCost(
    {
      requestKind: 'reasoning',
      inputTokens: 100_000,
      cacheReadTokens: 60_000,
      cacheWriteTokens: 20_000,
      outputTokens: 10_000,
    },
    resolved,
  );
  // uncached 40_000 * 3 + read 60_000 * 0.3 + write 20_000 * 3.75 + out 10_000 * 15
  // = 120_000 + 18_000 + 75_000 + 150_000 = 363_000 micro USD
  assert.equal(cost.billingCurrency, 'USD');
  assert.equal(cost.costMicroUsd, 363_000);
  assert.equal(cost.costMicroCny, 0);
  assert.equal(formatMicroMoney(cost.costMicroUsd, 'USD'), '$0.36');
});

test('unknown model falls back honestly to unpriced with zero spend', () => {
  const resolved = resolveEffectivePricing({
    vendor: 'custom',
    providerKind: 'openai_compatible',
    model: 'mystery-local-llm',
    requestKind: 'chat',
    referenceCatalog: CATALOG,
  });
  assert.equal(resolved.pricingSource, 'unpriced');
  assert.equal(resolved.billingCurrency, null);
  const cost = calculateUsageCost({ requestKind: 'chat', inputTokens: 5000, outputTokens: 1000 }, resolved);
  assert.equal(cost.costMicroCny, 0);
  assert.equal(cost.costMicroUsd, 0);
});

test('reserved video per-second pricing and Asia/Shanghai month window work accurately', () => {
  const resolved = resolveEffectivePricing({
    vendor: 'qwen',
    providerKind: 'openai_compatible',
    model: 'wan2.6-t2v',
    requestKind: 'video',
    referenceCatalog: CATALOG,
  });
  assert.equal(calculateUsageCost({ requestKind: 'video', mediaDurationSec: 6 }, resolved).costMicroCny, 2_100_000);

  // 2026-12-31T17:00:00Z is already 2027-01-01 01:00:00 in Asia/Shanghai (UTC+8).
  const win = getCalendarMonthWindow(new Date('2026-12-31T17:00:00Z'));
  assert.equal(win.periodKey, '2027-01');
  assert.equal(win.start.toISOString(), '2026-12-31T16:00:00.000Z');
  assert.equal(win.end.toISOString(), '2027-01-31T16:00:00.000Z');
  assert.equal(getPreviousMonthPeriodKey(new Date('2026-12-31T17:00:00Z')), '2026-12');
});
