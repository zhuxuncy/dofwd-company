import {
  DomainError,
  type BudgetReservationStatus,
  type BudgetTransitionAction,
} from '@dofwd-company/contracts';
import { budgetReservations, controlStops, projects, type AppDatabase } from '@dofwd-company/db';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { appendAuditLog } from './control-service.js';
import { evaluateBudgetReservation, resolveBudgetTransition } from './quota-rules.js';

export interface ProjectBudgetSummary {
  projectId: string;
  projectCode: string;
  projectName: string;
  budgetLimit: number;
  reservedUnits: number;
  settledUnits: number;
  reconcileUnits: number;
  committedUnits: number;
  remainingUnits: number;
}

export interface EnterpriseBudgetSummary {
  totals: {
    budgetLimit: number;
    reservedUnits: number;
    settledUnits: number;
    reconcileUnits: number;
    remainingUnits: number;
  };
  projects: ProjectBudgetSummary[];
}

export async function getEnterpriseBudgetSummary(
  db: AppDatabase,
  enterpriseId: string,
): Promise<EnterpriseBudgetSummary> {
  const [projectRows, aggRows] = await Promise.all([
    db
      .select({
        id: projects.id,
        code: projects.code,
        name: projects.name,
        budgetLimit: projects.budgetLimit,
      })
      .from(projects)
      .where(eq(projects.enterpriseId, enterpriseId))
      .orderBy(projects.code),
    db
      .select({
        projectCode: budgetReservations.projectCode,
        status: budgetReservations.status,
        totalUnits: sql<number>`coalesce(sum(${budgetReservations.units}), 0)`,
      })
      .from(budgetReservations)
      .where(eq(budgetReservations.enterpriseId, enterpriseId))
      .groupBy(budgetReservations.projectCode, budgetReservations.status),
  ]);

  const usageMap = new Map<string, { reserved: number; settled: number; reconcile: number }>();
  for (const row of aggRows) {
    const entry = usageMap.get(row.projectCode) ?? { reserved: 0, settled: 0, reconcile: 0 };
    const units = Number(row.totalUnits);
    if (row.status === 'reserved') entry.reserved += units;
    if (row.status === 'settled') entry.settled += units;
    if (row.status === 'reconcile_required') entry.reconcile += units;
    usageMap.set(row.projectCode, entry);
  }

  const projectSummaries: ProjectBudgetSummary[] = projectRows.map((p) => {
    const usage = usageMap.get(p.code) ?? { reserved: 0, settled: 0, reconcile: 0 };
    const committedUnits = usage.reserved + usage.settled + usage.reconcile;
    return {
      projectId: p.id,
      projectCode: p.code,
      projectName: p.name,
      budgetLimit: p.budgetLimit,
      reservedUnits: usage.reserved,
      settledUnits: usage.settled,
      reconcileUnits: usage.reconcile,
      committedUnits,
      remainingUnits: p.budgetLimit - committedUnits,
    };
  });

  const totals = projectSummaries.reduce(
    (acc, p) => ({
      budgetLimit: acc.budgetLimit + p.budgetLimit,
      reservedUnits: acc.reservedUnits + p.reservedUnits,
      settledUnits: acc.settledUnits + p.settledUnits,
      reconcileUnits: acc.reconcileUnits + p.reconcileUnits,
      remainingUnits: acc.remainingUnits + p.remainingUnits,
    }),
    { budgetLimit: 0, reservedUnits: 0, settledUnits: 0, reconcileUnits: 0, remainingUnits: 0 },
  );

  return { totals, projects: projectSummaries };
}

export async function listBudgetReservations(
  db: AppDatabase,
  enterpriseId: string,
  projectCode?: string,
) {
  const conditions = [eq(budgetReservations.enterpriseId, enterpriseId)];
  if (projectCode) conditions.push(eq(budgetReservations.projectCode, projectCode));
  return db
    .select()
    .from(budgetReservations)
    .where(and(...conditions))
    .orderBy(desc(budgetReservations.createdAt))
    .limit(100);
}

export async function reserveBudget(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    projectCode: string;
    taskKey: string;
    units: number;
    reason?: string;
    createdById: string;
  },
) {
  return db.transaction(async (tx) => {
    // Lock the enterprise row first to serialize shared company-wide budget pool checks (e.g. V5 limit=6).
    const lockedEnterprise = await tx.execute(
      sql`SELECT id, company_budget_limit FROM enterprises WHERE id = ${input.enterpriseId} FOR UPDATE`,
    );
    const enterpriseRow = lockedEnterprise.rows[0] as
      | { id: string; company_budget_limit: number | null }
      | undefined;
    if (!enterpriseRow) {
      throw new DomainError('NOT_FOUND', '企业不存在', { operation: 'budget.reserve' });
    }

    // Lock the project row so concurrent reservations cannot oversell the same budget cap.
    const lockedProject = await tx.execute(
      sql`SELECT id, budget_limit FROM projects WHERE enterprise_id = ${input.enterpriseId} AND code = ${input.projectCode} FOR UPDATE`,
    );
    const projectRow = lockedProject.rows[0] as { id: string; budget_limit: number } | undefined;
    if (!projectRow) {
      throw new DomainError('NOT_FOUND', `项目 ${input.projectCode} 不存在`, {
        operation: 'budget.reserve',
        field: 'projectCode',
      });
    }

    const [existing] = await tx
      .select()
      .from(budgetReservations)
      .where(
        and(
          eq(budgetReservations.enterpriseId, input.enterpriseId),
          eq(budgetReservations.taskKey, input.taskKey),
        ),
      );
    if (existing) {
      if (existing.projectCode !== input.projectCode || existing.units !== input.units) {
        throw new DomainError('CONFLICT', '相同 taskKey 已存在且预占参数不一致', {
          operation: 'budget.reserve',
          field: 'taskKey',
        });
      }
      return { reservation: existing, idempotent: true };
    }

    // Active emergency stop blocks new budget reservations (idempotent replay above still succeeds).
    const activeStops = await tx
      .select({
        id: controlStops.id,
        projectScope: controlStops.projectScope,
        mode: controlStops.mode,
        reason: controlStops.reason,
      })
      .from(controlStops)
      .where(
        and(
          eq(controlStops.enterpriseId, input.enterpriseId),
          eq(controlStops.active, true),
          inArray(controlStops.projectScope, ['*', input.projectCode]),
        ),
      );
    if (activeStops.length > 0) {
      const stop = activeStops[0]!;
      throw new DomainError(
        'CONFLICT',
        `当前范围（${stop.projectScope}）处于紧急停派/暂停状态（${stop.mode}）：${stop.reason}，禁止新增预算预占`,
        {
          operation: 'budget.reserve',
          details: { stopId: stop.id, projectScope: stop.projectScope, mode: stop.mode },
        },
      );
    }

    const aggRows = await tx
      .select({
        status: budgetReservations.status,
        totalUnits: sql<number>`coalesce(sum(${budgetReservations.units}), 0)`,
      })
      .from(budgetReservations)
      .where(
        and(
          eq(budgetReservations.enterpriseId, input.enterpriseId),
          eq(budgetReservations.projectCode, input.projectCode),
        ),
      )
      .groupBy(budgetReservations.status);

    let reservedUnits = 0;
    let settledUnits = 0;
    let reconcileUnits = 0;
    for (const row of aggRows) {
      const units = Number(row.totalUnits);
      if (row.status === 'reserved') reservedUnits += units;
      if (row.status === 'settled') settledUnits += units;
      if (row.status === 'reconcile_required') reconcileUnits += units;
    }

    const check = evaluateBudgetReservation({
      projectBudgetLimit: Number(projectRow.budget_limit),
      reservedUnits,
      settledUnits,
      reconcileUnits,
      requestedUnits: input.units,
    });
    if (!check.allowed) {
      throw new DomainError('CONFLICT', check.reason ?? '预算不足', {
        operation: 'budget.reserve',
        details: {
          budgetLimit: Number(projectRow.budget_limit),
          committedUnits: check.committedUnits,
          requestedUnits: input.units,
        },
      });
    }

    if (enterpriseRow.company_budget_limit !== null) {
      const companyAgg = await tx
        .select({
          totalUnits: sql<number>`coalesce(sum(${budgetReservations.units}), 0)`,
        })
        .from(budgetReservations)
        .where(
          and(
            eq(budgetReservations.enterpriseId, input.enterpriseId),
            sql`${budgetReservations.status} IN ('reserved', 'settled', 'reconcile_required')`,
          ),
        );
      const companyCommitted = Number(companyAgg[0]?.totalUnits ?? 0);
      const companyLimit = Number(enterpriseRow.company_budget_limit);
      if (companyCommitted + input.units > companyLimit) {
        throw new DomainError(
          'CONFLICT',
          `公司总预算额度不足（总上限 ${companyLimit}，已占用/已结 ${companyCommitted}，本次请求 ${input.units}）`,
          {
            operation: 'budget.reserve',
            details: { companyLimit, companyCommitted, requestedUnits: input.units },
          },
        );
      }
    }

    const [created] = await tx
      .insert(budgetReservations)
      .values({
        enterpriseId: input.enterpriseId,
        projectCode: input.projectCode,
        taskKey: input.taskKey,
        units: input.units,
        status: 'reserved',
        reason: input.reason ?? null,
        createdById: input.createdById,
      })
      .returning();
    if (!created) throw new DomainError('PERMANENT_FAILURE', '创建预算预占失败', { operation: 'budget.reserve' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.createdById,
      action: 'budget.reserved',
      targetType: 'budget_reservation',
      targetId: created.id,
      outcome: 'allowed',
      reason: input.reason ?? null,
      metadata: {
        projectCode: input.projectCode,
        taskKey: input.taskKey,
        units: input.units,
        remainingAfter: check.remainingAfter,
      },
    });

    return { reservation: created, idempotent: false };
  });
}

export async function transitionBudgetReservation(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    reservationId: string;
    action: BudgetTransitionAction;
    reason?: string;
    actorId: string;
  },
) {
  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, status, project_code, task_key, units FROM budget_reservations WHERE id = ${input.reservationId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const existing = locked.rows[0] as
      | { id: string; status: string; project_code: string; task_key: string; units: number }
      | undefined;

    if (!existing) {
      throw new DomainError('NOT_FOUND', '预算预占记录不存在', { operation: 'budget.transition' });
    }

    const check = resolveBudgetTransition(existing.status as BudgetReservationStatus, input.action);
    if (!check.allowed) {
      throw new DomainError('CONFLICT', check.reason ?? '非法预算状态流转', {
        operation: 'budget.transition',
        field: 'status',
      });
    }

    const [updated] = await tx
      .update(budgetReservations)
      .set({
        status: check.nextStatus,
        reason: input.reason ?? null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(budgetReservations.id, input.reservationId),
          eq(budgetReservations.enterpriseId, input.enterpriseId),
        ),
      )
      .returning();
    if (!updated) throw new DomainError('PERMANENT_FAILURE', '更新预算预占状态失败', { operation: 'budget.transition' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.actorId,
      action: `budget.${check.nextStatus}`,
      targetType: 'budget_reservation',
      targetId: updated.id,
      outcome: 'allowed',
      reason: input.reason ?? null,
      metadata: {
        projectCode: existing.project_code,
        taskKey: existing.task_key,
        previousStatus: existing.status,
        nextStatus: check.nextStatus,
        units: existing.units,
      },
    });

    return updated;
  });
}
