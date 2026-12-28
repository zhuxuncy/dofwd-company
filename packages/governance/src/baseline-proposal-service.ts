import { createHash } from 'node:crypto';
import {
  baselineProposalEvidenceOpSchema,
  baselineProposalL1PatchSchema,
  DomainError,
  type BaselineProposalEvidenceOp,
  type BaselineProposalL1Patch,
  type BaselineProposalStatus,
  type EvidenceSourceType,
  type EvidenceStatus,
} from '@dofwd-company/contracts';
import {
  baselineChangeProposals,
  dshChatSessionBindings,
  enterpriseProductProfiles,
  evidenceItems,
  projects,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { quarantineMemoriesByRevokedEvidence } from './assembly-memory-service.js';
import { appendAuditLog } from './control-service.js';
import { suspendCampaignsByRevokedEvidence } from './marketing-service.js';

const L1_FIELD_LABELS: Record<keyof BaselineProposalL1Patch, string> = {
  productName: '产品名称',
  tagline: '一句话定位',
  websiteUrl: '官网链接',
  downloadUrl: '下载链接',
  summary: '产品简介',
  targetAudiences: '目标受众',
  valueProps: '核心卖点',
  useCases: '使用场景',
  differentiators: '差异化优势',
  ctaText: '行动号召文案',
  brandTone: '品牌口吻',
  forbiddenClaims: '禁用表述',
  operatingPrinciples: '经营原则',
};

export interface BaselineL1FieldDiff {
  field: keyof BaselineProposalL1Patch;
  label: string;
  before: string;
  after: string;
}

export interface BaselineEvidenceOpSummary {
  index: number;
  op: BaselineProposalEvidenceOp['op'];
  code: string;
  itemId?: string;
  title?: string;
  status?: EvidenceStatus;
  beforeStatus?: EvidenceStatus | null;
  reason?: string;
  note?: string;
}

export interface BaselineDiffPreview {
  l1FieldDiffs: BaselineL1FieldDiff[];
  evidenceOpSummaries: BaselineEvidenceOpSummary[];
  baseProfileUpdatedAt: string | null;
}

export interface BaselineProposalView {
  id: string;
  enterpriseId: string;
  threadId: string | null;
  dshSessionId: string | null;
  createdByUserId: string | null;
  title: string;
  rationale: string;
  status: BaselineProposalStatus;
  baseProfileUpdatedAt: string | null;
  l1Patch: BaselineProposalL1Patch;
  evidenceOps: BaselineProposalEvidenceOp[];
  diffPreview: BaselineDiffPreview;
  contentSha256: string;
  gateId: string | null;
  appliedByUserId: string | null;
  appliedAt: string | null;
  applyResult: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(',')}}`;
}

export function computeProposalSha256(
  l1Patch: BaselineProposalL1Patch,
  evidenceOps: BaselineProposalEvidenceOp[],
): string {
  const canonical = stableStringify({ l1Patch, evidenceOps });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function normalizeEvidenceSourceType(raw: unknown): EvidenceSourceType {
  const normalized = String(raw ?? 'document').trim().toLowerCase();
  if (normalized === 'claim' || normalized === 'document' || normalized === 'asset') {
    return normalized;
  }
  if (normalized === 'screenshot' || normalized === 'image') return 'asset';
  if (normalized === 'metric' || normalized === 'link' || normalized === 'benchmark') {
    return 'document';
  }
  return 'document';
}

function parseL1PatchOrThrow(raw: unknown, operation: string): BaselineProposalL1Patch {
  if (raw === undefined || raw === null) return {};
  const parsed = baselineProposalL1PatchSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new DomainError(
      'VALIDATION_ERROR',
      `L1 产品档案补丁校验失败：${issue ? `${issue.path.join('.') || 'l1Patch'} - ${issue.message}` : '字段格式无效'}`,
      { operation, field: 'l1Patch' },
    );
  }
  return parsed.data;
}

function parseEvidenceOpsOrThrow(raw: unknown, operation: string): BaselineProposalEvidenceOp[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new DomainError('VALIDATION_ERROR', 'evidenceOps 必须是数组', {
      operation,
      field: 'evidenceOps',
    });
  }
  if (raw.length > 30) {
    throw new DomainError(
      'VALIDATION_ERROR',
      '单次传入的 evidenceOps 最多 30 条，建议通过 company_append_baseline_proposal_changes 分批追加（每次 2–6 条）',
      { operation, field: 'evidenceOps' },
    );
  }
  return raw.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new DomainError('VALIDATION_ERROR', `evidenceOps[${idx}] 必须是对象`, {
        operation,
        field: `evidenceOps[${idx}]`,
      });
    }
    const obj = item as Record<string, unknown>;
    const normalized =
      obj.sourceType !== undefined
        ? { ...obj, sourceType: normalizeEvidenceSourceType(obj.sourceType) }
        : obj;
    const parsed = baselineProposalEvidenceOpSchema.safeParse(normalized);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new DomainError(
        'VALIDATION_ERROR',
        `evidenceOps[${idx}] 校验失败：${issue ? `${issue.path.join('.') || 'op'} - ${issue.message}` : '格式无效'}`,
        { operation, field: `evidenceOps[${idx}]` },
      );
    }
    return parsed.data;
  });
}

function formatDiffValue(value: unknown): string {
  if (value === undefined || value === null || value === '') return '（空）';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 180 ? `${trimmed.slice(0, 180)}…` : trimmed;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return '（空列表）';
    const preview = value.map((item) => {
      if (typeof item === 'string') return item;
      if (item && typeof item === 'object' && 'title' in item) {
        const rec = item as { title?: unknown; proofHint?: unknown };
        const hint = rec.proofHint ? ` [${String(rec.proofHint)}]` : '';
        return `${String(rec.title ?? '')}${hint}`;
      }
      return JSON.stringify(item);
    });
    const joined = `${value.length} 项：${preview.join('；')}`;
    return joined.length > 260 ? `${joined.slice(0, 260)}…` : joined;
  }
  const str = JSON.stringify(value);
  return str.length > 180 ? `${str.slice(0, 180)}…` : str;
}

function getProfileFieldValue(
  row: typeof enterpriseProductProfiles.$inferSelect | undefined,
  field: keyof BaselineProposalL1Patch,
): unknown {
  if (!row) return undefined;
  switch (field) {
    case 'productName':
      return row.productName;
    case 'tagline':
      return row.tagline;
    case 'websiteUrl':
      return row.websiteUrl;
    case 'downloadUrl':
      return row.downloadUrl;
    case 'summary':
      return row.summary;
    case 'targetAudiences':
      return row.targetAudiencesJson;
    case 'valueProps':
      return row.valuePropsJson;
    case 'useCases':
      return row.useCasesJson;
    case 'differentiators':
      return row.differentiatorsJson;
    case 'ctaText':
      return row.ctaText;
    case 'brandTone':
      return row.brandTone;
    case 'forbiddenClaims':
      return row.forbiddenClaimsJson;
    case 'operatingPrinciples':
      return row.operatingPrinciplesJson;
  }
}

export async function computeBaselineDiffPreview(
  db: AppDatabase,
  enterpriseId: string,
  l1Patch: BaselineProposalL1Patch,
  evidenceOps: BaselineProposalEvidenceOp[],
): Promise<BaselineDiffPreview> {
  const [profile] = await db
    .select()
    .from(enterpriseProductProfiles)
    .where(eq(enterpriseProductProfiles.enterpriseId, enterpriseId))
    .limit(1);

  const l1FieldDiffs: BaselineL1FieldDiff[] = [];
  for (const key of Object.keys(l1Patch) as Array<keyof BaselineProposalL1Patch>) {
    const afterVal = l1Patch[key];
    if (afterVal === undefined) continue;
    const beforeVal = getProfileFieldValue(profile, key);
    l1FieldDiffs.push({
      field: key,
      label: L1_FIELD_LABELS[key] ?? key,
      before: formatDiffValue(beforeVal),
      after: formatDiffValue(afterVal),
    });
  }

  const refIds = evidenceOps
    .map((op) => ('itemId' in op ? op.itemId : undefined))
    .filter((id): id is string => Boolean(id));
  const refCodes = evidenceOps
    .map((op) => op.code)
    .filter((c): c is string => Boolean(c));

  const existingRows =
    refIds.length > 0 || refCodes.length > 0
      ? await db
          .select({
            id: evidenceItems.id,
            code: evidenceItems.code,
            title: evidenceItems.title,
            status: evidenceItems.status,
            version: evidenceItems.version,
          })
          .from(evidenceItems)
          .where(eq(evidenceItems.enterpriseId, enterpriseId))
          .orderBy(desc(evidenceItems.version))
      : [];

  const byId = new Map(existingRows.map((r) => [r.id, r]));
  const latestByCode = new Map<string, (typeof existingRows)[number]>();
  for (const r of existingRows) {
    if (!latestByCode.has(r.code)) {
      latestByCode.set(r.code, r);
    }
  }

  const evidenceOpSummaries: BaselineEvidenceOpSummary[] = evidenceOps.map((op, index) => {
    const existing =
      ('itemId' in op && op.itemId ? byId.get(op.itemId) : undefined) ??
      (op.code ? latestByCode.get(op.code) : undefined);
    if (op.op === 'create') {
      return {
        index,
        op: 'create',
        code: op.code,
        title: op.title,
        status: op.status,
        beforeStatus: existing ? (existing.status as EvidenceStatus) : null,
        note: op.note,
      };
    }
    if (op.op === 'revise') {
      return {
        index,
        op: 'revise',
        code: op.code ?? existing?.code ?? '（待定位）',
        itemId: op.itemId ?? existing?.id,
        title: op.title ?? existing?.title,
        status: op.status ?? (existing ? (existing.status as EvidenceStatus) : undefined),
        beforeStatus: existing ? (existing.status as EvidenceStatus) : null,
        note: op.note,
      };
    }
    return {
      index,
      op: 'revoke',
      code: op.code ?? existing?.code ?? '（待定位）',
      itemId: op.itemId ?? existing?.id,
      title: existing?.title,
      status: 'revoked',
      beforeStatus: existing ? (existing.status as EvidenceStatus) : null,
      reason: op.reason,
      note: op.note,
    };
  });

  return {
    l1FieldDiffs,
    evidenceOpSummaries,
    baseProfileUpdatedAt: profile?.updatedAt ? profile.updatedAt.toISOString() : null,
  };
}

function toView(row: typeof baselineChangeProposals.$inferSelect): BaselineProposalView {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    threadId: row.threadId,
    dshSessionId: row.dshSessionId,
    createdByUserId: row.createdByUserId,
    title: row.title,
    rationale: row.rationale,
    status: row.status as BaselineProposalStatus,
    baseProfileUpdatedAt: row.baseProfileUpdatedAt ? row.baseProfileUpdatedAt.toISOString() : null,
    l1Patch: (row.l1PatchJson ?? {}) as BaselineProposalL1Patch,
    evidenceOps: (row.evidenceOpsJson ?? []) as unknown as BaselineProposalEvidenceOp[],
    diffPreview: (row.diffPreviewJson ?? {
      l1FieldDiffs: [],
      evidenceOpSummaries: [],
      baseProfileUpdatedAt: null,
    }) as unknown as BaselineDiffPreview,
    contentSha256: row.contentSha256,
    gateId: row.gateId,
    appliedByUserId: row.appliedByUserId,
    appliedAt: row.appliedAt ? row.appliedAt.toISOString() : null,
    applyResult: (row.applyResultJson ?? null) as Record<string, unknown> | null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function createBaselineProposal(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    dshSessionId?: string | null;
    createdByUserId: string;
    title: string;
    rationale?: string;
    l1Patch?: unknown;
    evidenceOps?: unknown;
  },
): Promise<BaselineProposalView> {
  const title = input.title.trim().slice(0, 140);
  if (!title) {
    throw new DomainError('VALIDATION_ERROR', '提案标题不能为空', {
      operation: 'baseline_proposal.create',
      field: 'title',
    });
  }
  const l1Patch = parseL1PatchOrThrow(input.l1Patch, 'baseline_proposal.create');
  const evidenceOps = parseEvidenceOpsOrThrow(input.evidenceOps, 'baseline_proposal.create');

  if (Object.keys(l1Patch).length === 0 && evidenceOps.length === 0) {
    throw new DomainError(
      'VALIDATION_ERROR',
      '基线变更提案至少需要包含一项 l1Patch 字段或一项 evidenceOps 操作',
      { operation: 'baseline_proposal.create' },
    );
  }

  let threadId: string | null = null;
  if (input.dshSessionId) {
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
    threadId = binding?.id ?? null;
  }

  const diffPreview = await computeBaselineDiffPreview(db, input.enterpriseId, l1Patch, evidenceOps);
  const contentSha256 = computeProposalSha256(l1Patch, evidenceOps);

  const [created] = await db
    .insert(baselineChangeProposals)
    .values({
      enterpriseId: input.enterpriseId,
      threadId,
      dshSessionId: input.dshSessionId ?? null,
      createdByUserId: input.createdByUserId,
      title,
      rationale: (input.rationale ?? '').trim().slice(0, 2000),
      status: 'draft',
      baseProfileUpdatedAt: diffPreview.baseProfileUpdatedAt
        ? new Date(diffPreview.baseProfileUpdatedAt)
        : null,
      l1PatchJson: l1Patch as unknown as Record<string, unknown>,
      evidenceOpsJson: evidenceOps as unknown as Array<Record<string, unknown>>,
      diffPreviewJson: diffPreview as unknown as Record<string, unknown>,
      contentSha256,
    })
    .returning();

  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: input.createdByUserId,
    action: 'baseline_proposal.created',
    targetType: 'baseline_change_proposal',
    targetId: created!.id,
    outcome: 'allowed',
    metadata: {
      title,
      l1Fields: Object.keys(l1Patch),
      evidenceOpCount: evidenceOps.length,
      contentSha256,
    },
  });

  return toView(created!);
}

export async function appendBaselineProposalChanges(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    proposalId: string;
    l1Patch?: unknown;
    evidenceOps?: unknown;
  },
): Promise<BaselineProposalView> {
  const patchDelta = parseL1PatchOrThrow(input.l1Patch, 'baseline_proposal.append');
  const opsDelta = parseEvidenceOpsOrThrow(input.evidenceOps, 'baseline_proposal.append');

  if (Object.keys(patchDelta).length === 0 && opsDelta.length === 0) {
    throw new DomainError('VALIDATION_ERROR', '请至少传入一项新增的 l1Patch 或 evidenceOps', {
      operation: 'baseline_proposal.append',
    });
  }

  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, status FROM baseline_change_proposals WHERE id = ${input.proposalId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const lockRow = locked.rows[0] as { id: string; status: string } | undefined;
    if (!lockRow) {
      throw new DomainError('NOT_FOUND', '基线变更提案不存在', {
        operation: 'baseline_proposal.append',
      });
    }
    if (lockRow.status !== 'draft') {
      throw new DomainError(
        'CONFLICT',
        `提案当前状态为「${lockRow.status}」，仅草稿态（draft）支持继续追加变更`,
        { operation: 'baseline_proposal.append' },
      );
    }

    const [current] = await tx
      .select()
      .from(baselineChangeProposals)
      .where(
        and(
          eq(baselineChangeProposals.id, input.proposalId),
          eq(baselineChangeProposals.enterpriseId, input.enterpriseId),
        ),
      )
      .limit(1);

    const nextL1Patch: BaselineProposalL1Patch = {
      ...((current!.l1PatchJson ?? {}) as BaselineProposalL1Patch),
      ...patchDelta,
    };
    const nextEvidenceOps: BaselineProposalEvidenceOp[] = [
      ...((current!.evidenceOpsJson ?? []) as unknown as BaselineProposalEvidenceOp[]),
      ...opsDelta,
    ];
    if (nextEvidenceOps.length > 50) {
      throw new DomainError('VALIDATION_ERROR', '单个提案最多包含 50 条 L2 证据操作', {
        operation: 'baseline_proposal.append',
      });
    }

    const diffPreview = await computeBaselineDiffPreview(
      tx as unknown as AppDatabase,
      input.enterpriseId,
      nextL1Patch,
      nextEvidenceOps,
    );
    const contentSha256 = computeProposalSha256(nextL1Patch, nextEvidenceOps);

    const [updated] = await tx
      .update(baselineChangeProposals)
      .set({
        l1PatchJson: nextL1Patch as unknown as Record<string, unknown>,
        evidenceOpsJson: nextEvidenceOps as unknown as Array<Record<string, unknown>>,
        diffPreviewJson: diffPreview as unknown as Record<string, unknown>,
        contentSha256,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(baselineChangeProposals.id, input.proposalId),
          eq(baselineChangeProposals.enterpriseId, input.enterpriseId),
        ),
      )
      .returning();

    return toView(updated!);
  });
}

export async function getBaselineProposalById(
  db: AppDatabase,
  enterpriseId: string,
  proposalId: string,
): Promise<BaselineProposalView> {
  const [row] = await db
    .select()
    .from(baselineChangeProposals)
    .where(
      and(
        eq(baselineChangeProposals.id, proposalId),
        eq(baselineChangeProposals.enterpriseId, enterpriseId),
      ),
    )
    .limit(1);
  if (!row) {
    throw new DomainError('NOT_FOUND', '基线变更提案不存在', {
      operation: 'baseline_proposal.get',
    });
  }
  return toView(row);
}

export async function listBaselineProposalsByIds(
  db: AppDatabase,
  enterpriseId: string,
  proposalIds: string[],
): Promise<Map<string, BaselineProposalView>> {
  const uniqueIds = [...new Set(proposalIds.filter(Boolean))];
  if (uniqueIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(baselineChangeProposals)
    .where(
      and(
        eq(baselineChangeProposals.enterpriseId, enterpriseId),
        inArray(baselineChangeProposals.id, uniqueIds),
      ),
    );
  const map = new Map<string, BaselineProposalView>();
  for (const row of rows) {
    map.set(row.id, toView(row));
  }
  return map;
}

export async function verifyProposalReadyForGate(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    proposalId: string;
    expectedSha256: string;
  },
): Promise<BaselineProposalView> {
  const proposal = await getBaselineProposalById(db, input.enterpriseId, input.proposalId);
  if (proposal.status !== 'draft') {
    throw new DomainError(
      'CONFLICT',
      `提案状态为「${proposal.status}」，仅草稿态（draft）可以发起新的 L3 确认闸门`,
      { operation: 'baseline_proposal.verify_gate' },
    );
  }
  if (proposal.contentSha256 !== input.expectedSha256) {
    throw new DomainError(
      'CONFLICT',
      `提案内容摘要不匹配（expectedSha256 已过期），请先调用 company_get_baseline_proposal 获取最新 contentSha256 后再发起确认`,
      { operation: 'baseline_proposal.verify_gate', field: 'expectedSha256' },
    );
  }
  return proposal;
}

export async function linkBaselineProposalToGate(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    proposalId: string;
    expectedSha256: string;
    gateId: string;
  },
): Promise<BaselineProposalView> {
  const [updated] = await db
    .update(baselineChangeProposals)
    .set({
      status: 'pending_confirmation',
      gateId: input.gateId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(baselineChangeProposals.id, input.proposalId),
        eq(baselineChangeProposals.enterpriseId, input.enterpriseId),
        eq(baselineChangeProposals.status, 'draft'),
        eq(baselineChangeProposals.contentSha256, input.expectedSha256),
      ),
    )
    .returning();
  if (!updated) {
    throw new DomainError('CONFLICT', '绑定确认闸门失败：提案状态已变更或内容摘要不匹配', {
      operation: 'baseline_proposal.link_gate',
    });
  }
  return toView(updated);
}

export async function rejectBaselineProposal(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    proposalId: string;
    userId: string;
    reason?: string;
  },
): Promise<BaselineProposalView | null> {
  const [updated] = await db
    .update(baselineChangeProposals)
    .set({
      status: 'rejected',
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(baselineChangeProposals.id, input.proposalId),
        eq(baselineChangeProposals.enterpriseId, input.enterpriseId),
        inArray(baselineChangeProposals.status, ['draft', 'pending_confirmation']),
      ),
    )
    .returning();
  if (!updated) return null;

  await appendAuditLog(db, {
    enterpriseId: input.enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: input.userId,
    action: 'baseline_proposal.rejected',
    targetType: 'baseline_change_proposal',
    targetId: updated.id,
    outcome: 'allowed',
    reason: input.reason || '人工拒绝基线变更提案',
  });
  return toView(updated);
}

async function resolveEvidenceRowForUpdate(
  tx: Parameters<Parameters<AppDatabase['transaction']>[0]>[0],
  enterpriseId: string,
  ref: { itemId?: string; code?: string },
  operation: string,
): Promise<typeof evidenceItems.$inferSelect> {
  if (ref.itemId) {
    await tx.execute(
      sql`SELECT id FROM evidence_items WHERE id = ${ref.itemId} AND enterprise_id = ${enterpriseId} FOR UPDATE`,
    );
    const [row] = await tx
      .select()
      .from(evidenceItems)
      .where(and(eq(evidenceItems.id, ref.itemId), eq(evidenceItems.enterpriseId, enterpriseId)))
      .limit(1);
    if (!row) {
      throw new DomainError('NOT_FOUND', `待操作证据不存在（itemId=${ref.itemId}）`, { operation });
    }
    return row;
  }
  const code = ref.code?.trim().toUpperCase();
  if (!code) {
    throw new DomainError('VALIDATION_ERROR', '证据操作必须指定 itemId 或 code', { operation });
  }
  const [candidate] = await tx
    .select()
    .from(evidenceItems)
    .where(
      and(
        eq(evidenceItems.enterpriseId, enterpriseId),
        eq(evidenceItems.code, code),
        ne(evidenceItems.status, 'revoked'),
      ),
    )
    .orderBy(desc(evidenceItems.version))
    .limit(1);
  if (!candidate) {
    throw new DomainError('NOT_FOUND', `未找到可操作的非撤回证据（code=${code}）`, { operation });
  }
  await tx.execute(
    sql`SELECT id FROM evidence_items WHERE id = ${candidate.id} AND enterprise_id = ${enterpriseId} FOR UPDATE`,
  );
  return candidate;
}

export async function applyBaselineProposalAtomic(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    proposalId: string;
    expectedSha256: string;
    userId: string;
    note?: string;
  },
): Promise<{
  proposal: BaselineProposalView;
  l1Updated: boolean;
  evidenceResults: Array<{
    op: BaselineProposalEvidenceOp['op'];
    itemId: string;
    code: string;
    version: number;
    status: EvidenceStatus;
    suspendedCampaignIds?: string[];
    quarantinedMemoryIds?: string[];
  }>;
}> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT id FROM baseline_change_proposals WHERE id = ${input.proposalId} AND enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const [proposalRow] = await tx
      .select()
      .from(baselineChangeProposals)
      .where(
        and(
          eq(baselineChangeProposals.id, input.proposalId),
          eq(baselineChangeProposals.enterpriseId, input.enterpriseId),
        ),
      )
      .limit(1);
    if (!proposalRow) {
      throw new DomainError('NOT_FOUND', '基线变更提案不存在', {
        operation: 'baseline_proposal.apply',
      });
    }
    if (proposalRow.status !== 'pending_confirmation') {
      throw new DomainError(
        'CONFLICT',
        `提案状态为「${proposalRow.status}」，仅待确认态（pending_confirmation）可以执行生效`,
        { operation: 'baseline_proposal.apply' },
      );
    }
    if (proposalRow.contentSha256 !== input.expectedSha256) {
      throw new DomainError(
        'CONFLICT',
        '提案内容摘要校验失败（疑似审批期间被篡改或版本不一致），已拒绝执行',
        { operation: 'baseline_proposal.apply', field: 'expectedSha256' },
      );
    }

    const l1Patch = parseL1PatchOrThrow(proposalRow.l1PatchJson, 'baseline_proposal.apply');
    const evidenceOps = parseEvidenceOpsOrThrow(
      proposalRow.evidenceOpsJson,
      'baseline_proposal.apply',
    );
    const now = new Date();
    let l1Updated = false;

    if (Object.keys(l1Patch).length > 0) {
      await tx.execute(
        sql`SELECT enterprise_id FROM enterprise_product_profiles WHERE enterprise_id = ${input.enterpriseId} FOR UPDATE`,
      );
      const [existingProfile] = await tx
        .select()
        .from(enterpriseProductProfiles)
        .where(eq(enterpriseProductProfiles.enterpriseId, input.enterpriseId))
        .limit(1);

      const expectedMs = proposalRow.baseProfileUpdatedAt
        ? proposalRow.baseProfileUpdatedAt.getTime()
        : null;
      const actualMs = existingProfile?.updatedAt ? existingProfile.updatedAt.getTime() : null;
      if (expectedMs !== actualMs) {
        throw new DomainError(
          'CONFLICT',
          'L1 产品档案在提案起草后已被他人修改（乐观锁冲突），整个事务已回滚；请让 AI 基于最新档案重新生成提案',
          { operation: 'baseline_proposal.apply', field: 'baseProfileUpdatedAt' },
        );
      }

      const mergedProductName = l1Patch.productName ?? existingProfile?.productName ?? '未命名产品';
      const mergedValues = {
        enterpriseId: input.enterpriseId,
        productName: mergedProductName,
        tagline: l1Patch.tagline ?? existingProfile?.tagline ?? '',
        websiteUrl: l1Patch.websiteUrl ?? existingProfile?.websiteUrl ?? '',
        downloadUrl: l1Patch.downloadUrl ?? existingProfile?.downloadUrl ?? '',
        summary: l1Patch.summary ?? existingProfile?.summary ?? '',
        targetAudiencesJson: l1Patch.targetAudiences ?? existingProfile?.targetAudiencesJson ?? [],
        valuePropsJson: l1Patch.valueProps ?? existingProfile?.valuePropsJson ?? [],
        useCasesJson: l1Patch.useCases ?? existingProfile?.useCasesJson ?? [],
        differentiatorsJson: l1Patch.differentiators ?? existingProfile?.differentiatorsJson ?? [],
        ctaText: l1Patch.ctaText ?? existingProfile?.ctaText ?? '',
        brandTone: l1Patch.brandTone ?? existingProfile?.brandTone ?? '',
        forbiddenClaimsJson: l1Patch.forbiddenClaims ?? existingProfile?.forbiddenClaimsJson ?? [],
        operatingPrinciplesJson:
          l1Patch.operatingPrinciples ?? existingProfile?.operatingPrinciplesJson ?? [],
        // Always preserve brand visual pack fields when applying text baseline proposals.
        brandAccent: existingProfile?.brandAccent ?? '',
        brandDefaultTheme: existingProfile?.brandDefaultTheme ?? 'glass',
        brandFontStyle: existingProfile?.brandFontStyle ?? 'modern_sans',
        updatedByUserId: input.userId,
        updatedAt: now,
      };

      await tx
        .insert(enterpriseProductProfiles)
        .values(mergedValues)
        .onConflictDoUpdate({
          target: enterpriseProductProfiles.enterpriseId,
          set: mergedValues,
        });

      await appendAuditLog(tx, {
        enterpriseId: input.enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: input.userId,
        action: 'product_profile.updated_via_proposal',
        targetType: 'enterprise_product_profile',
        targetId: input.enterpriseId,
        outcome: 'allowed',
        reason: input.note || proposalRow.title,
        metadata: {
          proposalId: proposalRow.id,
          updatedFields: Object.keys(l1Patch),
        },
      });
      l1Updated = true;
    }

    const evidenceResults: Array<{
      op: BaselineProposalEvidenceOp['op'];
      itemId: string;
      code: string;
      version: number;
      status: EvidenceStatus;
      suspendedCampaignIds?: string[];
      quarantinedMemoryIds?: string[];
    }> = [];

    for (const op of evidenceOps) {
      if (op.op === 'create') {
        const projectCode = op.projectCode?.trim() || null;
        if (projectCode) {
          const [project] = await tx
            .select({ id: projects.id })
            .from(projects)
            .where(and(eq(projects.enterpriseId, input.enterpriseId), eq(projects.code, projectCode)));
          if (!project) {
            throw new DomainError('NOT_FOUND', `项目 ${projectCode} 不存在`, {
              operation: 'baseline_proposal.apply.evidence_create',
            });
          }
        }
        const [maxRow] = await tx
          .select({ maxVersion: sql<number>`coalesce(max(${evidenceItems.version}), 0)` })
          .from(evidenceItems)
          .where(and(eq(evidenceItems.enterpriseId, input.enterpriseId), eq(evidenceItems.code, op.code)));
        const currentMax = Number(maxRow?.maxVersion ?? 0);
        if (currentMax > 0 && !op.createNewVersion) {
          throw new DomainError(
            'CONFLICT',
            `证据编号 ${op.code} 已存在（如需覆盖升级请设为 createNewVersion: true 或使用 revise）`,
            { operation: 'baseline_proposal.apply.evidence_create' },
          );
        }
        const [created] = await tx
          .insert(evidenceItems)
          .values({
            enterpriseId: input.enterpriseId,
            projectCode,
            code: op.code,
            version: currentMax + 1,
            title: op.title,
            claimText: op.claimText,
            sourceType: op.sourceType,
            status: op.status,
            createdByUserId: input.userId,
          })
          .returning();
        await appendAuditLog(tx, {
          enterpriseId: input.enterpriseId,
          scope: 'enterprise',
          actorType: 'user',
          actorId: input.userId,
          action: 'evidence.created_via_proposal',
          targetType: 'evidence_item',
          targetId: created!.id,
          outcome: 'allowed',
          metadata: {
            proposalId: proposalRow.id,
            code: created!.code,
            version: created!.version,
            status: created!.status,
          },
        });
        evidenceResults.push({
          op: 'create',
          itemId: created!.id,
          code: created!.code,
          version: created!.version,
          status: created!.status as EvidenceStatus,
        });
      } else if (op.op === 'revise') {
        const target = await resolveEvidenceRowForUpdate(
          tx,
          input.enterpriseId,
          op,
          'baseline_proposal.apply.evidence_revise',
        );
        if (target.status === 'revoked') {
          throw new DomainError('CONFLICT', `证据 ${target.code} 已撤回，不能再修订`, {
            operation: 'baseline_proposal.apply.evidence_revise',
          });
        }
        const updateSet: Partial<typeof evidenceItems.$inferInsert> = { updatedAt: now };
        if (op.title !== undefined) updateSet.title = op.title;
        if (op.claimText !== undefined) updateSet.claimText = op.claimText;
        if (op.sourceType !== undefined) updateSet.sourceType = op.sourceType;
        if (op.status !== undefined) updateSet.status = op.status;

        const [updated] = await tx
          .update(evidenceItems)
          .set(updateSet)
          .where(and(eq(evidenceItems.id, target.id), eq(evidenceItems.enterpriseId, input.enterpriseId)))
          .returning();
        await appendAuditLog(tx, {
          enterpriseId: input.enterpriseId,
          scope: 'enterprise',
          actorType: 'user',
          actorId: input.userId,
          action: 'evidence.updated_via_proposal',
          targetType: 'evidence_item',
          targetId: updated!.id,
          outcome: 'allowed',
          metadata: {
            proposalId: proposalRow.id,
            code: updated!.code,
            version: updated!.version,
            statusChanged:
              op.status !== undefined && op.status !== target.status
                ? { from: target.status, to: op.status }
                : undefined,
          },
        });
        evidenceResults.push({
          op: 'revise',
          itemId: updated!.id,
          code: updated!.code,
          version: updated!.version,
          status: updated!.status as EvidenceStatus,
        });
      } else {
        const target = await resolveEvidenceRowForUpdate(
          tx,
          input.enterpriseId,
          op,
          'baseline_proposal.apply.evidence_revoke',
        );
        if (target.status === 'revoked') {
          throw new DomainError('CONFLICT', `证据 ${target.code} 已撤回，请勿重复操作`, {
            operation: 'baseline_proposal.apply.evidence_revoke',
          });
        }
        const [revoked] = await tx
          .update(evidenceItems)
          .set({
            status: 'revoked',
            revokedAt: now,
            revokedReason: op.reason,
            revokedByUserId: input.userId,
            updatedAt: now,
          })
          .where(and(eq(evidenceItems.id, target.id), eq(evidenceItems.enterpriseId, input.enterpriseId)))
          .returning();
        await appendAuditLog(tx, {
          enterpriseId: input.enterpriseId,
          scope: 'enterprise',
          actorType: 'user',
          actorId: input.userId,
          action: 'evidence.revoked_via_proposal',
          targetType: 'evidence_item',
          targetId: revoked!.id,
          outcome: 'allowed',
          reason: op.reason,
          metadata: {
            proposalId: proposalRow.id,
            code: revoked!.code,
            version: revoked!.version,
          },
        });
        // Reuse the outer transaction (Drizzle issues a SAVEPOINT) so revocation cascades roll back atomically on error.
        const suspendedCampaignIds = await suspendCampaignsByRevokedEvidence(
          tx as unknown as AppDatabase,
          input.enterpriseId,
          revoked!.id,
          revoked!.code,
        );
        const quarantinedMemoryIds = await quarantineMemoriesByRevokedEvidence(
          tx as unknown as AppDatabase,
          input.enterpriseId,
          revoked!.id,
          revoked!.code,
          op.reason,
        );
        evidenceResults.push({
          op: 'revoke',
          itemId: revoked!.id,
          code: revoked!.code,
          version: revoked!.version,
          status: 'revoked',
          suspendedCampaignIds,
          quarantinedMemoryIds,
        });
      }
    }

    const applyResult = {
      l1Updated,
      evidenceOpCount: evidenceResults.length,
      evidenceResults,
    };

    const [finalProposal] = await tx
      .update(baselineChangeProposals)
      .set({
        status: 'applied',
        appliedByUserId: input.userId,
        appliedAt: now,
        applyResultJson: applyResult,
        updatedAt: now,
      })
      .where(
        and(
          eq(baselineChangeProposals.id, proposalRow.id),
          eq(baselineChangeProposals.enterpriseId, input.enterpriseId),
        ),
      )
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'baseline_proposal.applied',
      targetType: 'baseline_change_proposal',
      targetId: proposalRow.id,
      outcome: 'allowed',
      reason: input.note || proposalRow.title,
      metadata: applyResult,
    });

    return {
      proposal: toView(finalProposal!),
      l1Updated,
      evidenceResults,
    };
  });
}
