import {
  auditQuerySchema,
  buildPaginationMeta,
  commitDraftsSchema,
  createActorSchema,
  emergencyControlSchema,
  liftEmergencySchema,
  previewCommitSchema,
  revokeBindingSchema,
  saveDraftBindingSchema,
} from '@dofwd-company/contracts';
import { auditLogs, type AppDatabase } from '@dofwd-company/db';
import {
  activateRecommendedDrafts,
  commitDrafts,
  createActor,
  deleteDraftBinding,
  getControlSnapshot,
  liftEmergencyControl,
  previewDraftCommit,
  revokeBinding,
  saveDraftBinding,
  triggerEmergencyControl,
} from '@dofwd-company/governance';
import { and, count, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { requireEnterpriseMember, requireEnterprisePermission } from '../plugins/auth.js';
import type { CompanyEventEmitter } from '../services/company-event-emitter.js';
import type { RedisService } from '../services/redis.js';
import { parseOrThrow } from '../utils/validate.js';

export function registerControlRoutes(
  app: FastifyInstance,
  deps: { db: AppDatabase; redis: RedisService; companyEvents?: CompanyEventEmitter },
): void {
  const onCommitted = (payload: { enterpriseId: string; revision: number; actionType: string }) =>
    deps.redis.publishControlChange(payload);

  app.get<{ Params: { enterpriseId: string } }>('/api/enterprises/:enterpriseId/control', async (request, reply) => {
    const { enterpriseId } = request.params;
    await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const snapshot = await getControlSnapshot(deps.db, enterpriseId);
    return reply.send(snapshot);
  });

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/control/actors',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const input = parseOrThrow(createActorSchema, request.body, 'control.actor.create');
      const actor = await createActor(deps.db, enterpriseId, user.id, input);
      return reply.code(201).send({ actor });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/control/drafts',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const input = parseOrThrow(saveDraftBindingSchema, request.body, 'control.draft.create');
      const binding = await saveDraftBinding(deps.db, enterpriseId, user.id, input);
      return reply.code(201).send({ binding });
    },
  );

  app.delete<{ Params: { enterpriseId: string; bindingId: string } }>(
    '/api/enterprises/:enterpriseId/control/drafts/:bindingId',
    async (request, reply) => {
      const { enterpriseId, bindingId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const result = await deleteDraftBinding(deps.db, enterpriseId, user.id, bindingId);
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/control/preview',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const input = parseOrThrow(previewCommitSchema, request.body, 'control.preview');
      const result = await previewDraftCommit(deps.db, enterpriseId, input.bindingIds);
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/control/commit',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const input = parseOrThrow(commitDraftsSchema, request.body, 'control.commit');
      const result = await commitDrafts(deps.db, enterpriseId, user.id, { ...input, onCommitted });
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/control/activate-recommended',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const result = await activateRecommendedDrafts(deps.db, enterpriseId, user.id, { onCommitted });
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; bindingId: string } }>(
    '/api/enterprises/:enterpriseId/control/bindings/:bindingId/revoke',
    async (request, reply) => {
      const { enterpriseId, bindingId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const input = parseOrThrow(revokeBindingSchema, request.body, 'control.revoke');
      const result = await revokeBinding(deps.db, enterpriseId, user.id, {
        bindingId,
        expectedRevision: input.expectedRevision,
        reason: input.reason,
        onCommitted,
      });
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/control/emergency',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'governance:stop');
      const input = parseOrThrow(emergencyControlSchema, request.body, 'control.emergency');
      const result = await triggerEmergencyControl(deps.db, enterpriseId, user.id, { ...input, onCommitted });
      await deps.companyEvents?.emitEmergencyStop({
        enterpriseId,
        active: true,
        reason: input.reason,
      });
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; stopId: string } }>(
    '/api/enterprises/:enterpriseId/control/stops/:stopId/lift',
    async (request, reply) => {
      const { enterpriseId, stopId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'governance:stop');
      const input = parseOrThrow(liftEmergencySchema, request.body, 'control.lift');
      const result = await liftEmergencyControl(deps.db, enterpriseId, user.id, {
        stopId,
        expectedRevision: input.expectedRevision,
        reason: input.reason,
        onCommitted,
      });
      await deps.companyEvents?.emitEmergencyStop({
        enterpriseId,
        active: false,
        reason: input.reason,
      });
      return reply.send(result);
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/audit',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const query = parseOrThrow(auditQuerySchema, request.query, 'enterprise.audit');
      const conditions = [eq(auditLogs.enterpriseId, enterpriseId)];
      if (query.action) {
        conditions.push(eq(auditLogs.action, query.action));
      }
      const whereClause = and(...conditions);
      const effectivePageSize = query.pageSize ?? query.limit;
      const [totalRow] = await deps.db.select({ total: count() }).from(auditLogs).where(whereClause);
      const total = Number(totalRow?.total ?? 0);
      const pagination = buildPaginationMeta(query.page, effectivePageSize, total);
      const rows = await deps.db
        .select()
        .from(auditLogs)
        .where(whereClause)
        .orderBy(desc(auditLogs.createdAt))
        .limit(pagination.pageSize)
        .offset((pagination.page - 1) * pagination.pageSize);
      return reply.send({ logs: rows, pagination });
    },
  );
}
