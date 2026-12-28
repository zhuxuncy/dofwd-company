import assert from 'node:assert/strict';
import test from 'node:test';
import {
  productAnalyticsDailyInputSchema,
  webhookProductAnalyticsPayloadSchema,
} from '@dofwd-company/contracts';
import type { ProductAnalyticsDailyRecord } from '@dofwd-company/contracts';
import { aggregateProductAnalyticsRows } from './product-analytics-service.js';

function makeDaily(overrides: Partial<ProductAnalyticsDailyRecord>): ProductAnalyticsDailyRecord {
  return {
    id: overrides.id ?? 'id-1',
    sourceId: overrides.sourceId ?? 'src-1',
    snapshotDate: overrides.snapshotDate ?? '2026-12-24',
    visitors: null,
    pageviews: null,
    sessions: null,
    downloadViews: null,
    downloadClicks: null,
    contactSubmits: null,
    bounceRate: null,
    totalUsers: null,
    newRegistrations: null,
    firstActivated: null,
    activationRate7d: null,
    dau: null,
    wau: null,
    mau: null,
    retentionD1: null,
    retentionD7: null,
    retentionD30: null,
    trafficSources: [],
    utmCampaigns: [],
    topPages: [],
    customMetrics: {},
    ingestSource: 'webhook',
    updatedAt: '2026-12-24T00:00:00.000Z',
    ...overrides,
  };
}

test('aggregateProductAnalyticsRows sums additive counters and selects latest non-null point metrics', () => {
  const rows: ProductAnalyticsDailyRecord[] = [
    makeDaily({
      snapshotDate: '2026-12-23',
      visitors: 100,
      downloadClicks: 20,
      newRegistrations: 12,
      totalUsers: 500,
      dau: 88,
      activationRate7d: 60.5,
      trafficSources: [{ source: 'direct', sessions: 60, visitors: 50, conversions: 1 }],
      topPages: [{ path: '/zh/', pageviews: 150, visitors: 90 }],
      customMetrics: { ai_connected: 200, old_only: 5 },
    }),
    makeDaily({
      snapshotDate: '2026-12-24',
      visitors: 150,
      downloadClicks: 35,
      newRegistrations: 18,
      totalUsers: 518,
      dau: null, // missing today -> should fall back to latest non-null (88)
      activationRate7d: 64.2,
      trafficSources: [
        { source: 'direct', sessions: 80, visitors: 70, conversions: 0 },
        { source: 'www.google.com', sessions: 40, visitors: 30, conversions: 2 },
      ],
      topPages: [{ path: '/zh/download/', pageviews: 210, visitors: 120 }],
      customMetrics: { ai_connected: 215, collab_tasks: 42 },
    }),
  ];

  const agg = aggregateProductAnalyticsRows(rows, 30);
  assert.equal(agg.totals.visitors, 250);
  assert.equal(agg.totals.downloadClicks, 55);
  assert.equal(agg.totals.newRegistrations, 30);
  assert.equal(agg.totals.contactSubmits, null); // never reported
  assert.equal(agg.latest.snapshotDate, '2026-12-24');
  assert.equal(agg.latest.totalUsers, 518);
  assert.equal(agg.latest.dau, 88);
  assert.equal(agg.latest.activationRate7d, 64.2);
  assert.deepEqual(agg.customMetrics, {
    ai_connected: 215,
    old_only: 5,
    collab_tasks: 42,
  });
  assert.equal(agg.trafficSources[0]?.source, 'direct');
  assert.equal(agg.trafficSources[0]?.sessions, 140);
  assert.equal(agg.trafficSources[1]?.source, 'www.google.com');
  assert.equal(agg.topPages[0]?.path, '/zh/download/');
});

test('productAnalytics schemas enforce percentage range and customMetrics key limits', () => {
  const ok = webhookProductAnalyticsPayloadSchema.safeParse({
    submissionId: 'airumo-2026-12-25',
    snapshots: [
      {
        snapshotDate: '2026-12-25',
        visitors: 100,
        activationRate7d: 64.2,
        customMetrics: { ai_connected_users: 276 },
      },
    ],
  });
  assert.equal(ok.success, true);

  const badRate = productAnalyticsDailyInputSchema.safeParse({
    snapshotDate: '2026-12-25',
    activationRate7d: 120,
  });
  assert.equal(badRate.success, false);

  const tooManyCustom: Record<string, number> = {};
  for (let i = 0; i < 41; i++) tooManyCustom[`k_${i}`] = i;
  const badCustom = productAnalyticsDailyInputSchema.safeParse({
    snapshotDate: '2026-12-25',
    customMetrics: tooManyCustom,
  });
  assert.equal(badCustom.success, false);
});
