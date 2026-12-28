import type { PetAnimationBucket, PetClipEntry, PetPackManifest } from '@dofwd-company/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { pickWeightedPackClip } from '../state-machine.js';

function isImageMime(clip: PetClipEntry): boolean {
  const mime = (clip.mimeType ?? '').toLowerCase();
  if (mime.startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif)(\?|$)/i.test(clip.url ?? '');
}

/**
 * Dual-buffer seamless video/image pack player.
 * Preloads the next weighted clip while the active clip plays so transitions have no black gap.
 */
export function VideoPackRenderer({
  manifest,
  bucket,
  facing,
  fallback,
}: {
  manifest: PetPackManifest;
  bucket: PetAnimationBucket;
  facing: 1 | -1;
  fallback: React.ReactNode;
}) {
  const [activeClip, setActiveClip] = useState<PetClipEntry | null>(null);
  const [nextClip, setNextClip] = useState<PetClipEntry | null>(null);
  const [slot, setSlot] = useState<0 | 1>(0);
  const lastIdRef = useRef<string | null>(null);

  const pickNext = useCallback(
    (currentId: string | null) => {
      const picked = pickWeightedPackClip(manifest, bucket, currentId);
      if (picked) lastIdRef.current = picked.id;
      return picked;
    },
    [manifest, bucket],
  );

  useEffect(() => {
    const first = pickNext(lastIdRef.current);
    const second = first ? pickNext(first.id) : null;
    setActiveClip(first);
    setNextClip(second);
    setSlot(0);
  }, [bucket, manifest, pickNext]);

  const handleEnded = useCallback(() => {
    if (!nextClip) {
      const re = pickNext(activeClip?.id ?? null);
      if (re) setActiveClip(re);
      return;
    }
    const promoted = nextClip;
    const queued = pickNext(promoted.id);
    setActiveClip(promoted);
    setNextClip(queued);
    setSlot((prev) => (prev === 0 ? 1 : 0));
  }, [activeClip, nextClip, pickNext]);

  if (!activeClip || !activeClip.url) {
    return <>{fallback}</>;
  }

  const slotA = slot === 0 ? activeClip : nextClip;
  const slotB = slot === 1 ? activeClip : nextClip;

  return (
    <div
      className="pet-video-pack-stage"
      style={{ transform: facing === -1 ? 'scaleX(-1)' : undefined }}
    >
      {[slotA, slotB].map((clip, idx) => {
        if (!clip?.url) return null;
        const isCurrent = idx === slot;
        if (isImageMime(clip)) {
          return (
            <img
              key={`${idx}-${clip.id}`}
              src={clip.url}
              alt={clip.label}
              className={`pet-media-layer ${isCurrent ? 'is-active' : ''}`}
              draggable={false}
            />
          );
        }
        return (
          <video
            key={`${idx}-${clip.id}`}
            src={clip.url}
            className={`pet-media-layer ${isCurrent ? 'is-active' : ''}`}
            autoPlay={isCurrent}
            muted
            playsInline
            preload="auto"
            loop={Boolean(clip.loop || (!nextClip && isCurrent))}
            onEnded={isCurrent ? handleEnded : undefined}
          />
        );
      })}
    </div>
  );
}
