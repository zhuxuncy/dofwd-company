import { createHash, randomUUID } from 'node:crypto';
import {
  CAPABILITY_POLICY_FIELD_LABELS,
  DomainError,
  STANDARD_CAPABILITY_PACKS,
  STANDARD_CAPABILITY_PACK_MAP,
  capabilityPolicyChangeSchema,
  capabilityPolicyWhenSchema,
  formatCapabilityPolicyValue,
  formatCapabilityWhenScope,
  inferCapabilityIdForChannel,
  isSkillMemberOfPack,
  isValidCapabilityId,
  resolveEffectiveCapabilityPolicy,
  skillKeyToDshName,
  type AiRoleKey,
  type CapabilityExecutionMode,
  type CapabilityId,
  type CapabilityPolicyChange,
  type CapabilityPolicyMode,
  type CapabilityPolicyRule,
  type CapabilityPolicyValues,
  type CapabilityPolicyWhen,
  type CapabilityRevisionEntry,
  type SkillDefinition,
  type StandardCapabilityPack,
} from '@dofwd-company/contracts';
import {
  capabilityPolicyProposals,
  capabilityRunRecords,
  enterpriseCapabilityBindings,
  type AppDatabase,
  type CapabilityPolicyDiffItem,
  type CapabilityPolicyDiffPreview,
} from '@dofwd-company/db';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { appendAuditLog } from './control-service.js';
import { listEnterpriseRolesAndSkills, type OfficialSkillPackageSeed } from './skills-service.js';

export interface CapabilityProposalView {
  id: string;
  enterpriseId: string;
  capabilityId: CapabilityId;
  baseVersion: string;
  expectedRevision: number;
  action: 'add_rule' | 'remove_rule' | 'reset_standard';
  targetRuleId: string | null;
  title: string;
  rationale: string;
  when: CapabilityPolicyWhen;
  change: CapabilityPolicyChange;
  diffPreview: CapabilityPolicyDiffPreview;
  contentSha256: string;
  source: 'user_confirmed' | 'admin_manual';
  status: 'pending' | 'applied' | 'rejected' | 'superseded';
  gateId: string | null;
  dshSessionId: string | null;
  appliedRevision: number | null;
  decisionNote: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EnterpriseCapabilityView {
  capabilityId: CapabilityId;
  baseVersion: string;
  name: string;
  description: string;
  roleKeys: readonly AiRoleKey[];
  entrySummary: string;
  defaultChannels: readonly string[];
  requiredSkillKeys: readonly string[];
  optionalSkillKeys: readonly string[];
  defaultPolicy: CapabilityPolicyValues;
  enabled: boolean;
  mode: CapabilityPolicyMode;
  revision: number;
  ready: boolean;
  missingRequiredSkillKeys: string[];
  disabledOptionalSkillKeys: string[];
  effectiveSkillKeys: string[];
  activeRules: CapabilityPolicyRule[];
  revisionHistory: CapabilityRevisionEntry[];
  pendingProposals: CapabilityProposalView[];
}

export interface CapabilityRunRecordView {
  id: string;
  enterpriseId: string;
  runId: string;
  attemptId: number;
  executionMode: CapabilityExecutionMode;
  roleKey: string;
  capabilityId: string;
  baseVersion: string;
  revision: number;
  projectCode: string | null;
  channel: string | null;
  campaignId: string | null;
  operatingNodeId: string | null;
  matchedRuleIds: string[];
  resolvedPlanSha256: string;
  loadedSkillKeys: string[];
  copySha256: string | null;
  status: string;
  reworkReason: string | null;
  durationMs: number | null;
  humanWaitMs: number | null;
  tokenUsage: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Deterministic SHA-256 fingerprint for a campaign's headline + body.
 * Changing either invalidates a previously confirmed copy approval.
 */
export function computeCampaignCopySha256(
  headline?: string | null,
  body?: string | null,
): string {
  const normalized = `${(headline ?? '').trim()}\n---\n${(body ?? '').trim()}`;
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`).join(',')}}`;
}

export function computeCapabilityProposalSha256(input: {
  capabilityId: CapabilityId;
  baseVersion: string;
  expectedRevision: number;
  action: 'add_rule' | 'remove_rule' | 'reset_standard';
  targetRuleId?: string | null;
  when: CapabilityPolicyWhen;
  change: CapabilityPolicyChange;
}): string {
  return createHash('sha256')
    .update(
      stableJson({
        capabilityId: input.capabilityId,
        baseVersion: input.baseVersion,
        expectedRevision: input.expectedRevision,
        action: input.action,
        targetRuleId: input.targetRuleId ?? null,
        when: input.when,
        change: input.change,
      }),
      'utf8',
    )
    .digest('hex');
}

function assertCapabilityPack(capabilityId: string, operation: string): StandardCapabilityPack {
  if (!isValidCapabilityId(capabilityId)) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `未知能力包标识：${capabilityId}（可选：content.xhs / content.wechat_oa）`,
      { operation, field: 'capabilityId' },
    );
  }
  return STANDARD_CAPABILITY_PACK_MAP[capabilityId];
}

function toProposalView(row: typeof capabilityPolicyProposals.$inferSelect): CapabilityProposalView {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    capabilityId: row.capabilityId as CapabilityId,
    baseVersion: row.baseVersion,
    expectedRevision: row.expectedRevision,
    action: row.action,
    targetRuleId: row.targetRuleId,
    title: row.title,
    rationale: row.rationale,
    when: (row.whenJson ?? {}) as CapabilityPolicyWhen,
    change: (row.changeJson ?? {}) as CapabilityPolicyChange,
    diffPreview: (row.diffPreviewJson ?? {
      capabilityName: '',
      scopeText: '',
      impactText: '',
      items: [],
    }) as CapabilityPolicyDiffPreview,
    contentSha256: row.contentSha256,
    source: row.source,
    status: row.status,
    gateId: row.gateId,
    dshSessionId: row.dshSessionId,
    appliedRevision: row.appliedRevision,
    decisionNote: row.decisionNote,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toRunRecordView(row: typeof capabilityRunRecords.$inferSelect): CapabilityRunRecordView {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    runId: row.runId,
    attemptId: row.attemptId,
    executionMode: row.executionMode,
    roleKey: row.roleKey,
    capabilityId: row.capabilityId,
    baseVersion: row.baseVersion,
    revision: row.revision,
    projectCode: row.projectCode,
    channel: row.channel,
    campaignId: row.campaignId,
    operatingNodeId: row.operatingNodeId,
    matchedRuleIds: row.matchedRuleIdsJson ?? [],
    resolvedPlanSha256: row.resolvedPlanSha256,
    loadedSkillKeys: row.loadedSkillKeysJson ?? [],
    copySha256: row.copySha256,
    status: row.status,
    reworkReason: row.reworkReason,
    durationMs: row.durationMs,
    humanWaitMs: row.humanWaitMs,
    tokenUsage: row.tokenUsageJson ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function ensureBindingRowTx(
  tx: Parameters<Parameters<AppDatabase['transaction']>[0]>[0],
  enterpriseId: string,
  pack: StandardCapabilityPack,
) {
  await tx
    .insert(enterpriseCapabilityBindings)
    .values({
      enterpriseId,
      capabilityId: pack.capabilityId,
      enabled: true,
      mode: 'confirm_each',
      baseVersion: pack.baseVersion,
      revision: 0,
      activeRulesJson: [],
      revisionHistoryJson: [],
    })
    .onConflictDoNothing({
      target: [enterpriseCapabilityBindings.enterpriseId, enterpriseCapabilityBindings.capabilityId],
    });

  const [row] = await tx
    .select()
    .from(enterpriseCapabilityBindings)
    .where(
      and(
        eq(enterpriseCapabilityBindings.enterpriseId, enterpriseId),
        eq(enterpriseCapabilityBindings.capabilityId, pack.capabilityId),
      ),
    )
    .for('update');

  if (!row) {
    throw new DomainError('PERMANENT_FAILURE', `初始化能力包绑定失败：${pack.capabilityId}`, {
      operation: 'capability.binding.ensure',
    });
  }
  return row;
}

async function loadRoleSkillsMap(
  db: AppDatabase,
  enterpriseId: string,
  officialCatalog?: readonly OfficialSkillPackageSeed[],
): Promise<Map<string, SkillDefinition>> {
  const data = await listEnterpriseRolesAndSkills(db, enterpriseId, { officialCatalog });
  const map = new Map<string, SkillDefinition>();
  for (const skill of data.skills) {
    map.set(skill.skillKey, skill);
  }
  return map;
}

function buildCapabilityDiffPreview(input: {
  pack: StandardCapabilityPack;
  mode: CapabilityPolicyMode;
  activeRules: readonly CapabilityPolicyRule[];
  when: CapabilityPolicyWhen;
  change: CapabilityPolicyChange;
}): CapabilityPolicyDiffPreview {
  const current = resolveEffectiveCapabilityPolicy({
    pack: input.pack,
    mode: input.mode,
    activeRules: input.activeRules,
    context: {
      projectCode: input.when.projectCode,
      channel: input.when.channel,
      needsNewVisual: input.when.needsNewVisual,
      executionMode: 'interactive',
    },
  }).effectivePolicy;

  const items: CapabilityPolicyDiffItem[] = [];
  const impactNotes: string[] = [];
  const keys = Object.keys(input.change) as Array<keyof CapabilityPolicyChange>;

  for (const field of keys) {
    const proposed = input.change[field];
    if (proposed === undefined) continue;
    const prev = current[field];
    items.push({
      field,
      label: CAPABILITY_POLICY_FIELD_LABELS[field],
      currentValue: formatCapabilityPolicyValue(field, prev),
      proposedValue: formatCapabilityPolicyValue(field, proposed),
    });
    if (
      (field === 'confirmCopyBeforeVisual' || field === 'confirmStoryboardBeforeVisual') &&
      proposed !== prev
    ) {
      impactNotes.push(
        proposed
          ? `启用「${CAPABILITY_POLICY_FIELD_LABELS[field]}」会多一次人工确认等待，可减少改稿返工。`
          : `关闭「${CAPABILITY_POLICY_FIELD_LABELS[field]}」可减少等待，但需注意若同时命中其他要求确认的规则仍会保留确认。`,
      );
    }
    if (field === 'candidateTitleCount' && proposed !== prev) {
      impactNotes.push(`候选标题数由 ${String(prev)} 个调整为 ${String(proposed)} 个。`);
    }
  }

  return {
    capabilityName: input.pack.name,
    scopeText: formatCapabilityWhenScope(input.when),
    impactText:
      impactNotes.length > 0
        ? impactNotes.join(' ')
        : '仅调整本企业工作方式偏好，不影响独立审查、正式发布审批、预算或工具权限。',
    items,
  };
}

export async function listEnterpriseCapabilities(
  db: AppDatabase,
  enterpriseId: string,
  options?: { roleKey?: AiRoleKey; officialCatalog?: readonly OfficialSkillPackageSeed[] },
): Promise<EnterpriseCapabilityView[]> {
  const [bindings, proposals, skillMap] = await Promise.all([
    db
      .select()
      .from(enterpriseCapabilityBindings)
      .where(eq(enterpriseCapabilityBindings.enterpriseId, enterpriseId)),
    db
      .select()
      .from(capabilityPolicyProposals)
      .where(
        and(
          eq(capabilityPolicyProposals.enterpriseId, enterpriseId),
          eq(capabilityPolicyProposals.status, 'pending'),
        ),
      )
      .orderBy(desc(capabilityPolicyProposals.createdAt)),
    loadRoleSkillsMap(db, enterpriseId, options?.officialCatalog),
  ]);

  const bindingByCap = new Map(bindings.map((b) => [b.capabilityId, b]));
  const proposalsByCap = new Map<string, CapabilityProposalView[]>();
  for (const p of proposals) {
    const list = proposalsByCap.get(p.capabilityId) ?? [];
    list.push(toProposalView(p));
    proposalsByCap.set(p.capabilityId, list);
  }

  return STANDARD_CAPABILITY_PACKS.filter(
    (pack) => !options?.roleKey || pack.roleKeys.includes(options.roleKey),
  ).map((pack) => {
    const binding = bindingByCap.get(pack.capabilityId);
    const enabled = binding ? binding.enabled : true;
    const mode: CapabilityPolicyMode = binding?.mode ?? 'confirm_each';
    const revision = binding?.revision ?? 0;
    const activeRules = (binding?.activeRulesJson ?? []) as CapabilityPolicyRule[];
    const revisionHistory = (binding?.revisionHistoryJson ?? []) as CapabilityRevisionEntry[];

    const missingRequiredSkillKeys = pack.requiredSkillKeys.filter(
      (key) => !skillMap.get(key)?.enabled,
    );
    const disabledOptionalSkillKeys = pack.optionalSkillKeys.filter(
      (key) => !skillMap.get(key)?.enabled,
    );
    const effectiveSkillKeys = [...pack.requiredSkillKeys, ...pack.optionalSkillKeys].filter(
      (key) => skillMap.get(key)?.enabled,
    );

    return {
      ...pack,
      enabled,
      mode,
      revision,
      ready: enabled && missingRequiredSkillKeys.length === 0,
      missingRequiredSkillKeys,
      disabledOptionalSkillKeys,
      effectiveSkillKeys,
      activeRules,
      revisionHistory,
      pendingProposals: proposalsByCap.get(pack.capabilityId) ?? [],
    };
  });
}

export async function toggleEnterpriseCapability(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    capabilityId: string;
    enabled: boolean;
    userId: string;
  },
): Promise<EnterpriseCapabilityView> {
  const pack = assertCapabilityPack(input.capabilityId, 'capability.toggle');
  const skillMap = await loadRoleSkillsMap(db, input.enterpriseId);

  if (input.enabled) {
    const missing = pack.requiredSkillKeys.filter((k) => !skillMap.get(k)?.enabled);
    if (missing.length > 0) {
      throw new DomainError(
        'CONFLICT',
        `无法启用「${pack.name}」，缺少已启用的必需技能：${missing.join('、')}。请先在下方单项技能中启用后再试。`,
        { operation: 'capability.toggle', field: 'enabled' },
      );
    }
  }

  await db.transaction(async (tx) => {
    const row = await ensureBindingRowTx(tx, input.enterpriseId, pack);
    await tx
      .update(enterpriseCapabilityBindings)
      .set({
        enabled: input.enabled,
        updatedByUserId: input.userId,
        updatedAt: new Date(),
      })
      .where(eq(enterpriseCapabilityBindings.id, row.id));

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: input.enabled ? 'capability.enabled' : 'capability.disabled',
      targetType: 'capability_pack',
      targetId: pack.capabilityId,
      outcome: 'allowed',
      metadata: { capabilityId: pack.capabilityId, enabled: input.enabled },
    });
  });

  const [updated] = await listEnterpriseCapabilities(db, input.enterpriseId);
  const found = (await listEnterpriseCapabilities(db, input.enterpriseId)).find(
    (c) => c.capabilityId === pack.capabilityId,
  );
  return found ?? updated!;
}

export async function updateEnterpriseCapabilityMode(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    capabilityId: string;
    mode: CapabilityPolicyMode;
    userId: string;
  },
): Promise<EnterpriseCapabilityView> {
  const pack = assertCapabilityPack(input.capabilityId, 'capability.mode');

  await db.transaction(async (tx) => {
    const row = await ensureBindingRowTx(tx, input.enterpriseId, pack);
    if (row.mode === input.mode) return;
    const nowIso = new Date().toISOString();
    const nextRevision = row.revision + 1;
    const entry: CapabilityRevisionEntry = {
      revision: nextRevision,
      action: 'mode_change',
      summary:
        input.mode === 'standard_only'
          ? '切换为「只用标准方案」（暂停生效企业差异策略）'
          : '切换为「每次先确认」（恢复已批准的企业差异策略）',
      actorUserId: input.userId,
      createdAt: nowIso,
    };
    const nextHistory = [...(row.revisionHistoryJson ?? []), entry];
    await tx
      .update(enterpriseCapabilityBindings)
      .set({
        mode: input.mode,
        revision: nextRevision,
        revisionHistoryJson: nextHistory,
        updatedByUserId: input.userId,
        updatedAt: new Date(),
      })
      .where(eq(enterpriseCapabilityBindings.id, row.id));

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'capability.mode_changed',
      targetType: 'capability_pack',
      targetId: pack.capabilityId,
      outcome: 'allowed',
      metadata: { capabilityId: pack.capabilityId, mode: input.mode, revision: nextRevision },
    });
  });

  const found = (await listEnterpriseCapabilities(db, input.enterpriseId)).find(
    (c) => c.capabilityId === pack.capabilityId,
  );
  if (!found) {
    throw new DomainError('NOT_FOUND', `能力包不存在：${pack.capabilityId}`, {
      operation: 'capability.mode',
    });
  }
  return found;
}

export interface ResolvedCapabilityPlan {
  capabilityId: CapabilityId;
  name: string;
  baseVersion: string;
  revision: number;
  mode: CapabilityPolicyMode;
  executionMode: CapabilityExecutionMode;
  enabled: boolean;
  blocked: boolean;
  blockReason: string | null;
  entrySummary: string;
  effectivePolicy: CapabilityPolicyValues;
  matchedRuleIds: string[];
  conflicts: ReturnType<typeof resolveEffectiveCapabilityPolicy>['conflicts'];
  interactiveGateBypassed: boolean;
  availableSkills: Array<{
    skillKey: string;
    dshName: string;
    name: string;
    required: boolean;
    triggerHint: string;
    version: number;
  }>;
  missingRequiredSkillKeys: string[];
  resolvedPlanSha256: string;
}

async function upsertCapabilityRunRecord(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    runId: string;
    attemptId?: number;
    executionMode: CapabilityExecutionMode;
    roleKey: string;
    capabilityId: CapabilityId;
    baseVersion: string;
    revision: number;
    projectCode?: string | null;
    channel?: string | null;
    campaignId?: string | null;
    operatingNodeId?: string | null;
    dshSessionId?: string | null;
    matchedRuleIds: string[];
    resolvedPlanSha256: string;
    copySha256?: string | null;
    loadedSkillKeyToAppend?: string;
    status?: string;
  },
): Promise<void> {
  const attemptId = input.attemptId ?? 1;
  const now = new Date();
  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(capabilityRunRecords)
      .where(
        and(
          eq(capabilityRunRecords.enterpriseId, input.enterpriseId),
          eq(capabilityRunRecords.runId, input.runId),
          eq(capabilityRunRecords.attemptId, attemptId),
        ),
      )
      .for('update');

    if (!existing) {
      await tx.insert(capabilityRunRecords).values({
        enterpriseId: input.enterpriseId,
        runId: input.runId,
        attemptId,
        executionMode: input.executionMode,
        roleKey: input.roleKey,
        capabilityId: input.capabilityId,
        baseVersion: input.baseVersion,
        revision: input.revision,
        projectCode: input.projectCode ?? null,
        channel: input.channel ?? null,
        campaignId: input.campaignId ?? null,
        operatingNodeId: input.operatingNodeId ?? null,
        dshSessionId: input.dshSessionId ?? null,
        matchedRuleIdsJson: input.matchedRuleIds,
        resolvedPlanSha256: input.resolvedPlanSha256,
        loadedSkillKeysJson: input.loadedSkillKeyToAppend ? [input.loadedSkillKeyToAppend] : [],
        copySha256: input.copySha256 ?? null,
        status: input.status ?? 'running',
        createdAt: now,
        updatedAt: now,
      });
      return;
    }

    const loaded = new Set(existing.loadedSkillKeysJson ?? []);
    if (input.loadedSkillKeyToAppend) loaded.add(input.loadedSkillKeyToAppend);

    await tx
      .update(capabilityRunRecords)
      .set({
        revision: input.revision,
        matchedRuleIdsJson:
          input.matchedRuleIds.length > 0 ? input.matchedRuleIds : existing.matchedRuleIdsJson,
        resolvedPlanSha256: input.resolvedPlanSha256 || existing.resolvedPlanSha256,
        loadedSkillKeysJson: [...loaded],
        copySha256: input.copySha256 ?? existing.copySha256,
        status: input.status ?? existing.status,
        updatedAt: now,
      })
      .where(eq(capabilityRunRecords.id, existing.id));
  });
}

export async function resolveEnterpriseCapabilityPlan(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    roleKey: AiRoleKey;
    capabilityId?: string | null;
    channel?: string | null;
    projectCode?: string | null;
    needsNewVisual?: boolean | null;
    executionMode: CapabilityExecutionMode;
    oneOffOverride?: Partial<CapabilityPolicyChange> | null;
    runId?: string | null;
    dshSessionId?: string | null;
    campaignId?: string | null;
    operatingNodeId?: string | null;
    copySha256?: string | null;
  },
): Promise<ResolvedCapabilityPlan> {
  const inferredId = input.capabilityId?.trim() || inferCapabilityIdForChannel(input.channel);
  if (!inferredId || !isValidCapabilityId(inferredId)) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `无法识别对应的能力包（capabilityId=${input.capabilityId ?? '空'}，channel=${input.channel ?? '空'}）`,
      { operation: 'capability.plan.resolve' },
    );
  }
  const pack = STANDARD_CAPABILITY_PACK_MAP[inferredId];
  if (!pack.roleKeys.includes(input.roleKey)) {
    throw new DomainError(
      'FORBIDDEN',
      `岗位「${input.roleKey}」无权使用能力包「${pack.name}」`,
      { operation: 'capability.plan.resolve' },
    );
  }

  const [bindings, skillMap] = await Promise.all([
    db
      .select()
      .from(enterpriseCapabilityBindings)
      .where(
        and(
          eq(enterpriseCapabilityBindings.enterpriseId, input.enterpriseId),
          eq(enterpriseCapabilityBindings.capabilityId, pack.capabilityId),
        ),
      )
      .limit(1),
    loadRoleSkillsMap(db, input.enterpriseId),
  ]);

  const binding = bindings[0];
  const enabled = binding ? binding.enabled : true;
  const mode: CapabilityPolicyMode = binding?.mode ?? 'confirm_each';
  const revision = binding?.revision ?? 0;
  const activeRules = (binding?.activeRulesJson ?? []) as CapabilityPolicyRule[];

  const missingRequiredSkillKeys = pack.requiredSkillKeys.filter(
    (key) => !skillMap.get(key)?.enabled,
  );
  const blocked = !enabled || missingRequiredSkillKeys.length > 0;
  const blockReason = !enabled
    ? `能力包「${pack.name}」已在企业设置中停用`
    : missingRequiredSkillKeys.length > 0
      ? `能力包「${pack.name}」缺少已启用的必需技能：${missingRequiredSkillKeys.join('、')}`
      : null;

  const merged = resolveEffectiveCapabilityPolicy({
    pack,
    mode,
    activeRules,
    context: {
      projectCode: input.projectCode,
      channel: input.channel,
      needsNewVisual: input.needsNewVisual,
      executionMode: input.executionMode,
    },
    oneOffOverride: input.oneOffOverride,
  });

  const availableSkills = [...pack.requiredSkillKeys, ...pack.optionalSkillKeys]
    .map((key) => {
      const def = skillMap.get(key);
      if (!def || !def.enabled) return null;
      return {
        skillKey: def.skillKey,
        dshName: skillKeyToDshName(def.skillKey),
        name: def.name,
        required: pack.requiredSkillKeys.includes(key),
        triggerHint: def.triggerHint,
        version: def.version,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  const resolvedPlanSha256 = createHash('sha256')
    .update(
      stableJson({
        capabilityId: pack.capabilityId,
        baseVersion: pack.baseVersion,
        revision,
        executionMode: input.executionMode,
        effectivePolicy: merged.effectivePolicy,
        matchedRuleIds: merged.matchedRuleIds,
        availableSkillKeys: availableSkills.map((s) => `${s.skillKey}@${s.version}`),
      }),
      'utf8',
    )
    .digest('hex');

  if (input.runId?.trim()) {
    await upsertCapabilityRunRecord(db, {
      enterpriseId: input.enterpriseId,
      runId: input.runId.trim(),
      executionMode: input.executionMode,
      roleKey: input.roleKey,
      capabilityId: pack.capabilityId,
      baseVersion: pack.baseVersion,
      revision,
      projectCode: input.projectCode,
      channel: input.channel,
      campaignId: input.campaignId,
      operatingNodeId: input.operatingNodeId,
      dshSessionId: input.dshSessionId,
      matchedRuleIds: merged.matchedRuleIds,
      resolvedPlanSha256,
      copySha256: input.copySha256,
      status: blocked ? 'blocked' : 'running',
    });
  }

  return {
    capabilityId: pack.capabilityId,
    name: pack.name,
    baseVersion: pack.baseVersion,
    revision,
    mode,
    executionMode: input.executionMode,
    enabled,
    blocked,
    blockReason,
    entrySummary: pack.entrySummary,
    effectivePolicy: merged.effectivePolicy,
    matchedRuleIds: merged.matchedRuleIds,
    conflicts: merged.conflicts,
    interactiveGateBypassed: merged.interactiveGateBypassed,
    availableSkills,
    missingRequiredSkillKeys,
    resolvedPlanSha256,
  };
}

export async function loadAuthorizedCapabilitySkill(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    roleKey: AiRoleKey;
    capabilityId: string;
    skillKey: string;
    executionMode: CapabilityExecutionMode;
    runId?: string | null;
    dshSessionId?: string | null;
    projectCode?: string | null;
    channel?: string | null;
    campaignId?: string | null;
    operatingNodeId?: string | null;
  },
): Promise<{
  capabilityId: CapabilityId;
  baseVersion: string;
  revision: number;
  skill: SkillDefinition;
  dshName: string;
}> {
  const pack = assertCapabilityPack(input.capabilityId, 'capability.skill.load');
  if (!pack.roleKeys.includes(input.roleKey)) {
    throw new DomainError(
      'FORBIDDEN',
      `岗位「${input.roleKey}」无权通过能力包「${pack.name}」读取技能`,
      { operation: 'capability.skill.load' },
    );
  }

  const allMemberKeys = [...pack.requiredSkillKeys, ...pack.optionalSkillKeys];
  const requested = input.skillKey.trim();
  const matchedMemberKey = allMemberKeys.find(
    (key) => key === requested || skillKeyToDshName(key) === requested.toLowerCase(),
  );
  if (!matchedMemberKey || !isSkillMemberOfPack(pack, matchedMemberKey)) {
    throw new DomainError(
      'FORBIDDEN',
      `技能「${requested}」不属于能力包「${pack.name}」，禁止越包读取`,
      { operation: 'capability.skill.load', field: 'skillKey' },
    );
  }

  const [bindings, skillMap] = await Promise.all([
    db
      .select()
      .from(enterpriseCapabilityBindings)
      .where(
        and(
          eq(enterpriseCapabilityBindings.enterpriseId, input.enterpriseId),
          eq(enterpriseCapabilityBindings.capabilityId, pack.capabilityId),
        ),
      )
      .limit(1),
    loadRoleSkillsMap(db, input.enterpriseId),
  ]);

  const binding = bindings[0];
  if (binding && !binding.enabled) {
    throw new DomainError(
      'FORBIDDEN',
      `能力包「${pack.name}」已被停用，拒绝读取其中的技能「${matchedMemberKey}」`,
      { operation: 'capability.skill.load' },
    );
  }

  const missingRequired = pack.requiredSkillKeys.filter((k) => !skillMap.get(k)?.enabled);
  if (missingRequired.length > 0) {
    throw new DomainError(
      'FORBIDDEN',
      `能力包「${pack.name}」缺少已启用的必需技能（${missingRequired.join('、')}），请先联系管理员重新启用`,
      { operation: 'capability.skill.load' },
    );
  }

  const skill = skillMap.get(matchedMemberKey);
  if (!skill || !skill.enabled) {
    throw new DomainError(
      'FORBIDDEN',
      `技能「${matchedMemberKey}」当前未启用或已被企业停用，服务端已实时拒绝读取`,
      { operation: 'capability.skill.load', field: 'skillKey' },
    );
  }

  if (input.runId?.trim()) {
    await upsertCapabilityRunRecord(db, {
      enterpriseId: input.enterpriseId,
      runId: input.runId.trim(),
      executionMode: input.executionMode,
      roleKey: input.roleKey,
      capabilityId: pack.capabilityId,
      baseVersion: pack.baseVersion,
      revision: binding?.revision ?? 0,
      projectCode: input.projectCode,
      channel: input.channel,
      campaignId: input.campaignId,
      operatingNodeId: input.operatingNodeId,
      dshSessionId: input.dshSessionId,
      matchedRuleIds: [],
      resolvedPlanSha256: '',
      loadedSkillKeyToAppend: skill.skillKey,
    });
  }

  return {
    capabilityId: pack.capabilityId,
    baseVersion: pack.baseVersion,
    revision: binding?.revision ?? 0,
    skill,
    dshName: skillKeyToDshName(skill.skillKey),
  };
}

export async function createCapabilityPolicyProposal(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    capabilityId: string;
    title: string;
    rationale?: string;
    when?: unknown;
    change: unknown;
    source?: 'user_confirmed' | 'admin_manual';
    dshSessionId?: string | null;
    createdByUserId: string;
  },
): Promise<CapabilityProposalView> {
  const pack = assertCapabilityPack(input.capabilityId, 'capability.proposal.create');
  const title = input.title.trim().slice(0, 120);
  if (title.length < 2) {
    throw new DomainError('VALIDATION_ERROR', '提案标题至少 2 个字符', {
      operation: 'capability.proposal.create',
      field: 'title',
    });
  }

  const whenParsed = capabilityPolicyWhenSchema.safeParse(input.when ?? {});
  if (!whenParsed.success) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `适用条件包含非法字段：${whenParsed.error.issues.map((i) => i.message).join('；')}`,
      { operation: 'capability.proposal.create', field: 'when' },
    );
  }
  const changeParsed = capabilityPolicyChangeSchema.safeParse(input.change);
  if (!changeParsed.success) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `工作方式变更仅允许白名单字段（禁止修改审批/预算/权限/核算规则）：${changeParsed.error.issues.map((i) => i.message).join('；')}`,
      { operation: 'capability.proposal.create', field: 'change' },
    );
  }

  const [binding] = await db
    .select()
    .from(enterpriseCapabilityBindings)
    .where(
      and(
        eq(enterpriseCapabilityBindings.enterpriseId, input.enterpriseId),
        eq(enterpriseCapabilityBindings.capabilityId, pack.capabilityId),
      ),
    )
    .limit(1);

  const expectedRevision = binding?.revision ?? 0;
  const mode: CapabilityPolicyMode = binding?.mode ?? 'confirm_each';
  const activeRules = (binding?.activeRulesJson ?? []) as CapabilityPolicyRule[];
  const diffPreview = buildCapabilityDiffPreview({
    pack,
    mode,
    activeRules,
    when: whenParsed.data,
    change: changeParsed.data,
  });

  const contentSha256 = computeCapabilityProposalSha256({
    capabilityId: pack.capabilityId,
    baseVersion: pack.baseVersion,
    expectedRevision,
    action: 'add_rule',
    when: whenParsed.data,
    change: changeParsed.data,
  });

  const [created] = await db
    .insert(capabilityPolicyProposals)
    .values({
      enterpriseId: input.enterpriseId,
      capabilityId: pack.capabilityId,
      baseVersion: pack.baseVersion,
      expectedRevision,
      action: 'add_rule',
      title,
      rationale: (input.rationale ?? '').trim().slice(0, 500),
      whenJson: whenParsed.data,
      changeJson: changeParsed.data,
      diffPreviewJson: diffPreview,
      contentSha256,
      source: input.source ?? 'user_confirmed',
      status: 'pending',
      dshSessionId: input.dshSessionId ?? null,
      createdByUserId: input.createdByUserId,
    })
    .returning();

  if (!created) {
    throw new DomainError('PERMANENT_FAILURE', '创建能力策略提案失败', {
      operation: 'capability.proposal.create',
    });
  }
  return toProposalView(created);
}

export async function listCapabilityProposalsByIds(
  db: AppDatabase,
  enterpriseId: string,
  proposalIds: readonly string[],
): Promise<Map<string, CapabilityProposalView>> {
  const uniqueIds = [...new Set(proposalIds.filter(Boolean))];
  if (uniqueIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(capabilityPolicyProposals)
    .where(
      and(
        eq(capabilityPolicyProposals.enterpriseId, enterpriseId),
        inArray(capabilityPolicyProposals.id, uniqueIds),
      ),
    );
  return new Map(rows.map((row) => [row.id, toProposalView(row)]));
}

export async function verifyCapabilityProposalReadyForGate(
  db: AppDatabase,
  input: { enterpriseId: string; proposalId: string; expectedSha256: string },
): Promise<CapabilityProposalView> {
  const [row] = await db
    .select()
    .from(capabilityPolicyProposals)
    .where(
      and(
        eq(capabilityPolicyProposals.id, input.proposalId),
        eq(capabilityPolicyProposals.enterpriseId, input.enterpriseId),
      ),
    )
    .limit(1);
  if (!row) {
    throw new DomainError('NOT_FOUND', '未找到对应的能力策略提案', {
      operation: 'capability.proposal.verify',
    });
  }
  if (row.status !== 'pending') {
    throw new DomainError('CONFLICT', `该能力策略提案已处理（状态：${row.status}），无法再次发起确认`, {
      operation: 'capability.proposal.verify',
    });
  }
  if (row.contentSha256 !== input.expectedSha256.toLowerCase()) {
    throw new DomainError('CONFLICT', '能力策略提案摘要不匹配，请重新生成预览', {
      operation: 'capability.proposal.verify',
    });
  }
  return toProposalView(row);
}

export async function linkCapabilityProposalToGate(
  db: AppDatabase,
  input: { enterpriseId: string; proposalId: string; expectedSha256: string; gateId: string },
): Promise<void> {
  await db
    .update(capabilityPolicyProposals)
    .set({ gateId: input.gateId, updatedAt: new Date() })
    .where(
      and(
        eq(capabilityPolicyProposals.id, input.proposalId),
        eq(capabilityPolicyProposals.enterpriseId, input.enterpriseId),
        eq(capabilityPolicyProposals.contentSha256, input.expectedSha256.toLowerCase()),
      ),
    );
}

export async function rejectCapabilityPolicyProposal(
  db: AppDatabase,
  input: { enterpriseId: string; proposalId: string; userId: string; reason?: string },
): Promise<CapabilityProposalView> {
  const [updated] = await db
    .update(capabilityPolicyProposals)
    .set({
      status: 'rejected',
      decidedByUserId: input.userId,
      decidedAt: new Date(),
      decisionNote: input.reason?.trim() || null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(capabilityPolicyProposals.id, input.proposalId),
        eq(capabilityPolicyProposals.enterpriseId, input.enterpriseId),
        eq(capabilityPolicyProposals.status, 'pending'),
      ),
    )
    .returning();
  if (!updated) {
    throw new DomainError('CONFLICT', '该能力策略提案不存在或已被处理', {
      operation: 'capability.proposal.reject',
    });
  }
  return toProposalView(updated);
}

export async function applyCapabilityPolicyProposalAtomic(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    proposalId: string;
    expectedSha256: string;
    userId: string;
    note?: string;
  },
): Promise<{
  proposal: CapabilityProposalView;
  alreadyApplied: boolean;
  appliedRevision: number;
  binding: EnterpriseCapabilityView;
}> {
  const expectedSha = input.expectedSha256.trim().toLowerCase();
  const txResult = await db.transaction(async (tx) => {
    const [proposal] = await tx
      .select()
      .from(capabilityPolicyProposals)
      .where(
        and(
          eq(capabilityPolicyProposals.id, input.proposalId),
          eq(capabilityPolicyProposals.enterpriseId, input.enterpriseId),
        ),
      )
      .for('update');

    if (!proposal) {
      throw new DomainError('NOT_FOUND', '未找到对应的能力策略提案', {
        operation: 'capability.proposal.apply',
      });
    }
    if (proposal.contentSha256 !== expectedSha) {
      throw new DomainError('CONFLICT', '能力策略提案摘要与确认内容不一致，请重新预览', {
        operation: 'capability.proposal.apply',
      });
    }
    if (proposal.status === 'applied') {
      return {
        proposal: toProposalView(proposal),
        alreadyApplied: true,
        appliedRevision: proposal.appliedRevision ?? proposal.expectedRevision,
        capabilityId: proposal.capabilityId as CapabilityId,
      };
    }
    if (proposal.status !== 'pending') {
      throw new DomainError('CONFLICT', `提案状态已变更为「${proposal.status}」，请重新发起提案`, {
        operation: 'capability.proposal.apply',
      });
    }

    const pack = assertCapabilityPack(proposal.capabilityId, 'capability.proposal.apply');
    const binding = await ensureBindingRowTx(tx, input.enterpriseId, pack);

    if (binding.baseVersion !== proposal.baseVersion || binding.revision !== proposal.expectedRevision) {
      await tx
        .update(capabilityPolicyProposals)
        .set({
          status: 'superseded',
          decidedByUserId: input.userId,
          decidedAt: new Date(),
          decisionNote: '基础版本或修订号已变化，提案自动过期',
          updatedAt: new Date(),
        })
        .where(eq(capabilityPolicyProposals.id, proposal.id));
      throw new DomainError(
        'CONFLICT',
        `能力包「${pack.name}」配置已更新（当前 R${binding.revision}，提案基于 R${proposal.expectedRevision}），请重新预览后再确认`,
        { operation: 'capability.proposal.apply' },
      );
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const nextRevision = binding.revision + 1;
    const ruleId = `rule-${randomUUID().slice(0, 8)}`;
    const newRule: CapabilityPolicyRule = {
      ruleId,
      when: (proposal.whenJson ?? {}) as CapabilityPolicyWhen,
      change: (proposal.changeJson ?? {}) as CapabilityPolicyChange,
      rationale: proposal.rationale || proposal.title,
      source: proposal.source,
      addedAtRevision: nextRevision,
      createdAt: nowIso,
      createdByUserId: input.userId,
    };

    const nextRules = [...((binding.activeRulesJson ?? []) as CapabilityPolicyRule[]), newRule];
    const nextHistory: CapabilityRevisionEntry[] = [
      ...((binding.revisionHistoryJson ?? []) as CapabilityRevisionEntry[]),
      {
        revision: nextRevision,
        action: 'add_rule',
        summary: `采纳「${proposal.title}」`,
        ruleId,
        proposalId: proposal.id,
        actorUserId: input.userId,
        createdAt: nowIso,
      },
    ];

    await tx
      .update(enterpriseCapabilityBindings)
      .set({
        revision: nextRevision,
        activeRulesJson: nextRules,
        revisionHistoryJson: nextHistory,
        updatedByUserId: input.userId,
        updatedAt: now,
      })
      .where(eq(enterpriseCapabilityBindings.id, binding.id));

    const [appliedProposal] = await tx
      .update(capabilityPolicyProposals)
      .set({
        status: 'applied',
        appliedRevision: nextRevision,
        decidedByUserId: input.userId,
        decidedAt: now,
        decisionNote: input.note?.trim() || null,
        updatedAt: now,
      })
      .where(eq(capabilityPolicyProposals.id, proposal.id))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'capability.policy_applied',
      targetType: 'capability_pack',
      targetId: pack.capabilityId,
      outcome: 'allowed',
      metadata: {
        proposalId: proposal.id,
        ruleId,
        revision: nextRevision,
        baseVersion: pack.baseVersion,
      },
    });

    return {
      proposal: toProposalView(appliedProposal!),
      alreadyApplied: false,
      appliedRevision: nextRevision,
      capabilityId: pack.capabilityId,
    };
  });

  const bindingView = (await listEnterpriseCapabilities(db, input.enterpriseId)).find(
    (c) => c.capabilityId === txResult.capabilityId,
  )!;

  return {
    proposal: txResult.proposal,
    alreadyApplied: txResult.alreadyApplied,
    appliedRevision: txResult.appliedRevision,
    binding: bindingView,
  };
}

export async function revokeCapabilityRule(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    capabilityId: string;
    ruleId: string;
    userId: string;
    reason?: string;
  },
): Promise<EnterpriseCapabilityView> {
  const pack = assertCapabilityPack(input.capabilityId, 'capability.rule.revoke');

  await db.transaction(async (tx) => {
    const row = await ensureBindingRowTx(tx, input.enterpriseId, pack);
    const rules = (row.activeRulesJson ?? []) as CapabilityPolicyRule[];
    const target = rules.find((r) => r.ruleId === input.ruleId);
    if (!target) {
      throw new DomainError('NOT_FOUND', `未找到生效规则：${input.ruleId}`, {
        operation: 'capability.rule.revoke',
      });
    }
    const nextRules = rules.filter((r) => r.ruleId !== input.ruleId);
    const nextRevision = row.revision + 1;
    const now = new Date();
    const nextHistory: CapabilityRevisionEntry[] = [
      ...((row.revisionHistoryJson ?? []) as CapabilityRevisionEntry[]),
      {
        revision: nextRevision,
        action: 'remove_rule',
        summary: `撤销习惯规则「${target.rationale || target.ruleId}」${input.reason?.trim() ? `：${input.reason.trim()}` : ''}`,
        ruleId: target.ruleId,
        actorUserId: input.userId,
        createdAt: now.toISOString(),
      },
    ];

    await tx
      .update(enterpriseCapabilityBindings)
      .set({
        revision: nextRevision,
        activeRulesJson: nextRules,
        revisionHistoryJson: nextHistory,
        updatedByUserId: input.userId,
        updatedAt: now,
      })
      .where(eq(enterpriseCapabilityBindings.id, row.id));

    await tx
      .update(capabilityPolicyProposals)
      .set({ status: 'superseded', updatedAt: now })
      .where(
        and(
          eq(capabilityPolicyProposals.enterpriseId, input.enterpriseId),
          eq(capabilityPolicyProposals.capabilityId, pack.capabilityId),
          eq(capabilityPolicyProposals.status, 'pending'),
        ),
      );

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'capability.rule_revoked',
      targetType: 'capability_pack',
      targetId: pack.capabilityId,
      outcome: 'allowed',
      metadata: { ruleId: input.ruleId, revision: nextRevision },
    });
  });

  return (await listEnterpriseCapabilities(db, input.enterpriseId)).find(
    (c) => c.capabilityId === pack.capabilityId,
  )!;
}

export async function resetCapabilityToStandard(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    capabilityId: string;
    userId: string;
    reason?: string;
  },
): Promise<EnterpriseCapabilityView> {
  const pack = assertCapabilityPack(input.capabilityId, 'capability.reset');

  await db.transaction(async (tx) => {
    const row = await ensureBindingRowTx(tx, input.enterpriseId, pack);
    const nextRevision = row.revision + 1;
    const now = new Date();
    const nextHistory: CapabilityRevisionEntry[] = [
      ...((row.revisionHistoryJson ?? []) as CapabilityRevisionEntry[]),
      {
        revision: nextRevision,
        action: 'reset_standard',
        summary: `一键恢复官方标准方案${input.reason?.trim() ? `：${input.reason.trim()}` : ''}`,
        actorUserId: input.userId,
        createdAt: now.toISOString(),
      },
    ];

    await tx
      .update(enterpriseCapabilityBindings)
      .set({
        mode: 'standard_only',
        revision: nextRevision,
        activeRulesJson: [],
        revisionHistoryJson: nextHistory,
        updatedByUserId: input.userId,
        updatedAt: now,
      })
      .where(eq(enterpriseCapabilityBindings.id, row.id));

    await tx
      .update(capabilityPolicyProposals)
      .set({ status: 'superseded', updatedAt: now })
      .where(
        and(
          eq(capabilityPolicyProposals.enterpriseId, input.enterpriseId),
          eq(capabilityPolicyProposals.capabilityId, pack.capabilityId),
          eq(capabilityPolicyProposals.status, 'pending'),
        ),
      );

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'capability.reset_standard',
      targetType: 'capability_pack',
      targetId: pack.capabilityId,
      outcome: 'allowed',
      metadata: { revision: nextRevision },
    });
  });

  return (await listEnterpriseCapabilities(db, input.enterpriseId)).find(
    (c) => c.capabilityId === pack.capabilityId,
  )!;
}

export async function listCapabilityRunRecords(
  db: AppDatabase,
  input: { enterpriseId: string; capabilityId?: string; limit?: number },
): Promise<CapabilityRunRecordView[]> {
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
  const whereClause = input.capabilityId
    ? and(
        eq(capabilityRunRecords.enterpriseId, input.enterpriseId),
        eq(capabilityRunRecords.capabilityId, input.capabilityId),
      )
    : eq(capabilityRunRecords.enterpriseId, input.enterpriseId);

  const rows = await db
    .select()
    .from(capabilityRunRecords)
    .where(whereClause)
    .orderBy(desc(capabilityRunRecords.createdAt))
    .limit(limit);
  return rows.map(toRunRecordView);
}
