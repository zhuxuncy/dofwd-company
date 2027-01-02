import {
  GOVERNANCE_DECISION_STATUSES,
  governanceDecisionResolveSchema,
  governanceLaunchItemUpsertSchema,
  type GovernanceDecisionStatus,
} from '@dofwd-company/contracts';
import type { AppDatabase } from '@dofwd-company/db';
import {
  listGovernanceDecisions,
  resolveGovernanceDecision,
  upsertGovernanceLaunchItem,
} from '@dofwd-company/governance';
import type { FastifyInstance } from 'fastify';
import { requireEnterpriseMember } from '../plugins/auth.js';
import { parseOrThrow } from '../utils/validate.js';
import type { ChatEventBus } from '../services/chat-events.js';
import { publishOperatingHubEvent } from '../services/operating-hub-runner.js';
import type { RedisService } from '../services/redis.js';

export function registerDecisionRoutes(
  app: FastifyInstance,
  deps: { db: AppDatabase; redis: RedisService; chatEvents: ChatEventBus },
) {
  app.get<{ Params: { enterpriseId: string }; Querystring: { status?: string } }>(
    '/api/enterprises/:enterpriseId/decisions',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId);
      const rawStatus = request.query.status?.trim();
      const status = GOVERNANCE_DECISION_STATUSES.includes(rawStatus as GovernanceDecisionStatus)
        ? (rawStatus as GovernanceDecisionStatus)
        : undefined;
      const result = await listGovernanceDecisions(deps.db, enterpriseId, { status });
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/launch-items',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const member = await requireEnterpriseMember(request, deps, enterpriseId);
      const params = parseOrThrow(
        governanceLaunchItemUpsertSchema,
        request.body ?? {},
        'launch_items.upsert',
      );
      const launchItem = await upsertGovernanceLaunchItem(deps.db, {
        enterpriseId,
        userId: member.user.id,
        params,
      });
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, {
        reason: 'launch_item_updated',
      });
      return reply.send({ launchItem });
    },
  );

  app.post<{ Params: { enterpriseId: string; decisionId: string } }>(
    '/api/enterprises/:enterpriseId/decisions/:decisionId/resolve',
    async (request, reply) => {
      const { enterpriseId, decisionId } = request.params;
      const member = await requireEnterpriseMember(request, deps, enterpriseId);
      const input = parseOrThrow(
        governanceDecisionResolveSchema,
        request.body ?? {},
        'decisions.resolve',
      );
      const result = await resolveGovernanceDecision(deps.db, {
        enterpriseId,
        decisionId,
        callerUserId: member.user.id,
        callerRole: member.role,
        decision: input.decision,
        expectedRevision: input.expectedRevision,
        requestId: input.requestId,
        note: input.note,
      });
      await deps.chatEvents.publish(enterpriseId, 'task.updated', {
        decisionId,
        decision: result.decision.status,
      });
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, {
        reason: 'decision_resolved',
      });
      return reply.send(result);
    },
  );
}
