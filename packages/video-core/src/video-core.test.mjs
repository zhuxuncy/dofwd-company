import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evenCaptionMs,
  serializeSubtitles,
  suggestedChineseCharacters,
  timedCaption,
  validCaptionStyle,
} from './narration.mjs';
import {
  gainAt,
  musicAnchor,
  musicWindow,
  waveformPeaks,
} from './dialogue-audio.mjs';
import { separateDialogue } from './dialogue-separation.mjs';
import { cloudSynthesis, isMiniMaxVoice, speechDelivery, speechQuote } from './speech-cost.mjs';
import { selectedKeys } from './sequence.mjs';

function makeWav(durationSec = 1, rate = 48000) {
  const numSamples = Math.floor(durationSec * rate);
  const buf = new Uint8Array(44 + numSamples * 2);
  const view = new DataView(buf.buffer);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i += 1) buf[off + i] = s.charCodeAt(i);
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);
  for (let i = 0; i < numSamples; i += 1) {
    view.setInt16(44 + i * 2, i % 2 === 0 ? 12000 : -12000, true);
  }
  return buf;
}

test('narration helpers compute SRT, character timing, and style validation', () => {
  assert.ok(suggestedChineseCharacters(10) >= 20);
  const srt = serializeSubtitles([
    { start: 0, end: 1500, text: '欢迎使用内容创作专家' },
    { start: 1800, end: 3200, text: '一键生成推广短视频' },
  ]);
  assert.match(srt, /00:00:00,000 --> 00:00:01,500/);
  assert.match(srt, /一键生成推广短视频/);

  const evens = evenCaptionMs('你好世界', 1000);
  assert.equal(evens.length, 4);
  const cues = timedCaption({ start: 0, end: 1000, text: '你好世界' }, evens);
  assert.equal(cues.length, 4);
  assert.equal(validCaptionStyle({ position: 'bottom', size: 'medium', color: 'gold', motion: 'fade', keyword: '世界' }), true);
});

test('dialogue-audio computes waveform peaks, music window, and gain keyframes', () => {
  const wav = makeWav(0.2);
  const peaks = waveformPeaks(wav);
  assert.equal(peaks.length, 100);
  assert.ok(peaks.some((p) => p > 0));

  const win = musicWindow({ musicStartMs: 500, musicEndMs: 2500, musicFadeInMs: 200, musicFadeOutMs: 200 }, 5000, 5000);
  assert.equal(win.problem, undefined);
  assert.equal(win.duration, 2000);

  const g = gainAt(
    [
      { atMs: 0, percent: 100 },
      { atMs: 2000, percent: 20 },
    ],
    1000,
  );
  assert.equal(g, 0.6);
  assert.equal(musicAnchor(24, 24), 1000);
});

test('dialogue-separation splits a line cleanly across shots', () => {
  const file = {
    slot: 'dlg_1',
    dialogue: {
      text: '你好世界',
      slot: 'S01',
      durationSeconds: 1.2,
      offsetFrames: 0,
    },
  };
  const res = separateDialogue(
    file,
    { corrections: {} },
    { slot: 'S01', key: 'dlg_1', atMs: 600, targetSlot: 'S02', offsetFrames: 0, afterCharacters: 2 },
    'dlg_2',
  );
  assert.equal(res.problem, undefined);
  assert.equal(res.left.dialogue.text, '你好');
  assert.equal(res.right.dialogue.text, '世界');
  assert.equal(res.right.dialogue.slot, 'S02');
});

test('speech-cost handles MiniMax delivery and quotes', () => {
  assert.equal(isMiniMaxVoice('minimax-speech-2.8-hd'), true);
  assert.equal(cloudSynthesis('minimax-speech-2.8-hd'), true);
  assert.deepEqual(speechDelivery({ speed: 0.9, emotion: 'calm' }), { speed: 0.9, emotion: 'calm' });
  const q = speechQuote(
    { model: 'minimax-speech-2.8-hd', resource: 'cn', ttsMicrosPerMillion: 35_000_000 },
    '欢迎体验推广短视频',
  );
  assert.ok(q && q.estimatedMicros > 0);
});

test('sequence selectedKeys returns matching dialogue keys in frame range', () => {
  const keys = selectedKeys(
    [{ slot: 'dlg_1', dialogue: { slot: 'S01', offsetFrames: 0, durationSeconds: 1 } }],
    [{ slot: 'S01', start: 0, end: 48 }],
    24,
    { fromFrame: 0, toFrame: 30 },
  );
  assert.ok(Array.isArray(keys));
});
