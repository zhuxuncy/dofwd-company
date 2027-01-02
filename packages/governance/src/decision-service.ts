import {
  DomainError,
  type GovernanceDecisionStatus,
  type GovernanceDecisionView,
  type GovernanceLaunchItemUpsertInput,
  type GovernanceLaunchItemView,
  type MatchedRuleRef,
  type PolicyApproverRole,
} from '@dofwd-company/contracts';
import {
  campaigns,
  governanceDecisions,
  governanceLaunchItems,
  users,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { appendAuditLog } from './control-service.js';

function toLaunchItemView(row: typeof governanceLaunchItems.$inferSelect): GovernanceLaunchItemView {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    projectCode: row.projectCode,
    campaignId: row.campaignId ?? null,
    launchClass: row.launchClass,
    title: row.title,
    planRevision: row.planRevision,
    materialsStatus: row.materialsStatusJson ?? {},
    meetingSummary: row.meetingSummary ?? null,
    evidenceSnapshot: row.evidenceSnapshotJson ?? [],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toDecisionView(
  row: typeof governanceDecisions.$inferSelect,
  decidedByName?: string | null,
): GovernanceDecisionView {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    targetType: row.targetType,
    targetId: row.targetId,
    targetRevision: row.targetRevision,
    action: row.action,
    requirementKey: row.requirementKey,
    subject: row.subject,
    question: row.question,
    reason: row.reason,
    proposal: row.proposal,
    waitingImpact: row.waitingImpact,
    deadlineAt: row.deadlineAt ? row.deadlineAt.toISOString() : null,
    matchedRuleRefs: (row.matchedRuleRefsJson ?? []) as MatchedRuleRef[],
    requiredApproverRole: row.requiredApproverRole,
    status: row.status,
    decidedByUserId: row.decidedByUserId ?? null,
    decidedByName: decidedByName ?? null,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    decisionNote: row.decisionNote ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function upsertGovernanceLaunchItem(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    params: GovernanceLaunchItemUpsertInput;
    now?: Date;
  },
): Promise<GovernanceLaunchItemView> {
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    const [camp] = await tx
      .select()
      .from(campaigns)
      .where(
        and(
          eq(campaigns.id, input.params.campaignId),
          eq(campaigns.enterpriseId, input.enterpriseId),
        ),
      )
      .limit(1);
    if (!camp) {
      throw new DomainError('NOT_FOUND', '关联推广活动不存在或不属于当前企业', {
        operation: 'launch_items.upsert',
        field: 'campaignId',
      });
    }

    const [existing] = await tx
      .select()
      .from(governanceLaunchItems)
      .where(
        and(
          eq(governanceLaunchItems.enterpriseId, input.enterpriseId),
          eq(governanceLaunchItems.campaignId, camp.id),
        ),
      )
      .limit(1);

    if (!existing) {
      const [created] = await tx
        .insert(governanceLaunchItems)
        .values({
          enterpriseId: input.enterpriseId,
          projectCode: camp.projectCode,
          campaignId: camp.id,
          launchClass: input.params.launchClass,
          title: input.params.title ?? camp.title,
          planRevision: 1,
          materialsStatusJson: input.params.materialsStatus,
          meetingSummary: input.params.meetingSummary ?? null,
          evidenceSnapshotJson: input.params.evidenceSnapshot,
          createdByUserId: input.userId,
          updatedAt: now,
        })
        .returning();
      if (!created) {
        throw new DomainError('PERMANENT_FAILURE', '创建上市事项失败', {
          operation: 'launch_items.upsert',
        });
      }
      await appendAuditLog(tx, {
        enterpriseId: input.enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: input.userId,
        action: 'launch_item.created',
        targetType: 'governance_launch_item',
        targetId: created.id,
        outcome: 'allowed',
        metadata: { campaignId: camp.id, launchClass: created.launchClass },
      });
      return toLaunchItemView(created);
    }

    const changed =
      existing.launchClass !== input.params.launchClass ||
      (input.params.meetingSummary !== undefined &&
        existing.meetingSummary !== input.params.meetingSummary) ||
      JSON.stringify(existing.materialsStatusJson ?? {}) !==
        JSON.stringify(input.params.materialsStatus);

    const nextPlanRev = changed ? existing.planRevision + 1 : existing.planRevision;

    const [updated] = await tx
      .update(governanceLaunchItems)
      .set({
        launchClass: input.params.launchClass,
        title: input.params.title ?? existing.title,
        planRevision: nextPlanRev,
        materialsStatusJson: input.params.materialsStatus,
        meetingSummary:
          input.params.meetingSummary === undefined
            ? existing.meetingSummary
            : input.params.meetingSummary,
        evidenceSnapshotJson: input.params.evidenceSnapshot,
        updatedAt: now,
      })
      .where(eq(governanceLaunchItems.id, existing.id))
      .returning();

    // If classification/materials/meeting changed, supersede stale pending decisions for this campaign.
    if (changed) {
      await tx
        .update(governanceDecisions)
        .set({ status: 'superseded', updatedAt: now })
        .where(
          and(
            eq(governanceDecisions.enterpriseId, input.enterpriseId),
            eq(governanceDecisions.targetType, 'campaign_publish'),
            eq(governanceDecisions.targetId, camp.id),
            eq(governanceDecisions.status, 'pending'),
          ),
        );
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'launch_item.updated',
      targetType: 'governance_launch_item',
      targetId: existing.id,
      outcome: 'allowed',
      metadata: {
        campaignId: camp.id,
        launchClass: input.params.launchClass,
        planRevision: nextPlanRev,
        supersededPending: changed,
      },
    });

    return toLaunchItemView(updated!);
  });
}

export async function ensureCampaignPublishDecision(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    campaignRevision: number;
    campaignTitle: string;
    requirementKey: string;
    requiredApproverRole: PolicyApproverRole;
    matchedRuleRefs: MatchedRuleRef[];
    reason: string;
    proposal: string;
    waitingImpact: string;
    createdByUserId: string;
  },
): Promise<GovernanceDecisionView> {
  // Always run in its own committed transaction so a blocked publish transaction
  // never rolls back the persisted decisionId returned to the client.
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(governanceDecisions)
      .where(
        and(
          eq(governanceDecisions.enterpriseId, input.enterpriseId),
          eq(governanceDecisions.targetType, 'campaign_publish'),
          eq(governanceDecisions.targetId, input.campaignId),
          eq(governanceDecisions.targetRevision, input.campaignRevision),
          eq(governanceDecisions.action, 'campaign_publish'),
          eq(governanceDecisions.requirementKey, input.requirementKey),
        ),
      )
      .limit(1);

    if (existing) {
      return toDecisionView(existing);
    }

    // Supersede any stale pending decisions for older revisions of the same campaign.
    await tx
      .update(governanceDecisions)
      .set({ status: 'superseded', updatedAt: new Date() })
      .where(
        and(
          eq(governanceDecisions.enterpriseId, input.enterpriseId),
          eq(governanceDecisions.targetType, 'campaign_publish'),
          eq(governanceDecisions.targetId, input.campaignId),
          eq(governanceDecisions.status, 'pending'),
        ),
      );

    const [created] = await tx
      .insert(governanceDecisions)
      .values({
        enterpriseId: input.enterpriseId,
        targetType: 'campaign_publish',
        targetId: input.campaignId,
        targetRevision: input.campaignRevision,
        action: 'campaign_publish',
        requirementKey: input.requirementKey,
        subject: `${input.campaignTitle} · 正式发布`,
        question: `批准「${input.campaignTitle}」V${input.campaignRevision} 正式发布吗？`,
        reason: input.reason,
        proposal: input.proposal,
        waitingImpact: input.waitingImpact,
        matchedRuleRefsJson: input.matchedRuleRefs,
        requiredApproverRole: input.requiredApproverRole,
        status: 'pending',
        createdByUserId: input.createdByUserId,
      })
      .returning();

    if (!created) {
      throw new DomainError('PERMANENT_FAILURE', '创建待审批决策失败', {
        operation: 'decisions.ensure',
      });
    }
    return toDecisionView(created);
  });
}

export async function listGovernanceDecisions(
  db: AppDatabase,
  enterpriseId: string,
  options?: { status?: GovernanceDecisionStatus; limit?: number },
): Promise<{
  decisions: GovernanceDecisionView[];
  launchItems: GovernanceLaunchItemView[];
}> {
  const conditions = [eq(governanceDecisions.enterpriseId, enterpriseId)];
  if (options?.status) {
    conditions.push(eq(governanceDecisions.status, options.status));
  }
  const [decisionRows, launchRows] = await Promise.all([
    db
      .select()
      .from(governanceDecisions)
      .where(and(...conditions))
      .orderBy(desc(governanceDecisions.createdAt))
      .limit(options?.limit ?? 60),
    db
      .select()
      .from(governanceLaunchItems)
      .where(eq(governanceLaunchItems.enterpriseId, enterpriseId))
      .orderBy(desc(governanceLaunchItems.updatedAt))
      .limit(60),
  ]);

  const userIds = [
    ...new Set(
      decisionRows
        .map((d) => d.decidedByUserId)
        .filter((id): id is string => typeof id === 'string'),
    ),
  ];
  const userMap = new Map<string, string>();
  if (userIds.length > 0) {
    const userRows = await db
      .select({ id: users.id, displayName: users.displayName })
      .from(users)
      .where(inArray(users.id, userIds));
    for (const u of userRows) userMap.set(u.id, u.displayName);
  }

  return {
    decisions: decisionRows.map((row) =>
      toDecisionView(row, row.decidedByUserId ? userMap.get(row.decidedByUserId) ?? null : null),
    ),
    launchItems: launchRows.map(toLaunchItemView),
  };
}

export async function resolveGovernanceDecision(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    decisionId: string;
    callerUserId: string;
    callerRole: string;
    decision: 'approved' | 'rejected';
    expectedRevision: number;
    requestId: string;
    note?: string;
    now?: Date;
  },
): Promise<{
  decision: GovernanceDecisionView;
  idempotent: boolean;
}> {
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    // Lock target decision row to serialize concurrent approve/reject attempts.
    const lockedRes = await tx.execute(
      sql`SELECT * FROM governance_decisions WHERE id = ${input.decisionId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const rawRow = lockedRes.rows[0] as { id: string } | undefined;
    if (!rawRow) {
      throw new DomainError('NOT_FOUND', '决策事项不存在或不属于当前企业', {
        operation: 'decisions.resolve',
      });
    }

    const [current] = await tx
      .select()
      .from(governanceDecisions)
      .where(eq(governanceDecisions.id, input.decisionId))
      .limit(1);
    if (!current) {
      throw new DomainError('NOT_FOUND', '决策事项不存在', { operation: 'decisions.resolve' });
    }

    // Check role authorization against the rule's required approver role.
    const allowed =
      input.callerRole === 'owner' ||
      (current.requiredApproverRole === 'admin' && input.callerRole === 'admin');
    if (!allowed) {
      throw new DomainError(
        'FORBIDDEN',
        `本项决策需由 ${current.requiredApproverRole === 'owner' ? '企业主（Owner）' : '管理员（Admin）'} 裁决`,
        { operation: 'decisions.resolve' },
      );
    }

    // Idempotent replay with same requestId.
    if (current.status !== 'pending') {
      if (
        current.decisionRequestId === input.requestId &&
        current.status === input.decision
      ) {
        return { decision: toDecisionView(current), idempotent: true };
      }
      throw new DomainError(
        'CONFLICT',
        `该决策已处于「${current.status}」状态，无法重复或覆盖裁决`,
        {
          operation: 'decisions.resolve',
          details: { status: current.status, decidedAt: current.decidedAt },
        },
      );
    }

    // Verify expected revision against decision and live campaign revision.
    if (current.targetRevision !== input.expectedRevision) {
      throw new DomainError(
        'CONFLICT',
        `决策版本不匹配（当前需要 V${current.targetRevision}，提交为 V${input.expectedRevision}），请刷新后重试`,
        {
          operation: 'decisions.resolve',
          details: { currentRevision: current.targetRevision },
        },
      );
    }

    if (current.targetType === 'campaign_publish') {
      const [camp] = await tx
        .select({ revisionNo: campaigns.revisionNo })
        .from(campaigns)
        .where(
          and(
            eq(campaigns.id, current.targetId),
            eq(campaigns.enterpriseId, input.enterpriseId),
          ),
        )
        .limit(1);
      if (!camp) {
        throw new DomainError('NOT_FOUND', '关联的推广活动已不存在', {
          operation: 'decisions.resolve',
        });
      }
      if (camp.revisionNo !== current.targetRevision) {
        await tx
          .update(governanceDecisions)
          .set({ status: 'superseded', updatedAt: now })
          .where(eq(governanceDecisions.id, current.id));
        throw new DomainError(
          'CONFLICT',
          `推广活动已修订为 V${camp.revisionNo}，旧版 V${current.targetRevision} 审批已自动作废，请重新送审`,
          {
            operation: 'decisions.resolve',
            details: { latestRevision: camp.revisionNo, staleRevision: current.targetRevision },
          },
        );
      }
    }

    // Atomic conditional update guarded by status='pending'.
    const [updated] = await tx
      .update(governanceDecisions)
      .set({
        status: input.decision,
        decidedByUserId: input.callerUserId,
        decidedAt: now,
        decisionNote: input.note?.trim() || null,
        decisionRequestId: input.requestId,
        updatedAt: now,
      })
      .where(
        and(
          eq(governanceDecisions.id, current.id),
          eq(governanceDecisions.enterpriseId, input.enterpriseId),
          eq(governanceDecisions.status, 'pending'),
        ),
      )
      .returning();

    if (!updated) {
      throw new DomainError('CONFLICT', '该决策已被他人处理，请刷新查看最新结果', {
        operation: 'decisions.resolve',
      });
    }

    // Recording verdict only — NEVER triggers publish directly (Jeff §16).
    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.callerUserId,
      action: `governance_decision.${input.decision}`,
      targetType: 'governance_decision',
      targetId: updated.id,
      outcome: 'allowed',
      reason: input.note?.trim() || null,
      metadata: {
        targetType: updated.targetType,
        targetId: updated.targetId,
        targetRevision: updated.targetRevision,
        requirementKey: updated.requirementKey,
        requestId: input.requestId,
      },
    });

    return { decision: toDecisionView(updated), idempotent: false };
  });
}
