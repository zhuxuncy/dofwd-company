import { z } from 'zod';
import { MEMORY_CATEGORIES } from './domains.js';

export const OPERATING_NODE_KINDS = [
  'research',
  'product_inspect',
  'strategy',
  'content_creation',
  'publish_gate',
  'data_review',
  'custom',
] as const;
export type OperatingNodeKind = (typeof OPERATING_NODE_KINDS)[number];

export const OPERATING_GOAL_STATUSES = [
  'active',
  'paused',
  'completed',
  'archived',
] as const;
export type OperatingGoalStatus = (typeof OPERATING_GOAL_STATUSES)[number];

export const OPERATING_CONTROL_MODES = ['async_auto', 'checkpoint', 'step_approval'] as const;
export type OperatingControlMode = (typeof OPERATING_CONTROL_MODES)[number];

export const OPERATING_CYCLE_STAGES = ['plan', 'execute', 'review', 'adjust'] as const;
export type OperatingCycleStage = (typeof OPERATING_CYCLE_STAGES)[number];

export const OPERATING_CYCLE_STATUSES = ['active', 'paused', 'completed', 'cancelled'] as const;
export type OperatingCycleStatus = (typeof OPERATING_CYCLE_STATUSES)[number];

export const OPERATING_CYCLE_PHASES = ['producing', 'observing', 'completed'] as const;
export type OperatingCyclePhase = (typeof OPERATING_CYCLE_PHASES)[number];

export interface OperatingNodeTokenUsage {
  requests?: number;
  inputTokens?: number;
  outputTokens?: number;
  unpricedRequests?: number;
}

export interface OperatingTokenUsageSummary {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  unpricedRequests: number;
}

export interface OperatingGoalActiveCycleDigest {
  id: string;
  cycleNo: number;
  stage: OperatingCycleStage;
  status: OperatingCycleStatus;
  phase: OperatingCyclePhase;
  planVersion: number;
  parentCycleId: string | null;
  publishedAt: string | null;
  nextReviewAt: string | null;
  completedNodes: number;
  totalNodes: number;
  runningNodes: number;
  awaitingNodes: number;
  watchingNodes: number;
  observationDays: number | null;
  elapsedDays: number | null;
  watchProgressText: string | null;
}

export interface OperatingLiveWorkforceItem {
  goalId: string;
  goalTitle: string;
  cycleId: string;
  cycleNo: number;
  nodeId: string;
  nodeTitle: string;
  ownerRoleKey: string;
  status: OperatingNodeStatus;
  qaStatus: OperatingQaStatus;
}

export interface OperatingPendingBossDecision {
  goalId: string;
  goalTitle: string;
  cycleId: string;
  cycleNo: number;
  nodeId: string;
  nodeTitle: string;
  nodeKind: OperatingNodeKind;
  qaStatus: OperatingQaStatus;
  updatedAt: string;
}

export interface OperatingGlobalBriefingItem extends OperatingCompanyBriefingRecord {
  goalTitle: string;
}

export interface OperatingChannelFreshnessAlert {
  staleAccountCount: number;
  observingGoalCount: number;
  oldestSyncAt: string | null;
  accounts: Array<{
    id: string;
    platform: string;
    displayName: string;
    lastSyncAt: string | null;
    hoursSinceSync: number | null;
  }>;
}

export const OPERATING_NODE_STATUSES = [
  'pending',
  'awaiting_human',
  'running',
  'watching',
  'completed',
  'needs_revision',
  'skipped',
  'failed',
] as const;
export type OperatingNodeStatus = (typeof OPERATING_NODE_STATUSES)[number];

export const OPERATING_QA_STATUSES = [
  'none',
  'pending',
  'approved',
  'rejected',
  'escalated',
] as const;
export type OperatingQaStatus = (typeof OPERATING_QA_STATUSES)[number];

export const OPERATING_REVIEW_VERDICTS = ['approved', 'rejected', 'escalated'] as const;
export type OperatingReviewVerdict = (typeof OPERATING_REVIEW_VERDICTS)[number];

export const OPERATING_BRIEFING_KINDS = [
  'qa_review',
  'gm_summary',
  'watch_reminder',
  'milestone_pulse',
  'cycle_retro',
  'anomaly_alert',
  'cycle_auto_started',
] as const;
export type OperatingBriefingKind = (typeof OPERATING_BRIEFING_KINDS)[number];

export const OPERATING_BRIEFING_SEVERITIES = ['info', 'warn', 'success', 'danger'] as const;
export type OperatingBriefingSeverity = (typeof OPERATING_BRIEFING_SEVERITIES)[number];

export const OPERATING_WATCH_TYPES = [
  'await_publish_url',
  'await_observation_window',
  'await_channel_sync',
] as const;
export type OperatingWatchType = (typeof OPERATING_WATCH_TYPES)[number];

export const MAX_QA_REJECTION_ROUNDS = 2;
export const QA_PASS_SCORE_THRESHOLD = 75;

export interface OperatingWatchCondition {
  type?: OperatingWatchType;
  campaignIds?: string[];
  publishedAt?: string | null;
  observationDays?: number;
  milestonesSent?: string[];
  reminderSentDays?: string[];
  waitingReason?: string;
}

export interface OperatingNodeReviewRecord {
  id: string;
  enterpriseId: string;
  goalId: string;
  cycleId: string;
  nodeId: string;
  roundNo: number;
  reviewerRoleKey: string;
  verdict: OperatingReviewVerdict;
  score: number | null;
  findingsJson: string[];
  revisionInstructions: string;
  summary: string;
  dshSessionId: string | null;
  costRmb: number;
  createdAt: string;
}

export interface OperatingCompanyBriefingRecord {
  id: string;
  enterpriseId: string;
  goalId: string;
  cycleId: string | null;
  nodeId: string | null;
  kind: OperatingBriefingKind;
  authorRoleKey: string;
  severity: OperatingBriefingSeverity;
  title: string;
  summary: string;
  highlightsJson: string[];
  actionRequired: boolean;
  dedupeKey: string | null;
  createdAt: string;
}

export const OPERATING_ANNOTATION_STANCES = ['approve', 'correct', 'pause', 'note'] as const;
export type OperatingAnnotationStance = (typeof OPERATING_ANNOTATION_STANCES)[number];

export const OPERATING_ANNOTATION_STATUSES = ['open', 'acknowledged', 'applied'] as const;
export type OperatingAnnotationStatus = (typeof OPERATING_ANNOTATION_STATUSES)[number];

export const OPERATING_REVISION_TRIGGERS = [
  'initial_plan',
  'annotation',
  'review',
  'retry',
] as const;
export type OperatingRevisionTrigger = (typeof OPERATING_REVISION_TRIGGERS)[number];

export const operatingGoalKpiSchema = z.object({
  metric: z.string().trim().min(1, 'KPI 指标名不能为空').max(60, 'KPI 指标名不超过 60 字'),
  target: z.string().trim().min(1, 'KPI 目标值不能为空').max(60, 'KPI 目标值不超过 60 字'),
  unit: z.string().trim().max(24, 'KPI 单位不超过 24 字').optional().default(''),
});
export type OperatingGoalKpi = z.infer<typeof operatingGoalKpiSchema>;

export const operatingPrincipleSchema = z
  .string()
  .trim()
  .min(1, '长期原则不能为空')
  .max(300, '单条长期原则不超过 300 字');

export const createOperatingGoalSchema = z.object({
  title: z.string().trim().min(2, '目标标题至少 2 个字').max(120, '目标标题不超过 120 字'),
  objective: z.string().trim().min(4, '目标说明至少 4 个字').max(2000, '目标说明不超过 2000 字'),
  kpis: z.array(operatingGoalKpiSchema).max(10, 'KPI 最多 10 项').optional().default([]),
  projectCodes: z.array(z.string().trim().min(1).max(80)).max(20, '最多关联 20 个项目').optional().default([]),
  channelAccountIds: z.array(z.string().uuid('渠道账号 ID 格式无效')).max(20, '最多关联 20 个渠道账号').optional().default([]),
  budgetCapRmb: z
    .number()
    .finite('预算上限必须是有效数字')
    .positive('预算上限必须大于 0')
    .max(1_000_000, '预算上限不能超过 1,000,000 元')
    .optional()
    .default(200),
  reviewIntervalDays: z
    .number()
    .int('复盘周期必须是整数天')
    .min(0, '复盘周期不能小于 0（0 表示仅手动复盘）')
    .max(90, '复盘周期不超过 90 天')
    .optional()
    .default(7),
  rollingIntervalDays: z
    .number()
    .int('滚动排期间隔必须是整数天')
    .min(0, '滚动排期间隔不能小于 0（0 表示仅复盘后开下轮）')
    .max(30, '滚动排期间隔不超过 30 天')
    .optional()
    .default(3),
  maxConcurrentCycles: z
    .number()
    .int('最大并发轮次必须是整数')
    .min(1, '至少允许 1 个活跃轮次')
    .max(3, '最多同时 3 个活跃轮次')
    .optional()
    .default(2),
  controlMode: z.enum(OPERATING_CONTROL_MODES).optional().default('checkpoint'),
  principles: z.array(operatingPrincipleSchema).max(20, '长期原则最多 20 条').optional().default([]),
});
export type CreateOperatingGoalInput = z.infer<typeof createOperatingGoalSchema>;

export const updateOperatingGoalSchema = z.object({
  title: z.string().trim().min(2, '目标标题至少 2 个字').max(120, '目标标题不超过 120 字').optional(),
  objective: z.string().trim().min(4, '目标说明至少 4 个字').max(2000, '目标说明不超过 2000 字').optional(),
  kpis: z.array(operatingGoalKpiSchema).max(10, 'KPI 最多 10 项').optional(),
  projectCodes: z.array(z.string().trim().min(1).max(80)).max(20, '最多关联 20 个项目').optional(),
  channelAccountIds: z.array(z.string().uuid('渠道账号 ID 格式无效')).max(20, '最多关联 20 个渠道账号').optional(),
  budgetCapRmb: z
    .number()
    .finite('预算上限必须是有效数字')
    .positive('预算上限必须大于 0')
    .max(1_000_000, '预算上限不能超过 1,000,000 元')
    .optional(),
  reviewIntervalDays: z
    .number()
    .int('复盘周期必须是整数天')
    .min(0, '复盘周期不能小于 0')
    .max(90, '复盘周期不超过 90 天')
    .optional(),
  rollingIntervalDays: z
    .number()
    .int('滚动排期间隔必须是整数天')
    .min(0, '滚动排期间隔不能小于 0')
    .max(30, '滚动排期间隔不超过 30 天')
    .optional(),
  maxConcurrentCycles: z
    .number()
    .int('最大并发轮次必须是整数')
    .min(1, '至少允许 1 个活跃轮次')
    .max(3, '最多同时 3 个活跃轮次')
    .optional(),
  controlMode: z.enum(OPERATING_CONTROL_MODES).optional(),
  principles: z.array(operatingPrincipleSchema).max(20, '长期原则最多 20 条').optional(),
  status: z.enum(OPERATING_GOAL_STATUSES).optional(),
});
export type UpdateOperatingGoalInput = z.infer<typeof updateOperatingGoalSchema>;

export interface DutyCoverageHealthSummary {
  coreActiveCount: number;
  coreTotalCount: number;
  coreVacantCount: number;
  coreStoppedCount: number;
  optionalEnabledCount: number;
  optionalTotalCount: number;
  activeStopCount: number;
  hasCoreIssue: boolean;
}

export interface OperatingHubChannelAccountDigest {
  id: string;
  platform: string;
  displayName: string;
  accountHandle: string | null;
  followers: number;
  views: number;
  engagements: number;
  syncedContentCount: number;
  lastSyncAt: string | null;
  stale: boolean;
}

export interface OperatingHubPlatformDigest {
  platform: string;
  accountCount: number;
  followers: number;
  views: number;
  engagements: number;
  syncedContentCount: number;
  lastSyncAt: string | null;
}

export interface OperatingHubProductFunnel {
  connected: boolean;
  sourceCount: number;
  lastSyncAt: string | null;
  summary: {
    visitors: number;
    downloadClicks: number;
    newRegistrations: number;
    firstActivated: number;
    latestDau: number | null;
    latestActivationRate7d: number | null;
    snapshotDays: number;
  } | null;
}

export interface OperatingHubDashboard {
  generatedAt: string;
  channels: {
    accountCount: number;
    totalFollowers: number;
    totalViews: number;
    totalEngagements: number;
    syncedContentCount: number;
    lastSyncAt: string | null;
    stale: boolean;
    accounts: OperatingHubChannelAccountDigest[];
    platforms: OperatingHubPlatformDigest[];
  };
  content: {
    total: number;
    draft: number;
    inReview: number;
    approved: number;
    published: number;
    recent30d: number;
    byChannel: Array<{ channel: string; count: number; published: number }>;
  };
  productFunnel: OperatingHubProductFunnel;
  modelSpend: {
    monthKey: string;
    monthCostCny: number;
    monthCostUsd: number;
    monthRequestCount: number;
    monthTotalTokens: number;
    activeGoalCount: number;
    activeBudgetCapRmb: number;
    activeSpentRmb: number;
  };
  todos: {
    awaitingHumanNodes: number;
    openAnnotations: number;
    pendingConfirmationGates: number;
    pendingPublishCampaigns: number;
    total: number;
  };
  governanceHealth: DutyCoverageHealthSummary;
  liveWorkforce: {
    runningItems: OperatingLiveWorkforceItem[];
    watchingNodeCount: number;
    producingCycleCount: number;
    observingCycleCount: number;
    nextPatrolAt: string | null;
  };
  pendingBossDecisions: OperatingPendingBossDecision[];
  recentBriefings: OperatingGlobalBriefingItem[];
  channelFreshnessAlert: OperatingChannelFreshnessAlert | null;
}

export interface OperatingCycleRecord {
  id: string;
  enterpriseId: string;
  goalId: string;
  cycleNo: number;
  stage: OperatingCycleStage;
  planVersion: number;
  summary: string;
  metricsSnapshotJson: Record<string, unknown>;
  decisionSnapshotJson?: OperatingCycleDecisionSnapshot | null;
  nextReviewAt: string | null;
  status: OperatingCycleStatus;
  phase: OperatingCyclePhase;
  publishedAt: string | null;
  parentCycleId: string | null;
  startedAt: string;
  endedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OperatingNodeRecord {
  id: string;
  enterpriseId: string;
  goalId: string;
  cycleId: string;
  nodeKey: string;
  nodeKind: OperatingNodeKind;
  title: string;
  description: string;
  dependsOnJson: string[];
  sortOrder: number;
  ownerRoleKey: string;
  status: OperatingNodeStatus;
  inputContextJson: Record<string, unknown>;
  outputSummary: string;
  outputMetricsJson: Record<string, unknown>;
  artifactRefsJson: Array<Record<string, unknown>>;
  dshSessionId: string | null;
  dshThreadId?: string | null;
  watchConditionJson: OperatingWatchCondition;
  nextCheckAt: string | null;
  qaStatus: OperatingQaStatus;
  qaScore: number | null;
  qaRounds: number;
  gmApprovedAt: string | null;
  costRmb: number;
  tokenUsageJson: OperatingNodeTokenUsage;
  durationMs: number;
  revisionNo: number;
  createdAt: string;
  updatedAt: string;
}

export interface OperatingAnnotationRecord {
  id: string;
  enterpriseId: string;
  goalId: string;
  cycleId: string | null;
  nodeId: string | null;
  stance: OperatingAnnotationStance;
  content: string;
  promoteAsPrinciple: boolean;
  status: OperatingAnnotationStatus;
  aiResponseJson: Record<string, unknown> | null;
  appliedRevisionId: string | null;
  authorUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OperatingPlanRevisionRecord {
  id: string;
  enterpriseId: string;
  goalId: string;
  cycleId: string;
  fromVersion: number;
  toVersion: number;
  triggerKind: OperatingRevisionTrigger;
  triggerAnnotationId: string | null;
  reason: string;
  diffJson: Record<string, unknown>;
  createdByActorId: string | null;
  createdAt: string;
}

export type OperatingGoalNextActionState =
  | 'idle'
  | 'running'
  | 'awaiting_human'
  | 'paused'
  | 'completed';

export interface OperatingLiveStep {
  seq: number;
  kind: 'tool' | 'thinking' | 'message' | 'turn' | 'steer';
  label: string;
  detail?: string;
  inputSummary?: string;
  resultPreview?: string;
  errorDetail?: string;
  toolName?: string;
  status?: 'running' | 'done' | 'error';
  timestampMs?: number;
}

export interface OperatingSessionLiveFeed {
  sessionId: string | null;
  running: boolean;
  turnEnded: boolean;
  steps: OperatingLiveStep[];
  lastAssistantText: string;
  latestThinkingText?: string;
  rawEventCount: number;
}

export interface OperatingHydratedArtifactAsset {
  id: string;
  title: string;
  isCover: boolean;
  fileUrl: string;
}

export interface OperatingHydratedArtifactDocumentFile {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  downloadUrl: string;
}

export interface OperatingHydratedArtifact {
  kind: string;
  id: string;
  title: string;
  url?: string | null;
  campaign?: {
    id: string;
    title: string;
    channel: string;
    status: string;
    copyHeadline: string | null;
    copyBody: string | null;
    publishedUrl: string | null;
    assets: OperatingHydratedArtifactAsset[];
  } | null;
  document?: {
    id: string;
    sourceKind: 'workspace_item' | 'knowledge_doc' | 'research_report';
    title: string;
    summary: string;
    content: string;
    category?: string | null;
    updatedAt: string;
    files?: OperatingHydratedArtifactDocumentFile[];
  } | null;
}

export const OPERATING_BACKLOG_PRIORITIES = ['high', 'normal', 'low'] as const;
export type OperatingBacklogPriority = (typeof OPERATING_BACKLOG_PRIORITIES)[number];

export const OPERATING_BACKLOG_STATUSES = ['queued', 'consumed', 'archived'] as const;
export type OperatingBacklogStatus = (typeof OPERATING_BACKLOG_STATUSES)[number];

export const createOperatingBacklogItemSchema = z.object({
  title: z.string().trim().min(2, '选题标题至少 2 个字').max(160, '选题标题上限 160 字'),
  notes: z.string().trim().max(2000, '备注上限 2000 字').optional().default(''),
  channel: z.string().trim().max(64).nullable().optional(),
  priority: z.enum(OPERATING_BACKLOG_PRIORITIES).optional().default('normal'),
});
export type CreateOperatingBacklogItemInput = z.infer<typeof createOperatingBacklogItemSchema>;

export const updateOperatingBacklogItemSchema = z.object({
  title: z.string().trim().min(2).max(160).optional(),
  notes: z.string().trim().max(2000).optional(),
  channel: z.string().trim().max(64).nullable().optional(),
  priority: z.enum(OPERATING_BACKLOG_PRIORITIES).optional(),
  status: z.enum(OPERATING_BACKLOG_STATUSES).optional(),
  consumedByCycleId: z.string().uuid().nullable().optional(),
});
export type UpdateOperatingBacklogItemInput = z.infer<typeof updateOperatingBacklogItemSchema>;

export interface OperatingBacklogItemView {
  id: string;
  enterpriseId: string;
  goalId: string;
  title: string;
  notes: string;
  channel: string | null;
  priority: OperatingBacklogPriority;
  status: OperatingBacklogStatus;
  consumedByCycleId: string | null;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OperatingCycleDecisionSnapshot {
  capturedAt: string;
  controlMode: OperatingControlMode;
  budgetCapRmb: number;
  spentRmb: number;
  remainingRmb: number;
  openAnnotationCount: number;
  queuedBacklogTitles: string[];
  recentPublishedCount: number;
  summary: string;
}

export interface OperatingStaffWorkforceProfile {
  roleKey: string;
  totalNodes: number;
  completedNodes: number;
  runningNodes: number;
  failedNodes: number;
  qaReviewCount: number;
  qaApprovedCount: number;
  /** Strictly null when zero scored QA reviews exist — never fabricated. */
  avgQaScore: number | null;
  approvedMemoryCount: number;
  capabilityPacks: Array<{
    capabilityId: string;
    name: string;
    enabled: boolean;
    revision: number;
  }>;
  enabledSkillsCount: number;
}

export const steerOperatingNodeSchema = z.object({
  message: z.string().trim().min(2, '插话内容至少 2 个字').max(1000, '插话内容上限 1000 字'),
});
export type SteerOperatingNodeInput = z.infer<typeof steerOperatingNodeSchema>;

export interface OperatingGoalSummary {
  id: string;
  enterpriseId: string;
  title: string;
  objective: string;
  kpisJson: OperatingGoalKpi[];
  projectCodesJson: string[];
  channelAccountIdsJson: string[];
  budgetCapRmb: number;
  spentRmb: number;
  reviewIntervalDays: number;
  rollingIntervalDays: number;
  maxConcurrentCycles: number;
  controlMode: OperatingControlMode;
  controlRevision?: number;
  principlesJson: string[];
  status: OperatingGoalStatus;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
  latestCycle: {
    id: string;
    cycleNo: number;
    stage: OperatingCycleStage;
    planVersion: number;
    status: OperatingCycleStatus;
    phase: OperatingCyclePhase;
    publishedAt: string | null;
    nextReviewAt: string | null;
  } | null;
  activeCycles: OperatingGoalActiveCycleDigest[];
  tokenUsage: OperatingTokenUsageSummary;
  nodeCounts: {
    total: number;
    completed: number;
    awaitingHuman: number;
  };
  openAnnotationCount: number;
  nextActionState: OperatingGoalNextActionState;
  actionHeadline: string;
  activeNodeId?: string | null;
}

export interface OperatingGoalDetail
  extends Omit<
    OperatingGoalSummary,
    'latestCycle' | 'activeCycles' | 'nodeCounts' | 'openAnnotationCount' | 'nextActionState' | 'actionHeadline' | 'activeNodeId'
  > {
  cycles: OperatingCycleRecord[];
  nodes: OperatingNodeRecord[];
  annotations: OperatingAnnotationRecord[];
  revisions: OperatingPlanRevisionRecord[];
  reviews: OperatingNodeReviewRecord[];
  briefings: OperatingCompanyBriefingRecord[];
}

/* --- REQ-065 Phase 2: Playbooks, Node Plan Orchestration, Execution & Gates --- */

export const MAX_NODES_PER_CYCLE = 10;

export interface OperatingPlaybookExample {
  key: string;
  title: string;
  summary: string;
  suggestedNodes: Array<{
    nodeKind: OperatingNodeKind;
    title: string;
    ownerRoleKey: string;
    note: string;
  }>;
}

/**
 * Optional reference playbooks shown to the coordinator for cold-start inspiration.
 * Never hard-coded as mandatory templates: the coordinator decides actual nodes per goal.
 */
export const OPERATING_PLAYBOOK_EXAMPLES: readonly OperatingPlaybookExample[] = [
  {
    key: 'xiaohongshu_growth',
    title: '小红书图文增长',
    summary: '适合拉新获客型小红书账号：先查真实数据与爆款痛点，定选题策略，再走分渠道 3 步创作与人工发布复盘。',
    suggestedNodes: [
      { nodeKind: 'research', title: '现状诊断与爆款痛点调研', ownerRoleKey: 'role_a02', note: '结合渠道同步数据与全网搜索提炼真实用户痛点' },
      { nodeKind: 'strategy', title: '本轮选题策略与排期', ownerRoleKey: 'coordinator', note: '卡点模式下暂停等待老板确认方向' },
      { nodeKind: 'content_creation', title: '分步制作小红书图文草稿', ownerRoleKey: 'role_a04', note: '先文案后企划表再出图自检，严禁跳过确认' },
      { nodeKind: 'publish_gate', title: '人工审核发布并回填链接', ownerRoleKey: 'coordinator', note: 'L3 人工闸门，禁止自动外发' },
      { nodeKind: 'data_review', title: '同步数据复盘与下轮建议', ownerRoleKey: 'role_a05', note: '只使用真实同步数据，无数据须诚实标注' },
    ],
  },
  {
    key: 'multi_channel_launch',
    title: '多渠道功能上新',
    summary: '适合产品重大版本上线：先巡检真实界面核验功能事实，再拆解核心主张与多渠道素材包。',
    suggestedNodes: [
      { nodeKind: 'product_inspect', title: '巡检真实产品新功能', ownerRoleKey: 'role_a07', note: '核验界面文案与真实体验路径' },
      { nodeKind: 'strategy', title: '上新定位与多渠道传播方案', ownerRoleKey: 'coordinator', note: '明确主渠道、核心卖点与节奏' },
      { nodeKind: 'content_creation', title: '产出图文/长文/短帖草稿', ownerRoleKey: 'role_a04', note: '按各渠道画幅与流程分步生产' },
      { nodeKind: 'publish_gate', title: '人工确认外发与链接归档', ownerRoleKey: 'coordinator', note: '逐条人工确认后发布' },
      { nodeKind: 'data_review', title: '首周传播数据复盘', ownerRoleKey: 'role_a05', note: '对比各渠道互动与漏斗变化' },
    ],
  },
  {
    key: 'competitor_positioning',
    title: '竞品调研与定位重构',
    summary: '适合新方向探索阶段：无需发布动作，聚焦竞品反证、产品事实核查与新定位建议。',
    suggestedNodes: [
      { nodeKind: 'research', title: '竞品动态与用户差评调研', ownerRoleKey: 'role_a02', note: '标注来源链接与不确定性' },
      { nodeKind: 'product_inspect', title: '核验自身产品差异化能力', ownerRoleKey: 'role_a07', note: '对照真实产品界面避免夸大' },
      { nodeKind: 'strategy', title: '输出新定位与卖点矩阵建议', ownerRoleKey: 'coordinator', note: '提交老板确认后再决定是否落地' },
    ],
  },
] as const;

export const operatingArtifactRefSchema = z.object({
  kind: z.enum(['campaign', 'workspace_item', 'video_project', 'channel_account', 'url']),
  id: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(160),
  url: z.string().trim().max(1000).optional(),
});
export type OperatingArtifactRef = z.infer<typeof operatingArtifactRefSchema>;

export const proposedOperatingNodeSchema = z.object({
  nodeKey: z
    .string()
    .trim()
    .regex(/^[a-z0-9_-]{2,48}$/, 'nodeKey 仅支持 2-48 位小写字母、数字、下划线或短横线'),
  nodeKind: z.enum(OPERATING_NODE_KINDS),
  title: z.string().trim().min(2, '节点标题至少 2 个字').max(120, '节点标题不超过 120 字'),
  description: z.string().trim().max(1500, '节点说明不超过 1500 字').optional().default(''),
  dependsOn: z.array(z.string().trim().min(1).max(48)).max(10).optional().default([]),
  ownerRoleKey: z.string().trim().min(1).max(40).optional().default('coordinator'),
  inputContext: z.record(z.string(), z.unknown()).optional().default({}),
});
export type ProposedOperatingNodeInput = z.infer<typeof proposedOperatingNodeSchema>;

export const proposeCyclePlanSchema = z.object({
  goalId: z.string().uuid('goalId 格式无效'),
  cycleId: z.string().uuid('cycleId 格式无效').optional(),
  expectedPlanVersion: z.coerce.number().int().min(1, 'expectedPlanVersion 须为正整数'),
  summary: z.string().trim().min(2, '计划摘要不能为空').max(1500, '计划摘要不超过 1500 字'),
  reason: z.string().trim().max(500).optional().default('总控依据当前目标与真实数据制定本轮计划'),
  nodes: z
    .array(proposedOperatingNodeSchema)
    .min(1, '至少需要规划 1 个执行节点')
    .max(MAX_NODES_PER_CYCLE, `单轮最多规划 ${MAX_NODES_PER_CYCLE} 个节点`),
});
export type ProposeCyclePlanInput = z.infer<typeof proposeCyclePlanSchema>;

export const updateOperatingNodeResultSchema = z.object({
  nodeId: z.string().uuid('nodeId 格式无效'),
  status: z.enum(['running', 'awaiting_human', 'watching', 'completed', 'failed', 'skipped', 'needs_revision']),
  outputSummary: z.string().trim().max(4000).optional(),
  outputMetrics: z.record(z.string(), z.unknown()).optional(),
  artifactRefs: z.array(operatingArtifactRefSchema).max(20).optional(),
  inputContext: z.record(z.string(), z.unknown()).optional(),
  costRmb: z.coerce.number().finite().min(0).max(100_000).optional(),
  durationMs: z.coerce.number().int().min(0).max(86_400_000).optional(),
  dshSessionId: z.string().trim().max(200).optional(),
});
export type UpdateOperatingNodeResultInput = z.infer<typeof updateOperatingNodeResultSchema>;

export const submitOperatingNodeQaReviewSchema = z.object({
  nodeId: z.string().uuid('nodeId 格式无效'),
  score: z.coerce.number().int().min(0, '评分不能低于 0').max(100, '评分不能超过 100'),
  hasRedlineViolation: z.boolean().optional().default(false),
  findings: z.array(z.string().trim().min(1).max(300)).max(20).optional().default([]),
  revisionInstructions: z.string().trim().max(1500).optional().default(''),
  summary: z.string().trim().min(2, '审查总结至少 2 个字').max(2000),
  gmSummary: z.string().trim().max(1500).optional(),
  costRmb: z.coerce.number().finite().min(0).max(100_000).optional(),
  dshSessionId: z.string().trim().max(200).optional(),
});
export type SubmitOperatingNodeQaReviewInput = z.infer<typeof submitOperatingNodeQaReviewSchema>;

export const putOperatingNodeIntoWatchSchema = z.object({
  nodeId: z.string().uuid('nodeId 格式无效'),
  watchType: z.enum(OPERATING_WATCH_TYPES),
  waitingReason: z.string().trim().min(2, '等待原因至少 2 个字').max(500),
  outputSummary: z.string().trim().max(4000).optional(),
  outputMetrics: z.record(z.string(), z.unknown()).optional(),
  artifactRefs: z.array(operatingArtifactRefSchema).max(20).optional(),
  campaignIds: z.array(z.string().uuid('campaignId 格式无效')).max(20).optional().default([]),
  observationDays: z.coerce.number().int().min(1).max(90).optional().default(7),
  nextCheckHours: z.coerce.number().finite().min(0.25).max(168).optional().default(24),
  dshSessionId: z.string().trim().max(200).optional(),
});
export type PutOperatingNodeIntoWatchInput = z.infer<typeof putOperatingNodeIntoWatchSchema>;

export const applyAnnotationReplanSchema = z.object({
  goalId: z.string().uuid('goalId 格式无效'),
  cycleId: z.string().uuid('cycleId 格式无效'),
  annotationId: z.string().uuid('annotationId 格式无效'),
  expectedPlanVersion: z.coerce.number().int().min(1, 'expectedPlanVersion 须为正整数'),
  aiResponse: z.object({
    understoodOpinion: z.string().trim().min(2).max(1000),
    deviationDiagnosis: z.string().trim().min(2).max(1000),
    plannedChangesSummary: z.string().trim().min(2).max(1000),
  }),
  reason: z.string().trim().min(2).max(500),
  nodes: z.array(proposedOperatingNodeSchema).min(1).max(MAX_NODES_PER_CYCLE).optional(),
  markRevisionNodeKeys: z.array(z.string().trim().min(1).max(48)).max(MAX_NODES_PER_CYCLE).optional().default([]),
});
export type ApplyAnnotationReplanInput = z.infer<typeof applyAnnotationReplanSchema>;

export const decideOperatingNodeGateSchema = z.object({
  action: z.enum(['approve', 'skip']),
  note: z.string().trim().max(500).optional().default(''),
  autoAdvance: z.boolean().optional().default(false),
});
export type DecideOperatingNodeGateInput = z.infer<typeof decideOperatingNodeGateSchema>;

export interface OperatingGoalContextPayload {
  goal: {
    id: string;
    title: string;
    objective: string;
    kpis: OperatingGoalKpi[];
    projectCodes: string[];
    channelAccountIds: string[];
    budgetCapRmb: number;
    spentRmb: number;
    remainingBudgetRmb: number;
    reviewIntervalDays: number;
    rollingIntervalDays: number;
    maxConcurrentCycles: number;
    controlMode: OperatingControlMode;
  controlRevision?: number;
    principles: string[];
    status: OperatingGoalStatus;
  };
  latestCycle: OperatingCycleRecord | null;
  cycleNodes: OperatingNodeRecord[];
  openAnnotations: OperatingAnnotationRecord[];
  recentCyclesDigest: Array<{
    cycleId: string;
    cycleNo: number;
    phase: OperatingCyclePhase;
    publishedAt: string | null;
    summary: string;
    publishedTopics: string[];
  }>;
  productProfileSummary: Record<string, unknown> | null;
  channelsSummary: OperatingHubDashboard['channels'];
  topSyncedContents: Array<{
    id: string;
    platform: string;
    title: string;
    views: number;
    likes: number;
    bookmarks: number;
    comments: number;
    publishedAt: string | null;
    contentUrl: string | null;
  }>;
  recentCampaigns: Array<{
    id: string;
    title: string;
    channel: string;
    status: string;
    publishedUrl: string | null;
    updatedAt: string;
  }>;
  productFunnel: OperatingHubProductFunnel;
  queuedBacklogItems?: OperatingBacklogItemView[];
  playbookExamples: readonly OperatingPlaybookExample[];
}

/* --- REQ-065 Phase 3: Human Annotations, Replan Limits & Memory Promotion --- */

export const MAX_CONSECUTIVE_NODE_REVISIONS = 3;

export const createOperatingAnnotationSchema = z.object({
  goalId: z.string().uuid('goalId 格式无效'),
  cycleId: z.string().uuid('cycleId 格式无效').nullable().optional(),
  nodeId: z.string().uuid('nodeId 格式无效').nullable().optional(),
  stance: z.enum(OPERATING_ANNOTATION_STANCES),
  content: z.string().trim().min(2, '批注意见至少 2 个字').max(2000, '批注意见不超过 2000 字'),
  promoteAsPrinciple: z.boolean().optional().default(false),
  dispatchAi: z.boolean().optional().default(true),
});
export type CreateOperatingAnnotationInput = z.infer<typeof createOperatingAnnotationSchema>;

export const promoteAnnotationToMemorySchema = z.object({
  category: z.enum(MEMORY_CATEGORIES).optional().default('marketing'),
  title: z.string().trim().min(2, '经验标题至少 2 个字').max(120, '经验标题不超过 120 字').optional(),
  applicableScope: z.string().trim().max(300).optional().default(''),
  counterExample: z.string().trim().max(500).optional().default(''),
});
export type PromoteAnnotationToMemoryInput = z.infer<typeof promoteAnnotationToMemorySchema>;
