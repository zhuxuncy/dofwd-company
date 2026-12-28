import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareCohortMetrics,
  computeCohortSlice,
  computePlatformFollowerDelta,
} from './cohort-review.js';

const basePub = new Date('2026-12-01T00:00:00.000Z');

test('computeCohortSlice handles pending, exact window, date fallback, and honest missing', () => {
  const snapshots = [
    {
      snapshotDate: '2026-12-02',
      snapshotAt: new Date('2026-12-02T01:30:00.000Z'),
      views: 1000,
      likes: 60,
      bookmarks: 30,
      comments: 10,
      shares: 5,
      clicks: 20,
    },
    {
      snapshotDate: '2026-12-04',
      snapshotAt: new Date('2026-12-04T20:00:00.000Z'),
      views: 3000,
      likes: 150,
      bookmarks: 90,
      comments: 30,
      shares: 30,
      clicks: 80,
    },
  ];

  // Day 1 is ready from exact window snapshot
  const d1 = computeCohortSlice({
    publishedAt: basePub,
    targetDay: 1,
    now: new Date('2026-12-05T00:00:00.000Z'),
    snapshots,
  });
  assert.equal(d1.status, 'ready');
  assert.equal(d1.metrics?.views, 1000);
  assert.equal(d1.metrics?.interactions, 105);
  assert.equal(d1.metrics?.engagementRate, 10.5);

  // Day 3 is ready from +20h window snapshot
  const d3 = computeCohortSlice({
    publishedAt: basePub,
    targetDay: 3,
    now: new Date('2026-12-05T00:00:00.000Z'),
    snapshots,
  });
  assert.equal(d3.status, 'ready');
  assert.equal(d3.metrics?.views, 3000);

  // Day 7 is pending because now is only +4 days after publish
  const d7Pending = computeCohortSlice({
    publishedAt: basePub,
    targetDay: 7,
    now: new Date('2026-12-05T00:00:00.000Z'),
    snapshots,
  });
  assert.equal(d7Pending.status, 'pending');
  assert.equal(d7Pending.metrics, null);

  // Day 7 is honestly missing when elapsed with no snapshot
  const d7Missing = computeCohortSlice({
    publishedAt: basePub,
    targetDay: 7,
    now: new Date('2026-12-10T00:00:00.000Z'),
    snapshots,
  });
  assert.equal(d7Missing.status, 'missing');
  assert.equal(d7Missing.metrics, null);
});

test('compareCohortMetrics returns null when baseline missing or zero', () => {
  const cur = {
    views: 1800,
    likes: 100,
    bookmarks: 50,
    comments: 20,
    shares: 10,
    clicks: 40,
    interactions: 180,
    engagementRate: 10,
  };
  const prev = {
    views: 1000,
    likes: 50,
    bookmarks: 20,
    comments: 5,
    shares: 5,
    clicks: 15,
    interactions: 80,
    engagementRate: 8,
  };

  const cmp = compareCohortMetrics(1, cur, prev);
  assert.equal(cmp.viewsMultiple, 1.8);
  assert.equal(cmp.engagementRateDelta, 2);

  const noBase = compareCohortMetrics(1, cur, null);
  assert.equal(noBase.viewsMultiple, null);
  assert.equal(noBase.previousViews, null);
  assert.equal(noBase.engagementRateDelta, null);

  const zeroBase = compareCohortMetrics(1, cur, { ...prev, views: 0 });
  assert.equal(zeroBase.viewsMultiple, null);
});

test('computePlatformFollowerDelta computes delta only with >=2 points', () => {
  const delta = computePlatformFollowerDelta(
    [
      { platform: 'xiaohongshu', accountId: 'a1', snapshotDate: '2026-12-01', followers: 1200 },
      { platform: 'xiaohongshu', accountId: 'a1', snapshotDate: '2026-12-07', followers: 1380 },
      { platform: 'douyin', accountId: 'a2', snapshotDate: '2026-12-07', followers: 500 },
    ],
    '2026-12-01',
    '2026-12-07',
  );
  assert.equal(delta.xiaohongshu, 180);
  assert.equal(delta.douyin, null);
});
