import type {
  VideoMixSettings,
  VideoOverlayLayer,
  VideoProjectDetail,
  VideoProjectFile,
  VideoShot,
  VideoTimelineClip,
  VideoTransition,
} from './types';

export interface PrecisionDraft {
  clips: VideoTimelineClip[];
  layers: VideoOverlayLayer[];
  transition: VideoTransition | null;
  mix: VideoMixSettings | null;
}

export interface PrecisionShotSpan {
  index: number;
  shot: VideoShot;
  clip: VideoTimelineClip;
  startFrame: number;
  endFrame: number;
  lengthFrames: number;
}

export interface ActiveOverlayPreview {
  layer: VideoOverlayLayer;
  x: number;
  y: number;
  size: number;
}

export interface PlayheadSnapshot {
  frame: number;
  activeSpan: PrecisionShotSpan | null;
  localFrame: number;
  activeOverlays: ActiveOverlayPreview[];
  activeSubtitle: string | null;
  fadeOpacity: number;
  fadeColor: 'black' | 'white' | null;
}

export const SMART_MIX_PRESETS: Record<
  'voice_focus' | 'music_mood' | 'original_lead',
  { label: string; description: string; mix: VideoMixSettings }
> = {
  voice_focus: {
    label: '口播清晰',
    description: '人声 100%，配乐 18% 且说话时自动压低 55%',
    mix: {
      originalPercent: 40,
      dialoguePercent: 100,
      musicPercent: 18,
      duckPercent: 55,
      musicFadeInMs: 250,
      musicFadeOutMs: 400,
    },
  },
  music_mood: {
    label: '氛围感配乐',
    description: '配乐 45% 温和铺底，对白 100% 自动压低 35%',
    mix: {
      originalPercent: 30,
      dialoguePercent: 100,
      musicPercent: 45,
      duckPercent: 35,
      musicFadeInMs: 400,
      musicFadeOutMs: 600,
    },
  },
  original_lead: {
    label: '现场同期声为主',
    description: '原片同期声 100%，背景轻配乐 15%',
    mix: {
      originalPercent: 100,
      dialoguePercent: 85,
      musicPercent: 15,
      duckPercent: 30,
      musicFadeInMs: 200,
      musicFadeOutMs: 300,
    },
  },
};

export function createPrecisionDraft(project: VideoProjectDetail): PrecisionDraft {
  const clips: VideoTimelineClip[] = (
    project.timeline?.clips ??
    project.plan.shots.map((s) => ({ shotId: s.id, inFrame: 0, outFrame: s.frames }))
  ).map((c) => ({ ...c }));
  const layers: VideoOverlayLayer[] = (project.timeline?.layers ?? []).map((l) => ({
    ...l,
    keys: l.keys.map((k) => ({ ...k })),
  }));
  const transition: VideoTransition | null = project.timeline?.transition
    ? { ...project.timeline.transition }
    : null;
  const mix: VideoMixSettings | null = project.audioSettings?.mix
    ? { ...project.audioSettings.mix }
    : null;
  return { clips, layers, transition, mix };
}

export function computeShotSpans(
  draft: PrecisionDraft,
  shots: VideoShot[],
): { spans: PrecisionShotSpan[]; totalFrames: number } {
  const byId = new Map(shots.map((s) => [s.id, s]));
  const spans: PrecisionShotSpan[] = [];
  let cursor = 0;
  draft.clips.forEach((clip, index) => {
    const shot = byId.get(clip.shotId);
    if (!shot) return;
    const lengthFrames = Math.max(1, clip.outFrame - clip.inFrame);
    spans.push({
      index,
      shot,
      clip,
      startFrame: cursor,
      endFrame: cursor + lengthFrames,
      lengthFrames,
    });
    cursor += lengthFrames;
  });
  return { spans, totalFrames: Math.max(1, cursor) };
}

function interpolateKey(layer: VideoOverlayLayer, localFrame: number): { x: number; y: number; size: number } {
  const keys = layer.keys;
  if (keys.length === 0) return { x: 64, y: 8, size: 30 };
  if (keys.length === 1 || localFrame <= keys[0]!.frame) {
    return { x: keys[0]!.x, y: keys[0]!.y, size: keys[0]!.size };
  }
  const last = keys[keys.length - 1]!;
  if (localFrame >= last.frame) {
    return { x: last.x, y: last.y, size: last.size };
  }
  for (let i = 0; i < keys.length - 1; i += 1) {
    const a = keys[i]!;
    const b = keys[i + 1]!;
    if (localFrame >= a.frame && localFrame <= b.frame) {
      const span = Math.max(1, b.frame - a.frame);
      const t = (localFrame - a.frame) / span;
      return {
        x: Math.round(a.x + (b.x - a.x) * t),
        y: Math.round(a.y + (b.y - a.y) * t),
        size: Math.round(a.size + (b.size - a.size) * t),
      };
    }
  }
  return { x: last.x, y: last.y, size: last.size };
}

export function resolvePlayheadState(
  frame: number,
  spans: PrecisionShotSpan[],
  layers: VideoOverlayLayer[],
  transition: VideoTransition | null,
  dialogues: VideoProjectFile[],
  corrections: Record<string, string> | undefined,
  fps: number,
): PlayheadSnapshot {
  const clamped = Math.max(0, Math.floor(frame));
  const activeSpan =
    spans.find((s) => clamped >= s.startFrame && clamped < s.endFrame) ??
    spans[spans.length - 1] ??
    null;
  const localFrame = activeSpan ? Math.max(0, clamped - activeSpan.startFrame) : 0;

  const activeOverlays: ActiveOverlayPreview[] = [];
  if (activeSpan) {
    for (const layer of layers) {
      if (
        layer.slot === activeSpan.shot.slot &&
        layer.track > 0 &&
        localFrame >= layer.startFrame &&
        localFrame < layer.endFrame
      ) {
        const pos = interpolateKey(layer, localFrame);
        activeOverlays.push({ layer, ...pos });
      }
    }
  }

  let activeSubtitle: string | null = null;
  for (const d of dialogues) {
    if (!d.dialogue || d.dialogue.adopted === false) continue;
    const sp = spans.find((s) => s.shot.slot === d.dialogue!.slot);
    if (!sp) continue;
    const start = sp.startFrame + (d.dialogue.offsetFrames || 0);
    const durFrames = Math.max(4, Math.round(d.dialogue.durationSeconds * fps));
    if (clamped >= start && clamped < start + durFrames) {
      activeSubtitle = (corrections?.[d.slot] ?? d.dialogue.text).trim() || null;
      break;
    }
  }

  let fadeOpacity = 0;
  let fadeColor: 'black' | 'white' | null = null;
  if (transition && activeSpan && spans.length > 1) {
    const halfOut = Math.floor(transition.frames / 2);
    const halfIn = transition.frames - halfOut;
    if (activeSpan.index > 0 && localFrame < halfIn) {
      fadeColor = transition.color;
      fadeOpacity = Math.max(0, Math.min(1, 1 - localFrame / Math.max(1, halfIn)));
    } else if (activeSpan.index < spans.length - 1 && localFrame >= activeSpan.lengthFrames - halfOut) {
      fadeColor = transition.color;
      const dist = activeSpan.lengthFrames - 1 - localFrame;
      fadeOpacity = Math.max(0, Math.min(1, 1 - dist / Math.max(1, halfOut)));
    }
  }

  return {
    frame: clamped,
    activeSpan,
    localFrame,
    activeOverlays,
    activeSubtitle,
    fadeOpacity,
    fadeColor,
  };
}

export function trimClipInDraft(
  draft: PrecisionDraft,
  shot: VideoShot,
  nextInFrame: number,
  nextOutFrame: number,
): PrecisionDraft {
  const minFrames = 6;
  const clips = draft.clips.map((c) => {
    if (c.shotId !== shot.id) return c;
    const maxOut = c.sourceVideo ? Math.max(nextOutFrame, c.outFrame) : shot.frames;
    const inF = Math.max(0, Math.min(maxOut - minFrames, Math.round(nextInFrame)));
    const outF = Math.max(inF + minFrames, Math.min(maxOut, Math.round(nextOutFrame)));
    return { ...c, inFrame: inF, outFrame: outF };
  });
  // Clamp any layers belonging to this shot so endFrame stays inside new shot length
  const updatedClip = clips.find((c) => c.shotId === shot.id);
  const newLen = updatedClip ? Math.max(1, updatedClip.outFrame - updatedClip.inFrame) : shot.frames;
  const layers = draft.layers
    .map((l) => {
      if (l.slot !== shot.slot) return l;
      const endFrame = Math.min(newLen, l.endFrame);
      const startFrame = Math.min(endFrame - 1, l.startFrame);
      if (startFrame < 0 || endFrame <= startFrame) return null;
      return {
        ...l,
        startFrame,
        endFrame,
        keys: l.keys.map((k, idx) => ({
          ...k,
          frame: idx === 0 ? startFrame : Math.min(endFrame - 1, Math.max(startFrame + 1, k.frame)),
        })),
      };
    })
    .filter((l): l is VideoOverlayLayer => Boolean(l));

  return { ...draft, clips, layers };
}

export function reorderClipInDraft(draft: PrecisionDraft, fromIndex: number, toIndex: number): PrecisionDraft {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= draft.clips.length ||
    toIndex >= draft.clips.length ||
    fromIndex === toIndex
  ) {
    return draft;
  }
  const clips = [...draft.clips];
  const [moved] = clips.splice(fromIndex, 1);
  if (!moved) return draft;
  clips.splice(toIndex, 0, moved);
  return { ...draft, clips };
}

export function addPipLayerToDraft(
  draft: PrecisionDraft,
  hostSlot: string,
  sourceSlot: string,
  hostLengthFrames: number,
): PrecisionDraft {
  const existingTracks = draft.layers
    .filter((l) => l.slot === hostSlot)
    .map((l) => l.track);
  const track = existingTracks.length > 0 ? Math.max(...existingTracks) + 1 : 1;
  const startFrame = 0;
  const endFrame = Math.max(6, hostLengthFrames);
  const nextLayer: VideoOverlayLayer = {
    slot: hostSlot,
    sourceSlot,
    track,
    startFrame,
    endFrame,
    sourceFrame: 0,
    speed: 100,
    keys: [{ frame: startFrame, x: 64, y: 8, size: 30 }],
  };
  return { ...draft, layers: [...draft.layers, nextLayer] };
}

export function buildPrecisionCommitPatch(
  draft: PrecisionDraft,
  project: VideoProjectDetail,
): { patch: Record<string, unknown>; changes: string[] } {
  const shotById = new Map(project.plan.shots.map((s) => [s.id, s]));
  const order = draft.clips.map((c) => shotById.get(c.shotId)?.slot ?? c.shotId);
  const trim = draft.clips.map((c) => ({
    slot: shotById.get(c.shotId)?.slot ?? c.shotId,
    inFrame: c.inFrame,
    outFrame: c.outFrame,
    ...(c.sourceVideo ? { sourceVideo: true } : {}),
    ...(c.keepAudio ? { keepAudio: true } : {}),
  }));

  const patch: Record<string, unknown> = {
    order,
    trim,
    layers: draft.layers.length > 0 ? draft.layers : null,
    transition: draft.transition,
  };
  if (draft.mix) {
    patch.mix = draft.mix;
  }

  const changes: string[] = [
    `${draft.clips.length} 镜时间线`,
    ...(draft.layers.length > 0 ? [`${draft.layers.length} 个画中画图层`] : []),
    ...(draft.transition ? [`${draft.transition.color === 'white' ? '淡白' : '淡黑'}转场 ${draft.transition.frames}帧`] : []),
    ...(draft.mix ? [`混音(对白${draft.mix.dialoguePercent}%/配乐${draft.mix.musicPercent}%)`] : []),
  ];

  return { patch, changes };
}

export function formatTimecode(frame: number, fps: number): string {
  const safeFps = Math.max(1, Math.round(fps));
  const safeFrame = Math.max(0, Math.floor(frame));
  const totalSec = Math.floor(safeFrame / safeFps);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const rem = safeFrame % safeFps;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(rem).padStart(2, '0')}`;
}
