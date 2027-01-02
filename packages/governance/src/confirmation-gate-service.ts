import { DomainError } from '@dofwd-company/contracts';
import {
  dshChatSessionBindings,
  dshConfirmationGates,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq } from 'drizzle-orm';

export const CONFIRMATION_ACTION_TYPES = [
  'baseline_change_apply',
  'capability_policy_apply',
  'campaign_approve',
  'campaign_reject',
  'campaign_publish',
  'evidence_revoke',
  'memory_approve',
  'memory_revoke',
  'budget_update',
  'emergency_stop',
  'secret_entry_modal',
  'ledger_post',
  'ledger_adjust',
  'ticket_qa_signoff',
] as const;

export const MAX_CONFIRMATION_PAYLOAD_BYTES = 4096;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

/**
 * Enforces Pass-by-Reference discipline on L3 confirmation gates so models never stuff
 * multi-KB prose payloads into a single confirmation tool call.
 */
export function validateConfirmationGatePayload(
  actionType: ConfirmationActionType,
  rawPayload: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const payload = rawPayload ?? {};
  const byteSize = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  if (byteSize > MAX_CONFIRMATION_PAYLOAD_BYTES) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `确认闸门 payload 过大（${byteSize} 字节，上限 ${MAX_CONFIRMATION_PAYLOAD_BYTES} 字节）。严禁将大段草案全文塞进确认闸门：如修改 L1/批量 L2 请先调用 company_create_baseline_proposal 生成提案，再以 actionType='baseline_change_apply' 仅传 { proposalId, expectedSha256 }。`,
      { operation: 'confirmation_gate.validate_payload', field: 'payload' },
    );
  }

  if (actionType === 'baseline_change_apply' || actionType === 'capability_policy_apply') {
    const proposalId = typeof payload.proposalId === 'string' ? payload.proposalId.trim() : '';
    const expectedSha256 =
      typeof payload.expectedSha256 === 'string' ? payload.expectedSha256.trim().toLowerCase() : '';
    const hintTool =
      actionType === 'capability_policy_apply'
        ? 'company_propose_capability_policy'
        : 'company_create_baseline_proposal';
    if (!UUID_REGEX.test(proposalId)) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `${actionType} 的 payload.proposalId 必须是有效 UUID（请先调用 ${hintTool} 获取）`,
        { operation: 'confirmation_gate.validate_payload', field: 'payload.proposalId' },
      );
    }
    if (!SHA256_HEX_REGEX.test(expectedSha256)) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `${actionType} 的 payload.expectedSha256 必须是 64 位 SHA-256 十六进制摘要（来自提案返回的 contentSha256）`,
        { operation: 'confirmation_gate.validate_payload', field: 'payload.expectedSha256' },
      );
    }
    return { proposalId, expectedSha256 };
  }

  return payload;
}

export type ConfirmationActionType = (typeof CONFIRMATION_ACTION_TYPES)[number];
export type ConfirmationGateStatus = 'pending' | 'confirmed' | 'rejected' | 'expired';

export interface ConfirmationGateView {
  id: string;
  enterpriseId: string;
  threadId: string | null;
  dshSessionId: string;
  requestedByUserId: string | null;
  actionType: ConfirmationActionType;
  title: string;
  summary: string;
  payload: Record<string, unknown>;
  status: ConfirmationGateStatus;
  decidedByUserId: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  result: Record<string, unknown> | null;
  createdAt: string;
}

function toView(row: typeof dshConfirmationGates.$inferSelect): ConfirmationGateView {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    threadId: row.threadId,
    dshSessionId: row.dshSessionId,
    requestedByUserId: row.requestedByUserId,
    actionType: row.actionType as ConfirmationActionType,
    title: row.title,
    summary: row.summary,
    payload: (row.payloadJson ?? {}) as Record<string, unknown>,
    status: row.status as ConfirmationGateStatus,
    decidedByUserId: row.decidedByUserId,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    decisionNote: row.decisionNote,
    result: (row.resultJson ?? null) as Record<string, unknown> | null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function createConfirmationGate(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    dshSessionId: string;
    requestedByUserId?: string | null;
    actionType: ConfirmationActionType;
    title: string;
    summary: string;
    payload?: Record<string, unknown>;
  },
): Promise<ConfirmationGateView> {
  const [binding] = await db
    .select({ id: dshChatSessionBindings.id })
    .from(dshChatSessionBindings)
    .where(
      and(
        eq(dshChatSessionBindings.enterpriseId, input.enterpriseId),
        eq(dshChatSessionBindings.dshSessionId, input.dshSessionId),
      ),
    )
    .limit(1);

  const validatedPayload = validateConfirmationGatePayload(input.actionType, input.payload);

  const [created] = await db
    .insert(dshConfirmationGates)
    .values({
      enterpriseId: input.enterpriseId,
      threadId: binding?.id ?? null,
      dshSessionId: input.dshSessionId,
      requestedByUserId: input.requestedByUserId ?? null,
      actionType: input.actionType,
      title: input.title.trim().slice(0, 140),
      summary: input.summary.trim().slice(0, 1200),
      payloadJson: validatedPayload,
      status: 'pending',
    })
    .returning();

  return toView(created!);
}

export async function listThreadConfirmationGates(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    threadId: string;
    status?: ConfirmationGateStatus;
  },
): Promise<ConfirmationGateView[]> {
  const conditions = [
    eq(dshConfirmationGates.enterpriseId, input.enterpriseId),
    eq(dshConfirmationGates.threadId, input.threadId),
  ];
  if (input.status) {
    conditions.push(eq(dshConfirmationGates.status, input.status));
  }
  const rows = await db
    .select()
    .from(dshConfirmationGates)
    .where(and(...conditions))
    .orderBy(desc(dshConfirmationGates.createdAt))
    .limit(50);
  return rows.map(toView);
}

export async function getConfirmationGateById(
  db: AppDatabase,
  enterpriseId: string,
  gateId: string,
): Promise<ConfirmationGateView> {
  const [row] = await db
    .select()
    .from(dshConfirmationGates)
    .where(
      and(
        eq(dshConfirmationGates.id, gateId),
        eq(dshConfirmationGates.enterpriseId, enterpriseId),
      ),
    )
    .limit(1);
  if (!row) {
    throw new DomainError('NOT_FOUND', '确认闸门记录不存在', {
      operation: 'confirmation_gate.get',
    });
  }
  return toView(row);
}

export async function finalizeConfirmationGate(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    gateId: string;
    status: 'confirmed' | 'rejected';
    decidedByUserId: string;
    decisionNote?: string | null;
    result?: Record<string, unknown> | null;
  },
): Promise<ConfirmationGateView> {
  const [updated] = await db
    .update(dshConfirmationGates)
    .set({
      status: input.status,
      decidedByUserId: input.decidedByUserId,
      decidedAt: new Date(),
      decisionNote: input.decisionNote?.trim() || null,
      resultJson: input.result ?? null,
    })
    .where(
      and(
        eq(dshConfirmationGates.id, input.gateId),
        eq(dshConfirmationGates.enterpriseId, input.enterpriseId),
        eq(dshConfirmationGates.status, 'pending'),
      ),
    )
    .returning();

  if (!updated) {
    const existing = await getConfirmationGateById(db, input.enterpriseId, input.gateId);
    throw new DomainError(
      'CONFLICT',
      `该确认闸门已处理（当前状态：${existing.status}），请勿重复提交`,
      { operation: 'confirmation_gate.finalize' },
    );
  }
  return toView(updated);
}
