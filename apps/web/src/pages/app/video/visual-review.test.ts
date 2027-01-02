import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildContinuityDiagnostics,
  buildVisualReviewScopeKey,
  computeTone,
  evaluateCutContinuity,
  type VisualShotSample,
} from './visual-review.ts';
import type { VideoProjectDetail } from './types.ts';

function makeProject(overrides?: Partial<VideoProjectDetail>): VideoProjectDetail {
  return {
    id: 'vp-1',
    enterpriseId: 'ent-1',
    roomId: null,
    campaignId: null,
    visibility: 'team',
    createdByUserId: 'u-1',
    title: '测试视频',
    revision: 2,
    format: 'portrait',
    sourceMode: 'library',
    planHash: 'hash',
    plan: {
      planHash: 'hash',
      script: '镜头1\n镜头2',
      format: 'portrait',
      source: 'library',
      fps: 24,
      shots: [
        { id: 's1', slot: 'S01', text: '开场', frames: 120 },
        { id: 's2', slot: 'S02', text: '演示', frames: 120 },
      ],
    },
    files: [
      {
        slot: 'S01',
        workspaceItemId: 'w1',
        fileId: 'f1',
        name: 's01.png',
        mimeType: 'image/png',
        sizeBytes: 100,
        sha256: 'aaa',
      },
      {
        slot: 'S02',
        workspaceItemId: 'w2',
        fileId: 'f2',
        name: 's02.png',
        mimeType: 'image/png',
        sizeBytes: 100,
        sha256: 'bbb',
      },
    ],
    timeline: {
      version: 1,
      fps: 24,
      clips: [
        { shotId: 's1', inFrame: 0, outFrame: 120 },
        { shotId: 's2', inFrame: 0, outFrame: 120 },
      ],
    },
    audioSettings: null,
    cast: [],
    transcripts: {},
    previousProjectId: null,
    previousRevision: null,
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    redoDepth: 0,
    undoKind: null,
    redoKind: null,
    candidates: [],
    undoableAdoptions: {},
    speechUsage: {
      synthesisCharacters: 0,
      recognitionMilliseconds: 0,
      costMicroUsd: 0,
      costMicroCny: 0,
      heldMicroUsd: 0,
      localFreeCount: 0,
      pendingCount: 0,
      unknownCount: 0,
      failedCount: 0,
      records: [],
    },
    activeRenderJob: null,
    createdAt: '2026-12-30T00:00:00Z',
    updatedAt: '2026-12-30T00:00:00Z',
    ...overrides,
  };
}

test('computeTone returns undefined on neutral gray axis and accurate hue/sat on chromatic rgb', () => {
  assert.equal(computeTone([120, 120, 120]), undefined);
  const red = computeTone([240, 20, 20]);
  assert.ok(red);
  assert.equal(red.hue, 0);
  assert.ok(red.saturation > 80);
});

test('evaluateCutContinuity detects color jump, brightness jump, and smooth cut', () => {
  const smooth = evaluateCutContinuity(
    { frame: 120, rgb: [110, 118, 124], brightness: 116 },
    { frame: 0, rgb: [115, 122, 128], brightness: 120 },
  );
  assert.equal(smooth.severity, 'ok');
  assert.match(smooth.advice, /衔接自然/);

  const brightJump = evaluateCutContinuity(
    { frame: 120, rgb: [30, 30, 30], brightness: 30 },
    { frame: 0, rgb: [220, 220, 220], brightness: 220 },
  );
  assert.equal(brightJump.severity, 'jump');
  assert.match(brightJump.advice, /变亮/);

  const colorJump = evaluateCutContinuity(
    { frame: 120, rgb: [230, 40, 40], brightness: 96 },
    { frame: 0, rgb: [35, 95, 225], brightness: 92 },
  );
  assert.equal(colorJump.severity, 'jump');
  assert.match(colorJump.advice, /色调跳变/);
});

test('buildVisualReviewScopeKey ignores unused candidates but invalidates on adopted file or trim change', () => {
  const p1 = makeProject();
  const pWithCandidate = makeProject({
    candidates: [
      { id: 'c1', shotId: 's1', baseRevision: 2, kind: 'image', workspaceItemId: 'w9', file: null, createdAt: '' },
    ],
  });
  assert.equal(buildVisualReviewScopeKey(p1), buildVisualReviewScopeKey(pWithCandidate));

  const pTrimmed = makeProject({
    timeline: {
      version: 1,
      fps: 24,
      clips: [
        { shotId: 's1', inFrame: 12, outFrame: 120 },
        { shotId: 's2', inFrame: 0, outFrame: 120 },
      ],
    },
  });
  assert.notEqual(buildVisualReviewScopeKey(p1), buildVisualReviewScopeKey(pTrimmed));
});

test('buildContinuityDiagnostics flags missing shots cleanly', () => {
  const shots: VisualShotSample[] = [
    {
      slot: 'S01',
      shotId: 's1',
      fileName: 'a.png',
      first: { frame: 0, rgb: [100, 100, 100], brightness: 100 },
      last: { frame: 120, rgb: [100, 100, 100], brightness: 100 },
    },
    { slot: 'S02', shotId: 's2', issue: 'missing' },
  ];
  const cuts = buildContinuityDiagnostics(shots);
  assert.equal(cuts.length, 1);
  assert.equal(cuts[0]?.severity, 'warn');
  assert.match(cuts[0]?.advice ?? '', /未配画面/);
});
