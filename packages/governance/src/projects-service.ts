import { DomainError } from '@dofwd-company/contracts';
import { budgetReservations, campaigns, projects, type AppDatabase } from '@dofwd-company/db';
import { and, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { appendAuditLog } from './control-service.js';

export async function listEnterpriseProjects(
  db: AppDatabase,
  enterpriseId: string,
  options?: { includeArchived?: boolean },
) {
  const conditions = [eq(projects.enterpriseId, enterpriseId)];
  if (!options?.includeArchived) {
    conditions.push(isNull(projects.archivedAt));
  }
  return db
    .select()
    .from(projects)
    .where(and(...conditions))
    .orderBy(desc(projects.createdAt));
}

export async function createProject(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    code: string;
    name: string;
    objective: string;
    active: boolean;
    budgetLimit: number;
    targetCount: number;
    deadlineAt: string;
    channelsJson: string[];
  },
) {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.enterpriseId, input.enterpriseId), eq(projects.code, input.code)));
    if (existing) {
      throw new DomainError('CONFLICT', `项目代码 ${input.code} 已存在`, {
        operation: 'project.create',
        field: 'code',
      });
    }

    const [created] = await tx
      .insert(projects)
      .values({
        enterpriseId: input.enterpriseId,
        code: input.code,
        name: input.name,
        objective: input.objective,
        active: input.active,
        budgetLimit: input.budgetLimit,
        targetCount: input.targetCount,
        deadlineAt: new Date(input.deadlineAt),
        channelsJson: input.channelsJson,
        version: 1,
      })
      .returning();
    if (!created) throw new DomainError('PERMANENT_FAILURE', '创建项目失败', { operation: 'project.create' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'project.created',
      targetType: 'project',
      targetId: created.id,
      outcome: 'allowed',
      metadata: {
        code: created.code,
        budgetLimit: created.budgetLimit,
        targetCount: created.targetCount,
      },
    });

    return created;
  });
}

export async function updateProject(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    projectId: string;
    userId: string;
    expectedVersion: number;
    name?: string;
    objective?: string;
    active?: boolean;
    budgetLimit?: number;
    targetCount?: number;
    deadlineAt?: string;
    channelsJson?: string[];
  },
) {
  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, code, version, budget_limit FROM projects WHERE id = ${input.projectId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const existing = locked.rows[0] as
      | { id: string; code: string; version: number; budget_limit: number }
      | undefined;

    if (!existing) {
      throw new DomainError('NOT_FOUND', '推广项目不存在', { operation: 'project.update' });
    }
    if (Number(existing.version) !== input.expectedVersion) {
      throw new DomainError('CONFLICT', '项目已被他人修改，请刷新后重试', {
        operation: 'project.update',
        field: 'expectedVersion',
        details: { currentVersion: Number(existing.version) },
      });
    }

    if (input.budgetLimit !== undefined) {
      const [committedRow] = await tx
        .select({ totalUnits: sql<number>`coalesce(sum(${budgetReservations.units}), 0)` })
        .from(budgetReservations)
        .where(
          and(
            eq(budgetReservations.enterpriseId, input.enterpriseId),
            eq(budgetReservations.projectCode, existing.code),
            inArray(budgetReservations.status, ['reserved', 'settled', 'reconcile_required']),
          ),
        );
      const committed = Number(committedRow?.totalUnits ?? 0);
      if (input.budgetLimit < committed) {
        throw new DomainError('CONFLICT', `预算上限不能低于已占用额度（当前已占用 ${committed}）`, {
          operation: 'project.update',
          field: 'budgetLimit',
          details: { committedUnits: committed },
        });
      }
    }

    const patch: Partial<typeof projects.$inferInsert> = {
      version: Number(existing.version) + 1,
      updatedAt: new Date(),
    };
    if (input.name !== undefined) patch.name = input.name;
    if (input.objective !== undefined) patch.objective = input.objective;
    if (input.active !== undefined) patch.active = input.active;
    if (input.budgetLimit !== undefined) patch.budgetLimit = input.budgetLimit;
    if (input.targetCount !== undefined) patch.targetCount = input.targetCount;
    if (input.deadlineAt !== undefined) patch.deadlineAt = new Date(input.deadlineAt);
    if (input.channelsJson !== undefined) patch.channelsJson = input.channelsJson;

    const [updated] = await tx
      .update(projects)
      .set(patch)
      .where(and(eq(projects.id, input.projectId), eq(projects.enterpriseId, input.enterpriseId)))
      .returning();
    if (!updated) throw new DomainError('PERMANENT_FAILURE', '更新项目失败', { operation: 'project.update' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'project.updated',
      targetType: 'project',
      targetId: updated.id,
      outcome: 'allowed',
      metadata: {
        code: updated.code,
        previousVersion: Number(existing.version),
        nextVersion: updated.version,
      },
    });

    return updated;
  });
}

export async function archiveOrDeleteProject(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    projectId: string;
    userId: string;
  },
): Promise<{ mode: 'deleted' | 'archived'; projectId: string }> {
  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, code, name, archived_at FROM projects WHERE id = ${input.projectId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const existing = locked.rows[0] as
      | { id: string; code: string; name: string; archived_at: Date | null }
      | undefined;
    if (!existing) {
      throw new DomainError('NOT_FOUND', '推广项目不存在', { operation: 'project.delete_or_archive' });
    }

    const [campaignCountRow] = await tx
      .select({ total: count() })
      .from(campaigns)
      .where(and(eq(campaigns.enterpriseId, input.enterpriseId), eq(campaigns.projectCode, existing.code)));
    const campaignCount = Number(campaignCountRow?.total ?? 0);

    if (campaignCount === 0) {
      await tx
        .delete(projects)
        .where(and(eq(projects.id, input.projectId), eq(projects.enterpriseId, input.enterpriseId)));
      await appendAuditLog(tx, {
        enterpriseId: input.enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: input.userId,
        action: 'project.deleted',
        targetType: 'project',
        targetId: input.projectId,
        outcome: 'allowed',
        metadata: { code: existing.code, name: existing.name },
      });
      return { mode: 'deleted', projectId: input.projectId };
    }

    if (!existing.archived_at) {
      await tx
        .update(projects)
        .set({ archivedAt: new Date(), active: false, updatedAt: new Date() })
        .where(and(eq(projects.id, input.projectId), eq(projects.enterpriseId, input.enterpriseId)));
    }
    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'project.archived',
      targetType: 'project',
      targetId: input.projectId,
      outcome: 'allowed',
      metadata: { code: existing.code, name: existing.name, campaignCount },
    });
    return { mode: 'archived', projectId: input.projectId };
  });
}

export async function unarchiveProject(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    projectId: string;
    userId: string;
  },
) {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(projects)
      .where(and(eq(projects.id, input.projectId), eq(projects.enterpriseId, input.enterpriseId)));
    if (!existing) {
      throw new DomainError('NOT_FOUND', '推广项目不存在', { operation: 'project.unarchive' });
    }
    const [updated] = await tx
      .update(projects)
      .set({ archivedAt: null, active: true, updatedAt: new Date() })
      .where(and(eq(projects.id, input.projectId), eq(projects.enterpriseId, input.enterpriseId)))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'project.unarchived',
      targetType: 'project',
      targetId: input.projectId,
      outcome: 'allowed',
      metadata: { code: existing.code, name: existing.name },
    });

    return updated!;
  });
}
