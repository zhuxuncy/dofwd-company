import { createHash, randomUUID } from 'node:crypto';
import {
  AI_ROLE_SPEC_MAP,
  createWorkspaceItemSchema,
  DomainError,
  parseChatMentionsAndCommand,
  promoteWorkspaceItemToKnowledgeSchema,
  shareWorkspaceItemToChatSchema,
  updateWorkspaceItemSchema,
  updateWorkspaceSharingSchema,
  workspaceItemsQuerySchema,
} from '@dofwd-company/contracts';
import type { AppDatabase } from '@dofwd-company/db';
import {
  assertCanManageWorkspaceItem,
  assertRoomAccess,
  attachWorkspaceFileRecord,
  buildWorkspaceFileObjectKey,
  bulkDeleteWorkspaceItems,
  createKnowledgeDoc,
  createWorkspaceItem,
  deleteWorkspaceFileRecord,
  deleteWorkspaceItem,
  getVisibleWorkspaceItemById,
  getWorkspaceDirectory,
  listVisibleWorkspaceItems,
  openOrCreateDmRoom,
  postHumanMessage,
  resolveWorkspaceFileForDownload,
  updateWorkspaceItem,
  updateWorkspaceItemSharing,
  validateEvidenceUpload,
} from '@dofwd-company/governance';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireEnterpriseMember, requireEnterprisePermission } from '../plugins/auth.js';
import type { ChatEventBus } from '../services/chat-events.js';
import { orchestrateAfterHumanMessage } from '../services/chat-orchestrator.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import type { RedisService } from '../services/redis.js';
import type { StorageService } from '../services/s3.js';
import { parseOrThrow } from '../utils/validate.js';

function decodeHeaderFilename(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return 'workspace-file';
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function registerWorkspaceRoutes(
  app: FastifyInstance,
  deps: {
    db: AppDatabase;
    redis: RedisService;
    storage: StorageService;
    chatEvents: ChatEventBus;
    gateway: ModelGatewayClient;
  },
): void {
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/workspaces/directory',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user, role } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const entries = await getWorkspaceDirectory(deps.db, enterpriseId, { userId: user.id, role });
      return reply.send({ entries });
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/workspaces/items',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user, role } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const query = parseOrThrow(workspaceItemsQuerySchema, request.query, 'workspace.items.list');
      const items = await listVisibleWorkspaceItems(deps.db, enterpriseId, { userId: user.id, role }, query);
      return reply.send({ items });
    },
  );

  app.get<{ Params: { enterpriseId: string; itemId: string } }>(
    '/api/enterprises/:enterpriseId/workspaces/items/:itemId',
    async (request, reply) => {
      const { enterpriseId, itemId } = request.params;
      const { user, role } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const item = await getVisibleWorkspaceItemById(deps.db, enterpriseId, itemId, {
        userId: user.id,
        role,
      });
      return reply.send({ item });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/workspaces/items',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user, role } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(createWorkspaceItemSchema, request.body, 'workspace.item.create');
      const item = await createWorkspaceItem(deps.db, {
        enterpriseId,
        viewer: { userId: user.id, role },
        ownerType: input.ownerType,
        ownerRoleKey: input.ownerRoleKey,
        itemType: input.itemType,
        title: input.title,
        summary: input.summary,
        content: input.content,
        tags: input.tags,
        sourceCampaignId: input.sourceCampaignId ?? null,
      });
      return reply.code(201).send({ item });
    },
  );

  app.patch<{ Params: { enterpriseId: string; itemId: string } }>(
    '/api/enterprises/:enterpriseId/workspaces/items/:itemId',
    async (request, reply) => {
      const { enterpriseId, itemId } = request.params;
      const { user, role } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const patch = parseOrThrow(updateWorkspaceItemSchema, request.body, 'workspace.item.update');
      const item = await updateWorkspaceItem(deps.db, enterpriseId, itemId, { userId: user.id, role }, patch);
      return reply.send({ item });
    },
  );

  app.put<{ Params: { enterpriseId: string; itemId: string } }>(
    '/api/enterprises/:enterpriseId/workspaces/items/:itemId/sharing',
    async (request, reply) => {
      const { enterpriseId, itemId } = request.params;
      const { user, role } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(updateWorkspaceSharingSchema, request.body, 'workspace.item.share');
      const item = await updateWorkspaceItemSharing(
        deps.db,
        enterpriseId,
        itemId,
        { userId: user.id, role },
        input,
      );
      return reply.send({ item });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/workspaces/items/bulk-delete',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user, role } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const body = parseOrThrow(
        z.object({
          itemIds: z.array(z.string().uuid('条目编号格式无效')).min(1).max(100),
        }),
        request.body,
        'workspace.item.bulk_delete',
      );
      const result = await bulkDeleteWorkspaceItems(deps.db, enterpriseId, body.itemIds, {
        userId: user.id,
        role,
      });
      await Promise.all(
        result.objectKeys.map((key) => deps.storage.deleteObject(key).catch(() => undefined)),
      );
      return reply.send({ deletedIds: result.deletedIds, deletedCount: result.deletedCount });
    },
  );

  app.delete<{ Params: { enterpriseId: string; itemId: string } }>(
    '/api/enterprises/:enterpriseId/workspaces/items/:itemId',
    async (request, reply) => {
      const { enterpriseId, itemId } = request.params;
      const { user, role } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const result = await deleteWorkspaceItem(deps.db, enterpriseId, itemId, { userId: user.id, role });
      await Promise.all(
        result.objectKeys.map((key) => deps.storage.deleteObject(key).catch(() => undefined)),
      );
      return reply.send({ deletedId: result.deletedId });
    },
  );

  app.post<{ Params: { enterpriseId: string; itemId: string } }>(
    '/api/enterprises/:enterpriseId/workspaces/items/:itemId/files',
    async (request, reply) => {
      const { enterpriseId, itemId } = request.params;
      const { user, role } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const viewer = { userId: user.id, role };

      await assertCanManageWorkspaceItem(deps.db, enterpriseId, itemId, viewer);

      if (!Buffer.isBuffer(request.body)) {
        throw new DomainError('VALIDATION_ERROR', '请使用 application/octet-stream 上传文件内容', {
          operation: 'workspace.file.upload',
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

      const fileId = randomUUID();
      const sha256 = createHash('sha256').update(body).digest('hex');
      const objectKey = buildWorkspaceFileObjectKey(enterpriseId, itemId, fileId, safeFilename);

      await deps.storage.putObject({
        key: objectKey,
        body,
        contentType: normalizedMime,
        sha256,
      });

      try {
        const file = await attachWorkspaceFileRecord(deps.db, {
          id: fileId,
          enterpriseId,
          itemId,
          viewer,
          filename: safeFilename,
          objectKey,
          mimeType: normalizedMime,
          sizeBytes: body.length,
          sha256,
        });
        return reply.code(201).send({ file });
      } catch (error) {
        // Compensate S3 upload so DB failures never leave orphan workspace objects.
        await deps.storage.deleteObject(objectKey).catch(() => undefined);
        throw error;
      }
    },
  );

  app.get<{ Params: { enterpriseId: string; itemId: string; fileId: string } }>(
    '/api/enterprises/:enterpriseId/workspaces/items/:itemId/files/:fileId/download',
    async (request, reply) => {
      const { enterpriseId, itemId, fileId } = request.params;
      const { user, role } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const meta = await resolveWorkspaceFileForDownload(deps.db, enterpriseId, itemId, fileId, {
        userId: user.id,
        role,
      });
      const { buffer } = await deps.storage.getObjectBuffer(meta.objectKey);
      const encodedName = encodeURIComponent(meta.filename);

      return reply
        .header('content-type', meta.mimeType)
        .header('content-disposition', `attachment; filename*=UTF-8''${encodedName}`)
        .header('x-content-type-options', 'nosniff')
        .header('x-workspace-sha256', meta.sha256)
        .send(buffer);
    },
  );

  app.delete<{ Params: { enterpriseId: string; itemId: string; fileId: string } }>(
    '/api/enterprises/:enterpriseId/workspaces/items/:itemId/files/:fileId',
    async (request, reply) => {
      const { enterpriseId, itemId, fileId } = request.params;
      const { user, role } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const result = await deleteWorkspaceFileRecord(deps.db, enterpriseId, itemId, fileId, {
        userId: user.id,
        role,
      });
      await deps.storage.deleteObject(result.objectKey).catch(() => undefined);
      return reply.send({ deletedId: result.deletedId });
    },
  );

  app.post<{ Params: { enterpriseId: string; itemId: string } }>(
    '/api/enterprises/:enterpriseId/workspaces/items/:itemId/send-to-chat',
    async (request, reply) => {
      const { enterpriseId, itemId } = request.params;
      const { user, role, permissions } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(shareWorkspaceItemToChatSchema, request.body, 'workspace.item.send_to_chat');
      const item = await getVisibleWorkspaceItemById(deps.db, enterpriseId, itemId, {
        userId: user.id,
        role,
      });

      const room = input.roomId
        ? await assertRoomAccess(deps.db, enterpriseId, input.roomId, user.id)
        : await openOrCreateDmRoom(deps.db, {
            enterpriseId,
            userId: user.id,
            kind: 'dm_ai',
            roleKey: input.targetAiRoleKey!,
          });

      const baseNote = input.note.trim() || `分享了文件「${item.title}」`;
      const needsMentionPrefix =
        input.triggerAi &&
        room.kind !== 'dm_ai' &&
        Boolean(input.targetAiRoleKey) &&
        !baseNote.includes(`@${AI_ROLE_SPEC_MAP[input.targetAiRoleKey!].name}`);
      const content = needsMentionPrefix
        ? `@${AI_ROLE_SPEC_MAP[input.targetAiRoleKey!].name} ${baseNote}`
        : baseNote;

      const parsed = parseChatMentionsAndCommand(content, []);
      const posted = await postHumanMessage(deps.db, {
        enterpriseId,
        roomId: room.id,
        userId: user.id,
        content,
        mentions: parsed.mentions,
        mentionedHumanUserIds: parsed.humanUserIds,
        cardType: 'workspace_item',
        cardPayload: {
          itemId: item.id,
          title: item.title,
          summary: item.summary,
          itemType: item.itemType,
          visibility: item.visibility,
          ownerLabel: item.ownerLabel,
          fileCount: item.files.length,
        },
      });
      await deps.chatEvents.publish(enterpriseId, 'message.created', {
        roomId: room.id,
        message: posted.message,
      });
      await deps.chatEvents.publish(enterpriseId, 'unread.updated', { roomId: room.id });

      const orchestratorDeps = {
        db: deps.db,
        gateway: deps.gateway,
        storage: deps.storage,
        chatEvents: deps.chatEvents,
      };
      if (input.triggerAi && (room.kind === 'dm_ai' || parsed.aiRoleKeys.length > 0)) {
        if (input.syncAi) {
          const aiMessages = await orchestrateAfterHumanMessage(orchestratorDeps, {
            enterpriseId,
            room,
            user,
            userRole: role,
            permissions,
            message: posted.message,
            parsed,
            workspaceItemIds: [item.id],
          });
          return reply.code(201).send({ roomId: room.id, message: posted.message, aiMessages });
        }
        void orchestrateAfterHumanMessage(orchestratorDeps, {
          enterpriseId,
          room,
          user,
          userRole: role,
          permissions,
          message: posted.message,
          parsed,
          workspaceItemIds: [item.id],
        }).catch(() => undefined);
      }

      return reply.code(201).send({ roomId: room.id, message: posted.message, aiMessages: [] });
    },
  );

  app.post<{ Params: { enterpriseId: string; itemId: string } }>(
    '/api/enterprises/:enterpriseId/workspaces/items/:itemId/promote-knowledge',
    async (request, reply) => {
      const { enterpriseId, itemId } = request.params;
      const { user, role } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
      const item = await getVisibleWorkspaceItemById(deps.db, enterpriseId, itemId, {
        userId: user.id,
        role,
      });
      const input = parseOrThrow(
        promoteWorkspaceItemToKnowledgeSchema,
        request.body,
        'workspace.item.promote_knowledge',
      );
      const doc = await createKnowledgeDoc(deps.db, {
        enterpriseId,
        userId: user.id,
        title: input.title ?? item.title,
        category: input.category,
        summary: input.summary ?? item.summary,
        content: item.content || item.summary || item.title,
        roleKeys: input.roleKeys,
        tags: [...new Set([...item.tags, 'from-workspace'])].slice(0, 12),
      });
      return reply.code(201).send({ doc });
    },
  );
}
