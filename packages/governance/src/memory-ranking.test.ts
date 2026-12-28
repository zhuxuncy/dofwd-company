import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeDecayMultiplier,
  extractSearchTokens,
  rankMemoriesWithDecay,
  selectCoreDemotions,
} from './memory-ranking.js';

test('extractSearchTokens extracts Chinese 2-grams and ascii tokens', () => {
  const tokens = extractSearchTokens('小红书 爆款标题');
  assert.ok(tokens.includes('小红'));
  assert.ok(tokens.includes('红书'));
  assert.ok(tokens.includes('爆款'));
  assert.ok(tokens.includes('款标'));
  assert.ok(tokens.includes('标题'));
  assert.ok(tokens.includes('小红书'));
});

test('computeDecayMultiplier applies 30-day half-life bounded to [0.15, 1.0]', () => {
  const now = Date.parse('2026-12-25T00:00:00Z');
  assert.equal(computeDecayMultiplier(now, now), 1);
  const thirtyDaysAgo = now - 30 * 24 * 3600_000;
  assert.ok(Math.abs(computeDecayMultiplier(thirtyDaysAgo, now) - 0.5) < 0.001);
  const twoYearsAgo = now - 730 * 24 * 3600_000;
  assert.equal(computeDecayMultiplier(twoYearsAgo, now), 0.15);
});

test('rankMemoriesWithDecay boosts core memories, decays old rows, and enforces char budget', () => {
  const now = Date.parse('2026-12-25T00:00:00Z');
  const day = 24 * 3600_000;
  const ranked = rankMemoriesWithDecay(
    [
      {
        id: 'old-archive',
        tier: 'archive',
        title: '小红书标题规范',
        text: '避免极限词',
        updatedAtMs: now - 90 * day,
      },
      {
        id: 'fresh-core',
        tier: 'core',
        title: '小红书标题禁忌',
        text: '禁止出现第一、100%等极限词',
        updatedAtMs: now - 1 * day,
      },
      {
        id: 'irrelevant',
        tier: 'core',
        title: '财务对账',
        text: 'USD 与 CNY 分开统计',
        updatedAtMs: now,
      },
    ],
    '小红书 标题',
    now,
    { maxChars: 6000 },
  );
  assert.equal(ranked.truncated, false);
  assert.deepEqual(ranked.items.map((i) => i.id), ['fresh-core', 'old-archive']);

  // Budget truncation keeps at least top match and flags truncated=true
  const tight = rankMemoriesWithDecay(
    [
      { id: 'a', tier: 'core', title: '标题', text: 'x'.repeat(80), updatedAtMs: now },
      { id: 'b', tier: 'core', title: '标题', text: 'y'.repeat(80), updatedAtMs: now - day },
    ],
    '标题',
    now,
    { maxChars: 100 },
  );
  assert.equal(tight.items.length, 1);
  assert.equal(tight.items[0]!.id, 'a');
  assert.equal(tight.truncated, true);
});

test('rankMemoriesWithDecay favors matching distinct query clauses over repeated single-clause n-grams', () => {
  const now = Date.parse('2026-12-25T00:00:00Z');
  const ranked = rankMemoriesWithDecay(
    [
      {
        id: 'repeated-single',
        tier: 'core',
        title: '小红书规范 #1',
        text: '小红书种草规范第 1 条：标题保持简洁真实。',
        updatedAtMs: now,
      },
      {
        id: 'both-clauses',
        tier: 'core',
        title: '新版小红书规范 #2',
        text: '覆盖旧规范：采用第一人称实测开场。',
        updatedAtMs: now - 1000,
      },
    ],
    '小红书 实测',
    now,
    { maxChars: 6000 },
  );
  assert.equal(ranked.items[0]!.id, 'both-clauses');
});

test('selectCoreDemotions demotes least-recently-used rows for count and char limits', () => {
  const rows = [
    { id: 'lru-1', chars: 100, lastAccessedAtMs: 10, updatedAtMs: 100, createdAtMs: 1 },
    { id: 'lru-2', chars: 100, lastAccessedAtMs: null, updatedAtMs: 50, createdAtMs: 2 },
    { id: 'recent', chars: 100, lastAccessedAtMs: 200, updatedAtMs: 20, createdAtMs: 3 },
  ];
  assert.deepEqual(
    selectCoreDemotions(rows, 50, { maxCoreMemories: 3, maxCoreTotalChars: 1600 }),
    ['lru-1'],
  );
  assert.deepEqual(
    selectCoreDemotions(rows, 150, { maxCoreMemories: 20, maxCoreTotalChars: 300 }),
    ['lru-1', 'lru-2'],
  );
});
