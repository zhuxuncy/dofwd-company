import { detectMediaKind } from '@dofwd-company/contracts';
import type { ProviderInvokeTarget } from './adapters.js';

export type MediaAdapterOutcome =
  | {
      outcome: 'succeeded';
      mediaBase64: string;
      mimeType: string;
      durationSeconds: number;
      latencyMs: number;
    }
  | {
      outcome: 'failed';
      errorMessage: string;
    }
  | {
      outcome: 'unknown';
      errorMessage: string;
    };

const MAX_VIDEO_BYTES = 25 * 1024 * 1024;
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;

// Minimal valid H.264/MP4 (baseline profile, 320x180, 1.5s solid indigo frame) generated with ffmpeg.
// Guarantees native `<video controls>` decoding and playback in Chromium/Safari without external deps.
const SYNTHETIC_MOCK_MP4_BASE64 =
  'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAN/bW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAABf4AAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAqp0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAABf4AAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAUAAAAC0AAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAX+AAAAAAABAAAAAAIibWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAA8AAAAXABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABzW1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAY1zdGJsAAAAuXN0c2QAAAAAAAAAAQAAAKlhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAUAAtABIAAAASAAAAAAAAAABFUxhdmM2MS4xOS4xMDEgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAAL2F2Y0MBQsAe/+EAF2dCwB7aBQZ+fARAAAADAEAAAAeDxYuoAQAFaM4DnIAAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAAVRgAAAAAAAAAYc3R0cwAAAAAAAAABAAAAFwAABAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAABxzdHNjAAAAAAAAAAEAAAABAAAAFwAAAAEAAABwc3RzegAAAAAAAAAAAAAAFwAAAyIAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAAFHN0Y28AAAAAAAAAAQAAA68AAABhdWR0YQAAAFltZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAACxpbHN0AAAAJKl0b28AAAAcZGF0YQAAAAEAAAAATGF2ZjYxLjcuMTAwAAAACGZyZWUAAAQcbWRhdAAAAlQGBf//UNxF6b3m2Ui3lizYINkj7u94MjY0IC0gY29yZSAxNjQgcjMxMDggMzFlMTlmOSAtIEguMjY0L01QRUctNCBBVkMgY29kZWMgLSBDb3B5bGVmdCAyMDAzLTIwMjMgLSBodHRwOi8vd3d3LnZpZGVvbGFuLm9yZy94MjY0Lmh0bWwgLSBvcHRpb25zOiBjYWJhYz0wIHJlZj0xIGRlYmxvY2s9MDowOjAgYW5hbHlzZT0wOjAgbWU9ZGlhIHN1Ym1lPTAgcHN5PTEgcHN5X3JkPTEuMDA6MC4wMCBtaXhlZF9yZWY9MCBtZV9yYW5nZT0xNiBjaHJvbWFfbWU9MSB0cmVsbGlzPTAgOHg4ZGN0PTAgY3FtPTAgZGVhZHpvbmU9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9tYV9xcF9vZmZzZXQ9MCB0aHJlYWRzPTYgbG9va2FoZWFkX3RocmVhZHM9MSBzbGljZWRfdGhyZWFkcz0wIG5yPTAgZGVjaW1hdGU9MSBpbnRlcmxhY2VkPTAgYmx1cmF5X2NvbXBhdD0wIGNvbnN0cmFpbmVkX2ludHJhPTAgYmZyYW1lcz0wIHdlaWdodHA9MCBrZXlpbnQ9MjUwIGtleWludF9taW49MTUgc2NlbmVjdXQ9MCBpbnRyYV9yZWZyZXNoPTAgcmM9Y3JmIG1idHJlZT0wIGNyZj00MC4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTAAgAAAAMZliIQ6EYoABeOAAIAEdk5OTk5OTk5OTk5OTk5OTk5OTk6666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666668AAAAHQZogMoB4wAAAAAdBmkA2gHjAAAAAB0GaYDaAeMAAAAAHQZqANoB4wAAAAAdBmqA2gHjAAAAAB0GawDaAeMAAAAAHQZrgNoB4wAAAAAdBmwA2gHjAAAAAB0GbIDaAeMAAAAAHQZtANoB4wAAAAAdBm2A2gHjAAAAAB0GbgDaAeMAAAAAHQZugNoB4wAAAAAdBm8A2gHjAAAAAB0Gb4DaAeMAAAAAHQZoANoB4wAAAAAdBmiA2gHjAAAAAB0GaQDaAeMAAAAAHQZpgNoB4wAAAAAdBmoA2gHjAAAAAB0GaoDaAeMAAAAAHQZrANoB4wA==';

function isTimeoutOrNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === 'AbortError' ||
    error.name === 'TimeoutError' ||
    error.name === 'TypeError' ||
    /timeout|aborted|fetch failed|econnreset|socket/i.test(error.message)
  );
}

function isBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (!lower || lower === 'localhost' || lower.endsWith('.local') || lower === '::1' || lower === '[::1]') {
    return true;
  }
  if (/^127\.|^10\.|^169\.254\.|^192\.168\.|^0\./.test(lower)) return true;
  const m172 = /^172\.(\d{1,3})\./.exec(lower);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  return false;
}

async function downloadSafeRemoteMedia(rawUrl: string, maxBytes: number, timeoutMs = 45_000): Promise<Buffer> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('上游返回的媒体 URL 格式不合法');
  }
  if (parsed.protocol !== 'https:' || isBlockedHost(parsed.hostname)) {
    throw new Error('拒绝访问非 HTTPS 或内网媒体地址');
  }
  const res = await fetch(parsed.toString(), { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    throw new Error(`下载生成媒体失败（HTTP ${res.status}）`);
  }
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (declared > maxBytes) {
    throw new Error('生成媒体体积超过允许上限');
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0 || buf.length > maxBytes) {
    throw new Error('生成媒体体积为空或超过允许上限');
  }
  return buf;
}

/**
 * Generates a pure-Buffer 16-bit PCM mono WAV chime (~1.2s, 22050Hz) for zero-cost
 * `synthetic_mock` audio generation and playable `<audio controls>` verification.
 */
export function generateSyntheticMockWav(seedText: string): Buffer {
  const sampleRate = 22050;
  const durationSec = 1.2;
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  const hash = [...seedText].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const f1 = 440 + (hash % 120);
  const f2 = f1 * 1.25;
  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const freq = t < durationSec * 0.5 ? f1 : f2;
    const env = Math.sin(Math.PI * Math.min(1, t / durationSec)) * 0.25;
    const sample = Math.round(Math.sin(2 * Math.PI * freq * t) * env * 32767);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

export function generateSyntheticMockMp4(): Buffer {
  return Buffer.from(SYNTHETIC_MOCK_MP4_BASE64, 'base64');
}

export async function generateProviderAudio(
  target: ProviderInvokeTarget,
  input: {
    text: string;
    voice?: string;
    delivery?: { speed?: number; emotion?: string };
    timeoutMs?: number;
  },
): Promise<MediaAdapterOutcome> {
  const startedAt = Date.now();
  const vendor = target.vendor ?? target.providerKind;
  if (target.purposeScope !== 'audio' && detectMediaKind(vendor, target.model) !== 'audio') {
    return {
      outcome: 'failed',
      errorMessage: '所选模型不是音频/语音模型，请在公司模型配置中选择语音模型',
    };
  }

  if (target.providerKind === 'synthetic_mock' || vendor === 'synthetic_mock') {
    const wav = generateSyntheticMockWav(input.text);
    return {
      outcome: 'succeeded',
      mediaBase64: wav.toString('base64'),
      mimeType: 'audio/wav',
      durationSeconds: 1,
      latencyMs: Date.now() - startedAt,
    };
  }

  if (!target.apiKey) {
    return { outcome: 'failed', errorMessage: '未配置音频模型 API Key' };
  }

  try {
    if (vendor === 'minimax') {
      const endpoint = `${target.baseUrl.replace(/\/$/, '')}/t2a_v2`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${target.apiKey}`,
        },
        body: JSON.stringify({
          model: target.model,
          text: input.text,
          voice_setting: {
            voice_id: input.voice || 'male-qn-qingse',
            speed: input.delivery?.speed ?? 1,
            vol: 1,
            pitch: 0,
            ...(input.delivery?.emotion ? { emotion: input.delivery.emotion } : {}),
          },
          audio_setting: { format: 'mp3', sample_rate: 32000 },
        }),
        signal: AbortSignal.timeout(input.timeoutMs ?? 60_000),
      });
      const raw = await res.text();
      if (!res.ok) {
        return { outcome: 'failed', errorMessage: `MiniMax 语音返回 HTTP ${res.status}：${raw.slice(0, 220)}` };
      }
      const parsed = JSON.parse(raw) as {
        base_resp?: { status_code?: number; status_msg?: string };
        data?: { audio?: string };
        extra_info?: { audio_length?: number };
      };
      if (parsed.base_resp?.status_code && parsed.base_resp.status_code !== 0) {
        return { outcome: 'failed', errorMessage: `MiniMax 语音失败：${parsed.base_resp.status_msg || '未知错误'}` };
      }
      const audioHex = parsed.data?.audio;
      if (!audioHex) {
        return { outcome: 'failed', errorMessage: 'MiniMax 语音未返回音频数据' };
      }
      const buf = Buffer.from(audioHex, 'hex');
      if (buf.length === 0 || buf.length > MAX_AUDIO_BYTES) {
        return { outcome: 'failed', errorMessage: 'MiniMax 返回音频体积异常' };
      }
      return {
        outcome: 'succeeded',
        mediaBase64: buf.toString('base64'),
        mimeType: 'audio/mpeg',
        durationSeconds: Math.max(1, Math.round((parsed.extra_info?.audio_length ?? 1000) / 1000)),
        latencyMs: Date.now() - startedAt,
      };
    }

    if (vendor === 'qwen') {
      const origin = new URL(target.baseUrl || 'https://dashscope.aliyuncs.com').origin;
      const endpoint = `${origin}/api/v1/services/aigc/multimodal-generation/generation`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${target.apiKey}`,
        },
        body: JSON.stringify({
          model: target.model,
          input: { text: input.text, voice: input.voice || 'Cherry' },
        }),
        signal: AbortSignal.timeout(input.timeoutMs ?? 60_000),
      });
      const raw = await res.text();
      if (!res.ok) {
        return { outcome: 'failed', errorMessage: `千问语音返回 HTTP ${res.status}：${raw.slice(0, 220)}` };
      }
      const parsed = JSON.parse(raw) as { output?: { audio?: { url?: string; data?: string } } };
      const audioUrl = parsed.output?.audio?.url;
      const audioB64 = parsed.output?.audio?.data;
      if (audioB64) {
        return {
          outcome: 'succeeded',
          mediaBase64: audioB64,
          mimeType: 'audio/wav',
          durationSeconds: Math.max(1, Math.ceil(input.text.length / 4)),
          latencyMs: Date.now() - startedAt,
        };
      }
      if (audioUrl) {
        const buf = await downloadSafeRemoteMedia(audioUrl, MAX_AUDIO_BYTES);
        return {
          outcome: 'succeeded',
          mediaBase64: buf.toString('base64'),
          mimeType: 'audio/wav',
          durationSeconds: Math.max(1, Math.ceil(input.text.length / 4)),
          latencyMs: Date.now() - startedAt,
        };
      }
      return { outcome: 'failed', errorMessage: '千问语音未返回可下载音频地址或数据' };
    }

    // OpenAI-compatible /audio/speech
    const endpoint = `${target.baseUrl.replace(/\/$/, '')}/audio/speech`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${target.apiKey}`,
      },
      body: JSON.stringify({
        model: target.model,
        input: input.text,
        voice: input.voice || 'alloy',
        response_format: 'mp3',
      }),
      signal: AbortSignal.timeout(input.timeoutMs ?? 60_000),
    });
    if (!res.ok) {
      const raw = await res.text().catch(() => '');
      return { outcome: 'failed', errorMessage: `语音合成接口返回 HTTP ${res.status}：${raw.slice(0, 220)}` };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > MAX_AUDIO_BYTES) {
      return { outcome: 'failed', errorMessage: '返回音频体积为空或超过上限' };
    }
    return {
      outcome: 'succeeded',
      mediaBase64: buf.toString('base64'),
      mimeType: 'audio/mpeg',
      durationSeconds: Math.max(1, Math.ceil(input.text.length / 4)),
      latencyMs: Date.now() - startedAt,
    };
  } catch (error) {
    if (isTimeoutOrNetworkError(error)) {
      return {
        outcome: 'unknown',
        errorMessage: `语音生成网络或超时异常（结果不确定）：${error instanceof Error ? error.message : String(error)}`,
      };
    }
    return { outcome: 'failed', errorMessage: error instanceof Error ? error.message : String(error) };
  }
}

export async function generateProviderVideo(
  target: ProviderInvokeTarget,
  input: {
    prompt: string;
    durationSeconds?: number;
    firstFrameBase64?: string;
    firstFrameMimeType?: string;
    aspectRatio?: 'landscape' | 'portrait';
    timeoutMs?: number;
  },
): Promise<MediaAdapterOutcome> {
  const startedAt = Date.now();
  const vendor = target.vendor ?? target.providerKind;
  if (target.purposeScope !== 'video' && detectMediaKind(vendor, target.model) !== 'video') {
    return {
      outcome: 'failed',
      errorMessage: '所选模型不是视频生成模型，请在公司模型配置中选择视频模型',
    };
  }

  if (target.providerKind === 'synthetic_mock' || vendor === 'synthetic_mock') {
    const mp4 = generateSyntheticMockMp4();
    return {
      outcome: 'succeeded',
      mediaBase64: mp4.toString('base64'),
      mimeType: 'video/mp4',
      durationSeconds: 2,
      latencyMs: Date.now() - startedAt,
    };
  }

  if (!target.apiKey) {
    return { outcome: 'failed', errorMessage: '未配置视频模型 API Key' };
  }

  const deadline = Date.now() + (input.timeoutMs ?? 150_000);
  try {
    if (vendor === 'qwen') {
      const origin = new URL(target.baseUrl || 'https://dashscope.aliyuncs.com').origin;
      const createRes = await fetch(`${origin}/api/v1/services/aigc/video-generation/video-synthesis`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${target.apiKey}`,
          'X-DashScope-Async': 'enable',
        },
        body: JSON.stringify({
          model: target.model,
          input: {
            prompt: input.prompt,
            ...(input.firstFrameBase64
              ? {
                  img_url: `data:${input.firstFrameMimeType || 'image/png'};base64,${input.firstFrameBase64}`,
                }
              : {}),
          },
          parameters: {
            duration: input.durationSeconds ?? 5,
            size: input.aspectRatio === 'landscape' ? '1280*720' : '720*1280',
            prompt_extend: false,
          },
        }),
        signal: AbortSignal.timeout(30_000),
      });
      const createRaw = await createRes.text();
      if (!createRes.ok) {
        return { outcome: 'failed', errorMessage: `万相视频返回 HTTP ${createRes.status}：${createRaw.slice(0, 220)}` };
      }
      const createJson = JSON.parse(createRaw) as { output?: { task_id?: string } };
      const taskId = createJson.output?.task_id;
      if (!taskId) {
        return { outcome: 'failed', errorMessage: '万相视频未返回 task_id' };
      }
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 2500));
        const pollRes = await fetch(`${origin}/api/v1/tasks/${encodeURIComponent(taskId)}`, {
          headers: { authorization: `Bearer ${target.apiKey}` },
          signal: AbortSignal.timeout(15_000),
        });
        const pollRaw = await pollRes.text();
        if (!pollRes.ok) {
          return { outcome: 'failed', errorMessage: `万相视频轮询失败（HTTP ${pollRes.status}）` };
        }
        const pollJson = JSON.parse(pollRaw) as {
          output?: { task_status?: string; video_url?: string; message?: string };
        };
        const status = pollJson.output?.task_status ?? '';
        if (status === 'SUCCEEDED' && pollJson.output?.video_url) {
          const buf = await downloadSafeRemoteMedia(pollJson.output.video_url, MAX_VIDEO_BYTES);
          return {
            outcome: 'succeeded',
            mediaBase64: buf.toString('base64'),
            mimeType: 'video/mp4',
            durationSeconds: input.durationSeconds ?? 5,
            latencyMs: Date.now() - startedAt,
          };
        }
        if (status === 'FAILED' || status === 'CANCELED') {
          return { outcome: 'failed', errorMessage: `万相视频生成失败：${pollJson.output?.message ?? status}` };
        }
      }
      return { outcome: 'unknown', errorMessage: '万相视频生成超时（结果不确定），请勿盲目重复提交' };
    }

    if (vendor === 'minimax') {
      const base = target.baseUrl.replace(/\/$/, '');
      const createRes = await fetch(`${base}/video_generation`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${target.apiKey}`,
        },
        body: JSON.stringify({
          model: target.model,
          prompt: input.prompt,
          duration: input.durationSeconds ?? 6,
          prompt_optimizer: false,
          ...(input.firstFrameBase64
            ? {
                first_frame_image: `data:${input.firstFrameMimeType || 'image/png'};base64,${input.firstFrameBase64}`,
              }
            : {}),
        }),
        signal: AbortSignal.timeout(30_000),
      });
      const createRaw = await createRes.text();
      if (!createRes.ok) {
        return { outcome: 'failed', errorMessage: `MiniMax 视频返回 HTTP ${createRes.status}：${createRaw.slice(0, 220)}` };
      }
      const createJson = JSON.parse(createRaw) as {
        task_id?: string | number;
        base_resp?: { status_code?: number; status_msg?: string };
      };
      if (createJson.base_resp?.status_code && createJson.base_resp.status_code !== 0) {
        return { outcome: 'failed', errorMessage: `MiniMax 视频失败：${createJson.base_resp.status_msg ?? '未知错误'}` };
      }
      const taskId = createJson.task_id ? String(createJson.task_id) : '';
      if (!taskId) {
        return { outcome: 'failed', errorMessage: 'MiniMax 视频未返回 task_id' };
      }
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 3000));
        const pollRes = await fetch(`${base}/query/video_generation?task_id=${encodeURIComponent(taskId)}`, {
          headers: { authorization: `Bearer ${target.apiKey}` },
          signal: AbortSignal.timeout(15_000),
        });
        const pollJson = (await pollRes.json()) as {
          status?: string;
          file_id?: string | number;
        };
        if (pollJson.status === 'Success' && pollJson.file_id) {
          const metaRes = await fetch(`${base}/files/retrieve?file_id=${encodeURIComponent(String(pollJson.file_id))}`, {
            headers: { authorization: `Bearer ${target.apiKey}` },
            signal: AbortSignal.timeout(15_000),
          });
          const metaJson = (await metaRes.json()) as { file?: { download_url?: string } };
          const dlUrl = metaJson.file?.download_url;
          if (!dlUrl) {
            return { outcome: 'failed', errorMessage: 'MiniMax 视频未返回下载地址' };
          }
          const buf = await downloadSafeRemoteMedia(dlUrl, MAX_VIDEO_BYTES);
          return {
            outcome: 'succeeded',
            mediaBase64: buf.toString('base64'),
            mimeType: 'video/mp4',
            durationSeconds: input.durationSeconds ?? 6,
            latencyMs: Date.now() - startedAt,
          };
        }
        if (pollJson.status === 'Fail') {
          return { outcome: 'failed', errorMessage: 'MiniMax 视频生成失败' };
        }
      }
      return { outcome: 'unknown', errorMessage: 'MiniMax 视频生成超时（结果不确定），请勿盲目重复提交' };
    }

    return { outcome: 'failed', errorMessage: `当前厂商 ${vendor} 暂不支持视频生成接口` };
  } catch (error) {
    if (isTimeoutOrNetworkError(error)) {
      return {
        outcome: 'unknown',
        errorMessage: `视频生成网络或超时异常（结果不确定）：${error instanceof Error ? error.message : String(error)}`,
      };
    }
    return { outcome: 'failed', errorMessage: error instanceof Error ? error.message : String(error) };
  }
}
