import type { TaskStatus } from '@dofwd-company/contracts';

export interface TaskLeaseSnapshot {
  status: TaskStatus;
  generation: number;
  attemptCount: number;
  maxAttempts: number;
  leaseOwner: string | null;
  leaseExpiresAt: Date | null;
}

export function canClaimTask(task: TaskLeaseSnapshot, now: Date): { ok: boolean; reason?: string } {
  if (task.status === 'succeeded' || task.status === 'dead_letter' || task.status === 'cancelled') {
    return { ok: false, reason: `任务已处于终态 ${task.status}，禁止再次领取` };
  }
  if (task.attemptCount >= task.maxAttempts) {
    return { ok: false, reason: `任务已达到最大尝试次数 ${task.maxAttempts}` };
  }
  if (task.status === 'leased' && task.leaseExpiresAt && task.leaseExpiresAt.getTime() > now.getTime()) {
    return { ok: false, reason: '任务当前仍被其他 Worker 租用中' };
  }
  return { ok: true };
}

/**
 * Stale workers holding an older generation token are rejected even if they wake up later
 * and try to commit step outputs or final completion after lease takeover.
 */
export function validateLeaseOwnership(
  task: TaskLeaseSnapshot,
  leaseOwner: string,
  generation: number,
  now: Date,
): { ok: boolean; reason?: string } {
  if (task.status !== 'leased') {
    return { ok: false, reason: `任务状态为 ${task.status}，不再持有有效租约` };
  }
  if (task.leaseOwner !== leaseOwner || task.generation !== generation) {
    return {
      ok: false,
      reason: `租约归属或代际已失效（当前 generation=${task.generation}，传入 generation=${generation}）`,
    };
  }
  if (task.leaseExpiresAt && task.leaseExpiresAt.getTime() < now.getTime()) {
    return { ok: false, reason: '任务租约已过期，请重新领取' };
  }
  return { ok: true };
}

export function computeFailureTransition(attemptCount: number, maxAttempts: number): 'queued' | 'dead_letter' {
  return attemptCount >= maxAttempts ? 'dead_letter' : 'queued';
}
