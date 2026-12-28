import {
  createProjectSchema,
  reserveBudgetSchema,
  transitionBudgetSchema,
  updateProjectSchema,
} from '@dofwd-company/contracts';
import type { AppDatabase } from '@dofwd-company/db';
import {
  archiveOrDeleteProject,
  createProject,
  getEnterpriseBudgetSummary,
  listBudgetReservations,
  reserveBudget,
  transitionBudgetReservation,
  unarchiveProject,
  updateProject,
} from '@dofwd-company/governance';
import type { FastifyInstance } from 'fastify';
import { requireEnterpriseMember, requireEnterprisePermission } from '../plugins/auth.js';
import type { RedisService } from '../services/redis.js';
import { parseOrThrow } from '../utils/validate.js';

export function registerProjectRoutes(
  app: FastifyInstance,
  deps: { db: AppDatabase; redis: RedisService },
): void {
  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/projects',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'budget:manage');
      const input = parseOrThrow(createProjectSchema, request.body, 'project.create');
      const project = await createProject(deps.db, {
        enterpriseId,
        userId: user.id,
        ...input,
      });
      return reply.code(201).send({ project });
    },
  );

  app.patch<{ Params: { enterpriseId: string; projectId: string } }>(
    '/api/enterprises/:enterpriseId/projects/:projectId',
    async (request, reply) => {
      const { enterpriseId, projectId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'budget:manage');
      const input = parseOrThrow(updateProjectSchema, request.body, 'project.update');
      const project = await updateProject(deps.db, {
        enterpriseId,
        projectId,
        userId: user.id,
        ...input,
      });
      return reply.send({ project });
    },
  );

  app.delete<{ Params: { enterpriseId: string; projectId: string } }>(
    '/api/enterprises/:enterpriseId/projects/:projectId',
    async (request, reply) => {
      const { enterpriseId, projectId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'budget:manage');
      const result = await archiveOrDeleteProject(deps.db, {
        enterpriseId,
        projectId,
        userId: user.id,
      });
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; projectId: string } }>(
    '/api/enterprises/:enterpriseId/projects/:projectId/unarchive',
    async (request, reply) => {
      const { enterpriseId, projectId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'budget:manage');
      const project = await unarchiveProject(deps.db, {
        enterpriseId,
        projectId,
        userId: user.id,
      });
      return reply.send({ project });
    },
  );

  app.get<{ Params: { enterpriseId: string }; Querystring: { projectCode?: string } }>(
    '/api/enterprises/:enterpriseId/budget',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const [summary, reservations] = await Promise.all([
        getEnterpriseBudgetSummary(deps.db, enterpriseId),
        listBudgetReservations(deps.db, enterpriseId, request.query.projectCode),
      ]);
      return reply.send({ ...summary, reservations });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/budget/reservations',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'budget:manage');
      const input = parseOrThrow(reserveBudgetSchema, request.body, 'budget.reserve');
      const result = await reserveBudget(deps.db, {
        enterpriseId,
        projectCode: input.projectCode,
        taskKey: input.taskKey,
        units: input.units,
        reason: input.reason,
        createdById: user.id,
      });
      return reply.code(result.idempotent ? 200 : 201).send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; reservationId: string } }>(
    '/api/enterprises/:enterpriseId/budget/reservations/:reservationId/transition',
    async (request, reply) => {
      const { enterpriseId, reservationId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'budget:manage');
      const input = parseOrThrow(transitionBudgetSchema, request.body, 'budget.transition');
      const reservation = await transitionBudgetReservation(deps.db, {
        enterpriseId,
        reservationId,
        action: input.action,
        reason: input.reason,
        actorId: user.id,
      });
      return reply.send({ reservation });
    },
  );
}
