import type { BudgetReservationStatus, BudgetTransitionAction } from '@dofwd-company/contracts';

export interface BudgetEvaluationInput {
  projectBudgetLimit: number;
  reservedUnits: number;
  settledUnits: number;
  reconcileUnits: number;
  requestedUnits: number;
}

export interface BudgetEvaluationResult {
  allowed: boolean;
  committedUnits: number;
  remainingBefore: number;
  remainingAfter: number;
  reason?: string;
}

/**
 * `reconcile_required` units stay locked against the project cap so uncertain external calls
 * can never silently free budget and cause overspending.
 */
export function evaluateBudgetReservation(input: BudgetEvaluationInput): BudgetEvaluationResult {
  const committedUnits = input.reservedUnits + input.settledUnits + input.reconcileUnits;
  const remainingBefore = input.projectBudgetLimit - committedUnits;

  if (!Number.isInteger(input.requestedUnits) || input.requestedUnits <= 0) {
    return {
      allowed: false,
      committedUnits,
      remainingBefore,
      remainingAfter: remainingBefore,
      reason: '预占额度必须为正整数',
    };
  }

  const remainingAfter = remainingBefore - input.requestedUnits;
  if (remainingAfter < 0) {
    return {
      allowed: false,
      committedUnits,
      remainingBefore,
      remainingAfter,
      reason: `项目剩余预算不足（可用 ${Math.max(remainingBefore, 0)}，申请 ${input.requestedUnits}）`,
    };
  }

  return {
    allowed: true,
    committedUnits,
    remainingBefore,
    remainingAfter,
  };
}

const ACTION_TARGET_STATUS: Record<BudgetTransitionAction, BudgetReservationStatus> = {
  settle: 'settled',
  release: 'released',
  mark_reconcile: 'reconcile_required',
};

const ALLOWED_TRANSITIONS: Record<BudgetReservationStatus, readonly BudgetReservationStatus[]> = {
  reserved: ['settled', 'released', 'reconcile_required'],
  reconcile_required: ['settled', 'released'],
  settled: [],
  released: [],
};

export function resolveBudgetTransition(
  from: BudgetReservationStatus,
  action: BudgetTransitionAction,
): { allowed: boolean; nextStatus: BudgetReservationStatus; reason?: string } {
  const nextStatus = ACTION_TARGET_STATUS[action];
  if (!ALLOWED_TRANSITIONS[from].includes(nextStatus)) {
    return {
      allowed: false,
      nextStatus,
      reason: `预算状态 ${from} 不允许执行 ${action}`,
    };
  }
  return { allowed: true, nextStatus };
}
