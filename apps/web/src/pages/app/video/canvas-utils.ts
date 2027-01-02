import type { VideoCanvasState, VideoProjectDetail, VideoShot } from './types';

export interface CanvasNodePos {
  x: number;
  y: number;
}

export interface RoughCutSegment {
  id: string;
  slot: string;
  startSec: number;
  endSec: number;
  inFrame: number;
  outFrame: number;
  keepAudio: boolean;
  checked: boolean;
}

export const CANVAS_NODE_W = 224;
export const CANVAS_NODE_H = 176;
export const CANVAS_GAP_X = 56;
export const CANVAS_GAP_Y = 56;

export function buildAutoTidyLayout(shots: VideoShot[], columns = 3): Record<string, CanvasNodePos> {
  const cols = Math.max(1, columns);
  const nodes: Record<string, CanvasNodePos> = {};
  shots.forEach((shot, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    nodes[shot.slot] = {
      x: 32 + col * (CANVAS_NODE_W + CANVAS_GAP_X),
      y: 32 + row * (CANVAS_NODE_H + CANVAS_GAP_Y),
    };
  });
  return nodes;
}

export function resolveCanvasNodes(
  shots: VideoShot[],
  saved?: VideoCanvasState,
): Record<string, CanvasNodePos> {
  const defaults = buildAutoTidyLayout(shots);
  const result: Record<string, CanvasNodePos> = {};
  for (const shot of shots) {
    const pos = saved?.nodes?.[shot.slot];
    if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
      result[shot.slot] = { x: Math.round(pos.x), y: Math.round(pos.y) };
    } else {
      result[shot.slot] = defaults[shot.slot]!;
    }
  }
  return result;
}

export function buildSequenceEdges(
  shots: VideoShot[],
  positions: Record<string, CanvasNodePos>,
): Array<{ id: string; fromSlot: string; toSlot: string; d: string }> {
  const edges: Array<{ id: string; fromSlot: string; toSlot: string; d: string }> = [];
  for (let i = 0; i < shots.length - 1; i += 1) {
    const a = shots[i]!;
    const b = shots[i + 1]!;
    const p1 = positions[a.slot];
    const p2 = positions[b.slot];
    if (!p1 || !p2) continue;
    const x1 = p1.x + CANVAS_NODE_W;
    const y1 = p1.y + CANVAS_NODE_H / 2;
    const x2 = p2.x;
    const y2 = p2.y + CANVAS_NODE_H / 2;
    const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
    const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
    edges.push({ id: `${a.slot}-${b.slot}`, fromSlot: a.slot, toSlot: b.slot, d });
  }
  return edges;
}

/**
 * Generates balanced rough-cut segments across a source video duration for the project's shots.
 */
export function planRoughCutSegments(
  durationSeconds: number,
  shots: VideoShot[],
  fps: number,
  segmentSeconds = 5,
  keepAudio = true,
): RoughCutSegment[] {
  const safeDur = Math.max(1, durationSeconds);
  const safeFps = Math.max(1, Math.round(fps));
  const segLen = Math.max(1, Math.min(safeDur, segmentSeconds));
  const count = Math.max(1, shots.length);
  const maxStart = Math.max(0, safeDur - segLen);

  return shots.map((shot, idx) => {
    const startSec =
      count === 1
        ? 0
        : Number(((maxStart * idx) / Math.max(1, count - 1)).toFixed(2));
    const endSec = Number(Math.min(safeDur, startSec + segLen).toFixed(2));
    const inFrame = Math.max(0, Math.floor(startSec * safeFps));
    const outFrame = Math.max(inFrame + safeFps, Math.floor(endSec * safeFps));
    return {
      id: `${shot.slot}-${idx}`,
      slot: shot.slot,
      startSec,
      endSec,
      inFrame,
      outFrame,
      keepAudio,
      checked: true,
    };
  });
}

export function filterVideoProjectsByArchive<T extends { archived?: boolean }>(
  projects: T[],
  showArchived: boolean,
): T[] {
  return projects.filter((p) => (showArchived ? Boolean(p.archived) : !p.archived));
}

export function computeAutoFilmReadiness(project: VideoProjectDetail): {
  totalShots: number;
  filledShots: number;
  missingShots: number;
  dialogueCount: number;
  subtitlesEnabled: boolean;
  mixConfigured: boolean;
  mp4Ready: boolean;
} {
  const visualSlots = new Set(project.files.filter((f) => !f.dialogue).map((f) => f.slot));
  const totalShots = project.plan.shots.length;
  const filledShots = project.plan.shots.filter((s) => visualSlots.has(s.slot)).length;
  const dialogueCount = project.files.filter((f) => Boolean(f.dialogue && f.dialogue.adopted !== false)).length;
  return {
    totalShots,
    filledShots,
    missingShots: Math.max(0, totalShots - filledShots),
    dialogueCount,
    subtitlesEnabled: Boolean(project.audioSettings?.subtitles?.enabled),
    mixConfigured: Boolean(project.audioSettings?.mix),
    mp4Ready: project.activeRenderJob?.status === 'succeeded',
  };
}
