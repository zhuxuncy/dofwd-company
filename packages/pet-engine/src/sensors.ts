import type { PetMobilePreferences } from '@dofwd-company/contracts';
import type { GravityVector } from './physics.js';

export interface MobileSensorCapabilities {
  secureContext: boolean;
  hasOrientation: boolean;
  hasMotion: boolean;
  hasHaptics: boolean;
  needsIosPermission: boolean;
}

export function detectMobileSensorCapabilities(): MobileSensorCapabilities {
  if (typeof window === 'undefined') {
    return {
      secureContext: false,
      hasOrientation: false,
      hasMotion: false,
      hasHaptics: false,
      needsIosPermission: false,
    };
  }
  const orientCtor = (window as unknown as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } })
    .DeviceOrientationEvent;
  const motionCtor = (window as unknown as { DeviceMotionEvent?: { requestPermission?: () => Promise<string> } })
    .DeviceMotionEvent;
  return {
    secureContext: Boolean(window.isSecureContext),
    hasOrientation: typeof orientCtor !== 'undefined',
    hasMotion: typeof motionCtor !== 'undefined',
    hasHaptics: typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function',
    needsIosPermission:
      typeof orientCtor?.requestPermission === 'function' || typeof motionCtor?.requestPermission === 'function',
  };
}

export async function requestIosSensorPermission(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const orientCtor = (window as unknown as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } })
    .DeviceOrientationEvent;
  const motionCtor = (window as unknown as { DeviceMotionEvent?: { requestPermission?: () => Promise<string> } })
    .DeviceMotionEvent;
  try {
    let granted = true;
    if (typeof orientCtor?.requestPermission === 'function') {
      granted = (await orientCtor.requestPermission()) === 'granted';
    }
    if (granted && typeof motionCtor?.requestPermission === 'function') {
      granted = (await motionCtor.requestPermission()) === 'granted';
    }
    return granted;
  } catch {
    return false;
  }
}

export function triggerHaptic(enabled: boolean, durationMs = 18): void {
  if (!enabled) return;
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  try {
    navigator.vibrate(Math.max(8, Math.min(80, Math.round(durationMs))));
  } catch {
    // Skipped silently on unsupported devices (iOS / desktop)
  }
}

export function attachMobileSensors(
  prefs: PetMobilePreferences,
  baseGravity: number,
  callbacks: {
    onGravityChange: (vec: GravityVector | null) => void;
    onShake: (impulseX: number, impulseY: number) => void;
  },
): () => void {
  if (typeof window === 'undefined' || !window.isSecureContext) {
    callbacks.onGravityChange(null);
    return () => undefined;
  }

  let lastShakeAt = 0;

  const onOrientation = (ev: DeviceOrientationEvent) => {
    if (!prefs.tiltGravityEnabled) {
      callbacks.onGravityChange(null);
      return;
    }
    const beta = ev.beta ?? 90; // front-back tilt (-180..180)
    const gamma = ev.gamma ?? 0; // left-right tilt (-90..90)
    const gx = Math.max(-1, Math.min(1, gamma / 45)) * baseGravity * 0.95;
    const gy = Math.max(-1, Math.min(1, beta / 45)) * baseGravity;
    callbacks.onGravityChange({ gx, gy: Math.abs(gy) < 80 ? 0 : gy });
  };

  const onMotion = (ev: DeviceMotionEvent) => {
    if (!prefs.shakeThrowEnabled) return;
    const acc = ev.accelerationIncludingGravity;
    if (!acc || acc.x === null || acc.y === null || acc.z === null) return;
    const magnitude = Math.hypot(acc.x, acc.y, acc.z);
    const now = Date.now();
    if (magnitude > 24 && now - lastShakeAt > 650) {
      lastShakeAt = now;
      const ix = (acc.x || (Math.random() - 0.5) * 14) * 58;
      const iy = -Math.max(480, Math.abs(acc.y) * 65);
      callbacks.onShake(ix, iy);
    }
  };

  if (prefs.tiltGravityEnabled) {
    window.addEventListener('deviceorientation', onOrientation, { passive: true });
  } else {
    callbacks.onGravityChange(null);
  }
  if (prefs.shakeThrowEnabled) {
    window.addEventListener('devicemotion', onMotion, { passive: true });
  }

  return () => {
    window.removeEventListener('deviceorientation', onOrientation);
    window.removeEventListener('devicemotion', onMotion);
  };
}
