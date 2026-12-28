import type {
  ActorKind,
  BindingRelation,
  BindingStatus,
  ExpiryProofSource,
  StopMode,
} from '@dofwd-company/contracts';

export interface RuleActor {
  id: string;
  kind: ActorKind;
  subjectCode: string;
  displayName: string;
  principalKey: string;
  relatedActorIds: string[];
  roles: string[];
  capabilities: string[];
  rights: string[];
  active: boolean;
}

export interface RuleDuty {
  dutyKey: string;
  version: number;
  name: string;
  capability: string;
  requiredRight: string;
  independentKind: string | null;
  retired: boolean;
  suspended: boolean;
}

export interface RuleBinding {
  id: string;
  actorId: string;
  roleCode: string;
  dutyKey: string;
  dutyVersion: number;
  relation: BindingRelation;
  projectScope: string;
  purpose: string;
  status: BindingStatus;
  effectiveFrom: Date;
  effectiveUntil: Date;
  expiryProofSource?: ExpiryProofSource;
  requiresManualReauth?: boolean;
}

export interface RuleStop {
  id: string;
  projectScope: string;
  mode: StopMode;
  reason: string;
  active: boolean;
  allowPostStopSettlement?: boolean;
}

export interface RuleConflict {
  bindingId: string;
  code:
    | 'UNKNOWN_ACTOR'
    | 'INACTIVE_ACTOR'
    | 'UNKNOWN_DUTY'
    | 'RETIRED_DUTY'
    | 'SUSPENDED_DUTY'
    | 'INVALID_SCOPE'
    | 'INVALID_INTERVAL'
    | 'MISSING_ROLE'
    | 'MISSING_CAPABILITY'
    | 'MISSING_RIGHT'
    | 'LEAD_OVERLAP';
  message: string;
  conflictWithBindingId?: string;
}

export interface DraftDiffItem {
  bindingId: string;
  actorName: string;
  dutyKey: string;
  dutyName: string;
  relation: BindingRelation;
  projectScope: string;
  nextStatus: 'active' | 'scheduled';
  effectiveFrom: string;
  effectiveUntil: string;
}

export interface DraftEvaluationResult {
  valid: boolean;
  diffs: DraftDiffItem[];
  conflicts: RuleConflict[];
  warnings: string[];
}

export function scopesIntersect(a: string, b: string): boolean {
  return a === b || a === '*' || b === '*';
}

export function scopeContains(parent: string, child: string): boolean {
  return parent === '*' || parent === child;
}

export function intervalsOverlap(
  a: { effectiveFrom: Date; effectiveUntil: Date },
  b: { effectiveFrom: Date; effectiveUntil: Date },
): boolean {
  return (
    a.effectiveFrom.getTime() < b.effectiveUntil.getTime() &&
    b.effectiveFrom.getTime() < a.effectiveUntil.getTime()
  );
}

/**
 * Checks conflict-of-interest / same-origin relatedness between two actors.
 * Mirrors Airumo V5's rule: renaming, swapping roles, or aliasing under the same
 * principalKey cannot bypass independent review or accounting recusal.
 */
export function areActorsRelated(actors: readonly RuleActor[], actorIdA: string, actorIdB: string): boolean {
  if (actorIdA === actorIdB) return true;
  const a = actors.find((item) => item.id === actorIdA);
  const b = actors.find((item) => item.id === actorIdB);
  if (!a || !b) return true; // Fail closed when actor identity cannot be verified.
  if (a.principalKey === b.principalKey) return true;

  const aliasesOfA = actors.filter((item) => item.principalKey === a.principalKey);
  const aliasesOfB = actors.filter((item) => item.principalKey === b.principalKey);
  const claimsLink = (source: RuleActor, target: RuleActor) =>
    source.relatedActorIds.includes(target.id) ||
    source.relatedActorIds.includes(target.subjectCode) ||
    source.relatedActorIds.includes(target.principalKey);

  return aliasesOfA.some((va) =>
    aliasesOfB.some((vb) => claimsLink(va, vb) || claimsLink(vb, va)),
  );
}

export function isScopeStopped(stops: readonly RuleStop[], projectCode: string): RuleStop | null {
  return stops.find((stop) => stop.active && scopeContains(stop.projectScope, projectCode)) ?? null;
}

export function validateBindingCandidate(
  candidate: RuleBinding,
  ctx: {
    actorsById: Map<string, RuleActor>;
    dutiesByKeyVer: Map<string, RuleDuty>;
    projectCodes: Set<string>;
  },
): RuleConflict[] {
  const conflicts: RuleConflict[] = [];
  const actor = ctx.actorsById.get(candidate.actorId);
  if (!actor) {
    return [{ bindingId: candidate.id, code: 'UNKNOWN_ACTOR', message: '找不到对应执行主体' }];
  }
  if (!actor.active) {
    conflicts.push({ bindingId: candidate.id, code: 'INACTIVE_ACTOR', message: `主体「${actor.displayName}」已停用` });
  }

  const duty = ctx.dutiesByKeyVer.get(`${candidate.dutyKey}@${candidate.dutyVersion}`);
  if (!duty) {
    conflicts.push({ bindingId: candidate.id, code: 'UNKNOWN_DUTY', message: `职责 ${candidate.dutyKey} v${candidate.dutyVersion} 不存在` });
  } else {
    if (duty.retired) {
      conflicts.push({ bindingId: candidate.id, code: 'RETIRED_DUTY', message: `职责「${duty.name}」已退役` });
    }
    if (duty.suspended) {
      conflicts.push({ bindingId: candidate.id, code: 'SUSPENDED_DUTY', message: `职责「${duty.name}」已暂停` });
    }
    if (!actor.capabilities.includes(duty.capability)) {
      conflicts.push({ bindingId: candidate.id, code: 'MISSING_CAPABILITY', message: `主体「${actor.displayName}」缺少能力 ${duty.capability}` });
    }
    if (!actor.rights.includes(duty.requiredRight)) {
      conflicts.push({ bindingId: candidate.id, code: 'MISSING_RIGHT', message: `主体「${actor.displayName}」缺少授权 ${duty.requiredRight}` });
    }
  }

  if (candidate.projectScope !== '*' && !ctx.projectCodes.has(candidate.projectScope)) {
    conflicts.push({ bindingId: candidate.id, code: 'INVALID_SCOPE', message: `项目范围 ${candidate.projectScope} 不存在` });
  }
  if (candidate.effectiveFrom.getTime() >= candidate.effectiveUntil.getTime()) {
    conflicts.push({ bindingId: candidate.id, code: 'INVALID_INTERVAL', message: '生效结束时间必须晚于开始时间' });
  }
  if (!actor.roles.includes(candidate.roleCode)) {
    conflicts.push({ bindingId: candidate.id, code: 'MISSING_ROLE', message: `主体「${actor.displayName}」未配置岗位 ${candidate.roleCode}` });
  }
  return conflicts;
}

function leadsConflict(a: RuleBinding, b: RuleBinding): boolean {
  return (
    a.id !== b.id &&
    a.relation === 'lead' &&
    b.relation === 'lead' &&
    a.dutyKey === b.dutyKey &&
    scopesIntersect(a.projectScope, b.projectScope) &&
    intervalsOverlap(a, b)
  );
}

/**
 * Validates a batch of draft bindings against both existing active/scheduled bindings
 * and sibling drafts in the same commit. Enforces at most one lead per duty/scope/interval.
 */
export function evaluateDraftBatch(params: {
  existingBindings: readonly RuleBinding[];
  drafts: readonly RuleBinding[];
  actors: readonly RuleActor[];
  duties: readonly RuleDuty[];
  projectCodes: readonly string[];
  now: Date;
}): DraftEvaluationResult {
  const actorsById = new Map(params.actors.map((a) => [a.id, a]));
  const dutiesByKeyVer = new Map(params.duties.map((d) => [`${d.dutyKey}@${d.version}`, d]));
  const projectCodes = new Set(params.projectCodes);

  const liveExisting = params.existingBindings.filter(
    (b) => (b.status === 'active' || b.status === 'scheduled') && b.effectiveUntil.getTime() > params.now.getTime(),
  );

  const conflicts: RuleConflict[] = [];
  const diffs: DraftDiffItem[] = [];
  const warnings: string[] = [];

  for (let i = 0; i < params.drafts.length; i += 1) {
    const draft = params.drafts[i]!;
    conflicts.push(...validateBindingCandidate(draft, { actorsById, dutiesByKeyVer, projectCodes }));

    for (const current of liveExisting) {
      if (leadsConflict(draft, current)) {
        conflicts.push({
          bindingId: draft.id,
          code: 'LEAD_OVERLAP',
          message: `职责 ${draft.dutyKey} 在范围「${draft.projectScope}」与现有主责存在重叠（禁止静默覆盖）`,
          conflictWithBindingId: current.id,
        });
      }
    }

    for (let j = i + 1; j < params.drafts.length; j += 1) {
      const sibling = params.drafts[j]!;
      if (leadsConflict(draft, sibling)) {
        conflicts.push({
          bindingId: draft.id,
          code: 'LEAD_OVERLAP',
          message: `职责 ${draft.dutyKey} 在本次待提交草案中存在多名主责重叠`,
          conflictWithBindingId: sibling.id,
        });
      }
    }

    const actor = actorsById.get(draft.actorId);
    const duty = dutiesByKeyVer.get(`${draft.dutyKey}@${draft.dutyVersion}`);
    const nextStatus = draft.effectiveFrom.getTime() <= params.now.getTime() ? 'active' : 'scheduled';
    if (draft.effectiveUntil.getTime() <= params.now.getTime()) {
      warnings.push(`草案 ${draft.dutyKey} 的结束时间已过期，提交后将立即失效。`);
    }
    diffs.push({
      bindingId: draft.id,
      actorName: actor?.displayName ?? '未知主体',
      dutyKey: draft.dutyKey,
      dutyName: duty?.name ?? draft.dutyKey,
      relation: draft.relation,
      projectScope: draft.projectScope,
      nextStatus,
      effectiveFrom: draft.effectiveFrom.toISOString(),
      effectiveUntil: draft.effectiveUntil.toISOString(),
    });
  }

  return { valid: conflicts.length === 0, diffs, conflicts, warnings };
}

export interface AuthorityCheckInput {
  projectCode: string;
  dutyKey: string;
  relation?: BindingRelation;
  excludedActorIds?: readonly string[];
  now: Date;
  bindings: readonly RuleBinding[];
  actors: readonly RuleActor[];
  stops: readonly RuleStop[];
  /** When true, clock rollback was detected and short-term/expiry-sensitive grants must fail closed. */
  clockDegraded?: boolean;
  /** Explicit allow-list for post-stop settlement of pre-stop actions (P1-29). */
  allowPostStopSettlement?: boolean;
}

export type AuthorityCheckResult =
  | { ok: true; actor: RuleActor; binding: RuleBinding }
  | {
      ok: false;
      code:
        | 'EMERGENCY_STOPPED'
        | 'VACANT'
        | 'CONFLICT'
        | 'RECUSAL_CONFLICT'
        | 'HISTORICAL_PROOF_MISSING'
        | 'CLOCK_DEGRADED';
      message: string;
    };

/**
 * Resolves the sole effective actor for a duty/project at `now`.
 * Never falls back to role templates or stale bindings; fails closed on vacancy, overlap,
 * missing historical expiry proof (P0-03), clock rollback, or emergency stop.
 */
export function checkDutyAuthority(input: AuthorityCheckInput): AuthorityCheckResult {
  const activeStop = isScopeStopped(input.stops, input.projectCode);
  if (activeStop) {
    const canSettle =
      input.allowPostStopSettlement === true &&
      input.dutyKey === 'ledger' &&
      activeStop.allowPostStopSettlement === true;
    if (!canSettle) {
      return {
        ok: false,
        code: 'EMERGENCY_STOPPED',
        message: `范围「${activeStop.projectScope}」处于${activeStop.mode === 'takeover' ? '接管' : '紧急停派'}状态：${activeStop.reason}`,
      };
    }
  }

  const relation = input.relation ?? 'lead';
  const matches = input.bindings.filter(
    (b) =>
      b.status === 'active' &&
      b.dutyKey === input.dutyKey &&
      b.relation === relation &&
      scopeContains(b.projectScope, input.projectCode) &&
      b.effectiveFrom.getTime() <= input.now.getTime() &&
      input.now.getTime() < b.effectiveUntil.getTime(),
  );

  if (matches.length === 0) {
    return { ok: false, code: 'VACANT', message: `项目「${input.projectCode}」的职责「${input.dutyKey}」当前空缺` };
  }
  if ((relation === 'lead' || relation === 'execute') && matches.length > 1) {
    return {
      ok: false,
      code: 'CONFLICT',
      message: `职责「${input.dutyKey}」（${relation}）存在多条重叠任职，禁止任选一人`,
    };
  }

  const excluded = input.excludedActorIds ?? [];
  for (const binding of matches) {
    if (binding.expiryProofSource === 'missing_historical_proof' || binding.requiresManualReauth === true) {
      return {
        ok: false,
        code: 'HISTORICAL_PROOF_MISSING',
        message: `职责「${input.dutyKey}」的任职缺少可信历史到期依据（P0-03），需人工重新授权`,
      };
    }
    if (input.clockDegraded && binding.expiryProofSource !== 'v5_verified_anchor') {
      return {
        ok: false,
        code: 'CLOCK_DEGRADED',
        message: `系统检测到时钟回拨（P0-03），暂停采信未锚定的短期任职「${input.dutyKey}」`,
      };
    }
    const actor = input.actors.find((a) => a.id === binding.actorId && a.active);
    if (!actor) continue;
    const conflicted = excluded.some((otherId) => areActorsRelated(input.actors, actor.id, otherId));
    if (conflicted) {
      return {
        ok: false,
        code: 'RECUSAL_CONFLICT',
        message: `主体「${actor.displayName}」与本事项参与方存在同源或关联关系，必须回避`,
      };
    }
    return { ok: true, actor, binding };
  }

  return { ok: false, code: 'VACANT', message: `职责「${input.dutyKey}」无可用在任主体` };
}

export type EffectiveDutyResolution =
  | {
      ok: true;
      executor: RuleActor;
      executorBinding: RuleBinding;
      lead: RuleActor;
      leadBinding: RuleBinding;
      usedExecuteSeat: boolean;
    }
  | {
      ok: false;
      code:
        | 'EMERGENCY_STOPPED'
        | 'VACANT'
        | 'CONFLICT'
        | 'RECUSAL_CONFLICT'
        | 'HISTORICAL_PROOF_MISSING'
        | 'CLOCK_DEGRADED';
      message: string;
    };

/**
 * Resolves the effective executor for `(projectCode, dutyKey)` following Airumo V5's turnover rule:
 * 1. An active `lead` MUST exist (even if an `execute` binding exists, missing lead => VACANT).
 * 2. If a unique active `execute` seat exists, that seat becomes the executor (superseding lead for execution).
 * 3. If no `execute` seat exists, execution falls back to the active `lead`.
 */
export function resolveEffectiveDutyActor(
  input: Omit<AuthorityCheckInput, 'relation'>,
): EffectiveDutyResolution {
  const leadRes = checkDutyAuthority({ ...input, relation: 'lead', excludedActorIds: [] });
  if (!leadRes.ok) {
    return leadRes;
  }

  const execMatches = input.bindings.filter(
    (b) =>
      b.status === 'active' &&
      b.dutyKey === input.dutyKey &&
      b.relation === 'execute' &&
      scopeContains(b.projectScope, input.projectCode) &&
      b.effectiveFrom.getTime() <= input.now.getTime() &&
      input.now.getTime() < b.effectiveUntil.getTime(),
  );

  if (execMatches.length > 0) {
    const execRes = checkDutyAuthority({ ...input, relation: 'execute' });
    if (!execRes.ok) return execRes;
    return {
      ok: true,
      executor: execRes.actor,
      executorBinding: execRes.binding,
      lead: leadRes.actor,
      leadBinding: leadRes.binding,
      usedExecuteSeat: true,
    };
  }

  const leadWithRecusal = checkDutyAuthority({ ...input, relation: 'lead' });
  if (!leadWithRecusal.ok) return leadWithRecusal;
  return {
    ok: true,
    executor: leadWithRecusal.actor,
    executorBinding: leadWithRecusal.binding,
    lead: leadWithRecusal.actor,
    leadBinding: leadWithRecusal.binding,
    usedExecuteSeat: false,
  };
}
