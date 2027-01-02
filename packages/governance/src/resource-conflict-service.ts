import {
  DomainError,
  type ResourceConflictSeverity,
  type ResourceConflictType,
  type ResourceConflictView,
} from '@dofwd-company/contracts';
import {
  creatorChannelAccounts,
  enterprises,
  governanceResourceConflicts,
  operatingGoals,
  projects,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { appendAuditLog } from './control-service.js';

export interface ActiveGoalForConflictCheck {
  id: string;
  title: string;
  budgetCapRmb: number;
  spentRmb: number;
  projectCodes: string[];
  channelAccountIds: string[];
}

export interface DetectedConflictSpec {
  conflictKey: string;
  conflictType: ResourceConflictType;
  severity: ResourceConflictSeverity;
  resourceLabel: string;
  availableAmount: number | null;
  requestedAmount: number | null;
  shortfallAmount: number | null;
  affectedGoalIds: string[];
  summary: string;
}

/**
 * Pure conflict detector shared by sync and resolve re-check so detection
 * rules are deterministic and 100% unit-testable without a database.
 */
export function computeResourceConflicts(input: {
  companyBudgetLimitRmb: number | null;
  projectLimits: Array<{ code: string; name: string; budgetLimitRmb: number }>;
  channelAccountNames: Record<string, string>;
  activeGoals: ActiveGoalForConflictCheck[];
}): DetectedConflictSpec[] {
  const conflicts: DetectedConflictSpec[] = [];
  const goals = input.activeGoals;
  if (goals.length < 2) return conflicts;

  // 1. Company-wide shared budget oversubscription (blocking).
  if (input.companyBudgetLimitRmb !== null && input.companyBudgetLimitRmb > 0) {
    const requestedTotal = goals.reduce(
      (sum, g) => sum + Math.max(0, Number(g.budgetCapRmb) - Number(g.spentRmb)),
      0,
    );
    if (requestedTotal > input.companyBudgetLimitRmb) {
      const sortedIds = goals.map((g) => g.id).sort();
      const shortfall = Number((requestedTotal - input.companyBudgetLimitRmb).toFixed(2));
      conflicts.push({
        conflictKey: `budget:company:${sortedIds.join(',')}`,
        conflictType: 'budget_oversubscribed',
        severity: 'blocking',
        resourceLabel: '企业共享预算池',
        availableAmount: Number(input.companyBudgetLimitRmb.toFixed(2)),
        requestedAmount: Number(requestedTotal.toFixed(2)),
        shortfallAmount: shortfall,
        affectedGoalIds: sortedIds,
        summary: `共有 ${goals.length} 个进行中目标合计剩余预算上限 ¥${requestedTotal.toFixed(2)}，超出企业共享预算上限 ¥${input.companyBudgetLimitRmb.toFixed(2)}（缺口 ¥${shortfall.toFixed(2)}）。请调低部分目标预算或暂停后再重算。`,
      });
    }
  }

  // 2. Project-level shared budget oversubscription (blocking).
  for (const proj of input.projectLimits) {
    if (proj.budgetLimitRmb <= 0) continue;
    const matched = goals.filter((g) => g.projectCodes.includes(proj.code));
    if (matched.length < 2) continue;
    const requestedTotal = matched.reduce(
      (sum, g) => sum + Math.max(0, Number(g.budgetCapRmb) - Number(g.spentRmb)),
      0,
    );
    if (requestedTotal > proj.budgetLimitRmb) {
      const sortedIds = matched.map((g) => g.id).sort();
      const shortfall = Number((requestedTotal - proj.budgetLimitRmb).toFixed(2));
      conflicts.push({
        conflictKey: `budget:project:${proj.code}:${sortedIds.join(',')}`,
        conflictType: 'budget_oversubscribed',
        severity: 'blocking',
        resourceLabel: `项目「${proj.name}」预算池`,
        availableAmount: Number(proj.budgetLimitRmb.toFixed(2)),
        requestedAmount: Number(requestedTotal.toFixed(2)),
        shortfallAmount: shortfall,
        affectedGoalIds: sortedIds,
        summary: `${matched.map((g) => `「${g.title}」`).join('与')} 共享项目「${proj.name}」，合计申请剩余预算 ¥${requestedTotal.toFixed(2)}，超出项目上限 ¥${proj.budgetLimitRmb.toFixed(2)}（缺口 ¥${shortfall.toFixed(2)}）。`,
      });
    }
  }

  // 3. Shared creator channel account overlap across active goals (advisory).
  const byAccount = new Map<string, ActiveGoalForConflictCheck[]>();
  for (const g of goals) {
    for (const accId of new Set(g.channelAccountIds)) {
      const list = byAccount.get(accId) ?? [];
      list.push(g);
      byAccount.set(accId, list);
    }
  }
  for (const [accId, matched] of byAccount.entries()) {
    if (matched.length < 2) continue;
    const sortedIds = matched.map((g) => g.id).sort();
    const label = input.channelAccountNames[accId] ?? `渠道账号 ${accId.slice(0, 8)}`;
    conflicts.push({
      conflictKey: `channel:${accId}:${sortedIds.join(',')}`,
      conflictType: 'channel_overlap',
      severity: 'advisory',
      resourceLabel: label,
      availableAmount: null,
      requestedAmount: null,
      shortfallAmount: null,
      affectedGoalIds: sortedIds,
      summary: `仅提醒：${matched.map((g) => `「${g.title}」`).join('与')} 同时绑定了「${label}」，建议错峰排期避免内容冲突。`,
    });
  }

  return conflicts;
}

function toConflictView(row: typeof governanceResourceConflicts.$inferSelect): ResourceConflictView {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    conflictKey: row.conflictKey,
    conflictType: row.conflictType,
    severity: row.severity,
    resourceLabel: row.resourceLabel,
    availableAmount: row.availableAmount ?? null,
    requestedAmount: row.requestedAmount ?? null,
    shortfallAmount: row.shortfallAmount ?? null,
    affectedGoalIds: (row.affectedGoalIdsJson ?? []) as string[],
    summary: row.summary,
    status: row.status,
    resolutionNote: row.resolutionNote ?? null,
    resolvedByUserId: row.resolvedByUserId ?? null,
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    lastCheckedAt: row.lastCheckedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function syncAndListResourceConflicts(
  db: AppDatabase,
  enterpriseId: string,
): Promise<{ conflicts: ResourceConflictView[] }> {
  const now = new Date();
  const [[ent], goalRows, projectRows, accountRows] = await Promise.all([
    db
      .select({ companyBudgetLimit: enterprises.companyBudgetLimit })
      .from(enterprises)
      .where(eq(enterprises.id, enterpriseId))
      .limit(1),
    db
      .select()
      .from(operatingGoals)
      .where(
        and(eq(operatingGoals.enterpriseId, enterpriseId), eq(operatingGoals.status, 'active')),
      ),
    db
      .select({ code: projects.code, name: projects.name, budgetLimit: projects.budgetLimit })
      .from(projects)
      .where(eq(projects.enterpriseId, enterpriseId)),
    db
      .select({
        id: creatorChannelAccounts.id,
        displayName: creatorChannelAccounts.displayName,
        platform: creatorChannelAccounts.platform,
      })
      .from(creatorChannelAccounts)
      .where(eq(creatorChannelAccounts.enterpriseId, enterpriseId)),
  ]);

  const channelAccountNames: Record<string, string> = {};
  for (const a of accountRows) {
    channelAccountNames[a.id] = `${a.platform} · ${a.displayName}`;
  }

  const detected = computeResourceConflicts({
    companyBudgetLimitRmb:
      ent?.companyBudgetLimit != null ? Number(ent.companyBudgetLimit) : null,
    projectLimits: projectRows.map((p) => ({
      code: p.code,
      name: p.name,
      budgetLimitRmb: Number(p.budgetLimit ?? 0),
    })),
    channelAccountNames,
    activeGoals: goalRows.map((g) => ({
      id: g.id,
      title: g.title,
      budgetCapRmb: Number(g.budgetCapRmb ?? 0),
      spentRmb: Number(g.spentRmb ?? 0),
      projectCodes: Array.isArray(g.projectCodesJson) ? g.projectCodesJson : [],
      channelAccountIds: Array.isArray(g.channelAccountIdsJson) ? g.channelAccountIdsJson : [],
    })),
  });

  const detectedKeys = new Set(detected.map((d) => d.conflictKey));

  await db.transaction(async (tx) => {
    for (const d of detected) {
      await tx
        .insert(governanceResourceConflicts)
        .values({
          enterpriseId,
          conflictKey: d.conflictKey,
          conflictType: d.conflictType,
          severity: d.severity,
          resourceLabel: d.resourceLabel,
          availableAmount: d.availableAmount,
          requestedAmount: d.requestedAmount,
          shortfallAmount: d.shortfallAmount,
          affectedGoalIdsJson: d.affectedGoalIds,
          summary: d.summary,
          status: 'open',
          lastCheckedAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [governanceResourceConflicts.enterpriseId, governanceResourceConflicts.conflictKey],
          set: {
            severity: d.severity,
            resourceLabel: d.resourceLabel,
            availableAmount: d.availableAmount,
            requestedAmount: d.requestedAmount,
            shortfallAmount: d.shortfallAmount,
            affectedGoalIdsJson: d.affectedGoalIds,
            summary: d.summary,
            status: 'open',
            lastCheckedAt: now,
            updatedAt: now,
          },
        });
    }

    // Auto-resolve previously open conflicts that are no longer present after budget/goal adjustments.
    const openRows = await tx
      .select({ id: governanceResourceConflicts.id, conflictKey: governanceResourceConflicts.conflictKey })
      .from(governanceResourceConflicts)
      .where(
        and(
          eq(governanceResourceConflicts.enterpriseId, enterpriseId),
          eq(governanceResourceConflicts.status, 'open'),
        ),
      );
    const toResolveIds = openRows
      .filter((r) => !detectedKeys.has(r.conflictKey))
      .map((r) => r.id);
    if (toResolveIds.length > 0) {
      await tx
        .update(governanceResourceConflicts)
        .set({
          status: 'resolved',
          resolutionNote: '系统重算已解除冲突条件',
          resolvedAt: now,
          updatedAt: now,
        })
        .where(inArray(governanceResourceConflicts.id, toResolveIds));
    }
  });

  const openList = await db
    .select()
    .from(governanceResourceConflicts)
    .where(
      and(
        eq(governanceResourceConflicts.enterpriseId, enterpriseId),
        eq(governanceResourceConflicts.status, 'open'),
      ),
    )
    .orderBy(desc(governanceResourceConflicts.lastCheckedAt));

  return { conflicts: openList.map(toConflictView) };
}

export async function resolveResourceConflictWithRecheck(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    conflictId: string;
    userId: string;
    note?: string;
  },
): Promise<{ conflict: ResourceConflictView }> {
  // Always re-run live detection before allowing manual resolution.
  await syncAndListResourceConflicts(db, input.enterpriseId);

  const [row] = await db
    .select()
    .from(governanceResourceConflicts)
    .where(
      and(
        eq(governanceResourceConflicts.id, input.conflictId),
        eq(governanceResourceConflicts.enterpriseId, input.enterpriseId),
      ),
    )
    .limit(1);
  if (!row) {
    throw new DomainError('NOT_FOUND', '资源冲突记录不存在或不属于当前企业', {
      operation: 'resource_conflicts.resolve',
    });
  }

  if (row.status === 'resolved') {
    return { conflict: toConflictView(row) };
  }

  if (row.severity === 'blocking') {
    throw new DomainError(
      'CONFLICT',
      `该阻断级资源冲突尚未消除：${row.summary}`,
      { operation: 'resource_conflicts.resolve' },
    );
  }

  const now = new Date();
  const [updated] = await db
    .update(governanceResourceConflicts)
    .set({
      status: 'resolved',
      resolutionNote: input.note?.trim() || '管理员已确认并知悉该排期重叠提醒',
      resolvedByUserId: input.userId,
      resolvedAt: now,
      updatedAt: now,
    })
    .where(eq(governanceResourceConflicts.id, row.id))
    .returning();

  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: input.userId,
    action: 'resource_conflict.resolved',
    targetType: 'governance_resource_conflict',
    targetId: row.id,
    outcome: 'allowed',
    reason: input.note?.trim() || null,
    metadata: { conflictKey: row.conflictKey, severity: row.severity },
  });

  return { conflict: toConflictView(updated!) };
}
