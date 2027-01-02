import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addPipLayerToDraft,
  buildPrecisionCommitPatch,
  computeShotSpans,
  formatTimecode,
  reorderClipInDraft,
  resolvePlayheadState,
  SMART_MIX_PRESETS,
  trimClipInDraft,
  type PrecisionDraft,
} from './precision-utils.ts';
import type { VideoProjectDetail, VideoShot } from './types.ts';

const shots: VideoShot[] = [
  { id: 's1', slot: 'S01', text: '开场痛点', frames: 120 },
  { id: 's2', slot: 'S02', text: '产品实操', frames: 120 },
];

const baseDraft: PrecisionDraft = {
  clips: [
    { shotId: 's1', inFrame: 0, outFrame: 120 },
    { shotId: 's2', inFrame: 0, outFrame: 120 },
  ],
  layers: [],
  transition: { color: 'black', frames: 12 },
  mix: SMART_MIX_PRESETS.voice_focus.mix,
};

test('computeShotSpans & resolvePlayheadState track active shot, PiP overlay, subtitle, and transition fade', () => {
  const withPip = addPipLayerToDraft(baseDraft, 'S01', 'S02', 120);
  const { spans, totalFrames } = computeShotSpans(withPip, shots);
  assert.equal(totalFrames, 240);

  const snap = resolvePlayheadState(
    18,
    spans,
    withPip.layers,
    withPip.transition,
    [
      {
        slot: 'D1',
        workspaceItemId: 'w',
        fileId: 'f',
        name: 'd.wav',
        mimeType: 'audio/wav',
        sizeBytes: 10,
        sha256: 'x',
        dialogue: {
          slot: 'S01',
          text: '三个AI来回切很累',
          offsetFrames: 0,
          durationSeconds: 2,
          modelId: 'macos-speech',
          adopted: true,
        },
      },
    ],
    undefined,
    24,
  );
  assert.equal(snap.activeSpan?.shot.slot, 'S01');
  assert.equal(snap.activeOverlays.length, 1);
  assert.equal(snap.activeOverlays[0]?.size, 30);
  assert.equal(snap.activeSubtitle, '三个AI来回切很累');
  assert.equal(snap.fadeOpacity, 0);

  // Near end of S01 should enter outgoing fade
  const fadeSnap = resolvePlayheadState(118, spans, withPip.layers, withPip.transition, [], undefined, 24);
  assert.equal(fadeSnap.fadeColor, 'black');
  assert.ok(fadeSnap.fadeOpacity > 0);
});

test('trimClipInDraft clamps bounds safely and trims attached PiP layers', () => {
  const withPip = addPipLayerToDraft(baseDraft, 'S01', 'S02', 120);
  const trimmed = trimClipInDraft(withPip, shots[0]!, 10, 70);
  assert.equal(trimmed.clips[0]?.inFrame, 10);
  assert.equal(trimmed.clips[0]?.outFrame, 70);
  assert.equal(trimmed.layers[0]?.endFrame, 60);
});

test('reorderClipInDraft moves clips and buildPrecisionCommitPatch emits single-commit patch', () => {
  const reordered = reorderClipInDraft(baseDraft, 0, 1);
  assert.deepEqual(
    reordered.clips.map((c) => c.shotId),
    ['s2', 's1'],
  );
  const fakeProject = {
    plan: { shots },
  } as unknown as VideoProjectDetail;
  const { patch, changes } = buildPrecisionCommitPatch(reordered, fakeProject);
  assert.deepEqual(patch.order, ['S02', 'S01']);
  assert.ok(changes.length >= 2);
});

test('formatTimecode renders MM:SS.ff accurately', () => {
  assert.equal(formatTimecode(0, 24), '00:00.00');
  assert.equal(formatTimecode(24 * 65 + 12, 24), '01:05.12');
});
