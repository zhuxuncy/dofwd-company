import { createHash } from 'node:crypto';
import {
  DomainError,
  POLICY_SCOPE_LABELS,
  type GovernancePolicyActivateInput,
  type GovernancePolicyConflict,
  type GovernancePolicyDraft,
  type GovernancePolicyDraftResult,
  type GovernancePolicyPreviewInput,
  type GovernancePolicyPreviewView,
  type GovernancePolicyRuleView,
  type GovernancePolicyScenarioResult,
  type PolicyApproverRole,
  type PolicyMaterial,
} from '@dofwd-company/contracts';
import {
  controlStops,
  enterpriseMemberships,
  governancePolicyActivations,
  governancePolicyPreviews,
  governancePolicyRules,
  governancePolicySets,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, sql } from 'drizzle-orm';
import { appendAuditLog } from './control-service.js';
import {
  detectPolicyDependencyCycles,
  evaluatePolicies,
  parseNaturalLanguagePolicyDraft,
  type EvaluablePolicyRule,
} from './policy-rules.js';

const PREVIEW_TTL_MS = 15 * 60 * 1000;

type DbOrTx = Pick<AppDatabase, 'select' | 'insert' | 'update' | 'execute'>;

function sha256Hex(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function toRuleView(row: typeof governancePolicyRules.$inferSelect): GovernancePolicyRuleView {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    ruleCode: row.ruleCode,
    revision: row.revision,
    status: row.status,
    title: row.title,
    sourceText: row.sourceText,
    template: row.template,
    scope: row.scope,
    triggerEvent: row.triggerEvent,
    action: row.action,
    materials: (row.materialsJson ?? []) as PolicyMaterial[],
    afterMeeting: row.afterMeeting,
    approverRole: row.approverRole ?? null,
    dependsOnRuleCodes: (row.dependsOnRuleCodesJson ?? []) as string[],
    applyTo: row.applyTo,
    effectiveFrom: row.effectiveFrom.toISOString(),
    createdByUserId: row.createdByUserId,
    disabledByUserId: row.disabledByUserId ?? null,
    disabledAt: row.disabledAt ? row.disabledAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toEvaluableRule(
  row: typeof governancePolicyRules.$inferSelect,
): EvaluablePolicyRule {
  return {
    id: row.id,
    ruleCode: row.ruleCode,
    revision: row.revision,
    title: row.title,
    scope: row.scope,
    action: row.action,
    materials: (row.materialsJson ?? []) as PolicyMaterial[],
    afterMeeting: row.afterMeeting,
    approverRole: row.approverRole ?? null,
    dependsOnRuleCodes: (row.dependsOnRuleCodesJson ?? []) as string[],
    applyTo: row.applyTo,
    effectiveFrom: row.effectiveFrom,
  };
}

export async function getAvailableApproverRolesInTx(
  db: DbOrTx,
  enterpriseId: string,
): Promise<PolicyApproverRole[]> {
  const rows = await db
    .select({ role: enterpriseMemberships.role })
    .from(enterpriseMemberships)
    .where(eq(enterpriseMemberships.enterpriseId, enterpriseId));
  const roles = new Set<PolicyApproverRole>();
  for (const row of rows) {
    if (row.role === 'owner') roles.add('owner');
    if (row.role === 'admin' || row.role === 'owner') roles.add('admin');
  }
  return [...roles];
}

export function draftGovernancePolicy(input: {
  text: string;
  template?: 'launch_review';
}): GovernancePolicyDraftResult {
  return parseNaturalLanguagePolicyDraft(input);
}

export async function listGovernancePolicies(
  db: AppDatabase,
  enterpriseId: string,
): Promise<{ currentRevision: number; rules: GovernancePolicyRuleView[] }> {
  const [[setRow], ruleRows] = await Promise.all([
    db
      .select()
      .from(governancePolicySets)
      .where(eq(governancePolicySets.enterpriseId, enterpriseId))
      .limit(1),
    db
      .select()
      .from(governancePolicyRules)
      .where(eq(governancePolicyRules.enterpriseId, enterpriseId))
      .orderBy(desc(governancePolicyRules.createdAt)),
  ]);
  return {
    currentRevision: setRow?.currentRevision ?? 0,
    rules: ruleRows.map(toRuleView),
  };
}

function buildPreviewAnalysis(input: {
  enterpriseId: string;
  draft: GovernancePolicyDraft & { afterMeeting: 'wait' | 'auto' };
  existingActiveRules: EvaluablePolicyRule[];
  availableApproverRoles: readonly PolicyApproverRole[];
  globalStopReason: string | null;
  now: Date;
}): {
  scenarios: GovernancePolicyScenarioResult[];
  conflicts: GovernancePolicyConflict[];
  requiredAckIds: string[];
  hasHardConflict: boolean;
} {
  const candidateRule: EvaluablePolicyRule = {
    id: 'preview-candidate',
    ruleCode: 'DRAFT',
    revision: 1,
    title: input.draft.title ?? '候选规则',
    scope: input.draft.scope,
    action: input.draft.action,
    materials: input.draft.materials,
    afterMeeting: input.draft.afterMeeting,
    approverRole: input.draft.afterMeeting === 'wait' ? input.draft.approverRole : null,
    dependsOnRuleCodes: input.draft.dependsOnRuleCodes ?? [],
    applyTo: input.draft.applyTo,
    effectiveFrom: input.now,
  };

  const combinedRules = [...input.existingActiveRules, candidateRule];
  const conflicts: GovernancePolicyConflict[] = [];
  const requiredAckIds: string[] = [];

  // Hard conflict C3: Dependency cycles.
  const cycles = detectPolicyDependencyCycles(combinedRules);
  if (cycles.length > 0) {
    conflicts.push({
      id: 'hard-cycle',
      code: 'DEPENDENCY_CYCLE',
      severity: 'hard',
      title: '存在审批依赖循环',
      message: `检测到规则循环依赖（${cycles.map((c) => c.join(' → ')).join('；')}），禁止启用，请返回调整依赖关系。`,
      relatedRuleCodes: [...new Set(cycles.flat())],
    });
  }

  // Hard conflict C4: Required approver role missing active members.
  if (
    candidateRule.afterMeeting === 'wait' &&
    candidateRule.approverRole &&
    !input.availableApproverRoles.includes(candidateRule.approverRole)
  ) {
    conflicts.push({
      id: 'hard-approver',
      code: 'APPROVER_UNAVAILABLE',
      severity: 'hard',
      title: '审批角色无有效成员',
      message: `当前企业没有有效的「${candidateRule.approverRole}」成员可承担审批，无法启用等待审批规则。`,
      relatedRuleCodes: ['DRAFT'],
    });
  }

  // Advisory conflict C2: New 'auto' rule overlaps an existing stricter 'wait' rule.
  if (candidateRule.afterMeeting === 'auto') {
    for (const existing of input.existingActiveRules) {
      if (existing.action !== candidateRule.action || existing.afterMeeting !== 'wait') continue;
      const overlaps =
        candidateRule.scope === 'all_new' ||
        existing.scope === 'all_new' ||
        candidateRule.scope === existing.scope;
      if (overlaps) {
        const ackId = `keep-stricter:${existing.ruleCode}:v${existing.revision}`;
        requiredAckIds.push(ackId);
        conflicts.push({
          id: ackId,
          code: 'EXISTING_STRICTER_RULE',
          severity: 'advisory',
          title: `已有更严格的规则 ${existing.ruleCode}（保留生效）`,
          message: `本规则设为“不新增审批”，但已有规则 ${existing.ruleCode}（${POLICY_SCOPE_LABELS[existing.scope]}）仍要求等待审批。新规则不会取消既有审批要求。`,
          relatedRuleCodes: [existing.ruleCode],
          ackId,
        });
      }
    }
  }

  if (input.globalStopReason) {
    conflicts.push({
      id: 'advisory-stop',
      code: 'EMERGENCY_STOP_ACTIVE',
      severity: 'advisory',
      title: '当前存在生效的全局紧急停派',
      message: `企业处于停派状态（${input.globalStopReason}）。规则启用后仍须解除停派才可实际发布。`,
      relatedRuleCodes: [],
    });
  }

  const scenarioClasses: Array<{ cls: 'normal_new' | 'brand_launch'; label: string }> = [
    { cls: 'normal_new', label: '常规新品上市' },
    { cls: 'brand_launch', label: '品牌首发上市' },
  ];
  const scenarios: GovernancePolicyScenarioResult[] = scenarioClasses.map(({ cls, label }) => ({
    launchClass: cls,
    label,
    evaluation: evaluatePolicies(
      {
        enterpriseId: input.enterpriseId,
        action: candidateRule.action,
        launchClass: cls,
        itemCreatedAt: input.now,
        activeStopReason: null, // Preview rule effect clearly; stop status is noted in advisory conflict.
        availableApproverRoles: input.availableApproverRoles,
      },
      combinedRules,
      {
        providedMaterials: candidateRule.materials,
        hasMeetingSummary: true,
        approvedKeys: [],
        rejectedKeys: [],
      },
    ),
  }));

  const hasHardConflict = conflicts.some((c) => c.severity === 'hard');
  return { scenarios, conflicts, requiredAckIds, hasHardConflict };
}

export async function previewGovernancePolicy(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    draft: GovernancePolicyPreviewInput;
    now?: Date;
  },
): Promise<GovernancePolicyPreviewView> {
  const now = input.now ?? new Date();
  const [setRows, activeRuleRows, availableApproverRoles, stopRows] = await Promise.all([
    db
      .select()
      .from(governancePolicySets)
      .where(eq(governancePolicySets.enterpriseId, input.enterpriseId))
      .limit(1),
    db
      .select()
      .from(governancePolicyRules)
      .where(
        and(
          eq(governancePolicyRules.enterpriseId, input.enterpriseId),
          eq(governancePolicyRules.status, 'active'),
        ),
      ),
    getAvailableApproverRolesInTx(db, input.enterpriseId),
    db
      .select()
      .from(controlStops)
      .where(
        and(
          eq(controlStops.enterpriseId, input.enterpriseId),
          eq(controlStops.active, true),
          eq(controlStops.projectScope, '*'),
        ),
      )
      .limit(1),
  ]);

  const baseSetRevision = setRows[0]?.currentRevision ?? 0;
  const globalStopReason = stopRows[0]?.reason ?? null;
  const existingActiveRules = activeRuleRows.map(toEvaluableRule);

  const analysis = buildPreviewAnalysis({
    enterpriseId: input.enterpriseId,
    draft: input.draft,
    existingActiveRules,
    availableApproverRoles,
    globalStopReason,
    now,
  });

  const expiresAt = new Date(now.getTime() + PREVIEW_TTL_MS);
  const draftSha256 = sha256Hex(input.draft);

  const [preview] = await db
    .insert(governancePolicyPreviews)
    .values({
      enterpriseId: input.enterpriseId,
      baseSetRevision,
      draftJson: input.draft,
      draftSha256,
      evaluationJson: analysis.scenarios,
      conflictsJson: analysis.conflicts,
      requiredAckIdsJson: analysis.requiredAckIds,
      hasHardConflict: analysis.hasHardConflict,
      createdByUserId: input.userId,
      expiresAt,
    })
    .returning();

  if (!preview) {
    throw new DomainError('PERMANENT_FAILURE', '创建规则预览失败', {
      operation: 'policies.preview',
    });
  }

  return {
    previewId: preview.id,
    baseSetRevision,
    draft: input.draft,
    scenarios: analysis.scenarios,
    conflicts: analysis.conflicts,
    requiredAckIds: analysis.requiredAckIds,
    hasHardConflict: analysis.hasHardConflict,
    coverageNote:
      '本规则仅对生效后新建且已接入平台发布链路的活动生效（POST 发布、聊天内联发布与确认闸门发布）；线下门店/手工外发无法自动拦截，仅能人工核验。',
    expiresAt: expiresAt.toISOString(),
  };
}

export async function activateGovernancePolicy(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    params: GovernancePolicyActivateInput;
    now?: Date;
  },
): Promise<{
  rule: GovernancePolicyRuleView;
  currentRevision: number;
  idempotent: boolean;
}> {
  const now = input.now ?? new Date();
  const payloadSha256 = sha256Hex({
    previewId: input.params.previewId,
    expectedRevision: input.params.expectedRevision,
    ackIds: [...input.params.ackIds].sort(),
  });

  return db.transaction(async (tx) => {
    // 1. Check idempotency ledger first.
    const [existingAct] = await tx
      .select()
      .from(governancePolicyActivations)
      .where(
        and(
          eq(governancePolicyActivations.enterpriseId, input.enterpriseId),
          eq(governancePolicyActivations.operatorUserId, input.userId),
          eq(governancePolicyActivations.requestId, input.params.requestId),
        ),
      )
      .limit(1);

    if (existingAct) {
      if (existingAct.payloadSha256 !== payloadSha256) {
        throw new DomainError('CONFLICT', '相同 requestId 已被用于不同的规则启用参数', {
          operation: 'policies.activate',
          field: 'requestId',
        });
      }
      const [existingRule] = await tx
        .select()
        .from(governancePolicyRules)
        .where(eq(governancePolicyRules.id, existingAct.ruleId))
        .limit(1);
      if (!existingRule) {
        throw new DomainError('NOT_FOUND', '幂等记录对应的规则不存在', {
          operation: 'policies.activate',
        });
      }
      return {
        rule: toRuleView(existingRule),
        currentRevision: existingAct.resultingRevision,
        idempotent: true,
      };
    }

    // 2. Ensure & lock enterprise policy set row.
    await tx
      .insert(governancePolicySets)
      .values({ enterpriseId: input.enterpriseId, currentRevision: 0 })
      .onConflictDoNothing();
    const lockedSetRes = await tx.execute(
      sql`SELECT enterprise_id, current_revision FROM governance_policy_sets WHERE enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const currentRevision = Number(
      (lockedSetRes.rows[0] as { current_revision: number } | undefined)?.current_revision ?? 0,
    );

    // 3. Load preview & verify enterprise scope, expiration, consumption, revision.
    const [preview] = await tx
      .select()
      .from(governancePolicyPreviews)
      .where(
        and(
          eq(governancePolicyPreviews.id, input.params.previewId),
          eq(governancePolicyPreviews.enterpriseId, input.enterpriseId),
        ),
      )
      .limit(1);

    if (!preview) {
      throw new DomainError('NOT_FOUND', '规则预览不存在或不属于当前企业', {
        operation: 'policies.activate',
        field: 'previewId',
      });
    }
    if (preview.consumedAt) {
      throw new DomainError('CONFLICT', '该规则预览已被使用，请重新预览', {
        operation: 'policies.activate',
        field: 'previewId',
      });
    }
    if (preview.expiresAt.getTime() < now.getTime()) {
      throw new DomainError('CONFLICT', '规则预览已过期，请重新预览后再启用', {
        operation: 'policies.activate',
        field: 'previewId',
      });
    }
    if (
      currentRevision !== input.params.expectedRevision ||
      preview.baseSetRevision !== currentRevision
    ) {
      throw new DomainError(
        'CONFLICT',
        `规则集版本已变更（预览基于 v${preview.baseSetRevision}，当前为 v${currentRevision}），请重新预览`,
        {
          operation: 'policies.activate',
          details: { previewRevision: preview.baseSetRevision, currentRevision },
        },
      );
    }

    const draft = preview.draftJson;
    if (draft.afterMeeting !== 'wait' && draft.afterMeeting !== 'auto') {
      throw new DomainError('VALIDATION_ERROR', '规则草案缺少有效的等待审批选择', {
        operation: 'policies.activate',
        field: 'afterMeeting',
      });
    }

    // 4. Recompute conflicts inside the lock against latest active rules & members.
    const activeRuleRows = await tx
      .select()
      .from(governancePolicyRules)
      .where(
        and(
          eq(governancePolicyRules.enterpriseId, input.enterpriseId),
          eq(governancePolicyRules.status, 'active'),
        ),
      );
    const availableApproverRoles = await getAvailableApproverRolesInTx(tx, input.enterpriseId);
    const recomputed = buildPreviewAnalysis({
      enterpriseId: input.enterpriseId,
      draft: { ...draft, afterMeeting: draft.afterMeeting },
      existingActiveRules: activeRuleRows.map(toEvaluableRule),
      availableApproverRoles,
      globalStopReason: null,
      now,
    });

    if (recomputed.hasHardConflict) {
      throw new DomainError(
        'CONFLICT',
        recomputed.conflicts
          .filter((c) => c.severity === 'hard')
          .map((c) => c.message)
          .join('；'),
        {
          operation: 'policies.activate',
          details: { conflicts: recomputed.conflicts },
        },
      );
    }

    const ackSet = new Set(input.params.ackIds);
    const missingAcks = recomputed.requiredAckIds.filter((id) => !ackSet.has(id));
    if (missingAcks.length > 0) {
      throw new DomainError(
        'VALIDATION_ERROR',
        '启用前必须明确确认所有既有规则差异提示',
        {
          operation: 'policies.activate',
          field: 'ackIds',
          details: { missingAcks },
        },
      );
    }

    // 5. Assign next rule code (G1, G2...) and persist rule + revision bump.
    const allCodesRes = await tx
      .select({ ruleCode: governancePolicyRules.ruleCode })
      .from(governancePolicyRules)
      .where(eq(governancePolicyRules.enterpriseId, input.enterpriseId));
    let maxSeq = 0;
    for (const r of allCodesRes) {
      const m = /^G(\d+)$/.exec(r.ruleCode);
      if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
    }
    const ruleCode = `G${maxSeq + 1}`;
    const nextRevision = currentRevision + 1;

    const [createdRule] = await tx
      .insert(governancePolicyRules)
      .values({
        enterpriseId: input.enterpriseId,
        ruleCode,
        revision: 1,
        status: 'active',
        title:
          draft.title ??
          `${POLICY_SCOPE_LABELS[draft.scope]}${draft.afterMeeting === 'wait' ? '审批发布' : '开会后自动推进'}`,
        sourceText: draft.sourceText,
        template: draft.template,
        scope: draft.scope,
        triggerEvent: draft.trigger,
        action: draft.action,
        materialsJson: draft.materials,
        afterMeeting: draft.afterMeeting,
        approverRole: draft.afterMeeting === 'wait' ? draft.approverRole : null,
        dependsOnRuleCodesJson: draft.dependsOnRuleCodes ?? [],
        applyTo: draft.applyTo,
        effectiveFrom: now,
        createdByUserId: input.userId,
      })
      .returning();
    if (!createdRule) {
      throw new DomainError('PERMANENT_FAILURE', '保存治理规则失败', {
        operation: 'policies.activate',
      });
    }

    await tx
      .update(governancePolicySets)
      .set({ currentRevision: nextRevision, updatedAt: now })
      .where(eq(governancePolicySets.enterpriseId, input.enterpriseId));

    await tx
      .update(governancePolicyPreviews)
      .set({ consumedAt: now })
      .where(eq(governancePolicyPreviews.id, preview.id));

    await tx.insert(governancePolicyActivations).values({
      enterpriseId: input.enterpriseId,
      operatorUserId: input.userId,
      requestId: input.params.requestId,
      previewId: preview.id,
      payloadSha256,
      resultingRevision: nextRevision,
      ruleId: createdRule.id,
    });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'governance_policy.activated',
      targetType: 'governance_policy_rule',
      targetId: createdRule.id,
      outcome: 'allowed',
      metadata: {
        ruleCode,
        scope: createdRule.scope,
        afterMeeting: createdRule.afterMeeting,
        approverRole: createdRule.approverRole,
        setRevision: nextRevision,
        ackIds: input.params.ackIds,
      },
    });

    return {
      rule: toRuleView(createdRule),
      currentRevision: nextRevision,
      idempotent: false,
    };
  });
}

export async function disableGovernancePolicy(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    ruleId: string;
    userId: string;
    reason?: string;
    now?: Date;
  },
): Promise<{ rule: GovernancePolicyRuleView; currentRevision: number }> {
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    await tx
      .insert(governancePolicySets)
      .values({ enterpriseId: input.enterpriseId, currentRevision: 0 })
      .onConflictDoNothing();
    const lockedSetRes = await tx.execute(
      sql`SELECT current_revision FROM governance_policy_sets WHERE enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const currentRevision = Number(
      (lockedSetRes.rows[0] as { current_revision: number } | undefined)?.current_revision ?? 0,
    );

    const [existing] = await tx
      .select()
      .from(governancePolicyRules)
      .where(
        and(
          eq(governancePolicyRules.id, input.ruleId),
          eq(governancePolicyRules.enterpriseId, input.enterpriseId),
        ),
      )
      .limit(1);
    if (!existing) {
      throw new DomainError('NOT_FOUND', '治理规则不存在', { operation: 'policies.disable' });
    }
    if (existing.status === 'disabled') {
      return { rule: toRuleView(existing), currentRevision };
    }

    const [updated] = await tx
      .update(governancePolicyRules)
      .set({
        status: 'disabled',
        disabledByUserId: input.userId,
        disabledAt: now,
      })
      .where(eq(governancePolicyRules.id, existing.id))
      .returning();

    const nextRevision = currentRevision + 1;
    await tx
      .update(governancePolicySets)
      .set({ currentRevision: nextRevision, updatedAt: now })
      .where(eq(governancePolicySets.enterpriseId, input.enterpriseId));

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'governance_policy.disabled',
      targetType: 'governance_policy_rule',
      targetId: existing.id,
      outcome: 'allowed',
      reason: input.reason ?? null,
      metadata: { ruleCode: existing.ruleCode, setRevision: nextRevision },
    });

    return { rule: toRuleView(updated!), currentRevision: nextRevision };
  });
}
