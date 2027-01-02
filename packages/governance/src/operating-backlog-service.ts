import {
  DomainError,
  STANDARD_CAPABILITY_PACKS,
  type CreateOperatingBacklogItemInput,
  type OperatingBacklogItemView,
  type OperatingBacklogStatus,
  type OperatingCycleDecisionSnapshot,
  type OperatingStaffWorkforceProfile,
  type UpdateOperatingBacklogItemInput,
} from '@dofwd-company/contracts';
import {
  campaigns,
  enterpriseCapabilityBindings,
  experienceMemories,
  operatingAnnotations,
  operatingBacklogItems,
  operatingGoals,
  operatingNodeReviews,
  operatingNodes,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';

const WORKFORCE_ROLE_KEYS = [
  'coordinator',
  'role_a01',
  'role_a02',
  'role_a03',
  'role_a04',
  'role_a05',
  'role_a06',
  'role_a07',
  'role_a08',
  'role_a09',
] as const;

const PRIORITY_RANK: Record<string, number> = {
  high: 3,
  normal: 2,
  low: 1,
};

function toBacklogView(row: typeof operatingBacklogItems.$inferSelect): OperatingBacklogItemView {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    goalId: row.goalId,
    title: row.title,
    notes: row.notes,
    channel: row.channel ?? null,
    priority: row.priority,
    status: row.status,
    consumedByCycleId: row.consumedByCycleId ?? null,
    createdByUserId: row.createdByUserId ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listOperatingBacklogItems(
  db: Pick<AppDatabase, 'select'>,
  enterpriseId: string,
  goalId: string,
  status?: OperatingBacklogStatus,
): Promise<OperatingBacklogItemView[]> {
  const conds = [
    eq(operatingBacklogItems.enterpriseId, enterpriseId),
    eq(operatingBacklogItems.goalId, goalId),
  ];
  if (status) conds.push(eq(operatingBacklogItems.status, status));

  const rows = await db
    .select()
    .from(operatingBacklogItems)
    .where(and(...conds))
    .orderBy(desc(operatingBacklogItems.createdAt))
    .limit(120);

  return rows
    .sort((a, b) => {
      const diff = (PRIORITY_RANK[b.priority] ?? 0) - (PRIORITY_RANK[a.priority] ?? 0);
      if (diff !== 0) return diff;
      return b.createdAt.getTime() - a.createdAt.getTime();
    })
    .map(toBacklogView);
}

export async function createOperatingBacklogItem(
  db: AppDatabase,
  enterpriseId: string,
  goalId: string,
  userId: string,
  input: CreateOperatingBacklogItemInput,
): Promise<OperatingBacklogItemView> {
  const [goal] = await db
    .select({ id: operatingGoals.id })
    .from(operatingGoals)
    .where(and(eq(operatingGoals.enterpriseId, enterpriseId), eq(operatingGoals.id, goalId)))
    .limit(1);
  if (!goal) {
    throw new DomainError('NOT_FOUND', '经营目标不存在或不属于当前企业', {
      operation: 'operating_hub.backlog.create',
    });
  }

  const [created] = await db
    .insert(operatingBacklogItems)
    .values({
      enterpriseId,
      goalId,
      title: input.title,
      notes: input.notes ?? '',
      channel: input.channel?.trim() || null,
      priority: input.priority ?? 'normal',
      status: 'queued',
      createdByUserId: userId,
    })
    .returning();

  return toBacklogView(created!);
}

export async function updateOperatingBacklogItem(
  db: AppDatabase,
  enterpriseId: string,
  itemId: string,
  input: UpdateOperatingBacklogItemInput,
): Promise<OperatingBacklogItemView> {
  const [existing] = await db
    .select()
    .from(operatingBacklogItems)
    .where(
      and(eq(operatingBacklogItems.enterpriseId, enterpriseId), eq(operatingBacklogItems.id, itemId)),
    )
    .limit(1);
  if (!existing) {
    throw new DomainError('NOT_FOUND', '选题记录不存在或不属于当前企业', {
      operation: 'operating_hub.backlog.update',
    });
  }

  const [updated] = await db
    .update(operatingBacklogItems)
    .set({
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      ...(input.channel !== undefined ? { channel: input.channel?.trim() || null } : {}),
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.consumedByCycleId !== undefined
        ? { consumedByCycleId: input.consumedByCycleId }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(operatingBacklogItems.id, existing.id))
    .returning();

  return toBacklogView(updated!);
}

export async function deleteOperatingBacklogItem(
  db: AppDatabase,
  enterpriseId: string,
  itemId: string,
): Promise<{ deleted: true }> {
  const deleted = await db
    .delete(operatingBacklogItems)
    .where(
      and(eq(operatingBacklogItems.enterpriseId, enterpriseId), eq(operatingBacklogItems.id, itemId)),
    )
    .returning({ id: operatingBacklogItems.id });
  if (deleted.length === 0) {
    throw new DomainError('NOT_FOUND', '选题记录不存在或不属于当前企业', {
      operation: 'operating_hub.backlog.delete',
    });
  }
  return { deleted: true };
}

/**
 * Builds an immutable decision snapshot when a cycle plan is submitted so bosses
 * can audit exactly what budget, annotations, and backlog signals drove the plan.
 * Runs sequential queries so it is safe inside a single Drizzle/pg transaction.
 */
export async function buildCycleDecisionSnapshotInTx(
  tx: Pick<AppDatabase, 'select'>,
  input: {
    enterpriseId: string;
    goal: {
      id: string;
      controlMode: 'async_auto' | 'checkpoint' | 'step_approval';
      budgetCapRmb: number;
      spentRmb: number;
    };
  },
): Promise<OperatingCycleDecisionSnapshot> {
  const openAnnotations = await tx
    .select({ id: operatingAnnotations.id })
    .from(operatingAnnotations)
    .where(
      and(
        eq(operatingAnnotations.enterpriseId, input.enterpriseId),
        eq(operatingAnnotations.goalId, input.goal.id),
        eq(operatingAnnotations.status, 'open'),
      ),
    );

  const backlogItems = await listOperatingBacklogItems(tx, input.enterpriseId, input.goal.id, 'queued');
  const queuedBacklogTitles = backlogItems.slice(0, 8).map((i) => i.title);

  const publishedRows = await tx
    .select({ total: sql<number>`count(*)` })
    .from(campaigns)
    .where(
      and(
        eq(campaigns.enterpriseId, input.enterpriseId),
        inArray(campaigns.status, ['published', 'exported']),
      ),
    );

  const remainingRmb = Math.max(0, Number((input.goal.budgetCapRmb - input.goal.spentRmb).toFixed(2)));
  const recentPublishedCount = Number(publishedRows[0]?.total ?? 0);

  return {
    capturedAt: new Date().toISOString(),
    controlMode: input.goal.controlMode,
    budgetCapRmb: Number(input.goal.budgetCapRmb),
    spentRmb: Number(input.goal.spentRmb),
    remainingRmb,
    openAnnotationCount: openAnnotations.length,
    queuedBacklogTitles,
    recentPublishedCount,
    summary: `规划采样：剩余预算 ¥${remainingRmb.toFixed(2)}，待处理批注 ${openAnnotations.length} 条，参考待采纳选题 ${queuedBacklogTitles.length} 条，历史已发布 ${recentPublishedCount} 篇。`,
  };
}

/**
 * Aggregates strictly factual workforce profiles across coordinator + A01–A09.
 * Never fabricates levels, XP, or placeholder scores (avgQaScore === null when unscored).
 */
export async function getOperatingWorkforceProfiles(
  db: AppDatabase,
  enterpriseId: string,
  options?: { enabledSkillCountByRole?: Record<string, number> },
): Promise<OperatingStaffWorkforceProfile[]> {
  const [nodeRows, reviewRows, memoryRows, bindingRows] = await Promise.all([
    db
      .select({
        id: operatingNodes.id,
        ownerRoleKey: operatingNodes.ownerRoleKey,
        status: operatingNodes.status,
      })
      .from(operatingNodes)
      .where(eq(operatingNodes.enterpriseId, enterpriseId)),
    db
      .select({
        nodeId: operatingNodeReviews.nodeId,
        verdict: operatingNodeReviews.verdict,
        score: operatingNodeReviews.score,
      })
      .from(operatingNodeReviews)
      .where(eq(operatingNodeReviews.enterpriseId, enterpriseId)),
    db
      .select({ roleKey: experienceMemories.roleKey })
      .from(experienceMemories)
      .where(
        and(
          eq(experienceMemories.enterpriseId, enterpriseId),
          eq(experienceMemories.status, 'approved'),
        ),
      ),
    db
      .select()
      .from(enterpriseCapabilityBindings)
      .where(eq(enterpriseCapabilityBindings.enterpriseId, enterpriseId)),
  ]);

  const roleByNodeId = new Map<string, string>();
  const nodeStats = new Map<
    string,
    { total: number; completed: number; running: number; failed: number }
  >();
  for (const n of nodeRows) {
    const role = n.ownerRoleKey || 'coordinator';
    roleByNodeId.set(n.id, role);
    const s = nodeStats.get(role) ?? { total: 0, completed: 0, running: 0, failed: 0 };
    s.total += 1;
    if (n.status === 'completed' || n.status === 'skipped') s.completed += 1;
    if (n.status === 'running') s.running += 1;
    if (n.status === 'failed') s.failed += 1;
    nodeStats.set(role, s);
  }

  const qaStats = new Map<string, { count: number; approved: number; scores: number[] }>();
  for (const r of reviewRows) {
    const role = roleByNodeId.get(r.nodeId);
    if (!role) continue;
    const q = qaStats.get(role) ?? { count: 0, approved: 0, scores: [] };
    q.count += 1;
    if (r.verdict === 'approved') q.approved += 1;
    if (typeof r.score === 'number' && Number.isFinite(r.score)) q.scores.push(r.score);
    qaStats.set(role, q);
  }

  const memCounts = new Map<string, number>();
  for (const m of memoryRows) {
    if (!m.roleKey) continue;
    memCounts.set(m.roleKey, (memCounts.get(m.roleKey) ?? 0) + 1);
  }

  const bindingByCap = new Map(bindingRows.map((b) => [b.capabilityId, b]));

  return WORKFORCE_ROLE_KEYS.map((roleKey) => {
    const ns = nodeStats.get(roleKey) ?? { total: 0, completed: 0, running: 0, failed: 0 };
    const qs = qaStats.get(roleKey) ?? { count: 0, approved: 0, scores: [] };
    const avgQaScore =
      qs.scores.length > 0
        ? Number((qs.scores.reduce((sum, v) => sum + v, 0) / qs.scores.length).toFixed(1))
        : null;

    const packs = STANDARD_CAPABILITY_PACKS.filter((p) =>
      (p.roleKeys as readonly string[]).includes(roleKey),
    ).map((p) => {
      const b = bindingByCap.get(p.capabilityId);
      return {
        capabilityId: p.capabilityId,
        name: p.name,
        enabled: b ? b.enabled : true,
        revision: b ? b.revision : 0,
      };
    });

    return {
      roleKey,
      totalNodes: ns.total,
      completedNodes: ns.completed,
      runningNodes: ns.running,
      failedNodes: ns.failed,
      qaReviewCount: qs.count,
      qaApprovedCount: qs.approved,
      avgQaScore,
      approvedMemoryCount: memCounts.get(roleKey) ?? 0,
      capabilityPacks: packs,
      enabledSkillsCount: options?.enabledSkillCountByRole?.[roleKey] ?? 0,
    };
  });
}
