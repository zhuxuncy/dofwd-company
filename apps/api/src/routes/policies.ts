import {
  DomainError,
  governancePolicyActivateInputSchema,
  governancePolicyDisableInputSchema,
  governancePolicyDraftRequestSchema,
  governancePolicyPreviewInputSchema,
} from '@dofwd-company/contracts';
import type { AppDatabase } from '@dofwd-company/db';
import {
  activateGovernancePolicy,
  disableGovernancePolicy,
  draftGovernancePolicy,
  listGovernancePolicies,
  previewGovernancePolicy,
} from '@dofwd-company/governance';
import type { FastifyInstance } from 'fastify';
import { requireEnterpriseMember } from '../plugins/auth.js';
import { parseOrThrow } from '../utils/validate.js';
import type { ChatEventBus } from '../services/chat-events.js';
import { publishOperatingHubEvent } from '../services/operating-hub-runner.js';
import type { RedisService } from '../services/redis.js';

export function registerPolicyRoutes(
  app: FastifyInstance,
  deps: { db: AppDatabase; redis: RedisService; chatEvents: ChatEventBus },
) {
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/policies',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId);
      const result = await listGovernancePolicies(deps.db, enterpriseId);
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/policies/draft',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const member = await requireEnterpriseMember(request, deps, enterpriseId);
      if (member.role !== 'owner' && member.role !== 'admin') {
        throw new DomainError('FORBIDDEN', '仅企业主或管理员可起草治理规则', {
          operation: 'policies.draft',
        });
      }
      const input = parseOrThrow(
        governancePolicyDraftRequestSchema,
        request.body ?? {},
        'policies.draft',
      );
      return reply.send(draftGovernancePolicy(input));
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/policies/preview',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const member = await requireEnterpriseMember(request, deps, enterpriseId);
      if (member.role !== 'owner' && member.role !== 'admin') {
        throw new DomainError('FORBIDDEN', '仅企业主或管理员可预览治理规则', {
          operation: 'policies.preview',
        });
      }
      const draft = parseOrThrow(
        governancePolicyPreviewInputSchema,
        request.body ?? {},
        'policies.preview',
      );
      const preview = await previewGovernancePolicy(deps.db, {
        enterpriseId,
        userId: member.user.id,
        draft,
      });
      return reply.send(preview);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/policies/activate',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const member = await requireEnterpriseMember(request, deps, enterpriseId);
      if (member.role !== 'owner' && member.role !== 'admin') {
        throw new DomainError('FORBIDDEN', '仅企业主或管理员可启用治理规则', {
          operation: 'policies.activate',
        });
      }
      const params = parseOrThrow(
        governancePolicyActivateInputSchema,
        request.body ?? {},
        'policies.activate',
      );
      const result = await activateGovernancePolicy(deps.db, {
        enterpriseId,
        userId: member.user.id,
        params,
      });
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, {
        reason: 'policy_activated',
      });
      return reply.code(result.idempotent ? 200 : 201).send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; ruleId: string } }>(
    '/api/enterprises/:enterpriseId/policies/:ruleId/disable',
    async (request, reply) => {
      const { enterpriseId, ruleId } = request.params;
      const member = await requireEnterpriseMember(request, deps, enterpriseId);
      if (member.role !== 'owner' && member.role !== 'admin') {
        throw new DomainError('FORBIDDEN', '仅企业主或管理员可停用治理规则', {
          operation: 'policies.disable',
        });
      }
      const input = parseOrThrow(
        governancePolicyDisableInputSchema,
        request.body ?? {},
        'policies.disable',
      );
      const result = await disableGovernancePolicy(deps.db, {
        enterpriseId,
        ruleId,
        userId: member.user.id,
        reason: input.reason,
      });
      publishOperatingHubEvent(deps.chatEvents, enterpriseId, {
        reason: 'policy_disabled',
      });
      return reply.send(result);
    },
  );
}
