import { DomainError, type ActorKind, type ExpiryProofSource } from '@dofwd-company/contracts';
import {
  actors,
  campaignConversions,
  campaigns,
  channelActions,
  controlStops,
  ledgerEntries,
  roleBindings,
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
import { computeNetValueUnits, evaluateLedgerRecusal } from './marketing-rules.js';
import { transitionBudgetReservation } from './quota-service.js';

function isPgUniqueViolation(error: unknown): boolean {
  const err = error as { code?: string; cause?: { code?: string } };
  return err.code === '23505' || err.cause?.code === '23505';
}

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
    expiryProofSource: row.expiryProofSource as ExpiryProofSource,
    requiresManualReauth: row.requiresManualReauth,
  };
}

function toRuleStop(row: typeof controlStops.$inferSelect): RuleStop {
  return {
    id: row.id,
    projectScope: row.projectScope,
    mode: row.mode as RuleStop['mode'],
    reason: row.reason,
    active: row.active,
    allowPostStopSettlement: row.allowPostStopSettlement,
  };
}

async function resolveAccountant(
  tx: Parameters<Parameters<AppDatabase['transaction']>[0]>[0],
  enterpriseId: string,
  projectCode: string,
  involvedActorIds: string[],
  accountantActorId?: string,
  now = new Date(),
  options: { allowPostStopSettlement?: boolean } = {},
): Promise<RuleActor> {
  const actorRows = await tx.select().from(actors).where(eq(actors.enterpriseId, enterpriseId));
  const bindingRows = await tx
    .select()
    .from(roleBindings)
    .where(and(eq(roleBindings.enterpriseId, enterpriseId), eq(roleBindings.status, 'active')));
  const stopRows = await tx
    .select()
    .from(controlStops)
    .where(and(eq(controlStops.enterpriseId, enterpriseId), eq(controlStops.active, true)));

  const ruleActors = actorRows.map(toRuleActor);
  const ruleBindings = bindingRows.map(toRuleBinding);
  const ruleStops = stopRows.map(toRuleStop);

  const stop = isScopeStopped(ruleStops, projectCode);
  if (stop) {
    const canSettle = options.allowPostStopSettlement === true && stop.allowPostStopSettlement === true;
    if (!canSettle) {
      throw new DomainError('EMERGENCY_STOPPED', `项目处于紧急停派状态：${stop.reason}`, {
        operation: 'ledger.auth',
      });
    }
  }

  let accountant: RuleActor | undefined;
  if (accountantActorId) {
    accountant = ruleActors.find((a) => a.id === accountantActorId && a.active);
    if (!accountant) {
      throw new DomainError('NOT_FOUND', '指定的核算主体不存在或已停用', { operation: 'ledger.auth' });
    }
    const recusal = evaluateLedgerRecusal({ accountantActor: accountant, involvedActorIds, actors: ruleActors });
    if (!recusal.ok) {
      throw new DomainError('RECUSAL_CONFLICT', recusal.reason ?? '核算主体必须回避', { operation: 'ledger.auth' });
    }
    const validLedgerBinding = ruleBindings.find(
      (b) =>
        b.actorId === accountant!.id &&
        b.dutyKey === 'ledger' &&
        scopeContains(b.projectScope, projectCode) &&
        b.effectiveFrom.getTime() <= now.getTime() &&
        now.getTime() < b.effectiveUntil.getTime() &&
        b.expiryProofSource !== 'missing_historical_proof' &&
        b.requiresManualReauth !== true,
    );
    if (!validLedgerBinding) {
      throw new DomainError('FORBIDDEN', `主体「${accountant.displayName}」未持有当前有效且具备可信依据的 ledger 任职`, {
        operation: 'ledger.auth',
      });
    }
  } else {
    const auth = checkDutyAuthority({
      projectCode,
      dutyKey: 'ledger',
      relation: 'lead',
      excludedActorIds: involvedActorIds,
      allowPostStopSettlement: options.allowPostStopSettlement,
      now,
      bindings: ruleBindings,
      actors: ruleActors,
      stops: ruleStops,
    });
    if (!auth.ok) {
      throw new DomainError(
        auth.code === 'RECUSAL_CONFLICT'
          ? 'RECUSAL_CONFLICT'
          : auth.code === 'EMERGENCY_STOPPED'
            ? 'EMERGENCY_STOPPED'
            : 'CONFLICT',
        auth.message,
        { operation: 'ledger.auth' },
      );
    }
    accountant = auth.actor;
  }

  return accountant;
}

export async function listEnterpriseLedger(db: AppDatabase, enterpriseId: string) {
  return db
    .select()
    .from(ledgerEntries)
    .where(eq(ledgerEntries.enterpriseId, enterpriseId))
    .orderBy(desc(ledgerEntries.createdAt))
    .limit(200);
}

export async function postOriginalLedgerEntry(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    actionId: string;
    accountantActorId?: string;
    spendUnits: number;
    evidenceNote: string;
  },
) {
  let reservationToSettle: string | null = null;
  let entry: typeof ledgerEntries.$inferSelect;

  try {
    entry = await db.transaction(async (tx) => {
      const [action] = await tx
        .select()
        .from(channelActions)
        .where(and(eq(channelActions.id, input.actionId), eq(channelActions.enterpriseId, input.enterpriseId)));
      if (!action) throw new DomainError('NOT_FOUND', '发布动作不存在', { operation: 'ledger.post' });

      const [camp] = await tx
        .select()
        .from(campaigns)
        .where(and(eq(campaigns.id, action.campaignId), eq(campaigns.enterpriseId, input.enterpriseId)));
      if (!camp) throw new DomainError('NOT_FOUND', '关联活动不存在', { operation: 'ledger.post' });

      const involved = [...new Set([...camp.authorActorIds, ...(action.executorActorId ? [action.executorActorId] : [])])];
      const accountant = await resolveAccountant(
        tx,
        input.enterpriseId,
        camp.projectCode,
        involved,
        input.accountantActorId,
      );

      const [convCountRow] = await tx
        .select({ total: sql<number>`count(*)` })
        .from(campaignConversions)
        .where(eq(campaignConversions.campaignId, camp.id));
      const conversions = Number(convCountRow?.total ?? 0);
      const netValueUnits = computeNetValueUnits(input.spendUnits, conversions);

      const [created] = await tx
        .insert(ledgerEntries)
        .values({
          enterpriseId: input.enterpriseId,
          actionId: action.id,
          campaignId: camp.id,
          projectCode: camp.projectCode,
          accountantActorId: accountant.id,
          entryKind: 'original',
          spendUnits: input.spendUnits,
          attributedConversions: conversions,
          netValueUnits,
          evidenceNote: input.evidenceNote,
          createdByUserId: input.userId,
        })
        .returning();
      if (!created) throw new DomainError('PERMANENT_FAILURE', '登记原始分录失败', { operation: 'ledger.post' });

      reservationToSettle = camp.budgetReservationId ?? null;

      await appendAuditLog(tx, {
        enterpriseId: input.enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: input.userId,
        action: 'ledger.original_posted',
        targetType: 'ledger_entry',
        targetId: created.id,
        outcome: 'allowed',
        reason: input.evidenceNote,
        metadata: { actionId: action.id, accountantActorId: accountant.id, spendUnits: input.spendUnits, conversions },
      });

      return created;
    });
  } catch (error) {
    if (isPgUniqueViolation(error)) {
      throw new DomainError('CONFLICT', '该发布动作已存在原始核算分录，禁止重复入账', {
        operation: 'ledger.post',
      });
    }
    throw error;
  }

  // Settle linked budget reservation outside the ledger tx; ignore if already settled.
  if (reservationToSettle) {
    await transitionBudgetReservation(db, {
      enterpriseId: input.enterpriseId,
      reservationId: reservationToSettle,
      action: 'settle',
      reason: `账本分录 ${entry.id} 正式结算`,
      actorId: input.userId,
    }).catch(() => undefined);
  }

  return entry;
}

export async function reverseLedgerEntry(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    entryId: string;
    accountantActorId?: string;
    reason: string;
  },
) {
  try {
    return await db.transaction(async (tx) => {
      const [target] = await tx
        .select()
        .from(ledgerEntries)
        .where(and(eq(ledgerEntries.id, input.entryId), eq(ledgerEntries.enterpriseId, input.enterpriseId)));
      if (!target) throw new DomainError('NOT_FOUND', '待冲正分录不存在', { operation: 'ledger.reverse' });
      if (target.entryKind === 'reversal') {
        throw new DomainError('CONFLICT', '冲正分录不可再次被冲正', { operation: 'ledger.reverse' });
      }

      const [camp] = await tx
        .select({ authorActorIds: campaigns.authorActorIds })
        .from(campaigns)
        .where(eq(campaigns.id, target.campaignId));
      const accountant = await resolveAccountant(
        tx,
        input.enterpriseId,
        target.projectCode,
        camp?.authorActorIds ?? [],
        input.accountantActorId,
      );

      const [created] = await tx
        .insert(ledgerEntries)
        .values({
          enterpriseId: input.enterpriseId,
          actionId: target.actionId,
          campaignId: target.campaignId,
          projectCode: target.projectCode,
          accountantActorId: accountant.id,
          entryKind: 'reversal',
          reversesEntryId: target.id,
          spendUnits: -target.spendUnits,
          attributedConversions: -target.attributedConversions,
          netValueUnits: -target.netValueUnits,
          evidenceNote: input.reason,
          createdByUserId: input.userId,
        })
        .returning();
      if (!created) throw new DomainError('PERMANENT_FAILURE', '创建冲正分录失败', { operation: 'ledger.reverse' });

      await appendAuditLog(tx, {
        enterpriseId: input.enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: input.userId,
        action: 'ledger.reversed',
        targetType: 'ledger_entry',
        targetId: created.id,
        outcome: 'allowed',
        reason: input.reason,
        metadata: { reversesEntryId: target.id, accountantActorId: accountant.id },
      });

      return created;
    });
  } catch (error) {
    if (isPgUniqueViolation(error)) {
      throw new DomainError('CONFLICT', '该分录已被冲正，禁止重复冲正', { operation: 'ledger.reverse' });
    }
    throw error;
  }
}

export async function adjustLedgerLateReceipt(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    entryId: string;
    accountantActorId?: string;
    deltaSpendUnits: number;
    attributedConversions?: number;
    receiptSource?: string;
    externalReceiptId?: string;
    revenueConfirmed?: boolean;
    allowPostStopSettlement?: boolean;
    reason: string;
    now?: Date;
  },
) {
  const receiptSource = input.receiptSource?.trim() || (input.externalReceiptId?.trim() ? 'external' : null);
  const externalReceiptId = input.externalReceiptId?.trim() || null;

  return db.transaction(async (tx) => {
    const [target] = await tx
      .select()
      .from(ledgerEntries)
      .where(and(eq(ledgerEntries.id, input.entryId), eq(ledgerEntries.enterpriseId, input.enterpriseId)));
    if (!target) throw new DomainError('NOT_FOUND', '基准分录不存在', { operation: 'ledger.adjust' });

    const [camp] = await tx
      .select({ authorActorIds: campaigns.authorActorIds })
      .from(campaigns)
      .where(eq(campaigns.id, target.campaignId));
    const [actionRow] = await tx
      .select({ executorActorId: channelActions.executorActorId })
      .from(channelActions)
      .where(eq(channelActions.id, target.actionId));
    const involvedActorIds = [
      ...(camp?.authorActorIds ?? []),
      ...(actionRow?.executorActorId ? [actionRow.executorActorId] : []),
    ];

    const accountant = await resolveAccountant(
      tx,
      input.enterpriseId,
      target.projectCode,
      involvedActorIds,
      input.accountantActorId,
      input.now ?? new Date(),
      { allowPostStopSettlement: input.allowPostStopSettlement },
    );

    if (externalReceiptId && receiptSource) {
      const [existingReceipt] = await tx
        .select()
        .from(ledgerEntries)
        .where(
          and(
            eq(ledgerEntries.enterpriseId, input.enterpriseId),
            eq(ledgerEntries.receiptSource, receiptSource),
            eq(ledgerEntries.externalReceiptId, externalReceiptId),
          ),
        );
      if (existingReceipt) {
        return Object.assign(existingReceipt, { deduplicated: true as const });
      }
    }

    const deltaConversions = input.attributedConversions ?? 0;
    const netValueUnits = computeNetValueUnits(input.deltaSpendUnits, deltaConversions);

    try {
      const [created] = await tx
        .insert(ledgerEntries)
        .values({
          enterpriseId: input.enterpriseId,
          actionId: target.actionId,
          campaignId: target.campaignId,
          projectCode: target.projectCode,
          accountantActorId: accountant.id,
          entryKind: 'adjustment',
          spendUnits: input.deltaSpendUnits,
          attributedConversions: deltaConversions,
          netValueUnits,
          receiptSource,
          externalReceiptId,
          revenueStatus: input.revenueConfirmed === true ? 'confirmed' : 'unknown',
          evidenceNote: input.reason,
          createdByUserId: input.userId,
        })
        .returning();
      if (!created) throw new DomainError('PERMANENT_FAILURE', '创建延迟回执调整失败', { operation: 'ledger.adjust' });

      await appendAuditLog(tx, {
        enterpriseId: input.enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: input.userId,
        action: 'ledger.adjusted',
        targetType: 'ledger_entry',
        targetId: created.id,
        outcome: 'allowed',
        reason: input.reason,
        metadata: {
          baseEntryId: target.id,
          deltaSpendUnits: input.deltaSpendUnits,
          deltaConversions,
          receiptSource,
          externalReceiptId,
          revenueStatus: created.revenueStatus,
        },
      });

      return Object.assign(created, { deduplicated: false as const });
    } catch (error) {
      if (externalReceiptId && receiptSource && isPgUniqueViolation(error)) {
        const [dup] = await tx
          .select()
          .from(ledgerEntries)
          .where(
            and(
              eq(ledgerEntries.enterpriseId, input.enterpriseId),
              eq(ledgerEntries.receiptSource, receiptSource),
              eq(ledgerEntries.externalReceiptId, externalReceiptId),
            ),
          );
        if (dup) return Object.assign(dup, { deduplicated: true as const });
      }
      throw error;
    }
  });
}
