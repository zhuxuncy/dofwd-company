import { DomainError, type TaskStatus } from '@dofwd-company/contracts';
import { workflowTasks, type AppDatabase } from '@dofwd-company/db';
import { and, desc, eq, sql } from 'drizzle-orm';
import { appendAuditLog } from './control-service.js';
import { canClaimTask, computeFailureTransition, validateLeaseOwnership } from './task-rules.js';

export const DEFAULT_LEASE_MS = 120_000;

export async function listEnterpriseTasks(db: AppDatabase, enterpriseId: string) {
  return db
    .select()
    .from(workflowTasks)
    .where(eq(workflowTasks.enterpriseId, enterpriseId))
    .orderBy(desc(workflowTasks.updatedAt))
    .limit(100);
}

export async function enqueueOrGetTask(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    projectCode: string;
    taskType: string;
    dedupKey: string;
    userId: string;
    maxAttempts?: number;
  },
) {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(workflowTasks)
      .where(and(eq(workflowTasks.enterpriseId, input.enterpriseId), eq(workflowTasks.dedupKey, input.dedupKey)));
    if (existing) {
      return { task: existing, created: false };
    }

    const [created] = await tx
      .insert(workflowTasks)
      .values({
        enterpriseId: input.enterpriseId,
        campaignId: input.campaignId,
        projectCode: input.projectCode,
        taskType: input.taskType,
        dedupKey: input.dedupKey,
        status: 'queued',
        generation: 0,
        attemptCount: 0,
        maxAttempts: input.maxAttempts ?? 3,
        stepStateJson: {},
        createdByUserId: input.userId,
      })
      .returning();
    if (!created) throw new DomainError('PERMANENT_FAILURE', '创建任务失败', { operation: 'task.enqueue' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'task.enqueued',
      targetType: 'workflow_task',
      targetId: created.id,
      outcome: 'allowed',
      metadata: { dedupKey: input.dedupKey, campaignId: input.campaignId, taskType: input.taskType },
    });

    return { task: created, created: true };
  });
}

async function lockTaskRow(
  tx: Parameters<Parameters<AppDatabase['transaction']>[0]>[0],
  enterpriseId: string,
  taskId: string,
) {
  const locked = await tx.execute(
    sql`SELECT * FROM workflow_tasks WHERE id = ${taskId} AND enterprise_id = ${enterpriseId} FOR UPDATE`,
  );
  const row = locked.rows[0] as
    | {
        id: string;
        status: string;
        generation: number;
        attempt_count: number;
        max_attempts: number;
        lease_owner: string | null;
        lease_expires_at: Date | string | null;
        step_state_json: Record<string, unknown> | null;
      }
    | undefined;
  if (!row) {
    throw new DomainError('NOT_FOUND', '任务不存在', { operation: 'task.lock' });
  }
  return {
    id: row.id,
    status: row.status as TaskStatus,
    generation: Number(row.generation),
    attemptCount: Number(row.attempt_count),
    maxAttempts: Number(row.max_attempts),
    leaseOwner: row.lease_owner,
    leaseExpiresAt: row.lease_expires_at ? new Date(row.lease_expires_at) : null,
    stepStateJson: row.step_state_json ?? {},
  };
}

export async function claimTaskLease(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    taskId: string;
    leaseOwner: string;
    leaseMs?: number;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  const leaseExpiresAt = new Date(now.getTime() + (input.leaseMs ?? DEFAULT_LEASE_MS));

  return db.transaction(async (tx) => {
    const task = await lockTaskRow(tx, input.enterpriseId, input.taskId);
    const check = canClaimTask(task, now);
    if (!check.ok) {
      throw new DomainError('CONFLICT', check.reason ?? '无法领取任务租约', {
        operation: 'task.claim',
        details: { status: task.status, attemptCount: task.attemptCount, maxAttempts: task.maxAttempts },
      });
    }

    const [updated] = await tx
      .update(workflowTasks)
      .set({
        status: 'leased',
        generation: task.generation + 1,
        attemptCount: task.attemptCount + 1,
        leaseOwner: input.leaseOwner,
        leaseExpiresAt,
        updatedAt: now,
      })
      .where(and(eq(workflowTasks.id, input.taskId), eq(workflowTasks.enterpriseId, input.enterpriseId)))
      .returning();
    if (!updated) throw new DomainError('PERMANENT_FAILURE', '领取任务租约失败', { operation: 'task.claim' });
    return updated;
  });
}

export async function saveTaskStepResult(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    taskId: string;
    leaseOwner: string;
    generation: number;
    stepKey: string;
    stepValue: Record<string, unknown>;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    const task = await lockTaskRow(tx, input.enterpriseId, input.taskId);
    const check = validateLeaseOwnership(task, input.leaseOwner, input.generation, now);
    if (!check.ok) {
      throw new DomainError('CONFLICT', check.reason ?? '任务租约失效', { operation: 'task.step.save' });
    }

    const nextState = { ...task.stepStateJson, [input.stepKey]: input.stepValue };
    const [updated] = await tx
      .update(workflowTasks)
      .set({ stepStateJson: nextState, updatedAt: now })
      .where(and(eq(workflowTasks.id, input.taskId), eq(workflowTasks.enterpriseId, input.enterpriseId)))
      .returning();
    if (!updated) throw new DomainError('PERMANENT_FAILURE', '保存步骤结果失败', { operation: 'task.step.save' });
    return updated;
  });
}

export async function completeTaskLease(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    taskId: string;
    leaseOwner: string;
    generation: number;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    const task = await lockTaskRow(tx, input.enterpriseId, input.taskId);
    const check = validateLeaseOwnership(task, input.leaseOwner, input.generation, now);
    if (!check.ok) {
      throw new DomainError('CONFLICT', check.reason ?? '任务租约失效', { operation: 'task.complete' });
    }

    const [updated] = await tx
      .update(workflowTasks)
      .set({
        status: 'succeeded',
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: null,
        updatedAt: now,
      })
      .where(and(eq(workflowTasks.id, input.taskId), eq(workflowTasks.enterpriseId, input.enterpriseId)))
      .returning();
    if (!updated) throw new DomainError('PERMANENT_FAILURE', '完成任务失败', { operation: 'task.complete' });
    return updated;
  });
}

export async function failTaskLease(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    taskId: string;
    leaseOwner: string;
    generation: number;
    errorMessage: string;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    const task = await lockTaskRow(tx, input.enterpriseId, input.taskId);
    const check = validateLeaseOwnership(task, input.leaseOwner, input.generation, now);
    if (!check.ok) {
      throw new DomainError('CONFLICT', check.reason ?? '任务租约失效', { operation: 'task.fail' });
    }

    const nextStatus = computeFailureTransition(task.attemptCount, task.maxAttempts);
    const [updated] = await tx
      .update(workflowTasks)
      .set({
        status: nextStatus,
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: input.errorMessage.slice(0, 1000),
        updatedAt: now,
      })
      .where(and(eq(workflowTasks.id, input.taskId), eq(workflowTasks.enterpriseId, input.enterpriseId)))
      .returning();
    if (!updated) throw new DomainError('PERMANENT_FAILURE', '更新任务失败状态出错', { operation: 'task.fail' });
    return updated;
  });
}
