import {
  DomainError,
  createGoalInterventionSchema,
  resolveResourceConflictSchema,
  verifyExternalReceiptSchema,
  type GoalInterventionImpactView,
  type OperatingSessionLiveFeed,
} from '@dofwd-company/contracts';
import { operatingCycles, type AppDatabase } from '@dofwd-company/db';
import {
  GOAL_STATUS_ZH,
  assessGoalInterventionImpact,
  executeGoalIntervention,
  getOperatingGoalContext,
  listGoalInterventions,
  resolveResourceConflictWithRecheck,
  syncAndListResourceConflicts,
  verifyExternalReceipt,
} from '@dofwd-company/governance';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { requireEnterpriseMember } from '../plugins/auth.js';
import type { ChatEventBus } from '../services/chat-events.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import {
  advanceOperatingCycleAutoPilot,
  publishOperatingHubEvent,
  type OperatingHubDshRunner,
} from '../services/operating-hub-runner.js';
import type { RedisService } from '../services/redis.js';
import { parseOrThrow } from '../utils/validate.js';

const NODE_STATUS_ZH: Record<string, string> = {
  pending: '待执行',
  running: '执行中',
  watching: '观察中',
  awaiting_human: '待拍板',
  completed: '已完成',
  needs_revision: '待修订',
  failed: '异常',
  skipped: '已跳过',
};

const BTW_INQUIRY_TIMEOUT_MS = 15_000;

function formatChineseSnapshotFallback(input: {
  intent: 'inquiry' | 'suggestion';
  goalTitle: string;
  goalStatus: string;
  controlRevision: number;
  impact: GoalInterventionImpactView;
  runningNames: string[];
  awaitingNames: string[];
  pendingNames: string[];
  reasonNote?: string;
}): string {
  const statusZh = GOAL_STATUS_ZH[input.goalStatus] ?? input.goalStatus;
  const header =
    input.intent === 'suggestion'
      ? '已登记建议（未改变当前目标或控制版本）'
      : `当前实时快照${input.reasonNote ? `（${input.reasonNote}）` : ''}`;
  const lines = [
    `**${header}**`,
    `- 目标：**${input.goalTitle}**（${statusZh} · 控制版本 v${input.controlRevision}）`,
    `- 预算：已消耗 **¥${input.impact.spentRmb.toFixed(2)} / ¥${input.impact.budgetCapRmb.toFixed(2)}**`,
    `- 步骤概况：执行中 ${input.impact.runningNodeCount} 步、待排期 ${input.impact.pendingNodeCount} 步、观察中 ${input.impact.watchingNodeCount} 步、关联外发动作 ${input.impact.publishedActions.length} 项`,
  ];
  if (input.runningNames.length > 0) {
    lines.push(`- 正在执行：${input.runningNames.join('；')}`);
  }
  if (input.awaitingNames.length > 0) {
    lines.push(`- 等待你拍板：${input.awaitingNames.join('；')}`);
  }
  if (input.pendingNames.length > 0) {
    lines.push(`- 接下来待执行：${input.pendingNames.slice(0, 4).join('；')}`);
  }
  return lines.join('\n');
}

async function answerSideChannelBtwInquiry(
  deps: {
    db: AppDatabase;
    dsh?: OperatingHubDshRunner;
    gateway?: Pick<ModelGatewayClient, 'infer'>;
  },
  input: {
    enterpriseId: string;
    goalId: string;
    userId: string;
    intent: 'inquiry' | 'suggestion';
    message: string;
  },
): Promise<string | undefined> {
  const [impact, detail] = await Promise.all([
    assessGoalInterventionImpact(deps.db, input.enterpriseId, input.goalId),
    getOperatingGoalContext(deps.db, input.enterpriseId, input.goalId).catch(() => null),
  ]);
  if (!detail) return undefined;

  const nodes = detail.cycleNodes ?? [];
  const goal = detail.goal;
  const runningNodes = nodes.filter((n) => n.status === 'running');
  const awaitingNodes = nodes.filter((n) => n.status === 'awaiting_human');
  const pendingNodes = nodes.filter((n) => n.status === 'pending' || n.status === 'needs_revision');
  const completedNodes = nodes.filter((n) => n.status === 'completed');

  // If no gateway is wired, return a clean Chinese snapshot immediately (never leak 'active').
  if (!deps.gateway) {
    return formatChineseSnapshotFallback({
      intent: input.intent,
      goalTitle: goal.title,
      goalStatus: goal.status,
      controlRevision: impact.controlRevision,
      impact,
      runningNames: runningNodes.map((n) => n.title),
      awaitingNames: awaitingNodes.map((n) => n.title),
      pendingNames: pendingNodes.map((n) => n.title),
    });
  }

  // Pull read-only live activity feeds for up to 3 currently running nodes.
  const liveSnippets: string[] = [];
  if (deps.dsh?.getSessionActivityFeed && runningNodes.length > 0) {
    const targets = runningNodes.filter((n) => n.dshSessionId).slice(0, 3);
    const feeds = await Promise.all(
      targets.map(async (node) => {
        try {
          const feed = await deps.dsh!.getSessionActivityFeed!(
            input.enterpriseId,
            node.dshSessionId!,
          );
          return { node, feed };
        } catch {
          return { node, feed: null as OperatingSessionLiveFeed | null };
        }
      }),
    );
    for (const { node, feed } of feeds) {
      if (!feed) continue;
      const latestSteps = feed.steps
        .slice(-6)
        .map((s) => `${s.label}${s.detail ? `（${s.detail.slice(0, 60)}）` : ''}`)
        .join(' → ');
      const thinking = feed.latestThinkingText?.slice(0, 300) ?? '';
      const output = feed.lastAssistantText?.slice(0, 320) ?? '';
      liveSnippets.push(
        [
          `【运行中步骤】${node.title}（${node.ownerRoleKey}）`,
          latestSteps ? `  最近动作：${latestSteps}` : '',
          thinking ? `  当前思考：${thinking}` : '',
          output ? `  阶段输出：${output}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      );
    }
  }

  const nodeSummaryLines = nodes.map((n) => {
    const st = NODE_STATUS_ZH[n.status] ?? n.status;
    const out = n.outputSummary ? ` — ${n.outputSummary.replace(/\s+/g, ' ').slice(0, 140)}` : '';
    return `- [${st}] ${n.title}（${n.ownerRoleKey}）${out}`;
  });
  const recentAnns = (detail.openAnnotations ?? [])
    .slice(0, 5)
    .map((a) => `- [${a.stance}] ${a.content.slice(0, 120)}`);

  const prompt = [
    `目标名称：${goal.title}`,
    `目标状态：${GOAL_STATUS_ZH[goal.status] ?? goal.status}（控制版本 v${impact.controlRevision}）`,
    `业务目标：${goal.objective.slice(0, 400)}`,
    `预算使用：¥${impact.spentRmb.toFixed(2)} / ¥${impact.budgetCapRmb.toFixed(2)}`,
    `已完成步骤：${completedNodes.length}，执行中：${runningNodes.length}，待拍板：${awaitingNodes.length}，待执行：${pendingNodes.length}，观察中：${impact.watchingNodeCount}，关联外发动作：${impact.publishedActions.length}，未核实停止回执：${impact.unverifiedReceiptCount}`,
    '',
    '当前轮次步骤状态：',
    ...(nodeSummaryLines.length > 0 ? nodeSummaryLines : ['（本轮尚无已编排步骤）']),
    ...(liveSnippets.length > 0 ? ['', '运行中节点实时动态：', ...liveSnippets] : []),
    ...(recentAnns.length > 0 ? ['', '近期老板批注：', ...recentAnns] : []),
    '',
    input.intent === 'suggestion'
      ? `老板刚提了一条建议（仅登记，未修改当前方案）：${input.message}\n请用简短自然中文回应已收到，并结合当前进度说明这条建议适合何时/如何采纳，绝不假装已经改动了任务。`
      : `老板现在提问（只读旁路询问，不打断任何运行中任务）：${input.message}\n请基于以上真实状态直接回答，说清做到哪一步、查到/卡在什么地方、以及下一步预计何时需要老板拍板。`,
  ].join('\n');

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      deps.gateway.infer({
        enterpriseId: input.enterpriseId,
        userId: input.userId,
        routingPurpose: 'chat',
        requestId: `btw-${input.goalId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        purpose: 'operating_hub_btw_inquiry',
        systemPrompt:
          '你是 AI 公司的只读旁路顾问（类似 /btw）。只根据提供的真实经营快照，用简洁、自然、直击重点的中文回答老板的问题。可以使用简短 Markdown 要点，严禁编造未出现的数字或结果，不要声称已经暂停、修改或重启了任何任务。',
        prompt,
        maxTokens: 700,
        temperature: 0.2,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), BTW_INQUIRY_TIMEOUT_MS);
      }),
    ]);
    const text = response?.request?.responseText?.trim();
    if (text) return text;
  } catch {
    return formatChineseSnapshotFallback({
      intent: input.intent,
      goalTitle: goal.title,
      goalStatus: goal.status,
      controlRevision: impact.controlRevision,
      impact,
      runningNames: runningNodes.map((n) => n.title),
      awaitingNames: awaitingNodes.map((n) => n.title),
      pendingNames: pendingNodes.map((n) => n.title),
      reasonNote: '旁路模型暂未响应，已直出实时快照',
    });
  } finally {
    if (timer) clearTimeout(timer);
  }

  return formatChineseSnapshotFallback({
    intent: input.intent,
    goalTitle: goal.title,
    goalStatus: goal.status,
    controlRevision: impact.controlRevision,
    impact,
    runningNames: runningNodes.map((n) => n.title),
    awaitingNames: awaitingNodes.map((n) => n.title),
    pendingNames: pendingNodes.map((n) => n.title),
    reasonNote: '旁路模型返回为空',
  });
}

export function triggerActiveCyclesAutoPilotAsync(
  deps: { db: AppDatabase; dsh?: OperatingHubDshRunner; chatEvents?: ChatEventBus },
  input: { enterpriseId: string; goalId: string; userId: string; reason: string },
) {
  if (!deps.dsh) return;
  const runner = deps.dsh;
  setImmediate(() => {
    void (async () => {
      const activeCycles = await deps.db
        .select({ id: operatingCycles.id })
        .from(operatingCycles)
        .where(
          and(
            eq(operatingCycles.enterpriseId, input.enterpriseId),
            eq(operatingCycles.goalId, input.goalId),
            eq(operatingCycles.status, 'active'),
          ),
        );
      for (const cycle of activeCycles) {
        await advanceOperatingCycleAutoPilot(
          { db: deps.db, dsh: runner },
          {
            enterpriseId: input.enterpriseId,
            goalId: input.goalId,
            cycleId: cycle.id,
            userId: input.userId,
          },
        ).catch(() => undefined);
      }
      publishOperatingHubEvent(deps.chatEvents, input.enterpriseId, {
        goalId: input.goalId,
        reason: input.reason,
      });
    })().catch(() => undefined);
  });
}

export function registerInterventionRoutes(
  app: FastifyInstance,
  deps: {
    db: AppDatabase;
    redis: RedisService;
    chatEvents: ChatEventBus;
    dsh?: OperatingHubDshRunner;
    gateway?: Pick<ModelGatewayClient, 'infer'>;
  },
) {
  app.get<{ Params: { enterpriseId: string; goalId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/goals/:goalId/intervention-impact',
    async (request, reply) => {
      const { enterpriseId, goalId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId);
      const impact = await assessGoalInterventionImpact(deps.db, enterpriseId, goalId);
      return reply.send({ impact });
    },
  );

  app.get<{ Params: { enterpriseId: string }; Querystring: { goalId?: string } }>(
    '/api/enterprises/:enterpriseId/interventions',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId);
      const goalId = request.query.goalId?.trim() || undefined;
      const result = await listGoalInterventions(deps.db, enterpriseId, goalId);
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; goalId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/goals/:goalId/intervene',
    async (request, reply) => {
      const { enterpriseId, goalId } = request.params;
      const member = await requireEnterpriseMember(request, deps, enterpriseId);
      const params = parseOrThrow(
        createGoalInterventionSchema,
        request.body ?? {},
        'interventions.execute',
      );
      const isControlMutation =
        params.intent === 'pause' ||
        params.intent === 'resume' ||
        params.intent === 'terminate' ||
        params.intent === 'adjust';
      if (isControlMutation && member.role !== 'owner' && member.role !== 'admin') {
        throw new DomainError('FORBIDDEN', '仅企业主或管理员可执行调整、暂停、恢复或终止操作', {
          operation: 'interventions.execute',
        });
      }

      // REQ-077: Read-only /btw side-channel AI inquiry (zero side effects on goal state/revision).
      let customResponseSummary: string | undefined;
      if (params.intent === 'inquiry' || params.intent === 'suggestion') {
        customResponseSummary = await answerSideChannelBtwInquiry(deps, {
          enterpriseId,
          goalId,
          userId: member.user.id,
          intent: params.intent,
          message: params.message,
        });
      }

      const result = await executeGoalIntervention(deps.db, {
        enterpriseId,
        goalId,
        userId: member.user.id,
        params,
        customResponseSummary,
      });

      publishOperatingHubEvent(deps.chatEvents, enterpriseId, {
        goalId,
        reason: `intervention_${params.intent}`,
      });

      // REQ-077: Resume immediately wakes up any active cycle's ready pending/revision steps.
      if (params.intent === 'resume' && result.goalStatus === 'active') {
        triggerActiveCyclesAutoPilotAsync(deps, {
          enterpriseId,
          goalId,
          userId: member.user.id,
          reason: 'resume_autopilot_wakeup',
        });
      }

      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; receiptId: string } }>(
    '/api/enterprises/:enterpriseId/external-receipts/:receiptId/verify',
    async (request, reply) => {
      const { enterpriseId, receiptId } = request.params;
      const member = await requireEnterpriseMember(request, deps, enterpriseId);
      if (member.role !== 'owner' && member.role !== 'admin') {
        throw new DomainError('FORBIDDEN', '仅企业主或管理员可核验外部停止回执', {
          operation: 'external_receipts.verify',
        });
      }
      const params = parseOrThrow(
        verifyExternalReceiptSchema,
        request.body ?? {},
        'external_receipts.verify',
      );
      const result = await verifyExternalReceipt(deps.db, {
        enterpriseId,
        receiptId,
        userId: member.user.id,
        params,
      });
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, {
        goalId: result.receipt.goalId,
        reason: 'external_receipt_verified',
      });
      return reply.send(result);
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/resource-conflicts',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId);
      const result = await syncAndListResourceConflicts(deps.db, enterpriseId);
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; conflictId: string } }>(
    '/api/enterprises/:enterpriseId/resource-conflicts/:conflictId/resolve',
    async (request, reply) => {
      const { enterpriseId, conflictId } = request.params;
      const member = await requireEnterpriseMember(request, deps, enterpriseId);
      if (member.role !== 'owner' && member.role !== 'admin') {
        throw new DomainError('FORBIDDEN', '仅企业主或管理员可处理资源冲突', {
          operation: 'resource_conflicts.resolve',
        });
      }
      const params = parseOrThrow(
        resolveResourceConflictSchema,
        request.body ?? {},
        'resource_conflicts.resolve',
      );
      const result = await resolveResourceConflictWithRecheck(deps.db, {
        enterpriseId,
        conflictId,
        userId: member.user.id,
        note: params.note,
      });
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, {
        reason: 'resource_conflict_resolved',
      });
      return reply.send(result);
    },
  );
}
