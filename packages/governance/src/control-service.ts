import {
  DEFAULT_DUTY_CATALOG,
  DEFAULT_ROLE_CATALOG,
  DomainError,
  ENTERPRISE_PERMISSIONS,
  type ActorKind,
  type BindingRelation,
  type BindingStatus,
  type DutyCoverageHealthSummary,
  type EnterpriseTemplate,
  type ExpiryProofSource,
  type StopMode,
} from '@dofwd-company/contracts';
import {
  actors,
  auditLogs,
  buildTemplateSeed,
  controlHistory,
  controlStops,
  dutyDefinitions,
  enterpriseClockAnchors,
  enterpriseControlState,
  enterpriseMemberships,
  enterprises,
  projects,
  roleBindings,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, inArray } from 'drizzle-orm';
import {
  checkDutyAuthority,
  evaluateDraftBatch,
  resolveEffectiveDutyActor,
  type AuthorityCheckResult,
  type DraftEvaluationResult,
  type EffectiveDutyResolution,
  type RuleActor,
  type RuleBinding,
  type RuleDuty,
  type RuleStop,
} from './control-rules.js';

export type ControlChangedCallback = (payload: {
  enterpriseId: string;
  revision: number;
  actionType: string;
}) => Promise<void> | void;

export interface AuditEntryInput {
  enterpriseId: string | null;
  scope: 'platform' | 'enterprise';
  actorType: 'user' | 'admin' | 'system';
  actorId: string;
  action: string;
  targetType: string;
  targetId?: string | null;
  outcome: 'allowed' | 'denied' | 'failed';
  reason?: string | null;
  metadata?: Record<string, unknown>;
}

type DbExecutor = AppDatabase | Parameters<Parameters<AppDatabase['transaction']>[0]>[0];

function toRuleActor(row: typeof actors.$inferSelect): RuleActor {
  return {
    id: row.id,
    kind: row.kind as ActorKind,
    subjectCode: row.subjectCode,
    displayName: row.displayName,
    principalKey: row.principalKey,
    relatedActorIds: row.relatedActorIds,
    roles: row.roles,
    capabilities: row.capabilities,
    rights: row.rights,
    active: row.active,
  };
}

function toRuleDuty(row: typeof dutyDefinitions.$inferSelect): RuleDuty {
  return {
    dutyKey: row.dutyKey,
    version: row.version,
    name: row.name,
    capability: row.capability,
    requiredRight: row.requiredRight,
    independentKind: row.independentKind,
    retired: row.retired,
    suspended: row.suspended,
  };
}

function toRuleBinding(row: typeof roleBindings.$inferSelect): RuleBinding {
  return {
    id: row.id,
    actorId: row.actorId,
    roleCode: row.roleCode,
    dutyKey: row.dutyKey,
    dutyVersion: row.dutyVersion,
    relation: row.relation as BindingRelation,
    projectScope: row.projectScope,
    purpose: row.purpose,
    status: row.status as BindingStatus,
    effectiveFrom: row.effectiveFrom,
    effectiveUntil: row.effectiveUntil,
    expiryProofSource: row.expiryProofSource as ExpiryProofSource,
    requiresManualReauth: row.requiresManualReauth,
  };
}

function toRuleStop(row: typeof controlStops.$inferSelect): RuleStop {
  return {
    id: row.id,
    projectScope: row.projectScope,
    mode: row.mode as StopMode,
    reason: row.reason,
    active: row.active,
    allowPostStopSettlement: row.allowPostStopSettlement,
  };
}

async function lockControlState(tx: DbExecutor, enterpriseId: string) {
  const rows = await tx
    .select()
    .from(enterpriseControlState)
    .where(eq(enterpriseControlState.enterpriseId, enterpriseId))
    .for('update');
  const state = rows[0];
  if (!state) {
    throw new DomainError('NOT_FOUND', '企业控制状态不存在', { operation: 'control.lock' });
  }
  return state;
}

export async function appendAuditLog(executor: DbExecutor, entry: AuditEntryInput): Promise<void> {
  await executor.insert(auditLogs).values({
    enterpriseId: entry.enterpriseId,
    scope: entry.scope,
    actorType: entry.actorType,
    actorId: entry.actorId,
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId ?? null,
    outcome: entry.outcome,
    reason: entry.reason ?? null,
    metadataJson: entry.metadata ?? {},
  });
}

/**
 * Single transactional bootstrap for a new enterprise.
 * All template suggested bindings are strictly saved as 'draft'.
 */
export async function initializeEnterpriseWithTemplate(
  db: AppDatabase,
  params: {
    name: string;
    slug: string;
    template: EnterpriseTemplate;
    creatorUserId: string;
    creatorDisplayName: string;
    now?: Date;
  },
) {
  const now = params.now ?? new Date();
  const effectiveUntil = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);
  const seed = buildTemplateSeed(params.template, params.creatorDisplayName);

  try {
    return await db.transaction(async (tx) => {
      const [enterprise] = await tx
        .insert(enterprises)
        .values({
          name: params.name,
          slug: params.slug,
          template: params.template,
          companyBudgetLimit: seed.companyBudgetLimit ?? null,
          createdByUserId: params.creatorUserId,
        })
        .returning();
      if (!enterprise) {
        throw new DomainError('PERMANENT_FAILURE', '创建企业失败', { operation: 'enterprise.create' });
      }

      await tx.insert(enterpriseMemberships).values({
        enterpriseId: enterprise.id,
        userId: params.creatorUserId,
        role: 'owner',
        permissionsJson: [...ENTERPRISE_PERMISSIONS],
      });

      await tx.insert(enterpriseControlState).values({
        enterpriseId: enterprise.id,
        revision: 0,
      });

      await tx.insert(enterpriseClockAnchors).values({
        enterpriseId: enterprise.id,
        lastMonotonicEpochMs: now.getTime(),
        lastWallClockAt: now,
        clockSource: 'system',
        clockDegraded: false,
      });

      await tx.insert(dutyDefinitions).values(
        DEFAULT_DUTY_CATALOG.map((duty) => ({
          enterpriseId: enterprise.id,
          dutyKey: duty.dutyKey,
          version: 1,
          name: duty.name,
          capability: duty.capability,
          requiredRight: duty.requiredRight,
          independentKind: duty.independentKind,
          outputSpec: duty.outputSpec,
          acceptanceSpec: duty.acceptanceSpec,
        })),
      );

      if (seed.projects.length > 0) {
        await tx.insert(projects).values(
          seed.projects.map((p) => ({
            enterpriseId: enterprise.id,
            code: p.code,
            name: p.name,
            objective: p.objective,
            budgetLimit: p.budgetLimit,
            targetCount: p.targetCount,
            deadlineAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
            channelsJson: p.channels,
            successMetricMode: p.successMetricMode,
            companyBudgetPoolKey: seed.companyBudgetLimit ? 'company_default' : null,
          })),
        );
      }

      const createdActors = await tx
        .insert(actors)
        .values(
          seed.actors.map((a) => ({
            enterpriseId: enterprise.id,
            kind: a.kind,
            userId: a.isCreator ? params.creatorUserId : null,
            subjectCode: a.subjectCode,
            displayName: a.displayName,
            principalKey: a.principalKey,
            roles: a.roles,
            capabilities: a.capabilities,
            rights: a.rights,
          })),
        )
        .returning();

      const actorIdByCode = new Map(createdActors.map((a) => [a.subjectCode, a.id]));
      const draftRows = seed.draftBindings
        .map((draft) => {
          const actorId = actorIdByCode.get(draft.subjectCode);
          if (!actorId) return null;
          return {
            enterpriseId: enterprise.id,
            actorId,
            roleCode: draft.roleCode,
            dutyKey: draft.dutyKey,
            dutyVersion: 1,
            relation: draft.relation,
            projectScope: draft.projectScope,
            purpose: draft.dutyKey,
            status: 'draft',
            effectiveFrom: now,
            effectiveUntil,
            createdByUserId: params.creatorUserId,
          };
        })
        .filter((row): row is NonNullable<typeof row> => row !== null);

      if (draftRows.length > 0) {
        await tx.insert(roleBindings).values(draftRows);
      }

      await appendAuditLog(tx, {
        enterpriseId: enterprise.id,
        scope: 'enterprise',
        actorType: 'user',
        actorId: params.creatorUserId,
        action: 'enterprise.created',
        targetType: 'enterprise',
        targetId: enterprise.id,
        outcome: 'allowed',
        metadata: { template: params.template, slug: params.slug },
      });

      return enterprise;
    });
  } catch (error) {
    const pgCode =
      error && typeof error === 'object' ? (Reflect.get(error, 'code') ?? Reflect.get(Reflect.get(error, 'cause') ?? {}, 'code')) : undefined;
    if (pgCode === '23505') {
      throw new DomainError('CONFLICT', '企业标识已存在，请更换后重试', {
        operation: 'enterprise.create',
        field: 'slug',
        cause: error,
      });
    }
    throw error;
  }
}

const OPTIONAL_DUTY_KEYS = new Set<string>(
  DEFAULT_ROLE_CATALOG.filter((role) => role.optional).flatMap((role) => role.defaultDuties),
);

export function summarizeDutyCoverageHealth(
  dutyCoverage: Array<{ dutyKey: string; status: string; optional?: boolean }>,
  stops: Array<{ active: boolean }>,
): DutyCoverageHealthSummary {
  let coreActiveCount = 0;
  let coreTotalCount = 0;
  let coreVacantCount = 0;
  let coreStoppedCount = 0;
  let optionalEnabledCount = 0;
  let optionalTotalCount = 0;

  for (const item of dutyCoverage) {
    const isOptional = item.optional ?? OPTIONAL_DUTY_KEYS.has(item.dutyKey);
    if (isOptional) {
      optionalTotalCount += 1;
      if (item.status === 'active') optionalEnabledCount += 1;
      continue;
    }
    coreTotalCount += 1;
    if (item.status === 'active') coreActiveCount += 1;
    else if (item.status === 'stopped') coreStoppedCount += 1;
    else coreVacantCount += 1;
  }

  const activeStopCount = stops.filter((s) => s.active).length;
  return {
    coreActiveCount,
    coreTotalCount,
    coreVacantCount,
    coreStoppedCount,
    optionalEnabledCount,
    optionalTotalCount,
    activeStopCount,
    // Optional roles (e.g. T01 technical repair) must not trigger core nine-role blocking alerts.
    hasCoreIssue: activeStopCount > 0 || coreVacantCount > 0 || coreStoppedCount > 0,
  };
}

export async function getControlSnapshot(db: AppDatabase, enterpriseId: string, now = new Date()) {
  const [stateRow] = await db
    .select()
    .from(enterpriseControlState)
    .where(eq(enterpriseControlState.enterpriseId, enterpriseId));
  if (!stateRow) {
    throw new DomainError('NOT_FOUND', '企业不存在', { operation: 'control.snapshot' });
  }

  const [actorRows, dutyRows, projectRows, bindingRows, stopRows, historyRows] = await Promise.all([
    db.select().from(actors).where(eq(actors.enterpriseId, enterpriseId)),
    db.select().from(dutyDefinitions).where(eq(dutyDefinitions.enterpriseId, enterpriseId)),
    db.select().from(projects).where(eq(projects.enterpriseId, enterpriseId)),
    db.select().from(roleBindings).where(eq(roleBindings.enterpriseId, enterpriseId)).orderBy(desc(roleBindings.createdAt)),
    db.select().from(controlStops).where(eq(controlStops.enterpriseId, enterpriseId)).orderBy(desc(controlStops.createdAt)),
    db
      .select()
      .from(controlHistory)
      .where(eq(controlHistory.enterpriseId, enterpriseId))
      .orderBy(desc(controlHistory.revision))
      .limit(30),
  ]);

  const ruleBindings = bindingRows.map(toRuleBinding);
  const ruleActors = actorRows.map(toRuleActor);
  const ruleStops = stopRows.map(toRuleStop);

  // Derive read-time coverage without mutating rows or falling back to template defaults.
  const dutyCoverage = dutyRows.map((duty) => {
    const check = checkDutyAuthority({
      projectCode: '*',
      dutyKey: duty.dutyKey,
      now,
      bindings: ruleBindings,
      actors: ruleActors,
      stops: ruleStops,
    });
    return {
      dutyKey: duty.dutyKey,
      version: duty.version,
      name: duty.name,
      independentKind: duty.independentKind,
      optional: OPTIONAL_DUTY_KEYS.has(duty.dutyKey),
      status: check.ok ? 'active' : check.code === 'EMERGENCY_STOPPED' ? 'stopped' : check.code === 'CONFLICT' ? 'conflict' : 'vacant',
      leadActorName: check.ok ? check.actor.displayName : null,
      leadActorKind: check.ok ? check.actor.kind : null,
      reason: check.ok ? null : check.message,
    };
  });

  return {
    revision: stateRow.revision,
    updatedAt: stateRow.updatedAt.toISOString(),
    actors: actorRows,
    duties: dutyRows,
    projects: projectRows,
    bindings: bindingRows,
    stops: stopRows,
    history: historyRows,
    dutyCoverage,
  };
}

export async function createActor(
  db: AppDatabase,
  enterpriseId: string,
  actorUserId: string,
  input: {
    kind: ActorKind;
    subjectCode: string;
    displayName: string;
    principalKey: string;
    relatedActorIds: string[];
    roles: string[];
    capabilities: string[];
    rights: string[];
  },
) {
  try {
    return await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(actors)
        .values({
          enterpriseId,
          kind: input.kind,
          subjectCode: input.subjectCode,
          displayName: input.displayName,
          principalKey: input.principalKey,
          relatedActorIds: input.relatedActorIds,
          roles: input.roles,
          capabilities: input.capabilities,
          rights: input.rights,
        })
        .returning();
      if (!created) {
        throw new DomainError('PERMANENT_FAILURE', '创建执行主体失败', { operation: 'control.actor.create' });
      }
      await appendAuditLog(tx, {
        enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: actorUserId,
        action: 'actor.created',
        targetType: 'actor',
        targetId: created.id,
        outcome: 'allowed',
        metadata: { kind: input.kind, subjectCode: input.subjectCode, principalKey: input.principalKey },
      });
      return created;
    });
  } catch (error) {
    const pgCode =
      error && typeof error === 'object' ? (Reflect.get(error, 'code') ?? Reflect.get(Reflect.get(error, 'cause') ?? {}, 'code')) : undefined;
    if (pgCode === '23505') {
      throw new DomainError('CONFLICT', '主体编码在该企业内已存在', {
        operation: 'control.actor.create',
        field: 'subjectCode',
        cause: error,
      });
    }
    throw error;
  }
}

export async function saveDraftBinding(
  db: AppDatabase,
  enterpriseId: string,
  actorUserId: string,
  input: {
    actorId: string;
    roleCode: string;
    dutyKey: string;
    dutyVersion: number;
    relation: BindingRelation;
    projectScope: string;
    effectiveFrom: string;
    effectiveUntil: string;
  },
) {
  return db.transaction(async (tx) => {
    const [targetActor] = await tx
      .select()
      .from(actors)
      .where(and(eq(actors.id, input.actorId), eq(actors.enterpriseId, enterpriseId)));
    if (!targetActor) {
      throw new DomainError('NOT_FOUND', '目标执行主体不属于当前企业', {
        operation: 'control.draft.create',
        field: 'actorId',
      });
    }
    const [binding] = await tx
      .insert(roleBindings)
      .values({
        enterpriseId,
        actorId: input.actorId,
        roleCode: input.roleCode,
        dutyKey: input.dutyKey,
        dutyVersion: input.dutyVersion,
        relation: input.relation,
        projectScope: input.projectScope,
        purpose: input.dutyKey,
        status: 'draft',
        effectiveFrom: new Date(input.effectiveFrom),
        effectiveUntil: new Date(input.effectiveUntil),
        createdByUserId: actorUserId,
      })
      .returning();
    if (!binding) {
      throw new DomainError('PERMANENT_FAILURE', '保存草案失败', { operation: 'control.draft.create' });
    }
    await appendAuditLog(tx, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: actorUserId,
      action: 'binding.draft_saved',
      targetType: 'role_binding',
      targetId: binding.id,
      outcome: 'allowed',
      metadata: { dutyKey: input.dutyKey, relation: input.relation, projectScope: input.projectScope },
    });
    return binding;
  });
}

export async function deleteDraftBinding(
  db: AppDatabase,
  enterpriseId: string,
  actorUserId: string,
  bindingId: string,
) {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(roleBindings)
      .where(and(eq(roleBindings.id, bindingId), eq(roleBindings.enterpriseId, enterpriseId)));
    if (!existing) {
      throw new DomainError('NOT_FOUND', '任职记录不存在', { operation: 'control.draft.delete' });
    }
    if (existing.status !== 'draft') {
      throw new DomainError('CONFLICT', '仅允许删除草案，已生效记录请使用撤销操作', {
        operation: 'control.draft.delete',
      });
    }
    await tx.delete(roleBindings).where(eq(roleBindings.id, bindingId));
    await appendAuditLog(tx, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: actorUserId,
      action: 'binding.draft_deleted',
      targetType: 'role_binding',
      targetId: bindingId,
      outcome: 'allowed',
    });
    return { deleted: true, id: bindingId };
  });
}

async function loadEvaluationInputs(executor: DbExecutor, enterpriseId: string, bindingIds: string[], now: Date) {
  // Run sequentially so callers passing a single PG transaction client never multiplex queries on one connection.
  const stateRows = await executor.select().from(enterpriseControlState).where(eq(enterpriseControlState.enterpriseId, enterpriseId));
  const actorRows = await executor.select().from(actors).where(eq(actors.enterpriseId, enterpriseId));
  const dutyRows = await executor.select().from(dutyDefinitions).where(eq(dutyDefinitions.enterpriseId, enterpriseId));
  const projectRows = await executor.select().from(projects).where(eq(projects.enterpriseId, enterpriseId));
  const allBindings = await executor.select().from(roleBindings).where(eq(roleBindings.enterpriseId, enterpriseId));
  const state = stateRows[0];
  if (!state) {
    throw new DomainError('NOT_FOUND', '企业控制状态不存在', { operation: 'control.evaluate' });
  }

  const wanted = new Set(bindingIds);
  const selectedDrafts = allBindings.filter((b) => wanted.has(b.id));
  if (selectedDrafts.length !== wanted.size) {
    throw new DomainError('NOT_FOUND', '部分待提交草案不存在或不属于当前企业', { operation: 'control.evaluate' });
  }
  const nonDraft = selectedDrafts.find((b) => b.status !== 'draft');
  if (nonDraft) {
    throw new DomainError('CONFLICT', `记录 ${nonDraft.id} 不是草案状态，无法重复提交生效`, {
      operation: 'control.evaluate',
    });
  }

  const evaluation = evaluateDraftBatch({
    existingBindings: allBindings.filter((b) => !wanted.has(b.id)).map(toRuleBinding),
    drafts: selectedDrafts.map(toRuleBinding),
    actors: actorRows.map(toRuleActor),
    duties: dutyRows.map(toRuleDuty),
    projectCodes: projectRows.map((p) => p.code),
    now,
  });

  return { revision: state.revision, evaluation, selectedDrafts };
}

export async function previewDraftCommit(
  db: AppDatabase,
  enterpriseId: string,
  bindingIds: string[],
  now = new Date(),
): Promise<{ revision: number; evaluation: DraftEvaluationResult }> {
  const { revision, evaluation } = await loadEvaluationInputs(db, enterpriseId, bindingIds, now);
  return { revision, evaluation };
}

export async function commitDrafts(
  db: AppDatabase,
  enterpriseId: string,
  actorUserId: string,
  params: {
    expectedRevision: number;
    bindingIds: string[];
    summary?: string;
    onCommitted?: ControlChangedCallback;
    now?: Date;
  },
) {
  const now = params.now ?? new Date();
  const result = await db.transaction(async (tx) => {
    const state = await lockControlState(tx, enterpriseId);
    if (state.revision !== params.expectedRevision) {
      await appendAuditLog(tx, {
        enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: actorUserId,
        action: 'binding.commit',
        targetType: 'enterprise_control_state',
        targetId: enterpriseId,
        outcome: 'denied',
        reason: `控制版本已过期（提交 ${params.expectedRevision}，当前 ${state.revision}）`,
      });
      throw new DomainError('CONFLICT', `控制版本已变更（当前版本 ${state.revision}），请刷新预览后重新提交`, {
        operation: 'control.commit',
        field: 'expectedRevision',
        details: { currentRevision: state.revision, expectedRevision: params.expectedRevision },
      });
    }

    const { evaluation } = await loadEvaluationInputs(tx, enterpriseId, params.bindingIds, now);
    if (!evaluation.valid) {
      await appendAuditLog(tx, {
        enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: actorUserId,
        action: 'binding.commit',
        targetType: 'role_binding',
        outcome: 'denied',
        reason: evaluation.conflicts[0]?.message ?? '任职存在冲突',
        metadata: { conflictCount: evaluation.conflicts.length },
      });
      throw new DomainError('CONFLICT', `提交被拦截：${evaluation.conflicts[0]?.message ?? '存在冲突'}`, {
        operation: 'control.commit',
        details: { conflicts: evaluation.conflicts },
      });
    }

    const nextRevision = state.revision + 1;
    for (const diff of evaluation.diffs) {
      await tx
        .update(roleBindings)
        .set({ status: diff.nextStatus, controlRevision: nextRevision, updatedAt: now })
        .where(and(eq(roleBindings.id, diff.bindingId), eq(roleBindings.enterpriseId, enterpriseId)));
    }

    await tx
      .update(enterpriseControlState)
      .set({ revision: nextRevision, updatedAt: now })
      .where(eq(enterpriseControlState.enterpriseId, enterpriseId));

    const summary = params.summary || `生效 ${evaluation.diffs.length} 条任职绑定`;
    await tx.insert(controlHistory).values({
      enterpriseId,
      revision: nextRevision,
      actionType: 'binding.commit',
      actorUserId,
      summary,
      diffJson: { diffs: evaluation.diffs },
    });

    await appendAuditLog(tx, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: actorUserId,
      action: 'binding.commit',
      targetType: 'enterprise_control_state',
      targetId: enterpriseId,
      outcome: 'allowed',
      reason: summary,
      metadata: { revision: nextRevision, count: evaluation.diffs.length },
    });

    return { revision: nextRevision, committed: evaluation.diffs };
  });

  if (params.onCommitted) {
    await params.onCommitted({ enterpriseId, revision: result.revision, actionType: 'binding.commit' });
  }
  return result;
}

export async function activateRecommendedDrafts(
  db: AppDatabase,
  enterpriseId: string,
  actorUserId: string,
  options?: { summary?: string; onCommitted?: ControlChangedCallback; now?: Date },
) {
  const [state] = await db
    .select()
    .from(enterpriseControlState)
    .where(eq(enterpriseControlState.enterpriseId, enterpriseId));
  if (!state) {
    throw new DomainError('NOT_FOUND', '企业控制状态不存在', { operation: 'control.activate_recommended' });
  }

  const draftRows = await db
    .select({ id: roleBindings.id })
    .from(roleBindings)
    .where(and(eq(roleBindings.enterpriseId, enterpriseId), eq(roleBindings.status, 'draft')));

  if (draftRows.length === 0) {
    return { revision: state.revision, activatedCount: 0, snapshot: await getControlSnapshot(db, enterpriseId) };
  }

  const committed = await commitDrafts(db, enterpriseId, actorUserId, {
    expectedRevision: state.revision,
    bindingIds: draftRows.map((d) => d.id),
    summary: options?.summary ?? `一键启用标准九岗推荐团队（${draftRows.length} 项职责）`,
    onCommitted: options?.onCommitted,
    now: options?.now,
  });

  return {
    revision: committed.revision,
    activatedCount: draftRows.length,
    snapshot: await getControlSnapshot(db, enterpriseId),
  };
}

export async function revokeBinding(
  db: AppDatabase,
  enterpriseId: string,
  actorUserId: string,
  params: {
    bindingId: string;
    expectedRevision: number;
    reason: string;
    onCommitted?: ControlChangedCallback;
    now?: Date;
  },
) {
  const now = params.now ?? new Date();
  const result = await db.transaction(async (tx) => {
    const state = await lockControlState(tx, enterpriseId);
    if (state.revision !== params.expectedRevision) {
      throw new DomainError('CONFLICT', `控制版本已变更（当前版本 ${state.revision}），请刷新后重试`, {
        operation: 'control.revoke',
        field: 'expectedRevision',
      });
    }

    const [binding] = await tx
      .select()
      .from(roleBindings)
      .where(and(eq(roleBindings.id, params.bindingId), eq(roleBindings.enterpriseId, enterpriseId)));
    if (!binding) {
      throw new DomainError('NOT_FOUND', '任职记录不存在', { operation: 'control.revoke' });
    }
    if (!['active', 'scheduled'].includes(binding.status)) {
      throw new DomainError('CONFLICT', '仅生效中或预约中的任职可撤销', { operation: 'control.revoke' });
    }

    const nextRevision = state.revision + 1;
    await tx
      .update(roleBindings)
      .set({ status: 'revoked', controlRevision: nextRevision, updatedAt: now })
      .where(eq(roleBindings.id, binding.id));

    await tx
      .update(enterpriseControlState)
      .set({ revision: nextRevision, updatedAt: now })
      .where(eq(enterpriseControlState.enterpriseId, enterpriseId));

    await tx.insert(controlHistory).values({
      enterpriseId,
      revision: nextRevision,
      actionType: 'binding.revoke',
      actorUserId,
      summary: `撤销职责 ${binding.dutyKey}（范围 ${binding.projectScope}）`,
      diffJson: { bindingId: binding.id, previousStatus: binding.status, reason: params.reason },
    });

    await appendAuditLog(tx, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: actorUserId,
      action: 'binding.revoke',
      targetType: 'role_binding',
      targetId: binding.id,
      outcome: 'allowed',
      reason: params.reason,
      metadata: { revision: nextRevision, dutyKey: binding.dutyKey },
    });

    return { revision: nextRevision, bindingId: binding.id, status: 'revoked' as const };
  });

  if (params.onCommitted) {
    await params.onCommitted({ enterpriseId, revision: result.revision, actionType: 'binding.revoke' });
  }
  return result;
}

/**
 * Independent emergency stop / takeover path. Does NOT require an expectedRevision
 * so humans can immediately halt execution even while concurrent edits are in flight.
 */
export async function triggerEmergencyControl(
  db: AppDatabase,
  enterpriseId: string,
  actorUserId: string,
  params: {
    projectScope: string;
    mode: StopMode;
    reason: string;
    allowPostStopSettlement?: boolean;
    onCommitted?: ControlChangedCallback;
    now?: Date;
  },
) {
  const now = params.now ?? new Date();
  const result = await db.transaction(async (tx) => {
    const state = await lockControlState(tx, enterpriseId);
    const nextRevision = state.revision + 1;
    const [stop] = await tx
      .insert(controlStops)
      .values({
        enterpriseId,
        projectScope: params.projectScope,
        mode: params.mode,
        reason: params.reason,
        active: true,
        allowPostStopSettlement: params.allowPostStopSettlement === true,
        triggeredByUserId: actorUserId,
        controlRevision: nextRevision,
        createdAt: now,
      })
      .returning();
    if (!stop) {
      throw new DomainError('PERMANENT_FAILURE', '写入停派状态失败', { operation: 'control.emergency' });
    }

    await tx
      .update(enterpriseControlState)
      .set({ revision: nextRevision, updatedAt: now })
      .where(eq(enterpriseControlState.enterpriseId, enterpriseId));

    const label = params.mode === 'takeover' ? '人工接管' : '紧急停派';
    await tx.insert(controlHistory).values({
      enterpriseId,
      revision: nextRevision,
      actionType: `control.${params.mode}`,
      actorUserId,
      summary: `${label}（范围 ${params.projectScope}）：${params.reason}`,
      diffJson: { stopId: stop.id, mode: params.mode, projectScope: params.projectScope, reason: params.reason },
    });

    await appendAuditLog(tx, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: actorUserId,
      action: `control.${params.mode}`,
      targetType: 'control_stop',
      targetId: stop.id,
      outcome: 'allowed',
      reason: params.reason,
      metadata: { revision: nextRevision, projectScope: params.projectScope },
    });

    return { revision: nextRevision, stop };
  });

  if (params.onCommitted) {
    await params.onCommitted({
      enterpriseId,
      revision: result.revision,
      actionType: `control.${params.mode}`,
    });
  }
  return result;
}

export async function liftEmergencyControl(
  db: AppDatabase,
  enterpriseId: string,
  actorUserId: string,
  params: {
    stopId: string;
    expectedRevision: number;
    reason: string;
    onCommitted?: ControlChangedCallback;
    now?: Date;
  },
) {
  const now = params.now ?? new Date();
  const result = await db.transaction(async (tx) => {
    const state = await lockControlState(tx, enterpriseId);
    if (state.revision !== params.expectedRevision) {
      throw new DomainError('CONFLICT', `控制版本已变更（当前版本 ${state.revision}），请刷新后重试`, {
        operation: 'control.lift',
        field: 'expectedRevision',
      });
    }
    const [stop] = await tx
      .select()
      .from(controlStops)
      .where(and(eq(controlStops.id, params.stopId), eq(controlStops.enterpriseId, enterpriseId)));
    if (!stop) {
      throw new DomainError('NOT_FOUND', '停派记录不存在', { operation: 'control.lift' });
    }
    if (!stop.active) {
      throw new DomainError('CONFLICT', '该停派已解除', { operation: 'control.lift' });
    }

    const nextRevision = state.revision + 1;
    await tx
      .update(controlStops)
      .set({ active: false, liftedAt: now, liftedByUserId: actorUserId })
      .where(eq(controlStops.id, stop.id));

    await tx
      .update(enterpriseControlState)
      .set({ revision: nextRevision, updatedAt: now })
      .where(eq(enterpriseControlState.enterpriseId, enterpriseId));

    await tx.insert(controlHistory).values({
      enterpriseId,
      revision: nextRevision,
      actionType: 'control.lift',
      actorUserId,
      summary: `解除${stop.mode === 'takeover' ? '接管' : '停派'}（范围 ${stop.projectScope}）`,
      diffJson: { stopId: stop.id, reason: params.reason },
    });

    await appendAuditLog(tx, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: actorUserId,
      action: 'control.lift',
      targetType: 'control_stop',
      targetId: stop.id,
      outcome: 'allowed',
      reason: params.reason,
      metadata: { revision: nextRevision, projectScope: stop.projectScope },
    });

    return { revision: nextRevision, stopId: stop.id, active: false };
  });

  if (params.onCommitted) {
    await params.onCommitted({ enterpriseId, revision: result.revision, actionType: 'control.lift' });
  }
  return result;
}

/**
 * P0-03: Advances the enterprise's persisted monotonic clock anchor or marks clock_degraded
 * if wall clock moved backward relative to the last observed trusted anchor.
 */
export async function verifyAndAdvanceEnterpriseClock(
  executor: DbExecutor,
  enterpriseId: string,
  now: Date = new Date(),
  toleranceMs = 5_000,
): Promise<{ clockDegraded: boolean; reason: string | null; anchorTime: Date }> {
  const nowMs = now.getTime();
  const [existing] = await executor
    .select()
    .from(enterpriseClockAnchors)
    .where(eq(enterpriseClockAnchors.enterpriseId, enterpriseId));

  if (!existing) {
    await executor
      .insert(enterpriseClockAnchors)
      .values({
        enterpriseId,
        lastMonotonicEpochMs: nowMs,
        lastWallClockAt: now,
        clockSource: 'system',
        clockDegraded: false,
      })
      .onConflictDoNothing();
    return { clockDegraded: false, reason: null, anchorTime: now };
  }

  const lastMs = existing.lastWallClockAt.getTime();
  if (nowMs + toleranceMs < lastMs) {
    const reason = `检测到时钟回拨（当前 ${now.toISOString()} 早于锚点 ${existing.lastWallClockAt.toISOString()}）`;
    await executor
      .update(enterpriseClockAnchors)
      .set({ clockDegraded: true, degradedReason: reason, updatedAt: new Date() })
      .where(eq(enterpriseClockAnchors.enterpriseId, enterpriseId));
    return { clockDegraded: true, reason, anchorTime: existing.lastWallClockAt };
  }

  if (!existing.clockDegraded && nowMs > lastMs) {
    await executor
      .update(enterpriseClockAnchors)
      .set({
        lastMonotonicEpochMs: Math.max(Number(existing.lastMonotonicEpochMs), nowMs),
        lastWallClockAt: now,
        updatedAt: now,
      })
      .where(eq(enterpriseClockAnchors.enterpriseId, enterpriseId));
  }

  return {
    clockDegraded: existing.clockDegraded,
    reason: existing.degradedReason,
    anchorTime: existing.lastWallClockAt,
  };
}

export async function getEnterpriseControlRevision(db: DbExecutor, enterpriseId: string): Promise<number> {
  const [row] = await db
    .select({ revision: enterpriseControlState.revision })
    .from(enterpriseControlState)
    .where(eq(enterpriseControlState.enterpriseId, enterpriseId));
  return row?.revision ?? 0;
}

export async function verifyDutyAuthority(
  db: AppDatabase,
  enterpriseId: string,
  params: {
    projectCode: string;
    dutyKey: string;
    relation?: BindingRelation;
    excludedActorIds?: readonly string[];
    allowPostStopSettlement?: boolean;
    now?: Date;
  },
): Promise<AuthorityCheckResult> {
  const now = params.now ?? new Date();
  const [clock, actorRows, bindingRows, stopRows] = await Promise.all([
    verifyAndAdvanceEnterpriseClock(db, enterpriseId, now),
    db.select().from(actors).where(eq(actors.enterpriseId, enterpriseId)),
    db
      .select()
      .from(roleBindings)
      .where(
        and(
          eq(roleBindings.enterpriseId, enterpriseId),
          eq(roleBindings.dutyKey, params.dutyKey),
          inArray(roleBindings.status, ['active']),
        ),
      ),
    db
      .select()
      .from(controlStops)
      .where(and(eq(controlStops.enterpriseId, enterpriseId), eq(controlStops.active, true))),
  ]);

  return checkDutyAuthority({
    projectCode: params.projectCode,
    dutyKey: params.dutyKey,
    relation: params.relation,
    excludedActorIds: params.excludedActorIds,
    now,
    bindings: bindingRows.map(toRuleBinding),
    actors: actorRows.map(toRuleActor),
    stops: stopRows.map(toRuleStop),
    clockDegraded: clock.clockDegraded,
    allowPostStopSettlement: params.allowPostStopSettlement,
  });
}

export async function verifyEffectiveDutyAuthority(
  db: AppDatabase,
  enterpriseId: string,
  params: {
    projectCode: string;
    dutyKey: string;
    excludedActorIds?: readonly string[];
    allowPostStopSettlement?: boolean;
    now?: Date;
  },
): Promise<EffectiveDutyResolution & { controlRevision: number }> {
  const now = params.now ?? new Date();
  const [clock, controlRevision, actorRows, bindingRows, stopRows] = await Promise.all([
    verifyAndAdvanceEnterpriseClock(db, enterpriseId, now),
    getEnterpriseControlRevision(db, enterpriseId),
    db.select().from(actors).where(eq(actors.enterpriseId, enterpriseId)),
    db
      .select()
      .from(roleBindings)
      .where(
        and(
          eq(roleBindings.enterpriseId, enterpriseId),
          eq(roleBindings.dutyKey, params.dutyKey),
          inArray(roleBindings.status, ['active']),
        ),
      ),
    db
      .select()
      .from(controlStops)
      .where(and(eq(controlStops.enterpriseId, enterpriseId), eq(controlStops.active, true))),
  ]);

  const res = resolveEffectiveDutyActor({
    projectCode: params.projectCode,
    dutyKey: params.dutyKey,
    excludedActorIds: params.excludedActorIds,
    now,
    bindings: bindingRows.map(toRuleBinding),
    actors: actorRows.map(toRuleActor),
    stops: stopRows.map(toRuleStop),
    clockDegraded: clock.clockDegraded,
    allowPostStopSettlement: params.allowPostStopSettlement,
  });
  return { ...res, controlRevision };
}
