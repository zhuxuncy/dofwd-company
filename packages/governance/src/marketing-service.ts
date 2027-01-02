import {
  DomainError,
  extractExternalPostIdFromUrl,
  resolveEffectivePermissions,
  validatePublishUrl,
  visualStoryboardSchema,
  type ActorKind,
  type CampaignStatus,
  type ChannelAdapterMode,
  type ConversionEventKind,
  type CreativeArchetype,
  type CreationStage,
  type ReviewDecision,
  type VisualStoryboardSpec,
} from '@dofwd-company/contracts';
import {
  actors,
  campaignAssets,
  campaignConversions,
  campaignCtaClicks,
  campaigns,
  channelActions,
  controlStops,
  enterpriseMemberships,
  enterpriseProductProfiles,
  enterprises,
  evidenceItems,
  governanceDecisions,
  governanceLaunchItems,
  governancePolicyRules,
  ledgerEntries,
  modelRequests,
  projects,
  reviewOpinionRequests,
  reviewVerdicts,
  roleBindings,
  users,
  workflowTasks,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { evaluateCampaignAssignmentInput } from './assignment-rules.js';
import {
  checkDutyAuthority,
  isScopeStopped,
  scopeContains,
  type RuleActor,
  type RuleBinding,
  type RuleStop,
} from './control-rules.js';
import { appendAuditLog } from './control-service.js';
import { computeCampaignCopySha256 } from './capability-service.js';
import { ensureCampaignPublishDecision } from './decision-service.js';
import { maskRevokedCitations } from './evidence-rules.js';
import { evaluatePolicies } from './policy-rules.js';
import { getAvailableApproverRolesInTx, toEvaluableRule } from './policy-service.js';
import { validateLeaseOwnership } from './task-rules.js';
import {
  computeCopyHash,
  evaluatePublishEligibility,
  evaluateReviewSubmission,
  evaluateRevisionSubstantiveness,
} from './marketing-rules.js';
import { evaluatePublishGuardrails } from './publish-guard-rules.js';
import { reserveBudgetInTx } from './quota-service.js';

function toRuleActor(row: typeof actors.$inferSelect): RuleActor {
  return {
    id: row.id,
    kind: row.kind as ActorKind,
    subjectCode: row.subjectCode,
    displayName: row.displayName,
    principalKey: row.principalKey,
    relatedActorIds: row.relatedActorIds ?? [],
    roles: row.roles ?? [],
    capabilities: row.capabilities ?? [],
    rights: row.rights ?? [],
    active: row.active,
  };
}

function toRuleBinding(row: typeof roleBindings.$inferSelect): RuleBinding {
  return {
    id: row.id,
    actorId: row.actorId,
    roleCode: row.roleCode,
    dutyKey: row.dutyKey,
    dutyVersion: row.dutyVersion,
    relation: row.relation as RuleBinding['relation'],
    projectScope: row.projectScope,
    purpose: row.purpose,
    status: row.status as RuleBinding['status'],
    effectiveFrom: row.effectiveFrom,
    effectiveUntil: row.effectiveUntil,
  };
}

function toRuleStop(row: typeof controlStops.$inferSelect): RuleStop {
  return {
    id: row.id,
    projectScope: row.projectScope,
    mode: row.mode as RuleStop['mode'],
    reason: row.reason,
    active: row.active,
  };
}

export type CampaignListScope =
  | 'all'
  | 'assigned_to_me'
  | 'review_by_me'
  | 'assigned_by_me'
  | 'needs_reassign';

async function validateCampaignAssignmentsInTx(
  tx: Parameters<Parameters<AppDatabase['transaction']>[0]>[0],
  input: {
    enterpriseId: string;
    assigneeUserId?: string | null;
    reviewerUserId?: string | null;
    operation: string;
  },
) {
  const candidateIds = [input.assigneeUserId, input.reviewerUserId].filter(
    (id): id is string => Boolean(id),
  );
  if (candidateIds.length === 0) return;

  const uniqueIds = [...new Set(candidateIds)];
  const [[ent], [memberCountRow], memberRows] = await Promise.all([
    tx
      .select({ dualReviewEnabled: enterprises.dualReviewEnabled })
      .from(enterprises)
      .where(eq(enterprises.id, input.enterpriseId)),
    tx
      .select({ total: count() })
      .from(enterpriseMemberships)
      .where(eq(enterpriseMemberships.enterpriseId, input.enterpriseId)),
    tx
      .select({
        userId: enterpriseMemberships.userId,
        role: enterpriseMemberships.role,
        permissionsJson: enterpriseMemberships.permissionsJson,
      })
      .from(enterpriseMemberships)
      .where(
        and(
          eq(enterpriseMemberships.enterpriseId, input.enterpriseId),
          inArray(enterpriseMemberships.userId, uniqueIds),
        ),
      ),
  ]);

  const byUser = new Map(
    memberRows.map((row) => [
      row.userId,
      {
        userId: row.userId,
        role: row.role,
        permissions: resolveEffectivePermissions(row.role, row.permissionsJson),
      },
    ]),
  );

  const check = evaluateCampaignAssignmentInput({
    assigneeUserId: input.assigneeUserId,
    reviewerUserId: input.reviewerUserId,
    assignee: input.assigneeUserId ? (byUser.get(input.assigneeUserId) ?? null) : null,
    reviewer: input.reviewerUserId ? (byUser.get(input.reviewerUserId) ?? null) : null,
    dualReviewEnabled: Boolean(ent?.dualReviewEnabled),
    formalMemberCount: Number(memberCountRow?.total ?? 0),
  });
  if (!check.ok) {
    throw new DomainError(check.code, check.message, { operation: input.operation });
  }
}

export async function listEnterpriseCampaigns(
  db: AppDatabase,
  enterpriseId: string,
  filter?: { scope?: CampaignListScope; viewerUserId?: string; includeArchived?: boolean },
) {
  const conditions = [eq(campaigns.enterpriseId, enterpriseId)];
  if (!filter?.includeArchived) {
    conditions.push(isNull(campaigns.archivedAt));
  }
  let campaignRows = await db
    .select()
    .from(campaigns)
    .where(and(...conditions))
    .orderBy(desc(campaigns.createdAt));

  if (campaignRows.length === 0) return [];

  const scope = filter?.scope ?? 'all';
  if (scope === 'assigned_to_me' && filter?.viewerUserId) {
    campaignRows = campaignRows.filter((c) => c.assigneeUserId === filter.viewerUserId);
  } else if (scope === 'review_by_me' && filter?.viewerUserId) {
    campaignRows = campaignRows.filter((c) => c.reviewerUserId === filter.viewerUserId);
  } else if (scope === 'assigned_by_me' && filter?.viewerUserId) {
    campaignRows = campaignRows.filter(
      (c) =>
        c.createdByUserId === filter.viewerUserId &&
        ((c.assigneeUserId !== null && c.assigneeUserId !== filter.viewerUserId) ||
          c.reviewerUserId !== null),
    );
  } else if (scope === 'needs_reassign') {
    campaignRows = campaignRows.filter((c) => Boolean(c.assignmentAlert));
  }

  if (campaignRows.length === 0) return [];
  const campaignIds = campaignRows.map((c) => c.id);
  const userIds = [
    ...new Set(
      campaignRows
        .flatMap((c) => [c.assigneeUserId, c.reviewerUserId])
        .filter((id): id is string => Boolean(id)),
    ),
  ];

  const [verdictRows, actionRows, conversionAggs, clickAggs, assetRows, revokedEvidenceRows, userRows] = await Promise.all([
    db
      .select()
      .from(reviewVerdicts)
      .where(and(eq(reviewVerdicts.enterpriseId, enterpriseId), inArray(reviewVerdicts.campaignId, campaignIds)))
      .orderBy(desc(reviewVerdicts.createdAt)),
    db
      .select()
      .from(channelActions)
      .where(and(eq(channelActions.enterpriseId, enterpriseId), inArray(channelActions.campaignId, campaignIds)))
      .orderBy(desc(channelActions.createdAt)),
    db
      .select({
        campaignId: campaignConversions.campaignId,
        total: sql<number>`count(*)`,
      })
      .from(campaignConversions)
      .where(and(eq(campaignConversions.enterpriseId, enterpriseId), inArray(campaignConversions.campaignId, campaignIds)))
      .groupBy(campaignConversions.campaignId),
    db
      .select({
        campaignId: campaignCtaClicks.campaignId,
        total: sql<number>`count(*)`,
      })
      .from(campaignCtaClicks)
      .where(and(eq(campaignCtaClicks.enterpriseId, enterpriseId), inArray(campaignCtaClicks.campaignId, campaignIds)))
      .groupBy(campaignCtaClicks.campaignId),
    db
      .select({
        id: campaignAssets.id,
        campaignId: campaignAssets.campaignId,
        kind: campaignAssets.kind,
        model: campaignAssets.model,
        prompt: campaignAssets.prompt,
        aspectRatio: campaignAssets.aspectRatio,
        mimeType: campaignAssets.mimeType,
        sizeBytes: campaignAssets.sizeBytes,
        isCover: campaignAssets.isCover,
        createdAt: campaignAssets.createdAt,
      })
      .from(campaignAssets)
      .where(and(eq(campaignAssets.enterpriseId, enterpriseId), inArray(campaignAssets.campaignId, campaignIds)))
      .orderBy(desc(campaignAssets.isCover), desc(campaignAssets.createdAt)),
    db
      .select({ id: evidenceItems.id, code: evidenceItems.code })
      .from(evidenceItems)
      .where(and(eq(evidenceItems.enterpriseId, enterpriseId), eq(evidenceItems.status, 'revoked'))),
    userIds.length > 0
      ? db
          .select({ id: users.id, displayName: users.displayName })
          .from(users)
          .where(inArray(users.id, userIds))
      : Promise.resolve([] as Array<{ id: string; displayName: string }>),
  ]);

  const userNameById = new Map(userRows.map((u) => [u.id, u.displayName]));

  const revokedById = new Map(revokedEvidenceRows.map((e) => [e.id, e.code]));
  const verdictsByCamp = new Map<string, (typeof reviewVerdicts.$inferSelect)[]>();
  for (const v of verdictRows) {
    const arr = verdictsByCamp.get(v.campaignId) ?? [];
    arr.push(v);
    verdictsByCamp.set(v.campaignId, arr);
  }
  const actionsByCamp = new Map<string, (typeof channelActions.$inferSelect)[]>();
  for (const a of actionRows) {
    const arr = actionsByCamp.get(a.campaignId) ?? [];
    arr.push(a);
    actionsByCamp.set(a.campaignId, arr);
  }
  const assetsByCamp = new Map<string, Array<(typeof assetRows)[number] & { url: string }>>();
  for (const asset of assetRows) {
    const arr = assetsByCamp.get(asset.campaignId) ?? [];
    arr.push({
      ...asset,
      url: `/api/enterprises/${enterpriseId}/campaigns/${asset.campaignId}/assets/${asset.id}`,
    });
    assetsByCamp.set(asset.campaignId, arr);
  }
  const conversionsByCamp = new Map(conversionAggs.map((c) => [c.campaignId, Number(c.total)]));
  const clicksByCamp = new Map(clickAggs.map((c) => [c.campaignId, Number(c.total)]));

  return campaignRows.map((c) => {
    const revokedCodes = c.citedEvidenceIds
      .map((id) => revokedById.get(id))
      .filter((code): code is string => Boolean(code));
    const hasRevoked = revokedCodes.length > 0;
    const campAssets = assetsByCamp.get(c.id) ?? [];
    const cover = campAssets.find((a) => a.isCover) ?? campAssets[0] ?? null;
    return {
      ...c,
      revokedEvidenceCodes: revokedCodes,
      maskedHeadline: hasRevoked && c.copyHeadline ? maskRevokedCitations(c.copyHeadline, revokedCodes) : c.copyHeadline,
      maskedBody: hasRevoked && c.copyBody ? maskRevokedCitations(c.copyBody, revokedCodes) : c.copyBody,
      conversionCount: conversionsByCamp.get(c.id) ?? 0,
      ctaClickCount: clicksByCamp.get(c.id) ?? 0,
      assets: campAssets,
      coverAssetId: cover?.id ?? null,
      coverImageUrl: cover?.url ?? null,
      assigneeName: c.assigneeUserId ? (userNameById.get(c.assigneeUserId) ?? null) : null,
      reviewerName: c.reviewerUserId ? (userNameById.get(c.reviewerUserId) ?? null) : null,
      verdicts: verdictsByCamp.get(c.id) ?? [],
      actions: actionsByCamp.get(c.id) ?? [],
    };
  });
}

export async function createCampaign(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    projectCode: string;
    slug: string;
    title: string;
    channel: string;
    adapterMode: ChannelAdapterMode;
    contentFormat?: string;
    destinationUrl?: string;
    targetAudience: string;
    brief: string;
    citedEvidenceIds: string[];
    selectedSkillKeys?: string[] | null;
    assigneeUserId?: string | null;
    reviewerUserId?: string | null;
    budgetUnits: number;
  },
) {
  return db.transaction(async (tx) => {
    const [project] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.enterpriseId, input.enterpriseId), eq(projects.code, input.projectCode)));
    if (!project) {
      throw new DomainError('NOT_FOUND', `项目 ${input.projectCode} 不存在`, {
        operation: 'campaign.create',
        field: 'projectCode',
      });
    }

    const [dup] = await tx
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(and(eq(campaigns.enterpriseId, input.enterpriseId), eq(campaigns.slug, input.slug)));
    if (dup) {
      throw new DomainError('CONFLICT', `活动标识 ${input.slug} 已存在`, {
        operation: 'campaign.create',
        field: 'slug',
      });
    }

    const uniqueEvidenceIds = [...new Set(input.citedEvidenceIds)];
    let evidenceCodes: string[] = [];
    if (uniqueEvidenceIds.length > 0) {
      const evRows = await tx
        .select({ id: evidenceItems.id, code: evidenceItems.code, status: evidenceItems.status })
        .from(evidenceItems)
        .where(and(eq(evidenceItems.enterpriseId, input.enterpriseId), inArray(evidenceItems.id, uniqueEvidenceIds)));
      if (evRows.length !== uniqueEvidenceIds.length) {
        throw new DomainError('NOT_FOUND', '存在无效或跨企业的证据引用', {
          operation: 'campaign.create',
          field: 'citedEvidenceIds',
        });
      }
      const nonActive = evRows.find((e) => e.status !== 'active');
      if (nonActive) {
        const statusReason =
          nonActive.status === 'pending_source'
            ? '处于「待补证」状态，补齐来源并转正为有效证据前禁止对外引用'
            : nonActive.status === 'example_level'
              ? '属于「示例级」条目，仅作展示示例，禁止作为对外主张依据引用'
              : '已撤回，禁止新建引用';
        throw new DomainError('CONFLICT', `证据 ${nonActive.code} ${statusReason}`, {
          operation: 'campaign.create',
          field: 'citedEvidenceIds',
        });
      }
      evidenceCodes = [...new Set(evRows.map((e) => e.code))];
    }

    await validateCampaignAssignmentsInTx(tx, {
      enterpriseId: input.enterpriseId,
      assigneeUserId: input.assigneeUserId ?? null,
      reviewerUserId: input.reviewerUserId ?? null,
      operation: 'campaign.create',
    });

    const [created] = await tx
      .insert(campaigns)
      .values({
        enterpriseId: input.enterpriseId,
        projectCode: input.projectCode,
        slug: input.slug,
        title: input.title,
        channel: input.channel,
        adapterMode: input.adapterMode,
        contentFormat: input.contentFormat ?? null,
        destinationUrl: input.destinationUrl || null,
        targetAudience: input.targetAudience,
        brief: input.brief,
        citedEvidenceIds: uniqueEvidenceIds,
        citedEvidenceCodes: evidenceCodes,
        ...(input.selectedSkillKeys !== undefined ? { selectedSkillKeys: input.selectedSkillKeys } : {}),
        assigneeUserId: input.assigneeUserId ?? null,
        reviewerUserId: input.reviewerUserId ?? null,
        budgetUnits: input.budgetUnits,
        status: 'draft',
        createdByUserId: input.userId,
      })
      .returning();
    if (!created) throw new DomainError('PERMANENT_FAILURE', '创建推广活动失败', { operation: 'campaign.create' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'campaign.created',
      targetType: 'campaign',
      targetId: created.id,
      outcome: 'allowed',
      metadata: {
        slug: created.slug,
        projectCode: created.projectCode,
        adapterMode: created.adapterMode,
        assigneeUserId: created.assigneeUserId,
        reviewerUserId: created.reviewerUserId,
      },
    });

    return created;
  });
}

export async function updateCampaignAssignment(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    actorUserId: string;
    assigneeUserId?: string | null;
    reviewerUserId?: string | null;
  },
) {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
    if (!existing) {
      throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.assignment.update' });
    }

    const nextAssignee =
      input.assigneeUserId !== undefined ? input.assigneeUserId : existing.assigneeUserId;
    const nextReviewer =
      input.reviewerUserId !== undefined ? input.reviewerUserId : existing.reviewerUserId;

    await validateCampaignAssignmentsInTx(tx, {
      enterpriseId: input.enterpriseId,
      assigneeUserId: nextAssignee,
      reviewerUserId: nextReviewer,
      operation: 'campaign.assignment.update',
    });

    const [updated] = await tx
      .update(campaigns)
      .set({
        assigneeUserId: nextAssignee,
        reviewerUserId: nextReviewer,
        assignmentAlert: null,
        updatedAt: new Date(),
      })
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.actorUserId,
      action: 'campaign.assignment_updated',
      targetType: 'campaign',
      targetId: input.campaignId,
      outcome: 'allowed',
      metadata: {
        previousAssigneeUserId: existing.assigneeUserId,
        previousReviewerUserId: existing.reviewerUserId,
        assigneeUserId: nextAssignee,
        reviewerUserId: nextReviewer,
      },
    });

    return updated!;
  });
}

export async function commitFencedCampaignPipelineOutputs(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    taskId: string;
    leaseOwner: string;
    generation: number;
    campaignId: string;
    positioningJson: Record<string, unknown>;
    deliverablesJson?: Record<string, unknown> | null;
    executionTraceJson?: Record<string, unknown> | null;
    selectedSkillKeys?: string[] | null;
    copyHeadline: string;
    copyBody: string;
    growthNotes: string;
    authorActorIds: string[];
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    // 1. Lock task row & verify lease ownership/generation BEFORE mutating any campaign field.
    const lockedTaskRes = await tx.execute(
      sql`SELECT id, status, generation, attempt_count, max_attempts, lease_owner, lease_expires_at FROM workflow_tasks WHERE id = ${input.taskId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const taskRow = lockedTaskRes.rows[0] as
      | {
          id: string;
          status: string;
          generation: number;
          attempt_count: number;
          max_attempts: number;
          lease_owner: string | null;
          lease_expires_at: Date | string | null;
        }
      | undefined;
    if (!taskRow) {
      throw new DomainError('NOT_FOUND', '任务不存在', { operation: 'campaign.fenced_commit' });
    }
    const leaseCheck = validateLeaseOwnership(
      {
        status: taskRow.status as 'queued' | 'leased' | 'succeeded' | 'dead_letter' | 'cancelled',
        generation: Number(taskRow.generation),
        attemptCount: Number(taskRow.attempt_count),
        maxAttempts: Number(taskRow.max_attempts),
        leaseOwner: taskRow.lease_owner,
        leaseExpiresAt: taskRow.lease_expires_at ? new Date(taskRow.lease_expires_at) : null,
      },
      input.leaseOwner,
      input.generation,
      now,
    );
    if (!leaseCheck.ok) {
      throw new DomainError('CONFLICT', leaseCheck.reason ?? '任务租约失效，拒绝写回过期产物', {
        operation: 'campaign.fenced_commit',
      });
    }

    // 2. Lock campaign row & block write-back if suspended (e.g. concurrent evidence revocation) or archived.
    const lockedCampRes = await tx.execute(
      sql`SELECT id, project_code, status, archived_at FROM campaigns WHERE id = ${input.campaignId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const campRow = lockedCampRes.rows[0] as
      | { id: string; project_code: string; status: string; archived_at: Date | string | null }
      | undefined;
    if (!campRow) {
      throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.fenced_commit' });
    }
    if (campRow.archived_at) {
      throw new DomainError('CONFLICT', '活动已归档，拒绝写回产物', { operation: 'campaign.fenced_commit' });
    }
    if (campRow.status === 'suspended') {
      throw new DomainError('CONFLICT', '活动已因撤证或治理动作挂起，拒绝写回过期产物', {
        operation: 'campaign.fenced_commit',
      });
    }

    // 3. Re-verify no active emergency stop covers this project.
    const activeStops = await tx
      .select({ id: controlStops.id, projectScope: controlStops.projectScope, reason: controlStops.reason })
      .from(controlStops)
      .where(
        and(
          eq(controlStops.enterpriseId, input.enterpriseId),
          eq(controlStops.active, true),
          inArray(controlStops.projectScope, ['*', campRow.project_code]),
        ),
      );
    if (activeStops.length > 0) {
      throw new DomainError(
        'EMERGENCY_STOPPED',
        `当前范围处于紧急停派状态（${activeStops[0]!.reason}），拒绝提交产物`,
        { operation: 'campaign.fenced_commit' },
      );
    }

    // 4. Atomically update campaign outputs AND complete task lease in the same transaction.
    const [updatedCampaign] = await tx
      .update(campaigns)
      .set({
        positioningJson: input.positioningJson,
        ...(input.deliverablesJson !== undefined ? { deliverablesJson: input.deliverablesJson } : {}),
        ...(input.executionTraceJson !== undefined ? { executionTraceJson: input.executionTraceJson } : {}),
        ...(input.selectedSkillKeys !== undefined ? { selectedSkillKeys: input.selectedSkillKeys } : {}),
        copyHeadline: input.copyHeadline,
        copyBody: input.copyBody,
        growthNotes: input.growthNotes,
        authorActorIds: [...new Set(input.authorActorIds)],
        status: 'in_review',
        updatedAt: now,
      })
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)))
      .returning();

    const [completedTask] = await tx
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

    if (!updatedCampaign || !completedTask) {
      throw new DomainError('PERMANENT_FAILURE', '原子写回活动与完结租约失败', {
        operation: 'campaign.fenced_commit',
      });
    }
    return { campaign: updatedCampaign, task: completedTask };
  });
}

export async function applyCampaignPipelineOutputs(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    positioningJson: Record<string, unknown>;
    deliverablesJson?: Record<string, unknown> | null;
    executionTraceJson?: Record<string, unknown> | null;
    selectedSkillKeys?: string[] | null;
    copyHeadline: string;
    copyBody: string;
    growthNotes: string;
    authorActorIds: string[];
  },
) {
  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(campaigns)
      .set({
        positioningJson: input.positioningJson,
        ...(input.deliverablesJson !== undefined ? { deliverablesJson: input.deliverablesJson } : {}),
        ...(input.executionTraceJson !== undefined ? { executionTraceJson: input.executionTraceJson } : {}),
        ...(input.selectedSkillKeys !== undefined ? { selectedSkillKeys: input.selectedSkillKeys } : {}),
        copyHeadline: input.copyHeadline,
        copyBody: input.copyBody,
        growthNotes: input.growthNotes,
        authorActorIds: [...new Set(input.authorActorIds)],
        status: 'in_review',
        updatedAt: new Date(),
      })
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)))
      .returning();
    if (!updated) throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.apply_outputs' });
    return updated;
  });
}

/**
 * Idempotently suspends any campaign referencing a revoked evidence item,
 * covering BOTH direct citations (`citedEvidenceIds`/`citedEvidenceCodes`) AND
 * indirect dependencies (`positioningJson`, `copyBody`, or `review_verdicts.rationale`).
 * Unrelated independent drafts remain untouched (P1-28).
 */
export async function suspendCampaignsByRevokedEvidence(
  db: AppDatabase,
  enterpriseId: string,
  evidenceItemId: string,
  evidenceCode: string,
): Promise<string[]> {
  return db.transaction(async (tx) => {
    const [rows, verdictRows] = await Promise.all([
      tx
        .select({
          id: campaigns.id,
          status: campaigns.status,
          citedEvidenceIds: campaigns.citedEvidenceIds,
          citedEvidenceCodes: campaigns.citedEvidenceCodes,
          positioningJson: campaigns.positioningJson,
          copyBody: campaigns.copyBody,
        })
        .from(campaigns)
        .where(eq(campaigns.enterpriseId, enterpriseId)),
      tx
        .select({
          campaignId: reviewVerdicts.campaignId,
          rationale: reviewVerdicts.rationale,
        })
        .from(reviewVerdicts)
        .where(eq(reviewVerdicts.enterpriseId, enterpriseId)),
    ]);

    const normalizedCode = evidenceCode.trim();
    const mentionsEvidence = (text: string | null | undefined): boolean => {
      if (!text) return false;
      if (text.includes(evidenceItemId)) return true;
      if (!normalizedCode) return false;
      const escaped = normalizedCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`).test(text);
    };

    const indirectByVerdict = new Set<string>();
    for (const v of verdictRows) {
      if (mentionsEvidence(v.rationale)) {
        indirectByVerdict.add(v.campaignId);
      }
    }

    const directIds: string[] = [];
    const indirectIds: string[] = [];
    const affected = rows.filter((c) => {
      if (c.status === 'suspended_evidence_revoked') return false;
      const isDirect =
        c.citedEvidenceIds.includes(evidenceItemId) ||
        c.citedEvidenceCodes.includes(evidenceCode);
      if (isDirect) {
        directIds.push(c.id);
        return true;
      }
      const posText = c.positioningJson ? JSON.stringify(c.positioningJson) : '';
      const isIndirect =
        mentionsEvidence(posText) ||
        mentionsEvidence(c.copyBody) ||
        indirectByVerdict.has(c.id);
      if (isIndirect) {
        indirectIds.push(c.id);
        return true;
      }
      return false;
    });
    if (affected.length === 0) return [];

    const now = new Date();
    const affectedIds = affected.map((c) => c.id);
    await tx
      .update(campaigns)
      .set({ status: 'suspended_evidence_revoked', updatedAt: now })
      .where(and(eq(campaigns.enterpriseId, enterpriseId), inArray(campaigns.id, affectedIds)));

    await appendAuditLog(tx, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'system',
      actorId: 'evidence-cascade',
      action: 'campaign.suspended_evidence_revoked',
      targetType: 'evidence_item',
      targetId: evidenceItemId,
      outcome: 'allowed',
      reason: `引用证据 ${evidenceCode} 已撤回`,
      metadata: {
        suspendedCampaignIds: affectedIds,
        directCampaignIds: directIds,
        indirectCampaignIds: indirectIds,
        evidenceCode,
      },
    });

    return affectedIds;
  });
}

export async function submitCampaignRevision(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    userId: string;
    headline: string;
    body: string;
    citedEvidenceIds?: string[];
    deliverablesJson?: Record<string, unknown>;
    appendTraceStep?: Record<string, unknown>;
    summary?: string;
  },
) {
  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, revision_no, last_rejected_copy_hash, cited_evidence_ids, cited_evidence_codes, veto_active, execution_trace_json FROM campaigns WHERE id = ${input.campaignId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const existing = locked.rows[0] as
      | {
          id: string;
          revision_no: number;
          last_rejected_copy_hash: string | null;
          cited_evidence_ids: string[];
          cited_evidence_codes: string[];
          veto_active: boolean;
          execution_trace_json: { steps?: Record<string, unknown>[]; updatedAt?: string } | null;
        }
      | undefined;
    if (!existing) throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.revision' });

    const check = evaluateRevisionSubstantiveness({
      newHeadline: input.headline,
      newBody: input.body,
      lastRejectedCopyHash: existing.last_rejected_copy_hash,
    });
    if (!check.ok) {
      throw new DomainError('VALIDATION_ERROR', check.reason ?? '修订不符合实质修改要求', {
        operation: 'campaign.revision',
        field: 'body',
      });
    }

    let nextEvidenceIds = existing.cited_evidence_ids ?? [];
    let nextEvidenceCodes = existing.cited_evidence_codes ?? [];
    if (input.citedEvidenceIds !== undefined) {
      nextEvidenceIds = [...new Set(input.citedEvidenceIds)];
      if (nextEvidenceIds.length > 0) {
        const evRows = await tx
          .select({ id: evidenceItems.id, code: evidenceItems.code, status: evidenceItems.status })
          .from(evidenceItems)
          .where(and(eq(evidenceItems.enterpriseId, input.enterpriseId), inArray(evidenceItems.id, nextEvidenceIds)));
        if (evRows.length !== nextEvidenceIds.length) {
          throw new DomainError('NOT_FOUND', '修订中引用了无效证据', { operation: 'campaign.revision' });
        }
        const nonActive = evRows.find((e) => e.status !== 'active');
        if (nonActive) {
          const statusReason =
            nonActive.status === 'pending_source'
              ? '处于「待补证」状态，禁止对外引用'
              : nonActive.status === 'example_level'
                ? '属于「示例级」条目，禁止作为对外主张依据引用'
                : '已撤回，请先移除';
          throw new DomainError('CONFLICT', `证据 ${nonActive.code} ${statusReason}`, {
            operation: 'campaign.revision',
          });
        }
        nextEvidenceCodes = [...new Set(evRows.map((e) => e.code))];
      } else {
        nextEvidenceCodes = [];
      }
    }

    const nextRevisionNo = Number(existing.revision_no) + 1;
    const nextTraceJson = input.appendTraceStep
      ? {
          steps: [
            ...(Array.isArray(existing.execution_trace_json?.steps) ? existing.execution_trace_json.steps : []),
            input.appendTraceStep,
          ],
          updatedAt: new Date().toISOString(),
        }
      : undefined;
    // Keep veto_active intact until an independent human reviewer approves this new revision.
    const [updated] = await tx
      .update(campaigns)
      .set({
        copyHeadline: input.headline,
        copyBody: input.body,
        ...(input.deliverablesJson !== undefined ? { deliverablesJson: input.deliverablesJson } : {}),
        ...(nextTraceJson !== undefined ? { executionTraceJson: nextTraceJson } : {}),
        citedEvidenceIds: nextEvidenceIds,
        citedEvidenceCodes: nextEvidenceCodes,
        revisionNo: nextRevisionNo,
        status: 'in_review',
        updatedAt: new Date(),
      })
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)))
      .returning();
    if (!updated) throw new DomainError('PERMANENT_FAILURE', '提交修订失败', { operation: 'campaign.revision' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'campaign.revision_submitted',
      targetType: 'campaign',
      targetId: updated.id,
      outcome: 'allowed',
      reason: input.summary ?? null,
      metadata: { revisionNo: nextRevisionNo, vetoPreserved: existing.veto_active, copyHash: check.hash },
    });

    return updated;
  });
}

export async function evaluateCampaignGuardrails(
  db: AppDatabase,
  enterpriseId: string,
  campaignId: string,
) {
  const [[camp], [ent], assets] = await Promise.all([
    db
      .select({
        id: campaigns.id,
        slug: campaigns.slug,
        title: campaigns.title,
        channel: campaigns.channel,
        contentFormat: campaigns.contentFormat,
        destinationUrl: campaigns.destinationUrl,
        copyHeadline: campaigns.copyHeadline,
        copyBody: campaigns.copyBody,
        deliverablesJson: campaigns.deliverablesJson,
      })
      .from(campaigns)
      .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, enterpriseId))),
    db
      .select({ xhsOverseasModelGuardEnabled: enterprises.xhsOverseasModelGuardEnabled })
      .from(enterprises)
      .where(eq(enterprises.id, enterpriseId)),
    db
      .select({
        kind: campaignAssets.kind,
        aspectRatio: campaignAssets.aspectRatio,
        isCover: campaignAssets.isCover,
      })
      .from(campaignAssets)
      .where(and(eq(campaignAssets.enterpriseId, enterpriseId), eq(campaignAssets.campaignId, campaignId)))
      .orderBy(desc(campaignAssets.isCover), desc(campaignAssets.createdAt)),
  ]);

  if (!camp) {
    throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.guardrails' });
  }

  const imageAssets = assets.filter((a) => a.kind !== 'video_final' && a.kind !== 'video_subtitle');
  const cover = imageAssets.find((a) => a.isCover) ?? imageAssets[0] ?? null;
  const hasVideoAsset = assets.some((a) => a.kind === 'video_final');
  const rawDeliverables = (camp.deliverablesJson ?? {}) as { hashtags?: unknown };
  const hashtags = Array.isArray(rawDeliverables.hashtags)
    ? rawDeliverables.hashtags.filter((t): t is string => typeof t === 'string')
    : [];

  return evaluatePublishGuardrails({
    contentFormat: camp.contentFormat,
    channel: camp.channel,
    slug: camp.slug,
    title: camp.title,
    headline: camp.copyHeadline,
    body: camp.copyBody,
    hashtags,
    destinationUrl: camp.destinationUrl,
    coverAspectRatio: cover?.aspectRatio ?? null,
    hasVideoAsset,
    xhsOverseasModelGuardEnabled: Boolean(ent?.xhsOverseasModelGuardEnabled),
  });
}

export async function submitReviewVerdict(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    userId: string;
    reviewerActorId?: string;
    decision: ReviewDecision;
    rationale: string;
    overrideGuardrails?: boolean;
    overrideReason?: string;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT * FROM campaigns WHERE id = ${input.campaignId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const camp = locked.rows[0] as
      | {
          id: string;
          slug: string;
          title: string;
          channel: string;
          content_format: string | null;
          destination_url: string | null;
          deliverables_json: Record<string, unknown> | null;
          project_code: string;
          status: string;
          revision_no: number;
          author_actor_ids: string[];
          veto_active: boolean;
          last_rejected_revision_no: number;
          copy_headline: string | null;
          copy_body: string | null;
        }
      | undefined;
    if (!camp) throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.review' });

    const actorRows = await tx.select().from(actors).where(eq(actors.enterpriseId, input.enterpriseId));
    const bindingRows = await tx
      .select()
      .from(roleBindings)
      .where(and(eq(roleBindings.enterpriseId, input.enterpriseId), eq(roleBindings.status, 'active')));
    const stopRows = await tx
      .select()
      .from(controlStops)
      .where(and(eq(controlStops.enterpriseId, input.enterpriseId), eq(controlStops.active, true)));

    const ruleActors = actorRows.map(toRuleActor);
    const ruleBindings = bindingRows.map(toRuleBinding);
    const ruleStops = stopRows.map(toRuleStop);

    const stop = isScopeStopped(ruleStops, camp.project_code);
    if (stop) {
      throw new DomainError('EMERGENCY_STOPPED', `项目处于紧急停派状态：${stop.reason}`, {
        operation: 'campaign.review',
      });
    }

    let reviewerActor: RuleActor | undefined;
    if (input.reviewerActorId) {
      reviewerActor = ruleActors.find((a) => a.id === input.reviewerActorId && a.active);
      if (!reviewerActor) {
        throw new DomainError('NOT_FOUND', '指定的审查主体不存在或已停用', { operation: 'campaign.review' });
      }
      if (input.decision !== 'advisory_only') {
        const hasReviewBinding = ruleBindings.some(
          (b) =>
            b.actorId === reviewerActor!.id &&
            b.dutyKey === 'review' &&
            scopeContains(b.projectScope, camp.project_code) &&
            b.effectiveFrom.getTime() <= now.getTime() &&
            now.getTime() < b.effectiveUntil.getTime(),
        );
        if (!hasReviewBinding) {
          throw new DomainError('FORBIDDEN', `主体「${reviewerActor.displayName}」未持有当前项目的有效 review 任职`, {
            operation: 'campaign.review',
          });
        }
      }
    } else {
      const auth = checkDutyAuthority({
        projectCode: camp.project_code,
        dutyKey: 'review',
        relation: 'lead',
        now,
        bindings: ruleBindings,
        actors: ruleActors,
        stops: ruleStops,
      });
      if (!auth.ok) {
        throw new DomainError(auth.code === 'EMERGENCY_STOPPED' ? 'EMERGENCY_STOPPED' : 'CONFLICT', auth.message, {
          operation: 'campaign.review',
        });
      }
      reviewerActor = auth.actor;
    }

    const evalRes = evaluateReviewSubmission({
      reviewerActor,
      authorActorIds: camp.author_actor_ids ?? [],
      actors: ruleActors,
      decision: input.decision,
      vetoActive: Boolean(camp.veto_active),
      revisionNo: Number(camp.revision_no),
      lastRejectedRevisionNo: Number(camp.last_rejected_revision_no),
    });
    if (!evalRes.ok) {
      throw new DomainError(evalRes.code ?? 'CONFLICT', evalRes.reason ?? '审查提交被拒绝', {
        operation: 'campaign.review',
      });
    }

    let guardrailOverrideMeta: {
      guardrailOverride: boolean;
      overriddenRuleIds: string[];
      overrideReason: string | null;
    } = {
      guardrailOverride: false,
      overriddenRuleIds: [],
      overrideReason: null,
    };

    if (input.decision === 'approved') {
      const [[entGuard], assetRows] = await Promise.all([
        tx
          .select({ xhsOverseasModelGuardEnabled: enterprises.xhsOverseasModelGuardEnabled })
          .from(enterprises)
          .where(eq(enterprises.id, input.enterpriseId)),
        tx
          .select({
            kind: campaignAssets.kind,
            aspectRatio: campaignAssets.aspectRatio,
            isCover: campaignAssets.isCover,
          })
          .from(campaignAssets)
          .where(and(eq(campaignAssets.enterpriseId, input.enterpriseId), eq(campaignAssets.campaignId, camp.id)))
          .orderBy(desc(campaignAssets.isCover), desc(campaignAssets.createdAt)),
      ]);
      const imageAssets = assetRows.filter((a) => a.kind !== 'video_final' && a.kind !== 'video_subtitle');
      const cover = imageAssets.find((a) => a.isCover) ?? imageAssets[0] ?? null;
      const hasVideoAsset = assetRows.some((a) => a.kind === 'video_final');
      const rawHashtags = camp.deliverables_json?.hashtags;
      const hashtags = Array.isArray(rawHashtags)
        ? rawHashtags.filter((t): t is string => typeof t === 'string')
        : [];
      const guardReport = evaluatePublishGuardrails({
        contentFormat: camp.content_format,
        channel: camp.channel,
        slug: camp.slug,
        title: camp.title,
        headline: camp.copy_headline,
        body: camp.copy_body,
        hashtags,
        destinationUrl: camp.destination_url,
        coverAspectRatio: cover?.aspectRatio ?? null,
        hasVideoAsset,
        xhsOverseasModelGuardEnabled: Boolean(entGuard?.xhsOverseasModelGuardEnabled),
        now,
      });

      if (guardReport.blockingCount > 0) {
        const blockingIssues = guardReport.issues.filter((i) => i.severity === 'blocking');
        if (!input.overrideGuardrails) {
          throw new DomainError(
            'VALIDATION_ERROR',
            `存在 ${guardReport.blockingCount} 项发布阻断红线：${blockingIssues.map((i) => i.title).join('；')}。请修订后再审，或勾选「已知风险仍提交」并记录审计。`,
            {
              operation: 'campaign.review.guardrails',
              details: {
                blockingCount: guardReport.blockingCount,
                blockingRuleIds: blockingIssues.map((i) => i.id),
              },
            },
          );
        }
        guardrailOverrideMeta = {
          guardrailOverride: true,
          overriddenRuleIds: blockingIssues.map((i) => i.id),
          overrideReason: input.overrideReason?.trim() || input.rationale,
        };
      }
    }

    const [verdict] = await tx
      .insert(reviewVerdicts)
      .values({
        enterpriseId: input.enterpriseId,
        campaignId: camp.id,
        revisionNo: Number(camp.revision_no),
        reviewerActorId: reviewerActor.id,
        reviewerKind: reviewerActor.kind,
        decision: input.decision,
        rationale: input.rationale,
        preservesVeto: input.decision === 'rejected' || (input.decision === 'advisory_only' && Boolean(camp.veto_active)),
        createdByUserId: input.userId,
      })
      .returning();

    let updatedStatus = camp.status;
    let nextVetoActive = Boolean(camp.veto_active);
    if (input.decision === 'approved') {
      updatedStatus = 'approved';
      nextVetoActive = false;
      await tx
        .update(campaigns)
        .set({ status: 'approved', vetoActive: false, vetoReason: null, updatedAt: now })
        .where(eq(campaigns.id, camp.id));
    } else if (input.decision === 'rejected') {
      updatedStatus = 'revision_required';
      nextVetoActive = true;
      const hash = computeCopyHash(camp.copy_headline ?? '', camp.copy_body ?? '');
      await tx
        .update(campaigns)
        .set({
          status: 'revision_required',
          vetoActive: true,
          vetoReason: input.rationale,
          lastRejectedRevisionNo: Number(camp.revision_no),
          lastRejectedCopyHash: hash,
          updatedAt: now,
        })
        .where(eq(campaigns.id, camp.id));
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: `campaign.review_${input.decision}`,
      targetType: 'campaign',
      targetId: camp.id,
      outcome: 'allowed',
      reason: input.rationale,
      metadata: {
        reviewerActorId: reviewerActor.id,
        reviewerKind: reviewerActor.kind,
        revisionNo: Number(camp.revision_no),
        nextStatus: updatedStatus,
        vetoActive: nextVetoActive,
        ...guardrailOverrideMeta,
      },
    });

    return { verdict, status: updatedStatus, vetoActive: nextVetoActive };
  });
}

export async function publishCampaignAction(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    userId: string;
    executorActorId?: string;
    note?: string;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();

  const txOutcome = await db.transaction(async (tx) => {
    // Strict lock ordering shared with reserveBudgetInTx: enterprises -> projects -> campaigns.
    const lockedEnterprise = await tx.execute(
      sql`SELECT id, slug, name FROM enterprises WHERE id = ${input.enterpriseId} FOR UPDATE`,
    );
    const enterprise = lockedEnterprise.rows[0] as
      | { id: string; slug: string; name: string }
      | undefined;
    if (!enterprise) {
      throw new DomainError('NOT_FOUND', '企业不存在', { operation: 'campaign.publish' });
    }

    const [campPeek] = await tx
      .select({ projectCode: campaigns.projectCode })
      .from(campaigns)
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)))
      .limit(1);
    if (!campPeek) {
      throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.publish' });
    }

    await tx.execute(
      sql`SELECT id FROM projects WHERE enterprise_id = ${input.enterpriseId} AND code = ${campPeek.projectCode} FOR UPDATE`,
    );
    await tx.execute(
      sql`SELECT id FROM campaigns WHERE id = ${input.campaignId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );

    const [camp] = await tx
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)))
      .limit(1);
    if (!camp) {
      throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.publish' });
    }

    // Idempotent replay before checking mutable gates or reserving budget again.
    const actionKey = `campaign:${camp.id}:v${camp.revisionNo}:${camp.adapterMode}`;
    const [existingAction] = await tx
      .select()
      .from(channelActions)
      .where(and(eq(channelActions.enterpriseId, input.enterpriseId), eq(channelActions.actionKey, actionKey)));
    if (existingAction) {
      return { kind: 'ok' as const, action: existingAction, campaign: camp, idempotent: true };
    }

    const stopRows = await tx
      .select()
      .from(controlStops)
      .where(and(eq(controlStops.enterpriseId, input.enterpriseId), eq(controlStops.active, true)));
    const activeStop = isScopeStopped(stopRows.map(toRuleStop), camp.projectCode);

    let hasRevokedEvidence = false;
    let evidenceFootnotes: string[] = [];
    if (camp.citedEvidenceIds.length > 0) {
      const evRows = await tx
        .select({
          code: evidenceItems.code,
          title: evidenceItems.title,
          version: evidenceItems.version,
          status: evidenceItems.status,
        })
        .from(evidenceItems)
        .where(
          and(
            eq(evidenceItems.enterpriseId, input.enterpriseId),
            inArray(evidenceItems.id, camp.citedEvidenceIds),
          ),
        );
      hasRevokedEvidence = evRows.some((e) => e.status !== 'active');
      evidenceFootnotes = evRows.map((e) => `[${e.code} v${e.version}] ${e.title}`);
    }

    const eligibility = evaluatePublishEligibility({
      status: camp.status as CampaignStatus,
      vetoActive: camp.vetoActive,
      hasRevokedEvidence,
      activeStopReason: activeStop?.reason ?? null,
    });
    if (!eligibility.ok) {
      throw new DomainError(eligibility.code ?? 'CONFLICT', eligibility.reason ?? '禁止发布', {
        operation: 'campaign.publish',
      });
    }

    // REQ-074 (T5): Enforce active enterprise governance rules inside the exact same transaction
    // BEFORE reserving any budget or emitting any channel action.
    // Enterprises with zero active rules preserve 100% legacy behavior.
    const activeRuleRows = await tx
      .select()
      .from(governancePolicyRules)
      .where(
        and(
          eq(governancePolicyRules.enterpriseId, input.enterpriseId),
          eq(governancePolicyRules.status, 'active'),
          eq(governancePolicyRules.action, 'campaign_publish'),
        ),
      );
    if (activeRuleRows.length > 0) {
      const [launchItem] = await tx
        .select()
        .from(governanceLaunchItems)
        .where(
          and(
            eq(governanceLaunchItems.enterpriseId, input.enterpriseId),
            eq(governanceLaunchItems.campaignId, camp.id),
          ),
        )
        .limit(1);

      const decisionRows = await tx
        .select({
          requirementKey: governanceDecisions.requirementKey,
          status: governanceDecisions.status,
        })
        .from(governanceDecisions)
        .where(
          and(
            eq(governanceDecisions.enterpriseId, input.enterpriseId),
            eq(governanceDecisions.targetType, 'campaign_publish'),
            eq(governanceDecisions.targetId, camp.id),
            eq(governanceDecisions.targetRevision, camp.revisionNo),
            eq(governanceDecisions.action, 'campaign_publish'),
          ),
        );

      const availableApproverRoles = await getAvailableApproverRolesInTx(tx, input.enterpriseId);
      const mats = launchItem?.materialsStatusJson ?? {};
      const providedMaterials = (['price', 'inventory', 'risk'] as const).filter(
        (m) => mats[m] === true,
      );
      const approvedKeys = decisionRows
        .filter((d) => d.status === 'approved')
        .map((d) => d.requirementKey);
      const rejectedKeys = decisionRows
        .filter((d) => d.status === 'rejected')
        .map((d) => d.requirementKey);

      const evaluation = evaluatePolicies(
        {
          enterpriseId: input.enterpriseId,
          action: 'campaign_publish',
          launchClass: launchItem?.launchClass ?? 'unclassified',
          itemCreatedAt: camp.createdAt,
          activeStopReason: activeStop?.reason ?? null,
          availableApproverRoles,
        },
        activeRuleRows.map(toEvaluableRule),
        {
          providedMaterials,
          hasMeetingSummary: Boolean(launchItem?.meetingSummary?.trim()),
          approvedKeys,
          rejectedKeys,
        },
      );

      if (evaluation.outcome === 'WAIT_APPROVAL') {
        const missingReq = evaluation.missingApprovalKeys[0]!;
        return {
          kind: 'wait_approval' as const,
          campaignId: camp.id,
          campaignRevision: camp.revisionNo,
          campaignTitle: camp.title,
          requirementKey: missingReq.requirementKey,
          requiredApproverRole: missingReq.approverRole,
          evaluation,
        };
      }

      if (evaluation.outcome !== 'ALLOW') {
        throw new DomainError('CONFLICT', evaluation.message, {
          operation: 'campaign.publish',
          details: {
            outcome: evaluation.outcome,
            reasonCode: evaluation.reasonCode,
            campaignRevision: camp.revisionNo,
            matchedRules: evaluation.matchedRules,
            missingMaterials: evaluation.missingMaterials,
            missingMeetingSummary: evaluation.missingMeetingSummary,
            cyclePaths: evaluation.cyclePaths,
          },
        });
      }
    }

    // Reserve campaign budget atomically inside this same transaction.
    const budgetRes = await reserveBudgetInTx(tx, {
      enterpriseId: input.enterpriseId,
      projectCode: camp.projectCode,
      taskKey: `campaign:${camp.id}:publish`,
      units: camp.budgetUnits,
      reason: `推广活动 ${camp.slug} 发布预占`,
      createdById: input.userId,
    });

    const landingPath = `/p/${enterprise.slug}/${camp.slug}`;
    const utmUrl = `${landingPath}?utm_source=${encodeURIComponent(camp.channel)}&utm_medium=${encodeURIComponent(camp.adapterMode)}&utm_campaign=${encodeURIComponent(camp.slug)}`;

    let actionStatus: 'published' | 'exported' = 'published';
    let exportPayload: Record<string, unknown> = {};
    let receipt: Record<string, unknown> = {};
    let publishedUrl: string | null = null;

    if (camp.adapterMode === 'simulated') {
      receipt = {
        mode: 'simulated',
        channel: camp.channel,
        simulatedImpressions: 1200,
        simulatedClicks: 84,
        spendUnits: camp.budgetUnits,
        publishedAt: now.toISOString(),
      };
      publishedUrl = null;
    } else if (camp.adapterMode === 'manual_export') {
      actionStatus = 'exported';
      exportPayload = {
        channel: camp.channel,
        headline: camp.copyHeadline ?? camp.title,
        body: camp.copyBody ?? camp.brief,
        utmUrl,
        evidenceFootnotes,
        checklist: ['核对渠道排版与敏感词', '确认证据编号脚注完整', '发布后回填真实 URL 与实际消耗'],
      };
    } else {
      publishedUrl = landingPath;
      receipt = {
        mode: 'public_landing',
        landingPath,
        utmUrl,
        publishedAt: now.toISOString(),
      };
    }

    const [action] = await tx
      .insert(channelActions)
      .values({
        enterpriseId: input.enterpriseId,
        campaignId: camp.id,
        projectCode: camp.projectCode,
        adapterMode: camp.adapterMode,
        channel: camp.channel,
        actionKey,
        executorActorId: input.executorActorId ?? camp.authorActorIds[0] ?? null,
        status: actionStatus,
        exportPayloadJson: exportPayload,
        receiptJson: receipt,
        publishedUrl,
        actualSpendUnits: camp.adapterMode === 'manual_export' ? 0 : camp.budgetUnits,
      })
      .returning();
    if (!action) throw new DomainError('PERMANENT_FAILURE', '创建渠道动作失败', { operation: 'campaign.publish' });

    const [updatedCampaign] = await tx
      .update(campaigns)
      .set({
        status: actionStatus,
        budgetReservationId: budgetRes.reservation.id,
        publishedUrl,
        publishedAt: actionStatus === 'published' ? now : null,
        updatedAt: now,
      })
      .where(eq(campaigns.id, camp.id))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: `campaign.${actionStatus}`,
      targetType: 'channel_action',
      targetId: action.id,
      outcome: 'allowed',
      reason: input.note ?? null,
      metadata: { campaignId: camp.id, adapterMode: camp.adapterMode, budgetUnits: camp.budgetUnits },
    });

    return { kind: 'ok' as const, action, campaign: updatedCampaign, idempotent: false };
  });

  if (txOutcome.kind === 'wait_approval') {
    const decision = await ensureCampaignPublishDecision(db, {
      enterpriseId: input.enterpriseId,
      campaignId: txOutcome.campaignId,
      campaignRevision: txOutcome.campaignRevision,
      campaignTitle: txOutcome.campaignTitle,
      requirementKey: txOutcome.requirementKey,
      requiredApproverRole: txOutcome.requiredApproverRole,
      matchedRuleRefs: txOutcome.evaluation.matchedRules,
      reason: txOutcome.evaluation.message,
      proposal: `批准「${txOutcome.campaignTitle}」V${txOutcome.campaignRevision} 通过治理规则放行检查，之后可重新触发发布。`,
      waitingImpact: '正式发布与预算预占均已拦截，备稿、修订与内部核验不受影响。',
      createdByUserId: input.userId,
    });

    throw new DomainError('CONFLICT', txOutcome.evaluation.message, {
      operation: 'campaign.publish',
      details: {
        outcome: txOutcome.evaluation.outcome,
        reasonCode: txOutcome.evaluation.reasonCode,
        decisionId: decision.id,
        campaignRevision: txOutcome.campaignRevision,
        matchedRules: txOutcome.evaluation.matchedRules,
      },
    });
  }

  return {
    action: txOutcome.action,
    campaign: txOutcome.campaign,
    idempotent: txOutcome.idempotent,
  };
}

export async function backfillManualAction(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    userId: string;
    publishedUrl: string;
    externalPostId?: string;
    actualSpendUnits: number;
    notes?: string;
  },
) {
  return db.transaction(async (tx) => {
    const [camp] = await tx
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
    if (!camp) throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.backfill' });
    if (camp.adapterMode !== 'manual_export' || camp.status !== 'exported') {
      throw new DomainError('CONFLICT', '仅处于 exported 状态的人工导出活动支持回填真实链接', {
        operation: 'campaign.backfill',
      });
    }

    const actions = await tx
      .select()
      .from(channelActions)
      .where(and(eq(channelActions.enterpriseId, input.enterpriseId), eq(channelActions.campaignId, camp.id)))
      .orderBy(desc(channelActions.createdAt))
      .limit(1);
    const latestAction = actions[0];
    if (!latestAction) throw new DomainError('NOT_FOUND', '未找到待回填的导出记录', { operation: 'campaign.backfill' });

    const now = new Date();
    const [updatedAction] = await tx
      .update(channelActions)
      .set({
        status: 'published',
        publishedUrl: input.publishedUrl,
        externalPostId: input.externalPostId ?? null,
        actualSpendUnits: input.actualSpendUnits,
        receiptJson: {
          ...latestAction.receiptJson,
          backfilledAt: now.toISOString(),
          notes: input.notes ?? null,
        },
        updatedAt: now,
      })
      .where(eq(channelActions.id, latestAction.id))
      .returning();

    const [updatedCampaign] = await tx
      .update(campaigns)
      .set({
        status: 'published',
        publishedUrl: input.publishedUrl,
        externalPostId: input.externalPostId ?? null,
        publishedAt: now,
        updatedAt: now,
      })
      .where(eq(campaigns.id, camp.id))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'campaign.manual_backfilled',
      targetType: 'channel_action',
      targetId: latestAction.id,
      outcome: 'allowed',
      reason: input.notes ?? null,
      metadata: {
        publishedUrl: input.publishedUrl,
        externalPostId: input.externalPostId ?? null,
        actualSpendUnits: input.actualSpendUnits,
      },
    });

    return { action: updatedAction, campaign: updatedCampaign };
  });
}

export async function updateCampaignMetrics(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    userId: string;
    views: number;
    likes: number;
    bookmarks: number;
    comments: number;
    shares: number;
    manualClicks: number;
  },
) {
  return db.transaction(async (tx) => {
    const metricsJson = {
      views: input.views,
      likes: input.likes,
      bookmarks: input.bookmarks,
      comments: input.comments,
      shares: input.shares,
      manualClicks: input.manualClicks,
      updatedAt: new Date().toISOString(),
    };
    const [updated] = await tx
      .update(campaigns)
      .set({ metricsJson, updatedAt: new Date() })
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)))
      .returning();
    if (!updated) throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.metrics' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'campaign.metrics_updated',
      targetType: 'campaign',
      targetId: updated.id,
      outcome: 'allowed',
      metadata: metricsJson,
    });
    return updated;
  });
}

export async function getPublicLandingPage(
  db: AppDatabase,
  enterpriseSlug: string,
  campaignSlug: string,
) {
  const [enterprise] = await db
    .select({
      id: enterprises.id,
      name: enterprises.name,
      slug: enterprises.slug,
      status: enterprises.status,
      logoObjectKey: enterprises.logoObjectKey,
      logoUpdatedAt: enterprises.logoUpdatedAt,
    })
    .from(enterprises)
    .where(eq(enterprises.slug, enterpriseSlug));
  if (!enterprise || enterprise.status !== 'active') {
    throw new DomainError('NOT_FOUND', '落地页不存在', { operation: 'public.landing' });
  }

  const [camp] = await db
    .select()
    .from(campaigns)
    .where(
      and(
        eq(campaigns.enterpriseId, enterprise.id),
        eq(campaigns.slug, campaignSlug),
        eq(campaigns.adapterMode, 'public_landing'),
        eq(campaigns.status, 'published'),
        isNull(campaigns.archivedAt),
      ),
    );
  if (!camp) {
    throw new DomainError('NOT_FOUND', '该推广落地页尚未发布或已因撤证下线', { operation: 'public.landing' });
  }

  const [verifiedEvidence, profileRows, clickAgg, convAgg, coverRows] = await Promise.all([
    camp.citedEvidenceIds.length > 0
      ? db
          .select({
            code: evidenceItems.code,
            version: evidenceItems.version,
            title: evidenceItems.title,
            claimText: evidenceItems.claimText,
            status: evidenceItems.status,
          })
          .from(evidenceItems)
          .where(and(eq(evidenceItems.enterpriseId, enterprise.id), inArray(evidenceItems.id, camp.citedEvidenceIds)))
      : Promise.resolve([]),
    db
      .select()
      .from(enterpriseProductProfiles)
      .where(eq(enterpriseProductProfiles.enterpriseId, enterprise.id)),
    db
      .select({ total: sql<number>`count(*)` })
      .from(campaignCtaClicks)
      .where(eq(campaignCtaClicks.campaignId, camp.id)),
    db
      .select({ total: sql<number>`count(*)` })
      .from(campaignConversions)
      .where(eq(campaignConversions.campaignId, camp.id)),
    db
      .select({ id: campaignAssets.id, createdAt: campaignAssets.createdAt })
      .from(campaignAssets)
      .where(and(eq(campaignAssets.campaignId, camp.id), eq(campaignAssets.isCover, true)))
      .orderBy(desc(campaignAssets.createdAt))
      .limit(1),
  ]);

  if (verifiedEvidence.some((e) => e.status !== 'active')) {
    throw new DomainError('CONFLICT', '该落地页引用的产品证据已撤回，已暂停对外展示', {
      operation: 'public.landing',
    });
  }

  const profileRow = profileRows[0];
  const logoUrl = enterprise.logoObjectKey
    ? `/api/public/p/${encodeURIComponent(enterprise.slug)}/logo?v=${enterprise.logoUpdatedAt ? enterprise.logoUpdatedAt.getTime() : 1}`
    : null;
  const coverRow = coverRows[0];
  const coverImageUrl = coverRow
    ? `/api/public/p/${encodeURIComponent(enterprise.slug)}/${encodeURIComponent(camp.slug)}/cover?v=${coverRow.createdAt.getTime()}`
    : null;

  return {
    enterprise: { name: enterprise.name, slug: enterprise.slug, logoUrl },
    productProfile: profileRow
      ? {
          productName: profileRow.productName,
          tagline: profileRow.tagline,
          websiteUrl: profileRow.websiteUrl,
          downloadUrl: profileRow.downloadUrl,
          ctaText: profileRow.ctaText,
          valueProps: profileRow.valuePropsJson ?? [],
        }
      : null,
    campaign: {
      slug: camp.slug,
      title: camp.title,
      headline: camp.copyHeadline ?? camp.title,
      body: camp.copyBody ?? camp.brief,
      targetAudience: camp.targetAudience,
      channel: camp.channel,
      contentFormat: camp.contentFormat,
      destinationUrl: camp.destinationUrl ?? profileRow?.downloadUrl ?? profileRow?.websiteUrl ?? null,
      deliverablesJson: camp.deliverablesJson,
      coverImageUrl,
      ctaClickCount: Number(clickAgg[0]?.total ?? 0),
      conversionCount: Number(convAgg[0]?.total ?? 0),
      publishedAt: camp.publishedAt,
    },
    evidence: verifiedEvidence.map((e) => ({
      code: e.code,
      version: e.version,
      title: e.title,
      claimText: e.claimText,
    })),
  };
}

export async function recordPublicCtaClick(
  db: AppDatabase,
  input: {
    enterpriseSlug: string;
    campaignSlug: string;
    visitorKey: string;
    targetUrl?: string;
    utmSource?: string;
    utmMedium?: string;
    utmCampaign?: string;
  },
) {
  const landing = await getPublicLandingPage(db, input.enterpriseSlug, input.campaignSlug);
  const [enterprise] = await db
    .select({ id: enterprises.id })
    .from(enterprises)
    .where(eq(enterprises.slug, input.enterpriseSlug));
  const [camp] = await db
    .select({ id: campaigns.id })
    .from(campaigns)
    .where(and(eq(campaigns.enterpriseId, enterprise!.id), eq(campaigns.slug, input.campaignSlug)));

  const resolvedTarget = input.targetUrl || landing.campaign.destinationUrl || 'https://airumo.cn/zh/';
  return db.transaction(async (tx) => {
    await tx.insert(campaignCtaClicks).values({
      enterpriseId: enterprise!.id,
      campaignId: camp!.id,
      visitorKey: input.visitorKey,
      targetUrl: resolvedTarget,
      utmSource: input.utmSource ?? null,
      utmMedium: input.utmMedium ?? null,
      utmCampaign: input.utmCampaign ?? null,
    });
    const [countRow] = await tx
      .select({ total: sql<number>`count(*)` })
      .from(campaignCtaClicks)
      .where(eq(campaignCtaClicks.campaignId, camp!.id));
    return { recorded: true, totalClicks: Number(countRow?.total ?? 0) };
  });
}

export async function recordPublicConversion(
  db: AppDatabase,
  input: {
    enterpriseSlug: string;
    campaignSlug: string;
    visitorKey: string;
    contactName: string;
    contactEmail: string;
    organization?: string;
    consentAccepted: boolean;
    utmSource?: string;
    utmMedium?: string;
    utmCampaign?: string;
    notes?: string;
  },
) {
  if (!input.consentAccepted) {
    throw new DomainError('VALIDATION_ERROR', '提交前须勾选并同意信息采集与联系授权', {
      operation: 'public.conversion',
      field: 'consentAccepted',
    });
  }

  const landing = await getPublicLandingPage(db, input.enterpriseSlug, input.campaignSlug);
  const [enterprise] = await db
    .select({ id: enterprises.id })
    .from(enterprises)
    .where(eq(enterprises.slug, input.enterpriseSlug));
  const [camp] = await db
    .select({ id: campaigns.id })
    .from(campaigns)
    .where(and(eq(campaigns.enterpriseId, enterprise!.id), eq(campaigns.slug, input.campaignSlug)));

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(campaignConversions)
      .where(and(eq(campaignConversions.campaignId, camp!.id), eq(campaignConversions.visitorKey, input.visitorKey)));
    if (existing) {
      return { conversion: existing, deduplicated: true, campaignTitle: landing.campaign.title };
    }

    const [created] = await tx
      .insert(campaignConversions)
      .values({
        enterpriseId: enterprise!.id,
        campaignId: camp!.id,
        visitorKey: input.visitorKey,
        contactName: input.contactName,
        contactEmail: input.contactEmail,
        organization: input.organization ?? null,
        consentAccepted: true,
        utmSource: input.utmSource ?? null,
        utmMedium: input.utmMedium ?? null,
        utmCampaign: input.utmCampaign ?? null,
        eventKind: 'lead_reservation',
        firstTaskCompleted: false,
        notes: input.notes ?? null,
      })
      .returning();
    if (!created) throw new DomainError('PERMANENT_FAILURE', '登记转化失败', { operation: 'public.conversion' });

    await appendAuditLog(tx, {
      enterpriseId: enterprise!.id,
      scope: 'enterprise',
      actorType: 'system',
      actorId: `public:${input.visitorKey}`,
      action: 'conversion.recorded',
      targetType: 'campaign_conversion',
      targetId: created.id,
      outcome: 'allowed',
      metadata: {
        campaignId: camp!.id,
        utmSource: input.utmSource ?? null,
        utmMedium: input.utmMedium ?? null,
        utmCampaign: input.utmCampaign ?? null,
      },
    });

    return { conversion: created, deduplicated: false, campaignTitle: landing.campaign.title };
  });
}

/* --- REQ-016: Campaign Generated Image Assets --- */

export async function createCampaignAsset(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    providerId: string | null;
    model: string;
    prompt: string;
    aspectRatio: string;
    objectKey: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    isCover: boolean;
    kind?: string;
    userId: string;
  },
) {
  return db.transaction(async (tx) => {
    if (input.isCover) {
      await tx
        .update(campaignAssets)
        .set({ isCover: false })
        .where(and(eq(campaignAssets.enterpriseId, input.enterpriseId), eq(campaignAssets.campaignId, input.campaignId)));
    }
    const [created] = await tx
      .insert(campaignAssets)
      .values({
        enterpriseId: input.enterpriseId,
        campaignId: input.campaignId,
        kind: input.kind ?? 'cover',
        providerId: input.providerId,
        model: input.model,
        prompt: input.prompt,
        aspectRatio: input.aspectRatio,
        objectKey: input.objectKey,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        sha256: input.sha256,
        isCover: input.isCover,
        createdByUserId: input.userId,
      })
      .returning();
    if (!created) throw new DomainError('PERMANENT_FAILURE', '保存配图记录失败', { operation: 'campaign.asset.create' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'campaign.image_generated',
      targetType: 'campaign_asset',
      targetId: created.id,
      outcome: 'allowed',
      metadata: {
        campaignId: input.campaignId,
        model: input.model,
        aspectRatio: input.aspectRatio,
        sizeBytes: input.sizeBytes,
        isCover: input.isCover,
      },
    });

    return {
      id: created.id,
      campaignId: created.campaignId,
      kind: created.kind,
      model: created.model,
      prompt: created.prompt,
      aspectRatio: created.aspectRatio,
      mimeType: created.mimeType,
      sizeBytes: created.sizeBytes,
      isCover: created.isCover,
      createdAt: created.createdAt,
      url: `/api/enterprises/${input.enterpriseId}/campaigns/${input.campaignId}/assets/${created.id}`,
    };
  });
}

export async function getCampaignAssetForEnterprise(
  db: AppDatabase,
  enterpriseId: string,
  campaignId: string,
  assetId: string,
) {
  const [row] = await db
    .select()
    .from(campaignAssets)
    .where(
      and(
        eq(campaignAssets.id, assetId),
        eq(campaignAssets.campaignId, campaignId),
        eq(campaignAssets.enterpriseId, enterpriseId),
      ),
    );
  if (!row) {
    throw new DomainError('NOT_FOUND', '配图不存在', { operation: 'campaign.asset.get' });
  }
  return row;
}

export async function setCampaignCoverAsset(
  db: AppDatabase,
  enterpriseId: string,
  campaignId: string,
  assetId: string,
  userId: string,
) {
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select({ id: campaignAssets.id })
      .from(campaignAssets)
      .where(
        and(
          eq(campaignAssets.id, assetId),
          eq(campaignAssets.campaignId, campaignId),
          eq(campaignAssets.enterpriseId, enterpriseId),
        ),
      );
    if (!target) {
      throw new DomainError('NOT_FOUND', '配图不存在', { operation: 'campaign.asset.cover' });
    }
    await tx
      .update(campaignAssets)
      .set({ isCover: false })
      .where(and(eq(campaignAssets.enterpriseId, enterpriseId), eq(campaignAssets.campaignId, campaignId)));
    const [updated] = await tx
      .update(campaignAssets)
      .set({ isCover: true })
      .where(eq(campaignAssets.id, assetId))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: userId,
      action: 'campaign.cover_changed',
      targetType: 'campaign_asset',
      targetId: assetId,
      outcome: 'allowed',
      metadata: { campaignId },
    });
    return updated;
  });
}

export async function deleteCampaignAsset(
  db: AppDatabase,
  enterpriseId: string,
  campaignId: string,
  assetId: string,
  userId: string,
): Promise<{ objectKey: string; deletedId: string }> {
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select()
      .from(campaignAssets)
      .where(
        and(
          eq(campaignAssets.id, assetId),
          eq(campaignAssets.campaignId, campaignId),
          eq(campaignAssets.enterpriseId, enterpriseId),
        ),
      );
    if (!target) {
      throw new DomainError('NOT_FOUND', '配图不存在', { operation: 'campaign.asset.delete' });
    }
    await tx.delete(campaignAssets).where(eq(campaignAssets.id, assetId));

    if (target.isCover) {
      const [fallback] = await tx
        .select({ id: campaignAssets.id })
        .from(campaignAssets)
        .where(and(eq(campaignAssets.enterpriseId, enterpriseId), eq(campaignAssets.campaignId, campaignId)))
        .orderBy(desc(campaignAssets.createdAt))
        .limit(1);
      if (fallback) {
        await tx.update(campaignAssets).set({ isCover: true }).where(eq(campaignAssets.id, fallback.id));
      }
    }

    await appendAuditLog(tx, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: userId,
      action: 'campaign.asset_deleted',
      targetType: 'campaign_asset',
      targetId: assetId,
      outcome: 'allowed',
      metadata: { campaignId },
    });
    return { objectKey: target.objectKey, deletedId: assetId };
  });
}

export async function getPublicCampaignCover(
  db: AppDatabase,
  enterpriseSlug: string,
  campaignSlug: string,
): Promise<{ objectKey: string; mimeType: string }> {
  // Reuse landing validation so unpublished or evidence-revoked campaigns immediately block cover access.
  await getPublicLandingPage(db, enterpriseSlug, campaignSlug);
  const [enterprise] = await db
    .select({ id: enterprises.id })
    .from(enterprises)
    .where(eq(enterprises.slug, enterpriseSlug));
  const [camp] = await db
    .select({ id: campaigns.id })
    .from(campaigns)
    .where(and(eq(campaigns.enterpriseId, enterprise!.id), eq(campaigns.slug, campaignSlug)));
  if (!camp) {
    throw new DomainError('NOT_FOUND', '活动不存在', { operation: 'public.cover' });
  }
  const [cover] = await db
    .select({ objectKey: campaignAssets.objectKey, mimeType: campaignAssets.mimeType })
    .from(campaignAssets)
    .where(and(eq(campaignAssets.campaignId, camp.id), eq(campaignAssets.isCover, true)))
    .orderBy(desc(campaignAssets.createdAt))
    .limit(1);
  if (!cover) {
    throw new DomainError('NOT_FOUND', '该落地页尚未设置封面图', { operation: 'public.cover' });
  }
  return cover;
}

export interface UpdateCampaignBasicInfoPatch {
  title?: string;
  brief?: string;
  targetAudience?: string;
  channel?: string;
  contentFormat?: string;
  destinationUrl?: string | null;
}

export async function updateCampaignBasicInfo(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    userId: string;
    patch: UpdateCampaignBasicInfoPatch;
  },
) {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
    if (!existing) {
      throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.update' });
    }
    if (existing.archivedAt) {
      throw new DomainError('CONFLICT', '已归档的活动不能直接编辑，请先取消归档', {
        operation: 'campaign.update',
      });
    }

    const updateSet: Partial<typeof campaigns.$inferInsert> = {
      updatedAt: new Date(),
    };
    const changedFields: string[] = [];
    if (input.patch.title !== undefined) {
      updateSet.title = input.patch.title.trim();
      changedFields.push('title');
    }
    if (input.patch.brief !== undefined) {
      updateSet.brief = input.patch.brief.trim();
      changedFields.push('brief');
    }
    if (input.patch.targetAudience !== undefined) {
      updateSet.targetAudience = input.patch.targetAudience.trim();
      changedFields.push('targetAudience');
    }
    if (input.patch.channel !== undefined) {
      updateSet.channel = input.patch.channel.trim();
      changedFields.push('channel');
    }
    if (input.patch.contentFormat !== undefined) {
      updateSet.contentFormat = input.patch.contentFormat;
      changedFields.push('contentFormat');
    }
    if (input.patch.destinationUrl !== undefined) {
      updateSet.destinationUrl = input.patch.destinationUrl ? input.patch.destinationUrl.trim() : null;
      changedFields.push('destinationUrl');
    }

    const approvalInvalidated = existing.status === 'approved' && changedFields.length > 0;
    if (approvalInvalidated) {
      updateSet.status = 'in_review';
      updateSet.revisionNo = existing.revisionNo + 1;
    }

    const [updated] = await tx
      .update(campaigns)
      .set(updateSet)
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)))
      .returning();
    if (!updated) {
      throw new DomainError('PERMANENT_FAILURE', '更新推广活动失败', { operation: 'campaign.update' });
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: approvalInvalidated ? 'campaign.approval_invalidated_by_edit' : 'campaign.updated',
      targetType: 'campaign',
      targetId: updated.id,
      outcome: 'allowed',
      metadata: {
        changedFields,
        ...(approvalInvalidated
          ? { previousRevisionNo: existing.revisionNo, nextRevisionNo: updated.revisionNo }
          : {}),
      },
    });

    return updated;
  });
}

export async function deleteOrArchiveCampaign(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    userId: string;
  },
): Promise<{ mode: 'deleted' | 'archived'; deletedAssetKeys: string[]; campaignId: string }> {
  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, status, slug, published_at, published_url, archived_at FROM campaigns WHERE id = ${input.campaignId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const existing = locked.rows[0] as
      | {
          id: string;
          status: string;
          slug: string;
          published_at: Date | null;
          published_url: string | null;
          archived_at: Date | null;
        }
      | undefined;

    if (!existing) {
      throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.delete_or_archive' });
    }

    // Tiered safety: any published/exported campaign or one tied to billing/ledger/model history
    // must be archived rather than hard-deleted so financial and audit trails stay intact.
    const [[ledgerCountRow], [modelReqCountRow], [publishedActionRow]] = await Promise.all([
      tx
        .select({ total: count() })
        .from(ledgerEntries)
        .where(
          and(
            eq(ledgerEntries.enterpriseId, input.enterpriseId),
            eq(ledgerEntries.campaignId, input.campaignId),
          ),
        ),
      tx
        .select({ total: count() })
        .from(modelRequests)
        .where(
          and(
            eq(modelRequests.enterpriseId, input.enterpriseId),
            eq(modelRequests.campaignId, input.campaignId),
          ),
        ),
      tx
        .select({ total: count() })
        .from(channelActions)
        .where(
          and(
            eq(channelActions.enterpriseId, input.enterpriseId),
            eq(channelActions.campaignId, input.campaignId),
          ),
        ),
    ]);

    const hasPublishedState =
      existing.status === 'published' ||
      existing.status === 'exported' ||
      Boolean(existing.published_at) ||
      Boolean(existing.published_url);
    const hasBillingOrActions =
      Number(ledgerCountRow?.total ?? 0) > 0 ||
      Number(modelReqCountRow?.total ?? 0) > 0 ||
      Number(publishedActionRow?.total ?? 0) > 0;

    if (hasPublishedState || hasBillingOrActions) {
      if (!existing.archived_at) {
        await tx
          .update(campaigns)
          .set({ archivedAt: new Date(), updatedAt: new Date() })
          .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
      }
      await appendAuditLog(tx, {
        enterpriseId: input.enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: input.userId,
        action: 'campaign.archived',
        targetType: 'campaign',
        targetId: input.campaignId,
        outcome: 'allowed',
        metadata: {
          slug: existing.slug,
          status: existing.status,
          hasPublishedState,
          ledgerCount: Number(ledgerCountRow?.total ?? 0),
          modelRequestCount: Number(modelReqCountRow?.total ?? 0),
          channelActionCount: Number(publishedActionRow?.total ?? 0),
        },
      });
      return { mode: 'archived', deletedAssetKeys: [], campaignId: input.campaignId };
    }

    const assetRows = await tx
      .select({ objectKey: campaignAssets.objectKey })
      .from(campaignAssets)
      .where(and(eq(campaignAssets.enterpriseId, input.enterpriseId), eq(campaignAssets.campaignId, input.campaignId)));
    const deletedAssetKeys = assetRows.map((a) => a.objectKey);

    await tx
      .delete(campaigns)
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'campaign.deleted',
      targetType: 'campaign',
      targetId: input.campaignId,
      outcome: 'allowed',
      metadata: { slug: existing.slug, deletedAssetCount: deletedAssetKeys.length },
    });

    return { mode: 'deleted', deletedAssetKeys, campaignId: input.campaignId };
  });
}

export async function unarchiveCampaign(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    userId: string;
  },
) {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
    if (!existing) {
      throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.unarchive' });
    }
    const [updated] = await tx
      .update(campaigns)
      .set({ archivedAt: null, updatedAt: new Date() })
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'campaign.unarchived',
      targetType: 'campaign',
      targetId: input.campaignId,
      outcome: 'allowed',
      metadata: { slug: existing.slug },
    });

    return updated!;
  });
}

export async function unpublishCampaignLanding(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    userId: string;
  },
) {
  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, slug, status FROM campaigns WHERE id = ${input.campaignId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const existing = locked.rows[0] as { id: string; slug: string; status: string } | undefined;
    if (!existing) {
      throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.unpublish' });
    }
    if (existing.status !== 'published') {
      throw new DomainError('CONFLICT', '仅已发布的活动可以执行下线操作', {
        operation: 'campaign.unpublish',
        field: 'status',
      });
    }

    const [updated] = await tx
      .update(campaigns)
      .set({ status: 'approved', updatedAt: new Date() })
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'campaign.unpublished',
      targetType: 'campaign',
      targetId: input.campaignId,
      outcome: 'allowed',
      metadata: { slug: existing.slug, previousStatus: 'published', nextStatus: 'approved' },
    });

    return updated!;
  });
}

function buildDuplicateSlug(originalSlug: string): string {
  const base = originalSlug
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'campaign';
  const suffix = `${Date.now().toString(36).slice(-5)}${Math.random().toString(36).slice(2, 5)}`;
  return `${base}-copy-${suffix}`.slice(0, 64);
}

export async function duplicateCampaign(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    userId: string;
  },
) {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
    if (!existing) {
      throw new DomainError('NOT_FOUND', '要复制的推广活动不存在', { operation: 'campaign.duplicate' });
    }

    let nextSlug = buildDuplicateSlug(existing.slug);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const [collision] = await tx
        .select({ id: campaigns.id })
        .from(campaigns)
        .where(and(eq(campaigns.enterpriseId, input.enterpriseId), eq(campaigns.slug, nextSlug)));
      if (!collision) break;
      nextSlug = buildDuplicateSlug(existing.slug);
    }

    const copiedTitle = existing.title.endsWith('（副本）')
      ? existing.title.slice(0, 120)
      : `${existing.title.slice(0, 114)}（副本）`;

    const [created] = await tx
      .insert(campaigns)
      .values({
        enterpriseId: input.enterpriseId,
        projectCode: existing.projectCode,
        slug: nextSlug,
        title: copiedTitle,
        channel: existing.channel,
        adapterMode: existing.adapterMode,
        targetAudience: existing.targetAudience,
        brief: existing.brief,
        citedEvidenceIds: existing.citedEvidenceIds,
        citedEvidenceCodes: existing.citedEvidenceCodes,
        selectedSkillKeys: existing.selectedSkillKeys,
        positioningJson: existing.positioningJson,
        contentFormat: existing.contentFormat,
        deliverablesJson: existing.deliverablesJson,
        destinationUrl: existing.destinationUrl,
        copyHeadline: existing.copyHeadline,
        copyBody: existing.copyBody,
        growthNotes: existing.growthNotes,
        budgetUnits: existing.budgetUnits,
        status: 'draft',
        revisionNo: 1,
        vetoActive: false,
        lastRejectedRevisionNo: 0,
        assigneeUserId: input.userId,
        createdByUserId: input.userId,
      })
      .returning();
    if (!created) {
      throw new DomainError('PERMANENT_FAILURE', '复制推广活动失败', { operation: 'campaign.duplicate' });
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'campaign.duplicated',
      targetType: 'campaign',
      targetId: created.id,
      outcome: 'allowed',
      metadata: { sourceCampaignId: existing.id, sourceSlug: existing.slug, slug: created.slug },
    });

    return created;
  });
}

/**
 * Records a verified product trial lifecycle event separately from landing-page lead reservations.
 * Enforces mutual exclusivity between `autonomous_save` and `assisted_save` on the same `productSaveId`.
 */
export async function recordProductTrialOutcome(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    visitorKey: string;
    eventKind: Exclude<ConversionEventKind, 'lead_reservation'>;
    productSaveId?: string;
    cohortGroup?: string;
    observedWindow?: string;
    isSampleOrTest?: boolean;
    contactName?: string;
    contactEmail?: string;
    notes?: string;
  },
) {
  if ((input.eventKind === 'autonomous_save' || input.eventKind === 'assisted_save') && !input.productSaveId?.trim()) {
    throw new DomainError(
      'VALIDATION_ERROR',
      '记录自主保存或代办保存必须提供 productSaveId',
      { operation: 'trial.outcome', field: 'productSaveId' },
    );
  }

  return db.transaction(async (tx) => {
    const [camp] = await tx
      .select({ id: campaigns.id, enterpriseId: campaigns.enterpriseId })
      .from(campaigns)
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
    if (!camp) {
      throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'trial.outcome' });
    }

    if (input.productSaveId) {
      const [existingSave] = await tx
        .select()
        .from(campaignConversions)
        .where(
          and(
            eq(campaignConversions.enterpriseId, input.enterpriseId),
            eq(campaignConversions.campaignId, input.campaignId),
            eq(campaignConversions.productSaveId, input.productSaveId),
            inArray(campaignConversions.eventKind, ['autonomous_save', 'assisted_save']),
          ),
        );
      if (existingSave) {
        if (existingSave.eventKind !== input.eventKind) {
          throw new DomainError(
            'CONFLICT',
            `产品保存凭证 ${input.productSaveId} 已登记为 ${existingSave.eventKind}，与 ${input.eventKind} 互斥`,
            { operation: 'trial.outcome', field: 'eventKind' },
          );
        }
        return { outcome: existingSave, deduplicated: true };
      }
    }

    const visitorKey = `${input.eventKind}:${input.visitorKey}:${input.productSaveId ?? 'stage'}`;
    const [existing] = await tx
      .select()
      .from(campaignConversions)
      .where(and(eq(campaignConversions.campaignId, input.campaignId), eq(campaignConversions.visitorKey, visitorKey)));
    if (existing) {
      return { outcome: existing, deduplicated: true };
    }

    const [created] = await tx
      .insert(campaignConversions)
      .values({
        enterpriseId: input.enterpriseId,
        campaignId: input.campaignId,
        visitorKey,
        contactName: input.contactName?.trim() || 'product-trial-user',
        contactEmail: input.contactEmail?.trim() || 'trial@internal.local',
        consentAccepted: true,
        eventKind: input.eventKind,
        productSaveId: input.productSaveId?.trim() || null,
        cohortGroup: input.cohortGroup?.trim() || null,
        observedWindow: input.observedWindow?.trim() || null,
        isSampleOrTest: input.isSampleOrTest === true,
        firstTaskCompleted: input.eventKind === 'autonomous_save' && input.isSampleOrTest !== true,
        notes: input.notes ?? null,
      })
      .returning();
    if (!created) {
      throw new DomainError('PERMANENT_FAILURE', '写入试用成果失败', { operation: 'trial.outcome' });
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'system',
      actorId: `trial:${input.visitorKey}`,
      action: 'trial.outcome_recorded',
      targetType: 'campaign',
      targetId: input.campaignId,
      outcome: 'allowed',
      metadata: {
        eventKind: input.eventKind,
        productSaveId: input.productSaveId ?? null,
        cohortGroup: input.cohortGroup ?? null,
        observedWindow: input.observedWindow ?? null,
        isSampleOrTest: input.isSampleOrTest === true,
      },
    });
    return { outcome: created, deduplicated: false };
  });
}

/**
 * P1-31: Enforces at most ONE automatic independent review opinion request per
 * explicit `(campaignId, revisionNo, budgetReservationId)`. Never auto-approves,
 * never re-triggers on reassignment/stop/unknown outcome, and never clears veto.
 */
export async function requestIndependentReviewOpinionOnce(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    budgetReservationId: string;
    requestedByActorId: string;
    targetReviewerActorId: string;
    userId: string;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, project_code, revision_no, author_actor_ids, status FROM campaigns WHERE id = ${input.campaignId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const camp = locked.rows[0] as
      | { id: string; project_code: string; revision_no: number; author_actor_ids: string[]; status: string }
      | undefined;
    if (!camp) {
      throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'review_opinion.request' });
    }

    const stopRows = await tx
      .select()
      .from(controlStops)
      .where(and(eq(controlStops.enterpriseId, input.enterpriseId), eq(controlStops.active, true)));
    const stop = isScopeStopped(stopRows.map(toRuleStop), camp.project_code);
    if (stop) {
      throw new DomainError('EMERGENCY_STOPPED', `项目处于停派状态，禁止自动发起独审意见请求：${stop.reason}`, {
        operation: 'review_opinion.request',
      });
    }

    const [existing] = await tx
      .select()
      .from(reviewOpinionRequests)
      .where(
        and(
          eq(reviewOpinionRequests.enterpriseId, input.enterpriseId),
          eq(reviewOpinionRequests.campaignId, camp.id),
          eq(reviewOpinionRequests.revisionNo, camp.revision_no),
          eq(reviewOpinionRequests.budgetReservationId, input.budgetReservationId),
        ),
      );
    if (existing) {
      return { request: existing, created: false };
    }

    const [actorRows, bindingRows] = await Promise.all([
      tx.select().from(actors).where(eq(actors.enterpriseId, input.enterpriseId)),
      tx
        .select()
        .from(roleBindings)
        .where(and(eq(roleBindings.enterpriseId, input.enterpriseId), eq(roleBindings.status, 'active'))),
    ]);
    const auth = checkDutyAuthority({
      projectCode: camp.project_code,
      dutyKey: 'review',
      relation: 'lead',
      excludedActorIds: [...(camp.author_actor_ids ?? []), input.requestedByActorId],
      now,
      bindings: bindingRows.map(toRuleBinding),
      actors: actorRows.map(toRuleActor),
      stops: stopRows.map(toRuleStop),
    });
    if (!auth.ok) {
      throw new DomainError(
        auth.code === 'RECUSAL_CONFLICT'
          ? 'RECUSAL_CONFLICT'
          : auth.code === 'EMERGENCY_STOPPED'
            ? 'EMERGENCY_STOPPED'
            : 'CONFLICT',
        auth.message,
        { operation: 'review_opinion.request' },
      );
    }
    if (auth.actor.id !== input.targetReviewerActorId) {
      throw new DomainError(
        'FORBIDDEN',
        `目标独审主体与当前项目在任 review 主责「${auth.actor.displayName}」不一致`,
        { operation: 'review_opinion.request', field: 'targetReviewerActorId' },
      );
    }

    const [created] = await tx
      .insert(reviewOpinionRequests)
      .values({
        enterpriseId: input.enterpriseId,
        campaignId: camp.id,
        revisionNo: camp.revision_no,
        budgetReservationId: input.budgetReservationId,
        requestedByActorId: input.requestedByActorId,
        targetReviewerActorId: input.targetReviewerActorId,
        status: 'pending',
      })
      .returning();
    if (!created) {
      throw new DomainError('PERMANENT_FAILURE', '创建独审意见请求失败', { operation: 'review_opinion.request' });
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'review_opinion.requested',
      targetType: 'review_opinion_request',
      targetId: created.id,
      outcome: 'allowed',
      metadata: {
        campaignId: camp.id,
        revisionNo: camp.revision_no,
        budgetReservationId: input.budgetReservationId,
        targetReviewerActorId: input.targetReviewerActorId,
      },
    });
    return { request: created, created: true };
  });
}

export async function recordReviewOpinion(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    requestId: string;
    reviewerActorId: string;
    opinionSummary: string;
    verdictSuggestion: 'approve_candidate' | 'reject_candidate' | 'need_more_evidence';
    userId: string;
  },
) {
  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT * FROM review_opinion_requests WHERE id = ${input.requestId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const req = locked.rows[0] as
      | { id: string; target_reviewer_actor_id: string; status: string }
      | undefined;
    if (!req) {
      throw new DomainError('NOT_FOUND', '独审意见请求不存在', { operation: 'review_opinion.record' });
    }
    if (req.status !== 'pending') {
      throw new DomainError('CONFLICT', `该独审意见请求已处于 ${req.status} 状态，不得重复覆盖`, {
        operation: 'review_opinion.record',
      });
    }
    if (req.target_reviewer_actor_id !== input.reviewerActorId) {
      throw new DomainError('FORBIDDEN', '仅原指定独审主体可提交该次意见（改派不继承旧请求）', {
        operation: 'review_opinion.record',
      });
    }

    const [updated] = await tx
      .update(reviewOpinionRequests)
      .set({
        status: 'completed',
        opinionSummary: input.opinionSummary,
        verdictSuggestion: input.verdictSuggestion,
        updatedAt: new Date(),
      })
      .where(and(eq(reviewOpinionRequests.id, input.requestId), eq(reviewOpinionRequests.enterpriseId, input.enterpriseId)))
      .returning();
    if (!updated) {
      throw new DomainError('PERMANENT_FAILURE', '保存独审意见失败', { operation: 'review_opinion.record' });
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'review_opinion.recorded',
      targetType: 'review_opinion_request',
      targetId: updated.id,
      outcome: 'allowed',
      metadata: { verdictSuggestion: input.verdictSuggestion, advisoryOnly: true },
    });
    return updated;
  });
}

export async function saveCampaignStoryboard(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    userId: string;
    storyboard: VisualStoryboardSpec;
    confirmedByUser?: boolean;
  },
) {
  const parsed = visualStoryboardSchema.safeParse(input.storyboard);
  if (!parsed.success) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `图片组企划参数有误：${parsed.error.issues[0]?.message ?? '请检查 slots 与整组叙事字段'}`,
      { operation: 'campaign.storyboard.save' },
    );
  }
  const nowIso = new Date().toISOString();
  const isConfirmed = Boolean(input.confirmedByUser || parsed.data.autoRunAll);

  return db.transaction(async (tx) => {
    const [camp] = await tx
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
    if (!camp) {
      throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.storyboard.save' });
    }
    if (camp.status === 'suspended_evidence_revoked') {
      throw new DomainError('CONFLICT', '活动引用了已撤回证据，暂停修改企划', {
        operation: 'campaign.storyboard.save',
      });
    }

    const prevSlots = camp.visualStoryboardJson?.slots ?? [];
    const mergedSlots = parsed.data.slots.map((slot) => {
      const existing = prevSlots.find((s) => s.slotIndex === slot.slotIndex);
      if (slot.linkedAssetId) return slot;
      if (existing?.linkedAssetId) {
        return {
          ...slot,
          linkedAssetId: existing.linkedAssetId,
          status: existing.status,
        };
      }
      return slot;
    });

    const nextStoryboard: VisualStoryboardSpec = {
      ...parsed.data,
      imageCount: mergedSlots.length,
      confirmedAt: isConfirmed ? parsed.data.confirmedAt || nowIso : null,
      slots: mergedSlots,
    };
    const nextStage: CreationStage = isConfirmed ? 'storyboard_approved' : 'storyboard_draft';

    const [updated] = await tx
      .update(campaigns)
      .set({
        creativeArchetype: nextStoryboard.archetype as CreativeArchetype,
        creationStage:
          camp.status === 'in_review' || camp.status === 'approved' || camp.status === 'exported' || camp.status === 'published'
            ? camp.creationStage
            : nextStage,
        visualStoryboardJson: nextStoryboard,
        updatedAt: new Date(),
      })
      .where(and(eq(campaigns.id, camp.id), eq(campaigns.enterpriseId, input.enterpriseId)))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'campaign.storyboard_saved',
      targetType: 'campaign',
      targetId: camp.id,
      outcome: 'allowed',
      metadata: {
        archetype: nextStoryboard.archetype,
        imageCount: nextStoryboard.imageCount,
        visualMood: nextStoryboard.visualMood,
        stage: nextStage,
        autoRunAll: nextStoryboard.autoRunAll,
      },
    });
    return updated ?? camp;
  });
}

export async function advanceCampaignCreationStage(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    userId: string;
    step: 'confirm_copy' | 'confirm_storyboard' | 'enable_auto_run';
  },
) {
  return db.transaction(async (tx) => {
    const [camp] = await tx
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
    if (!camp) {
      throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.stage.advance' });
    }
    if (camp.status === 'suspended_evidence_revoked') {
      throw new DomainError('CONFLICT', '活动引用了已撤回证据，暂停推进流程', {
        operation: 'campaign.stage.advance',
      });
    }

    const now = new Date();
    let nextStage: CreationStage = camp.creationStage ?? 'brief';
    let nextStoryboard: VisualStoryboardSpec | null = camp.visualStoryboardJson ?? null;
    let nextApprovedCopySha256: string | undefined;

    if (input.step === 'confirm_copy') {
      if (!camp.copyHeadline?.trim() || !camp.copyBody?.trim()) {
        throw new DomainError('VALIDATION_ERROR', '请先保存文案标题与正文，再确认进入配图规划', {
          operation: 'campaign.stage.advance',
        });
      }
      nextStage = 'copy_approved';
      nextApprovedCopySha256 = computeCampaignCopySha256(camp.copyHeadline, camp.copyBody);
    } else if (input.step === 'confirm_storyboard') {
      if (!nextStoryboard || nextStoryboard.slots.length === 0) {
        throw new DomainError('VALIDATION_ERROR', '尚未保存图片组企划表，无法确认进入出图阶段', {
          operation: 'campaign.stage.advance',
        });
      }
      nextStoryboard = {
        ...nextStoryboard,
        confirmedAt: nextStoryboard.confirmedAt || now.toISOString(),
      };
      nextStage = 'storyboard_approved';
    } else if (input.step === 'enable_auto_run') {
      if (nextStoryboard) {
        nextStoryboard = {
          ...nextStoryboard,
          autoRunAll: true,
          confirmedAt: nextStoryboard.confirmedAt || now.toISOString(),
        };
      }
      nextStage = nextStoryboard ? 'storyboard_approved' : 'copy_approved';
      if (camp.copyHeadline?.trim() && camp.copyBody?.trim()) {
        nextApprovedCopySha256 = computeCampaignCopySha256(camp.copyHeadline, camp.copyBody);
      }
    }

    const [updated] = await tx
      .update(campaigns)
      .set({
        creationStage: nextStage,
        ...(nextApprovedCopySha256 !== undefined ? { approvedCopySha256: nextApprovedCopySha256 } : {}),
        ...(nextStoryboard !== null ? { visualStoryboardJson: nextStoryboard } : {}),
        updatedAt: now,
      })
      .where(and(eq(campaigns.id, camp.id), eq(campaigns.enterpriseId, input.enterpriseId)))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'campaign.creation_stage_advanced',
      targetType: 'campaign',
      targetId: camp.id,
      outcome: 'allowed',
      metadata: { step: input.step, nextStage },
    });
    return updated ?? camp;
  });
}

export async function backfillCampaignPublishUrl(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    userId: string;
    publishedUrl: string;
    externalPostId?: string;
    actualSpendUnits?: number;
    notes?: string;
  },
) {
  let safeUrl: string;
  try {
    safeUrl = validatePublishUrl(input.publishedUrl);
  } catch (err) {
    throw new DomainError('VALIDATION_ERROR', err instanceof Error ? err.message : '发布链接不合法', {
      operation: 'campaign.backfill_url',
      field: 'publishedUrl',
    });
  }
  const resolvedExternalPostId =
    input.externalPostId?.trim() || extractExternalPostIdFromUrl(safeUrl) || null;

  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT * FROM campaigns WHERE id = ${input.campaignId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const row = locked.rows[0] as
      | {
          id: string;
          status: string;
          published_at: Date | null;
          published_url: string | null;
          external_post_id: string | null;
          project_code: string;
          channel: string;
          adapter_mode: string;
        }
      | undefined;
    if (!row) {
      throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.backfill_url' });
    }
    if (!['approved', 'exported', 'published'].includes(row.status)) {
      throw new DomainError(
        'CONFLICT',
        `当前活动状态为「${row.status}」，仅已批准（approved）、已导出（exported）或已发布（published）活动可回填真实发布链接`,
        { operation: 'campaign.backfill_url' },
      );
    }

    const now = new Date();
    const [updatedCamp] = await tx
      .update(campaigns)
      .set({
        status: 'published',
        creationStage: 'published',
        publishedUrl: safeUrl,
        externalPostId: resolvedExternalPostId,
        publishedAt: row.published_at ?? now,
        updatedAt: now,
      })
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)))
      .returning();

    const actions = await tx
      .select()
      .from(channelActions)
      .where(and(eq(channelActions.enterpriseId, input.enterpriseId), eq(channelActions.campaignId, row.id)))
      .orderBy(desc(channelActions.createdAt))
      .limit(1);
    const latestAction = actions[0];
    if (latestAction) {
      await tx
        .update(channelActions)
        .set({
          status: 'published',
          publishedUrl: safeUrl,
          externalPostId: resolvedExternalPostId,
          ...(input.actualSpendUnits !== undefined ? { actualSpendUnits: input.actualSpendUnits } : {}),
          receiptJson: {
            ...latestAction.receiptJson,
            backfilledAt: now.toISOString(),
            ...(input.notes ? { notes: input.notes } : {}),
          },
          updatedAt: now,
        })
        .where(eq(channelActions.id, latestAction.id));
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'campaign.publish_url_backfilled',
      targetType: 'campaign',
      targetId: row.id,
      outcome: 'allowed',
      metadata: {
        previousStatus: row.status,
        publishedUrl: safeUrl,
        externalPostId: resolvedExternalPostId,
      },
    });
    return updatedCamp!;
  });
}

export async function updateCampaignMetadataAndTags(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    campaignId: string;
    userId: string;
    title?: string;
    tags?: string[];
  },
) {
  const nextTitle = input.title?.trim();
  const nextTags = input.tags
    ? [...new Set(input.tags.map((t) => t.trim().replace(/^#+/, '')).filter(Boolean))].slice(0, 12)
    : undefined;
  if (!nextTitle && nextTags === undefined) {
    throw new DomainError('VALIDATION_ERROR', '请至少提供要更新的活动列表标题（title）或话题标签（tags）', {
      operation: 'campaign.metadata.update',
    });
  }

  return db.transaction(async (tx) => {
    const [camp] = await tx
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
    if (!camp) {
      throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.metadata.update' });
    }
    if (camp.status === 'suspended_evidence_revoked') {
      throw new DomainError('CONFLICT', '活动引用了已撤回证据，暂停修改元数据', {
        operation: 'campaign.metadata.update',
      });
    }

    const prevDeliverables = (camp.deliverablesJson ?? {}) as Record<string, unknown>;
    const updatedDeliverables =
      nextTags !== undefined
        ? { ...prevDeliverables, tags: nextTags, hashtags: nextTags }
        : prevDeliverables;

    const [updated] = await tx
      .update(campaigns)
      .set({
        ...(nextTitle ? { title: nextTitle } : {}),
        ...(nextTags !== undefined ? { deliverablesJson: updatedDeliverables } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(campaigns.id, camp.id), eq(campaigns.enterpriseId, input.enterpriseId)))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'campaign.metadata_updated',
      targetType: 'campaign',
      targetId: camp.id,
      outcome: 'allowed',
      metadata: {
        titleChanged: Boolean(nextTitle && nextTitle !== camp.title),
        tagCount: nextTags?.length ?? null,
        preservedStatus: camp.status,
      },
    });
    return updated ?? camp;
  });
}
