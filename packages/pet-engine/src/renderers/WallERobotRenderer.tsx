import type { PetAnimationBucket, PetBalanceTier } from '@dofwd-company/contracts';
import { useEffect, useState } from 'react';

export interface WallERobotProps {
  bucket: PetAnimationBucket;
  poseKey?: string;
  sleepPose?: string;
  facing: 1 | -1;
  balanceTier: PetBalanceTier;
  lookTarget: { dx: number; dy: number }; // normalized -1..1
  accentColor?: string;
}

const ENERGY_FILL_BY_TIER: Record<PetBalanceTier, { bars: number; color: string }> = {
  abundant: { bars: 4, color: '#22c55e' },
  healthy: { bars: 3, color: '#84cc16' },
  low: { bars: 2, color: '#f59e0b' },
  critical: { bars: 1, color: '#ef4444' },
  unknown: { bars: 3, color: '#eab308' },
};

/**
 * Original tribute binocular tracked maintenance bot (WALLY-01 / 瓦宝).
 * Pure SVG vector renderer with cursor-tracking lenses, natural blink, breathing idle,
 * solar chest meter, animated treads, scanning beam, thinking gear, steam rice bowl,
 * glowing sprout, and distinct cube_tuck / crouch / prone sleep poses.
 */
export function WallERobotRenderer({
  bucket,
  poseKey,
  sleepPose = 'cube_tuck',
  facing,
  balanceTier,
  lookTarget,
  accentColor = '#eab308',
}: WallERobotProps) {
  const [blink, setBlink] = useState(false);

  useEffect(() => {
    if (bucket === 'sleep' || bucket === 'alert') return;
    let alive = true;
    const schedule = () => {
      const delay = 2600 + Math.random() * 3400;
      return window.setTimeout(() => {
        if (!alive) return;
        setBlink(true);
        window.setTimeout(() => {
          if (alive) setBlink(false);
        }, 140);
        timer = schedule();
      }, delay);
    };
    let timer = schedule();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [bucket]);

  const effectiveSleepPose = bucket === 'sleep' ? (poseKey || sleepPose || 'cube_tuck') : null;
  const isTucked = bucket === 'alert' || effectiveSleepPose === 'cube_tuck';
  const isCrouched = effectiveSleepPose === 'crouch';
  const isProne = effectiveSleepPose === 'prone';
  const isEating = bucket === 'eat' || poseKey === 'eat_rice';
  const isWorking = bucket === 'work' || bucket === 'thinking';
  const showSprout = bucket === 'waiting' || poseKey === 'hold_sprout';
  const showCube = poseKey === 'compact_cube' || bucket === 'work';
  const isCheering = bucket === 'celebrate' || poseKey === 'wave' || poseKey === 'cheer';
  const isWalking = bucket === 'walk';
  const isDragging = bucket === 'drag';

  const energy = ENERGY_FILL_BY_TIER[balanceTier] ?? ENERGY_FILL_BY_TIER.unknown;

  // Eye lens offset clamped cleanly inside sockets
  const pupilX = Math.max(-2.6, Math.min(2.6, lookTarget.dx * 2.6 * facing));
  const pupilY = Math.max(-2.0, Math.min(2.0, lookTarget.dy * 2.0));

  // Expressive binocular tilts (signature emotional storytelling)
  let leftTilt = 0;
  let rightTilt = 0;
  if (bucket === 'waiting' || poseKey === 'curious') {
    leftTilt = -12;
    rightTilt = 10;
  } else if (bucket === 'thinking' || bucket === 'work') {
    leftTilt = 8;
    rightTilt = -8;
  } else if (bucket === 'celebrate') {
    leftTilt = -14;
    rightTilt = 14;
  } else if (bucket === 'sleep' || isTucked) {
    leftTilt = 10;
    rightTilt = -10;
  } else if (isEating) {
    leftTilt = -6;
    rightTilt = 6;
  }

  const headOffsetY = isTucked ? 24 : isCrouched ? 12 : isProne ? 20 : bucket === 'thinking' ? 3 : 0;
  const bodyScaleY = isProne ? 0.68 : isCrouched ? 0.86 : isTucked ? 0.94 : 1;
  const bodyOffsetY = isProne ? 21 : isCrouched ? 8 : isTucked ? 4 : 0;

  return (
    <svg
      viewBox="0 0 120 120"
      className={`pet-walle-svg pet-bucket-${bucket} ${isWalking ? 'is-walking' : ''} ${isDragging ? 'is-dragging' : ''} ${isEating ? 'is-eating' : ''} ${isWorking ? 'is-working' : ''}`}
      style={{ transform: facing === -1 ? 'scaleX(-1)' : undefined }}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="walleBodyGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#f6c744" />
          <stop offset="55%" stopColor={accentColor} />
          <stop offset="100%" stopColor="#b4780d" />
        </linearGradient>
        <linearGradient id="walleMetalGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#cbd5e1" />
          <stop offset="50%" stopColor="#64748b" />
          <stop offset="100%" stopColor="#334155" />
        </linearGradient>
        <linearGradient id="walleLensGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#1e293b" />
          <stop offset="100%" stopColor="#020617" />
        </linearGradient>
        <radialGradient id="walleGlow" cx="35%" cy="35%" r="65%">
          <stop offset="0%" stopColor="#93c5fd" stopOpacity="0.95" />
          <stop offset="60%" stopColor="#3b82f6" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#0f172a" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="walleScanBeam" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.52" />
          <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* Soft ground shadow */}
      <ellipse cx="60" cy="108" rx={isProne ? 44 : isTucked ? 30 : 34} ry="6" fill="rgba(15,23,42,0.22)" />

      {/* Subtle scanning beam during work */}
      {bucket === 'work' && !isTucked && (
        <polygon points="84,26 118,16 118,44 84,32" fill="url(#walleScanBeam)" className="pet-scan-beam" />
      )}

      {/* Tracked treads (completely retracted in cube_tuck mode) */}
      {!isTucked && (
        <g className="pet-walle-treads">
          <g transform={`translate(0 ${isProne ? 3 : 0})`}>
            <rect
              x={isProne ? 14 : 20}
              y="83"
              width={isProne ? 30 : 24}
              height={isProne ? 20 : 22}
              rx="10"
              fill="#1e293b"
              stroke="#475569"
              strokeWidth="2"
            />
            <circle cx={isProne ? 24 : 29} cy="94" r="5" fill="#475569" />
            <circle cx={isProne ? 35 : 37} cy="94" r="4" fill="#334155" />
            <path className="pet-tread-line" d="M23 87h18M23 101h18" stroke="#64748b" strokeWidth="2" strokeDasharray="4 4" />
          </g>
          <g transform={`translate(0 ${isProne ? 3 : 0})`}>
            <rect
              x={isProne ? 76 : 76}
              y="83"
              width={isProne ? 30 : 24}
              height={isProne ? 20 : 22}
              rx="10"
              fill="#1e293b"
              stroke="#475569"
              strokeWidth="2"
            />
            <circle cx={isProne ? 85 : 83} cy="94" r="4" fill="#334155" />
            <circle cx={isProne ? 96 : 91} cy="94" r="5" fill="#475569" />
            <path className="pet-tread-line" d="M79 87h18M79 101h18" stroke="#64748b" strokeWidth="2" strokeDasharray="4 4" />
          </g>
        </g>
      )}

      {/* Main cube body with subtle breathing */}
      <g className={bucket === 'idle' ? 'pet-walle-breathe' : undefined}>
        <g transform={`translate(60 ${74 + bodyOffsetY}) scale(${isTucked ? 1.04 : 1} ${bodyScaleY}) translate(-60 -74)`}>
          {/* Backplate rim */}
          <rect x="27" y="49" width="66" height="46" rx="9" fill="#92400e" opacity="0.55" />
          {/* Chassis */}
          <rect
            x="30"
            y="46"
            width="60"
            height="46"
            rx="8"
            fill="url(#walleBodyGrad)"
            stroke="#78350f"
            strokeWidth="2.2"
          />
          {/* Top metal hatch (snug closed lid when cube_tuck) */}
          <rect x={isTucked ? 30 : 36} y={isTucked ? 43 : 46} width={isTucked ? 60 : 48} height={isTucked ? 10 : 8} rx="3" fill="url(#walleMetalGrad)" opacity="0.95" />
          {/* Chest panel */}
          <rect x="38" y="59" width="44" height="24" rx="4" fill="#1e293b" stroke="#475569" strokeWidth="1.5" />

          {/* Solar energy charge meter linked to real budget/balance tier */}
          {[0, 1, 2, 3].map((idx) => {
            const active = idx < energy.bars;
            return (
              <rect
                key={idx}
                x={43 + idx * 9}
                y="64"
                width="6.5"
                height="9"
                rx="1.5"
                fill={active ? energy.color : '#334155'}
                opacity={active ? 1 : 0.45}
                className={balanceTier === 'critical' && idx === 0 ? 'pet-pulse-dot' : undefined}
              />
            );
          })}

          {/* Status diode & label stripe */}
          <rect x="43" y="76" width="24" height="3.2" rx="1.6" fill="#94a3b8" opacity="0.65" />
          <circle
            cx="75"
            cy="77.5"
            r="2.6"
            fill={bucket === 'alert' ? '#ef4444' : bucket === 'waiting' ? '#f59e0b' : bucket === 'sleep' ? '#60a5fa' : '#22c55e'}
            className={bucket === 'alert' || bucket === 'waiting' ? 'pet-pulse-dot' : undefined}
          />

          {/* Subtle chassis rivets */}
          <circle cx="34" cy="57" r="1.4" fill="#78350f" />
          <circle cx="86" cy="57" r="1.4" fill="#78350f" />
          <circle cx="34" cy="87" r="1.4" fill="#78350f" />
          <circle cx="86" cy="87" r="1.4" fill="#78350f" />
        </g>

        {/* Arms / mechanical claws */}
        {!isTucked && (
          <g className="pet-walle-arms">
            <g
              className={isWorking ? 'pet-work-arm-left' : undefined}
              transform={
                isCheering
                  ? 'rotate(-48 30 62)'
                  : isEating
                    ? 'rotate(-16 30 62)'
                    : showSprout
                      ? 'rotate(-20 30 62)'
                      : isDragging
                        ? 'rotate(-30 30 62)'
                        : isProne
                          ? 'rotate(24 30 66)'
                          : 'rotate(8 30 62)'
              }
            >
              <rect x="14" y="59" width="17" height="7" rx="3" fill="url(#walleMetalGrad)" stroke="#334155" strokeWidth="1.2" />
              <path d="M14 58 l-6 -3 l2 7 l-2 6 l6 -3" fill="#475569" stroke="#1e293b" strokeWidth="1.1" strokeLinejoin="round" />
            </g>

            <g
              className={isEating ? 'pet-eat-arm' : isWorking ? 'pet-work-arm-right' : undefined}
              transform={
                isCheering
                  ? 'rotate(48 90 62)'
                  : isEating
                    ? 'rotate(18 90 62)'
                    : showCube
                      ? 'rotate(12 90 62)'
                      : isDragging
                        ? 'rotate(30 90 62)'
                        : isProne
                          ? 'rotate(-24 90 66)'
                          : 'rotate(-8 90 62)'
              }
            >
              <rect x="89" y="59" width="17" height="7" rx="3" fill="url(#walleMetalGrad)" stroke="#334155" strokeWidth="1.2" />
              <path d="M106 58 l6 -3 l-2 7 l2 6 l-6 -3" fill="#475569" stroke="#1e293b" strokeWidth="1.1" strokeLinejoin="round" />
            </g>
          </g>
        )}

        {/* Sprout prop with soft glow for waiting / play */}
        {showSprout && !isTucked && (
          <g transform="translate(8 32)" className="pet-sprout-glow">
            <rect x="4" y="21" width="12" height="9" rx="2" fill="#92400e" stroke="#451a03" strokeWidth="1" />
            <path d="M10 21 C10 14 10 10 10 8" stroke="#16a34a" strokeWidth="2.4" strokeLinecap="round" fill="none" />
            <ellipse cx="6.5" cy="9" rx="4.5" ry="2.6" transform="rotate(-24 6.5 9)" fill="#22c55e" />
            <ellipse cx="13.5" cy="10" rx="4.5" ry="2.6" transform="rotate(24 13.5 10)" fill="#4ade80" />
          </g>
        )}

        {/* Compacted cube prop */}
        {showCube && !isTucked && !isEating && (
          <g transform="translate(92 48)" className="pet-cube-prop">
            <rect x="0" y="0" width="16" height="16" rx="2" fill="#a8a29e" stroke="#57534e" strokeWidth="1.3" />
            <path d="M0 6h16M6 0v16M11 6v10" stroke="#78716c" strokeWidth="1" />
          </g>
        )}

        {/* Steaming white rice bowl easter egg */}
        {isEating && !isTucked && (
          <g transform="translate(45 48)">
            <path d="M10 -2 Q8 -7 11 -11" stroke="rgba(255,255,255,0.85)" strokeWidth="1.6" fill="none" strokeLinecap="round" className="pet-steam-line" />
            <path d="M17 -3 Q19 -8 16 -12" stroke="rgba(255,255,255,0.75)" strokeWidth="1.6" fill="none" strokeLinecap="round" className="pet-steam-line is-delay" />
            <path d="M2 10 Q15 24 28 10 Z" fill="#f8fafc" stroke="#94a3b8" strokeWidth="1.5" />
            <path d="M4 10 Q15 1 26 10 Z" fill="#fffbeb" stroke="#e2e8f0" strokeWidth="1" />
            <line x1="20" y1="6" x2="31" y2="-4" stroke="#92400e" strokeWidth="2" strokeLinecap="round" />
          </g>
        )}

        {/* Telescoping neck + binocular eyes */}
        <g
          className="pet-walle-head"
          transform={`translate(0 ${headOffsetY})`}
          style={{ opacity: isTucked ? 0.08 : 1 }}
        >
          <rect x="55" y="34" width="10" height="14" rx="3" fill="url(#walleMetalGrad)" stroke="#334155" strokeWidth="1.2" />
          <rect x="51" y="39" width="18" height="4" rx="2" fill="#475569" />

          {/* Left eye housing */}
          <g transform={`rotate(${leftTilt} 48 26)`}>
            <path
              d="M28 18 Q28 12 36 12 L52 14 Q57 15 57 22 L57 31 Q57 37 50 37 L35 35 Q28 34 28 27 Z"
              fill="url(#walleMetalGrad)"
              stroke="#1e293b"
              strokeWidth="2"
            />
            <circle cx="43" cy="24.5" r="9.2" fill="url(#walleLensGrad)" stroke="#0f172a" strokeWidth="1.4" />
            {blink || bucket === 'sleep' ? (
              <path d="M35.5 25 Q43 29 50.5 25" stroke="#93c5fd" strokeWidth="2.4" fill="none" strokeLinecap="round" />
            ) : (
              <g transform={`translate(${pupilX} ${pupilY})`}>
                <circle cx="43" cy="24.5" r="6.4" fill="url(#walleGlow)" />
                <circle cx="40.5" cy="22" r="2.2" fill="#e0f2fe" opacity="0.92" />
                <circle cx="45.5" cy="26.5" r="1.1" fill="#bae6fd" opacity="0.7" />
              </g>
            )}
          </g>

          {/* Right eye housing */}
          <g transform={`rotate(${rightTilt} 72 26)`}>
            <path
              d="M92 18 Q92 12 84 12 L68 14 Q63 15 63 22 L63 31 Q63 37 70 37 L85 35 Q92 34 92 27 Z"
              fill="url(#walleMetalGrad)"
              stroke="#1e293b"
              strokeWidth="2"
            />
            <circle cx="77" cy="24.5" r="9.2" fill="url(#walleLensGrad)" stroke="#0f172a" strokeWidth="1.4" />
            {blink || bucket === 'sleep' ? (
              <path d="M69.5 25 Q77 29 84.5 25" stroke="#93c5fd" strokeWidth="2.4" fill="none" strokeLinecap="round" />
            ) : (
              <g transform={`translate(${pupilX} ${pupilY})`}>
                <circle cx="77" cy="24.5" r="6.4" fill="url(#walleGlow)" />
                <circle cx="74.5" cy="22" r="2.2" fill="#e0f2fe" opacity="0.92" />
                <circle cx="79.5" cy="26.5" r="1.1" fill="#bae6fd" opacity="0.7" />
              </g>
            )}
          </g>
        </g>
      </g>

      {/* Spinning思考小齿轮 */}
      {bucket === 'thinking' && (
        <g transform="translate(94 14)" className="pet-think-gear">
          <circle cx="0" cy="0" r="6" fill="#eab308" stroke="#78350f" strokeWidth="1.3" strokeDasharray="3 2" />
          <circle cx="0" cy="0" r="2.2" fill="#1e293b" />
        </g>
      )}

      {/* Sleeping Zzz indicator */}
      {bucket === 'sleep' && (
        <g className="pet-sleep-zzz" fill="#60a5fa" fontWeight="700" fontFamily="system-ui, sans-serif">
          <text x="86" y={isTucked ? 42 : 34} fontSize="12">Z</text>
          <text x="96" y={isTucked ? 31 : 23} fontSize="10" opacity="0.75">z</text>
          <text x="104" y={isTucked ? 22 : 14} fontSize="8" opacity="0.55">z</text>
        </g>
      )}

      {/* Emergency alert beacon */}
      {bucket === 'alert' && (
        <g transform="translate(52 34)">
          <rect x="0" y="4" width="16" height="10" rx="5" fill="#ef4444" className="pet-pulse-dot" />
          <circle cx="8" cy="4" r="3" fill="#fca5a5" opacity="0.9" />
        </g>
      )}
    </svg>
  );
}
