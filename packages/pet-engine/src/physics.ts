import type { PetPhysicsPreferences } from '@dofwd-company/contracts';

export interface PetPhysicsBody {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  facing: 1 | -1;
  squashX: number;
  squashY: number;
  rotation: number;
  grounded: boolean;
  dragging: boolean;
  slingshotOrigin: { x: number; y: number } | null;
  walkTarget: { x: number; y: number } | null;
  sleeping: boolean;
}

export interface PhysicsBounds {
  width: number;
  height: number;
  padding?: number;
}

export interface GravityVector {
  gx: number;
  gy: number;
}

export interface PhysicsEvent {
  type: 'bounce' | 'collision';
  petId: string;
  otherPetId?: string;
  intensity: number;
}

export const PET_BASE_RADIUS = 48;

export function createPetBody(input: {
  id: string;
  x: number;
  y: number;
  scale: number;
  sleeping?: boolean;
}): PetPhysicsBody {
  return {
    id: input.id,
    x: input.x,
    y: input.y,
    vx: 0,
    vy: 0,
    radius: PET_BASE_RADIUS * Math.max(0.5, Math.min(2.2, input.scale)),
    facing: 1,
    squashX: 1,
    squashY: 1,
    rotation: 0,
    grounded: false,
    dragging: false,
    slingshotOrigin: null,
    walkTarget: null,
    sleeping: Boolean(input.sleeping),
  };
}

export function applySquash(
  body: PetPhysicsBody,
  impactSpeed: number,
  axis: 'vertical' | 'horizontal',
  intensity: number,
): void {
  const strength = Math.min(0.42, (Math.abs(impactSpeed) / 1400) * 0.42 * intensity);
  if (strength < 0.03) return;
  if (axis === 'vertical') {
    body.squashX = Math.max(body.squashX, 1 + strength);
    body.squashY = Math.min(body.squashY, 1 - strength * 0.8);
  } else {
    body.squashY = Math.max(body.squashY, 1 + strength);
    body.squashX = Math.min(body.squashX, 1 - strength * 0.8);
  }
}

export function launchSlingshot(body: PetPhysicsBody, pullX: number, pullY: number, intensity = 1): void {
  const dx = body.x - pullX;
  const dy = body.y - pullY;
  const maxLaunchSpeed = 1650;
  const gain = 6.2;
  const rawVx = dx * gain;
  const rawVy = dy * gain;
  const mag = Math.hypot(rawVx, rawVy);
  if (mag > maxLaunchSpeed && mag > 0) {
    const scale = maxLaunchSpeed / mag;
    body.vx = rawVx * scale;
    body.vy = rawVy * scale;
  } else {
    body.vx = rawVx;
    body.vy = rawVy;
  }
  body.grounded = false;
  body.slingshotOrigin = null;
  body.walkTarget = null;
  if (Math.abs(body.vx) > 20) body.facing = body.vx >= 0 ? 1 : -1;
  applySquash(body, Math.hypot(body.vx, body.vy), 'horizontal', intensity);
}

export function stepPetPhysics(
  bodies: PetPhysicsBody[],
  bounds: PhysicsBounds,
  prefs: PetPhysicsPreferences,
  dtRaw: number,
  gravityVec?: GravityVector,
): PhysicsEvent[] {
  const dt = Math.min(Math.max(dtRaw, 0), 0.05);
  if (dt === 0) return [];
  const pad = bounds.padding ?? 8;
  const gx = gravityVec ? gravityVec.gx : 0;
  const gy = gravityVec ? gravityVec.gy : prefs.gravity;
  const events: PhysicsEvent[] = [];

  for (const body of bodies) {
    // Recover squash & stretch smoothly towards (1, 1).
    const recover = Math.min(1, dt * 11);
    body.squashX += (1 - body.squashX) * recover;
    body.squashY += (1 - body.squashY) * recover;

    if (body.dragging || body.slingshotOrigin) {
      body.rotation *= 0.85;
      continue;
    }

    // Guided walk toward target (G key or autonomous patrol) when awake & grounded.
    if (!body.sleeping && body.walkTarget && body.grounded) {
      const dx = body.walkTarget.x - body.x;
      if (Math.abs(dx) <= 6) {
        body.walkTarget = null;
        body.vx *= 0.4;
      } else {
        const dir = dx > 0 ? 1 : -1;
        body.facing = dir;
        body.vx = dir * Math.min(140, Math.abs(dx) * 3.5);
      }
    }

    body.vx += gx * dt;
    body.vy += gy * dt;

    // Air / ground damping
    if (body.grounded && !body.walkTarget) {
      body.vx *= Math.pow(prefs.friction, dt * 60);
      if (Math.abs(body.vx) < 4) body.vx = 0;
    } else {
      body.vx *= Math.pow(0.992, dt * 60);
    }

    body.x += body.vx * dt;
    body.y += body.vy * dt;

    // Tilt subtly with horizontal speed when airborne
    body.rotation = body.grounded ? body.rotation * 0.82 : Math.max(-0.28, Math.min(0.28, body.vx / 1400));

    const minX = pad + body.radius;
    const maxX = Math.max(minX, bounds.width - pad - body.radius);
    const minY = pad + body.radius;
    const maxY = Math.max(minY, bounds.height - pad - body.radius);

    body.grounded = false;

    if (body.x < minX) {
      body.x = minX;
      if (body.vx < -80) {
        applySquash(body, body.vx, 'horizontal', prefs.squashIntensity);
        events.push({ type: 'bounce', petId: body.id, intensity: Math.min(1, Math.abs(body.vx) / 1000) });
      }
      body.vx = Math.abs(body.vx) * prefs.bounce;
      body.facing = 1;
    } else if (body.x > maxX) {
      body.x = maxX;
      if (body.vx > 80) {
        applySquash(body, body.vx, 'horizontal', prefs.squashIntensity);
        events.push({ type: 'bounce', petId: body.id, intensity: Math.min(1, Math.abs(body.vx) / 1000) });
      }
      body.vx = -Math.abs(body.vx) * prefs.bounce;
      body.facing = -1;
    }

    if (body.y < minY) {
      body.y = minY;
      if (body.vy < -80) {
        applySquash(body, body.vy, 'vertical', prefs.squashIntensity);
        events.push({ type: 'bounce', petId: body.id, intensity: Math.min(1, Math.abs(body.vy) / 1000) });
      }
      body.vy = Math.abs(body.vy) * prefs.bounce;
    } else if (body.y >= maxY) {
      body.y = maxY;
      if (body.vy > 110) {
        applySquash(body, body.vy, 'vertical', prefs.squashIntensity);
        events.push({ type: 'bounce', petId: body.id, intensity: Math.min(1, Math.abs(body.vy) / 1000) });
        body.vy = -Math.abs(body.vy) * prefs.bounce;
      } else {
        body.vy = 0;
        body.grounded = true;
      }
    }
  }

  // Pairwise elastic collisions between pets
  if (prefs.collisionEnabled && bodies.length > 1) {
    for (let i = 0; i < bodies.length; i += 1) {
      for (let j = i + 1; j < bodies.length; j += 1) {
        const a = bodies[i]!;
        const b = bodies[j]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        const minDist = (a.radius + b.radius) * 0.88;
        if (dist >= minDist) continue;

        const nx = dist > 0.001 ? dx / dist : 1;
        const ny = dist > 0.001 ? dy / dist : 0;
        const overlap = minDist - dist;

        if (!a.dragging && !b.dragging) {
          a.x -= nx * overlap * 0.5;
          a.y -= ny * overlap * 0.5;
          b.x += nx * overlap * 0.5;
          b.y += ny * overlap * 0.5;
        } else if (a.dragging && !b.dragging) {
          b.x += nx * overlap;
          b.y += ny * overlap;
        } else if (!a.dragging && b.dragging) {
          a.x -= nx * overlap;
          a.y -= ny * overlap;
        }

        const rvx = b.vx - a.vx;
        const rvy = b.vy - a.vy;
        const relNorm = rvx * nx + rvy * ny;
        if (relNorm >= 0) continue;

        const impulse = (-(1 + prefs.bounce) * relNorm) / 2;
        if (!a.dragging) {
          a.vx -= impulse * nx;
          a.vy -= impulse * ny;
          applySquash(a, Math.abs(impulse), Math.abs(nx) > Math.abs(ny) ? 'horizontal' : 'vertical', prefs.squashIntensity);
        }
        if (!b.dragging) {
          b.vx += impulse * nx;
          b.vy += impulse * ny;
          applySquash(b, Math.abs(impulse), Math.abs(nx) > Math.abs(ny) ? 'horizontal' : 'vertical', prefs.squashIntensity);
        }
        const intensity = Math.min(1, Math.abs(relNorm) / 900);
        if (intensity > 0.08) {
          events.push({ type: 'collision', petId: a.id, otherPetId: b.id, intensity });
        }
      }
    }
  }

  return events;
}

export function clampPetBodiesToBounds(bodies: PetPhysicsBody[], bounds: PhysicsBounds): void {
  const pad = bounds.padding ?? 10;
  for (const body of bodies) {
    const minX = pad + body.radius;
    const maxX = Math.max(minX, bounds.width - pad - body.radius);
    const minY = pad + body.radius;
    const maxY = Math.max(minY, bounds.height - pad - body.radius);
    if (body.x < minX) body.x = minX;
    else if (body.x > maxX) body.x = maxX;
    if (body.y < minY) body.y = minY;
    else if (body.y > maxY) body.y = maxY;
    if (body.walkTarget) {
      body.walkTarget.x = Math.min(maxX, Math.max(minX, body.walkTarget.x));
      body.walkTarget.y = Math.min(maxY, Math.max(minY, body.walkTarget.y));
    }
  }
}
