import { createHash, randomUUID } from 'node:crypto';
import {
  createEvidenceItemSchema,
  DomainError,
  evidenceQuerySchema,
  revokeEvidenceItemSchema,
  updateEvidenceSchema,
} from '@dofwd-company/contracts';
import type { AppDatabase } from '@dofwd-company/db';
import {
  assertEvidenceItemActive,
  attachEvidenceFileRecord,
  buildEvidenceObjectKey,
  createEvidenceItem,
  deleteEvidenceFile,
  deleteUnreferencedEvidence,
  listEvidenceWithFiles,
  resolveDownloadableEvidenceFile,
  revokeEvidenceItemWithCascade,
  updateEvidenceItem,
  validateEvidenceUpload,
} from '@dofwd-company/governance';
import type { FastifyInstance } from 'fastify';
import { requireEnterpriseMember, requireEnterprisePermission } from '../plugins/auth.js';
import type { CompanyEventEmitter } from '../services/company-event-emitter.js';
import type { RedisService } from '../services/redis.js';
import type { StorageService } from '../services/s3.js';
import { parseOrThrow } from '../utils/validate.js';

function decodeHeaderFilename(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return 'evidence-file';
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function registerEvidenceRoutes(
  app: FastifyInstance,
  deps: { db: AppDatabase; redis: RedisService; storage: StorageService; companyEvents?: CompanyEventEmitter },
): void {
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/evidence',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const query = parseOrThrow(evidenceQuerySchema, request.query, 'evidence.list');
      const items = await listEvidenceWithFiles(deps.db, enterpriseId, query);
      return reply.send({ items });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/evidence',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
      const input = parseOrThrow(createEvidenceItemSchema, request.body, 'evidence.create');
      const item = await createEvidenceItem(deps.db, {
        enterpriseId,
        userId: user.id,
        ...input,
      });
      await deps.companyEvents?.emitProductOrEvidenceChange({
        enterpriseId,
        action: 'evidence_created',
        title: '新增产品证据',
        summary: `${item.code} · ${item.title}`,
      });
      return reply.code(201).send({ item });
    },
  );

  app.patch<{ Params: { enterpriseId: string; itemId: string } }>(
    '/api/enterprises/:enterpriseId/evidence/:itemId',
    async (request, reply) => {
      const { enterpriseId, itemId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
      const input = parseOrThrow(updateEvidenceSchema, request.body, 'evidence.update');
      const item = await updateEvidenceItem(deps.db, {
        enterpriseId,
        itemId,
        userId: user.id,
        patch: input,
      });
      await deps.companyEvents?.emitProductOrEvidenceChange({
        enterpriseId,
        action: 'evidence_updated',
        title: '证据内容已更新',
        summary: `${item.code} · ${item.title}`,
      });
      return reply.send({ item });
    },
  );

  app.delete<{ Params: { enterpriseId: string; itemId: string; fileId: string } }>(
    '/api/enterprises/:enterpriseId/evidence/:itemId/files/:fileId',
    async (request, reply) => {
      const { enterpriseId, itemId, fileId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
      const deleted = await deleteEvidenceFile(deps.db, {
        enterpriseId,
        itemId,
        fileId,
        userId: user.id,
      });
      await deps.storage.deleteObject(deleted.deletedObjectKey).catch(() => undefined);
      return reply.send({
        deletedId: deleted.fileId,
        fileId: deleted.fileId,
        evidenceItemId: deleted.evidenceItemId,
      });
    },
  );

  app.delete<{ Params: { enterpriseId: string; itemId: string } }>(
    '/api/enterprises/:enterpriseId/evidence/:itemId',
    async (request, reply) => {
      const { enterpriseId, itemId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
      const deleted = await deleteUnreferencedEvidence(deps.db, {
        enterpriseId,
        itemId,
        userId: user.id,
      });
      for (const objectKey of deleted.deletedObjectKeys) {
        await deps.storage.deleteObject(objectKey).catch(() => undefined);
      }
      return reply.send({ deletedId: deleted.deletedId });
    },
  );

  app.post<{ Params: { enterpriseId: string; itemId: string } }>(
    '/api/enterprises/:enterpriseId/evidence/:itemId/files',
    async (request, reply) => {
      const { enterpriseId, itemId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');

      if (!Buffer.isBuffer(request.body)) {
        throw new DomainError('VALIDATION_ERROR', '请使用 application/octet-stream 上传文件内容', {
          operation: 'evidence.file.upload',
        });
      }

      const body = request.body;
      const rawName = decodeHeaderFilename(request.headers['x-file-name']);
      const rawMime = String(request.headers['x-file-mime'] ?? 'application/octet-stream');
      const { safeFilename, normalizedMime } = validateEvidenceUpload({
        filename: rawName,
        mimeType: rawMime,
        sizeBytes: body.length,
      });

      await assertEvidenceItemActive(deps.db, enterpriseId, itemId);

      const fileId = randomUUID();
      const sha256 = createHash('sha256').update(body).digest('hex');
      const objectKey = buildEvidenceObjectKey(enterpriseId, itemId, fileId, safeFilename);

      await deps.storage.putObject({
        key: objectKey,
        body,
        contentType: normalizedMime,
        sha256,
      });

      try {
        const file = await attachEvidenceFileRecord(deps.db, {
          id: fileId,
          enterpriseId,
          evidenceItemId: itemId,
          userId: user.id,
          objectKey,
          filename: safeFilename,
          mimeType: normalizedMime,
          sizeBytes: body.length,
          sha256,
        });
        return reply.code(201).send({ file });
      } catch (error) {
        // Compensate S3 upload so failed DB transactions never leave orphan objects behind.
        await deps.storage.deleteObject(objectKey).catch(() => undefined);
        throw error;
      }
    },
  );

  app.get<{ Params: { enterpriseId: string; fileId: string } }>(
    '/api/enterprises/:enterpriseId/evidence/files/:fileId/download',
    async (request, reply) => {
      const { enterpriseId, fileId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const meta = await resolveDownloadableEvidenceFile(deps.db, enterpriseId, fileId);
      const { buffer } = await deps.storage.getObjectBuffer(meta.objectKey);
      const encodedName = encodeURIComponent(meta.filename);

      return reply
        .header('content-type', meta.mimeType)
        .header('content-disposition', `attachment; filename*=UTF-8''${encodedName}`)
        .header('x-content-type-options', 'nosniff')
        .header('x-evidence-sha256', meta.sha256)
        .send(buffer);
    },
  );

  app.post<{ Params: { enterpriseId: string; itemId: string } }>(
    '/api/enterprises/:enterpriseId/evidence/:itemId/revoke',
    async (request, reply) => {
      const { enterpriseId, itemId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
      const input = parseOrThrow(revokeEvidenceItemSchema, request.body, 'evidence.revoke');
      const result = await revokeEvidenceItemWithCascade(deps.db, {
        enterpriseId,
        itemId,
        userId: user.id,
        reason: input.reason,
      });

      await deps.redis.publishEvidenceRevoked({
        enterpriseId,
        evidenceItemId: result.item.id,
        code: result.item.code,
        affectedProjectCodes: result.affectedProjectCodes,
      });
      await deps.companyEvents?.emitProductOrEvidenceChange({
        enterpriseId,
        action: 'evidence_revoked',
        title: `高危：证据已撤回 · ${result.item.code}`,
        summary: `已级联影响 ${result.affectedProjectCodes.length} 个项目，原因：${input.reason}`,
        affectedCount: result.affectedProjectCodes.length,
      });

      return reply.send(result);
    },
  );
}
