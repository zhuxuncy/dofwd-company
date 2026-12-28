import assert from 'node:assert/strict';
import test from 'node:test';
import {
  areActorsRelated,
  checkDutyAuthority,
  evaluateDraftBatch,
  intervalsOverlap,
  isScopeStopped,
  resolveEffectiveDutyActor,
  scopeContains,
  scopesIntersect,
  type RuleActor,
  type RuleBinding,
  type RuleDuty,
} from './control-rules.js';

const now = new Date('2026-12-23T02:00:00Z');
const earlier = new Date('2026-12-22T02:00:00Z');
const later = new Date('2027-01-23T02:00:00Z');
const farLater = new Date('2027-03-01T02:00:00Z');

const actors: RuleActor[] = [
  {
    id: 'actor-writer-1',
    kind: 'ai_agent',
    subjectCode: 'writer-a',
    displayName: '创作员甲',
    principalKey: 'p-writer',
    relatedActorIds: ['reviewer-linked'],
    roles: ['A04'],
    capabilities: ['campaign.copy'],
    rights: ['campaign.copy'],
    active: true,
  },
  {
    id: 'actor-writer-alias',
    kind: 'ai_agent',
    subjectCode: 'writer-alias',
    displayName: '创作员甲分身',
    principalKey: 'p-writer',
    relatedActorIds: [],
    roles: ['A04', 'A09'],
    capabilities: ['audit', 'campaign.copy'],
    rights: ['review', 'campaign.copy'],
    active: true,
  },
  {
    id: 'actor-reviewer-linked',
    kind: 'human',
    subjectCode: 'reviewer-linked',
    displayName: '关联审查员',
    principalKey: 'p-rev-linked',
    relatedActorIds: [],
    roles: ['A09'],
    capabilities: ['audit'],
    rights: ['review'],
    active: true,
  },
  {
    id: 'actor-reviewer-indep',
    kind: 'human',
    subjectCode: 'reviewer-indep',
    displayName: '独立审查员',
    principalKey: 'p-rev-indep',
    relatedActorIds: [],
    roles: ['A09'],
    capabilities: ['audit'],
    rights: ['review'],
    active: true,
  },
  {
    id: 'actor-no-right',
    kind: 'ai_agent',
    subjectCode: 'observer',
    displayName: '观察员',
    principalKey: 'p-observer',
    relatedActorIds: [],
    roles: [],
    capabilities: [],
    rights: [],
    active: true,
  },
];

const duties: RuleDuty[] = [
  {
    dutyKey: 'copy',
    version: 1,
    name: '内容交付',
    capability: 'campaign.copy',
    requiredRight: 'campaign.copy',
    independentKind: null,
    retired: false,
    suspended: false,
  },
  {
    dutyKey: 'review',
    version: 1,
    name: '独立审查',
    capability: 'audit',
    requiredRight: 'review',
    independentKind: 'review',
    retired: false,
    suspended: false,
  },
];

function makeBinding(partial: Partial<RuleBinding> & { id: string; actorId: string; dutyKey: string }): RuleBinding {
  return {
    roleCode: partial.dutyKey === 'review' ? 'A09' : 'A04',
    dutyVersion: 1,
    relation: 'lead',
    projectScope: '*',
    purpose: partial.dutyKey,
    status: 'draft',
    effectiveFrom: earlier,
    effectiveUntil: later,
    ...partial,
  };
}

test('scope and interval matching helpers handle wildcard and boundaries', () => {
  assert.equal(scopesIntersect('*', 'launch'), true);
  assert.equal(scopesIntersect('launch', 'growth'), false);
  assert.equal(scopeContains('*', 'launch'), true);
  assert.equal(scopeContains('launch', '*'), false);
  assert.equal(intervalsOverlap({ effectiveFrom: earlier, effectiveUntil: now }, { effectiveFrom: now, effectiveUntil: later }), false);
  assert.equal(intervalsOverlap({ effectiveFrom: earlier, effectiveUntil: later }, { effectiveFrom: now, effectiveUntil: farLater }), true);
});

test('areActorsRelated catches self, principal alias, bidirectional link, and unknown actor', () => {
  assert.equal(areActorsRelated(actors, 'actor-writer-1', 'actor-writer-1'), true);
  assert.equal(areActorsRelated(actors, 'actor-writer-1', 'actor-writer-alias'), true);
  assert.equal(areActorsRelated(actors, 'actor-writer-alias', 'actor-reviewer-linked'), true);
  assert.equal(areActorsRelated(actors, 'actor-writer-1', 'actor-reviewer-indep'), false);
  assert.equal(areActorsRelated(actors, 'actor-writer-1', 'missing-id'), true);
});

test('evaluateDraftBatch rejects overlapping leads against existing and sibling drafts', () => {
  const existing = [
    makeBinding({ id: 'b-existing', actorId: 'actor-writer-1', dutyKey: 'copy', status: 'active', projectScope: '*' }),
  ];
  const overlapping = [
    makeBinding({ id: 'b-draft-1', actorId: 'actor-writer-alias', dutyKey: 'copy', projectScope: 'launch' }),
  ];
  const res1 = evaluateDraftBatch({
    existingBindings: existing,
    drafts: overlapping,
    actors,
    duties,
    projectCodes: ['launch', 'growth'],
    now,
  });
  assert.equal(res1.valid, false);
  assert.ok(res1.conflicts.some((c) => c.code === 'LEAD_OVERLAP' && c.conflictWithBindingId === 'b-existing'));

  const siblingConflict = [
    makeBinding({ id: 'b-sib-1', actorId: 'actor-writer-1', dutyKey: 'copy', projectScope: 'launch' }),
    makeBinding({ id: 'b-sib-2', actorId: 'actor-writer-alias', dutyKey: 'copy', projectScope: 'launch' }),
  ];
  const res2 = evaluateDraftBatch({
    existingBindings: [],
    drafts: siblingConflict,
    actors,
    duties,
    projectCodes: ['launch'],
    now,
  });
  assert.equal(res2.valid, false);
  assert.ok(res2.conflicts.some((c) => c.code === 'LEAD_OVERLAP'));
});

test('evaluateDraftBatch permits scheduled future binding and marks status accurately', () => {
  const res = evaluateDraftBatch({
    existingBindings: [],
    drafts: [makeBinding({ id: 'b-future', actorId: 'actor-reviewer-indep', dutyKey: 'review', effectiveFrom: later, effectiveUntil: farLater })],
    actors,
    duties,
    projectCodes: ['launch'],
    now,
  });
  assert.equal(res.valid, true);
  assert.equal(res.diffs[0]?.nextStatus, 'scheduled');
});

test('evaluateDraftBatch rejects actor missing role, capability, or right', () => {
  const res = evaluateDraftBatch({
    existingBindings: [],
    drafts: [makeBinding({ id: 'b-bad', actorId: 'actor-no-right', dutyKey: 'review', projectScope: 'launch' })],
    actors,
    duties,
    projectCodes: ['launch'],
    now,
  });
  assert.equal(res.valid, false);
  const codes = new Set(res.conflicts.map((c) => c.code));
  assert.ok(codes.has('MISSING_ROLE'));
  assert.ok(codes.has('MISSING_CAPABILITY'));
  assert.ok(codes.has('MISSING_RIGHT'));
});

test('checkDutyAuthority enforces stop, vacancy, overlap, and recusal', () => {
  const activeReview = makeBinding({ id: 'b-rev', actorId: 'actor-reviewer-linked', dutyKey: 'review', status: 'active' });
  assert.equal(
    isScopeStopped([{ id: 's1', projectScope: '*', mode: 'stop', reason: '维护', active: true }], 'launch')?.id,
    's1',
  );

  const stopped = checkDutyAuthority({
    projectCode: 'launch',
    dutyKey: 'review',
    now,
    bindings: [activeReview],
    actors,
    stops: [{ id: 's1', projectScope: 'launch', mode: 'stop', reason: '异常停派', active: true }],
  });
  assert.equal(stopped.ok, false);
  if (!stopped.ok) assert.equal(stopped.code, 'EMERGENCY_STOPPED');

  const recused = checkDutyAuthority({
    projectCode: 'launch',
    dutyKey: 'review',
    excludedActorIds: ['actor-writer-alias'],
    now,
    bindings: [activeReview],
    actors,
    stops: [],
  });
  assert.equal(recused.ok, false);
  if (!recused.ok) assert.equal(recused.code, 'RECUSAL_CONFLICT');

  const vacant = checkDutyAuthority({
    projectCode: 'launch',
    dutyKey: 'copy',
    now,
    bindings: [activeReview],
    actors,
    stops: [],
  });
  assert.equal(vacant.ok, false);
  if (!vacant.ok) assert.equal(vacant.code, 'VACANT');

  const indepReview = makeBinding({ id: 'b-rev-ok', actorId: 'actor-reviewer-indep', dutyKey: 'review', status: 'active' });
  const allowed = checkDutyAuthority({
    projectCode: 'launch',
    dutyKey: 'review',
    excludedActorIds: ['actor-writer-1'],
    now,
    bindings: [indepReview],
    actors,
    stops: [],
  });
  assert.equal(allowed.ok, true);
  if (allowed.ok) assert.equal(allowed.actor.id, 'actor-reviewer-indep');
});

test('REQ-047 Phase 1: resolveEffectiveDutyActor prefers execute seat, requires lead, and enforces P0-03 & post-stop settlement', () => {
  const leadBinding = makeBinding({ id: 'b-lead', actorId: 'actor-writer-1', dutyKey: 'copy', relation: 'lead', status: 'active' });
  const execBinding = makeBinding({ id: 'b-exec', actorId: 'actor-writer-alias', dutyKey: 'copy', relation: 'execute', status: 'active' });
  const execOverlap = makeBinding({ id: 'b-exec-2', actorId: 'actor-reviewer-indep', dutyKey: 'copy', relation: 'execute', status: 'active' });

  // Execute seat wins over lead when both active
  const withExec = resolveEffectiveDutyActor({
    projectCode: 'launch',
    dutyKey: 'copy',
    now,
    bindings: [leadBinding, execBinding],
    actors,
    stops: [],
  });
  assert.equal(withExec.ok, true);
  if (withExec.ok) {
    assert.equal(withExec.executor.id, 'actor-writer-alias');
    assert.equal(withExec.lead.id, 'actor-writer-1');
    assert.equal(withExec.usedExecuteSeat, true);
  }

  // Fallback to lead when no execute seat
  const leadOnly = resolveEffectiveDutyActor({
    projectCode: 'launch',
    dutyKey: 'copy',
    now,
    bindings: [leadBinding],
    actors,
    stops: [],
  });
  assert.equal(leadOnly.ok, true);
  if (leadOnly.ok) {
    assert.equal(leadOnly.executor.id, 'actor-writer-1');
    assert.equal(leadOnly.usedExecuteSeat, false);
  }

  // Missing lead returns VACANT even when execute seat exists
  const noLead = resolveEffectiveDutyActor({
    projectCode: 'launch',
    dutyKey: 'copy',
    now,
    bindings: [execBinding],
    actors,
    stops: [],
  });
  assert.equal(noLead.ok, false);
  if (!noLead.ok) assert.equal(noLead.code, 'VACANT');

  // Overlapping execute seats fail closed with CONFLICT
  const conflictExec = resolveEffectiveDutyActor({
    projectCode: 'launch',
    dutyKey: 'copy',
    now,
    bindings: [leadBinding, execBinding, execOverlap],
    actors,
    stops: [],
  });
  assert.equal(conflictExec.ok, false);
  if (!conflictExec.ok) assert.equal(conflictExec.code, 'CONFLICT');

  // P0-03: missing historical proof always fails closed
  const missingProof = checkDutyAuthority({
    projectCode: 'launch',
    dutyKey: 'copy',
    now,
    bindings: [{ ...leadBinding, expiryProofSource: 'missing_historical_proof', requiresManualReauth: true }],
    actors,
    stops: [],
  });
  assert.equal(missingProof.ok, false);
  if (!missingProof.ok) assert.equal(missingProof.code, 'HISTORICAL_PROOF_MISSING');

  // P0-03: clock rollback blocks unanchored bindings but keeps v5_verified_anchor bindings usable
  const degradedBlocked = checkDutyAuthority({
    projectCode: 'launch',
    dutyKey: 'copy',
    now,
    bindings: [{ ...leadBinding, expiryProofSource: 'control_commit' }],
    actors,
    stops: [],
    clockDegraded: true,
  });
  assert.equal(degradedBlocked.ok, false);
  if (!degradedBlocked.ok) assert.equal(degradedBlocked.code, 'CLOCK_DEGRADED');

  const anchoredAllowed = checkDutyAuthority({
    projectCode: 'launch',
    dutyKey: 'copy',
    now,
    bindings: [{ ...leadBinding, expiryProofSource: 'v5_verified_anchor' }],
    actors,
    stops: [],
    clockDegraded: true,
  });
  assert.equal(anchoredAllowed.ok, true);

  // P1-29: post-stop ledger settlement allowed only when explicitly permitted on both stop and call
  const ledgerBinding = makeBinding({ id: 'b-led', actorId: 'actor-reviewer-indep', dutyKey: 'ledger', roleCode: 'A03', status: 'active' });
  const stopNoSettle = [{ id: 's1', projectScope: '*', mode: 'stop' as const, reason: '止损', active: true, allowPostStopSettlement: false }];
  const stopAllowSettle = [{ id: 's2', projectScope: '*', mode: 'stop' as const, reason: '止损', active: true, allowPostStopSettlement: true }];

  assert.equal(
    checkDutyAuthority({ projectCode: 'launch', dutyKey: 'ledger', now, bindings: [ledgerBinding], actors, stops: stopNoSettle, allowPostStopSettlement: true }).ok,
    false,
  );
  assert.equal(
    checkDutyAuthority({ projectCode: 'launch', dutyKey: 'ledger', now, bindings: [ledgerBinding], actors, stops: stopAllowSettle, allowPostStopSettlement: false }).ok,
    false,
  );
  assert.equal(
    checkDutyAuthority({ projectCode: 'launch', dutyKey: 'ledger', now, bindings: [ledgerBinding], actors, stops: stopAllowSettle, allowPostStopSettlement: true }).ok,
    true,
  );
});
