import assert from 'node:assert/strict';
import test from 'node:test';
import { computePageRange, sliceClientPage } from './pagination-utils.ts';

test('computePageRange handles small and large page counts with ellipses', () => {
  assert.deepEqual(computePageRange(1, 1), [1]);
  assert.deepEqual(computePageRange(2, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(computePageRange(1, 12), [1, 2, 3, 4, 'ellipsis', 12]);
  assert.deepEqual(computePageRange(6, 12), [1, 'ellipsis', 5, 6, 7, 'ellipsis', 12]);
  assert.deepEqual(computePageRange(12, 12), [1, 'ellipsis', 9, 10, 11, 12]);
  assert.deepEqual(computePageRange(99, 5), [1, 2, 3, 4, 5]);
});

test('sliceClientPage slices items cleanly and clamps invalid pages', () => {
  const data = Array.from({ length: 25 }, (_, i) => i + 1);
  const p1 = sliceClientPage(data, 1, 10);
  assert.equal(p1.total, 25);
  assert.equal(p1.totalPages, 3);
  assert.equal(p1.page, 1);
  assert.deepEqual(p1.items, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

  const p3 = sliceClientPage(data, 99, 10);
  assert.equal(p3.page, 3);
  assert.deepEqual(p3.items, [21, 22, 23, 24, 25]);

  const empty = sliceClientPage([], 5, 10);
  assert.equal(empty.total, 0);
  assert.equal(empty.totalPages, 1);
  assert.equal(empty.page, 1);
  assert.deepEqual(empty.items, []);
});
