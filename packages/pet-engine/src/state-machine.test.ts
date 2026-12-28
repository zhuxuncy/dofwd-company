import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveActiveBucket, shouldAllowProactiveEvent } from './state-machine.js';

test('sleep mode suppresses work, chatter, todo, balance, and ambient play', () => {
  assert.equal(
    resolveActiveBucket({
      sleeping: true,
      dragging: false,
      eating: true,
      chatOpen: true,
      walking: true,
      celebrating: true,
      workState: 'emergency_stop',
      ambientPlay: true,
    }),
    'sleep',
  );
  assert.equal(shouldAllowProactiveEvent(true, 'dream'), true);
  assert.equal(shouldAllowProactiveEvent(true, 'chatter'), false);
  assert.equal(shouldAllowProactiveEvent(true, 'todo'), false);
  assert.equal(shouldAllowProactiveEvent(true, 'balance'), false);
  assert.equal(shouldAllowProactiveEvent(true, 'work_bubble'), false);
  assert.equal(shouldAllowProactiveEvent(false, 'dream'), false);
  assert.equal(shouldAllowProactiveEvent(false, 'chatter'), true);
});

test('awake priority puts drag and emergency stop ahead of eat, waiting, and work', () => {
  assert.equal(
    resolveActiveBucket({
      sleeping: false,
      dragging: true,
      eating: false,
      chatOpen: false,
      walking: false,
      celebrating: false,
      workState: 'emergency_stop',
      ambientPlay: false,
    }),
    'drag',
  );
  assert.equal(
    resolveActiveBucket({
      sleeping: false,
      dragging: false,
      eating: true,
      chatOpen: false,
      walking: false,
      celebrating: false,
      workState: 'emergency_stop',
      ambientPlay: false,
    }),
    'alert',
  );
  assert.equal(
    resolveActiveBucket({
      sleeping: false,
      dragging: false,
      eating: false,
      chatOpen: false,
      walking: false,
      celebrating: false,
      workState: 'waiting_approval',
      ambientPlay: false,
    }),
    'waiting',
  );
});
