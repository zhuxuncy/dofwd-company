import {
  AI_ROLE_KEYS,
  KNOWLEDGE_DOC_CATEGORIES,
  KNOWLEDGE_DOC_STATUSES,
  createKnowledgeDocSchema,
  updateKnowledgeDocSchema,
  type AiRoleKey,
  type KnowledgeDocCategory,
  type KnowledgeDocStatus,
} from '@dofwd-company/contracts';
import type { AppDatabase } from '@dofwd-company/db';
import {
  createKnowledgeDoc,
  deleteKnowledgeDoc,
  listKnowledgeDocs,
  updateKnowledgeDoc,
} from '@dofwd-company/governance';
import type { FastifyInstance } from 'fastify';
import { requireEnterpriseMember, requireEnterprisePermission } from '../plugins/auth.js';
import type { RedisService } from '../services/redis.js';
import { parseOrThrow } from '../utils/validate.js';

export function registerKnowledgeRoutes(
  app: FastifyInstance,
  deps: { db: AppDatabase; redis: RedisService },
): void {
  app.get<{
    Params: { enterpriseId: string };
    Querystring: { category?: string; roleKey?: string; status?: string };
  }>('/api/enterprises/:enterpriseId/knowledge', async (request, reply) => {
    const { enterpriseId } = request.params;
    await requireEnterpriseMember(request, deps, enterpriseId, 'member');

    const category =
      request.query.category && (KNOWLEDGE_DOC_CATEGORIES as readonly string[]).includes(request.query.category)
        ? (request.query.category as KnowledgeDocCategory)
        : undefined;
    const roleKey =
      request.query.roleKey && (AI_ROLE_KEYS as readonly string[]).includes(request.query.roleKey)
        ? (request.query.roleKey as AiRoleKey)
        : undefined;
    const status =
      request.query.status && (KNOWLEDGE_DOC_STATUSES as readonly string[]).includes(request.query.status)
        ? (request.query.status as KnowledgeDocStatus)
        : undefined;

    const data = await listKnowledgeDocs(deps.db, enterpriseId, { category, roleKey, status });
    return reply.send(data);
  });

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/knowledge',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
      const input = parseOrThrow(createKnowledgeDocSchema, request.body, 'knowledge.create');
      const doc = await createKnowledgeDoc(deps.db, {
        enterpriseId,
        userId: user.id,
        ...input,
      });
      return reply.code(201).send({ doc });
    },
  );

  app.patch<{ Params: { enterpriseId: string; docId: string } }>(
    '/api/enterprises/:enterpriseId/knowledge/:docId',
    async (request, reply) => {
      const { enterpriseId, docId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
      const input = parseOrThrow(updateKnowledgeDocSchema, request.body, 'knowledge.update');
      const doc = await updateKnowledgeDoc(deps.db, {
        enterpriseId,
        docId,
        userId: user.id,
        ...input,
      });
      return reply.send({ doc });
    },
  );

  app.delete<{ Params: { enterpriseId: string; docId: string } }>(
    '/api/enterprises/:enterpriseId/knowledge/:docId',
    async (request, reply) => {
      const { enterpriseId, docId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
      const result = await deleteKnowledgeDoc(deps.db, {
        enterpriseId,
        docId,
        userId: user.id,
      });
      return reply.send(result);
    },
  );
}
