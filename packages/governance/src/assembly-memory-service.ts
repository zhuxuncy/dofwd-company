import {
  AI_ROLE_KEYS,
  DomainError,
  MEMORY_TIER_LIMITS,
  type AiRoleKey,
  type IndependentKind,
  type MemoryCategory,
  type MemoryStatus,
  type MemoryTier,
  type MemoryTierCounts,
  type RuntimeExperienceMemory,
} from '@dofwd-company/contracts';
import {
  dutyDefinitions,
  enterprisePlugins,
  evidenceItems,
  experienceMemories,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, inArray, isNull, lte, or, gt, ne, sql } from 'drizzle-orm';
import { appendAuditLog } from './control-service.js';
import { rankMemoriesWithDecay, selectCoreDemotions } from './memory-ranking.js';
import { TECHNICAL_REPAIR_PLUGIN_KEY } from './operations-service.js';

const DEFAULT_PLUGINS = [
  {
    pluginKey: TECHNICAL_REPAIR_PLUGIN_KEY,
    displayName: 'T01 技术修复插件',
    description: '启用后允许将缺陷类客服工单派修给 T01 技术接件，并激活 technical 职责。',
  },
];

export async function listEnterprisePlugins(db: AppDatabase, enterpriseId: string) {
  const rows = await db
    .select()
    .from(enterprisePlugins)
    .where(eq(enterprisePlugins.enterpriseId, enterpriseId));
  const byKey = new Map(rows.map((r) => [r.pluginKey, r]));

  return DEFAULT_PLUGINS.map((meta) => {
    const existing = byKey.get(meta.pluginKey);
    return {
      pluginKey: meta.pluginKey,
      displayName: existing?.displayName ?? meta.displayName,
      description: meta.description,
      enabled: existing?.enabled ?? false,
      updatedAt: existing?.updatedAt ?? null,
    };
  });
}

export async function setEnterprisePluginState(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    pluginKey: string;
    enabled: boolean;
    reason: string;
    userId: string;
  },
) {
  const meta = DEFAULT_PLUGINS.find((p) => p.pluginKey === input.pluginKey);
  if (!meta) {
    throw new DomainError('NOT_FOUND', `未知插件：${input.pluginKey}`, { operation: 'plugin.toggle' });
  }

  return db.transaction(async (tx) => {
    const now = new Date();
    const [existing] = await tx
      .select()
      .from(enterprisePlugins)
      .where(and(eq(enterprisePlugins.enterpriseId, input.enterpriseId), eq(enterprisePlugins.pluginKey, input.pluginKey)));

    if (existing) {
      await tx
        .update(enterprisePlugins)
        .set({ enabled: input.enabled, updatedByUserId: input.userId, updatedAt: now })
        .where(eq(enterprisePlugins.id, existing.id));
    } else {
      await tx.insert(enterprisePlugins).values({
        enterpriseId: input.enterpriseId,
        pluginKey: input.pluginKey,
        displayName: meta.displayName,
        enabled: input.enabled,
        updatedByUserId: input.userId,
        updatedAt: now,
      });
    }

    if (input.pluginKey === TECHNICAL_REPAIR_PLUGIN_KEY) {
      await tx
        .update(dutyDefinitions)
        .set({ suspended: !input.enabled })
        .where(and(eq(dutyDefinitions.enterpriseId, input.enterpriseId), eq(dutyDefinitions.dutyKey, 'technical')));
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: input.enabled ? 'plugin.enabled' : 'plugin.disabled',
      targetType: 'enterprise_plugin',
      targetId: input.pluginKey,
      outcome: 'allowed',
      reason: input.reason,
      metadata: { pluginKey: input.pluginKey, enabled: input.enabled },
    });

    return { pluginKey: input.pluginKey, displayName: meta.displayName, enabled: input.enabled, updatedAt: now };
  });
}

export async function registerCustomDuty(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    roleCode: string;
    dutyKey: string;
    name: string;
    capability: string;
    requiredRight: string;
    independentKind: IndependentKind | null;
    outputSpec: string;
    acceptanceSpec: string;
  },
) {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: dutyDefinitions.id })
      .from(dutyDefinitions)
      .where(and(eq(dutyDefinitions.enterpriseId, input.enterpriseId), eq(dutyDefinitions.dutyKey, input.dutyKey)));
    if (existing) {
      throw new DomainError('CONFLICT', `职责键 ${input.dutyKey} 已存在`, { operation: 'duty.custom_create' });
    }

    const [created] = await tx
      .insert(dutyDefinitions)
      .values({
        enterpriseId: input.enterpriseId,
        dutyKey: input.dutyKey,
        version: 1,
        name: `${input.roleCode} · ${input.name}`,
        capability: input.capability,
        requiredRight: input.requiredRight,
        independentKind: input.independentKind,
        outputSpec: input.outputSpec,
        acceptanceSpec: input.acceptanceSpec,
        retired: false,
        suspended: false,
      })
      .returning();
    if (!created) throw new DomainError('PERMANENT_FAILURE', '登记自定义职责失败', { operation: 'duty.custom_create' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'duty.custom_registered',
      targetType: 'duty_definition',
      targetId: created.id,
      outcome: 'allowed',
      metadata: { roleCode: input.roleCode, dutyKey: input.dutyKey },
    });
    return created;
  });
}

/**
 * Pure rule: only `active`, unexpired memories matching the requested role (or global) may enter AI context.
 */
export function isExperienceMemoryEligibleForContext(
  memory: { status: string; roleKey?: string | null; expiresAt?: Date | string | null },
  roleKey: AiRoleKey,
  now: Date = new Date(),
): boolean {
  if (memory.status !== 'active') return false;
  if (memory.roleKey && memory.roleKey !== roleKey) return false;
  if (memory.expiresAt) {
    const exp = memory.expiresAt instanceof Date ? memory.expiresAt : new Date(memory.expiresAt);
    if (!Number.isNaN(exp.getTime()) && exp.getTime() <= now.getTime()) return false;
  }
  return true;
}

/**
 * Pure state machine guard for L4 experience memory lifecycle transitions.
 */
export function canTransitionMemoryStatus(from: MemoryStatus, to: MemoryStatus): boolean {
  if (to === 'active') return from === 'candidate' || from === 'quarantined' || from === 'expired';
  if (to === 'quarantined') return from === 'active';
  if (to === 'expired') return from === 'active';
  if (to === 'revoked') return from !== 'revoked';
  return false;
}

async function assertLinkedEvidenceActive(
  tx: Parameters<Parameters<AppDatabase['transaction']>[0]>[0] | AppDatabase,
  enterpriseId: string,
  linkedEvidenceIds: readonly string[],
  operation: string,
) {
  if (linkedEvidenceIds.length === 0) return;
  const uniqueIds = [...new Set(linkedEvidenceIds)];
  const rows = await tx
    .select({ id: evidenceItems.id, code: evidenceItems.code, status: evidenceItems.status })
    .from(evidenceItems)
    .where(and(eq(evidenceItems.enterpriseId, enterpriseId), inArray(evidenceItems.id, uniqueIds)));

  if (rows.length !== uniqueIds.length) {
    throw new DomainError('NOT_FOUND', '部分关联证据不存在或不属于当前公司', {
      operation,
      field: 'linkedEvidenceIds',
    });
  }
  const nonActive = rows.filter((r) => r.status !== 'active');
  if (nonActive.length > 0) {
    const details = nonActive
      .map((r) => {
        const label =
          r.status === 'pending_source'
            ? '待补证'
            : r.status === 'example_level'
              ? '示例级'
              : '已撤回';
        return `${r.code}（${label}）`;
      })
      .join('、');
    throw new DomainError(
      'CONFLICT',
      `关联证据非有效状态（${details}），仅「有效（active）」证据可支撑经验记忆激活`,
      { operation, field: 'linkedEvidenceIds' },
    );
  }
}

type MemoryDbTx = Pick<AppDatabase, 'select' | 'update' | 'insert'>;

async function applyCoreQuotaAndDemotions(
  tx: MemoryDbTx,
  input: {
    enterpriseId: string;
    excludeId: string;
    incomingText: string;
    explicitTier?: MemoryTier;
    now: Date;
  },
): Promise<{ tier: MemoryTier; demotedIds: string[] }> {
  const activeCoreRows = await tx
    .select({
      id: experienceMemories.id,
      lessonText: experienceMemories.lessonText,
      lastAccessedAt: experienceMemories.lastAccessedAt,
      updatedAt: experienceMemories.updatedAt,
      createdAt: experienceMemories.createdAt,
    })
    .from(experienceMemories)
    .where(
      and(
        eq(experienceMemories.enterpriseId, input.enterpriseId),
        eq(experienceMemories.status, 'active'),
        eq(experienceMemories.tier, 'core'),
        ne(experienceMemories.id, input.excludeId),
      ),
    );

  const incomingChars = input.incomingText.length;
  const currentChars = activeCoreRows.reduce((sum, r) => sum + r.lessonText.length, 0);

  let effectiveTier: MemoryTier;
  if (input.explicitTier) {
    effectiveTier = input.explicitTier;
  } else if (
    incomingChars <= MEMORY_TIER_LIMITS.maxCoreSingleChars &&
    activeCoreRows.length < MEMORY_TIER_LIMITS.maxCoreMemories &&
    currentChars + incomingChars <= MEMORY_TIER_LIMITS.maxCoreTotalChars
  ) {
    effectiveTier = 'core';
  } else {
    effectiveTier = 'archive';
  }

  if (effectiveTier === 'core' && incomingChars > MEMORY_TIER_LIMITS.maxCoreTotalChars) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `核心常驻记忆单条不能超过 ${MEMORY_TIER_LIMITS.maxCoreTotalChars} 字`,
      { operation: 'memory.tier', field: 'lessonText' },
    );
  }

  let demotedIds: string[] = [];
  if (effectiveTier === 'core') {
    demotedIds = selectCoreDemotions(
      activeCoreRows.map((r) => ({
        id: r.id,
        chars: r.lessonText.length,
        lastAccessedAtMs: r.lastAccessedAt ? r.lastAccessedAt.getTime() : null,
        updatedAtMs: r.updatedAt.getTime(),
        createdAtMs: r.createdAt.getTime(),
      })),
      incomingChars,
      {
        maxCoreMemories: MEMORY_TIER_LIMITS.maxCoreMemories,
        maxCoreTotalChars: MEMORY_TIER_LIMITS.maxCoreTotalChars,
      },
    );
    if (demotedIds.length > 0) {
      await tx
        .update(experienceMemories)
        .set({ tier: 'archive', updatedAt: input.now })
        .where(
          and(
            eq(experienceMemories.enterpriseId, input.enterpriseId),
            inArray(experienceMemories.id, demotedIds),
          ),
        );
    }
  }

  return { tier: effectiveTier, demotedIds };
}

export async function summarizeExperienceMemoryCounts(
  db: AppDatabase,
  enterpriseId: string,
): Promise<MemoryTierCounts> {
  const now = new Date();
  const rows = await db
    .select({
      tier: experienceMemories.tier,
      lessonText: experienceMemories.lessonText,
    })
    .from(experienceMemories)
    .where(
      and(
        eq(experienceMemories.enterpriseId, enterpriseId),
        eq(experienceMemories.status, 'active'),
        or(isNull(experienceMemories.expiresAt), gt(experienceMemories.expiresAt, now)),
      ),
    );

  let coreCount = 0;
  let coreChars = 0;
  let archiveCount = 0;
  for (const row of rows) {
    if (row.tier === 'core') {
      coreCount += 1;
      coreChars += row.lessonText.length;
    } else {
      archiveCount += 1;
    }
  }
  return {
    coreCount,
    coreChars,
    archiveCount,
    totalCount: coreCount + archiveCount,
  };
}

export async function listExperienceMemories(
  db: AppDatabase,
  enterpriseId: string,
  filter: {
    status?: MemoryStatus;
    category?: MemoryCategory;
    roleKey?: AiRoleKey;
    tier?: MemoryTier;
    query?: string;
  } = {},
) {
  const now = new Date();
  // Automatically expire active memories that passed their validity deadline.
  await db
    .update(experienceMemories)
    .set({ status: 'expired', updatedAt: now })
    .where(
      and(
        eq(experienceMemories.enterpriseId, enterpriseId),
        eq(experienceMemories.status, 'active'),
        lte(experienceMemories.expiresAt, now),
      ),
    );

  const conditions = [eq(experienceMemories.enterpriseId, enterpriseId)];
  if (filter.status) conditions.push(eq(experienceMemories.status, filter.status));
  if (filter.category) conditions.push(eq(experienceMemories.category, filter.category));
  if (filter.tier) conditions.push(eq(experienceMemories.tier, filter.tier));
  if (filter.roleKey) {
    conditions.push(or(isNull(experienceMemories.roleKey), eq(experienceMemories.roleKey, filter.roleKey))!);
  }

  const rows = await db
    .select()
    .from(experienceMemories)
    .where(and(...conditions))
    .orderBy(
      sql`CASE WHEN ${experienceMemories.tier} = 'core' THEN 0 ELSE 1 END ASC`,
      desc(experienceMemories.updatedAt),
      desc(experienceMemories.createdAt),
    )
    .limit(100);

  if (!filter.query?.trim()) return rows;
  const q = filter.query.trim().toLowerCase();
  return rows.filter(
    (r) =>
      r.title.toLowerCase().includes(q) ||
      r.lessonText.toLowerCase().includes(q) ||
      r.applicableScope.toLowerCase().includes(q),
  );
}

/**
 * Resolves ONLY enterprise-owned, human-approved (`active`), unexpired L4 memories matching the role.
 * Prioritizes Core memories first, then Archive, and updates `lastAccessedAt` without failing generation.
 */
export async function resolveRuntimeMemoriesForRole(
  db: AppDatabase,
  enterpriseId: string,
  roleKey: AiRoleKey,
  limit = 6,
): Promise<RuntimeExperienceMemory[]> {
  const now = new Date();
  const rows = await db
    .select({
      id: experienceMemories.id,
      title: experienceMemories.title,
      lessonText: experienceMemories.lessonText,
      roleKey: experienceMemories.roleKey,
      applicableScope: experienceMemories.applicableScope,
      counterExample: experienceMemories.counterExample,
    })
    .from(experienceMemories)
    .where(
      and(
        eq(experienceMemories.enterpriseId, enterpriseId),
        eq(experienceMemories.status, 'active'),
        or(isNull(experienceMemories.expiresAt), gt(experienceMemories.expiresAt, now)),
        or(isNull(experienceMemories.roleKey), eq(experienceMemories.roleKey, roleKey)),
      ),
    )
    .orderBy(
      sql`CASE WHEN ${experienceMemories.tier} = 'core' THEN 0 ELSE 1 END ASC`,
      desc(experienceMemories.approvedAt),
      desc(experienceMemories.updatedAt),
    )
    .limit(limit);

  if (rows.length > 0) {
    void db
      .update(experienceMemories)
      .set({ lastAccessedAt: now })
      .where(inArray(experienceMemories.id, rows.map((r) => r.id)))
      .catch(() => undefined);
  }

  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    lessonText: row.lessonText,
    roleKey: (row.roleKey as AiRoleKey | null) ?? null,
    applicableScope: row.applicableScope || undefined,
    counterExample: row.counterExample || undefined,
  }));
}

/**
 * Ranked on-demand memory search for DSH MCP (`company_search_memories`).
 * Scores Chinese 2-grams, Core boost (1.35x), and 30-day decay under maxSearchChars=6000.
 */
export async function searchActiveMemoriesForMcp(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    roleKey: AiRoleKey;
    query?: string;
    tier?: MemoryTier;
    limit?: number;
  },
): Promise<{
  memories: Array<{
    id: string;
    tier: MemoryTier;
    title: string;
    lessonText: string;
    roleKey: AiRoleKey | null;
    applicableScope: string;
    counterExample: string;
  }>;
  truncated: boolean;
}> {
  const now = new Date();
  const limit = Math.min(30, Math.max(1, input.limit ?? 10));
  const conds = [
    eq(experienceMemories.enterpriseId, input.enterpriseId),
    eq(experienceMemories.status, 'active'),
    or(isNull(experienceMemories.expiresAt), gt(experienceMemories.expiresAt, now)),
    or(isNull(experienceMemories.roleKey), eq(experienceMemories.roleKey, input.roleKey)),
  ];
  if (input.tier) conds.push(eq(experienceMemories.tier, input.tier));

  const rows = await db
    .select()
    .from(experienceMemories)
    .where(and(...conds))
    .orderBy(desc(experienceMemories.updatedAt))
    .limit(100);

  const ranked = rankMemoriesWithDecay(
    rows.map((r) => ({
      id: r.id,
      tier: (r.tier === 'core' ? 'core' : 'archive') as MemoryTier,
      title: r.title,
      text: r.lessonText,
      scope: r.applicableScope,
      updatedAtMs: r.updatedAt.getTime(),
      lastAccessedAtMs: r.lastAccessedAt ? r.lastAccessedAt.getTime() : null,
      row: r,
    })),
    input.query ?? '',
    now.getTime(),
    { maxChars: MEMORY_TIER_LIMITS.maxSearchChars, limit },
  );

  if (ranked.items.length > 0) {
    await db
      .update(experienceMemories)
      .set({ lastAccessedAt: now })
      .where(inArray(experienceMemories.id, ranked.items.map((it) => it.id)));
  }

  return {
    memories: ranked.items.map(({ row }) => ({
      id: row.id,
      tier: (row.tier === 'core' ? 'core' : 'archive') as MemoryTier,
      title: row.title,
      lessonText: row.lessonText,
      roleKey: (row.roleKey as AiRoleKey | null) ?? null,
      applicableScope: row.applicableScope,
      counterExample: row.counterExample,
    })),
    truncated: ranked.truncated,
  };
}

export async function listActiveCoreMemoriesByRole(
  db: AppDatabase,
  enterpriseId: string,
): Promise<Partial<Record<AiRoleKey, Array<{ title: string; lessonText: string }>>>> {
  const now = new Date();
  const rows = await db
    .select({
      roleKey: experienceMemories.roleKey,
      title: experienceMemories.title,
      lessonText: experienceMemories.lessonText,
    })
    .from(experienceMemories)
    .where(
      and(
        eq(experienceMemories.enterpriseId, enterpriseId),
        eq(experienceMemories.status, 'active'),
        eq(experienceMemories.tier, 'core'),
        or(isNull(experienceMemories.expiresAt), gt(experienceMemories.expiresAt, now)),
      ),
    )
    .orderBy(desc(experienceMemories.approvedAt), desc(experienceMemories.updatedAt));

  const roles: AiRoleKey[] = [...AI_ROLE_KEYS];
  const out: Partial<Record<AiRoleKey, Array<{ title: string; lessonText: string }>>> = {};
  for (const roleKey of roles) {
    const matched = rows
      .filter((r) => !r.roleKey || r.roleKey === roleKey)
      .map((r) => ({ title: r.title, lessonText: r.lessonText }));
    if (matched.length > 0) out[roleKey] = matched;
  }
  return out;
}

export async function createExperienceMemory(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    category: MemoryCategory;
    projectCode?: string | null;
    roleKey?: AiRoleKey | null;
    title: string;
    lessonText: string;
    sourceRef?: string;
    applicableScope?: string;
    counterExample?: string;
    linkedEvidenceIds?: string[];
    sourceCampaignId?: string | null;
    originKind?: 'manual' | 'model_generated' | 'fallback_template' | 'v5_migration';
    generationRequestId?: string | null;
    sampleSnapshotJson?: Record<string, unknown> | null;
    expiresAt?: string | null;
    tier?: MemoryTier;
    supersedesId?: string | null;
  },
) {
  const linkedEvidenceIds = [...new Set(input.linkedEvidenceIds ?? [])];
  const expiresAtDate = input.expiresAt ? new Date(input.expiresAt) : null;

  return db.transaction(async (tx) => {
    await assertLinkedEvidenceActive(tx, input.enterpriseId, linkedEvidenceIds, 'memory.create');
    if (input.supersedesId) {
      const [sup] = await tx
        .select({ id: experienceMemories.id })
        .from(experienceMemories)
        .where(
          and(
            eq(experienceMemories.id, input.supersedesId),
            eq(experienceMemories.enterpriseId, input.enterpriseId),
          ),
        )
        .limit(1);
      if (!sup) {
        throw new DomainError('NOT_FOUND', '待覆盖的旧经验记录不存在', {
          operation: 'memory.create',
          field: 'supersedesId',
        });
      }
    }

    const [created] = await tx
      .insert(experienceMemories)
      .values({
        enterpriseId: input.enterpriseId,
        projectCode: input.projectCode?.trim() || null,
        roleKey: input.roleKey ?? null,
        category: input.category,
        title: input.title,
        lessonText: input.lessonText,
        applicableScope: input.applicableScope?.trim() ?? '',
        counterExample: input.counterExample?.trim() ?? '',
        linkedEvidenceIds,
        sourceCampaignId: input.sourceCampaignId ?? null,
        sourceRef: input.sourceRef ?? null,
        originKind: input.originKind ?? 'manual',
        generationRequestId: input.generationRequestId ?? null,
        sampleSnapshotJson: input.sampleSnapshotJson ?? null,
        // All new memories start as `candidate` and require explicit human approval to enter AI context.
        status: 'candidate',
        tier: input.tier ?? 'archive',
        supersedesId: input.supersedesId ?? null,
        expiresAt: expiresAtDate,
        createdByUserId: input.userId,
      })
      .returning();
    if (!created) throw new DomainError('PERMANENT_FAILURE', '写入经验候选失败', { operation: 'memory.create' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'memory.candidate_created',
      targetType: 'experience_memory',
      targetId: created.id,
      outcome: 'allowed',
      metadata: {
        category: input.category,
        roleKey: created.roleKey,
        title: input.title,
        linkedEvidenceCount: linkedEvidenceIds.length,
      },
    });
    return created;
  });
}

export async function updateExperienceMemory(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    memoryId: string;
    userId: string;
    category?: MemoryCategory;
    roleKey?: AiRoleKey | null;
    title?: string;
    lessonText?: string;
    applicableScope?: string;
    counterExample?: string;
    linkedEvidenceIds?: string[];
    expiresAt?: string | null;
    tier?: MemoryTier;
    supersedesId?: string | null;
  },
) {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(experienceMemories)
      .where(and(eq(experienceMemories.id, input.memoryId), eq(experienceMemories.enterpriseId, input.enterpriseId)));
    if (!existing) {
      throw new DomainError('NOT_FOUND', '经验记录不存在', { operation: 'memory.update' });
    }
    if (existing.status !== 'candidate' && existing.status !== 'quarantined') {
      throw new DomainError('CONFLICT', '仅支持编辑「待审核」或「撤证隔离」状态的经验记录', {
        operation: 'memory.update',
      });
    }

    const nextLinkedIds =
      input.linkedEvidenceIds !== undefined ? [...new Set(input.linkedEvidenceIds)] : existing.linkedEvidenceIds;
    if (input.linkedEvidenceIds !== undefined) {
      await assertLinkedEvidenceActive(tx, input.enterpriseId, nextLinkedIds, 'memory.update');
    }

    const [updated] = await tx
      .update(experienceMemories)
      .set({
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.roleKey !== undefined ? { roleKey: input.roleKey } : {}),
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.lessonText !== undefined ? { lessonText: input.lessonText } : {}),
        ...(input.applicableScope !== undefined ? { applicableScope: input.applicableScope } : {}),
        ...(input.counterExample !== undefined ? { counterExample: input.counterExample } : {}),
        ...(input.tier !== undefined ? { tier: input.tier } : {}),
        ...(input.supersedesId !== undefined ? { supersedesId: input.supersedesId } : {}),
        linkedEvidenceIds: nextLinkedIds,
        ...(input.expiresAt !== undefined
          ? { expiresAt: input.expiresAt ? new Date(input.expiresAt) : null }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(experienceMemories.id, input.memoryId))
      .returning();

    if (!updated) throw new DomainError('PERMANENT_FAILURE', '更新经验记录失败', { operation: 'memory.update' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'memory.updated',
      targetType: 'experience_memory',
      targetId: updated.id,
      outcome: 'allowed',
      metadata: { title: updated.title, status: updated.status },
    });
    return updated;
  });
}

export async function approveExperienceMemory(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    memoryId: string;
    userId: string;
    expiresAt?: string | null;
    note?: string;
    tier?: MemoryTier;
    supersedesId?: string | null;
  },
) {
  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, status, tier, lesson_text, supersedes_id, linked_evidence_ids, expires_at FROM experience_memories WHERE id = ${input.memoryId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const existing = locked.rows[0] as
      | {
          id: string;
          status: MemoryStatus;
          tier: MemoryTier | null;
          lesson_text: string;
          supersedes_id: string | null;
          linked_evidence_ids: string[] | null;
          expires_at: string | Date | null;
        }
      | undefined;

    if (!existing) throw new DomainError('NOT_FOUND', '经验记录不存在', { operation: 'memory.approve' });
    if (!canTransitionMemoryStatus(existing.status, 'active')) {
      throw new DomainError('CONFLICT', `当前状态「${existing.status}」无法直接审核通过`, {
        operation: 'memory.approve',
      });
    }

    const linkedIds = Array.isArray(existing.linked_evidence_ids) ? existing.linked_evidence_ids : [];
    await assertLinkedEvidenceActive(tx, input.enterpriseId, linkedIds, 'memory.approve');

    const now = new Date();
    const nextExpiresAt =
      input.expiresAt !== undefined
        ? input.expiresAt
          ? new Date(input.expiresAt)
          : null
        : existing.expires_at
          ? new Date(existing.expires_at)
          : null;

    if (nextExpiresAt && nextExpiresAt.getTime() <= now.getTime()) {
      throw new DomainError('VALIDATION_ERROR', '有效期必须晚于当前时间，或留空表示长期有效', {
        operation: 'memory.approve',
        field: 'expiresAt',
      });
    }

    // Soft-revoke superseded memory atomically so conflicting rules never coexist as active.
    const supersedesId = input.supersedesId ?? existing.supersedes_id ?? null;
    if (supersedesId && supersedesId !== input.memoryId) {
      const [supRow] = await tx
        .select({ id: experienceMemories.id, status: experienceMemories.status })
        .from(experienceMemories)
        .where(
          and(
            eq(experienceMemories.id, supersedesId),
            eq(experienceMemories.enterpriseId, input.enterpriseId),
          ),
        )
        .limit(1);
      if (supRow && supRow.status !== 'revoked') {
        await tx
          .update(experienceMemories)
          .set({
            status: 'revoked',
            revokedAt: now,
            revokedByUserId: input.userId,
            revokedReason: '被新经验覆盖',
            updatedAt: now,
          })
          .where(eq(experienceMemories.id, supRow.id));
        await appendAuditLog(tx, {
          enterpriseId: input.enterpriseId,
          scope: 'enterprise',
          actorType: 'user',
          actorId: input.userId,
          action: 'memory.superseded',
          targetType: 'experience_memory',
          targetId: supRow.id,
          outcome: 'allowed',
          metadata: { supersededById: input.memoryId },
        });
      }
    }

    const explicitTier =
      input.tier ?? (existing.tier === 'core' ? 'core' : undefined);
    const { tier, demotedIds } = await applyCoreQuotaAndDemotions(tx, {
      enterpriseId: input.enterpriseId,
      excludeId: input.memoryId,
      incomingText: existing.lesson_text,
      explicitTier,
      now,
    });

    const [updated] = await tx
      .update(experienceMemories)
      .set({
        status: 'active',
        tier,
        supersedesId,
        expiresAt: nextExpiresAt,
        approvedByUserId: input.userId,
        approvedAt: now,
        lastAccessedAt: now,
        quarantinedAt: null,
        quarantineReason: null,
        updatedAt: now,
      })
      .where(eq(experienceMemories.id, input.memoryId))
      .returning();
    if (!updated) throw new DomainError('PERMANENT_FAILURE', '审核经验记录失败', { operation: 'memory.approve' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'memory.approved',
      targetType: 'experience_memory',
      targetId: updated.id,
      outcome: 'allowed',
      reason: input.note,
      metadata: {
        fromStatus: existing.status,
        title: updated.title,
        tier,
        demotedIds,
        supersedesId,
      },
    });
    return updated;
  });
}

export async function setExperienceMemoryTier(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    memoryId: string;
    userId: string;
    tier: MemoryTier;
  },
) {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(experienceMemories)
      .where(
        and(
          eq(experienceMemories.id, input.memoryId),
          eq(experienceMemories.enterpriseId, input.enterpriseId),
        ),
      )
      .limit(1);
    if (!existing) {
      throw new DomainError('NOT_FOUND', '经验记录不存在', { operation: 'memory.tier' });
    }
    if (existing.status !== 'active' && existing.status !== 'candidate') {
      throw new DomainError('CONFLICT', '仅支持调整「生效中」或「待审核」经验的层级', {
        operation: 'memory.tier',
      });
    }

    const now = new Date();
    let demotedIds: string[] = [];
    if (existing.status === 'active' && input.tier === 'core') {
      const quota = await applyCoreQuotaAndDemotions(tx, {
        enterpriseId: input.enterpriseId,
        excludeId: input.memoryId,
        incomingText: existing.lessonText,
        explicitTier: 'core',
        now,
      });
      demotedIds = quota.demotedIds;
    } else if (input.tier === 'core' && existing.lessonText.length > MEMORY_TIER_LIMITS.maxCoreTotalChars) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `核心常驻记忆单条不能超过 ${MEMORY_TIER_LIMITS.maxCoreTotalChars} 字`,
        { operation: 'memory.tier', field: 'lessonText' },
      );
    }

    const [updated] = await tx
      .update(experienceMemories)
      .set({
        tier: input.tier,
        ...(input.tier === 'core' ? { lastAccessedAt: now } : {}),
        updatedAt: now,
      })
      .where(eq(experienceMemories.id, existing.id))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'memory.tier_changed',
      targetType: 'experience_memory',
      targetId: existing.id,
      outcome: 'allowed',
      metadata: { fromTier: existing.tier, toTier: input.tier, demotedIds },
    });
    return { memory: updated!, demotedIds };
  });
}

export async function quarantineMemoriesByRevokedEvidence(
  db: AppDatabase,
  enterpriseId: string,
  evidenceItemId: string,
  evidenceCode: string,
  reason?: string,
): Promise<string[]> {
  return db.transaction(async (tx) => {
    const activeRows = await tx
      .select({
        id: experienceMemories.id,
        title: experienceMemories.title,
        linkedEvidenceIds: experienceMemories.linkedEvidenceIds,
      })
      .from(experienceMemories)
      .where(and(eq(experienceMemories.enterpriseId, enterpriseId), eq(experienceMemories.status, 'active')));

    const affected = activeRows.filter(
      (row) => Array.isArray(row.linkedEvidenceIds) && row.linkedEvidenceIds.includes(evidenceItemId),
    );
    if (affected.length === 0) return [];

    const now = new Date();
    const qReason = reason?.trim()
      ? `关联证据 [${evidenceCode}] 已撤回：${reason.trim()}`
      : `关联证据 [${evidenceCode}] 已撤回，已自动隔离待换证重审`;

    const affectedIds = affected.map((r) => r.id);
    await tx
      .update(experienceMemories)
      .set({
        status: 'quarantined',
        quarantinedAt: now,
        quarantineReason: qReason,
        updatedAt: now,
      })
      .where(inArray(experienceMemories.id, affectedIds));

    for (const row of affected) {
      await appendAuditLog(tx, {
        enterpriseId,
        scope: 'enterprise',
        actorType: 'system',
        actorId: 'evidence_revocation_cascade',
        action: 'memory.quarantined_by_evidence',
        targetType: 'experience_memory',
        targetId: row.id,
        outcome: 'allowed',
        reason: qReason,
        metadata: { evidenceItemId, evidenceCode, title: row.title },
      });
    }

    return affectedIds;
  });
}

export async function revokeExperienceMemory(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    memoryId: string;
    userId: string;
    reason: string;
  },
) {
  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, status FROM experience_memories WHERE id = ${input.memoryId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const existing = locked.rows[0] as { id: string; status: MemoryStatus } | undefined;
    if (!existing) throw new DomainError('NOT_FOUND', '经验记录不存在', { operation: 'memory.revoke' });
    if (!canTransitionMemoryStatus(existing.status, 'revoked')) {
      throw new DomainError('CONFLICT', '该经验记录已撤回，请勿重复操作', { operation: 'memory.revoke' });
    }

    const now = new Date();
    const [updated] = await tx
      .update(experienceMemories)
      .set({
        status: 'revoked',
        revokedAt: now,
        revokedReason: input.reason,
        revokedByUserId: input.userId,
        updatedAt: now,
      })
      .where(eq(experienceMemories.id, input.memoryId))
      .returning();
    if (!updated) throw new DomainError('PERMANENT_FAILURE', '撤回经验记录失败', { operation: 'memory.revoke' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'memory.revoked',
      targetType: 'experience_memory',
      targetId: updated.id,
      outcome: 'allowed',
      reason: input.reason,
    });
    return updated;
  });
}

export async function deleteInactiveMemory(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    memoryId: string;
    userId: string;
  },
): Promise<{ deletedId: string }> {
  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, title, status FROM experience_memories WHERE id = ${input.memoryId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const existing = locked.rows[0] as { id: string; title: string; status: MemoryStatus } | undefined;
    if (!existing) {
      throw new DomainError('NOT_FOUND', '经验记录不存在', { operation: 'memory.delete' });
    }
    if (existing.status === 'active') {
      throw new DomainError('CONFLICT', '生效中的经验不能直接删除，请先执行「撤回」后再删除', {
        operation: 'memory.delete',
        field: 'status',
      });
    }

    await tx
      .delete(experienceMemories)
      .where(and(eq(experienceMemories.id, input.memoryId), eq(experienceMemories.enterpriseId, input.enterpriseId)));

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'memory.deleted',
      targetType: 'experience_memory',
      targetId: input.memoryId,
      outcome: 'allowed',
      metadata: { title: existing.title, previousStatus: existing.status },
    });

    return { deletedId: input.memoryId };
  });
}
