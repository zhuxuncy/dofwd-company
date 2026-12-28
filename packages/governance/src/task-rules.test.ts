import assert from 'node:assert/strict';
import test from 'node:test';
import { canClaimTask, computeFailureTransition, validateLeaseOwnership } from './task-rules.js';

test('canClaimTask allows queued and expired leased tasks, rejects live lease and dead_letter', () => {
  const now = new Date('2026-12-23T04:00:00Z');
  assert.equal(
    canClaimTask(
      { status: 'queued', generation: 0, attemptCount: 0, maxAttempts: 3, leaseOwner: null, leaseExpiresAt: null },
      now,
    ).ok,
    true,
  );
  assert.equal(
    canClaimTask(
      {
        status: 'leased',
        generation: 1,
        attemptCount: 1,
        maxAttempts: 3,
        leaseOwner: 'w1',
        leaseExpiresAt: new Date('2026-12-23T04:05:00Z'),
      },
      now,
    ).ok,
    false,
  );
  assert.equal(
    canClaimTask(
      {
        status: 'leased',
        generation: 1,
        attemptCount: 1,
        maxAttempts: 3,
        leaseOwner: 'w1',
        leaseExpiresAt: new Date('2026-12-23T03:59:00Z'),
      },
      now,
    ).ok,
    true,
  );
  assert.equal(
    canClaimTask(
      { status: 'dead_letter', generation: 3, attemptCount: 3, maxAttempts: 3, leaseOwner: null, leaseExpiresAt: null },
      now,
    ).ok,
    false,
  );
});

test('validateLeaseOwnership rejects stale generation and computeFailureTransition caps at 3', () => {
  const now = new Date('2026-12-23T04:00:00Z');
  const current = {
    status: 'leased' as const,
    generation: 2,
    attemptCount: 2,
    maxAttempts: 3,
    leaseOwner: 'w2',
    leaseExpiresAt: new Date('2026-12-23T04:05:00Z'),
  };
  assert.equal(validateLeaseOwnership(current, 'w2', 2, now).ok, true);
  assert.equal(validateLeaseOwnership(current, 'w1', 1, now).ok, false);
  assert.equal(validateLeaseOwnership(current, 'w2', 1, now).ok, false);

  assert.equal(computeFailureTransition(1, 3), 'queued');
  assert.equal(computeFailureTransition(2, 3), 'queued');
  assert.equal(computeFailureTransition(3, 3), 'dead_letter');
});
