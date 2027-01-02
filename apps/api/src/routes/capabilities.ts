import { loadOfficialSkillPackages } from '@dofwd-company/agent-runtime';
import {
  DomainError,
  applyCapabilityProposalSchema,
  createCapabilityProposalSchema,
  updateCapabilityBindingSchema,
} from '@dofwd-company/contracts';
import type { AppDatabase } from '@dofwd-company/db';
import {
  applyCapabilityPolicyProposalAtomic,
  createCapabilityPolicyProposal,
  listCapabilityRunRecords,
  listEnterpriseCapabilities,
  rejectCapabilityPolicyProposal,
  resetCapabilityToStandard,
  revokeCapabilityRule,
  toggleEnterpriseCapability,
  updateEnterpriseCapabilityMode,
} from '@dofwd-company/governance';
import type { FastifyInstance } from 'fastify';
import { requireEnterpriseMember, requireEnterprisePermission } from '../plugins/auth.js';
import type { ChatEventBus } from '../services/chat-events.js';
import type { RedisService } from '../services/redis.js';
import { parseOrThrow } from '../utils/validate.js';

export function registerCapabilityRoutes(
  app: FastifyInstance,
  deps: { db: AppDatabase; redis: RedisService; chatEvents?: ChatEventBus },
): void {
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/capabilities',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const officialCatalog = loadOfficialSkillPackages();
      const capabilities = await listEnterpriseCapabilities(deps.db, enterpriseId, {
        officialCatalog,
      });
      return reply.send({ capabilities });
    },
  );

  app.patch<{ Params: { enterpriseId: string; capabilityId: string } }>(
    '/api/enterprises/:enterpriseId/capabilities/:capabilityId',
    async (request, reply) => {
      const { enterpriseId, capabilityId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'members:manage');
      const input = parseOrThrow(updateCapabilityBindingSchema, request.body, 'capability.update');
      if (input.enabled === undefined && input.mode === undefined) {
        throw new DomainError('VALIDATION_ERROR', '请至少指定 enabled 或 mode 字段', {
          operation: 'capability.update',
        });
      }
      let capability = null;
      if (input.enabled !== undefined) {
        capability = await toggleEnterpriseCapability(deps.db, {
          enterpriseId,
          capabilityId,
          enabled: input.enabled,
          userId: user.id,
        });
      }
      if (input.mode !== undefined) {
        capability = await updateEnterpriseCapabilityMode(deps.db, {
          enterpriseId,
          capabilityId,
          mode: input.mode,
          userId: user.id,
        });
      }
      await deps.chatEvents?.publish(enterpriseId, 'task.updated', {
        capabilityId,
        decision: 'capability_updated',
      });
      return reply.send({ capability });
    },
  );

  app.post<{ Params: { enterpriseId: string; capabilityId: string } }>(
    '/api/enterprises/:enterpriseId/capabilities/:capabilityId/proposals',
    async (request, reply) => {
      const { enterpriseId, capabilityId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'members:manage');
      const input = parseOrThrow(createCapabilityProposalSchema, request.body, 'capability.proposal.create');
      const proposal = await createCapabilityPolicyProposal(deps.db, {
        enterpriseId,
        capabilityId,
        title: input.title,
        rationale: input.rationale,
        when: input.when,
        change: input.change,
        source: 'admin_manual',
        createdByUserId: user.id,
      });
      return reply.code(201).send({ proposal });
    },
  );

  app.post<{ Params: { enterpriseId: string; capabilityId: string; proposalId: string } }>(
    '/api/enterprises/:enterpriseId/capabilities/:capabilityId/proposals/:proposalId/apply',
    async (request, reply) => {
      const { enterpriseId, proposalId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'members:manage');
      const input = parseOrThrow(applyCapabilityProposalSchema, request.body, 'capability.proposal.apply');
      const applied = await applyCapabilityPolicyProposalAtomic(deps.db, {
        enterpriseId,
        proposalId,
        expectedSha256: input.expectedSha256,
        userId: user.id,
        note: input.note,
      });
      await deps.chatEvents?.publish(enterpriseId, 'task.updated', {
        capabilityId: applied.binding.capabilityId,
        proposalId,
        decision: 'capability_policy_applied',
      });
      return reply.send(applied);
    },
  );

  app.post<{ Params: { enterpriseId: string; capabilityId: string; proposalId: string } }>(
    '/api/enterprises/:enterpriseId/capabilities/:capabilityId/proposals/:proposalId/reject',
    async (request, reply) => {
      const { enterpriseId, proposalId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'members:manage');
      const body = (request.body ?? {}) as { reason?: unknown };
      const proposal = await rejectCapabilityPolicyProposal(deps.db, {
        enterpriseId,
        proposalId,
        userId: user.id,
        reason: typeof body.reason === 'string' ? body.reason : undefined,
      });
      return reply.send({ proposal });
    },
  );

  app.delete<{ Params: { enterpriseId: string; capabilityId: string; ruleId: string } }>(
    '/api/enterprises/:enterpriseId/capabilities/:capabilityId/rules/:ruleId',
    async (request, reply) => {
      const { enterpriseId, capabilityId, ruleId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'members:manage');
      const query = (request.query ?? {}) as { reason?: string };
      const capability = await revokeCapabilityRule(deps.db, {
        enterpriseId,
        capabilityId,
        ruleId,
        userId: user.id,
        reason: query.reason,
      });
      await deps.chatEvents?.publish(enterpriseId, 'task.updated', {
        capabilityId,
        ruleId,
        decision: 'capability_rule_revoked',
      });
      return reply.send({ capability });
    },
  );

  app.post<{ Params: { enterpriseId: string; capabilityId: string } }>(
    '/api/enterprises/:enterpriseId/capabilities/:capabilityId/reset-standard',
    async (request, reply) => {
      const { enterpriseId, capabilityId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'members:manage');
      const body = (request.body ?? {}) as { reason?: unknown };
      const capability = await resetCapabilityToStandard(deps.db, {
        enterpriseId,
        capabilityId,
        userId: user.id,
        reason: typeof body.reason === 'string' ? body.reason : undefined,
      });
      await deps.chatEvents?.publish(enterpriseId, 'task.updated', {
        capabilityId,
        decision: 'capability_reset_standard',
      });
      return reply.send({ capability });
    },
  );

  app.get<{
    Params: { enterpriseId: string; capabilityId: string };
    Querystring: { limit?: string };
  }>(
    '/api/enterprises/:enterpriseId/capabilities/:capabilityId/runs',
    async (request, reply) => {
      const { enterpriseId, capabilityId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const limit = request.query.limit ? Number.parseInt(request.query.limit, 10) : 20;
      const runs = await listCapabilityRunRecords(deps.db, {
        enterpriseId,
        capabilityId,
        limit: Number.isFinite(limit) ? limit : 20,
      });
      return reply.send({ runs });
    },
  );
}
