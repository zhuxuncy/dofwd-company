import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { DomainError } from '@dofwd-company/contracts';
import type { LoadedRasterImage } from './visual-assets-helper.js';

const execFileAsync = promisify(execFile);
const TRANSCODE_TIMEOUT_MS = 15_000;
const MAX_TRANSCODED_PNG_BYTES = 16 * 1024 * 1024;

function isValidPngBuffer(buf: Buffer): boolean {
  return (
    buf.length >= 8 &&
    buf.length <= MAX_TRANSCODED_PNG_BYTES &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  );
}

async function runTranscoder(bin: string, args: string[]): Promise<void> {
  await execFileAsync(bin, args, {
    timeout: TRANSCODE_TIMEOUT_MS,
    maxBuffer: 2 * 1024 * 1024,
  });
}

/**
 * Transcodes a WebP raster image buffer into PNG so `@resvg/resvg-js` can render it reliably.
 * `@resvg/resvg-js` silently draws blank pixels for `data:image/webp` SVG `<image>` tags.
 */
export async function transcodeWebpToPng(buffer: Buffer): Promise<Buffer> {
  if (buffer.length === 0) {
    throw new DomainError('VALIDATION_ERROR', 'WebP 图片内容为空，无法转码为 PNG', {
      operation: 'visual.image.transcode_webp',
    });
  }

  const workDir = mkdtempSync(join(tmpdir(), 'dofwd-webp-'));
  const inWebp = join(workDir, 'in.webp');
  const outPng = join(workDir, 'out.png');
  const errors: string[] = [];

  try {
    writeFileSync(inWebp, buffer, { mode: 0o600 });

    const candidates: Array<{ bin: string; args: string[]; label: string }> = [
      { bin: 'dwebp', args: ['-o', outPng, inWebp], label: 'dwebp' },
      { bin: '/opt/homebrew/bin/dwebp', args: ['-o', outPng, inWebp], label: '/opt/homebrew/bin/dwebp' },
      {
        bin: 'ffmpeg',
        args: ['-v', 'error', '-nostdin', '-y', '-i', inWebp, '-frames:v', '1', '-f', 'image2', outPng],
        label: 'ffmpeg',
      },
      {
        bin: '/opt/homebrew/bin/ffmpeg',
        args: ['-v', 'error', '-nostdin', '-y', '-i', inWebp, '-frames:v', '1', '-f', 'image2', outPng],
        label: '/opt/homebrew/bin/ffmpeg',
      },
      {
        bin: 'sips',
        args: ['-s', 'format', 'png', inWebp, '--out', outPng],
        label: 'sips',
      },
    ];

    const triedBins = new Set<string>();
    for (const candidate of candidates) {
      // Avoid retrying identical absolute binary when PATH already resolved it.
      if (candidate.bin.startsWith('/') && !existsSync(candidate.bin)) continue;
      if (triedBins.has(candidate.label)) continue;
      triedBins.add(candidate.label);
      try {
        await runTranscoder(candidate.bin, candidate.args);
        if (existsSync(outPng)) {
          const png = readFileSync(outPng);
          if (isValidPngBuffer(png)) {
            return png;
          }
          errors.push(`${candidate.label}: output is not a valid PNG (${png.length} bytes)`);
        } else {
          errors.push(`${candidate.label}: output file missing`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`${candidate.label}: ${msg.slice(0, 160)}`);
        rmSync(outPng, { force: true });
      }
    }

    throw new DomainError(
      'RETRYABLE_INFRA_ERROR',
      '当前环境无法将 WebP 图片转为 PNG 嵌入卡片（请安装 dwebp 或 ffmpeg）',
      {
        operation: 'visual.image.transcode_webp',
        ...(errors.length > 0 ? { details: { reasons: errors.slice(0, 4) } } : {}),
      },
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

/**
 * Ensures a loaded raster image is natively supported by `@resvg/resvg-js` (PNG/JPEG).
 * PNG and JPEG pass through untouched; WebP is transcoded to PNG with loud failure on error.
 */
export async function ensureResvgCompatibleRaster(
  image: LoadedRasterImage,
): Promise<LoadedRasterImage> {
  if (image.mimeType === 'image/png' || image.mimeType === 'image/jpeg') {
    return image;
  }
  const pngBuffer = await transcodeWebpToPng(image.buffer);
  const base64 = pngBuffer.toString('base64');
  return {
    buffer: pngBuffer,
    base64,
    mimeType: 'image/png',
    dataUri: `data:image/png;base64,${base64}`,
  };
}

const MAX_RASTER_DIMENSION = 32_768;

function isValidRasterDimensions(width: number, height: number): boolean {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= MAX_RASTER_DIMENSION &&
    height <= MAX_RASTER_DIMENSION
  );
}

function readPngDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 24) return null;
  const isPngSig =
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a;
  if (!isPngSig || buffer.subarray(12, 16).toString('ascii') !== 'IHDR') return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  return isValidRasterDimensions(width, height) ? { width, height } : null;
}

function isJpegSofMarker(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

function readJpegDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  let offset = 2;
  while (offset < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < buffer.length && buffer[offset] === 0xff) offset += 1;
    if (offset >= buffer.length) break;
    const marker = buffer[offset]!;
    offset += 1;
    // Standalone markers have no length payload.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0xd8) continue;
    if (marker === 0xd9 || marker === 0xda) break;
    if (offset + 2 > buffer.length) break;
    const segLen = buffer.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buffer.length) break;
    if (isJpegSofMarker(marker)) {
      if (offset + 7 > buffer.length) break;
      const height = buffer.readUInt16BE(offset + 3);
      const width = buffer.readUInt16BE(offset + 5);
      return isValidRasterDimensions(width, height) ? { width, height } : null;
    }
    offset += segLen;
  }
  return null;
}

function readWebpDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (
    buffer.length < 30 ||
    buffer.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    buffer.subarray(8, 12).toString('ascii') !== 'WEBP'
  ) {
    return null;
  }
  const chunk = buffer.subarray(12, 16).toString('ascii');
  if (chunk === 'VP8X') {
    const width = (buffer[24]! | (buffer[25]! << 8) | (buffer[26]! << 16)) + 1;
    const height = (buffer[27]! | (buffer[28]! << 8) | (buffer[29]! << 16)) + 1;
    return isValidRasterDimensions(width, height) ? { width, height } : null;
  }
  if (chunk === 'VP8 ') {
    if (buffer[23] !== 0x9d || buffer[24] !== 0x01 || buffer[25] !== 0x2a) return null;
    const width = buffer.readUInt16LE(26) & 0x3fff;
    const height = buffer.readUInt16LE(28) & 0x3fff;
    return isValidRasterDimensions(width, height) ? { width, height } : null;
  }
  if (chunk === 'VP8L') {
    if (buffer[20] !== 0x2f) return null;
    const bits = buffer.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return isValidRasterDimensions(width, height) ? { width, height } : null;
  }
  return null;
}

/**
 * Reads pixel width/height directly from PNG, JPEG, or WebP headers without native dependencies.
 * Returns `null` when the buffer is corrupted or uses an unsupported format.
 */
export function readRasterDimensions(buffer: Buffer): { width: number; height: number } | null {
  return readPngDimensions(buffer) ?? readJpegDimensions(buffer) ?? readWebpDimensions(buffer);
}

/**
 * Extracts raster pixel dimensions from a base64 `data:image/...` URI.
 */
export function readRasterDimensionsFromDataUri(
  dataUri: string,
): { width: number; height: number } | null {
  const match = /^data:image\/(png|jpeg|jpg|webp);base64,([a-zA-Z0-9+/=]+)$/.exec(dataUri.trim());
  if (!match) return null;
  try {
    return readRasterDimensions(Buffer.from(match[2]!, 'base64'));
  } catch {
    return null;
  }
}
