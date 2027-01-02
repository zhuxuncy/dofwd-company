import type { VideoProjectDetail, VideoShot } from './types';

function mediaFileUrl(enterpriseId: string, fileId: string): string {
  return `/api/enterprises/${enterpriseId}/video-media/files/${fileId}`;
}

export type RGB = [number, number, number];

export interface VisualFrameSample {
  frame: number;
  rgb: RGB;
  brightness: number;
  dataUrl?: string;
}

export type VisualShotSample =
  | {
      slot: string;
      shotId: string;
      fileName: string;
      first: VisualFrameSample;
      last: VisualFrameSample;
      issue?: never;
    }
  | {
      slot: string;
      shotId: string;
      fileName?: string;
      issue: 'missing' | 'decode';
      first?: never;
      last?: never;
    };

export interface VisualCutDiagnostic {
  fromSlot: string;
  toSlot: string;
  fromShotId: string;
  toShotId: string;
  severity: 'ok' | 'warn' | 'jump';
  colorDeltaPercent: number;
  brightnessDeltaPercent: number;
  advice: string;
  fromFrame?: VisualFrameSample;
  toFrame?: VisualFrameSample;
}

export interface VisualContinuityReport {
  scopeKey: string;
  revision: number;
  shots: VisualShotSample[];
  cuts: VisualCutDiagnostic[];
  checkedAt: string;
}

export function getOrderedProjectShots(project: VideoProjectDetail): Array<{
  shot: VideoShot;
  inFrame: number;
  outFrame: number;
}> {
  const shotById = new Map(project.plan.shots.map((s) => [s.id, s]));
  const result: Array<{ shot: VideoShot; inFrame: number; outFrame: number }> = [];
  const seen = new Set<string>();
  for (const clip of project.timeline?.clips ?? []) {
    const shot = shotById.get(clip.shotId);
    if (!shot) continue;
    seen.add(shot.id);
    result.push({ shot, inFrame: clip.inFrame, outFrame: clip.outFrame });
  }
  for (const shot of project.plan.shots) {
    if (!seen.has(shot.id)) {
      result.push({ shot, inFrame: 0, outFrame: shot.frames });
    }
  }
  return result;
}

/**
 * Computes a deterministic scope key from adopted visual files & timeline bounds.
 * Adding an unused candidate does not invalidate an existing review; adopting/trimming/reordering does.
 */
export function buildVisualReviewScopeKey(project: VideoProjectDetail): string {
  const visualFiles = new Map(
    project.files.filter((f) => !f.dialogue).map((f) => [f.slot, f]),
  );
  const expected = getOrderedProjectShots(project).map(({ shot, inFrame, outFrame }) => {
    const f = visualFiles.get(shot.slot);
    return {
      slot: shot.slot,
      inFrame,
      outFrame,
      fileId: f?.fileId ?? null,
      sha256: f?.sha256 ?? null,
    };
  });
  return JSON.stringify([project.id, project.revision, expected]);
}

/**
 * Hue is undefined on the neutral gray axis; saturation gives context for near-gray tones.
 */
export function computeTone([r, g, b]: RGB): { hue: number; saturation: number } | undefined {
  const high = Math.max(r, g, b);
  const delta = high - Math.min(r, g, b);
  if (!delta) return undefined;
  const sector =
    high === r ? (g - b) / delta : high === g ? 2 + (b - r) / delta : 4 + (r - g) / delta;
  return {
    hue: Math.round((sector + 6) * 60) % 360,
    saturation: Math.round((100 * delta) / high),
  };
}

export function evaluateCutContinuity(
  from: VisualFrameSample,
  to: VisualFrameSample,
): {
  severity: 'ok' | 'warn' | 'jump';
  colorDeltaPercent: number;
  brightnessDeltaPercent: number;
  advice: string;
} {
  const delta = from.rgb.map((v, i) => to.rgb[i]! - v);
  // Channel spread across RGB is invariant to an equal exposure shift (range 0..510).
  const colorRatio = (Math.max(...delta) - Math.min(...delta)) / 510;
  const lightRatio = Math.abs(to.brightness - from.brightness) / 255;
  const colorDeltaPercent = Math.round(colorRatio * 100);
  const brightnessDeltaPercent = Math.round(lightRatio * 100);

  const maxRatio = Math.max(colorRatio, lightRatio);
  const severity: 'ok' | 'warn' | 'jump' =
    maxRatio >= 0.3 ? 'jump' : maxRatio >= 0.14 ? 'warn' : 'ok';

  let advice: string;
  if (colorRatio > lightRatio && colorRatio >= 0.12) {
    advice = '色调跳变较明显：若是同一场景，建议核对光源/白平衡，或换选色温更接近的画面（或加转场过渡）。';
  } else if (lightRatio >= 0.12) {
    advice =
      to.brightness > from.brightness
        ? '切镜后画面明显变亮，建议检查高光细节、衔接时机或添加淡入过渡。'
        : '切镜后画面明显变暗，建议检查暗部细节、衔接时机或添加淡出过渡。';
  } else {
    advice = '平均色调与明暗衔接自然，回放确认构图与人物动作流畅即可。';
  }

  return { severity, colorDeltaPercent, brightnessDeltaPercent, advice };
}

export function buildContinuityDiagnostics(shots: VisualShotSample[]): VisualCutDiagnostic[] {
  const cuts: VisualCutDiagnostic[] = [];
  for (let i = 0; i < shots.length - 1; i += 1) {
    const a = shots[i]!;
    const b = shots[i + 1]!;
    if (a.issue || b.issue) {
      cuts.push({
        fromSlot: a.slot,
        toSlot: b.slot,
        fromShotId: a.shotId,
        toShotId: b.shotId,
        severity: 'warn',
        colorDeltaPercent: 0,
        brightnessDeltaPercent: 0,
        advice:
          a.issue === 'missing' || b.issue === 'missing'
            ? '相邻镜头中存在未配画面分镜（将按动态文字卡合成），建议先补齐素材再复检。'
            : '浏览器解码帧采样失败，请检查该素材编码格式或直接回放确认。',
        fromFrame: a.last,
        toFrame: b.first,
      });
      continue;
    }
    const evaluated = evaluateCutContinuity(a.last, b.first);
    cuts.push({
      fromSlot: a.slot,
      toSlot: b.slot,
      fromShotId: a.shotId,
      toShotId: b.shotId,
      ...evaluated,
      fromFrame: a.last,
      toFrame: b.first,
    });
  }
  return cuts;
}

function sampleCanvasElement(
  source: CanvasImageSource,
  width: number,
  height: number,
  frame: number,
): VisualFrameSample {
  const canvas = document.createElement('canvas');
  const w = Math.max(16, Math.min(96, width || 64));
  const h = Math.max(16, Math.min(96, height || 64));
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { frame, rgb: [128, 128, 128], brightness: 128 };
  }
  ctx.drawImage(source, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  const pixels = Math.max(1, data.length / 4);
  for (let i = 0; i < data.length; i += 4) {
    rSum += data[i]!;
    gSum += data[i + 1]!;
    bSum += data[i + 2]!;
  }
  const r = Math.round(rSum / pixels);
  const g = Math.round(gSum / pixels);
  const b = Math.round(bSum / pixels);
  const brightness = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  let dataUrl: string | undefined;
  try {
    dataUrl = canvas.toDataURL('image/jpeg', 0.65);
  } catch {
    dataUrl = undefined;
  }
  return { frame, rgb: [r, g, b], brightness, dataUrl };
}

function sampleImageUrl(
  url: string,
  firstFrame: number,
  lastFrame: number,
): Promise<{ first: VisualFrameSample; last: VisualFrameSample }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const first = sampleCanvasElement(img, img.naturalWidth, img.naturalHeight, firstFrame);
        resolve({ first, last: { ...first, frame: lastFrame } });
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () => reject(new Error('图片解码失败'));
    img.src = url;
  });
}

function seekVideo(video: HTMLVideoElement, seconds: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const clamped = Number.isFinite(video.duration) && video.duration > 0
      ? Math.max(0, Math.min(Math.max(0, video.duration - 0.05), seconds))
      : Math.max(0, seconds);
    const onSeeked = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('视频帧定位失败'));
    };
    const timer = window.setTimeout(() => {
      cleanup();
      resolve();
    }, 3500);
    const cleanup = () => {
      window.clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
    };
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onError);
    video.currentTime = clamped;
  });
}

async function sampleVideoUrl(
  url: string,
  firstFrame: number,
  lastFrame: number,
  fps: number,
): Promise<{ first: VisualFrameSample; last: VisualFrameSample }> {
  const video = document.createElement('video');
  video.crossOrigin = 'anonymous';
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';

  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('视频元数据加载超时')), 6000);
    video.onloadedmetadata = () => {
      window.clearTimeout(timer);
      resolve();
    };
    video.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error('视频解码失败'));
    };
    video.src = url;
  });

  await seekVideo(video, firstFrame / Math.max(1, fps));
  const first = sampleCanvasElement(video, video.videoWidth, video.videoHeight, firstFrame);
  await seekVideo(video, Math.max(firstFrame, lastFrame - 1) / Math.max(1, fps));
  const last = sampleCanvasElement(video, video.videoWidth, video.videoHeight, lastFrame);
  video.src = '';
  return { first, last };
}

/**
 * Pure browser-side continuity review (0 model tokens / 0 server load).
 */
export async function runVisualContinuityReview(
  enterpriseId: string,
  project: VideoProjectDetail,
  onProgress?: (done: number, total: number) => void,
): Promise<VisualContinuityReport> {
  const ordered = getOrderedProjectShots(project);
  const visualFiles = new Map(
    project.files.filter((f) => !f.dialogue).map((f) => [f.slot, f]),
  );
  const fps = project.plan.fps || 24;
  const shots: VisualShotSample[] = [];

  for (let i = 0; i < ordered.length; i += 1) {
    const { shot, inFrame, outFrame } = ordered[i]!;
    const file = visualFiles.get(shot.slot);
    if (!file) {
      shots.push({ slot: shot.slot, shotId: shot.id, issue: 'missing' });
      onProgress?.(i + 1, ordered.length);
      continue;
    }
    const url = mediaFileUrl(enterpriseId, file.fileId);
    try {
      const sampled = file.mimeType.startsWith('video/')
        ? await sampleVideoUrl(url, inFrame, outFrame, fps)
        : await sampleImageUrl(url, inFrame, outFrame);
      shots.push({
        slot: shot.slot,
        shotId: shot.id,
        fileName: file.name,
        first: sampled.first,
        last: sampled.last,
      });
    } catch {
      shots.push({ slot: shot.slot, shotId: shot.id, fileName: file.name, issue: 'decode' });
    }
    onProgress?.(i + 1, ordered.length);
  }

  return {
    scopeKey: buildVisualReviewScopeKey(project),
    revision: project.revision,
    shots,
    cuts: buildContinuityDiagnostics(shots),
    checkedAt: new Date().toISOString(),
  };
}
