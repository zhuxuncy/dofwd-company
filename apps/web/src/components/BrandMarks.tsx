import { useEffect, useState } from 'react';
import coverAirumoSandbox from '../assets/hub/cover-airumo-sandbox.jpg';
import coverRobotMarketing from '../assets/hub/cover-robot-marketing.jpg';
import hubHeroAmbient from '../assets/hub/hub-hero-ambient.jpg';

export type CompanyTemplateKey = 'robot-marketing' | 'airumo-sandbox';

export const HUB_HERO_AMBIENT = hubHeroAmbient;

export const COMPANY_COVER_MAP: Record<CompanyTemplateKey, string> = {
  'robot-marketing': coverRobotMarketing,
  'airumo-sandbox': coverAirumoSandbox,
};

/**
 * Geometric prism mark for dofwd-company platform header (replaces plain "DC" text tile).
 */
export function PlatformLogo({ size = 28 }: { size?: number }) {
  const radius = Math.round(size * 0.3);
  return (
    <span
      className="dc-platform-logo"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        display: 'inline-grid',
        placeItems: 'center',
        flex: 'none',
        background: 'linear-gradient(140deg, #5b4cf0 0%, #3b82f6 58%, #0ea5a4 100%)',
        boxShadow: '0 2px 8px rgba(79, 70, 229, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.38)',
      }}
      aria-hidden="true"
    >
      <svg width={Math.round(size * 0.62)} height={Math.round(size * 0.62)} viewBox="0 0 24 24" fill="none">
        <path
          d="M12 2.5L20 7.1V16.9L12 21.5L4 16.9V7.1L12 2.5Z"
          stroke="rgba(255,255,255,0.92)"
          strokeWidth="1.9"
          strokeLinejoin="round"
        />
        <path
          d="M12 2.5V12M12 12L20 7.1M12 12L4 7.1M12 12V21.5"
          stroke="rgba(255,255,255,0.58)"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <circle cx="12" cy="12" r="2.2" fill="#ffffff" />
      </svg>
    </span>
  );
}

/**
 * Renders a user-uploaded custom logo when present, gracefully falling back to
 * the built-in vector emblem if unset or if loading fails.
 */
export function CompanyEmblem({
  template,
  size = 40,
  logoUrl,
}: {
  template: CompanyTemplateKey;
  size?: number;
  logoUrl?: string | null;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [logoUrl]);

  const radius = Math.round(size * 0.29);

  if (logoUrl && !imgFailed) {
    return (
      <span
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          overflow: 'hidden',
          display: 'inline-block',
          flex: 'none',
          background: 'var(--bg-surface)',
          boxShadow: '0 2px 10px rgba(15, 23, 42, 0.12), inset 0 0 0 1px rgba(148, 163, 184, 0.22)',
        }}
        aria-hidden="true"
      >
        <img
          src={logoUrl}
          alt=""
          onError={() => setImgFailed(true)}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      </span>
    );
  }

  const isRobot = template === 'robot-marketing';
  const iconSize = Math.round(size * 0.54);

  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        display: 'inline-grid',
        placeItems: 'center',
        flex: 'none',
        background: isRobot
          ? 'linear-gradient(140deg, #0d9488 0%, #0ea5e9 100%)'
          : 'linear-gradient(140deg, #5b4cf0 0%, #6366f1 55%, #38bdf8 100%)',
        boxShadow: isRobot
          ? '0 4px 12px rgba(13, 148, 136, 0.26), inset 0 1px 0 rgba(255, 255, 255, 0.36)'
          : '0 4px 12px rgba(91, 76, 240, 0.26), inset 0 1px 0 rgba(255, 255, 255, 0.36)',
        color: '#ffffff',
      }}
      aria-hidden="true"
    >
      {isRobot ? (
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none">
          <rect x="5" y="7" width="14" height="10" rx="3.2" stroke="currentColor" strokeWidth="1.9" />
          <path d="M12 4V7M8 17L7 20M16 17L17 20" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
          <circle cx="9.5" cy="12" r="1.4" fill="currentColor" />
          <circle cx="14.5" cy="12" r="1.4" fill="currentColor" />
        </svg>
      ) : (
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none">
          <circle cx="12" cy="12" r="8" stroke="currentColor" strokeWidth="1.8" strokeOpacity="0.95" />
          <circle cx="12" cy="12" r="4.2" stroke="currentColor" strokeWidth="1.6" strokeOpacity="0.78" />
          <circle cx="12" cy="12" r="1.8" fill="currentColor" />
        </svg>
      )}
    </span>
  );
}
