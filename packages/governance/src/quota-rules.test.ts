import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateBudgetReservation, resolveBudgetTransition } from './quota-rules.js';

test('evaluateBudgetReservation keeps reconcile_required units committed', () => {
  const blocked = evaluateBudgetReservation({
    projectBudgetLimit: 10,
    reservedUnits: 3,
    settledUnits: 4,
    reconcileUnits: 2,
    requestedUnits: 2,
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.committedUnits, 9);
  assert.equal(blocked.remainingBefore, 1);

  const exact = evaluateBudgetReservation({
    projectBudgetLimit: 10,
    reservedUnits: 3,
    settledUnits: 4,
    reconcileUnits: 2,
    requestedUnits: 1,
  });
  assert.equal(exact.allowed, true);
  assert.equal(exact.remainingAfter, 0);
});

test('resolveBudgetTransition enforces terminal states', () => {
  assert.equal(resolveBudgetTransition('reserved', 'mark_reconcile').nextStatus, 'reconcile_required');
  assert.equal(resolveBudgetTransition('reconcile_required', 'settle').allowed, true);
  assert.equal(resolveBudgetTransition('reconcile_required', 'release').allowed, true);
  assert.equal(resolveBudgetTransition('settled', 'release').allowed, false);
  assert.equal(resolveBudgetTransition('released', 'settle').allowed, false);
});
