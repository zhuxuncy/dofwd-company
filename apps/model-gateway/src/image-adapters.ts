import { deflateSync } from 'node:zlib';
import { detectMediaKind, type ImageAspectRatio } from '@dofwd-company/contracts';
import type { ProviderInvokeTarget } from './adapters.js';

export interface ReferenceImageInput {
  base64: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
}

export interface ProviderImageInput {
  prompt: string;
  aspectRatio?: ImageAspectRatio;
  referenceImageBase64?: string;
  referenceImageMimeType?: 'image/png' | 'image/jpeg' | 'image/webp';
  referenceImages?: ReferenceImageInput[];
  timeoutMs?: number;
}

const MAX_REFERENCE_IMAGES = 4;

function normalizeReferenceImages(input: ProviderImageInput): ReferenceImageInput[] {
  if (Array.isArray(input.referenceImages) && input.referenceImages.length > 0) {
    return input.referenceImages
      .filter((item) => Boolean(item?.base64 && item?.mimeType))
      .slice(0, MAX_REFERENCE_IMAGES);
  }
  if (input.referenceImageBase64 && input.referenceImageMimeType) {
    return [{ base64: input.referenceImageBase64, mimeType: input.referenceImageMimeType }];
  }
  return [];
}

export type ImageAdapterOutcome =
  | {
      outcome: 'succeeded';
      imageBase64: string;
      mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
      revisedPrompt?: string;
      imageCount?: number;
      latencyMs?: number;
    }
  | {
      outcome: 'failed';
      errorMessage: string;
    }
  | {
      outcome: 'unknown';
      errorMessage: string;
    };

const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const DEFAULT_IMAGE_TIMEOUT_MS = 180_000;

const QWEN_SYNC_MULTIMODAL_PATTERN = /^qwen-image|^wan2\.[6-9]-image|^wan[3-9].*image/i;

// Official DashScope 2K-tier recommended dimensions for qwen-image / wan2.6+ sync multimodal models.
const QWEN_HD_SIZE_MAP: Record<ImageAspectRatio, string> = {
  '1:1': '1328*1328',
  '3:4': '1140*1472',
  '4:3': '1472*1140',
  '16:9': '1664*928',
  '9:16': '928*1664',
};

// Conservative dimensions for legacy async Wanx text2image models.
const QWEN_LEGACY_SIZE_MAP: Record<ImageAspectRatio, string> = {
  '1:1': '1024*1024',
  '3:4': '768*1024',
  '4:3': '1024*768',
  '16:9': '1280*720',
  '9:16': '720*1280',
};

const OPENAI_GPT_IMAGE_SIZE_MAP: Record<ImageAspectRatio, string> = {
  '1:1': '1024x1024',
  '3:4': '1024x1536',
  '9:16': '1024x1536',
  '4:3': '1536x1024',
  '16:9': '1536x1024',
};

const OPENAI_DALLE3_SIZE_MAP: Record<ImageAspectRatio, string> = {
  '1:1': '1024x1024',
  '3:4': '1024x1792',
  '9:16': '1024x1792',
  '4:3': '1792x1024',
  '16:9': '1792x1024',
};

const MOCK_DIM_MAP: Record<ImageAspectRatio, { w: number; h: number }> = {
  '1:1': { w: 320, h: 320 },
  '3:4': { w: 240, h: 320 },
  '4:3': { w: 320, h: 240 },
  '16:9': { w: 384, h: 216 },
  '9:16': { w: 216, h: 384 },
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const lengthBuf = Buffer.alloc(4);
  lengthBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lengthBuf, typeBuf, data, crcBuf]);
}

function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Zero-dependency valid PNG generator for synthetic_mock testing & zero-cost demos.
 * Produces a crisp Tahoe Liquid Glass gradient canvas with subtle soft orbs.
 */
export function generateSyntheticMockPng(
  seedText: string,
  aspectRatio: ImageAspectRatio = '3:4',
): Buffer {
  const { w, h } = MOCK_DIM_MAP[aspectRatio] ?? MOCK_DIM_MAP['3:4'];
  const seed = hashSeed(seedText || 'dofwd-company');
  const palettes: Array<[[number, number, number], [number, number, number], [number, number, number]]> = [
    [[235, 242, 255], [164, 198, 255], [108, 92, 231]],
    [[236, 250, 248], [136, 224, 214], [52, 130, 246]],
    [[250, 240, 255], [218, 178, 255], [99, 102, 241]],
    [[255, 245, 235], [255, 206, 168], [234, 88, 12]],
  ];
  const [c0, c1, c2] = palettes[seed % palettes.length]!;
  const orb1x = (0.28 + ((seed % 37) / 100)) * w;
  const orb1y = (0.28 + (((seed >>> 6) % 30) / 100)) * h;
  const orb2x = (0.72 - (((seed >>> 11) % 25) / 100)) * w;
  const orb2y = (0.72 - (((seed >>> 16) % 25) / 100)) * h;
  const r1 = Math.min(w, h) * 0.48;
  const r2 = Math.min(w, h) * 0.42;

  const stride = 1 + w * 4;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // PNG filter type 0 (None)
    const ty = y / Math.max(1, h - 1);
    for (let x = 0; x < w; x += 1) {
      const tx = x / Math.max(1, w - 1);
      const diag = 0.55 * tx + 0.45 * ty;
      let r = c0[0] + (c1[0] - c0[0]) * diag;
      let g = c0[1] + (c1[1] - c0[1]) * diag;
      let b = c0[2] + (c1[2] - c0[2]) * diag;

      const d1 = Math.hypot(x - orb1x, y - orb1y) / r1;
      if (d1 < 1) {
        const w1 = (1 - d1) * (1 - d1) * 0.58;
        r = r * (1 - w1) + c2[0] * w1;
        g = g * (1 - w1) + c2[1] * w1;
        b = b * (1 - w1) + c2[2] * w1;
      }
      const d2 = Math.hypot(x - orb2x, y - orb2y) / r2;
      if (d2 < 1) {
        const w2 = (1 - d2) * (1 - d2) * 0.45;
        r = r * (1 - w2) + 255 * w2;
        g = g * (1 - w2) + 255 * w2;
        b = b * (1 - w2) + 255 * w2;
      }

      // Soft frosted card frame inside the center to resemble a clean product cover
      const padX = w * 0.12;
      const padY = h * 0.16;
      if (x >= padX && x <= w - padX && y >= padY && y <= h - padY) {
        const border = x < padX + 2 || x > w - padX - 2 || y < padY + 2 || y > h - padY - 2;
        const mix = border ? 0.65 : 0.24;
        r = r * (1 - mix) + 255 * mix;
        g = g * (1 - mix) + 255 * mix;
        b = b * (1 - mix) + 255 * mix;
      }

      const px = rowStart + 1 + x * 4;
      raw[px] = Math.max(0, Math.min(255, Math.round(r)));
      raw[px + 1] = Math.max(0, Math.min(255, Math.round(g)));
      raw[px + 2] = Math.max(0, Math.min(255, Math.round(b)));
      raw[px + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const idat = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function detectImageMime(buffer: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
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

async function downloadSafeRemoteImage(
  rawUrl: string,
  timeoutMs = 45_000,
): Promise<{ buffer: Buffer; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('上游返回的图片 URL 格式不合法');
  }
  if (parsed.protocol !== 'https:' || isBlockedHost(parsed.hostname)) {
    throw new Error('拒绝访问非 HTTPS 或内网图片地址');
  }

  const res = await fetch(parsed.toString(), { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    throw new Error(`下载生成图片失败（HTTP ${res.status}）`);
  }
  const declaredLen = Number(res.headers.get('content-length') ?? '0');
  if (declaredLen > MAX_IMAGE_BYTES) {
    throw new Error('生成图片体积超过 12MB 上限');
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
    throw new Error('生成图片体积为空或超过 12MB 上限');
  }
  const mimeType = detectImageMime(buffer);
  if (!mimeType) {
    throw new Error('上游返回的数据不是合法 PNG / JPG / WebP 图片');
  }
  return { buffer, mimeType };
}

function isTimeoutOrNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === 'AbortError' ||
    error.name === 'TimeoutError' ||
    error.name === 'TypeError' ||
    /timeout|aborted|fetch failed|econnreset|socket/i.test(error.message)
  );
}

function extractQwenImageUrl(payload: Record<string, unknown>): string | null {
  const output = payload.output as Record<string, unknown> | undefined;
  if (!output) return null;
  const results = output.results as Array<{ url?: string }> | undefined;
  if (Array.isArray(results) && typeof results[0]?.url === 'string') {
    return results[0].url;
  }
  const choices = output.choices as Array<{ message?: { content?: Array<{ image?: string; url?: string }> } }> | undefined;
  const content = choices?.[0]?.message?.content;
  if (Array.isArray(content)) {
    for (const part of content) {
      if (typeof part.image === 'string' && part.image.startsWith('http')) return part.image;
      if (typeof part.url === 'string' && part.url.startsWith('http')) return part.url;
    }
  }
  return null;
}

async function generateQwenImage(
  target: ProviderInvokeTarget,
  input: ProviderImageInput,
): Promise<ImageAdapterOutcome> {
  const origin = new URL(target.baseUrl || 'https://dashscope.aliyuncs.com').origin;
  const authHeaders: Record<string, string> = { 'content-type': 'application/json' };
  if (target.apiKey) authHeaders.authorization = `Bearer ${target.apiKey}`;

  const isSyncMultimodal = QWEN_SYNC_MULTIMODAL_PATTERN.test(target.model);
  const ratio = input.aspectRatio ?? '3:4';
  const size = isSyncMultimodal ? QWEN_HD_SIZE_MAP[ratio] : QWEN_LEGACY_SIZE_MAP[ratio];
  const endpoint = isSyncMultimodal
    ? `${origin}/api/v1/services/aigc/multimodal-generation/generation`
    : `${origin}/api/v1/services/aigc/text2image/image-synthesis`;

  const refs = normalizeReferenceImages(input);
  const firstRef = refs[0];
  const body = isSyncMultimodal
    ? {
        model: target.model,
        input: {
          messages: [
            {
              role: 'user',
              content:
                refs.length > 0
                  ? [
                      ...refs.map((ref) => ({
                        image: `data:${ref.mimeType};base64,${ref.base64}`,
                      })),
                      { text: input.prompt },
                    ]
                  : [{ text: input.prompt }],
            },
          ],
        },
        parameters: { size, n: 1 },
      }
    : {
        model: target.model,
        input: {
          prompt: input.prompt,
          ...(firstRef
            ? { ref_img: `data:${firstRef.mimeType};base64,${firstRef.base64}` }
            : {}),
        },
        parameters: { size, n: 1 },
      };

  const headers = isSyncMultimodal ? authHeaders : { ...authHeaders, 'X-DashScope-Async': 'enable' };

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(input.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS),
    });
    const rawText = await response.text();
    if (!response.ok) {
      return {
        outcome: 'failed',
        errorMessage: `千问生图接口返回 HTTP ${response.status}：${rawText.slice(0, 240)}`,
      };
    }

    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    const immediateUrl = extractQwenImageUrl(parsed);
    if (immediateUrl) {
      const downloaded = await downloadSafeRemoteImage(immediateUrl);
      return {
        outcome: 'succeeded',
        imageBase64: downloaded.buffer.toString('base64'),
        mimeType: downloaded.mimeType,
      };
    }

    const output = parsed.output as Record<string, unknown> | undefined;
    const taskId = typeof output?.task_id === 'string' ? output.task_id : null;
    if (!taskId) {
      return {
        outcome: 'failed',
        errorMessage: `千问生图未返回图片或任务 ID：${rawText.slice(0, 200)}`,
      };
    }

    const deadline = Date.now() + (input.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS);
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1500));
      const pollRes = await fetch(`${origin}/api/v1/tasks/${encodeURIComponent(taskId)}`, {
        headers: target.apiKey ? { authorization: `Bearer ${target.apiKey}` } : {},
        signal: AbortSignal.timeout(15_000),
      });
      const pollText = await pollRes.text();
      if (!pollRes.ok) {
        return {
          outcome: 'failed',
          errorMessage: `查询千问生图任务失败（HTTP ${pollRes.status}）：${pollText.slice(0, 200)}`,
        };
      }
      const pollJson = JSON.parse(pollText) as Record<string, unknown>;
      const pollOutput = pollJson.output as Record<string, unknown> | undefined;
      const status = String(pollOutput?.task_status ?? '');
      if (status === 'SUCCEEDED') {
        const imageUrl = extractQwenImageUrl(pollJson);
        if (!imageUrl) {
          return { outcome: 'failed', errorMessage: '千问生图已完成但未返回图片地址' };
        }
        const downloaded = await downloadSafeRemoteImage(imageUrl);
        return {
          outcome: 'succeeded',
          imageBase64: downloaded.buffer.toString('base64'),
          mimeType: downloaded.mimeType,
        };
      }
      if (status === 'FAILED' || status === 'CANCELED') {
        const msg = String(pollOutput?.message ?? pollOutput?.code ?? status);
        return { outcome: 'failed', errorMessage: `千问生图失败：${msg}` };
      }
    }

    return { outcome: 'unknown', errorMessage: '千问生图轮询超时，结果不确定，请勿盲目重复扣费' };
  } catch (error) {
    if (isTimeoutOrNetworkError(error)) {
      return {
        outcome: 'unknown',
        errorMessage: `千问生图网络或超时异常（结果不确定）：${error instanceof Error ? error.message : String(error)}`,
      };
    }
    return { outcome: 'failed', errorMessage: error instanceof Error ? error.message : String(error) };
  }
}

async function generateOpenAiImage(
  target: ProviderInvokeTarget,
  input: ProviderImageInput,
): Promise<ImageAdapterOutcome> {
  const baseUrl = target.baseUrl.replace(/\/$/, '');
  const ratio = input.aspectRatio ?? '3:4';
  const isDalle = /^dall-e-/i.test(target.model);
  const size = isDalle ? OPENAI_DALLE3_SIZE_MAP[ratio] : OPENAI_GPT_IMAGE_SIZE_MAP[ratio];
  const refs = normalizeReferenceImages(input);
  const canUseEdits = refs.length > 0 && !/^dall-e-3/i.test(target.model);
  const endpoint = canUseEdits ? `${baseUrl}/images/edits` : `${baseUrl}/images/generations`;

  const headers: Record<string, string> = {};
  if (target.apiKey) headers.authorization = `Bearer ${target.apiKey}`;
  let requestBody: string | FormData;

  if (canUseEdits) {
    const form = new FormData();
    form.append('model', target.model);
    form.append('prompt', input.prompt);
    form.append('n', '1');
    form.append('size', size);
    const fieldName = refs.length > 1 ? 'image[]' : 'image';
    refs.forEach((ref, idx) => {
      const refBuf = Buffer.from(ref.base64, 'base64');
      const ext = ref.mimeType === 'image/jpeg' ? 'jpg' : ref.mimeType === 'image/webp' ? 'webp' : 'png';
      const filename = refs.length > 1 ? `reference-${idx + 1}.${ext}` : `reference.${ext}`;
      form.append(fieldName, new Blob([new Uint8Array(refBuf)], { type: ref.mimeType }), filename);
    });
    requestBody = form;
  } else {
    headers['content-type'] = 'application/json';
    const payload: Record<string, unknown> = {
      model: target.model,
      prompt: input.prompt,
      n: 1,
      size,
    };
    if (isDalle) {
      payload.response_format = 'b64_json';
    }
    requestBody = JSON.stringify(payload);
  }

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: requestBody,
      signal: AbortSignal.timeout(input.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS),
    });
    const rawText = await response.text();
    if (!response.ok) {
      return {
        outcome: 'failed',
        errorMessage: `OpenAI 生图接口返回 HTTP ${response.status}：${rawText.slice(0, 240)}`,
      };
    }
    const parsed = JSON.parse(rawText) as {
      data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>;
    };
    const item = parsed.data?.[0];
    if (item?.b64_json) {
      const buf = Buffer.from(item.b64_json, 'base64');
      const mimeType = detectImageMime(buf) ?? 'image/png';
      return {
        outcome: 'succeeded',
        imageBase64: buf.toString('base64'),
        mimeType,
        revisedPrompt: item.revised_prompt,
      };
    }
    if (item?.url) {
      const downloaded = await downloadSafeRemoteImage(item.url);
      return {
        outcome: 'succeeded',
        imageBase64: downloaded.buffer.toString('base64'),
        mimeType: downloaded.mimeType,
        revisedPrompt: item.revised_prompt,
      };
    }
    return { outcome: 'failed', errorMessage: 'OpenAI 生图响应中未包含图片数据' };
  } catch (error) {
    if (isTimeoutOrNetworkError(error)) {
      return {
        outcome: 'unknown',
        errorMessage: `OpenAI 生图网络或超时异常（结果不确定）：${error instanceof Error ? error.message : String(error)}`,
      };
    }
    return { outcome: 'failed', errorMessage: error instanceof Error ? error.message : String(error) };
  }
}

async function generateGeminiImage(
  target: ProviderInvokeTarget,
  input: ProviderImageInput,
): Promise<ImageAdapterOutcome> {
  const base = (target.baseUrl || 'https://generativelanguage.googleapis.com').replace(/\/$/, '');
  const refs = normalizeReferenceImages(input);
  const useMultimodalRef = refs.length > 0 && /^gemini-/i.test(target.model);
  const endpoint = useMultimodalRef
    ? `${base}/v1beta/models/${encodeURIComponent(target.model)}:generateContent`
    : `${base}/v1beta/models/${encodeURIComponent(target.model)}:predict`;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (target.apiKey) headers['x-goog-api-key'] = target.apiKey;

  const payload = useMultimodalRef
    ? {
        contents: [
          {
            role: 'user',
            parts: [
              ...refs.map((ref) => ({
                inlineData: {
                  mimeType: ref.mimeType,
                  data: ref.base64,
                },
              })),
              { text: input.prompt },
            ],
          },
        ],
        generationConfig: { responseModalities: ['IMAGE', 'TEXT'] },
      }
    : {
        instances: [{ prompt: input.prompt }],
        parameters: { sampleCount: 1, aspectRatio: input.aspectRatio ?? '3:4' },
      };

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(input.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS),
    });
    const rawText = await response.text();
    if (!response.ok) {
      return {
        outcome: 'failed',
        errorMessage: `Gemini 生图接口返回 HTTP ${response.status}：${rawText.slice(0, 240)}`,
      };
    }
    const parsed = JSON.parse(rawText) as {
      predictions?: Array<{ bytesBase64Encoded?: string; mimeType?: string }>;
      candidates?: Array<{
        content?: {
          parts?: Array<{ inlineData?: { data?: string; mimeType?: string } }>;
        };
      }>;
    };
    const inlinePart = parsed.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
    const b64 = inlinePart?.inlineData?.data ?? parsed.predictions?.[0]?.bytesBase64Encoded;
    if (!b64) {
      return { outcome: 'failed', errorMessage: 'Gemini 生图响应中未包含图片数据' };
    }
    const buf = Buffer.from(b64, 'base64');
    const mimeType = detectImageMime(buf) ?? 'image/png';
    return {
      outcome: 'succeeded',
      imageBase64: buf.toString('base64'),
      mimeType,
    };
  } catch (error) {
    if (isTimeoutOrNetworkError(error)) {
      return {
        outcome: 'unknown',
        errorMessage: `Gemini 生图网络或超时异常（结果不确定）：${error instanceof Error ? error.message : String(error)}`,
      };
    }
    return { outcome: 'failed', errorMessage: error instanceof Error ? error.message : String(error) };
  }
}

export async function generateProviderImage(
  target: ProviderInvokeTarget,
  input: ProviderImageInput,
): Promise<ImageAdapterOutcome> {
  const startedAt = Date.now();
  const vendor = target.vendor ?? target.providerKind;
  if (target.purposeScope !== 'image' && detectMediaKind(vendor, target.model) !== 'image') {
    return {
      outcome: 'failed',
      errorMessage: '所选模型不是图片生成模型，请在模型配置中选择生图模型',
    };
  }

  if (target.providerKind === 'synthetic_mock' || vendor === 'synthetic_mock') {
    const refs = normalizeReferenceImages(input);
    const refSeed =
      refs.length > 0
        ? `:refs:${refs.length}:${refs.map((r) => `${r.base64.slice(0, 24)}:${r.base64.length}`).join('|')}`
        : '';
    const png = generateSyntheticMockPng(`${input.prompt}${refSeed}`, input.aspectRatio ?? '3:4');
    return {
      outcome: 'succeeded',
      imageBase64: png.toString('base64'),
      mimeType: 'image/png',
      imageCount: 1,
      latencyMs: Date.now() - startedAt,
    };
  }

  let outcome: ImageAdapterOutcome;
  if (vendor === 'qwen') {
    outcome = await generateQwenImage(target, input);
  } else if (target.providerKind === 'gemini' || vendor === 'gemini') {
    outcome = await generateGeminiImage(target, input);
  } else if (target.providerKind === 'openai_compatible') {
    outcome = await generateOpenAiImage(target, input);
  } else {
    return {
      outcome: 'failed',
      errorMessage: `当前厂商 ${vendor} 暂不支持图片生成接口`,
    };
  }

  if (outcome.outcome === 'succeeded') {
    return {
      ...outcome,
      imageCount: outcome.imageCount ?? 1,
      latencyMs: outcome.latencyMs ?? Date.now() - startedAt,
    };
  }
  return outcome;
}
