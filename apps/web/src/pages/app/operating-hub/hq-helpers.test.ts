import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildBossGuidanceBanner,
  buildGateDecisionPayload,
  clampInspectorRatio,
  computeFactualProficiency,
  computeGoalStatusIndicator,
  computeOperatingBadgeCount,
  computeVideoStageProgress,
  DEFAULT_INSPECTOR_RATIO,
  extractCampaignIdsFromNodes,
  extractVideoProjectIdsFromNodes,
  isCampaignPendingPublish,
  pickDefaultArtifactTab,
  pickPriorityCampaign,
  pickPriorityVideoProject,
  STARTER_PLAYBOOKS,
} from './hq-helpers.ts';
import type {
  OperatingGoalSummary,
  OperatingNodeRecord,
  OperatingStaffWorkforceProfile,
} from '../../../api/client.ts';

test('computeFactualProficiency never fabricates XP or scores when unscored', () => {
  assert.deepEqual(computeFactualProficiency(null), {
    label: '新上岗',
    qaText: '暂无样本',
    isSenior: false,
  });

  const unscored: OperatingStaffWorkforceProfile = {
    roleKey: 'role_a04',
    completedNodes: 2,
    runningNodes: 0,
    failedNodes: 0,
    totalNodes: 2,
    qaReviewCount: 0,
    qaApprovedCount: 0,
    avgQaScore: null,
    approvedMemoryCount: 0,
    enabledSkillsCount: 12,
    capabilityPacks: [],
  };
  assert.equal(computeFactualProficiency(unscored).qaText, '暂无样本');
  assert.equal(computeFactualProficiency(unscored).isSenior, false);

  const senior: OperatingStaffWorkforceProfile = {
    ...unscored,
    completedNodes: 6,
    qaReviewCount: 5,
    qaApprovedCount: 5,
    avgQaScore: 91,
  };
  assert.equal(computeFactualProficiency(senior).label, '资深骨干');
  assert.equal(computeFactualProficiency(senior).qaText, '均分 91');
  assert.equal(computeFactualProficiency(senior).isSenior, true);
});

test('clampInspectorRatio bounds percentage widths safely', () => {
  assert.equal(clampInspectorRatio(Number.NaN), DEFAULT_INSPECTOR_RATIO);
  assert.equal(clampInspectorRatio(10), 30);
  assert.equal(clampInspectorRatio(80), 62);
  assert.equal(clampInspectorRatio(47.46), 47.5);
});

test('computeOperatingBadgeCount reconciles 1:1 with visible AI Company actionable items', () => {
  assert.equal(
    computeOperatingBadgeCount({
      awaitingHumanNodes: 0,
      pendingPublishCampaigns: 1,
      pendingGovernanceDecisions: 0,
      openConflicts: 0,
      unverifiedReceipts: 0,
    }),
    1,
  );
  assert.equal(
    computeOperatingBadgeCount({
      awaitingHumanNodes: 1,
      pendingPublishCampaigns: 1,
      pendingGovernanceDecisions: 2,
      openConflicts: 1,
      unverifiedReceipts: 1,
    }),
    6,
  );
  assert.equal(
    computeOperatingBadgeCount({
      awaitingHumanNodes: -2,
      pendingPublishCampaigns: Number.NaN,
    }),
    0,
  );
});

test('buildGateDecisionPayload always enables autoAdvance after boss decision', () => {
  assert.deepEqual(buildGateDecisionPayload('approve', '方案通过'), {
    action: 'approve',
    note: '方案通过',
    autoAdvance: true,
  });
  assert.deepEqual(buildGateDecisionPayload('skip', ''), {
    action: 'skip',
    note: '',
    autoAdvance: true,
  });
});

test('isCampaignPendingPublish strictly enforces approved !== published boundary', () => {
  assert.equal(isCampaignPendingPublish({ status: 'in_review', publishedUrl: null }), true);
  assert.equal(isCampaignPendingPublish({ status: 'approved', publishedUrl: null }), true);
  assert.equal(isCampaignPendingPublish({ status: 'exported', publishedUrl: '   ' }), true);
  assert.equal(
    isCampaignPendingPublish({ status: 'approved', publishedUrl: 'https://www.xiaohongshu.com/explore/123' }),
    false,
  );
  assert.equal(isCampaignPendingPublish({ status: 'published', publishedUrl: null }), false);
  assert.equal(
    isCampaignPendingPublish({ status: 'in_review', publishedUrl: null, archivedAt: '2026-12-31T00:00:00Z' }),
    false,
  );
});

test('extractCampaignIdsFromNodes and pickPriorityCampaign prioritize goal-linked pending publish items', () => {
  const nodes = [
    {
      artifactRefsJson: [
        { kind: 'campaign', id: 'c-goal-1' },
        { campaignId: 'c-goal-2' },
      ],
    },
  ] as unknown as OperatingNodeRecord[];

  assert.deepEqual(extractCampaignIdsFromNodes(nodes), ['c-goal-1', 'c-goal-2']);

  const picked = pickPriorityCampaign(
    [
      { id: 'c-old', title: '旧发布', channel: 'xhs', status: 'published', publishedUrl: 'https://x.com/1', assetCount: 5 },
      { id: 'c-goal-1', title: '本目标待发', channel: 'xhs', status: 'in_review', publishedUrl: null, assetCount: 7 },
      { id: 'c-other', title: '其他待发', channel: 'xhs', status: 'approved', publishedUrl: null, assetCount: 3 },
    ],
    ['c-goal-1'],
  );
  assert.equal(picked?.id, 'c-goal-1');
  assert.ok(STARTER_PLAYBOOKS.length >= 3);
});

test('computeGoalStatusIndicator reflects awaiting gate, pending publish, running, watching, and paused', () => {
  const baseGoal = {
    id: 'g1',
    status: 'active',
    nextActionState: 'idle',
    nodeCounts: { total: 6, completed: 4, awaitingHuman: 0 },
    activeCycles: [{ watchingNodes: 1, phase: 'observing' }],
  } as unknown as OperatingGoalSummary;

  assert.equal(computeGoalStatusIndicator(baseGoal, 0).shortLabel, '数据观察中');
  assert.equal(computeGoalStatusIndicator(baseGoal, 1).shortLabel, '待发回填链接');
  assert.equal(
    computeGoalStatusIndicator(
      { ...baseGoal, nodeCounts: { total: 6, completed: 2, awaitingHuman: 1 } },
      1,
    ).shortLabel,
    '待你拍板',
  );
  assert.equal(
    computeGoalStatusIndicator({ ...baseGoal, status: 'paused' }, 0).shortLabel,
    '已暂停',
  );
});

test('buildBossGuidanceBanner and pickDefaultArtifactTab follow strict priority order', () => {
  const empty = buildBossGuidanceBanner({
    hasGoal: false,
    blockingIssueCount: 0,
    awaitingNode: null,
    pendingGovernanceCount: 0,
    pendingPublishCampaign: null,
    staleChannelAccountsCount: 0,
    runningNodeTitle: null,
    watchingNodeCount: 0,
  });
  assert.equal(empty.tone, 'empty');
  assert.equal(empty.actionKind, 'new_goal');

  const review = buildBossGuidanceBanner({
    hasGoal: true,
    hasCycle: true,
    blockingIssueCount: 0,
    awaitingNode: null,
    pendingGovernanceCount: 0,
    pendingPublishCampaign: { id: 'c1', title: '3个AI反而更累？', status: 'in_review' },
    staleChannelAccountsCount: 1,
    runningNodeTitle: null,
    watchingNodeCount: 1,
  });
  assert.equal(review.tone, 'review');
  assert.equal(review.actionKind, 'focus_campaign');

  const stale = buildBossGuidanceBanner({
    hasGoal: true,
    hasCycle: true,
    blockingIssueCount: 0,
    awaitingNode: null,
    pendingGovernanceCount: 0,
    pendingPublishCampaign: null,
    staleChannelAccountsCount: 2,
    runningNodeTitle: null,
    watchingNodeCount: 1,
  });
  assert.equal(stale.tone, 'issue');
  assert.equal(stale.actionKind, 'sync_channels');

  assert.equal(
    pickDefaultArtifactTab({
      hasPendingPublishCampaign: true,
      hasAnyCampaign: true,
      hasAwaitingNode: true,
      hasStaleChannelAlert: true,
    }),
    'campaign',
  );
  assert.equal(
    pickDefaultArtifactTab({
      hasPendingPublishCampaign: false,
      hasAnyCampaign: false,
      hasAwaitingNode: false,
      hasStaleChannelAlert: true,
    }),
    'metrics',
  );
  assert.equal(
    pickDefaultArtifactTab({
      hasPendingPublishCampaign: false,
      hasAnyCampaign: false,
      hasAwaitingNode: false,
      hasStaleChannelAlert: false,
      hasVideoProject: true,
    }),
    'video',
  );
});

test('extractVideoProjectIdsFromNodes and pickPriorityVideoProject rank direct and campaign-linked projects', () => {
  const nodes = [
    {
      artifactRefsJson: [
        { kind: 'video_project', id: 'vp-direct' },
        { videoProjectId: 'vp-second' },
      ],
    },
  ] as unknown as OperatingNodeRecord[];

  assert.deepEqual(extractVideoProjectIdsFromNodes(nodes), ['vp-direct', 'vp-second']);

  const picked = pickPriorityVideoProject(
    [
      { id: 'vp-old', campaignId: null, updatedAt: '2026-12-30T00:00:00Z' },
      { id: 'vp-camp', campaignId: 'camp-1', updatedAt: '2026-12-31T00:00:00Z' },
      { id: 'vp-direct', campaignId: null, updatedAt: '2026-12-29T00:00:00Z' },
    ],
    ['vp-direct'],
    ['camp-1'],
  );
  assert.equal(picked?.id, 'vp-direct');

  const pickedByCamp = pickPriorityVideoProject(
    [
      { id: 'vp-old', campaignId: null, updatedAt: '2026-12-31T10:00:00Z' },
      { id: 'vp-camp', campaignId: 'camp-1', updatedAt: '2026-12-30T00:00:00Z' },
    ],
    [],
    ['camp-1'],
  );
  assert.equal(pickedByCamp?.id, 'vp-camp');
});

test('computeVideoStageProgress honestly separates storyboard drafts from exported MP4', () => {
  const draft = computeVideoStageProgress({
    id: 'vp1',
    title: '草稿短片',
    campaignId: null,
    plan: { shots: [{ id: 's1', slot: 'S01' }, { id: 's2', slot: 'S02' }, { id: 's3', slot: 'S03' }] },
    files: [{ slot: 'S01', mimeType: 'image/png' }],
    timeline: null,
    audioSettings: null,
    outputWorkspaceItemId: null,
  });
  assert.equal(draft.mp4Ready, false);
  assert.ok(draft.honestStatusLabel.includes('尚未导出 MP4'));
  assert.equal(draft.steps[0]?.state, 'done');
  assert.equal(draft.steps[1]?.label, '画面 1/3');
  assert.equal(draft.steps[1]?.state, 'active');
  assert.equal(draft.steps[2]?.state, 'pending');
  assert.equal(draft.steps[4]?.state, 'pending');

  const exported = computeVideoStageProgress({
    id: 'vp2',
    title: '成片短片',
    campaignId: 'c1',
    plan: { shots: [{ id: 's1', slot: 'S01' }, { id: 's2', slot: 'S02' }] },
    files: [
      { slot: 'S01', mimeType: 'video/mp4' },
      { slot: 'S02', mimeType: 'video/mp4' },
      { slot: 'dialogue:S01', mimeType: 'audio/mpeg', dialogue: { slot: 'S01' } },
    ],
    timeline: { clips: [{}, {}] },
    outputWorkspaceItemId: 'ws-mp4-1',
  });
  assert.equal(exported.mp4Ready, true);
  assert.equal(exported.steps[1]?.state, 'done');
  assert.equal(exported.steps[2]?.state, 'done');
  assert.equal(exported.steps[3]?.state, 'done');
  assert.equal(exported.steps[4]?.state, 'done');
  assert.equal(exported.steps[4]?.label, '已导出 MP4');
});
