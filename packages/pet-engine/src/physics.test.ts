import assert from 'node:assert/strict';
import test from 'node:test';
import { clampPetBodiesToBounds, createPetBody, launchSlingshot, stepPetPhysics } from './physics.js';

const DEFAULT_PHYSICS = {
  gravity: 980,
  bounce: 0.6,
  friction: 0.95,
  squashIntensity: 1,
  collisionEnabled: true,
  slingshotEnabled: true,
};

test('gravity drops pet to bottom bound and emits bounce event with squash', () => {
  const body = createPetBody({ id: 'p1', x: 200, y: 100, scale: 1 });
  let sawBounce = false;
  for (let i = 0; i < 60; i += 1) {
    const events = stepPetPhysics([body], { width: 800, height: 400 }, DEFAULT_PHYSICS, 0.016);
    if (events.some((e) => e.type === 'bounce')) sawBounce = true;
  }
  assert.ok(sawBounce, 'expected bounce on floor impact');
  assert.ok(body.y <= 400 - 8 - body.radius + 0.5);
});

test('launchSlingshot fires opposite to pull vector and clamps speed', () => {
  const body = createPetBody({ id: 'p1', x: 300, y: 300, scale: 1 });
  launchSlingshot(body, 220, 360, 1);
  assert.ok(body.vx > 0, 'pulling left should launch right');
  assert.ok(body.vy < 0, 'pulling down should launch up');
  assert.ok(Math.hypot(body.vx, body.vy) <= 1650.5);
});

test('two pets collide elastically and exchange momentum', () => {
  const a = createPetBody({ id: 'a', x: 200, y: 200, scale: 1 });
  const b = createPetBody({ id: 'b', x: 270, y: 200, scale: 1 });
  a.vx = 400;
  b.vx = -200;
  const events = stepPetPhysics([a, b], { width: 800, height: 400 }, DEFAULT_PHYSICS, 0.016);
  assert.ok(events.some((e) => e.type === 'collision'));
  assert.ok(a.vx < 400, 'left pet should slow/rebound');
  assert.ok(b.vx > -200, 'right pet should rebound right');
});

test('squash recovers smoothly back to (1,1)', () => {
  const body = createPetBody({ id: 's', x: 200, y: 344, scale: 1 });
  body.squashX = 1.35;
  body.squashY = 0.72;
  body.grounded = true;
  for (let i = 0; i < 40; i += 1) {
    stepPetPhysics([body], { width: 800, height: 400 }, DEFAULT_PHYSICS, 0.032);
  }
  assert.ok(Math.abs(body.squashX - 1) < 0.02);
  assert.ok(Math.abs(body.squashY - 1) < 0.02);
});

test('clampPetBodiesToBounds pulls off-screen pets back inside resized viewport', () => {
  const body = createPetBody({ id: 'c', x: 1400, y: 900, scale: 1 });
  body.walkTarget = { x: 1500, y: 920 };
  clampPetBodiesToBounds([body], { width: 390, height: 844, padding: 10 });
  assert.equal(body.x, 390 - 10 - body.radius);
  assert.equal(body.y, 844 - 10 - body.radius);
  assert.equal(body.walkTarget?.x, 390 - 10 - body.radius);
});
