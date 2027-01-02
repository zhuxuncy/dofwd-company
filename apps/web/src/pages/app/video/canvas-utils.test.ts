import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAutoTidyLayout,
  buildSequenceEdges,
  filterVideoProjectsByArchive,
  planRoughCutSegments,
  resolveCanvasNodes,
} from './canvas-utils.ts';
import type { VideoShot } from './types.ts';

const shots: VideoShot[] = [
  { id: 's1', slot: 'S01', text: '痛点引入', frames: 120 },
  { id: 's2', slot: 'S02', text: '多AI接力', frames: 120 },
  { id: 's3', slot: 'S03', text: '行动号召', frames: 120 },
];

test('buildAutoTidyLayout and resolveCanvasNodes preserve saved positions and backfill missing nodes', () => {
  const tidy = buildAutoTidyLayout(shots, 2);
  assert.ok(tidy.S01 && tidy.S02 && tidy.S03);
  assert.equal(tidy.S01.x, 32);
  assert.ok(tidy.S02.x > tidy.S01.x);
  assert.ok(tidy.S03.y > tidy.S01.y);

  const resolved = resolveCanvasNodes(shots, { nodes: { S01: { x: 400, y: 200 } } });
  assert.deepEqual(resolved.S01, { x: 400, y: 200 });
  assert.deepEqual(resolved.S02, buildAutoTidyLayout(shots).S02);
});

test('buildSequenceEdges emits N-1 bezier paths in shot order', () => {
  const pos = buildAutoTidyLayout(shots);
  const edges = buildSequenceEdges(shots, pos);
  assert.equal(edges.length, 2);
  assert.equal(edges[0]?.fromSlot, 'S01');
  assert.equal(edges[0]?.toSlot, 'S02');
  assert.match(edges[0]?.d ?? '', /^M \d+/);
});

test('planRoughCutSegments spans source video duration safely within bounds', () => {
  const segs = planRoughCutSegments(30, shots, 24, 5, true);
  assert.equal(segs.length, 3);
  assert.equal(segs[0]?.startSec, 0);
  assert.equal(segs[0]?.endSec, 5);
  assert.equal(segs[2]?.endSec, 30);
  assert.ok(segs.every((s) => s.outFrame > s.inFrame && s.keepAudio));
});

test('filterVideoProjectsByArchive separates active and archived projects cleanly', () => {
  const list = [{ id: '1', archived: false }, { id: '2', archived: true }, { id: '3' }];
  assert.deepEqual(
    filterVideoProjectsByArchive(list, false).map((x) => x.id),
    ['1', '3'],
  );
  assert.deepEqual(
    filterVideoProjectsByArchive(list, true).map((x) => x.id),
    ['2'],
  );
});
