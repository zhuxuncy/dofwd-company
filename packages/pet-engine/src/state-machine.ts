import type {
  PetAnimationBucket,
  PetClipEntry,
  PetPackManifest,
  PetWorkStateSignal,
} from '@dofwd-company/contracts';

export interface PetBehaviorInput {
  sleeping: boolean;
  dragging: boolean;
  eating: boolean;
  chatOpen: boolean;
  walking: boolean;
  celebrating: boolean;
  manualOverrideBucket?: PetAnimationBucket | null;
  workState: PetWorkStateSignal['state'];
  ambientPlay: boolean;
}

/**
 * Resolves the active animation bucket strictly respecting sleep quiet mode:
 * - While sleeping, ALL work/random/play states are suppressed unless dragged.
 * - While awake, emergency stop and waiting states preempt idle/walk animations.
 */
export function resolveActiveBucket(input: PetBehaviorInput): PetAnimationBucket {
  if (input.dragging) return 'drag';
  if (input.sleeping) return 'sleep';
  if (input.manualOverrideBucket) return input.manualOverrideBucket;
  if (input.workState === 'emergency_stop') return 'alert';
  if (input.eating) return 'eat';
  if (input.workState === 'waiting_approval' || input.workState === 'waiting_question') return 'waiting';
  if (input.chatOpen) return 'chat';
  if (input.workState === 'thinking') return 'thinking';
  if (input.workState === 'working') return 'work';
  if (input.celebrating || input.workState === 'completed') return 'celebrate';
  if (input.walking) return 'walk';
  if (input.ambientPlay) return 'play';
  return 'idle';
}

export function shouldAllowProactiveEvent(
  sleeping: boolean,
  eventKind: 'chatter' | 'dream' | 'todo' | 'balance' | 'work_bubble' | 'ambient_play',
): boolean {
  if (sleeping) return eventKind === 'dream';
  return eventKind !== 'dream';
}

export function pickWeightedPackClip(
  manifest: PetPackManifest,
  bucket: PetAnimationBucket,
  lastClipId?: string | null,
  rng: () => number = Math.random,
): PetClipEntry | null {
  const bucketClips = manifest.animations?.[bucket] ?? [];
  const poolSource = bucketClips.length > 0 ? bucketClips : (manifest.animations?.idle ?? []);
  if (poolSource.length === 0) return null;
  if (poolSource.length === 1) return poolSource[0]!;

  const filtered = lastClipId ? poolSource.filter((c) => c.id !== lastClipId) : poolSource;
  const pool = filtered.length > 0 ? filtered : poolSource;
  const total = pool.reduce((sum, item) => sum + (item.weight > 0 ? item.weight : 1), 0);
  let cursor = Math.min(Math.max(rng(), 0), 0.999999) * total;
  for (const clip of pool) {
    const w = clip.weight > 0 ? clip.weight : 1;
    if (cursor < w) return clip;
    cursor -= w;
  }
  return pool[pool.length - 1]!;
}
