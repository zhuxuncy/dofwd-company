import { AlertCircle, CheckCircle2, HelpCircle, Sparkles } from 'lucide-react';
import type { HqDeskVisualState } from './hq-helpers';

const SKIN_TONES: Record<string, string> = {
  coordinator: '#f5d0b5',
  role_a01: '#eac1a4',
  role_a02: '#f6d5bc',
  role_a03: '#e7bc9e',
  role_a04: '#f7d8c2',
  role_a05: '#e9c3a7',
  role_a06: '#f3cfb4',
  role_a07: '#f5d1b7',
  role_a08: '#e6bb9c',
  role_a09: '#edd0ba',
};

const SHIRT_COLORS: Record<string, string> = {
  coordinator: 'var(--brand-primary)',
  role_a01: '#334155',
  role_a02: '#0891b2',
  role_a03: '#0d9488',
  role_a04: '#ea580c',
  role_a05: '#16a34a',
  role_a06: '#ca8a04',
  role_a07: '#0284c7',
  role_a08: '#dc2626',
  role_a09: '#d97706',
};

const HAIR_COLORS: Record<string, string> = {
  coordinator: '#1e293b',
  role_a01: '#334155',
  role_a02: '#1f2937',
  role_a03: '#3f2e21',
  role_a04: '#451a03',
  role_a05: '#1e293b',
  role_a06: '#292524',
  role_a07: '#27272a',
  role_a08: '#3f2a1d',
  role_a09: '#0f172a',
};

/**
 * Original modern flat-illustrated SVG character for each AI company role.
 * Responds to real task state with subtle idle/typing/review/done animations.
 */
export function HqRoleCharacter({
  roleKey,
  state = 'standby',
  size = 56,
}: {
  roleKey: string;
  state?: HqDeskVisualState;
  size?: number;
}) {
  const skin = SKIN_TONES[roleKey] ?? '#f5d0b5';
  const shirt = SHIRT_COLORS[roleKey] ?? 'var(--brand-primary)';
  const hair = HAIR_COLORS[roleKey] ?? '#1e293b';
  const isBusy = state === 'running' || state === 'reviewing';
  const isQa = roleKey === 'role_a09';
  const isCoordinator = roleKey === 'coordinator';

  return (
    <div
      className={`ohq-char-wrap is-${state}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 64 64"
        width={size}
        height={size}
        className="ohq-char-svg"
        fill="none"
      >
        {/* Ground shadow */}
        <ellipse cx="32" cy="57" rx="18" ry="4" fill="currentColor" opacity="0.1" />

        {/* Body / Torso */}
        <g className={isBusy ? 'ohq-char-body-busy' : 'ohq-char-body-idle'}>
          <rect x="17" y="34" width="30" height="22" rx="11" fill={shirt} />
          {/* Collar accent */}
          <path d="M26 35L32 41L38 35" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" opacity="0.88" />
          {/* Role tie / badge */}
          {isCoordinator && <circle cx="32" cy="45" r="3" fill="#ffffff" opacity="0.92" />}
          {isQa && <rect x="29" y="42" width="6" height="7" rx="2" fill="#fef3c7" />}

          {/* Head */}
          <circle cx="32" cy="23" r="12" fill={skin} />
          {/* Hair cap */}
          <path
            d={
              roleKey === 'role_a04' || roleKey === 'role_a02'
                ? 'M20 22C20 14 25.5 9.5 32 9.5C38.5 9.5 44 14 44 22C42 18 37 16 32 16C27 16 22 18 20 22Z'
                : 'M20 21C20 13.5 25.5 10 32 10C38.5 10 44 13.5 44 21C41 18.5 37 17.5 32 17.5C27 17.5 23 18.5 20 21Z'
            }
            fill={hair}
          />

          {/* Eyes */}
          <circle cx="28" cy="23.5" r="1.5" fill="#1e293b" />
          <circle cx="36" cy="23.5" r="1.5" fill="#1e293b" />

          {/* Glasses for Coordinator / A09 / A03 */}
          {(isCoordinator || isQa || roleKey === 'role_a03') && (
            <g stroke="#334155" strokeWidth="1.4" opacity="0.85">
              <circle cx="28" cy="23.5" r="3.4" fill="rgba(255,255,255,0.22)" />
              <circle cx="36" cy="23.5" r="3.4" fill="rgba(255,255,255,0.22)" />
              <line x1="31.4" y1="23.5" x2="32.6" y2="23.5" />
            </g>
          )}

          {/* Expression */}
          {state === 'failed' || state === 'escalated' ? (
            <path d="M29 29C30.5 27.6 33.5 27.6 35 29" stroke="#7f1d1d" strokeWidth="1.6" strokeLinecap="round" />
          ) : state === 'completed' || isCoordinator ? (
            <path d="M28.5 28C30 30 34 30 35.5 28" stroke="#78350f" strokeWidth="1.6" strokeLinecap="round" />
          ) : (
            <line x1="29.5" y1="28.5" x2="34.5" y2="28.5" stroke="#78350f" strokeWidth="1.4" strokeLinecap="round" />
          )}

          {/* Role accessory */}
          {isQa && (
            <g className={state === 'reviewing' ? 'ohq-qa-glass' : undefined}>
              <circle cx="46" cy="40" r="5" fill="#fef9c3" stroke="#92400e" strokeWidth="2" />
              <line x1="49.5" y1="43.5" x2="54" y2="48" stroke="#92400e" strokeWidth="2.4" strokeLinecap="round" />
            </g>
          )}
          {isCoordinator && (
            <path
              d="M21 20C21 12.5 26 8.5 32 8.5C38 8.5 43 12.5 43 20"
              stroke="var(--brand-primary)"
              strokeWidth="2.4"
              strokeLinecap="round"
            />
          )}
          {roleKey === 'role_a04' && (
            <circle cx="46" cy="45" r="3.5" fill="#fed7aa" stroke="#c2410c" strokeWidth="1.5" />
          )}

          {/* Laptop bar when busy */}
          {isBusy && !isQa && (
            <g>
              <rect x="21" y="47" width="22" height="9" rx="2.5" fill="#e2e8f0" stroke="#64748b" strokeWidth="1.2" />
              <circle cx="32" cy="51.5" r="1.4" fill="var(--brand-primary)" />
            </g>
          )}
        </g>
      </svg>

      {/* Single crisp floating state emblem */}
      {state === 'awaiting_human' && (
        <span className="ohq-char-emblem is-decision" title="待你拍板">
          <HelpCircle size={12} />
        </span>
      )}
      {(state === 'escalated' || state === 'failed') && (
        <span className="ohq-char-emblem is-issue" title="需处理">
          <AlertCircle size={12} />
        </span>
      )}
      {state === 'completed' && (
        <span className="ohq-char-emblem is-result" title="已完成">
          <CheckCircle2 size={12} />
        </span>
      )}
      {isCoordinator && state === 'standby' && (
        <span className="ohq-char-emblem is-brand" title="随时待命">
          <Sparkles size={11} />
        </span>
      )}
    </div>
  );
}
