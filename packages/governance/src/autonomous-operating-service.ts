import { DomainError } from '@dofwd-company/contracts';
import {
  actors,
  budgetReservations,
  campaignConversions,
  campaigns,
  enterprises,
  enterprisePlugins,
  ledgerEntries,
  matterHandovers,
  operatingMandates,
  operatingMatters,
  portfolioReviews,
  portfolioRevisitJobs,
  projects,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import {
  evaluateCohortWindowDelta,
  evaluatePortfolioNextRound,
  type CohortWindowSnapshot,
  type PortfolioProjectState,
} from './autonomous-operating-rules.js';
import { appendAuditLog, getEnterpriseControlRevision, verifyAndAdvanceEnterpriseClock, verifyEffectiveDutyAuthority } from './control-service.js';
import { createSupportTicket, dispatchTicketRepair } from './operations-service.js';

export type MandateMetricMode = 'autonomous_trial_save' | 'lead_conversion';
export type MatterKind =
  | 'cohort_anomaly'
  | 'evidence_inquiry'
  | 'claim_revision'
  | 'support_triage'
  | 'telemetry_missing'
  | 'defect_repair'
  | 'feature_request'
  | 'business_handover'
  | 'research_challenge';

export async function createOperatingMandate(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    title: string;
    objective: string;
    projectCodes: string[];
    metricMode?: MandateMetricMode;
    budgetCapUnits: number;
    windowDurationSeconds?: number;
    maxRounds?: number;
    expiresAt: Date;
    scheduleFirstRevisitAt?: Date;
  },
) {
  if (input.projectCodes.length === 0) {
    throw new DomainError('VALIDATION_ERROR', '经营授权至少须指定 1 个项目', {
      operation: 'mandate.create',
      field: 'projectCodes',
    });
  }
  const controlRevision = await getEnterpriseControlRevision(db, input.enterpriseId);
  const firstDueAt =
    input.scheduleFirstRevisitAt ??
    new Date(Date.now() + (input.windowDurationSeconds ?? 86_400) * 1000);

  return db.transaction(async (tx) => {
    const [mandate] = await tx
      .insert(operatingMandates)
      .values({
        enterpriseId: input.enterpriseId,
        title: input.title.trim(),
        objective: input.objective.trim(),
        goalVersion: 1,
        projectCodesJson: input.projectCodes,
        metricMode: input.metricMode ?? 'autonomous_trial_save',
        budgetCapUnits: input.budgetCapUnits,
        windowDurationSeconds: input.windowDurationSeconds ?? 86_400,
        maxRounds: input.maxRounds ?? 3,
        completedRounds: 0,
        status: 'active',
        authorizedByUserId: input.userId,
        authorizedControlRevision: controlRevision,
        expiresAt: input.expiresAt,
      })
      .returning();
    if (!mandate) throw new DomainError('PERMANENT_FAILURE', '创建经营授权失败', { operation: 'mandate.create' });

    const [firstJob] = await tx
      .insert(portfolioRevisitJobs)
      .values({
        enterpriseId: input.enterpriseId,
        mandateId: mandate.id,
        parentReviewId: null,
        triggerVersion: 1,
        triggerKind: 'scheduled_window',
        dueAt: firstDueAt,
        status: 'pending',
      })
      .onConflictDoNothing()
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'mandate.created',
      targetType: 'operating_mandate',
      targetId: mandate.id,
      outcome: 'allowed',
      metadata: {
        projectCodes: input.projectCodes,
        metricMode: mandate.metricMode,
        budgetCapUnits: mandate.budgetCapUnits,
        firstRevisitJobId: firstJob?.id ?? null,
      },
    });
    return { mandate, firstRevisitJob: firstJob ?? null };
  });
}

export async function listOperatingMandates(db: AppDatabase, enterpriseId: string) {
  return db
    .select()
    .from(operatingMandates)
    .where(eq(operatingMandates.enterpriseId, enterpriseId))
    .orderBy(desc(operatingMandates.createdAt));
}

export async function pauseOrStopMandate(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    mandateId: string;
    userId: string;
    status: 'paused' | 'stopped' | 'active';
    reason: string;
  },
) {
  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(operatingMandates)
      .set({ status: input.status, updatedAt: new Date() })
      .where(and(eq(operatingMandates.id, input.mandateId), eq(operatingMandates.enterpriseId, input.enterpriseId)))
      .returning();
    if (!updated) throw new DomainError('NOT_FOUND', '经营授权不存在', { operation: 'mandate.status' });

    if (input.status === 'paused' || input.status === 'stopped') {
      await tx
        .update(portfolioRevisitJobs)
        .set({
          status: input.status === 'stopped' ? 'cancelled' : 'paused',
          stopOrPauseReason: input.reason,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(portfolioRevisitJobs.enterpriseId, input.enterpriseId),
            eq(portfolioRevisitJobs.mandateId, input.mandateId),
            eq(portfolioRevisitJobs.status, 'pending'),
          ),
        );
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: `mandate.${input.status}`,
      targetType: 'operating_mandate',
      targetId: updated.id,
      outcome: 'allowed',
      reason: input.reason,
    });
    return updated;
  });
}

export async function createOperatingMatter(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    mandateId?: string | null;
    projectCode: string;
    originDecisionId?: string | null;
    matterKind: MatterKind;
    problemStatement: string;
    ownerDutyKey: string;
    ownerActorId?: string | null;
    sourceEvidenceVersions?: Record<string, unknown>[];
    remainingBudgetUnits?: number | null;
    linkedCampaignId?: string | null;
    linkedTicketId?: string | null;
    linkedHandoverId?: string | null;
    linkedThreadId?: string | null;
    revisitCondition?: string | null;
    dueAt?: Date | null;
  },
) {
  const [matter] = await db
    .insert(operatingMatters)
    .values({
      enterpriseId: input.enterpriseId,
      mandateId: input.mandateId ?? null,
      projectCode: input.projectCode,
      originDecisionId: input.originDecisionId ?? null,
      matterKind: input.matterKind,
      problemStatement: input.problemStatement.trim(),
      status: input.ownerActorId ? 'open' : 'awaiting_intake',
      ownerDutyKey: input.ownerDutyKey,
      ownerActorId: input.ownerActorId ?? null,
      sourceEvidenceVersionsJson: input.sourceEvidenceVersions ?? [],
      remainingBudgetUnits: input.remainingBudgetUnits ?? null,
      linkedCampaignId: input.linkedCampaignId ?? null,
      linkedTicketId: input.linkedTicketId ?? null,
      linkedHandoverId: input.linkedHandoverId ?? null,
      linkedThreadId: input.linkedThreadId ?? null,
      revisitCondition: input.revisitCondition ?? null,
      dueAt: input.dueAt ?? null,
    })
    .returning();
  if (!matter) throw new DomainError('PERMANENT_FAILURE', '创建经营事项失败', { operation: 'matter.create' });
  return matter;
}

export async function listOperatingMatters(db: AppDatabase, enterpriseId: string) {
  const [matters, handovers] = await Promise.all([
    db
      .select()
      .from(operatingMatters)
      .where(eq(operatingMatters.enterpriseId, enterpriseId))
      .orderBy(desc(operatingMatters.updatedAt))
      .limit(100),
    db
      .select()
      .from(matterHandovers)
      .where(eq(matterHandovers.enterpriseId, enterpriseId))
      .orderBy(desc(matterHandovers.createdAt))
      .limit(200),
  ]);
  return matters.map((m) => ({
    ...m,
    handovers: handovers.filter((h) => h.matterId === m.id),
  }));
}

export async function createMatterHandover(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    matterId: string;
    fromDutyKey: string;
    fromActorId: string;
    toDutyKey: string;
    acceptanceCriteria: string;
    payload?: Record<string, unknown>;
    evidenceVersions?: Record<string, unknown>[];
  },
) {
  return db.transaction(async (tx) => {
    const [matter] = await tx
      .select()
      .from(operatingMatters)
      .where(and(eq(operatingMatters.id, input.matterId), eq(operatingMatters.enterpriseId, input.enterpriseId)));
    if (!matter) throw new DomainError('NOT_FOUND', '经营事项不存在', { operation: 'handover.create' });

    const targetAuth = await verifyEffectiveDutyAuthority(db, input.enterpriseId, {
      projectCode: matter.projectCode,
      dutyKey: input.toDutyKey,
    });
    const toActorId = targetAuth.ok ? targetAuth.executor.id : null;

    const existing = await tx
      .select({ seq: matterHandovers.sequenceNo })
      .from(matterHandovers)
      .where(eq(matterHandovers.matterId, matter.id))
      .orderBy(desc(matterHandovers.sequenceNo))
      .limit(1);
    const nextSeq = (existing[0]?.seq ?? 0) + 1;

    const [created] = await tx
      .insert(matterHandovers)
      .values({
        enterpriseId: input.enterpriseId,
        matterId: matter.id,
        sequenceNo: nextSeq,
        fromDutyKey: input.fromDutyKey,
        fromActorId: input.fromActorId,
        toDutyKey: input.toDutyKey,
        toActorId,
        acceptanceCriteria: input.acceptanceCriteria.trim(),
        payloadJson: input.payload ?? {},
        evidenceVersionsJson: input.evidenceVersions ?? [],
        status: 'pending',
      })
      .returning();
    if (!created) throw new DomainError('PERMANENT_FAILURE', '创建横向交接单失败', { operation: 'handover.create' });

    await tx
      .update(operatingMatters)
      .set({
        status: toActorId ? 'awaiting_intake' : 'awaiting_intake',
        updatedAt: new Date(),
      })
      .where(eq(operatingMatters.id, matter.id));
    return created;
  });
}

export async function respondMatterHandover(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    handoverId: string;
    actorId: string;
    action: 'accept' | 'reject' | 'supplement' | 'verify';
    note: string;
    supplementEvidenceVersions?: Record<string, unknown>[];
    userId: string;
  },
) {
  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT * FROM matter_handovers WHERE id = ${input.handoverId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const row = locked.rows[0] as
      | {
          id: string;
          matter_id: string;
          to_duty_key: string;
          to_actor_id: string | null;
          from_actor_id: string;
          status: string;
          evidence_versions_json: Record<string, unknown>[];
        }
      | undefined;
    if (!row) throw new DomainError('NOT_FOUND', '交接单不存在', { operation: 'handover.respond' });

    if (input.action === 'reject' && !input.note.trim()) {
      throw new DomainError('VALIDATION_ERROR', '拒收交接单必须说明具体证据缺口', {
        operation: 'handover.respond',
        field: 'note',
      });
    }

    const now = new Date();
    let nextStatus = row.status;
    let nextMatterStatus = 'in_progress';
    const patch: Record<string, unknown> = { decidedAt: now };

    if (input.action === 'accept') {
      nextStatus = 'accepted';
      nextMatterStatus = 'in_progress';
      patch.toActorId = input.actorId;
      patch.verdictNote = input.note || null;
    } else if (input.action === 'reject') {
      nextStatus = 'rejected';
      nextMatterStatus = 'rejected_need_evidence';
      patch.rejectionGapNote = input.note;
    } else if (input.action === 'supplement') {
      nextStatus = 'supplemented';
      nextMatterStatus = 'awaiting_intake';
      patch.supplementActorId = input.actorId;
      patch.verdictNote = input.note;
      if (input.supplementEvidenceVersions?.length) {
        patch.evidenceVersionsJson = [...(row.evidence_versions_json ?? []), ...input.supplementEvidenceVersions];
      }
    } else if (input.action === 'verify') {
      if (input.actorId === row.from_actor_id) {
        throw new DomainError('RECUSAL_CONFLICT', '发起方不得自行验收本人提交的交接结果', {
          operation: 'handover.respond',
        });
      }
      nextStatus = 'verified';
      nextMatterStatus = 'resolved';
      patch.verifierActorId = input.actorId;
      patch.verdictNote = input.note;
    }

    const [updated] = await tx
      .update(matterHandovers)
      .set({ status: nextStatus, ...patch })
      .where(eq(matterHandovers.id, row.id))
      .returning();

    await tx
      .update(operatingMatters)
      .set({ status: nextMatterStatus, updatedAt: now })
      .where(eq(operatingMatters.id, row.matter_id));

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: `matter_handover.${input.action}`,
      targetType: 'matter_handover',
      targetId: row.id,
      outcome: 'allowed',
      reason: input.note || null,
      metadata: { matterId: row.matter_id, nextStatus, nextMatterStatus },
    });
    return updated!;
  });
}

export async function schedulePersistedRevisitJob(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    mandateId: string;
    parentReviewId?: string | null;
    triggerVersion: number;
    triggerKind?: 'scheduled_window' | 'evidence_changed' | 'handover_completed' | 'manual_recheck';
    dueAt: Date;
  },
) {
  const [created] = await db
    .insert(portfolioRevisitJobs)
    .values({
      enterpriseId: input.enterpriseId,
      mandateId: input.mandateId,
      parentReviewId: input.parentReviewId ?? null,
      triggerVersion: input.triggerVersion,
      triggerKind: input.triggerKind ?? 'scheduled_window',
      dueAt: input.dueAt,
      status: 'pending',
    })
    .onConflictDoNothing()
    .returning();
  if (created) return { job: created, deduplicated: false };

  const [existing] = await db
    .select()
    .from(portfolioRevisitJobs)
    .where(
      and(
        eq(portfolioRevisitJobs.enterpriseId, input.enterpriseId),
        eq(portfolioRevisitJobs.mandateId, input.mandateId),
        input.parentReviewId
          ? eq(portfolioRevisitJobs.parentReviewId, input.parentReviewId)
          : isNull(portfolioRevisitJobs.parentReviewId),
        eq(portfolioRevisitJobs.triggerVersion, input.triggerVersion),
      ),
    );
  return { job: existing!, deduplicated: true };
}

/**
 * Executes a persisted portfolio revisit job atomically.
 * Safe under Redis flushes, duplicate triggers, and Worker restarts:
 * produces at most ONE subsequent `portfolio_reviews` row per `(mandate, parentReview, triggerVersion)`.
 */
export async function executeScheduledRevisitJob(
  db: AppDatabase,
  input: {
    jobId: string;
    leaseOwner: string;
    now?: Date;
    cohortWindowPair?: { windowA: CohortWindowSnapshot; windowB: CohortWindowSnapshot };
  },
) {
  const now = input.now ?? new Date();
  const leaseUntil = new Date(now.getTime() + 60_000);

  // 1. Atomically claim pending or lease-expired job
  const claimed = await db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT * FROM portfolio_revisit_jobs WHERE id = ${input.jobId} FOR UPDATE`,
    );
    const row = locked.rows[0] as
      | {
          id: string;
          enterprise_id: string;
          mandate_id: string;
          parent_review_id: string | null;
          trigger_version: number;
          status: string;
          lease_expires_at: Date | string | null;
          generation: number;
          result_review_id: string | null;
        }
      | undefined;
    if (!row) return null;
    if (row.status === 'completed' || row.status === 'cancelled' || row.status === 'paused') {
      return { alreadyTerminal: true as const, row };
    }
    const liveLease =
      row.status === 'claimed' &&
      row.lease_expires_at &&
      new Date(row.lease_expires_at).getTime() > now.getTime();
    if (liveLease) return { busy: true as const };

    const [updated] = await tx
      .update(portfolioRevisitJobs)
      .set({
        status: 'claimed',
        leaseOwner: input.leaseOwner,
        leaseExpiresAt: leaseUntil,
        generation: Number(row.generation) + 1,
        updatedAt: now,
      })
      .where(eq(portfolioRevisitJobs.id, row.id))
      .returning();
    return { alreadyTerminal: false as const, busy: false as const, job: updated! };
  });

  if (!claimed || 'busy' in claimed && claimed.busy) return { status: 'skipped_busy' as const };
  if (claimed.alreadyTerminal) {
    return { status: 'already_terminal' as const, resultReviewId: claimed.row.result_review_id };
  }

  const job = claimed.job;
  const enterpriseId = job.enterpriseId;

  // 2. Re-verify mandate, clock, control revision, authority, ledger, conversions & open matters
  const [mandate] = await db
    .select()
    .from(operatingMandates)
    .where(and(eq(operatingMandates.id, job.mandateId), eq(operatingMandates.enterpriseId, enterpriseId)));
  if (!mandate || mandate.status !== 'active') {
    await db
      .update(portfolioRevisitJobs)
      .set({
        status: 'cancelled',
        stopOrPauseReason: `授权已处于 ${mandate?.status ?? 'missing'} 状态`,
        updatedAt: now,
      })
      .where(eq(portfolioRevisitJobs.id, job.id));
    return { status: 'cancelled_mandate_inactive' as const };
  }

  const clock = await verifyAndAdvanceEnterpriseClock(db, enterpriseId, now);
  const controlRevision = await getEnterpriseControlRevision(db, enterpriseId);
  const projectCodes = mandate.projectCodesJson ?? [];
  const primaryProject = projectCodes[0] ?? '*';

  const planAuth = await verifyEffectiveDutyAuthority(db, enterpriseId, {
    projectCode: primaryProject,
    dutyKey: 'plan',
    now,
  });

  const [entRow, projRows, resRows, convRows, campRows, ledgerRows, maxRoundRow] = await Promise.all([
    db.select().from(enterprises).where(eq(enterprises.id, enterpriseId)),
    db
      .select()
      .from(projects)
      .where(and(eq(projects.enterpriseId, enterpriseId), inArray(projects.code, projectCodes))),
    db
      .select()
      .from(budgetReservations)
      .where(and(eq(budgetReservations.enterpriseId, enterpriseId), sql`${budgetReservations.status} IN ('reserved','settled','reconcile_required')`)),
    db
      .select({
        projectCode: campaigns.projectCode,
        eventKind: campaignConversions.eventKind,
        isSampleOrTest: campaignConversions.isSampleOrTest,
      })
      .from(campaignConversions)
      .innerJoin(campaigns, eq(campaignConversions.campaignId, campaigns.id))
      .where(and(eq(campaignConversions.enterpriseId, enterpriseId), inArray(campaigns.projectCode, projectCodes))),
    db
      .select({ id: campaigns.id, projectCode: campaigns.projectCode, status: campaigns.status })
      .from(campaigns)
      .where(and(eq(campaigns.enterpriseId, enterpriseId), inArray(campaigns.projectCode, projectCodes))),
    db
      .select()
      .from(ledgerEntries)
      .where(and(eq(ledgerEntries.enterpriseId, enterpriseId), inArray(ledgerEntries.projectCode, projectCodes))),
    db
      .select({ maxRound: sql<number>`coalesce(max(${portfolioReviews.roundNo}), 0)` })
      .from(portfolioReviews)
      .where(eq(portfolioReviews.enterpriseId, enterpriseId)),
  ]);

  const companyCap = entRow[0]?.companyBudgetLimit ?? mandate.budgetCapUnits;
  const companyCommitted = resRows.reduce((s, r) => s + Number(r.units), 0);
  const companyRemaining = Math.max(0, companyCap - companyCommitted);

  const cohortDelta = input.cohortWindowPair
    ? evaluateCohortWindowDelta(input.cohortWindowPair.windowA, input.cohortWindowPair.windowB)
    : null;

  const projectStates: PortfolioProjectState[] = projRows.map((p) => {
    const pRes = resRows.filter((r) => r.projectCode === p.code);
    const committed = pRes.reduce((s, r) => s + Number(r.units), 0);
    const pConv = convRows.filter((c) => c.projectCode === p.code && !c.isSampleOrTest);
    const countKind = (k: string) => pConv.filter((c) => c.eventKind === k).length;
    const pLed = ledgerRows.filter((l) => l.projectCode === p.code);
    const unsettled = campRows.filter((c) => c.projectCode === p.code && c.status === 'published').length -
      new Set(pLed.map((l) => l.campaignId)).size;
    return {
      projectCode: p.code,
      projectName: p.name,
      successMetricMode: (p.successMetricMode as MandateMetricMode) ?? 'autonomous_trial_save',
      budgetLimit: p.budgetLimit,
      committedUnits: committed,
      targetCount: p.targetCount,
      registeredCount: countKind('valid_registration'),
      startedCount: countKind('trial_started'),
      autonomousSaveCount: countKind('autonomous_save'),
      assistedSaveCount: countKind('assisted_save'),
      leadReservationCount: countKind('lead_reservation'),
      unsettledPendingActions: Math.max(0, unsettled),
      hasActiveAnomaly: Boolean(cohortDelta?.needsInquiry),
      isHeldOrStopped: !planAuth.ok,
      holdReason: !planAuth.ok ? planAuth.message : undefined,
    };
  });

  const expiredOrMaxRounds =
    now.getTime() >= mandate.expiresAt.getTime() || mandate.completedRounds >= mandate.maxRounds;

  let evalResult = evaluatePortfolioNextRound({
    companyRemainingQuota: companyRemaining,
    projects: projectStates,
    anomalyRequiresPause: Boolean(cohortDelta?.needsInquiry),
  });

  if (clock.clockDegraded || expiredOrMaxRounds || !planAuth.ok) {
    evalResult = {
      decisionKind: expiredOrMaxRounds ? 'stop_completed' : 'pause_new_actions',
      selectedProjectCode: null,
      reason: clock.clockDegraded
        ? `时钟回拨降级（P0-03），暂停自动推进：${clock.reason ?? ''}`
        : expiredOrMaxRounds
          ? '经营授权到期或已达最大轮次上限，停止新增动作并保留未结事项'
          : `经营主责不可用，暂停自动推进：${!planAuth.ok ? planAuth.message : '未知原因'}`,
      stopCondition: '待人工核查或重新授权',
      rejectedAlternatives: evalResult.rejectedAlternatives,
      requiresHumanL3: true,
    };
  }

  const unknownRevenueCount = ledgerRows.filter((l) => l.revenueStatus === 'unknown').length;
  const roundNo = Number(maxRoundRow[0]?.maxRound ?? 0) + 1;
  const nextRevisitAt =
    evalResult.decisionKind !== 'stop_completed' && mandate.completedRounds + 1 < mandate.maxRounds && now.getTime() < mandate.expiresAt.getTime()
      ? new Date(now.getTime() + mandate.windowDurationSeconds * 1000)
      : null;

  const coordinatorActorId = planAuth.ok
    ? planAuth.executor.id
    : (
        await db
          .select({ id: actors.id })
          .from(actors)
          .where(eq(actors.enterpriseId, enterpriseId))
          .limit(1)
      )[0]?.id;
  if (!coordinatorActorId) {
    await db
      .update(portfolioRevisitJobs)
      .set({ status: 'paused', stopOrPauseReason: '缺少可用的协调主体记录', updatedAt: now })
      .where(eq(portfolioRevisitJobs.id, job.id));
    return { status: 'paused_no_actor' as const };
  }

  const created = await db.transaction(async (tx) => {
    const [review] = await tx
      .insert(portfolioReviews)
      .values({
        enterpriseId,
        mandateId: mandate.id,
        parentReviewId: job.parentReviewId,
        roundNo,
        coordinatorActorId,
        focusNote: evalResult.reason,
        triggerCondition: job.triggerKind,
        decisionKind: evalResult.decisionKind,
        selectedProjectCode: evalResult.selectedProjectCode,
        rejectedAlternativesJson: evalResult.rejectedAlternatives as unknown as Record<string, unknown>[],
        evidenceDeltaJson: (cohortDelta ?? { projectStates }) as unknown as Record<string, unknown>,
        responsibleSnapshotJson: planAuth.ok
          ? { lead: planAuth.lead.id, executor: planAuth.executor.id, usedExecuteSeat: planAuth.usedExecuteSeat }
          : { blocked: planAuth.code, reason: planAuth.message },
        followupSnapshotJson: { stopCondition: evalResult.stopCondition },
        costSnapshotJson: { companyCap, companyCommitted, companyRemaining, unknownRevenueCount },
        controlRevision,
        triggeredBy: 'autonomous_revisit',
        recommendationsJson: evalResult.rejectedAlternatives as unknown as Record<string, unknown>[],
        requiresHumanDecision: evalResult.requiresHumanL3,
        nextRevisitAt,
        createdByUserId: mandate.authorizedByUserId,
      })
      .returning();
    if (!review) throw new DomainError('PERMANENT_FAILURE', '写入跨轮复查决定失败', { operation: 'revisit.execute' });

    await tx
      .update(operatingMandates)
      .set({
        completedRounds: mandate.completedRounds + 1,
        status: evalResult.decisionKind === 'stop_completed' ? 'completed' : mandate.status,
        updatedAt: now,
      })
      .where(eq(operatingMandates.id, mandate.id));

    await tx
      .update(portfolioRevisitJobs)
      .set({
        status: 'completed',
        resultReviewId: review.id,
        updatedAt: now,
      })
      .where(eq(portfolioRevisitJobs.id, job.id));

    if (cohortDelta?.needsInquiry) {
      await tx.insert(operatingMatters).values({
        enterpriseId,
        mandateId: mandate.id,
        projectCode: primaryProject,
        originDecisionId: review.id,
        matterKind: 'cohort_anomaly',
        problemStatement: `S07 观察窗自主完成率下降 ${cohortDelta.deltas.overallRateDeltaPctPoints} 个百分点，建议优先核查「${cohortDelta.recommendedInquiryStage ?? '保存'}」环节`,
        status: 'awaiting_intake',
        ownerDutyKey: 'growth',
        revisitCondition: evalResult.stopCondition,
        dueAt: nextRevisitAt,
      });
    }

    if (nextRevisitAt) {
      await tx
        .insert(portfolioRevisitJobs)
        .values({
          enterpriseId,
          mandateId: mandate.id,
          parentReviewId: review.id,
          triggerVersion: 1,
          triggerKind: 'scheduled_window',
          dueAt: nextRevisitAt,
          status: 'pending',
        })
        .onConflictDoNothing();
    }

    await appendAuditLog(tx, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'system',
      actorId: `revisit-worker:${input.leaseOwner}`,
      action: 'portfolio.autonomous_revisited',
      targetType: 'portfolio_review',
      targetId: review.id,
      outcome: 'allowed',
      metadata: {
        mandateId: mandate.id,
        roundNo,
        decisionKind: evalResult.decisionKind,
        selectedProjectCode: evalResult.selectedProjectCode,
        requiresHumanL3: evalResult.requiresHumanL3,
      },
    });
    return review;
  });

  return { status: 'completed' as const, review: created };
}

/**
 * Worker startup & periodic DB scanner: guarantees due or lease-expired persisted
 * revisit jobs resume reliably even after Redis flushes or Worker restarts.
 */
export async function recoverDueRevisitJobs(
  db: AppDatabase,
  leaseOwner: string,
  now: Date = new Date(),
  limit = 20,
) {
  const dueRows = await db
    .select({ id: portfolioRevisitJobs.id })
    .from(portfolioRevisitJobs)
    .where(
      or(
        and(eq(portfolioRevisitJobs.status, 'pending'), lte(portfolioRevisitJobs.dueAt, now)),
        and(eq(portfolioRevisitJobs.status, 'claimed'), lte(portfolioRevisitJobs.leaseExpiresAt, now)),
      ),
    )
    .limit(limit);

  const results = [];
  for (const row of dueRows) {
    results.push(await executeScheduledRevisitJob(db, { jobId: row.id, leaseOwner, now }));
  }
  return results;
}

/**
 * S08 three-branch triage helper for identical user feedback ("提交后找不到简报").
 * Keeps all branches anchored to one `operating_matters` row:
 * - `telemetry_missing`: checks original save ID without fabricating a fake resubmit
 * - `product_defect`: dispatches to T01 (stays awaiting_intake if plugin off or T01 vacant)
 * - `claim_mismatch`: routes to A07 -> A04 -> A09
 * - `feature_request`: rejects T01 repair dispatch and routes to active A01(product) lead
 */
export async function triageS08Feedback(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    mandateId?: string | null;
    projectCode: string;
    feedbackText: string;
    evidenceBranch: 'telemetry_missing' | 'product_defect' | 'claim_mismatch' | 'feature_request';
    productSaveId?: string;
    customerLabel: string;
    repairActorId?: string;
  },
) {
  if (input.evidenceBranch === 'telemetry_missing') {
    const matter = await createOperatingMatter(db, {
      enterpriseId: input.enterpriseId,
      mandateId: input.mandateId ?? null,
      projectCode: input.projectCode,
      matterKind: 'telemetry_missing',
      problemStatement: `${input.feedbackText}（核对原保存号 ${input.productSaveId ?? '待提供'}，严禁重复提交制造假成功）`,
      ownerDutyKey: 'growth',
      sourceEvidenceVersions: input.productSaveId ? [{ productSaveId: input.productSaveId }] : [],
    });
    return { branch: input.evidenceBranch, matter, dispatchedToRepair: false };
  }

  if (input.evidenceBranch === 'claim_mismatch') {
    const posAuth = await verifyEffectiveDutyAuthority(db, input.enterpriseId, {
      projectCode: input.projectCode,
      dutyKey: 'position',
    });
    const matter = await createOperatingMatter(db, {
      enterpriseId: input.enterpriseId,
      mandateId: input.mandateId ?? null,
      projectCode: input.projectCode,
      matterKind: 'claim_revision',
      problemStatement: `${input.feedbackText}（产品正常但宣传承诺不符，交 A07 核对→A04 改稿→A09 独审）`,
      ownerDutyKey: 'position',
      ownerActorId: posAuth.ok ? posAuth.executor.id : null,
    });
    return { branch: input.evidenceBranch, matter, dispatchedToRepair: false };
  }

  if (input.evidenceBranch === 'feature_request') {
    const ticket = await createSupportTicket(db, {
      enterpriseId: input.enterpriseId,
      userId: input.userId,
      projectCode: input.projectCode,
      kind: 'feature_request',
      customerLabel: input.customerLabel,
      sanitizedCase: input.feedbackText,
    });
    const prodAuth = await verifyEffectiveDutyAuthority(db, input.enterpriseId, {
      projectCode: input.projectCode,
      dutyKey: 'product',
    });
    const matter = await createOperatingMatter(db, {
      enterpriseId: input.enterpriseId,
      mandateId: input.mandateId ?? null,
      projectCode: input.projectCode,
      matterKind: 'feature_request',
      problemStatement: `${input.feedbackText}（新增产品需求，拒派 T01 维修，转 A01 product 主责评估）`,
      ownerDutyKey: 'product',
      ownerActorId: prodAuth.ok ? prodAuth.executor.id : null,
      linkedTicketId: ticket.id,
    });
    return { branch: input.evidenceBranch, ticket, matter, dispatchedToRepair: false };
  }

  // product_defect branch
  const ticket = await createSupportTicket(db, {
    enterpriseId: input.enterpriseId,
    userId: input.userId,
    projectCode: input.projectCode,
    kind: 'defect',
    customerLabel: input.customerLabel,
    sanitizedCase: input.feedbackText,
  });
  const [plugin] = await db
    .select()
    .from(enterprisePlugins)
    .where(and(eq(enterprisePlugins.enterpriseId, input.enterpriseId), eq(enterprisePlugins.pluginKey, 'technical_repair')));
  const techAuth = await verifyEffectiveDutyAuthority(db, input.enterpriseId, {
    projectCode: input.projectCode,
    dutyKey: 'technical',
  });

  let dispatchedToRepair = false;
  if (plugin?.enabled && techAuth.ok) {
    await dispatchTicketRepair(db, {
      enterpriseId: input.enterpriseId,
      userId: input.userId,
      ticketId: ticket.id,
      repairActorId: input.repairActorId ?? techAuth.executor.id,
    });
    dispatchedToRepair = true;
  }

  const matter = await createOperatingMatter(db, {
    enterpriseId: input.enterpriseId,
    mandateId: input.mandateId ?? null,
    projectCode: input.projectCode,
    matterKind: 'defect_repair',
    problemStatement: dispatchedToRepair
      ? `${input.feedbackText}（已派 T01 技术接件，待修复→A09 独检→原用户复验）`
      : `${input.feedbackText}（技术插件未启用或 T01 缺岗，保持待接件由 A01 协调，严禁代办）`,
    ownerDutyKey: dispatchedToRepair ? 'technical' : 'plan',
    ownerActorId: dispatchedToRepair && techAuth.ok ? (input.repairActorId ?? techAuth.executor.id) : null,
    linkedTicketId: ticket.id,
  });
  return { branch: input.evidenceBranch, ticket, matter, dispatchedToRepair };
}
