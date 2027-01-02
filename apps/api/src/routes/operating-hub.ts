import {
  createOperatingAnnotationSchema,
  createOperatingBacklogItemSchema,
  createOperatingGoalSchema,
  decideOperatingNodeGateSchema,
  OPERATING_BACKLOG_STATUSES,
  OPERATING_GOAL_STATUSES,
  promoteAnnotationToMemorySchema,
  steerOperatingNodeSchema,
  updateOperatingBacklogItemSchema,
  updateOperatingGoalSchema,
  type OperatingBacklogStatus,
} from '@dofwd-company/contracts';
import { DomainError } from '@dofwd-company/contracts';
import { operatingAnnotations, operatingNodes, type AppDatabase } from '@dofwd-company/db';
import {
  createOperatingAnnotation,
  createOperatingBacklogItem,
  createOperatingGoal,
  decideOperatingNodeGate,
  deleteOperatingBacklogItem,
  deleteOperatingGoal,
  getOperatingGoalDetail,
  getOperatingHubDashboard,
  getOperatingWorkforceProfiles,
  listEnterpriseRolesAndSkills,
  listOperatingBacklogItems,
  listOperatingGoals,
  promoteAnnotationToExperienceMemory,
  resetOperatingNode,
  updateOperatingBacklogItem,
  updateOperatingGoal,
} from '@dofwd-company/governance';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireEnterpriseMember } from '../plugins/auth.js';
import {
  advanceOperatingCycleAutoPilot,
  getCyclePlanningLiveState,
  getOperatingNodeLiveState,
  launchAnnotationReplan,
  launchCyclePlanning,
  launchNodeQaReview,
  launchOperatingNodeExecution,
  publishOperatingHubEvent,
  steerRunningOperatingNode,
  syncOperatingNodeFromDsh,
  triggerOperatingHubWatchWakeup,
  type OperatingHubDshRunner,
} from '../services/operating-hub-runner.js';
import type { ChatEventBus } from '../services/chat-events.js';
import type { RedisService } from '../services/redis.js';
import { parseOrThrow } from '../utils/validate.js';
import { triggerActiveCyclesAutoPilotAsync } from './interventions.js';

const listGoalsQuerySchema = z.object({
  status: z.enum(OPERATING_GOAL_STATUSES).optional(),
  includeArchived: z
    .union([z.literal('true'), z.literal('false'), z.boolean()])
    .optional()
    .transform((v) => v === true || v === 'true'),
});

const startCycleBodySchema = z.object({
  forceNew: z.boolean().optional(),
  dispatchAi: z.boolean().optional(),
});

const runNodeBodySchema = z.object({
  dispatchAi: z.boolean().optional(),
});

const idParamSchema = z.string().uuid('标识 ID 格式无效');

export function registerOperatingHubRoutes(
  app: FastifyInstance,
  deps: { db: AppDatabase; redis: RedisService; dsh: OperatingHubDshRunner; chatEvents?: ChatEventBus },
): void {
  // REQ-069: Enterprise-scoped SSE stream for instant operating-hub UI refresh.
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/stream',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');

      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      reply.raw.write(`event: ready\ndata: ${JSON.stringify({ ok: true, enterpriseId })}\n\n`);

      let unsubscribe: (() => void) | null = null;
      if (deps.chatEvents) {
        unsubscribe = await deps.chatEvents.subscribe(enterpriseId, (evt) => {
          if (evt.type !== 'operating_hub.updated') return;
          reply.raw.write(`event: operating_hub.updated\ndata: ${JSON.stringify(evt)}\n\n`);
        });
      }

      const keepAlive = setInterval(() => {
        reply.raw.write(': ping\n\n');
      }, 25_000);

      request.raw.on('close', () => {
        clearInterval(keepAlive);
        unsubscribe?.();
      });

      return reply.hijack();
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/dashboard',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const dashboard = await getOperatingHubDashboard(deps.db, enterpriseId);
      return reply.send(dashboard);
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/goals',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const query = parseOrThrow(listGoalsQuerySchema, request.query ?? {}, 'operating_hub.goals.list');
      const goals = await listOperatingGoals(deps.db, enterpriseId, {
        status: query.status,
        includeArchived: query.includeArchived,
      });
      return reply.send({ goals });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/goals',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const input = parseOrThrow(createOperatingGoalSchema, request.body, 'operating_hub.goals.create');
      const goal = await createOperatingGoal(deps.db, enterpriseId, user.id, input);
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, { goalId: goal.id, reason: 'goal_created' });
      return reply.code(201).send({ goal });
    },
  );

  app.get<{ Params: { enterpriseId: string; goalId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/goals/:goalId',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const goalId = parseOrThrow(idParamSchema, request.params.goalId, 'operating_hub.goals.get');
      const goal = await getOperatingGoalDetail(deps.db, enterpriseId, goalId);
      return reply.send({ goal });
    },
  );

  app.patch<{ Params: { enterpriseId: string; goalId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/goals/:goalId',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const goalId = parseOrThrow(idParamSchema, request.params.goalId, 'operating_hub.goals.update');
      const patch = parseOrThrow(updateOperatingGoalSchema, request.body, 'operating_hub.goals.update');
      const goal = await updateOperatingGoal(deps.db, enterpriseId, goalId, user.id, patch);
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, { goalId: goal.id, reason: 'goal_updated' });
      // REQ-077: Wake active cycles when resuming, changing control mode, or raising budget on an active goal.
      if (
        goal.status === 'active' &&
        (patch.status === 'active' ||
          patch.controlMode !== undefined ||
          patch.budgetCapRmb !== undefined)
      ) {
        triggerActiveCyclesAutoPilotAsync(deps, {
          enterpriseId,
          goalId: goal.id,
          userId: user.id,
          reason: 'goal_update_autopilot_wakeup',
        });
      }
      return reply.send({ goal });
    },
  );

  app.delete<{ Params: { enterpriseId: string; goalId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/goals/:goalId',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const goalId = parseOrThrow(idParamSchema, request.params.goalId, 'operating_hub.goals.delete');
      const result = await deleteOperatingGoal(deps.db, enterpriseId, goalId, user.id);
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, { goalId, reason: 'goal_deleted' });
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; goalId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/goals/:goalId/cycles/start',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const goalId = parseOrThrow(idParamSchema, request.params.goalId, 'operating_hub.cycles.start');
      const body = parseOrThrow(startCycleBodySchema, request.body ?? {}, 'operating_hub.cycles.start');
      const result = await launchCyclePlanning(
        { db: deps.db, dsh: deps.dsh },
        {
          enterpriseId,
          goalId,
          userId: user.id,
          forceNew: body.forceNew,
          dispatchAi: body.dispatchAi,
        },
      );
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, {
        goalId,
        cycleId: result.cycle.id,
        reason: 'cycle_started',
      });
      return reply.code(201).send(result);
    },
  );

  // REQ-070: Manually spin up a rolling parallel cycle while an earlier cycle is observing real data.
  app.post<{ Params: { enterpriseId: string; goalId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/goals/:goalId/cycles/rolling',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const goalId = parseOrThrow(idParamSchema, request.params.goalId, 'operating_hub.cycles.rolling');
      const body = parseOrThrow(startCycleBodySchema, request.body ?? {}, 'operating_hub.cycles.rolling');
      const result = await launchCyclePlanning(
        { db: deps.db, dsh: deps.dsh },
        {
          enterpriseId,
          goalId,
          userId: user.id,
          forceNew: true,
          rolling: true,
          dispatchAi: body.dispatchAi,
        },
      );
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, {
        goalId,
        cycleId: result.cycle.id,
        reason: 'rolling_cycle_started',
      });
      return reply.code(201).send(result);
    },
  );

  // REQ-070: One-click enterprise-wide watch & rolling schedule patrol from Operating Hub home.
  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/check-all-watches',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const result = await triggerOperatingHubWatchWakeup(
        { db: deps.db, dsh: deps.dsh, chatEvents: deps.chatEvents },
        { enterpriseId, trigger: 'timer' },
      );
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, { reason: 'global_patrol' });
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; nodeId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/nodes/:nodeId/run',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const nodeId = parseOrThrow(idParamSchema, request.params.nodeId, 'operating_hub.nodes.run');
      const body = parseOrThrow(runNodeBodySchema, request.body ?? {}, 'operating_hub.nodes.run');
      const result = await launchOperatingNodeExecution(
        { db: deps.db, dsh: deps.dsh },
        {
          enterpriseId,
          nodeId,
          userId: user.id,
          dispatchAi: body.dispatchAi,
        },
      );
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, {
        goalId: result.node.goalId,
        cycleId: result.node.cycleId,
        nodeId: result.node.id,
        reason: 'node_started',
      });
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; nodeId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/nodes/:nodeId/reset',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const nodeId = parseOrThrow(idParamSchema, request.params.nodeId, 'operating_hub.nodes.reset');
      const body = parseOrThrow(
        z.object({ reason: z.string().max(300).optional() }),
        request.body ?? {},
        'operating_hub.nodes.reset',
      );
      const node = await resetOperatingNode(deps.db, enterpriseId, nodeId, user.id, body.reason);
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, {
        goalId: node.goalId,
        cycleId: node.cycleId,
        nodeId: node.id,
        reason: 'node_reset',
      });
      return reply.send({ node });
    },
  );

  app.post<{ Params: { enterpriseId: string; nodeId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/nodes/:nodeId/retry-qa',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const nodeId = parseOrThrow(idParamSchema, request.params.nodeId, 'operating_hub.nodes.retry_qa');
      const [existing] = await deps.db
        .select()
        .from(operatingNodes)
        .where(and(eq(operatingNodes.id, nodeId), eq(operatingNodes.enterpriseId, enterpriseId)));
      if (!existing) {
        throw new DomainError('NOT_FOUND', '未找到对应的经营节点', {
          operation: 'operating_hub.nodes.retry_qa',
        });
      }
      if (existing.qaStatus !== 'escalated' && existing.qaStatus !== 'pending') {
        throw new DomainError('VALIDATION_ERROR', '仅处于审查中或审查异常升级的节点可重新发起 A09 审查', {
          operation: 'operating_hub.nodes.retry_qa',
          field: 'qaStatus',
        });
      }
      const result = await launchNodeQaReview(
        { db: deps.db, dsh: deps.dsh, chatEvents: deps.chatEvents },
        {
          enterpriseId,
          nodeId,
          userId: user.id,
          draftSummary: existing.outputSummary,
          dispatchAi: true,
        },
      );
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; nodeId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/nodes/:nodeId/gate',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const nodeId = parseOrThrow(idParamSchema, request.params.nodeId, 'operating_hub.nodes.gate');
      const input = parseOrThrow(decideOperatingNodeGateSchema, request.body, 'operating_hub.nodes.gate');
      const node = await decideOperatingNodeGate(deps.db, enterpriseId, nodeId, user.id, input);
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, {
        goalId: node.goalId,
        cycleId: node.cycleId,
        nodeId: node.id,
        reason: 'node_gate_decided',
      });
      if (input.autoAdvance) {
        setImmediate(() => {
          void advanceOperatingCycleAutoPilot(
            { db: deps.db, dsh: deps.dsh },
            {
              enterpriseId,
              goalId: node.goalId,
              cycleId: node.cycleId,
              userId: user.id,
            },
          )
            .then((res) => {
              if (res.action === 'started' || res.action === 'gated') {
                publishOperatingHubEvent(deps.chatEvents, enterpriseId, {
                  goalId: node.goalId,
                  cycleId: node.cycleId,
                  nodeId: res.nodeId,
                  reason: 'gate_auto_advanced',
                });
              }
            })
            .catch(() => undefined);
        });
      }
      return reply.send({ node });
    },
  );

  app.post<{ Params: { enterpriseId: string; goalId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/goals/:goalId/check-watches',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const goalId = parseOrThrow(idParamSchema, request.params.goalId, 'operating_hub.watches.check');
      const result = await triggerOperatingHubWatchWakeup(
        { db: deps.db, dsh: deps.dsh, chatEvents: deps.chatEvents },
        { enterpriseId, goalId, trigger: 'timer' },
      );
      return reply.send(result);
    },
  );

  app.get<{ Params: { enterpriseId: string; cycleId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/cycles/:cycleId/planning-live',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const cycleId = parseOrThrow(idParamSchema, request.params.cycleId, 'operating_hub.cycles.live');
      const result = await getCyclePlanningLiveState(
        { db: deps.db, dsh: deps.dsh },
        { enterpriseId, cycleId },
      );
      return reply.send(result);
    },
  );

  app.get<{ Params: { enterpriseId: string; nodeId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/nodes/:nodeId/live',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const nodeId = parseOrThrow(idParamSchema, request.params.nodeId, 'operating_hub.nodes.live');
      const result = await getOperatingNodeLiveState(
        { db: deps.db, dsh: deps.dsh, chatEvents: deps.chatEvents },
        { enterpriseId, nodeId, userId: user.id },
      );
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; nodeId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/nodes/:nodeId/sync',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const nodeId = parseOrThrow(idParamSchema, request.params.nodeId, 'operating_hub.nodes.sync');
      const result = await syncOperatingNodeFromDsh(
        { db: deps.db, dsh: deps.dsh, chatEvents: deps.chatEvents },
        { enterpriseId, nodeId, userId: user.id },
      );
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/annotations',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user, role } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(
        createOperatingAnnotationSchema,
        request.body,
        'operating_hub.annotations.create',
      );
      const created = await createOperatingAnnotation(
        deps.db,
        enterpriseId,
        user.id,
        role,
        input,
      );

      let replan: Awaited<ReturnType<typeof launchAnnotationReplan>> | null = null;
      let replanError: string | null = null;
      if (
        input.stance === 'correct' &&
        !created.revisionLimitTripped &&
        input.dispatchAi !== false
      ) {
        try {
          replan = await launchAnnotationReplan(
            { db: deps.db, dsh: deps.dsh },
            {
              enterpriseId,
              goalId: input.goalId,
              annotationId: created.annotation.id,
              userId: user.id,
              dispatchAi: true,
            },
          );
        } catch (err) {
          // Preserve the saved annotation even if the goal has no active cycle yet or DSH is busy.
          replanError = err instanceof Error ? err.message : String(err);
        }
      }

      publishOperatingHubEvent(deps.chatEvents, enterpriseId, {
        goalId: input.goalId,
        reason: 'annotation_created',
      });
      return reply.code(201).send({
        annotation: replan?.annotation ?? created.annotation,
        principleAdded: created.principleAdded,
        revisionLimitTripped: created.revisionLimitTripped,
        replan,
        replanError,
      });
    },
  );

  // REQ-075: Mid-run steer instruction for an actively running node.
  app.post<{ Params: { enterpriseId: string; nodeId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/nodes/:nodeId/steer',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const nodeId = parseOrThrow(idParamSchema, request.params.nodeId, 'operating_hub.nodes.steer');
      const body = parseOrThrow(steerOperatingNodeSchema, request.body ?? {}, 'operating_hub.nodes.steer');
      const result = await steerRunningOperatingNode(
        { db: deps.db, dsh: deps.dsh },
        { enterpriseId, nodeId, userId: user.id, message: body.message },
      );
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, {
        nodeId,
        reason: 'node_steered',
      });
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; annotationId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/annotations/:annotationId/replan',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const annotationId = parseOrThrow(
        idParamSchema,
        request.params.annotationId,
        'operating_hub.annotations.replan',
      );
      const body = parseOrThrow(
        z.object({ dispatchAi: z.boolean().optional() }),
        request.body ?? {},
        'operating_hub.annotations.replan',
      );
      const [row] = await deps.db
        .select({ goalId: operatingAnnotations.goalId })
        .from(operatingAnnotations)
        .where(
          and(
            eq(operatingAnnotations.id, annotationId),
            eq(operatingAnnotations.enterpriseId, enterpriseId),
          ),
        );
      if (!row) {
        return reply.code(404).send({
          error: { code: 'NOT_FOUND', message: '未找到对应的批注', operation: 'operating_hub.annotations.replan' },
        });
      }
      const result = await launchAnnotationReplan(
        { db: deps.db, dsh: deps.dsh },
        {
          enterpriseId,
          goalId: row.goalId,
          annotationId,
          userId: user.id,
          dispatchAi: body.dispatchAi,
        },
      );
      return reply.send(result);
    },
  );

  // REQ-076: Real AI workforce profiles (zero fabricated levels/XP/scores)
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/workforce-profiles',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const enabledSkillCountByRole: Record<string, number> = {};
      try {
        const rolesData = await listEnterpriseRolesAndSkills(deps.db, enterpriseId);
        for (const s of rolesData.skills) {
          if (!s.enabled) continue;
          enabledSkillCountByRole[s.roleKey] = (enabledSkillCountByRole[s.roleKey] ?? 0) + 1;
        }
      } catch {
        // Leave counts at 0 if skill catalog unavailable
      }
      const profiles = await getOperatingWorkforceProfiles(deps.db, enterpriseId, {
        enabledSkillCountByRole,
      });
      return reply.send({ profiles });
    },
  );

  // REQ-076: Operating goal topic backlog queue CRUD
  app.get<{
    Params: { enterpriseId: string; goalId: string };
    Querystring: { status?: string };
  }>(
    '/api/enterprises/:enterpriseId/operating-hub/goals/:goalId/backlog',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const goalId = parseOrThrow(idParamSchema, request.params.goalId, 'operating_hub.backlog.list');
      const rawStatus = request.query.status?.trim();
      const status = OPERATING_BACKLOG_STATUSES.includes(rawStatus as OperatingBacklogStatus)
        ? (rawStatus as OperatingBacklogStatus)
        : undefined;
      const items = await listOperatingBacklogItems(deps.db, enterpriseId, goalId, status);
      return reply.send({ items });
    },
  );

  app.post<{ Params: { enterpriseId: string; goalId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/goals/:goalId/backlog',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const goalId = parseOrThrow(idParamSchema, request.params.goalId, 'operating_hub.backlog.create');
      const input = parseOrThrow(
        createOperatingBacklogItemSchema,
        request.body ?? {},
        'operating_hub.backlog.create',
      );
      const item = await createOperatingBacklogItem(deps.db, enterpriseId, goalId, user.id, input);
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, { goalId, reason: 'backlog_created' });
      return reply.code(201).send({ item });
    },
  );

  app.patch<{ Params: { enterpriseId: string; itemId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/backlog/:itemId',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const itemId = parseOrThrow(idParamSchema, request.params.itemId, 'operating_hub.backlog.update');
      const input = parseOrThrow(
        updateOperatingBacklogItemSchema,
        request.body ?? {},
        'operating_hub.backlog.update',
      );
      const item = await updateOperatingBacklogItem(deps.db, enterpriseId, itemId, input);
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, {
        goalId: item.goalId,
        reason: 'backlog_updated',
      });
      return reply.send({ item });
    },
  );

  app.delete<{ Params: { enterpriseId: string; itemId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/backlog/:itemId',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const itemId = parseOrThrow(idParamSchema, request.params.itemId, 'operating_hub.backlog.delete');
      const result = await deleteOperatingBacklogItem(deps.db, enterpriseId, itemId);
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, { reason: 'backlog_deleted' });
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; annotationId: string } }>(
    '/api/enterprises/:enterpriseId/operating-hub/annotations/:annotationId/promote-memory',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const annotationId = parseOrThrow(
        idParamSchema,
        request.params.annotationId,
        'operating_hub.annotations.promote_memory',
      );
      const input = parseOrThrow(
        promoteAnnotationToMemorySchema,
        request.body ?? {},
        'operating_hub.annotations.promote_memory',
      );
      const result = await promoteAnnotationToExperienceMemory(
        deps.db,
        enterpriseId,
        annotationId,
        user.id,
        input,
      );
      return reply.code(201).send(result);
    },
  );
}
