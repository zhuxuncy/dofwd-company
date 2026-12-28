import { DomainError, type ActorKind, type HandoverStage, type TicketKind, type TicketStatus } from '@dofwd-company/contracts';
import {
  actors,
  businessHandovers,
  campaignConversions,
  campaigns,
  enterprisePlugins,
  ledgerEntries,
  portfolioReviews,
  projects,
  researchReports,
  roleBindings,
  supportTickets,
  controlStops,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, sql } from 'drizzle-orm';
import {
  checkDutyAuthority,
  isScopeStopped,
  scopeContains,
  type RuleActor,
  type RuleBinding,
  type RuleStop,
} from './control-rules.js';
import { appendAuditLog } from './control-service.js';
import {
  computePortfolioRecommendations,
  deduplicateResearchSources,
  evaluateCustomerRetest,
  evaluateHandoverAcceptance,
  evaluateQaVerification,
  evaluateRepairDispatch,
  type RawResearchSource,
} from './operations-rules.js';
import { getEnterpriseBudgetSummary } from './quota-service.js';

export const TECHNICAL_REPAIR_PLUGIN_KEY = 'technical_repair';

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

async function loadGovernanceActors(db: AppDatabase, enterpriseId: string) {
  const [actorRows, bindingRows, stopRows] = await Promise.all([
    db.select().from(actors).where(eq(actors.enterpriseId, enterpriseId)),
    db.select().from(roleBindings).where(and(eq(roleBindings.enterpriseId, enterpriseId), eq(roleBindings.status, 'active'))),
    db.select().from(controlStops).where(and(eq(controlStops.enterpriseId, enterpriseId), eq(controlStops.active, true))),
  ]);
  return {
    ruleActors: actorRows.map(toRuleActor),
    ruleBindings: bindingRows.map(toRuleBinding),
    ruleStops: stopRows.map(toRuleStop),
  };
}

function assertNotStopped(ruleStops: readonly RuleStop[], projectCode: string, operation: string) {
  const stop = isScopeStopped(ruleStops, projectCode);
  if (stop) {
    throw new DomainError('EMERGENCY_STOPPED', `项目处于紧急停派状态：${stop.reason}`, { operation });
  }
}

/* --- A01 Portfolio Reviews --- */

export async function listPortfolioReviews(db: AppDatabase, enterpriseId: string) {
  return db
    .select()
    .from(portfolioReviews)
    .where(eq(portfolioReviews.enterpriseId, enterpriseId))
    .orderBy(desc(portfolioReviews.roundNo))
    .limit(50);
}

export async function runPortfolioReview(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    focusNote?: string;
    triggerCondition: string;
    revisitDelaySeconds: number;
  },
) {
  const { ruleActors, ruleBindings, ruleStops } = await loadGovernanceActors(db, input.enterpriseId);
  const auth = checkDutyAuthority({
    projectCode: '*',
    dutyKey: 'plan',
    relation: 'lead',
    now: new Date(),
    bindings: ruleBindings,
    actors: ruleActors,
    stops: ruleStops,
  });
  if (!auth.ok) {
    throw new DomainError(auth.code === 'EMERGENCY_STOPPED' ? 'EMERGENCY_STOPPED' : 'CONFLICT', auth.message, {
      operation: 'portfolio.review',
    });
  }

  const [budgetSummary, projectRows, convAgg, ledgerAgg, maxRoundRow] = await Promise.all([
    getEnterpriseBudgetSummary(db, input.enterpriseId),
    db
      .select({ code: projects.code, successMetricMode: projects.successMetricMode })
      .from(projects)
      .where(eq(projects.enterpriseId, input.enterpriseId)),
    db
      .select({
        projectCode: campaigns.projectCode,
        eventKind: campaignConversions.eventKind,
        total: sql<number>`count(${campaignConversions.id})`,
      })
      .from(campaignConversions)
      .innerJoin(campaigns, eq(campaignConversions.campaignId, campaigns.id))
      .where(eq(campaignConversions.enterpriseId, input.enterpriseId))
      .groupBy(campaigns.projectCode, campaignConversions.eventKind),
    db
      .select({
        projectCode: ledgerEntries.projectCode,
        entryCount: sql<number>`count(${ledgerEntries.id})`,
        netTotal: sql<number>`coalesce(sum(${ledgerEntries.netValueUnits}), 0)`,
        unknownRevenueCount: sql<number>`count(*) filter (where ${ledgerEntries.revenueStatus} = 'unknown')`,
      })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.enterpriseId, input.enterpriseId))
      .groupBy(ledgerEntries.projectCode),
    db
      .select({ maxRound: sql<number>`coalesce(max(${portfolioReviews.roundNo}), 0)` })
      .from(portfolioReviews)
      .where(eq(portfolioReviews.enterpriseId, input.enterpriseId)),
  ]);

  const metricModeMap = new Map(
    projectRows.map((p) => [
      p.code,
      (p.successMetricMode === 'lead_conversion' ? 'lead_conversion' : 'autonomous_trial_save') as
        | 'autonomous_trial_save'
        | 'lead_conversion',
    ]),
  );
  const convMap = new Map<string, number>();
  for (const row of convAgg) {
    const mode = metricModeMap.get(row.projectCode) ?? 'autonomous_trial_save';
    // In autonomous_trial_save mode, reservations and assisted saves MUST NEVER count as autonomous completions.
    if (mode === 'autonomous_trial_save' && row.eventKind !== 'autonomous_save') continue;
    convMap.set(row.projectCode, (convMap.get(row.projectCode) ?? 0) + Number(row.total));
  }
  const ledgerMap = new Map(
    ledgerAgg.map((r) => [
      r.projectCode,
      {
        entryCount: Number(r.entryCount),
        netTotal: Number(r.netTotal),
        unknownRevenueCount: Number(r.unknownRevenueCount),
      },
    ]),
  );

  const { recommendations, requiresHumanDecision } = computePortfolioRecommendations(
    budgetSummary.projects.map((p) => {
      const ledger = ledgerMap.get(p.projectCode);
      const entryCount = ledger?.entryCount ?? 0;
      return {
        projectCode: p.projectCode,
        projectName: p.projectName,
        budgetLimit: p.budgetLimit,
        committedUnits: p.committedUnits,
        conversionCount: convMap.get(p.projectCode) ?? 0,
        netValueUnits: entryCount > 0 ? (ledger?.netTotal ?? 0) : null,
        ledgerEntryCount: entryCount,
        unknownRevenueCount: ledger?.unknownRevenueCount ?? 0,
        successMetricMode: metricModeMap.get(p.projectCode) ?? 'autonomous_trial_save',
      };
    }),
  );

  const roundNo = Number(maxRoundRow[0]?.maxRound ?? 0) + 1;
  const nextRevisitAt =
    input.revisitDelaySeconds > 0 ? new Date(Date.now() + input.revisitDelaySeconds * 1000) : null;

  const [created] = await db.transaction(async (tx) => {
    const rows = await tx
      .insert(portfolioReviews)
      .values({
        enterpriseId: input.enterpriseId,
        roundNo,
        coordinatorActorId: auth.actor.id,
        focusNote: input.focusNote ?? null,
        triggerCondition: input.triggerCondition,
        recommendationsJson: recommendations as unknown as Record<string, unknown>[],
        requiresHumanDecision,
        nextRevisitAt,
        createdByUserId: input.userId,
      })
      .returning();
    if (!rows[0]) throw new DomainError('PERMANENT_FAILURE', '写入复盘记录失败', { operation: 'portfolio.review' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'portfolio.reviewed',
      targetType: 'portfolio_review',
      targetId: rows[0].id,
      outcome: 'allowed',
      metadata: { roundNo, requiresHumanDecision, revisitDelaySeconds: input.revisitDelaySeconds },
    });
    return rows;
  });

  return { review: created!, revisitDelaySeconds: input.revisitDelaySeconds };
}

/* --- A02 Research Reports --- */

export async function listResearchReports(db: AppDatabase, enterpriseId: string) {
  return db
    .select()
    .from(researchReports)
    .where(eq(researchReports.enterpriseId, enterpriseId))
    .orderBy(desc(researchReports.createdAt))
    .limit(50);
}

export async function createResearchReport(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    projectCode?: string | null;
    topic: string;
    summary: string;
    sources: RawResearchSource[];
    counterEvidence: string;
    uncertaintyNote: string;
  },
) {
  const { ruleActors, ruleBindings, ruleStops } = await loadGovernanceActors(db, input.enterpriseId);
  const scope = input.projectCode?.trim() || '*';
  const auth = checkDutyAuthority({
    projectCode: scope,
    dutyKey: 'research',
    relation: 'lead',
    now: new Date(),
    bindings: ruleBindings,
    actors: ruleActors,
    stops: ruleStops,
  });
  if (!auth.ok) {
    throw new DomainError(auth.code === 'EMERGENCY_STOPPED' ? 'EMERGENCY_STOPPED' : 'CONFLICT', auth.message, {
      operation: 'research.create',
    });
  }

  const dedup = deduplicateResearchSources(input.sources);
  const [created] = await db.transaction(async (tx) => {
    const rows = await tx
      .insert(researchReports)
      .values({
        enterpriseId: input.enterpriseId,
        projectCode: input.projectCode?.trim() || null,
        researcherActorId: auth.actor.id,
        topic: input.topic,
        summary: input.summary,
        sourcesJson: dedup.deduped,
        rawSourceCount: dedup.rawCount,
        dedupedSourceCount: dedup.dedupedCount,
        counterEvidence: input.counterEvidence,
        uncertaintyNote: input.uncertaintyNote,
        canApproveSpec: false,
        createdByUserId: input.userId,
      })
      .returning();
    if (!rows[0]) throw new DomainError('PERMANENT_FAILURE', '创建研究报告失败', { operation: 'research.create' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'research.created',
      targetType: 'research_report',
      targetId: rows[0].id,
      outcome: 'allowed',
      metadata: { rawSourceCount: dedup.rawCount, dedupedSourceCount: dedup.dedupedCount },
    });
    return rows;
  });
  return created!;
}

/* --- A06 Business Handovers --- */

export async function listHandovers(db: AppDatabase, enterpriseId: string) {
  return db
    .select()
    .from(businessHandovers)
    .where(eq(businessHandovers.enterpriseId, enterpriseId))
    .orderBy(desc(businessHandovers.createdAt))
    .limit(100);
}

export async function createHandover(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    projectCode: string;
    customerName: string;
    stage: HandoverStage;
    amountUnits: number;
    evidenceSummary: string;
    initiatorActorId?: string;
  },
) {
  const { ruleActors, ruleBindings, ruleStops } = await loadGovernanceActors(db, input.enterpriseId);
  assertNotStopped(ruleStops, input.projectCode, 'handover.create');

  let initiator = input.initiatorActorId
    ? ruleActors.find((a) => a.id === input.initiatorActorId && a.active)
    : undefined;
  if (!initiator) {
    const auth = checkDutyAuthority({
      projectCode: input.projectCode,
      dutyKey: 'business',
      relation: 'lead',
      now: new Date(),
      bindings: ruleBindings,
      actors: ruleActors,
      stops: ruleStops,
    });
    if (!auth.ok) {
      throw new DomainError('CONFLICT', auth.message, { operation: 'handover.create' });
    }
    initiator = auth.actor;
  }

  const [created] = await db.transaction(async (tx) => {
    const rows = await tx
      .insert(businessHandovers)
      .values({
        enterpriseId: input.enterpriseId,
        projectCode: input.projectCode,
        customerName: input.customerName,
        stage: input.stage,
        amountUnits: input.amountUnits,
        evidenceSummary: input.evidenceSummary,
        initiatorActorId: initiator.id,
        status: 'pending',
        createdByUserId: input.userId,
      })
      .returning();
    if (!rows[0]) throw new DomainError('PERMANENT_FAILURE', '创建商务交接失败', { operation: 'handover.create' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'handover.created',
      targetType: 'business_handover',
      targetId: rows[0].id,
      outcome: 'allowed',
      metadata: { stage: input.stage, initiatorActorId: initiator.id, customerName: input.customerName },
    });
    return rows;
  });
  return created!;
}

export async function decideHandover(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    handoverId: string;
    userId: string;
    recipientActorId: string;
    decision: 'accepted' | 'rejected';
    note: string;
  },
) {
  const { ruleActors, ruleStops } = await loadGovernanceActors(db, input.enterpriseId);
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(businessHandovers)
      .where(and(eq(businessHandovers.id, input.handoverId), eq(businessHandovers.enterpriseId, input.enterpriseId)));
    if (!existing) throw new DomainError('NOT_FOUND', '商务交接单不存在', { operation: 'handover.decide' });
    assertNotStopped(ruleStops, existing.projectCode, 'handover.decide');
    if (existing.status !== 'pending') {
      throw new DomainError('CONFLICT', `该交接单已处于 ${existing.status} 状态`, { operation: 'handover.decide' });
    }

    const recipient = ruleActors.find((a) => a.id === input.recipientActorId && a.active);
    if (!recipient) throw new DomainError('NOT_FOUND', '接收主体不存在或已停用', { operation: 'handover.decide' });

    const recusal = evaluateHandoverAcceptance({
      initiatorActorId: existing.initiatorActorId,
      recipientActorId: recipient.id,
      actors: ruleActors,
    });
    if (!recusal.ok) {
      throw new DomainError('RECUSAL_CONFLICT', recusal.reason ?? '发起人不得代接', { operation: 'handover.decide' });
    }

    // Atomic conditional update guarantees strictly one winner when accept/reject race concurrently.
    const [updated] = await tx
      .update(businessHandovers)
      .set({
        recipientActorId: recipient.id,
        status: input.decision,
        decisionNote: input.note,
        decidedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(businessHandovers.id, existing.id),
          eq(businessHandovers.enterpriseId, input.enterpriseId),
          eq(businessHandovers.status, 'pending'),
        ),
      )
      .returning();
    if (!updated) {
      throw new DomainError('CONFLICT', '该交接单已被其他请求处理，请刷新后查看最新状态', {
        operation: 'handover.decide',
      });
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: `handover.${input.decision}`,
      targetType: 'business_handover',
      targetId: updated.id,
      outcome: 'allowed',
      reason: input.note,
      metadata: { initiatorActorId: existing.initiatorActorId, recipientActorId: recipient.id },
    });
    return updated;
  });
}

/* --- A08 + T01 + A09(quality) + Customer Retest --- */

export async function listSupportTickets(db: AppDatabase, enterpriseId: string) {
  return db
    .select()
    .from(supportTickets)
    .where(eq(supportTickets.enterpriseId, enterpriseId))
    .orderBy(desc(supportTickets.updatedAt))
    .limit(100);
}

export async function createSupportTicket(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    projectCode: string;
    kind: TicketKind;
    customerLabel: string;
    sanitizedCase: string;
    triageActorId?: string;
  },
) {
  const { ruleActors, ruleBindings, ruleStops } = await loadGovernanceActors(db, input.enterpriseId);
  assertNotStopped(ruleStops, input.projectCode, 'ticket.create');

  let triage = input.triageActorId
    ? ruleActors.find((a) => a.id === input.triageActorId && a.active)
    : undefined;
  if (!triage) {
    const auth = checkDutyAuthority({
      projectCode: input.projectCode,
      dutyKey: 'support',
      relation: 'lead',
      now: new Date(),
      bindings: ruleBindings,
      actors: ruleActors,
      stops: ruleStops,
    });
    if (!auth.ok) throw new DomainError('CONFLICT', auth.message, { operation: 'ticket.create' });
    triage = auth.actor;
  }

  const [created] = await db.transaction(async (tx) => {
    const rows = await tx
      .insert(supportTickets)
      .values({
        enterpriseId: input.enterpriseId,
        projectCode: input.projectCode,
        kind: input.kind,
        customerLabel: input.customerLabel,
        sanitizedCase: input.sanitizedCase,
        status: 'triaged',
        triageActorId: triage.id,
        createdByUserId: input.userId,
      })
      .returning();
    if (!rows[0]) throw new DomainError('PERMANENT_FAILURE', '创建工单失败', { operation: 'ticket.create' });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'ticket.triaged',
      targetType: 'support_ticket',
      targetId: rows[0].id,
      outcome: 'allowed',
      metadata: { kind: input.kind, projectCode: input.projectCode },
    });
    return rows;
  });
  return created!;
}

export async function dispatchTicketRepair(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    ticketId: string;
    userId: string;
    repairActorId?: string;
    note?: string;
  },
) {
  const { ruleActors, ruleBindings, ruleStops } = await loadGovernanceActors(db, input.enterpriseId);
  const [plugin] = await db
    .select()
    .from(enterprisePlugins)
    .where(and(eq(enterprisePlugins.enterpriseId, input.enterpriseId), eq(enterprisePlugins.pluginKey, TECHNICAL_REPAIR_PLUGIN_KEY)));
  const pluginEnabled = Boolean(plugin?.enabled);

  return db.transaction(async (tx) => {
    const [ticket] = await tx
      .select()
      .from(supportTickets)
      .where(and(eq(supportTickets.id, input.ticketId), eq(supportTickets.enterpriseId, input.enterpriseId)));
    if (!ticket) throw new DomainError('NOT_FOUND', '客服工单不存在', { operation: 'ticket.dispatch' });
    assertNotStopped(ruleStops, ticket.projectCode, 'ticket.dispatch');

    const check = evaluateRepairDispatch({
      ticketKind: ticket.kind as TicketKind,
      ticketStatus: ticket.status as TicketStatus,
      pluginEnabled,
    });
    if (!check.ok) {
      throw new DomainError('CONFLICT', check.reason ?? '不允许派修', { operation: 'ticket.dispatch' });
    }

    let repairActor = input.repairActorId
      ? ruleActors.find((a) => a.id === input.repairActorId && a.active)
      : undefined;
    if (!repairActor) {
      const auth = checkDutyAuthority({
        projectCode: ticket.projectCode,
        dutyKey: 'technical',
        relation: 'lead',
        now: new Date(),
        bindings: ruleBindings,
        actors: ruleActors,
        stops: ruleStops,
      });
      if (!auth.ok) throw new DomainError('CONFLICT', auth.message, { operation: 'ticket.dispatch' });
      repairActor = auth.actor;
    }

    const [updated] = await tx
      .update(supportTickets)
      .set({ repairActorId: repairActor.id, status: 'in_repair', updatedAt: new Date() })
      .where(eq(supportTickets.id, ticket.id))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'ticket.dispatched_repair',
      targetType: 'support_ticket',
      targetId: ticket.id,
      outcome: 'allowed',
      reason: input.note ?? null,
      metadata: { repairActorId: repairActor.id },
    });
    return updated!;
  });
}

export async function submitTicketRepair(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    ticketId: string;
    userId: string;
    repairActorId?: string;
    repairEvidence: string;
    impactScope: string;
    rollbackPlan: string;
  },
) {
  return db.transaction(async (tx) => {
    const [ticket] = await tx
      .select()
      .from(supportTickets)
      .where(and(eq(supportTickets.id, input.ticketId), eq(supportTickets.enterpriseId, input.enterpriseId)));
    if (!ticket) throw new DomainError('NOT_FOUND', '工单不存在', { operation: 'ticket.repair' });
    if (ticket.status !== 'in_repair') {
      throw new DomainError('CONFLICT', `当前工单状态 ${ticket.status} 不能提交修复`, { operation: 'ticket.repair' });
    }

    const [updated] = await tx
      .update(supportTickets)
      .set({
        repairActorId: input.repairActorId ?? ticket.repairActorId,
        repairRevision: sql`${supportTickets.repairRevision} + 1`,
        repairEvidence: input.repairEvidence,
        impactScope: input.impactScope,
        rollbackPlan: input.rollbackPlan,
        qaPassed: null,
        qaActorId: null,
        qaNote: null,
        qaVerifiedRevision: null,
        customerRetestConfirmed: null,
        retestVerificationMode: 'pending',
        retestVerifiedRevision: null,
        status: 'awaiting_qa',
        updatedAt: new Date(),
      })
      .where(eq(supportTickets.id, ticket.id))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'ticket.repair_submitted',
      targetType: 'support_ticket',
      targetId: ticket.id,
      outcome: 'allowed',
      metadata: { impactScope: input.impactScope },
    });
    return updated!;
  });
}

export async function submitTicketQa(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    ticketId: string;
    userId: string;
    qaActorId?: string;
    passed: boolean;
    qaNote: string;
  },
) {
  const { ruleActors, ruleBindings, ruleStops } = await loadGovernanceActors(db, input.enterpriseId);
  const now = new Date();
  return db.transaction(async (tx) => {
    const [ticket] = await tx
      .select()
      .from(supportTickets)
      .where(and(eq(supportTickets.id, input.ticketId), eq(supportTickets.enterpriseId, input.enterpriseId)));
    if (!ticket) throw new DomainError('NOT_FOUND', '工单不存在', { operation: 'ticket.qa' });
    assertNotStopped(ruleStops, ticket.projectCode, 'ticket.qa');
    if (ticket.status !== 'awaiting_qa') {
      throw new DomainError('CONFLICT', `当前状态 ${ticket.status} 不处于待质检阶段`, { operation: 'ticket.qa' });
    }

    let qaActor = input.qaActorId
      ? ruleActors.find((a) => a.id === input.qaActorId && a.active)
      : undefined;
    if (!qaActor) {
      const auth = checkDutyAuthority({
        projectCode: ticket.projectCode,
        dutyKey: 'quality',
        relation: 'lead',
        now,
        bindings: ruleBindings,
        actors: ruleActors,
        stops: ruleStops,
      });
      if (!auth.ok) throw new DomainError('CONFLICT', auth.message, { operation: 'ticket.qa' });
      qaActor = auth.actor;
    } else {
      const hasQa = ruleBindings.some(
        (b) =>
          b.actorId === qaActor!.id &&
          b.dutyKey === 'quality' &&
          scopeContains(b.projectScope, ticket.projectCode) &&
          b.effectiveFrom.getTime() <= now.getTime() &&
          now.getTime() < b.effectiveUntil.getTime(),
      );
      if (!hasQa) {
        // Still run recusal check first if the actor happens to be the repair actor, returning a clearer conflict code.
        if (ticket.repairActorId) {
          const rec = evaluateQaVerification({ repairActorId: ticket.repairActorId, qaActorId: qaActor.id, actors: ruleActors });
          if (!rec.ok) throw new DomainError('RECUSAL_CONFLICT', rec.reason ?? '修复人不得自检', { operation: 'ticket.qa' });
        }
        throw new DomainError('FORBIDDEN', `主体「${qaActor.displayName}」未持有有效 quality 质检任职`, {
          operation: 'ticket.qa',
        });
      }
    }

    if (ticket.repairActorId) {
      const recusal = evaluateQaVerification({
        repairActorId: ticket.repairActorId,
        qaActorId: qaActor.id,
        actors: ruleActors,
      });
      if (!recusal.ok) {
        throw new DomainError('RECUSAL_CONFLICT', recusal.reason ?? '修复人不得自检', { operation: 'ticket.qa' });
      }
    }

    const nextStatus = input.passed ? 'awaiting_customer_retest' : 'in_repair';
    const [updated] = await tx
      .update(supportTickets)
      .set({
        qaActorId: qaActor.id,
        qaPassed: input.passed,
        qaNote: input.qaNote,
        qaVerifiedRevision: ticket.repairRevision,
        status: nextStatus,
        updatedAt: now,
      })
      .where(eq(supportTickets.id, ticket.id))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: input.passed ? 'ticket.qa_passed' : 'ticket.qa_failed',
      targetType: 'support_ticket',
      targetId: ticket.id,
      outcome: 'allowed',
      reason: input.qaNote,
      metadata: { qaActorId: qaActor.id, nextStatus },
    });
    return updated!;
  });
}

export async function submitCustomerRetest(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    ticketId: string;
    userId: string;
    confirmed: boolean;
    customerSignoffName: string;
    retestNote: string;
    customerProofRef?: string;
    recordedByInternalProxy?: boolean;
  },
) {
  const { ruleActors } = await loadGovernanceActors(db, input.enterpriseId);
  return db.transaction(async (tx) => {
    const [ticket] = await tx
      .select()
      .from(supportTickets)
      .where(and(eq(supportTickets.id, input.ticketId), eq(supportTickets.enterpriseId, input.enterpriseId)));
    if (!ticket) throw new DomainError('NOT_FOUND', '工单不存在', { operation: 'ticket.retest' });

    if (ticket.qaVerifiedRevision !== null && ticket.qaVerifiedRevision !== ticket.repairRevision) {
      throw new DomainError(
        'CONFLICT',
        `修复版本已更新（当前 v${ticket.repairRevision}，质检版本 v${ticket.qaVerifiedRevision}），请重新独立质检后再复验`,
        { operation: 'ticket.retest' },
      );
    }

    const internalNames = ruleActors
      .filter((a) => a.id === ticket.triageActorId || a.id === ticket.repairActorId)
      .map((a) => a.displayName);

    const check = evaluateCustomerRetest({
      qaPassed: ticket.qaPassed,
      customerSignoffName: input.customerSignoffName,
      internalActorNames: internalNames,
    });
    if (!check.ok) {
      throw new DomainError('CONFLICT', check.reason ?? '客户复验被拒', { operation: 'ticket.retest' });
    }

    const now = new Date();
    const proofRef = input.customerProofRef?.trim() || null;
    // Internal proxy entries remain awaiting customer verification and MUST NOT close the ticket.
    const isInternalProxy = input.recordedByInternalProxy === true;
    const verificationMode = isInternalProxy
      ? 'internal_proxy_pending'
      : proofRef
        ? 'customer_verified'
        : 'signoff_only';
    const nextStatus = isInternalProxy ? 'awaiting_retest' : input.confirmed ? 'closed' : 'reopened';
    const [updated] = await tx
      .update(supportTickets)
      .set({
        customerSignoffName: input.customerSignoffName,
        customerProofRef: proofRef,
        customerRetestConfirmed: isInternalProxy ? null : input.confirmed,
        customerRetestNote: input.retestNote,
        retestVerificationMode: verificationMode,
        retestVerifiedRevision: isInternalProxy ? null : ticket.repairRevision,
        status: nextStatus,
        closedAt: !isInternalProxy && input.confirmed ? now : null,
        updatedAt: now,
      })
      .where(eq(supportTickets.id, ticket.id))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: isInternalProxy
        ? 'ticket.retest_proxy_pending'
        : input.confirmed
          ? 'ticket.closed_after_retest'
          : 'ticket.reopened',
      targetType: 'support_ticket',
      targetId: ticket.id,
      outcome: 'allowed',
      reason: input.retestNote,
      metadata: {
        customerSignoffName: input.customerSignoffName,
        verificationMode,
        customerProofRef: proofRef,
        repairRevision: ticket.repairRevision,
      },
    });
    return updated!;
  });
}
