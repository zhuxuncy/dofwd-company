import {
  DomainError,
  type CreateGoalInterventionInput,
  type ExternalReceiptView,
  type GoalInterventionImpactView,
  type GoalInterventionView,
  type VerifyExternalReceiptInput,
} from '@dofwd-company/contracts';
import {
  channelActions,
  controlStops,
  governanceExternalReceipts,
  governanceInterventions,
  operatingAnnotations,
  operatingCycles,
  operatingGoals,
  operatingNodes,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { appendAuditLog } from './control-service.js';

function toReceiptView(row: typeof governanceExternalReceipts.$inferSelect): ExternalReceiptView {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    interventionId: row.interventionId,
    goalId: row.goalId,
    channelActionId: row.channelActionId ?? null,
    channel: row.channel,
    externalRef: row.externalRef,
    receiptStatus: row.receiptStatus,
    note: row.note ?? null,
    verifiedByUserId: row.verifiedByUserId ?? null,
    verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toInterventionView(
  row: typeof governanceInterventions.$inferSelect,
  receipts: ExternalReceiptView[],
): GoalInterventionView {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    goalId: row.goalId,
    intent: row.intent,
    message: row.message,
    responseSummary: row.responseSummary,
    impactSnapshot: (row.impactSnapshotJson ?? {}) as Record<string, unknown>,
    status: row.status,
    controlRevisionAtAction: row.controlRevisionAtAction,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    receipts,
  };
}

export async function assessGoalInterventionImpact(
  db: Pick<AppDatabase, 'select'>,
  enterpriseId: string,
  goalId: string,
): Promise<GoalInterventionImpactView> {
  const [goal] = await db
    .select()
    .from(operatingGoals)
    .where(and(eq(operatingGoals.enterpriseId, enterpriseId), eq(operatingGoals.id, goalId)))
    .limit(1);
  if (!goal) {
    throw new DomainError('NOT_FOUND', '经营目标不存在或不属于当前企业', {
      operation: 'interventions.impact',
    });
  }

  const cycleRows = await db
    .select({ id: operatingCycles.id, status: operatingCycles.status })
    .from(operatingCycles)
    .where(and(eq(operatingCycles.enterpriseId, enterpriseId), eq(operatingCycles.goalId, goalId)));
  const nodeRows = await db
    .select({ status: operatingNodes.status })
    .from(operatingNodes)
    .where(and(eq(operatingNodes.enterpriseId, enterpriseId), eq(operatingNodes.goalId, goalId)));
  const unverifiedReceipts = await db
    .select({ id: governanceExternalReceipts.id })
    .from(governanceExternalReceipts)
    .where(
      and(
        eq(governanceExternalReceipts.enterpriseId, enterpriseId),
        eq(governanceExternalReceipts.goalId, goalId),
        inArray(governanceExternalReceipts.receiptStatus, ['external_unknown', 'pending_check']),
      ),
    );

  const projectCodes = Array.isArray(goal.projectCodesJson) ? goal.projectCodesJson : [];
  const actionRows =
    projectCodes.length > 0
      ? await db
          .select({
            id: channelActions.id,
            channel: channelActions.channel,
            adapterMode: channelActions.adapterMode,
            status: channelActions.status,
            publishedUrl: channelActions.publishedUrl,
            externalPostId: channelActions.externalPostId,
          })
          .from(channelActions)
          .where(
            and(
              eq(channelActions.enterpriseId, enterpriseId),
              inArray(channelActions.projectCode, projectCodes),
              inArray(channelActions.status, ['published', 'exported']),
            ),
          )
          .orderBy(desc(channelActions.createdAt))
          .limit(30)
      : [];

  return {
    goalId: goal.id,
    goalTitle: goal.title,
    status: goal.status,
    controlRevision: goal.controlRevision,
    spentRmb: Number(goal.spentRmb ?? 0),
    budgetCapRmb: Number(goal.budgetCapRmb ?? 0),
    runningNodeCount: nodeRows.filter((n) => n.status === 'running').length,
    pendingNodeCount: nodeRows.filter((n) => n.status === 'pending').length,
    watchingNodeCount: nodeRows.filter((n) => n.status === 'watching').length,
    activeCycleCount: cycleRows.filter((c) => c.status === 'active').length,
    publishedActions: actionRows,
    unverifiedReceiptCount: unverifiedReceipts.length,
  };
}

export async function listGoalInterventions(
  db: AppDatabase,
  enterpriseId: string,
  goalId?: string,
): Promise<{
  interventions: GoalInterventionView[];
  unverifiedReceipts: ExternalReceiptView[];
}> {
  const intConds = [eq(governanceInterventions.enterpriseId, enterpriseId)];
  if (goalId) intConds.push(eq(governanceInterventions.goalId, goalId));

  const recConds = [eq(governanceExternalReceipts.enterpriseId, enterpriseId)];
  if (goalId) recConds.push(eq(governanceExternalReceipts.goalId, goalId));

  const [interventionRows, receiptRows] = await Promise.all([
    db
      .select()
      .from(governanceInterventions)
      .where(and(...intConds))
      .orderBy(desc(governanceInterventions.createdAt))
      .limit(60),
    db
      .select()
      .from(governanceExternalReceipts)
      .where(and(...recConds))
      .orderBy(desc(governanceExternalReceipts.createdAt))
      .limit(120),
  ]);

  const byIntervention = new Map<string, ExternalReceiptView[]>();
  const unverifiedReceipts: ExternalReceiptView[] = [];
  for (const r of receiptRows) {
    const view = toReceiptView(r);
    const list = byIntervention.get(r.interventionId) ?? [];
    list.push(view);
    byIntervention.set(r.interventionId, list);
    if (r.receiptStatus === 'external_unknown' || r.receiptStatus === 'pending_check') {
      unverifiedReceipts.push(view);
    }
  }

  return {
    interventions: interventionRows.map((row) =>
      toInterventionView(row, byIntervention.get(row.id) ?? []),
    ),
    unverifiedReceipts,
  };
}

export const GOAL_STATUS_ZH: Record<string, string> = {
  active: '进行中',
  paused: '已暂停',
  completed: '已完成',
  archived: '已归档',
};

export async function executeGoalIntervention(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    goalId: string;
    userId: string;
    params: CreateGoalInterventionInput;
    customResponseSummary?: string;
    now?: Date;
  },
): Promise<{
  intervention: GoalInterventionView;
  goalStatus: string;
  controlRevision: number;
}> {
  const now = input.now ?? new Date();
  const { intent, message, forceAckUnknownReceipts } = input.params;

  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT id FROM operating_goals WHERE id = ${input.goalId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );

    const [goal] = await tx
      .select()
      .from(operatingGoals)
      .where(
        and(eq(operatingGoals.id, input.goalId), eq(operatingGoals.enterpriseId, input.enterpriseId)),
      )
      .limit(1);
    if (!goal) {
      throw new DomainError('NOT_FOUND', '经营目标不存在或不属于当前企业', {
        operation: 'interventions.execute',
      });
    }

    const impact = await assessGoalInterventionImpact(tx, input.enterpriseId, input.goalId);
    const impactRecord = impact as unknown as Record<string, unknown>;

    // 1. Inquiry / Suggestion: strictly read-only toward goal state & controlRevision (Jeff §05).
    if (intent === 'inquiry' || intent === 'suggestion') {
      const prefix = intent === 'inquiry' ? '状态核实' : '已登记建议（未改变当前方案）';
      const statusLabel = GOAL_STATUS_ZH[goal.status] ?? goal.status;
      const defaultSummary = `${prefix}：当前目标「${statusLabel}」（控制版本 v${goal.controlRevision}），已消耗 ¥${impact.spentRmb.toFixed(2)} / ¥${impact.budgetCapRmb.toFixed(2)}，执行中 ${impact.runningNodeCount} 步、待排期 ${impact.pendingNodeCount} 步、观察中 ${impact.watchingNodeCount} 步，关联外发动作 ${impact.publishedActions.length} 项。`;
      const responseSummary = input.customResponseSummary?.trim() || defaultSummary;

      const [created] = await tx
        .insert(governanceInterventions)
        .values({
          enterpriseId: input.enterpriseId,
          goalId: input.goalId,
          intent,
          message,
          responseSummary,
          impactSnapshotJson: impactRecord,
          status: 'recorded',
          controlRevisionAtAction: goal.controlRevision,
          createdByUserId: input.userId,
          updatedAt: now,
        })
        .returning();

      return {
        intervention: toInterventionView(created!, []),
        goalStatus: goal.status,
        controlRevision: goal.controlRevision,
      };
    }

    // 2. Adjust: record formal adjustment annotation without halting dispatch.
    if (intent === 'adjust') {
      const statusLabel = GOAL_STATUS_ZH[goal.status] ?? goal.status;
      const [created] = await tx
        .insert(governanceInterventions)
        .values({
          enterpriseId: input.enterpriseId,
          goalId: input.goalId,
          intent,
          message,
          responseSummary: `已登记正式调整意见并推送至总控批注列表；当前目标保持「${statusLabel}」，如需立即阻断派发请使用「暂停」。`,
          impactSnapshotJson: impactRecord,
          status: 'completed',
          controlRevisionAtAction: goal.controlRevision,
          createdByUserId: input.userId,
          updatedAt: now,
        })
        .returning();

      await tx.insert(operatingAnnotations).values({
        enterpriseId: input.enterpriseId,
        goalId: input.goalId,
        nodeId: null,
        authorUserId: input.userId,
        stance: 'correct',
        content: `[中途调整] ${message}`,
        promoteAsPrinciple: false,
        status: 'open',
      });

      await appendAuditLog(tx, {
        enterpriseId: input.enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: input.userId,
        action: 'governance_intervention.adjust',
        targetType: 'operating_goal',
        targetId: input.goalId,
        outcome: 'allowed',
        reason: message,
        metadata: { controlRevision: goal.controlRevision },
      });

      return {
        intervention: toInterventionView(created!, []),
        goalStatus: goal.status,
        controlRevision: goal.controlRevision,
      };
    }

    // 3. Resume: verify stop clearance, budget cap, and external stop receipts.
    if (intent === 'resume') {
      if (goal.status === 'archived') {
        throw new DomainError('CONFLICT', '已终止归档的目标不可直接恢复，请重新创建新目标', {
          operation: 'interventions.resume',
        });
      }

      const activeStops = await tx
        .select({ id: controlStops.id, reason: controlStops.reason })
        .from(controlStops)
        .where(
          and(
            eq(controlStops.enterpriseId, input.enterpriseId),
            eq(controlStops.active, true),
            eq(controlStops.projectScope, '*'),
          ),
        )
        .limit(1);
      if (activeStops.length > 0) {
        throw new DomainError(
          'CONFLICT',
          `当前存在生效的全局紧急停派（${activeStops[0]!.reason}），解除停派后才可恢复目标`,
          { operation: 'interventions.resume' },
        );
      }

      if (goal.spentRmb >= goal.budgetCapRmb) {
        throw new DomainError(
          'CONFLICT',
          `目标已达预算上限（¥${goal.spentRmb.toFixed(2)} / ¥${goal.budgetCapRmb.toFixed(2)}），请先提高预算再恢复`,
          { operation: 'interventions.resume' },
        );
      }

      if (impact.unverifiedReceiptCount > 0 && !forceAckUnknownReceipts) {
        throw new DomainError(
          'CONFLICT',
          `仍有 ${impact.unverifiedReceiptCount} 项外部停止回执处于未知/待核对状态，请逐项核验后再恢复`,
          {
            operation: 'interventions.resume',
            details: { unverifiedReceiptCount: impact.unverifiedReceiptCount },
          },
        );
      }

      const nextRev = goal.controlRevision + 1;
      await tx
        .update(operatingGoals)
        .set({ status: 'active', controlRevision: nextRev, updatedAt: now })
        .where(eq(operatingGoals.id, goal.id));

      const [created] = await tx
        .insert(governanceInterventions)
        .values({
          enterpriseId: input.enterpriseId,
          goalId: input.goalId,
          intent,
          message,
          responseSummary: `已复核通过并恢复目标运转（控制版本升至 v${nextRev}）。旧租约不会自动重放已完成步骤。`,
          impactSnapshotJson: impactRecord,
          status: 'completed',
          controlRevisionAtAction: nextRev,
          createdByUserId: input.userId,
          updatedAt: now,
        })
        .returning();

      await appendAuditLog(tx, {
        enterpriseId: input.enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: input.userId,
        action: 'governance_intervention.resume',
        targetType: 'operating_goal',
        targetId: input.goalId,
        outcome: 'allowed',
        reason: message,
        metadata: { controlRevision: nextRev, forceAckUnknownReceipts },
      });

      return {
        intervention: toInterventionView(created!, []),
        goalStatus: 'active',
        controlRevision: nextRev,
      };
    }

    // 4. Pause or Terminate: increment controlRevision, block new dispatch, emit honest external receipts.
    const nextStatus = intent === 'pause' ? 'paused' : 'archived';
    const nextRev = goal.controlRevision + 1;

    await tx
      .update(operatingGoals)
      .set({ status: nextStatus, controlRevision: nextRev, updatedAt: now })
      .where(eq(operatingGoals.id, goal.id));

    if (intent === 'terminate') {
      await tx
        .update(operatingCycles)
        .set({ status: 'cancelled', endedAt: now, updatedAt: now })
        .where(
          and(
            eq(operatingCycles.enterpriseId, input.enterpriseId),
            eq(operatingCycles.goalId, goal.id),
            eq(operatingCycles.status, 'active'),
          ),
        );
    }

    const unknownCount = impact.publishedActions.filter(
      (a) => a.adapterMode !== 'simulated',
    ).length;
    const interventionStatus = unknownCount > 0 ? 'awaiting_receipts' : 'completed';
    const actionLabel = intent === 'pause' ? '暂停' : '终止';
    const responseSummary =
      unknownCount > 0
        ? `已阻止新派发并${actionLabel}目标（控制版本 v${nextRev}），但有 ${unknownCount} 项外部动作状态未知，需人工核对回执后才算全部停止。`
        : `已阻止新派发并${actionLabel}目标（控制版本 v${nextRev}），无未确认的外部在途动作。`;

    const [created] = await tx
      .insert(governanceInterventions)
      .values({
        enterpriseId: input.enterpriseId,
        goalId: input.goalId,
        intent,
        message,
        responseSummary,
        impactSnapshotJson: impactRecord,
        status: interventionStatus,
        controlRevisionAtAction: nextRev,
        createdByUserId: input.userId,
        updatedAt: now,
      })
      .returning();

    const createdReceipts: ExternalReceiptView[] = [];
    for (const act of impact.publishedActions) {
      const receiptStatus = act.adapterMode === 'simulated' ? 'confirmed_stopped' : 'external_unknown';
      const [rec] = await tx
        .insert(governanceExternalReceipts)
        .values({
          enterpriseId: input.enterpriseId,
          interventionId: created!.id,
          goalId: input.goalId,
          channelActionId: act.id,
          channel: act.channel,
          externalRef: act.publishedUrl || act.externalPostId || act.id,
          receiptStatus,
          note:
            act.adapterMode === 'simulated'
              ? '模拟渠道，本地已确认停止'
              : '外部平台/人工导出动作，需核对实际已停止回执',
          verifiedByUserId: act.adapterMode === 'simulated' ? input.userId : null,
          verifiedAt: act.adapterMode === 'simulated' ? now : null,
          updatedAt: now,
        })
        .returning();
      if (rec) createdReceipts.push(toReceiptView(rec));
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: `governance_intervention.${intent}`,
      targetType: 'operating_goal',
      targetId: input.goalId,
      outcome: 'allowed',
      reason: message,
      metadata: {
        controlRevision: nextRev,
        unknownExternalReceipts: unknownCount,
        interventionId: created!.id,
      },
    });

    return {
      intervention: toInterventionView(created!, createdReceipts),
      goalStatus: nextStatus,
      controlRevision: nextRev,
    };
  });
}

export async function verifyExternalReceipt(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    receiptId: string;
    userId: string;
    params: VerifyExternalReceiptInput;
    now?: Date;
  },
): Promise<{
  receipt: ExternalReceiptView;
  interventionStatus: string;
}> {
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(governanceExternalReceipts)
      .where(
        and(
          eq(governanceExternalReceipts.id, input.receiptId),
          eq(governanceExternalReceipts.enterpriseId, input.enterpriseId),
        ),
      )
      .limit(1);
    if (!existing) {
      throw new DomainError('NOT_FOUND', '外部停止回执不存在或不属于当前企业', {
        operation: 'external_receipts.verify',
      });
    }

    const isResolved =
      input.params.status === 'confirmed_stopped' || input.params.status === 'manual_verified';
    const [updated] = await tx
      .update(governanceExternalReceipts)
      .set({
        receiptStatus: input.params.status,
        note: input.params.note?.trim() || existing.note,
        verifiedByUserId: isResolved ? input.userId : null,
        verifiedAt: isResolved ? now : null,
        updatedAt: now,
      })
      .where(eq(governanceExternalReceipts.id, existing.id))
      .returning();

    const remaining = await tx
      .select({ id: governanceExternalReceipts.id })
      .from(governanceExternalReceipts)
      .where(
        and(
          eq(governanceExternalReceipts.interventionId, existing.interventionId),
          inArray(governanceExternalReceipts.receiptStatus, ['external_unknown', 'pending_check']),
        ),
      );

    const nextIntStatus = remaining.length === 0 ? 'completed' : 'awaiting_receipts';
    await tx
      .update(governanceInterventions)
      .set({ status: nextIntStatus, updatedAt: now })
      .where(eq(governanceInterventions.id, existing.interventionId));

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'external_receipt.verified',
      targetType: 'governance_external_receipt',
      targetId: existing.id,
      outcome: 'allowed',
      reason: input.params.note?.trim() || null,
      metadata: {
        status: input.params.status,
        interventionId: existing.interventionId,
        interventionStatus: nextIntStatus,
      },
    });

    return {
      receipt: toReceiptView(updated!),
      interventionStatus: nextIntStatus,
    };
  });
}
