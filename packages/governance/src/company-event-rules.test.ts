import assert from 'node:assert/strict';
import test from 'node:test';
import type { CompanyFeedbackEventRecord } from '@dofwd-company/contracts';
import {
  coalesceFeedbackEvents,
  evaluateMetricDelta,
  getCompanyEventPack,
  mapEventToPetFeedback,
  MARKETING_COMPANY_EVENT_PACK,
} from './company-event-rules.js';

function makeEvent(overrides: Partial<CompanyFeedbackEventRecord>): CompanyFeedbackEventRecord {
  return {
    id: overrides.id ?? 'ev-1',
    enterpriseId: 'ent-1',
    targetUserId: null,
    domainPack: 'marketing_company',
    category: 'channel_metrics',
    eventCode: 'channel.sync',
    severity: 'info',
    mood: 'work',
    title: '渠道同步',
    summary: '已同步数据',
    targetHref: '/app/c/ent-1/analytics',
    dedupeKey: null,
    metrics: null,
    createdAt: '2026-12-28T06:00:00.000Z',
    ...overrides,
  };
}

test('MARKETING_COMPANY_EVENT_PACK registers all 6 categories', () => {
  const pack = getCompanyEventPack('marketing_company');
  assert.ok(pack);
  assert.equal(pack.categories.length, 6);
  assert.deepEqual(pack.categories, MARKETING_COMPANY_EVENT_PACK.categories);
});

test('evaluateMetricDelta escalates >=20% swings to important celebrate/alert', () => {
  const up = evaluateMetricDelta(100, 125, 20);
  assert.equal(up.direction, 'up');
  assert.equal(up.deltaPct, 25);
  assert.equal(up.isSignificant, true);
  assert.equal(up.severity, 'important');
  assert.equal(up.mood, 'celebrate');

  const down = evaluateMetricDelta(100, 75, 20);
  assert.equal(down.direction, 'down');
  assert.equal(down.deltaPct, -25);
  assert.equal(down.isSignificant, true);
  assert.equal(down.severity, 'important');
  assert.equal(down.mood, 'alert');

  const mild = evaluateMetricDelta(100, 108, 20);
  assert.equal(mild.isSignificant, false);
  assert.equal(mild.severity, 'info');

  const zeroBase = evaluateMetricDelta(0, 50, 20);
  assert.equal(zeroBase.deltaPct, null);
  assert.equal(zeroBase.isSignificant, false);
});

test('coalesceFeedbackEvents merges same-category bursts within 15s and preserves highest severity', () => {
  const events = [
    makeEvent({ id: '1', severity: 'info', createdAt: '2026-12-28T06:00:00.000Z' }),
    makeEvent({ id: '2', severity: 'critical', mood: 'alert', createdAt: '2026-12-28T06:00:08.000Z' }),
    makeEvent({ id: '3', severity: 'info', createdAt: '2026-12-28T06:00:12.000Z' }),
    makeEvent({ id: '4', category: 'product_evidence', severity: 'info', createdAt: '2026-12-28T06:00:05.000Z' }),
    makeEvent({ id: '5', severity: 'info', createdAt: '2026-12-28T06:00:35.000Z' }),
  ];
  const merged = coalesceFeedbackEvents(events, 15_000);
  assert.equal(merged.length, 3);
  assert.equal(merged[0]!.event.id, '2');
  assert.equal(merged[0]!.event.severity, 'critical');
  assert.equal(merged[0]!.mergedCount, 3);
  assert.equal(merged[1]!.event.id, '4');
  assert.equal(merged[2]!.event.id, '5');
});

test('mapEventToPetFeedback maps 3 severities to duration, sfx, notification, and speech', () => {
  const info = mapEventToPetFeedback({ severity: 'info', mood: 'work' });
  assert.equal(info.durationMs, 5000);
  assert.equal(info.sfx, 'none');
  assert.equal(info.allowSystemNotification, false);

  const important = mapEventToPetFeedback({ severity: 'important', mood: 'celebrate' });
  assert.equal(important.durationMs, 8000);
  assert.equal(important.sfx, 'chime');
  assert.equal(important.allowSystemNotification, true);
  assert.equal(important.bucket, 'celebrate');

  const critical = mapEventToPetFeedback({ severity: 'critical', mood: 'alert' });
  assert.equal(critical.durationMs, 0);
  assert.equal(critical.sfx, 'alert');
  assert.equal(critical.allowVoiceSpeech, true);
  assert.equal(critical.bucket, 'alert');
});
