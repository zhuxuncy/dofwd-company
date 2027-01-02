import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createOperatingAnnotationSchema,
  createOperatingGoalSchema,
  DEFAULT_DUTY_CATALOG,
  promoteAnnotationToMemorySchema,
  updateOperatingGoalSchema,
} from '@dofwd-company/contracts';
import {
  assertNodeDependenciesSatisfied,
  assertNodeRevisionLimit,
  evaluateQaDecision,
  evaluateRollingCycleTrigger,
  evaluateWatchWindowTransition,
  shouldRequireInternalQa,
  validateNodePlanGraph,
} from './operating-hub-service.js';
import { summarizeDutyCoverageHealth } from './control-service.js';

function buildFullCoreWithOptionalVacant() {
  return DEFAULT_DUTY_CATALOG.map((duty) => ({
    dutyKey: duty.dutyKey,
    status: duty.dutyKey === 'technical' ? 'vacant' : 'active',
  }));
}

test('REQ-065 summarizeDutyCoverageHealth: 11/11 core active + optional T01 vacant has no core issue', () => {
  const health = summarizeDutyCoverageHealth(buildFullCoreWithOptionalVacant(), []);
  assert.equal(health.coreTotalCount, 11);
  assert.equal(health.coreActiveCount, 11);
  assert.equal(health.coreVacantCount, 0);
  assert.equal(health.coreStoppedCount, 0);
  assert.equal(health.optionalTotalCount, 1);
  assert.equal(health.optionalEnabledCount, 0);
  assert.equal(health.activeStopCount, 0);
  assert.equal(health.hasCoreIssue, false);
});

test('REQ-065 summarizeDutyCoverageHealth: core vacancy or emergency stop triggers core issue', () => {
  const withCoreVacant = buildFullCoreWithOptionalVacant().map((item) =>
    item.dutyKey === 'copy' ? { ...item, status: 'vacant' } : item,
  );
  const vacantHealth = summarizeDutyCoverageHealth(withCoreVacant, []);
  assert.equal(vacantHealth.coreActiveCount, 10);
  assert.equal(vacantHealth.coreVacantCount, 1);
  assert.equal(vacantHealth.hasCoreIssue, true);

  const stoppedHealth = summarizeDutyCoverageHealth(buildFullCoreWithOptionalVacant(), [{ active: true }]);
  assert.equal(stoppedHealth.activeStopCount, 1);
  assert.equal(stoppedHealth.hasCoreIssue, true);

  const withCoreStopped = buildFullCoreWithOptionalVacant().map((item) =>
    item.dutyKey === 'review' ? { ...item, status: 'stopped' } : item,
  );
  const coreStoppedHealth = summarizeDutyCoverageHealth(withCoreStopped, []);
  assert.equal(coreStoppedHealth.coreStoppedCount, 1);
  assert.equal(coreStoppedHealth.hasCoreIssue, true);
});

test('REQ-065 contracts: create/update operating goal schemas apply defaults and reject invalid input', () => {
  const parsed = createOperatingGoalSchema.parse({
    title: '小红书 30 天自然拉新',
    objective: '每周产出 3 篇面向职场用户的痛点场景图文并依据数据复盘调优。',
  });
  assert.equal(parsed.controlMode, 'checkpoint');
  assert.equal(parsed.budgetCapRmb, 200);
  assert.equal(parsed.reviewIntervalDays, 7);
  assert.deepEqual(parsed.kpis, []);
  assert.deepEqual(parsed.principles, []);

  assert.equal(createOperatingGoalSchema.safeParse({ title: '短', objective: '足够长的目标说明' }).success, false);
  assert.equal(
    createOperatingGoalSchema.safeParse({
      title: '预算异常测试',
      objective: '足够长的目标说明',
      budgetCapRmb: -10,
    }).success,
    false,
  );
  assert.equal(
    updateOperatingGoalSchema.safeParse({
      status: 'paused',
      controlMode: 'async_auto',
      principles: ['优先职场真实痛点场景'],
    }).success,
    true,
  );
});

test('REQ-065 validateNodePlanGraph: enforces max 10, unique keys, valid deps, and DAG acyclicity', () => {
  // Valid 3-node DAG
  assert.doesNotThrow(() =>
    validateNodePlanGraph([
      { nodeKey: 'research', nodeKind: 'research', title: '调研', description: '', dependsOn: [], ownerRoleKey: 'role_a02', inputContext: {} },
      { nodeKey: 'strategy', nodeKind: 'strategy', title: '策略', description: '', dependsOn: ['research'], ownerRoleKey: 'coordinator', inputContext: {} },
      { nodeKey: 'content', nodeKind: 'content_creation', title: '创作', description: '', dependsOn: ['strategy'], ownerRoleKey: 'role_a04', inputContext: {} },
    ]),
  );

  // >10 nodes rejected
  const elevenNodes = Array.from({ length: 11 }, (_, i) => ({
    nodeKey: `n${i}`,
    nodeKind: 'custom' as const,
    title: `节点${i}`,
    description: '',
    dependsOn: [],
    ownerRoleKey: 'coordinator',
    inputContext: {},
  }));
  assert.throws(() => validateNodePlanGraph(elevenNodes), /1 到 10/);

  // Duplicate key rejected
  assert.throws(
    () =>
      validateNodePlanGraph([
        { nodeKey: 'dup', nodeKind: 'research', title: '调研1', description: '', dependsOn: [], ownerRoleKey: 'coordinator', inputContext: {} },
        { nodeKey: 'dup', nodeKind: 'strategy', title: '调研2', description: '', dependsOn: [], ownerRoleKey: 'coordinator', inputContext: {} },
      ]),
    /重复/,
  );

  // Missing dependency rejected
  assert.throws(
    () =>
      validateNodePlanGraph([
        { nodeKey: 'a', nodeKind: 'research', title: '节点A', description: '', dependsOn: ['missing'], ownerRoleKey: 'coordinator', inputContext: {} },
      ]),
    /不存在/,
  );

  // Cycle rejected
  assert.throws(
    () =>
      validateNodePlanGraph([
        { nodeKey: 'a', nodeKind: 'research', title: '节点A', description: '', dependsOn: ['b'], ownerRoleKey: 'coordinator', inputContext: {} },
        { nodeKey: 'b', nodeKind: 'strategy', title: '节点B', description: '', dependsOn: ['a'], ownerRoleKey: 'coordinator', inputContext: {} },
      ]),
    /循环/,
  );
});

test('REQ-065 assertNodeDependenciesSatisfied: blocks downstream when upstream awaiting human', () => {
  assert.throws(
    () =>
      assertNodeDependenciesSatisfied(
        [
          { nodeKey: 'strategy', title: '本轮选题策略', status: 'awaiting_human' },
          { nodeKey: 'content', title: '出图文草稿', status: 'pending' },
        ],
        { nodeKey: 'content', dependsOnJson: ['strategy'] },
      ),
    /前置依赖/,
  );

  assert.doesNotThrow(() =>
    assertNodeDependenciesSatisfied(
      [
        { nodeKey: 'strategy', title: '本轮选题策略', status: 'completed' },
        { nodeKey: 'optional', title: '可选调研', status: 'skipped' },
      ],
      { nodeKey: 'content', dependsOnJson: ['strategy', 'optional'] },
    ),
  );
});

test('REQ-065 Phase 3: assertNodeRevisionLimit and annotation/memory schemas', () => {
  assert.doesNotThrow(() => assertNodeRevisionLimit({ title: '选题策略', revisionNo: 1 }));
  assert.doesNotThrow(() => assertNodeRevisionLimit({ title: '选题策略', revisionNo: 3 }));
  assert.throws(() => assertNodeRevisionLimit({ title: '选题策略', revisionNo: 4 }), /3 次/);

  const ann = createOperatingAnnotationSchema.parse({
    goalId: '00000000-0000-4000-8000-000000000001',
    stance: 'correct',
    content: '别写功能清单，先搜职场痛点案例再改选题。',
    promoteAsPrinciple: true,
  });
  assert.equal(ann.dispatchAi, true);
  assert.equal(ann.promoteAsPrinciple, true);

  assert.equal(
    createOperatingAnnotationSchema.safeParse({
      goalId: 'not-a-uuid',
      stance: 'note',
      content: '备注',
    }).success,
    false,
  );

  const mem = promoteAnnotationToMemorySchema.parse({});
  assert.equal(mem.category, 'marketing');
});

test('REQ-069 evaluateQaDecision: rejects up to 2 times then escalates to boss, approves >=75 without redline', () => {
  assert.equal(shouldRequireInternalQa('strategy'), true);
  assert.equal(shouldRequireInternalQa('content_creation'), true);
  assert.equal(shouldRequireInternalQa('data_review'), true);
  assert.equal(shouldRequireInternalQa('research'), false);
  assert.equal(shouldRequireInternalQa('publish_gate'), false);

  const r1 = evaluateQaDecision({
    score: 62,
    hasRedlineViolation: false,
    currentQaRounds: 0,
    nodeKind: 'content_creation',
    controlMode: 'checkpoint',
  });
  assert.equal(r1.verdict, 'rejected');
  assert.equal(r1.nextNodeStatus, 'needs_revision');
  assert.equal(r1.nextQaRounds, 1);
  assert.equal(r1.escalateToBoss, false);

  const r2 = evaluateQaDecision({
    score: 68,
    hasRedlineViolation: false,
    currentQaRounds: 1,
    nodeKind: 'content_creation',
    controlMode: 'checkpoint',
  });
  assert.equal(r2.verdict, 'escalated');
  assert.equal(r2.nextNodeStatus, 'awaiting_human');
  assert.equal(r2.nextQaRounds, 2);
  assert.equal(r2.escalateToBoss, true);

  const redline = evaluateQaDecision({
    score: 95,
    hasRedlineViolation: true,
    currentQaRounds: 0,
    nodeKind: 'content_creation',
    controlMode: 'async_auto',
  });
  assert.equal(redline.verdict, 'rejected');

  const stratOk = evaluateQaDecision({
    score: 88,
    hasRedlineViolation: false,
    currentQaRounds: 0,
    nodeKind: 'strategy',
    controlMode: 'checkpoint',
  });
  assert.equal(stratOk.verdict, 'approved');
  assert.equal(stratOk.nextNodeStatus, 'awaiting_human');

  const contentOk = evaluateQaDecision({
    score: 88,
    hasRedlineViolation: false,
    currentQaRounds: 1,
    nodeKind: 'content_creation',
    controlMode: 'checkpoint',
  });
  assert.equal(contentOk.verdict, 'approved');
  assert.equal(contentOk.nextNodeStatus, 'completed');
});

test('REQ-069 evaluateWatchWindowTransition: 24h reminder dedupe, publish transition, T+1/T+3/T+7 pulses', () => {
  const start = new Date('2026-12-01T00:00:00.000Z');
  const h12 = new Date('2026-12-01T12:00:00.000Z');
  const h25 = new Date('2026-12-02T01:00:00.000Z');

  assert.equal(
    evaluateWatchWindowTransition({ type: 'await_publish_url' }, start, h12, {
      allPublished: false,
      earliestPublishedAt: null,
      hasChannelSyncAfterPublish: false,
      reviewIntervalDays: 7,
    }).action,
    'noop',
  );

  const remind1 = evaluateWatchWindowTransition({ type: 'await_publish_url' }, start, h25, {
    allPublished: false,
    earliestPublishedAt: null,
    hasChannelSyncAfterPublish: false,
    reviewIntervalDays: 7,
  });
  assert.equal(remind1.action, 'remind_publish');
  assert.equal(remind1.dayKey, '2026-12-02');

  assert.equal(
    evaluateWatchWindowTransition({ type: 'await_publish_url', reminderSentDays: ['2026-12-02'] }, start, h25, {
      allPublished: false,
      earliestPublishedAt: null,
      hasChannelSyncAfterPublish: false,
      reviewIntervalDays: 7,
    }).action,
    'noop',
  );

  assert.equal(
    evaluateWatchWindowTransition({ type: 'await_publish_url' }, start, h12, {
      allPublished: true,
      earliestPublishedAt: h12,
      hasChannelSyncAfterPublish: false,
      reviewIntervalDays: 7,
    }).action,
    'switch_to_observation',
  );

  const pubAt = '2026-12-01T00:00:00.000Z';
  assert.equal(
    evaluateWatchWindowTransition(
      { type: 'await_observation_window', publishedAt: pubAt, observationDays: 7, milestonesSent: [] },
      start,
      new Date('2026-12-02T02:00:00.000Z'),
      { allPublished: true, earliestPublishedAt: start, hasChannelSyncAfterPublish: true, reviewIntervalDays: 7 },
    ).action,
    'pulse_t1',
  );
  assert.equal(
    evaluateWatchWindowTransition(
      { type: 'await_observation_window', publishedAt: pubAt, observationDays: 7, milestonesSent: ['t1'] },
      start,
      new Date('2026-12-04T02:00:00.000Z'),
      { allPublished: true, earliestPublishedAt: start, hasChannelSyncAfterPublish: true, reviewIntervalDays: 7 },
    ).action,
    'pulse_t3',
  );
  assert.equal(
    evaluateWatchWindowTransition(
      { type: 'await_observation_window', publishedAt: pubAt, observationDays: 7, milestonesSent: ['t1', 't3'] },
      start,
      new Date('2026-12-08T01:00:00.000Z'),
      { allPublished: true, earliestPublishedAt: start, hasChannelSyncAfterPublish: true, reviewIntervalDays: 7 },
    ).action,
    'unlock_review',
  );
});

test('REQ-070 evaluateRollingCycleTrigger: enforces interval, single producing cycle, concurrency cap, and budget', () => {
  const pubAt = new Date('2026-12-01T00:00:00.000Z');
  const day2 = new Date('2026-12-03T00:00:00.000Z');
  const day3 = new Date('2026-12-04T01:00:00.000Z');

  // Not yet elapsed
  assert.equal(
    evaluateRollingCycleTrigger({
      goalStatus: 'active',
      rollingIntervalDays: 3,
      maxConcurrentCycles: 2,
      budgetRemainingRmb: 20,
      activeCycles: [{ id: 'c1', cycleNo: 1, phase: 'observing', publishedAt: pubAt }],
      now: day2,
    }).shouldStart,
    false,
  );

  // Elapsed >= 3 days -> triggers rolling cycle linked to c1
  const ok = evaluateRollingCycleTrigger({
    goalStatus: 'active',
    rollingIntervalDays: 3,
    maxConcurrentCycles: 2,
    budgetRemainingRmb: 20,
    activeCycles: [{ id: 'c1', cycleNo: 1, phase: 'observing', publishedAt: pubAt }],
    now: day3,
  });
  assert.equal(ok.shouldStart, true);
  assert.equal(ok.sourceCycleId, 'c1');
  assert.equal(ok.elapsedDays, 3);

  // Blocked if there is already a producing cycle
  assert.equal(
    evaluateRollingCycleTrigger({
      goalStatus: 'active',
      rollingIntervalDays: 3,
      maxConcurrentCycles: 2,
      budgetRemainingRmb: 20,
      activeCycles: [
        { id: 'c1', cycleNo: 1, phase: 'observing', publishedAt: pubAt },
        { id: 'c2', cycleNo: 2, phase: 'producing', publishedAt: null },
      ],
      now: day3,
    }).shouldStart,
    false,
  );

  // Blocked if concurrency cap reached even when both observing
  assert.equal(
    evaluateRollingCycleTrigger({
      goalStatus: 'active',
      rollingIntervalDays: 3,
      maxConcurrentCycles: 2,
      budgetRemainingRmb: 20,
      activeCycles: [
        { id: 'c1', cycleNo: 1, phase: 'observing', publishedAt: pubAt },
        { id: 'c2', cycleNo: 2, phase: 'observing', publishedAt: pubAt },
      ],
      now: day3,
    }).shouldStart,
    false,
  );

  // Blocked if disabled (0) or budget exhausted
  assert.equal(
    evaluateRollingCycleTrigger({
      goalStatus: 'active',
      rollingIntervalDays: 0,
      maxConcurrentCycles: 2,
      budgetRemainingRmb: 20,
      activeCycles: [{ id: 'c1', cycleNo: 1, phase: 'observing', publishedAt: pubAt }],
      now: day3,
    }).shouldStart,
    false,
  );
  assert.equal(
    evaluateRollingCycleTrigger({
      goalStatus: 'active',
      rollingIntervalDays: 3,
      maxConcurrentCycles: 2,
      budgetRemainingRmb: 0,
      activeCycles: [{ id: 'c1', cycleNo: 1, phase: 'observing', publishedAt: pubAt }],
      now: day3,
    }).shouldStart,
    false,
  );
});
