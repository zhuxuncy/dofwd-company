import { randomUUID } from 'node:crypto';
import {
  computeModelDefaults,
  deriveModelCapabilities,
  DomainError,
  dshProviderRouteFor,
  getModelReasoningProfile,
  normalizeModelDefaultMode,
  type AiRoleKey,
  type ModelProviderScope,
  type OperatingCycleRecord,
  type OperatingHydratedArtifact,
  type OperatingNodeRecord,
  type OperatingSessionLiveFeed,
  type SavedModelDefaults,
} from '@dofwd-company/contracts';
import {
  dshChatSessionBindings,
  enterpriseModelDefaults,
  operatingAnnotations,
  operatingCycles,
  operatingGoals,
  operatingNodes,
  type AppDatabase,
} from '@dofwd-company/db';
import {
  acknowledgeOperatingAnnotation,
  assertNodeDependenciesSatisfied,
  assertOperatingHubGuards,
  createOperatingCompanyBriefing,
  evaluateOperatingHubWatches,
  getOperatingGoalContext,
  hydrateOperatingNodeArtifacts,
  markOperatingNodeQaPending,
  markOperatingNodeRunning,
  startOperatingCycle,
  updateCycleMetricsSnapshot,
  updateOperatingNodeResult,
} from '@dofwd-company/governance';
import { and, asc, eq } from 'drizzle-orm';
import {
  COORDINATOR_PRESET_ID,
  loadCompanyEnabledModels,
  ROLE_PRESET_ID,
} from '../dsh/config.js';
import type { ChatEventBus } from './chat-events.js';

export async function steerRunningOperatingNode(
  deps: { db: AppDatabase; dsh: OperatingHubDshRunner },
  input: {
    enterpriseId: string;
    nodeId: string;
    userId: string;
    message: string;
  },
): Promise<{
  annotationId: string;
  deliveryStatus: 'injected_live' | 'saved_annotation_only';
  note: string;
}> {
  const [node] = await deps.db
    .select()
    .from(operatingNodes)
    .where(
      and(
        eq(operatingNodes.id, input.nodeId),
        eq(operatingNodes.enterpriseId, input.enterpriseId),
      ),
    )
    .limit(1);
  if (!node) {
    throw new DomainError('NOT_FOUND', '节点不存在或不属于当前企业', {
      operation: 'operating_hub.nodes.steer',
    });
  }
  if (node.status !== 'running') {
    throw new DomainError('CONFLICT', '仅执行中的节点支持运行中插话纠偏', {
      operation: 'operating_hub.nodes.steer',
    });
  }

  const [annotation] = await deps.db
    .insert(operatingAnnotations)
    .values({
      enterpriseId: input.enterpriseId,
      goalId: node.goalId,
      nodeId: node.id,
      authorUserId: input.userId,
      stance: 'correct',
      content: `[运行中纠偏] ${input.message}`,
      promoteAsPrinciple: false,
      status: 'open',
    })
    .returning();

  if (node.dshSessionId && typeof deps.dsh.promptExistingSession === 'function') {
    try {
      await deps.dsh.promptExistingSession(input.enterpriseId, {
        sessionId: node.dshSessionId,
        prompt: `【老板运行中即时纠偏】\n${input.message}\n\n请在不丢弃已完成有效成果的前提下，立即按上述纠偏意见调整当前步骤方向并更新产出。`,
      });
      return {
        annotationId: annotation!.id,
        deliveryStatus: 'injected_live',
        note: '已记录纠偏批注并实时注入当前执行会话。',
      };
    } catch (err) {
      return {
        annotationId: annotation!.id,
        deliveryStatus: 'saved_annotation_only',
        note: `已保存纠偏批注，但实时注入会话未成功（${err instanceof Error ? err.message : '会话暂不可达'}）。`,
      };
    }
  }

  return {
    annotationId: annotation!.id,
    deliveryStatus: 'saved_annotation_only',
    note: '已保存纠偏批注（当前节点暂无可注入的在线会话，将在下次执行或复盘时生效）。',
  };
}

export function publishOperatingHubEvent(
  chatEvents: ChatEventBus | undefined,
  enterpriseId: string,
  payload: { goalId?: string | null; cycleId?: string | null; nodeId?: string | null; reason: string },
): void {
  if (!chatEvents) return;
  void chatEvents.publish(enterpriseId, 'operating_hub.updated', payload).catch(() => undefined);
}

export interface OperatingHubDshRunner {
  createAndPromptSession(
    enterpriseId: string,
    input: {
      sessionId: string;
      agentPreset: string;
      prompt: string;
      modelSelection?: {
        provider: string;
        model: string;
        reasoningEffort?: string;
      } | null;
      clientTimeZone?: string;
    },
  ): Promise<{ sessionId: string; workspaceId: string; accepted: boolean }>;
  getSessionLatestTurnSummary(
    enterpriseId: string,
    dshSessionId: string,
  ): Promise<{ turnEnded: boolean; lastAssistantText: string; eventCount: number }>;
  getSessionActivityFeed?(
    enterpriseId: string,
    dshSessionId: string,
  ): Promise<OperatingSessionLiveFeed>;
  promptExistingSession?(
    enterpriseId: string,
    input: { sessionId: string; prompt: string },
  ): Promise<{ accepted: boolean }>;
}

const NODE_KIND_LABELS: Record<string, string> = {
  research: '调研分析',
  product_inspect: '产品巡检',
  strategy: '策略与排期',
  content_creation: '内容创作',
  publish_gate: '发布/外部动作人工确认',
  data_review: '数据采集与复盘',
  custom: '通用任务',
};

const inFlightAdvanceByCycle = new Set<string>();

function presetForOwnerRole(ownerRoleKey: string): string {
  if (ownerRoleKey in ROLE_PRESET_ID) {
    return ROLE_PRESET_ID[ownerRoleKey as AiRoleKey];
  }
  return COORDINATOR_PRESET_ID;
}

async function fetchLiveFeed(
  dsh: OperatingHubDshRunner,
  enterpriseId: string,
  dshSessionId: string,
): Promise<OperatingSessionLiveFeed> {
  if (typeof dsh.getSessionActivityFeed === 'function') {
    return dsh.getSessionActivityFeed(enterpriseId, dshSessionId);
  }
  const summary = await dsh.getSessionLatestTurnSummary(enterpriseId, dshSessionId);
  return {
    sessionId: dshSessionId,
    running: !summary.turnEnded,
    turnEnded: summary.turnEnded,
    steps: summary.lastAssistantText
      ? [{ seq: 1, kind: 'message', label: '输出阶段结论', detail: summary.lastAssistantText.slice(0, 140), status: 'done' }]
      : [],
    lastAssistantText: summary.lastAssistantText,
    rawEventCount: summary.eventCount,
  };
}

export async function resolveEnterpriseChatModelSelection(
  db: AppDatabase,
  enterpriseId: string,
): Promise<{ provider: string; model: string; reasoningEffort?: string } | null> {
  const [allEnabled, savedRows] = await Promise.all([
    loadCompanyEnabledModels(db, enterpriseId),
    db
      .select()
      .from(enterpriseModelDefaults)
      .where(eq(enterpriseModelDefaults.enterpriseId, enterpriseId)),
  ]);
  const models = allEnabled
    .map((item) => {
      const capabilities = deriveModelCapabilities({
        vendor: item.vendor,
        model: item.defaultModel,
        purposeScope: item.purposeScope,
        reasoningMode: item.reasoningMode,
      });
      const profile = getModelReasoningProfile(item.vendor, item.defaultModel, item.reasoningMode);
      return {
        id: item.id,
        scope: item.scope as ModelProviderScope,
        vendor: item.vendor,
        defaultModel: item.defaultModel,
        providerRoute: dshProviderRouteFor(item.providerKind, item.vendor),
        isDefault: item.isDefault,
        reasoningEfforts: profile.efforts ? Object.keys(profile.efforts) : [],
        capabilities,
      };
    })
    .filter((m) => !m.capabilities.mediaOnly);

  if (models.length === 0) return null;

  const savedRow = savedRows[0];
  const saved: SavedModelDefaults | undefined = savedRow
    ? {
        mode: normalizeModelDefaultMode(savedRow.mode),
        version: savedRow.version,
        choices: {
          chat: savedRow.chatProviderId,
          reasoning: savedRow.reasoningProviderId,
          vision: savedRow.visionProviderId,
          image: savedRow.imageProviderId,
          video: savedRow.videoProviderId,
          audio: savedRow.audioProviderId,
        },
      }
    : undefined;

  const computed = computeModelDefaults(
    models.map((m) => ({
      id: m.id,
      scope: m.scope,
      enabled: true,
      isDefault: m.isDefault,
      isImageDefault: false,
      isVideoDefault: false,
      isAudioDefault: false,
      capabilities: m.capabilities,
    })),
    saved,
  );
  const chosenId = computed.effective.chat;
  const chosen = chosenId ? models.find((m) => m.id === chosenId) : models[0];
  if (!chosen) return null;

  return {
    provider: chosen.providerRoute,
    model: chosen.defaultModel,
  };
}

function buildCyclePlanningPrompt(input: {
  goalId: string;
  goalTitle: string;
  cycleId: string;
  cycleNo: number;
  planVersion: number;
  rolling?: boolean;
}): string {
  const rollingBlock = input.rolling
    ? [
        '',
        '【滚动并行排期专属要求（REQ-070）】',
        '- 本轮为「滚动提前开启的新批次」，上一轮已发布稿件目前仍在 7 天数据观察期内并行观察。',
        '- 调用 company_get_operating_goal_context 后，务必仔细阅读 `recentCyclesDigest`（上一轮已发选题清单）与 `topSyncedContents`（截至当前的早期真实数据信号）。',
        '- **严禁与上一轮已发选题撞车**；若已有早期真实反馈则吸收做差异化延伸，若暂无新同步数据则诚实注明。',
        '- 先并行安排调研/核验节点，并设置 **strategy（选题与策略）** 节点在定稿后暂停等老板拍板。',
      ]
    : [];

  return [
    `你现在是本公司的「白盒自主经营总控」。老板已启动以下经营目标的第 ${input.cycleNo} 轮自主规划：`,
    `- goalId: ${input.goalId}`,
    `- cycleId: ${input.cycleId}`,
    `- expectedPlanVersion: ${input.planVersion}`,
    `- 目标名称: ${input.goalTitle}`,
    ...rollingBlock,
    '',
    '请严格按以下步骤执行：',
    `1. 先调用 company_get_operating_goal_context(goalId="${input.goalId}") 读取目标详情、长期原则、剩余预算、真实渠道同步数据、近期作品、产品档案、老板选题池待采纳灵感（queuedBacklogItems）与可选参考范例（playbookExamples）。`,
    '2. 根据真实数据现状与目标，优先围绕高优待采纳选题，自主设计 3～8 个（最多 10 个）白盒执行节点。每类节点从 standard enum 中选择：research / product_inspect / strategy / content_creation / publish_gate / data_review / custom。',
    '3. 若涉及对外发布，必须安排一个 nodeKind="publish_gate" 的人工确认闸门节点（绝不得跳过或自动发布）。',
    '4. 立即调用 company_propose_cycle_plan 提交本轮节点计划（传入准确的 goalId、cycleId、expectedPlanVersion、summary、reason 与 nodes）。系统会自动连续推进前置调研直到需要老板拍板的卡点。',
    '5. 严禁编造不存在的渠道数据、粉丝数或转化率；完成提交后，用简洁人话向老板汇报本轮规划的节点顺序与理由。',
  ].join('\n');
}

function buildNodeExecutionPrompt(input: {
  goalId: string;
  goalTitle: string;
  objective: string;
  controlMode: string;
  principles: string[];
  cycleNo: number;
  node: OperatingNodeRecord;
  upstreamNodes: Array<{ title: string; nodeKind: string; outputSummary: string }>;
}): string {
  const upstreamBlock =
    input.upstreamNodes.length > 0
      ? input.upstreamNodes
          .map(
            (n, i) =>
              `  ${i + 1}. [${NODE_KIND_LABELS[n.nodeKind] ?? n.nodeKind}] ${n.title}：${n.outputSummary || '（已完成）'}`,
          )
          .join('\n')
      : '  （无前置节点）';

  const principlesBlock =
    input.principles.length > 0
      ? input.principles.map((p, i) => `  ${i + 1}. ${p}`).join('\n')
      : '  （暂无额外长期原则）';

  const contentCreationExtra =
    input.node.nodeKind === 'content_creation'
      ? [
          '',
          '内容创作节点专属要求（autoRunAll 一次产出完整可审校草稿）：',
          '- 内部仍必须严格按「① 创建活动并定稿文案 → ② 调用 company_save_visual_storyboard(confirmedByUser=true) → ③ 调用 company_design_cards 渲染配图并 read_image 自检」顺序完成整套图文草稿。',
          '- 本节点调用 company_create_campaign_draft 时请显式传入 autoRunAll: true，直接交付老板可原地预览审校的完整成品套图。',
          '- 完成后必须在 artifactRefs 中准确回填 { kind: "campaign", id: campaignId, title: 活动标题 }，以便作战室右侧直接显示图文画廊！',
        ]
      : [];

  const dataReviewExtra =
    input.node.nodeKind === 'data_review'
      ? [
          '',
          '活体数据复盘节点专属要求（严禁前提未就绪就草率完结！）：',
          '- 先核查本轮新产出的稿件是否已全部发布并回填真实 publishedUrl，以及是否已满观察期（默认 7 天）且具备真实同步数据。',
          '- **若尚未发布/未回填链接**：必须调用 company_put_node_into_watch(nodeId, watchType="await_publish_url", waitingReason=..., campaignIds=...) 转入持续观察态，等待老板发布回填，严禁直接标记 completed 结束本轮！',
          '- **若已发布但未满观察期**：必须调用 company_put_node_into_watch(nodeId, watchType="await_observation_window", waitingReason=..., observationDays=7, campaignIds=...) 转入等待观察态，系统将在 T+1/T+3/T+7 自动巡检唤醒你。',
          '- 仅当观察期数据真实就绪时，才输出完整复盘报告并调用 company_update_operating_node_result(status="completed")。',
        ]
      : [];

  const qaFeedback = (input.node.inputContextJson ?? {}).qaRevisionFeedback as
    | { roundNo?: number; score?: number; findings?: string[]; revisionInstructions?: string }
    | undefined;
  const qaFeedbackBlock = qaFeedback
    ? [
        '',
        `【A09 独立审查打回返工（第 ${qaFeedback.roundNo ?? 1} 次，上次得分 ${qaFeedback.score ?? '-'} 分）】`,
        `修改要求：${qaFeedback.revisionInstructions || '请按审查问题逐项修正后重新提交。'}`,
        ...(Array.isArray(qaFeedback.findings) && qaFeedback.findings.length > 0
          ? ['发现问题：', ...qaFeedback.findings.map((f, i) => `  ${i + 1}. ${f}`)]
          : []),
      ]
    : [];

  return [
    `你正在执行经营目标「${input.goalTitle}」（第 ${input.cycleNo} 轮）中的单个白盒节点：`,
    `- nodeId: ${input.node.id}`,
    `- nodeKind: ${input.node.nodeKind}（${NODE_KIND_LABELS[input.node.nodeKind] ?? input.node.nodeKind}）`,
    `- 节点标题: ${input.node.title}`,
    `- 节点说明: ${input.node.description || '按目标与上游依据完成本节点工作'}`,
    `- 总体目标: ${input.objective}`,
    `- 管控模式: ${input.controlMode === 'checkpoint' ? '关键节点卡点模式（strategy 完成后会等待老板确认）' : '异步自跑模式'}`,
    '',
    '必须遵守的长期原则：',
    principlesBlock,
    '',
    '上游已完成节点产出：',
    upstreamBlock,
    ...qaFeedbackBlock,
    ...contentCreationExtra,
    ...dataReviewExtra,
    '',
    '执行约束与工具要求：',
    `1. 先调用 company_get_operating_goal_context(goalId="${input.goalId}") 获取最新真实数据与剩余预算。`,
    '2. 充分利用现有平台 MCP 工具真实产出（调研用 company_web_search/company_fetch_webpage，产品巡检用 company_explore_product，严禁编造数据）。',
    '3. 安全红线：严禁自动对外发布任何内容；若本节点产生推广活动/资料/报告，请在 artifactRefs 中如实回填引用。',
    `4. 完成后**必须**调用 company_update_operating_node_result(nodeId="${input.node.id}", status="completed", outputSummary=..., outputMetrics=..., artifactRefs=...) 回写面向老板的人话摘要与关键指标（策略/创作/复盘节点将自动送交 A09 独立审查与 A01 总经理汇总）。`,
  ].join('\n');
}

export async function launchCyclePlanning(
  deps: { db: AppDatabase; dsh: OperatingHubDshRunner },
  input: {
    enterpriseId: string;
    goalId: string;
    userId: string;
    forceNew?: boolean;
    rolling?: boolean;
    parentCycleId?: string | null;
    dispatchAi?: boolean;
  },
): Promise<{
  cycle: OperatingCycleRecord;
  created: boolean;
  dshSessionId: string;
  threadId: string;
  dispatched: boolean;
}> {
  const { goal, cycle, created } = await startOperatingCycle(
    deps.db,
    input.enterpriseId,
    input.goalId,
    input.userId,
    {
      forceNew: input.forceNew,
      rolling: input.rolling,
      parentCycleId: input.parentCycleId,
    },
  );

  const dshSessionId = `ophub-plan-${randomUUID()}`;
  const [binding] = await deps.db
    .insert(dshChatSessionBindings)
    .values({
      enterpriseId: input.enterpriseId,
      roomId: null,
      roomKind: 'operating_hub',
      roleKey: 'coordinator',
      ownerUserId: input.userId,
      lastActorUserId: input.userId,
      dshSessionId,
      status: 'active',
      title: `[经营规划] ${goal.title.slice(0, 60)} · 第${cycle.cycleNo}轮`,
      visibility: 'team',
    })
    .returning();

  const threadId = binding!.id;
  // Preserve prior planning session IDs on repeated planning so goal deletion cleans every binding.
  const prevSnap = (cycle.metricsSnapshotJson ?? {}) as Record<string, unknown>;
  const existingPlanningSid = (prevSnap.planningSession as { dshSessionId?: string } | undefined)?.dshSessionId;
  const existingPrevPlanSids = Array.isArray(prevSnap.previousPlanningSessionIds)
    ? prevSnap.previousPlanningSessionIds.filter(
        (v): v is string => typeof v === 'string' && v.trim().length > 0,
      )
    : [];
  const nextPrevPlanSids = existingPlanningSid
    ? [...new Set([...existingPrevPlanSids, existingPlanningSid])]
    : existingPrevPlanSids;

  await updateCycleMetricsSnapshot(deps.db, input.enterpriseId, cycle.id, {
    ...(nextPrevPlanSids.length > 0 ? { previousPlanningSessionIds: nextPrevPlanSids } : {}),
    planningSession: {
      dshSessionId,
      threadId,
      startedAt: new Date().toISOString(),
    },
  });

  let dispatched = false;
  if (input.dispatchAi !== false) {
    const modelSelection = await resolveEnterpriseChatModelSelection(deps.db, input.enterpriseId);
    const prompt = buildCyclePlanningPrompt({
      goalId: goal.id,
      goalTitle: goal.title,
      cycleId: cycle.id,
      cycleNo: cycle.cycleNo,
      planVersion: cycle.planVersion,
      rolling: input.rolling,
    });
    await deps.dsh.createAndPromptSession(input.enterpriseId, {
      sessionId: dshSessionId,
      agentPreset: COORDINATOR_PRESET_ID,
      prompt,
      modelSelection,
    });
    dispatched = true;
  }

  return { cycle, created, dshSessionId, threadId, dispatched };
}

export async function launchOperatingNodeExecution(
  deps: { db: AppDatabase; dsh: OperatingHubDshRunner },
  input: {
    enterpriseId: string;
    nodeId: string;
    userId: string;
    dispatchAi?: boolean;
  },
): Promise<{
  node: OperatingNodeRecord;
  awaitingHuman: boolean;
  dshSessionId: string | null;
  threadId: string | null;
  dispatched: boolean;
}> {
  const [existingNode] = await deps.db
    .select()
    .from(operatingNodes)
    .where(and(eq(operatingNodes.id, input.nodeId), eq(operatingNodes.enterpriseId, input.enterpriseId)));
  if (!existingNode) {
    throw new DomainError('NOT_FOUND', '未找到对应的经营节点', { operation: 'operating_hub.node.run' });
  }
  const [existingGoal] = await deps.db
    .select()
    .from(operatingGoals)
    .where(and(eq(operatingGoals.id, existingNode.goalId), eq(operatingGoals.enterpriseId, input.enterpriseId)));
  const [existingCycle] = await deps.db
    .select()
    .from(operatingCycles)
    .where(and(eq(operatingCycles.id, existingNode.cycleId), eq(operatingCycles.enterpriseId, input.enterpriseId)));
  if (!existingGoal || !existingCycle) {
    throw new DomainError('NOT_FOUND', '关联经营目标或轮次不存在', { operation: 'operating_hub.node.run' });
  }

  await assertOperatingHubGuards(deps.db, input.enterpriseId, existingGoal, input.userId);
  const siblings = await deps.db
    .select()
    .from(operatingNodes)
    .where(and(eq(operatingNodes.cycleId, existingCycle.id), eq(operatingNodes.enterpriseId, input.enterpriseId)));
  assertNodeDependenciesSatisfied(siblings, existingNode);

  if (existingNode.nodeKind === 'publish_gate') {
    const res = await markOperatingNodeRunning(deps.db, input.enterpriseId, input.nodeId, null, null);
    return {
      node: res.node,
      awaitingHuman: true,
      dshSessionId: null,
      threadId: null,
      dispatched: false,
    };
  }

  const dshSessionId = `ophub-node-${randomUUID()}`;
  const [binding] = await deps.db
    .insert(dshChatSessionBindings)
    .values({
      enterpriseId: input.enterpriseId,
      roomId: null,
      roomKind: 'operating_hub',
      roleKey: existingNode.ownerRoleKey in ROLE_PRESET_ID ? existingNode.ownerRoleKey : 'coordinator',
      ownerUserId: input.userId,
      lastActorUserId: input.userId,
      dshSessionId,
      status: 'active',
      title: `[节点执行] ${existingNode.title.slice(0, 60)}`,
      visibility: 'team',
    })
    .returning();
  const threadId = binding!.id;

  const marked = await markOperatingNodeRunning(
    deps.db,
    input.enterpriseId,
    input.nodeId,
    dshSessionId,
    threadId,
  );

  let dispatched = false;
  if (input.dispatchAi !== false) {
    const depKeys = new Set(existingNode.dependsOnJson ?? []);
    const upstreamNodes = siblings
      .filter((n) => depKeys.has(n.nodeKey))
      .map((n) => ({
        title: n.title,
        nodeKind: n.nodeKind,
        outputSummary: n.outputSummary,
      }));
    const modelSelection = await resolveEnterpriseChatModelSelection(deps.db, input.enterpriseId);
    const prompt = buildNodeExecutionPrompt({
      goalId: existingGoal.id,
      goalTitle: existingGoal.title,
      objective: existingGoal.objective,
      controlMode: existingGoal.controlMode,
      principles: existingGoal.principlesJson ?? [],
      cycleNo: existingCycle.cycleNo,
      node: marked.node,
      upstreamNodes,
    });
    await deps.dsh.createAndPromptSession(input.enterpriseId, {
      sessionId: dshSessionId,
      agentPreset: presetForOwnerRole(existingNode.ownerRoleKey),
      prompt,
      modelSelection,
    });
    dispatched = true;
  }

  return {
    node: marked.node,
    awaitingHuman: false,
    dshSessionId,
    threadId,
    dispatched,
  };
}

export const MAX_PARALLEL_NODES_PER_CYCLE = 3;

/**
 * REQ-066 / REQ-068 Auto-Pilot orchestrator:
 * Advances a cycle continuously and dispatches ready dependency-free DAG branches
 * in parallel (up to MAX_PARALLEL_NODES_PER_CYCLE), stopping at human checkpoints,
 * publish gates, errors, emergency stops, or exhausted budget.
 */
export async function advanceOperatingCycleAutoPilot(
  deps: { db: AppDatabase; dsh: OperatingHubDshRunner },
  input: {
    enterpriseId: string;
    goalId: string;
    cycleId: string;
    userId: string;
  },
): Promise<{
  action: 'started' | 'gated' | 'waiting' | 'idle' | 'blocked';
  nodeId?: string;
  startedNodeIds?: string[];
  reason?: string;
}> {
  const lockKey = `${input.enterpriseId}:${input.cycleId}`;
  if (inFlightAdvanceByCycle.has(lockKey)) {
    return { action: 'waiting', reason: '正在推进中，跳过并发重入' };
  }
  inFlightAdvanceByCycle.add(lockKey);
  try {
    const [goal] = await deps.db
      .select()
      .from(operatingGoals)
      .where(and(eq(operatingGoals.id, input.goalId), eq(operatingGoals.enterpriseId, input.enterpriseId)));
    if (!goal) return { action: 'blocked', reason: '经营目标不存在' };

    try {
      await assertOperatingHubGuards(deps.db, input.enterpriseId, goal, input.userId);
    } catch (err) {
      return { action: 'blocked', reason: err instanceof Error ? err.message : String(err) };
    }

    const cycleNodes = await deps.db
      .select()
      .from(operatingNodes)
      .where(and(eq(operatingNodes.cycleId, input.cycleId), eq(operatingNodes.enterpriseId, input.enterpriseId)))
      .orderBy(asc(operatingNodes.sortOrder), asc(operatingNodes.createdAt));

    if (cycleNodes.length === 0) {
      return { action: 'idle', reason: '本轮尚无节点' };
    }
    if (cycleNodes.some((n) => n.status === 'awaiting_human')) {
      return { action: 'waiting', reason: '存在待人工确认节点' };
    }

    const runningCount = cycleNodes.filter((n) => n.status === 'running').length;
    const nodeByKey = new Map(cycleNodes.map((n) => [n.nodeKey, n]));
    const readyNodes = cycleNodes.filter((n) => {
      if (n.status !== 'pending' && n.status !== 'needs_revision') return false;
      return (n.dependsOnJson ?? []).every((depKey) => {
        const dep = nodeByKey.get(depKey);
        return dep && (dep.status === 'completed' || dep.status === 'skipped');
      });
    });

    if (readyNodes.length === 0) {
      if (runningCount > 0) {
        return { action: 'waiting', reason: '并行节点正在执行中' };
      }
      return { action: 'idle', reason: '无可执行节点（可能全部完成或存在失败节点）' };
    }

    const hasStrategyNode = cycleNodes.some((n) => n.nodeKind === 'strategy');
    const isHumanGateNode = (
      candidate: (typeof cycleNodes)[number],
    ): 'publish_gate' | 'checkpoint_before_content' | 'step_approval' | null => {
      if (candidate.nodeKind === 'publish_gate') return 'publish_gate';
      const alreadyConfirmed = Boolean((candidate.outputMetricsJson ?? {}).humanDecision);
      if (goal.controlMode === 'step_approval' && !alreadyConfirmed) {
        return 'step_approval';
      }
      if (
        !hasStrategyNode &&
        goal.controlMode === 'checkpoint' &&
        candidate.nodeKind === 'content_creation' &&
        !alreadyConfirmed
      ) {
        return 'checkpoint_before_content';
      }
      return null;
    };

    const autoExecutableNodes = readyNodes.filter((n) => isHumanGateNode(n) === null);
    const availableSlots = MAX_PARALLEL_NODES_PER_CYCLE - runningCount;

    if (autoExecutableNodes.length > 0 && availableSlots > 0) {
      const batch = autoExecutableNodes.slice(0, availableSlots);
      const startedNodeIds: string[] = [];
      let gatedNodeId: string | undefined;

      for (const candidate of batch) {
        try {
          const launched = await launchOperatingNodeExecution(deps, {
            enterpriseId: input.enterpriseId,
            nodeId: candidate.id,
            userId: input.userId,
            dispatchAi: true,
          });
          if (launched.awaitingHuman) {
            gatedNodeId = candidate.id;
            break;
          }
          startedNodeIds.push(candidate.id);
        } catch (err) {
          if (startedNodeIds.length === 0) {
            return {
              action: 'blocked',
              nodeId: candidate.id,
              reason: err instanceof Error ? err.message : String(err),
            };
          }
          break;
        }
      }

      if (startedNodeIds.length > 0) {
        return {
          action: 'started',
          nodeId: startedNodeIds[0],
          startedNodeIds,
        };
      }
      if (gatedNodeId) {
        return { action: 'gated', nodeId: gatedNodeId };
      }
    }

    if (runningCount === 0 && readyNodes[0]) {
      const gateReason = isHumanGateNode(readyNodes[0]);
      if (gateReason) {
        const message =
          gateReason === 'publish_gate'
            ? readyNodes[0].outputSummary || '已进入 L3 发布确认闸门，请核对成品后人工发布并确认放行。'
            : gateReason === 'step_approval'
              ? readyNodes[0].outputSummary || '当前为每步确认模式，请先确认本步安排后再放行执行。'
              : readyNodes[0].outputSummary || '本轮未包含策略节点，请先确认方向后再自动生成内容草稿。';
        await deps.db
          .update(operatingNodes)
          .set({
            status: 'awaiting_human',
            outputSummary: message,
            updatedAt: new Date(),
          })
          .where(eq(operatingNodes.id, readyNodes[0].id));
        return { action: 'gated', nodeId: readyNodes[0].id, reason: gateReason };
      }
    }

    return { action: 'waiting', reason: '并发槽位已满或等待前置执行完毕' };
  } finally {
    inFlightAdvanceByCycle.delete(lockKey);
  }
}

const QA_STALL_ESCALATION_NOTICE =
  'A09 独立审查会话已结束但未提交正式裁决（可能受权限或模型异常中断），已自动升级待老板拍板。可点击「重新发起 A09 审查」或直接放行继续。';

export function resolveActiveQaSessionId(
  inputContextJson: Record<string, unknown> | null | undefined,
): string | null {
  if (!inputContextJson || typeof inputContextJson !== 'object') return null;
  if (
    typeof inputContextJson.activeQaSessionId === 'string' &&
    inputContextJson.activeQaSessionId.trim()
  ) {
    return inputContextJson.activeQaSessionId.trim();
  }
  const prev = inputContextJson.previousDshSessionIds;
  if (Array.isArray(prev)) {
    for (let i = prev.length - 1; i >= 0; i -= 1) {
      const sid = prev[i];
      if (typeof sid === 'string' && sid.startsWith('ophub-qa-')) {
        return sid;
      }
    }
  }
  return null;
}

export async function syncOperatingNodeFromDsh(
  deps: { db: AppDatabase; dsh: OperatingHubDshRunner; chatEvents?: ChatEventBus },
  input: { enterpriseId: string; nodeId: string; userId: string },
): Promise<{
  synced: boolean;
  node: OperatingNodeRecord;
  turnEnded?: boolean;
  liveFeed?: OperatingSessionLiveFeed | null;
  qaLiveFeed?: OperatingSessionLiveFeed | null;
}> {
  const [existing] = await deps.db
    .select()
    .from(operatingNodes)
    .where(and(eq(operatingNodes.id, input.nodeId), eq(operatingNodes.enterpriseId, input.enterpriseId)));
  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应的经营节点', { operation: 'operating_hub.node.sync' });
  }
  const detail = await getOperatingGoalContext(deps.db, input.enterpriseId, existing.goalId);
  const currentNode = detail.cycleNodes.find((n) => n.id === input.nodeId)!;
  const qaSessionId = resolveActiveQaSessionId(existing.inputContextJson);

  let liveFeed: OperatingSessionLiveFeed | null = null;
  if (existing.dshSessionId) {
    try {
      liveFeed = await fetchLiveFeed(deps.dsh, input.enterpriseId, existing.dshSessionId);
    } catch (err) {
      if (existing.status === 'running' && existing.qaStatus !== 'pending') throw err;
    }
  }

  let qaLiveFeed: OperatingSessionLiveFeed | null = null;
  if (qaSessionId && existing.qaStatus === 'pending') {
    try {
      qaLiveFeed = await fetchLiveFeed(deps.dsh, input.enterpriseId, qaSessionId);
    } catch {
      qaLiveFeed = null;
    }
  }

  if (existing.status !== 'running') {
    return {
      synced: false,
      node: currentNode,
      turnEnded: liveFeed?.turnEnded,
      liveFeed,
      qaLiveFeed,
    };
  }

  // Never let polling treat the author session's turn end as completion while A09 QA is still pending.
  // However, if the A09 session itself ended without calling company_submit_node_qa_review, escalate cleanly.
  if (existing.qaStatus === 'pending') {
    if (qaLiveFeed?.turnEnded) {
      const [latest] = await deps.db
        .select()
        .from(operatingNodes)
        .where(and(eq(operatingNodes.id, input.nodeId), eq(operatingNodes.enterpriseId, input.enterpriseId)));
      if (latest && latest.status === 'running' && latest.qaStatus === 'pending') {
        const nextSummary = latest.outputSummary?.includes(QA_STALL_ESCALATION_NOTICE)
          ? latest.outputSummary
          : [latest.outputSummary?.trim(), `【系统自动升级】${QA_STALL_ESCALATION_NOTICE}`]
              .filter(Boolean)
              .join('\n\n');
        await deps.db
          .update(operatingNodes)
          .set({
            status: 'awaiting_human',
            qaStatus: 'escalated',
            outputSummary: nextSummary,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(operatingNodes.id, input.nodeId),
              eq(operatingNodes.enterpriseId, input.enterpriseId),
              eq(operatingNodes.status, 'running'),
              eq(operatingNodes.qaStatus, 'pending'),
            ),
          );
        publishOperatingHubEvent(deps.chatEvents, input.enterpriseId, {
          goalId: existing.goalId,
          cycleId: existing.cycleId,
          nodeId: existing.id,
          reason: 'qa_escalated',
        });
        const refreshed = await getOperatingGoalContext(deps.db, input.enterpriseId, existing.goalId);
        const recoveredNode = refreshed.cycleNodes.find((n) => n.id === input.nodeId) ?? currentNode;
        return { synced: true, node: recoveredNode, turnEnded: true, liveFeed, qaLiveFeed };
      }
    }
    return { synced: false, node: currentNode, turnEnded: false, liveFeed, qaLiveFeed };
  }

  if (!existing.dshSessionId) {
    return { synced: false, node: currentNode, liveFeed: null, qaLiveFeed };
  }

  if (!liveFeed?.turnEnded) {
    return { synced: false, node: currentNode, turnEnded: false, liveFeed, qaLiveFeed };
  }

  const updated = await updateOperatingNodeResult(
    deps.db,
    input.enterpriseId,
    input.userId,
    {
      nodeId: existing.id,
      status: 'completed',
      outputSummary:
        existing.outputSummary ||
        liveFeed.lastAssistantText.slice(0, 3800) ||
        'AI 会话已完成本轮执行。',
    },
    { callerIsAi: true },
  );

  // Seamlessly continue Auto-Pilot if this node didn't pause at a checkpoint or budget fuse.
  if (!updated.gateEnforced && !updated.budgetFuseTripped && updated.node.status === 'completed') {
    setImmediate(() => {
      void advanceOperatingCycleAutoPilot(deps, {
        enterpriseId: input.enterpriseId,
        goalId: existing.goalId,
        cycleId: existing.cycleId,
        userId: input.userId,
      }).catch(() => undefined);
    });
  }

  return { synced: true, node: updated.node, turnEnded: true, liveFeed, qaLiveFeed };
}

export async function getCyclePlanningLiveState(
  deps: { db: AppDatabase; dsh: OperatingHubDshRunner },
  input: { enterpriseId: string; cycleId: string },
): Promise<{ cycleId: string; liveFeed: OperatingSessionLiveFeed | null }> {
  const [cycle] = await deps.db
    .select()
    .from(operatingCycles)
    .where(and(eq(operatingCycles.id, input.cycleId), eq(operatingCycles.enterpriseId, input.enterpriseId)));
  if (!cycle) {
    throw new DomainError('NOT_FOUND', '未找到对应的经营轮次', {
      operation: 'operating_hub.cycle.live',
    });
  }
  const planningSession = (cycle.metricsSnapshotJson ?? {}).planningSession as
    | { dshSessionId?: string }
    | undefined;
  const sid = planningSession?.dshSessionId;
  if (!sid) return { cycleId: cycle.id, liveFeed: null };
  try {
    const liveFeed = await fetchLiveFeed(deps.dsh, input.enterpriseId, sid);
    return { cycleId: cycle.id, liveFeed };
  } catch {
    return { cycleId: cycle.id, liveFeed: null };
  }
}

export async function getOperatingNodeLiveState(
  deps: { db: AppDatabase; dsh: OperatingHubDshRunner; chatEvents?: ChatEventBus },
  input: { enterpriseId: string; nodeId: string; userId: string },
): Promise<{
  node: OperatingNodeRecord;
  synced: boolean;
  liveFeed: OperatingSessionLiveFeed | null;
  qaLiveFeed: OperatingSessionLiveFeed | null;
  hydratedArtifacts: OperatingHydratedArtifact[];
}> {
  let node: OperatingNodeRecord;
  let synced = false;
  let liveFeed: OperatingSessionLiveFeed | null = null;
  let qaLiveFeed: OperatingSessionLiveFeed | null = null;
  try {
    const res = await syncOperatingNodeFromDsh(deps, input);
    node = res.node;
    synced = res.synced;
    liveFeed = res.liveFeed ?? null;
    qaLiveFeed = res.qaLiveFeed ?? null;
  } catch {
    const [row] = await deps.db
      .select()
      .from(operatingNodes)
      .where(and(eq(operatingNodes.id, input.nodeId), eq(operatingNodes.enterpriseId, input.enterpriseId)));
    if (!row) {
      throw new DomainError('NOT_FOUND', '未找到对应的经营节点', {
        operation: 'operating_hub.node.live',
      });
    }
    const detail = await getOperatingGoalContext(deps.db, input.enterpriseId, row.goalId);
    node = detail.cycleNodes.find((n) => n.id === input.nodeId)!;
  }

  if (!qaLiveFeed) {
    const qaSessionId = resolveActiveQaSessionId(node.inputContextJson);
    if (qaSessionId) {
      try {
        qaLiveFeed = await fetchLiveFeed(deps.dsh, input.enterpriseId, qaSessionId);
      } catch {
        qaLiveFeed = null;
      }
    }
  }

  const hydratedArtifacts = await hydrateOperatingNodeArtifacts(deps.db, input.enterpriseId, input.nodeId);
  return { node, synced, liveFeed, qaLiveFeed, hydratedArtifacts };
}

function buildAnnotationReplanPrompt(input: {
  goalId: string;
  goalTitle: string;
  cycleId: string;
  cycleNo: number;
  planVersion: number;
  annotationId: string;
  stance: string;
  content: string;
  targetNodeTitle?: string | null;
  targetNodeKey?: string | null;
}): string {
  return [
    `老板刚对经营目标「${input.goalTitle}」（第 ${input.cycleNo} 轮）提交了一条**纠偏批注**，请立即评估路线偏差并修订计划：`,
    `- goalId: ${input.goalId}`,
    `- cycleId: ${input.cycleId}`,
    `- expectedPlanVersion: ${input.planVersion}`,
    `- annotationId: ${input.annotationId}`,
    `- 批注作用对象: ${input.targetNodeTitle ? `节点「${input.targetNodeTitle}」（nodeKey: ${input.targetNodeKey}）` : '目标全局 / 当前轮次'}`,
    `- 批注态度: ${input.stance}`,
    `- 老板原话: ${input.content}`,
    '',
    '请严格按以下步骤执行：',
    `1. 先调用 company_get_operating_goal_context(goalId="${input.goalId}") 读取当前节点图、已完成成果、长期原则与剩余预算。`,
    '2. 分析当前路线哪里偏离了老板意见，决定需要新增/插入/修改/跳过哪些节点，以及哪些受影响的下游节点需要标为 needs_revision 重跑（markRevisionNodeKeys）。',
    `3. 立即调用 company_apply_annotation_replan 提交结构化「纠偏响应卡」（aiResponse: understoodOpinion / deviationDiagnosis / plannedChangesSummary）、reason 与修订后的节点清单（传入准确的 expectedPlanVersion=${input.planVersion}）。系统将自动重跑受影响节点直至下一卡点。`,
    '4. 严禁绕过 publish_gate 人工确认红线，单轮节点总数保持 ≤10 个；完成后用简洁人话向老板复述路线改了什么。',
  ].join('\n');
}

export async function launchAnnotationReplan(
  deps: { db: AppDatabase; dsh: OperatingHubDshRunner },
  input: {
    enterpriseId: string;
    goalId: string;
    annotationId: string;
    userId: string;
    dispatchAi?: boolean;
  },
) {
  const [annotation] = await deps.db
    .select()
    .from(operatingAnnotations)
    .where(
      and(
        eq(operatingAnnotations.id, input.annotationId),
        eq(operatingAnnotations.goalId, input.goalId),
        eq(operatingAnnotations.enterpriseId, input.enterpriseId),
      ),
    );
  if (!annotation) {
    throw new DomainError('NOT_FOUND', '未找到对应的批注', {
      operation: 'operating_hub.replan.launch',
    });
  }

  const [goal] = await deps.db
    .select()
    .from(operatingGoals)
    .where(and(eq(operatingGoals.id, input.goalId), eq(operatingGoals.enterpriseId, input.enterpriseId)));
  if (!goal) {
    throw new DomainError('NOT_FOUND', '未找到对应的经营目标', {
      operation: 'operating_hub.replan.launch',
    });
  }
  await assertOperatingHubGuards(deps.db, input.enterpriseId, goal, input.userId);

  const cycleId = annotation.cycleId;
  const [cycle] = cycleId
    ? await deps.db
        .select()
        .from(operatingCycles)
        .where(and(eq(operatingCycles.id, cycleId), eq(operatingCycles.enterpriseId, input.enterpriseId)))
    : await deps.db
        .select()
        .from(operatingCycles)
        .where(
          and(
            eq(operatingCycles.goalId, input.goalId),
            eq(operatingCycles.enterpriseId, input.enterpriseId),
            eq(operatingCycles.status, 'active'),
          ),
        )
        .limit(1);

  if (!cycle) {
    throw new DomainError('CONFLICT', '当前目标尚无活跃经营轮次，请先启动本轮规划后再触发纠偏重规划', {
      operation: 'operating_hub.replan.launch',
    });
  }

  const [targetNode] = annotation.nodeId
    ? await deps.db
        .select({ title: operatingNodes.title, nodeKey: operatingNodes.nodeKey })
        .from(operatingNodes)
        .where(eq(operatingNodes.id, annotation.nodeId))
    : [];

  const dshSessionId = `ophub-replan-${randomUUID()}`;
  const [binding] = await deps.db
    .insert(dshChatSessionBindings)
    .values({
      enterpriseId: input.enterpriseId,
      roomId: null,
      roomKind: 'operating_hub',
      roleKey: 'coordinator',
      ownerUserId: input.userId,
      lastActorUserId: input.userId,
      dshSessionId,
      status: 'active',
      title: `[批注纠偏] ${goal.title.slice(0, 50)}`,
      visibility: 'team',
    })
    .returning();
  const threadId = binding!.id;

  const acknowledged = await acknowledgeOperatingAnnotation(deps.db, input.enterpriseId, annotation.id, {
    replanSession: {
      dshSessionId,
      threadId,
      startedAt: new Date().toISOString(),
    },
  });

  let dispatched = false;
  if (input.dispatchAi !== false) {
    const modelSelection = await resolveEnterpriseChatModelSelection(deps.db, input.enterpriseId);
    const prompt = buildAnnotationReplanPrompt({
      goalId: goal.id,
      goalTitle: goal.title,
      cycleId: cycle.id,
      cycleNo: cycle.cycleNo,
      planVersion: cycle.planVersion,
      annotationId: annotation.id,
      stance: annotation.stance,
      content: annotation.content,
      targetNodeTitle: targetNode?.title ?? null,
      targetNodeKey: targetNode?.nodeKey ?? null,
    });
    await deps.dsh.createAndPromptSession(input.enterpriseId, {
      sessionId: dshSessionId,
      agentPreset: COORDINATOR_PRESET_ID,
      prompt,
      modelSelection,
    });
    dispatched = true;
  }

  return { annotation: acknowledged, dshSessionId, threadId, dispatched };
}

/**
 * REQ-069: Dispatches an independent A09 QA review session after a core deliverable
 * node (strategy / content_creation / data_review) submits its draft.
 */
export async function launchNodeQaReview(
  deps: { db: AppDatabase; dsh: OperatingHubDshRunner; chatEvents?: ChatEventBus },
  input: {
    enterpriseId: string;
    nodeId: string;
    userId: string;
    draftSummary?: string;
    dispatchAi?: boolean;
  },
): Promise<{ node: OperatingNodeRecord; dshSessionId: string; dispatched: boolean }> {
  const marked = await markOperatingNodeQaPending(
    deps.db,
    input.enterpriseId,
    input.nodeId,
    input.draftSummary,
  );
  const dshSessionId = `ophub-qa-${randomUUID()}`;

  await deps.db.insert(dshChatSessionBindings).values({
    enterpriseId: input.enterpriseId,
    roomId: null,
    roomKind: 'operating_hub',
    roleKey: 'role_a09',
    ownerUserId: input.userId,
    lastActorUserId: input.userId,
    dshSessionId,
    status: 'active',
    title: `[独立审查] ${marked.title.slice(0, 56)}`,
    visibility: 'team',
  });

  // Track QA session ID on the node so goal deletion always cleans up hidden bindings.
  const existingPrev = Array.isArray((marked.inputContextJson ?? {}).previousDshSessionIds)
    ? ((marked.inputContextJson as Record<string, unknown>).previousDshSessionIds as unknown[]).filter(
        (v): v is string => typeof v === 'string',
      )
    : [];
  await deps.db
    .update(operatingNodes)
    .set({
      inputContextJson: {
        ...(marked.inputContextJson ?? {}),
        activeQaSessionId: dshSessionId,
        previousDshSessionIds: [...new Set([...existingPrev, dshSessionId])],
      },
      updatedAt: new Date(),
    })
    .where(and(eq(operatingNodes.id, marked.id), eq(operatingNodes.enterpriseId, input.enterpriseId)));

  publishOperatingHubEvent(deps.chatEvents, input.enterpriseId, {
    goalId: marked.goalId,
    cycleId: marked.cycleId,
    nodeId: marked.id,
    reason: 'qa_started',
  });

  let dispatched = false;
  if (input.dispatchAi !== false) {
    const modelSelection = await resolveEnterpriseChatModelSelection(deps.db, input.enterpriseId);
    const prompt = [
      `你现在是本公司的「A09 独立审查官」。请独立审校以下节点初稿（严禁护短）：`,
      `- nodeId: ${marked.id}`,
      `- nodeKind: ${marked.nodeKind}（${NODE_KIND_LABELS[marked.nodeKind] ?? marked.nodeKind}）`,
      `- 节点标题: ${marked.title}`,
      `- 当前第 ${(marked.qaRounds ?? 0) + 1} 次审查（最多打回 2 次，第 2 次仍未通过将自动升级老板仲裁）`,
      '',
      '节点提交的初稿摘要：',
      marked.outputSummary || '（暂无摘要）',
      '',
      '请按以下标准严格核查（可调用 company_get_operating_goal_context 核验真实数据与长期原则）：',
      '1. 是否编造粉丝/曝光/转化数据或夸大产品能力（踩红线直接 hasRedlineViolation=true）？',
      '2. 是否符合本目标长期原则与核心人群痛点？',
      '3. 交付物是否完整、有清晰依据与可执行结论？',
      `4. **必须**调用 company_submit_node_qa_review(nodeId="${marked.id}", score=0..100, hasRedlineViolation=..., findings=[...], revisionInstructions=..., summary=..., gmSummary=...) 提交正式审查裁决。score>=75 且无红线为通过，否则打回原岗重做。`,
    ].join('\n');

    await deps.dsh.createAndPromptSession(input.enterpriseId, {
      sessionId: dshSessionId,
      agentPreset: ROLE_PRESET_ID.role_a09,
      prompt,
      modelSelection,
    });
    dispatched = true;
  }

  return { node: marked, dshSessionId, dispatched };
}

/**
 * REQ-069: Evaluates waiting nodes & auto-continuation goals on events (publish URL
 * backfill, channel sync) or Worker 15-minute patrol timer.
 */
export async function triggerOperatingHubWatchWakeup(
  deps: { db: AppDatabase; dsh: OperatingHubDshRunner; chatEvents?: ChatEventBus },
  opts: {
    enterpriseId?: string;
    goalId?: string;
    trigger: 'publish_url' | 'channel_sync' | 'timer';
  },
): Promise<{
  checkedWatchingNodes: number;
  briefingsCreated: number;
  wakeupsExecuted: number;
}> {
  const evaluated = await evaluateOperatingHubWatches(deps.db, opts);
  let wakeupsExecuted = 0;

  for (const w of evaluated.wakeups) {
    const [goal] = await deps.db
      .select({ createdByUserId: operatingGoals.createdByUserId, title: operatingGoals.title })
      .from(operatingGoals)
      .where(and(eq(operatingGoals.id, w.goalId), eq(operatingGoals.enterpriseId, w.enterpriseId)));
    const actorUserId = goal?.createdByUserId;
    if (!actorUserId) continue;

    try {
      if (w.action === 'advance') {
        await advanceOperatingCycleAutoPilot(deps, {
          enterpriseId: w.enterpriseId,
          goalId: w.goalId,
          cycleId: w.cycleId,
          userId: actorUserId,
        });
        wakeupsExecuted += 1;
      } else if (w.action === 'start_next_cycle') {
        await deps.db
          .update(operatingCycles)
          .set({ status: 'completed', phase: 'completed', endedAt: new Date(), updatedAt: new Date() })
          .where(eq(operatingCycles.id, w.cycleId));
        const started = await launchCyclePlanning(deps, {
          enterpriseId: w.enterpriseId,
          goalId: w.goalId,
          userId: actorUserId,
          forceNew: true,
          parentCycleId: w.cycleId,
          dispatchAi: true,
        });
        await createOperatingCompanyBriefing(deps.db, {
          enterpriseId: w.enterpriseId,
          goalId: w.goalId,
          cycleId: started.cycle.id,
          kind: 'cycle_auto_started',
          authorRoleKey: 'role_a01',
          severity: 'info',
          title: `已自动启动第 ${started.cycle.cycleNo} 轮自主经营`,
          summary: `上一轮正式复盘已完成且预算充足，总控正在依据最新真实数据编排第 ${started.cycle.cycleNo} 轮方案。`,
          dedupeKey: `auto-cycle:${started.cycle.id}`,
          notifyBoss: true,
        });
        wakeupsExecuted += 1;
      } else if (w.action === 'start_rolling_cycle') {
        const started = await launchCyclePlanning(deps, {
          enterpriseId: w.enterpriseId,
          goalId: w.goalId,
          userId: actorUserId,
          forceNew: true,
          rolling: true,
          parentCycleId: w.sourceCycleId ?? w.cycleId,
          dispatchAi: true,
        });
        await createOperatingCompanyBriefing(deps.db, {
          enterpriseId: w.enterpriseId,
          goalId: w.goalId,
          cycleId: started.cycle.id,
          kind: 'cycle_auto_started',
          authorRoleKey: 'role_a01',
          severity: 'info',
          title: `滚动开启第 ${started.cycle.cycleNo} 轮（双轨并行运转）`,
          summary: `上一轮正在观察期中，总控已依据节拍自动启动第 ${started.cycle.cycleNo} 轮调研与核验，将避开已发选题并在策略卡点请你拍板。`,
          dedupeKey: `rolling-cycle:${started.cycle.id}`,
          notifyBoss: true,
        });
        wakeupsExecuted += 1;
      }
      publishOperatingHubEvent(deps.chatEvents, w.enterpriseId, {
        goalId: w.goalId,
        cycleId: w.cycleId,
        nodeId: w.nodeId ?? null,
        reason: w.action,
      });
    } catch {
      // Keep patrol loop resilient across goals
    }
  }

  if (evaluated.briefingsCreated > 0 && opts.enterpriseId) {
    publishOperatingHubEvent(deps.chatEvents, opts.enterpriseId, {
      goalId: opts.goalId ?? null,
      reason: `watch_${opts.trigger}`,
    });
  }

  return {
    checkedWatchingNodes: evaluated.checkedWatchingNodes,
    briefingsCreated: evaluated.briefingsCreated,
    wakeupsExecuted,
  };
}
