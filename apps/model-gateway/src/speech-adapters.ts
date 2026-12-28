import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  isMiniMaxVoice,
  isOpenAiVoice,
  speechDelivery,
} from '@dofwd-company/video-core/speech-cost';
import { generateSyntheticMockWav } from './media-adapters.js';

const execFileAsync = promisify(execFile);

export interface SpeechVoiceModelOption {
  id: string;
  label: string;
  providerKind: 'local' | 'cloud' | 'synthetic_mock';
  providerId?: string;
  vendor: string;
  isLocalFree: boolean;
  supportsDelivery: boolean;
  supportsTranscribe: boolean;
  voices: Array<{ id: string; label: string; locale?: string }>;
  rateHint: string;
}

export interface SpeechSynthesisResult {
  wavBase64: string;
  mimeType: 'audio/wav';
  durationMs: number;
  isLocalFree: boolean;
  costMicroUsd: number;
  costMicroCny: number;
  modelId: string;
  voiceId: string;
}

export interface SpeechTranscriptResult {
  text: string;
  words: Array<{ text: string; startMs: number; endMs: number }>;
  cues: Array<{ startMs: number; endMs: number; text: string }>;
  durationMs: number;
  isLocalFree: boolean;
  costMicroUsd: number;
  costMicroCny: number;
  modelId: string;
}

let cachedMacVoices: Array<{ id: string; label: string; locale: string }> | null = null;

function voicePriority(v: { id: string; locale: string }): number {
  if (v.locale === 'zh_CN') return v.id === 'Tingting' ? 0 : 1;
  if (v.locale.startsWith('zh_') || v.locale.startsWith('yue_')) return 2;
  if (v.locale.startsWith('en_')) return 3;
  return 4;
}

export async function listMacOsVoices(): Promise<Array<{ id: string; label: string; locale: string }>> {
  if (process.platform !== 'darwin') return [];
  if (cachedMacVoices) return cachedMacVoices;
  try {
    const { stdout } = await execFileAsync('/usr/bin/say', ['-v', '?'], { timeout: 5000 });
    const voices: Array<{ id: string; label: string; locale: string }> = [];
    for (const line of stdout.split('\n')) {
      const m = /^(.+?)\s+([a-z]{2,3}_[A-Z]{2})\s+#/.exec(line.trim());
      if (!m || !m[1] || !m[2]) continue;
      const id = m[1].trim();
      const locale = m[2].trim();
      // Prioritize Chinese and common English voices to keep dropdown clean.
      if (locale.startsWith('zh_') || locale.startsWith('yue_') || id === 'Samantha' || id === 'Alex' || id === 'Daniel') {
        voices.push({
          id,
          label: `${id}（${locale}）`,
          locale,
        });
      }
    }
    voices.sort((a, b) => voicePriority(a) - voicePriority(b) || a.id.localeCompare(b.id));
    cachedMacVoices = voices.slice(0, 16);
    return cachedMacVoices;
  } catch {
    return [];
  }
}

export async function synthesizeLocalMacOsSpeech(input: {
  text: string;
  voice?: string;
  delivery?: { speed?: number };
}): Promise<SpeechSynthesisResult> {
  if (process.platform !== 'darwin') {
    throw new Error('当前运行环境不是 macOS，无法使用本机 say 配音');
  }
  const cleanText = input.text.replace(/\[\[/g, '').trim();
  if (!cleanText) {
    throw new Error('配音台词不能为空');
  }
  const available = await listMacOsVoices();
  const chosenVoice =
    available.find((v) => v.id === input.voice)?.id ??
    available.find((v) => v.id === 'Tingting')?.id ??
    available[0]?.id;
  if (!chosenVoice) {
    throw new Error('未检测到可用的 macOS 本机语音包');
  }

  const speed = input.delivery?.speed ?? 1;
  const clampedRate = Math.round(Math.max(100, Math.min(340, 190 * speed)));
  const tempDir = await mkdtemp(join(tmpdir(), 'dofwd-company-say-'));
  const aiffPath = join(tempDir, 'speech.aiff');
  const wavPath = join(tempDir, 'speech.wav');
  try {
    await execFileAsync(
      '/usr/bin/say',
      ['-v', chosenVoice, '-r', String(clampedRate), '-o', aiffPath, '--', cleanText],
      { timeout: 60_000 },
    );
    // Normalize strictly to 48 kHz mono 16-bit PCM WAV for video-studio compatibility.
    await execFileAsync(
      'ffmpeg',
      ['-y', '-i', aiffPath, '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', wavPath],
      { timeout: 60_000 },
    );
    const info = await stat(wavPath);
    if (info.size <= 44) {
      throw new Error('本机语音生成的音频为空');
    }
    const wavBuf = await readFile(wavPath);
    const dataBytes = Math.max(0, wavBuf.length - 44);
    const durationMs = Math.max(100, Math.round((dataBytes / (48000 * 2)) * 1000));
    return {
      wavBase64: wavBuf.toString('base64'),
      mimeType: 'audio/wav',
      durationMs,
      isLocalFree: true,
      costMicroUsd: 0,
      costMicroCny: 0,
      modelId: 'macos-speech',
      voiceId: chosenVoice,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

export async function normalizeAudioToWav48k(rawAudio: Buffer, inputExt = 'mp3'): Promise<{ wavBuf: Buffer; durationMs: number }> {
  const tempDir = await mkdtemp(join(tmpdir(), 'dofwd-company-norm-'));
  const inPath = join(tempDir, `in.${inputExt}`);
  const outPath = join(tempDir, 'out.wav');
  try {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(inPath, rawAudio);
    await execFileAsync(
      'ffmpeg',
      ['-y', '-i', inPath, '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', outPath],
      { timeout: 60_000 },
    );
    const wavBuf = await readFile(outPath);
    const dataBytes = Math.max(0, wavBuf.length - 44);
    const durationMs = Math.max(100, Math.round((dataBytes / (48000 * 2)) * 1000));
    return { wavBuf, durationMs };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

export async function synthesizeSyntheticMockSpeech(input: {
  text: string;
  voice?: string;
}): Promise<SpeechSynthesisResult> {
  const rawWav = generateSyntheticMockWav(input.text);
  const { wavBuf, durationMs } = await normalizeAudioToWav48k(rawWav, 'wav');
  return {
    wavBase64: wavBuf.toString('base64'),
    mimeType: 'audio/wav',
    durationMs,
    isLocalFree: true,
    costMicroUsd: 0,
    costMicroCny: 0,
    modelId: 'synthetic-mock-speech',
    voiceId: input.voice || 'mock-cn-1',
  };
}

export function buildSpeechEstimate(input: {
  modelId: string;
  text?: string;
  durationMs?: number;
  isLocalFree?: boolean;
}): {
  modelId: string;
  units: number;
  unitKind: 'characters' | 'milliseconds';
  estimatedMicroUsd: number;
  estimatedMicroCny: number;
  isLocalFree: boolean;
  rateHint: string;
} {
  if (input.isLocalFree || input.modelId === 'macos-speech' || input.modelId === 'piper-local' || input.modelId === 'synthetic-mock-speech') {
    const units = input.durationMs !== undefined ? Math.max(0, Math.round(input.durationMs)) : (input.text?.length ?? 0);
    return {
      modelId: input.modelId,
      units,
      unitKind: input.durationMs !== undefined ? 'milliseconds' : 'characters',
      estimatedMicroUsd: 0,
      estimatedMicroCny: 0,
      isLocalFree: true,
      rateHint: '本机/测试零费用',
    };
  }
  if (input.durationMs !== undefined) {
    const ms = Math.max(0, Math.round(input.durationMs));
    // Azure Fast STT reference rate (~$0.36/hour)
    const usd = Math.ceil((ms / 3_600_000) * 360_000);
    return {
      modelId: input.modelId,
      units: ms,
      unitKind: 'milliseconds',
      estimatedMicroUsd: usd,
      estimatedMicroCny: Math.ceil(usd * 7.2),
      isLocalFree: false,
      rateHint: '按录音时长参考估算（实际以供应商账单为准）',
    };
  }
  const chars = Array.from(input.text ?? '').length;
  const perMillionMicros = isMiniMaxVoice(input.modelId)
    ? input.modelId.includes('hd')
      ? 100_000_000
      : 60_000_000
    : isOpenAiVoice(input.modelId)
      ? input.modelId.includes('hd')
        ? 30_000_000
        : 15_000_000
      : 16_000_000;
  const usd = Math.ceil((chars * perMillionMicros) / 1_000_000);
  return {
    modelId: input.modelId,
    units: chars,
    unitKind: 'characters',
    estimatedMicroUsd: usd,
    estimatedMicroCny: Math.ceil(usd * 7.2),
    isLocalFree: false,
    rateHint: '按字符数参考估算（实际以供应商账单为准）',
  };
}

export function buildSyntheticTranscript(input: {
  text?: string;
  durationMs?: number;
}): SpeechTranscriptResult {
  const sourceText = (input.text || '欢迎观看产品推广短视频').trim();
  const chars = Array.from(sourceText).filter((ch) => !/\s/.test(ch));
  const totalMs = Math.max(400, input.durationMs ?? chars.length * 220);
  const step = Math.max(60, Math.floor(totalMs / Math.max(1, chars.length)));
  const words = chars.map((ch, idx) => ({
    text: ch,
    startMs: idx * step,
    endMs: Math.min(totalMs, (idx + 1) * step),
  }));
  return {
    text: sourceText,
    words,
    cues: [{ startMs: 0, endMs: totalMs, text: sourceText }],
    durationMs: totalMs,
    isLocalFree: true,
    costMicroUsd: 0,
    costMicroCny: 0,
    modelId: 'synthetic-mock-stt',
  };
}

export function sanitizeDelivery(value: unknown) {
  return speechDelivery(value as { speed?: number; emotion?: 'calm' | 'happy' | 'sad' | 'angry' | 'fearful' | 'disgusted' | 'surprised' | 'fluent' } | undefined);
}
