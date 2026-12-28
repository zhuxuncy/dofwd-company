import { createHash, randomUUID } from 'node:crypto';
import {
  chatCardActionSchema,
  createChatRoomSchema,
  createMemberTaskSchema,
  DomainError,
  handoffToHqSchema,
  launchCampaignRelaySchema,
  parseChatMentionsAndCommand,
  postChatMessageSchema,
  updateChatRoomSchema,
  updateMemberTaskSchema,
  type AiRoleKey,
  type ChatMentionEntry,
  type ChatMessageAttachment,
  type WorkspaceItemType,
} from '@dofwd-company/contracts';
import {
  campaigns,
  dshChatSessionBindings,
  enterpriseMemberships,
  users,
  type AppDatabase,
} from '@dofwd-company/db';
import {
  assertChatAttachmentKeyInRoom,
  assertRoomAccess,
  attachWorkspaceFileRecord,
  backfillManualAction,
  buildChatAttachmentMetaKey,
  buildChatAttachmentObjectKey,
  buildWorkspaceFileObjectKey,
  createCampaignRoom,
  createMemberTask,
  createWorkspaceItem,
  deleteChatMessage,
  deleteMemberTask,
  deleteOrArchiveChatRoom,
  evaluateHumanReviewAuthority,
  getChatMessageById,
  getUnifiedActionInbox,
  listCompanyRoomsForUser,
  listMemberTaskQueue,
  listRoomMessagesPage,
  markRoomRead,
  openOrCreateDmRoom,
  postAiRoleMessage,
  postHumanMessage,
  postSystemRoomMessage,
  publishCampaignAction,
  submitReviewVerdict,
  updateChatMessageCardPayload,
  updateChatRoom,
  updateMemberTask,
  updateMessageCardPayload,
  validateChatAttachmentUpload,
} from '@dofwd-company/governance';
import { and, count, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { requireEnterpriseMember, requireEnterprisePermission } from '../plugins/auth.js';
import {
  attachMessageMentions,
  buildReviewRequestPayload,
  completeVideoStoryboardRelay,
  executeContentAndGrowthRelay,
  handoffDeliverableToHq,
  launchCampaignRelay,
  resolveHandoffPeople,
  reviseCampaignFromRejection,
  stopCampaignRelay,
  type PositioningBrief,
  type RelayCostByCurrency,
  type StoryboardShotPlan,
} from '../services/campaign-relay.js';
import type { ChatEventBus } from '../services/chat-events.js';
import type { CompanyEventEmitter } from '../services/company-event-emitter.js';
import {
  executeAiAssignedTask,
  orchestrateAfterHumanMessage,
  resolveTriggeredAiRoles,
} from '../services/chat-orchestrator.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import type { RedisService } from '../services/redis.js';
import type { StorageService } from '../services/s3.js';
import { parseOrThrow } from '../utils/validate.js';

const POSITIONING_AUTO_REPLY_RE =
  /(定位|策略|受众|人群|痛点|卖点|选题|竞品|差异化|破局|市场|价值主张|slogan|positioning|strategy|audience)/i;

function resolveSoloHqAutoRole(content: string): AiRoleKey {
  return POSITIONING_AUTO_REPLY_RE.test(content) ? 'role_a07' : 'role_a04';
}

export function registerChatRoutes(
  app: FastifyInstance,
  deps: {
    db: AppDatabase;
    redis: RedisService;
    gateway: ModelGatewayClient;
    storage: StorageService;
    chatEvents: ChatEventBus;
    companyEvents?: CompanyEventEmitter;
  },
): void {
  const replyLegacyRetired = (reply: import('fastify').FastifyReply, operation: string) =>
    reply.code(410).send({
      code: 'LEGACY_IM_RETIRED',
      operation,
      message: '旧 IM 群聊/私聊与接力写入入口已下线（REQ-047），请使用任务线程工作台与九岗治理工具。历史记录仅保留只读归档。',
    });

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/chat/rooms',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const data = await listCompanyRoomsForUser(deps.db, enterpriseId, user.id);
      return reply.send(data);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/chat/rooms',
    async (request, reply) => {
      await requireEnterpriseMember(request, deps, request.params.enterpriseId, 'member');
      return replyLegacyRetired(reply, 'chat.room.create');
    },
  );

  app.patch<{ Params: { enterpriseId: string; roomId: string } }>(
    '/api/enterprises/:enterpriseId/chat/rooms/:roomId',
    async (request, reply) => {
      await requireEnterpriseMember(request, deps, request.params.enterpriseId, 'member');
      return replyLegacyRetired(reply, 'chat.room.update');
    },
  );

  app.delete<{ Params: { enterpriseId: string; roomId: string } }>(
    '/api/enterprises/:enterpriseId/chat/rooms/:roomId',
    async (request, reply) => {
      await requireEnterpriseMember(request, deps, request.params.enterpriseId, 'member');
      return replyLegacyRetired(reply, 'chat.room.delete');
    },
  );

  app.delete<{ Params: { enterpriseId: string; messageId: string } }>(
    '/api/enterprises/:enterpriseId/chat/messages/:messageId',
    async (request, reply) => {
      await requireEnterpriseMember(request, deps, request.params.enterpriseId, 'member');
      return replyLegacyRetired(reply, 'chat.message.delete');
    },
  );

  app.get<{
    Params: { enterpriseId: string; roomId: string };
    Querystring: {
      limit?: string;
      before?: string;
      beforeId?: string;
      after?: string;
      afterId?: string;
    };
  }>(
    '/api/enterprises/:enterpriseId/chat/rooms/:roomId/messages',
    async (request, reply) => {
      const { enterpriseId, roomId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const limit = request.query.limit ? Number(request.query.limit) : 40;
      const before = request.query.before ? new Date(request.query.before) : undefined;
      const after = request.query.after ? new Date(request.query.after) : undefined;
      const uuidCheck = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const beforeId =
        request.query.beforeId && uuidCheck.test(request.query.beforeId)
          ? request.query.beforeId
          : undefined;
      const afterId =
        request.query.afterId && uuidCheck.test(request.query.afterId)
          ? request.query.afterId
          : undefined;
      const page = await listRoomMessagesPage(deps.db, {
        enterpriseId,
        roomId,
        userId: user.id,
        limit: Number.isFinite(limit) ? limit : 40,
        beforeCreatedAt: before && !Number.isNaN(before.getTime()) ? before : undefined,
        beforeId,
        afterCreatedAt: after && !Number.isNaN(after.getTime()) ? after : undefined,
        afterId,
      });
      return reply.send(page);
    },
  );

  app.post<{ Params: { enterpriseId: string; roomId: string } }>(
    '/api/enterprises/:enterpriseId/chat/rooms/:roomId/attachments',
    async (request, reply) => {
      const { enterpriseId, roomId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      await assertRoomAccess(deps.db, enterpriseId, roomId, user.id);

      if (!Buffer.isBuffer(request.body)) {
        throw new DomainError('VALIDATION_ERROR', '请使用 application/octet-stream 上传附件内容', {
          operation: 'chat.attachment.upload',
        });
      }

      const rawHeaderName = Array.isArray(request.headers['x-file-name'])
        ? request.headers['x-file-name'][0]
        : request.headers['x-file-name'];
      let decodedName = 'attachment';
      if (rawHeaderName) {
        try {
          decodedName = decodeURIComponent(rawHeaderName);
        } catch {
          decodedName = rawHeaderName;
        }
      }
      const rawMime = String(request.headers['x-file-mime'] ?? 'application/octet-stream');
      const { safeFilename, normalizedMime, kind } = validateChatAttachmentUpload({
        filename: decodedName,
        mimeType: rawMime,
        sizeBytes: request.body.length,
      });

      const fileId = randomUUID();
      const sha256 = createHash('sha256').update(request.body).digest('hex');
      const objectKey = buildChatAttachmentObjectKey(enterpriseId, roomId, fileId, safeFilename);
      const metaKey = buildChatAttachmentMetaKey(enterpriseId, roomId, fileId);

      await deps.storage.putObject({
        key: objectKey,
        body: request.body,
        contentType: normalizedMime,
        sha256,
      });
      await deps.storage.putObject({
        key: metaKey,
        body: Buffer.from(
          JSON.stringify({
            fileId,
            enterpriseId,
            roomId,
            uploaderUserId: user.id,
            filename: safeFilename,
            mimeType: normalizedMime,
            sizeBytes: request.body.length,
            kind,
            sha256,
            objectKey,
            createdAt: new Date().toISOString(),
          }),
        ),
        contentType: 'application/json',
        sha256: '',
      });

      const attachment: ChatMessageAttachment = {
        fileId,
        filename: safeFilename,
        mimeType: normalizedMime,
        sizeBytes: request.body.length,
        kind,
        url: `/api/enterprises/${enterpriseId}/chat/rooms/${roomId}/attachments/${fileId}`,
      };
      return reply.code(201).send({ attachment });
    },
  );

  app.get<{
    Params: { enterpriseId: string; roomId: string; fileId: string };
    Querystring: { download?: string };
  }>(
    '/api/enterprises/:enterpriseId/chat/rooms/:roomId/attachments/:fileId',
    async (request, reply) => {
      const { enterpriseId, roomId, fileId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      await assertRoomAccess(deps.db, enterpriseId, roomId, user.id);

      if (!/^[0-9a-f-]{8,64}$/i.test(fileId)) {
        throw new DomainError('NOT_FOUND', '对话附件不存在或已过期', {
          operation: 'chat.attachment.download',
        });
      }

      let meta: {
        enterpriseId: string;
        roomId: string;
        objectKey: string;
        filename: string;
        mimeType: string;
        kind: string;
        sha256: string;
      };
      try {
        const { buffer: metaBuf } = await deps.storage.getObjectBuffer(
          buildChatAttachmentMetaKey(enterpriseId, roomId, fileId),
        );
        meta = JSON.parse(metaBuf.toString('utf8'));
      } catch {
        // Fallback preserves readability for MCP chat images persisted before `.meta.json` was written.
        const prefix = `enterprises/${enterpriseId}/chat/${roomId}/${fileId}-`;
        const keys = await deps.storage.listObjectKeys(prefix, 5).catch(() => []);
        const matchedKey = keys.find((key) => !key.endsWith('.meta.json'));
        if (!matchedKey) {
          throw new DomainError('NOT_FOUND', '对话附件不存在或已过期', {
            operation: 'chat.attachment.download',
          });
        }
        const rawSuffix = matchedKey.startsWith(prefix) ? matchedKey.slice(prefix.length) : '';
        const filename = rawSuffix || `${fileId}.png`;
        const lower = filename.toLowerCase();
        const inferred: { mimeType: string; kind: string } = lower.endsWith('.png')
          ? { mimeType: 'image/png', kind: 'image' }
          : lower.endsWith('.jpg') || lower.endsWith('.jpeg')
            ? { mimeType: 'image/jpeg', kind: 'image' }
            : lower.endsWith('.webp')
              ? { mimeType: 'image/webp', kind: 'image' }
              : lower.endsWith('.mp4')
                ? { mimeType: 'video/mp4', kind: 'video' }
                : lower.endsWith('.mp3')
                  ? { mimeType: 'audio/mpeg', kind: 'audio' }
                  : lower.endsWith('.wav')
                    ? { mimeType: 'audio/wav', kind: 'audio' }
                    : { mimeType: 'application/octet-stream', kind: 'file' };
        meta = {
          enterpriseId,
          roomId,
          objectKey: matchedKey,
          filename,
          mimeType: inferred.mimeType,
          kind: inferred.kind,
          sha256: '',
        };
      }

      if (meta.enterpriseId !== enterpriseId || meta.roomId !== roomId) {
        throw new DomainError('FORBIDDEN', '无权访问其他会话的附件', {
          operation: 'chat.attachment.download',
        });
      }
      assertChatAttachmentKeyInRoom(meta.objectKey, enterpriseId, roomId);

      const { buffer } = await deps.storage.getObjectBuffer(meta.objectKey);
      const encodedName = encodeURIComponent(meta.filename);
      const forceDownload = request.query.download === '1';
      const disposition =
        !forceDownload && (meta.kind === 'image' || meta.kind === 'audio' || meta.kind === 'video')
          ? 'inline'
          : 'attachment';

      return reply
        .header('content-type', meta.mimeType)
        .header('content-disposition', `${disposition}; filename*=UTF-8''${encodedName}`)
        .header('x-content-type-options', 'nosniff')
        .header('cache-control', 'private, max-age=3600')
        .send(buffer);
    },
  );

  app.post<{ Params: { enterpriseId: string; roomId: string } }>(
    '/api/enterprises/:enterpriseId/chat/rooms/:roomId/messages',
    async (request, reply) => {
      await requireEnterpriseMember(request, deps, request.params.enterpriseId, 'member');
      return replyLegacyRetired(reply, 'chat.message.post');
    },
  );

  app.post<{ Params: { enterpriseId: string; roomId: string } }>(
    '/api/enterprises/:enterpriseId/chat/rooms/:roomId/read',
    async (request, reply) => {
      await requireEnterpriseMember(request, deps, request.params.enterpriseId, 'member');
      return replyLegacyRetired(reply, 'chat.room.read');
    },
  );

  app.post<{ Params: { enterpriseId: string; messageId: string } }>(
    '/api/enterprises/:enterpriseId/chat/messages/:messageId/card-action',
    async (request, reply) => {
      await requireEnterpriseMember(request, deps, request.params.enterpriseId, 'member');
      return replyLegacyRetired(reply, 'chat.card.action');
    },
  );

  app.post<{ Params: { enterpriseId: string; roomId: string } }>(
    '/api/enterprises/:enterpriseId/chat/rooms/:roomId/launch-campaign-relay',
    async (request, reply) => {
      await requireEnterpriseMember(request, deps, request.params.enterpriseId, 'member');
      return replyLegacyRetired(reply, 'chat.relay.launch');
    },
  );

  app.post<{ Params: { enterpriseId: string; roomId: string } }>(
    '/api/enterprises/:enterpriseId/chat/rooms/:roomId/handoff-to-hq',
    async (request, reply) => {
      await requireEnterpriseMember(request, deps, request.params.enterpriseId, 'member');
      return replyLegacyRetired(reply, 'chat.handoff.hq');
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/chat/inbox',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user, role, permissions, dualReviewEnabled } = await requireEnterpriseMember(
        request,
        deps,
        enterpriseId,
        'member',
      );
      const inbox = await getUnifiedActionInbox(deps.db, {
        enterpriseId,
        userId: user.id,
        role,
        permissions,
        dualReviewEnabled,
      });
      const campIds = [
        ...new Set(
          inbox.items
            .map((it) => it.campaignId)
            .filter((v): v is string => typeof v === 'string' && v.length > 0),
        ),
      ];
      const threadByCampaign = new Map<string, string>();
      if (campIds.length > 0) {
        const rows = await deps.db
          .select({
            id: dshChatSessionBindings.id,
            linkedCampaignId: dshChatSessionBindings.linkedCampaignId,
            visibility: dshChatSessionBindings.visibility,
            ownerUserId: dshChatSessionBindings.ownerUserId,
          })
          .from(dshChatSessionBindings)
          .where(
            and(
              eq(dshChatSessionBindings.enterpriseId, enterpriseId),
              eq(dshChatSessionBindings.roomKind, 'thread'),
              inArray(dshChatSessionBindings.linkedCampaignId, campIds),
            ),
          )
          .orderBy(desc(dshChatSessionBindings.updatedAt));
        for (const r of rows) {
          if (!r.linkedCampaignId || threadByCampaign.has(r.linkedCampaignId)) continue;
          const visible =
            role === 'owner' || r.visibility === 'team' || r.ownerUserId === user.id;
          if (visible) {
            threadByCampaign.set(r.linkedCampaignId, r.id);
          }
        }
      }
      const enrichItem = <T extends (typeof inbox.items)[number]>(item: T) => ({
        ...item,
        linkedThreadId:
          item.linkedThreadId ??
          (item.campaignId ? (threadByCampaign.get(item.campaignId) ?? null) : null),
      });
      return reply.send({
        ...inbox,
        items: inbox.items.map(enrichItem),
        buckets: {
          pendingConfirm: inbox.buckets.pendingConfirm.map(enrichItem),
          pendingReview: inbox.buckets.pendingReview.map(enrichItem),
          pendingPublish: inbox.buckets.pendingPublish.map(enrichItem),
          assignedTask: inbox.buckets.assignedTask.map(enrichItem),
        },
      });
    },
  );

  /* --- Bi-directional Member Task Queue --- */

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/chat/my-tasks',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const queue = await listMemberTaskQueue(deps.db, enterpriseId, user.id);
      return reply.send(queue);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/chat/tasks',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(createMemberTaskSchema, request.body, 'chat.task.create');

      const created = await createMemberTask(deps.db, {
        enterpriseId,
        assignerUserId: user.id,
        title: input.title,
        description: input.description,
        priority: input.priority,
        assigneeType: input.assigneeType,
        assigneeUserId: input.assigneeUserId ?? null,
        assigneeRoleKey: input.assigneeRoleKey ?? null,
        sourceRoomId: input.roomId ?? null,
        linkedCampaignId: input.linkedCampaignId ?? null,
        dueAt: input.dueAt ?? null,
      });

      await deps.chatEvents.publish(enterpriseId, 'task.updated', { task: created.task });
      await deps.companyEvents?.emitInboxOrApprovalEvent({
        enterpriseId,
        targetUserId: created.task.assigneeType === 'human' ? created.task.assigneeUserId : null,
        eventCode: 'task.assigned',
        severity: created.task.priority === 'urgent' ? 'important' : 'info',
        mood: 'waiting',
        title: `新待办：${created.task.title}`,
        summary:
          created.task.priority === 'urgent'
            ? '这是一项紧急待办，请尽快处理。'
            : created.task.description?.slice(0, 120) || '已加入「待我处理」清单。',
        targetHref: `/app/c/${enterpriseId}`,
      });
      if (created.message) {
        await deps.chatEvents.publish(enterpriseId, 'message.created', {
          roomId: created.message.roomId,
          message: created.message,
        });
        await deps.chatEvents.publish(enterpriseId, 'unread.updated', {
          roomId: created.message.roomId,
        });
      }

      // REQ-047: Member tasks stay in `todo` (created) until explicitly accepted & executed
      // under nine-role governance. Legacy chat-orchestrator auto-mark-done is retired.
      return reply.code(201).send({ task: created.task, message: created.message });
    },
  );

  app.patch<{ Params: { enterpriseId: string; taskId: string } }>(
    '/api/enterprises/:enterpriseId/chat/tasks/:taskId',
    async (request, reply) => {
      const { enterpriseId, taskId } = request.params;
      const { user, role } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(updateMemberTaskSchema, request.body, 'chat.task.update');
      const updated = await updateMemberTask(deps.db, {
        enterpriseId,
        taskId,
        actorUserId: user.id,
        actorRole: role,
        status: input.status,
        title: input.title,
        description: input.description,
        priority: input.priority,
        assigneeType: input.assigneeType,
        assigneeUserId: input.assigneeUserId,
        assigneeRoleKey: input.assigneeRoleKey,
        dueAt: input.dueAt,
        resultSummary: input.resultSummary,
      });
      await deps.chatEvents.publish(enterpriseId, 'task.updated', { task: updated.task });
      if (input.status === 'done') {
        await deps.companyEvents?.emitInboxOrApprovalEvent({
          enterpriseId,
          targetUserId: updated.task.assigneeType === 'human' ? updated.task.assigneeUserId : null,
          eventCode: 'task.completed',
          severity: 'info',
          mood: 'celebrate',
          title: `已完成：${updated.task.title}`,
          summary: updated.task.resultSummary?.slice(0, 120) || '任务已勾选完成。',
          targetHref: `/app/c/${enterpriseId}`,
        });
      }
      if (updated.updatedMessage) {
        await deps.chatEvents.publish(enterpriseId, 'card.updated', {
          roomId: updated.updatedMessage.roomId,
          message: updated.updatedMessage,
        });
      }
      return reply.send({ task: updated.task, message: updated.updatedMessage });
    },
  );

  app.delete<{ Params: { enterpriseId: string; taskId: string } }>(
    '/api/enterprises/:enterpriseId/chat/tasks/:taskId',
    async (request, reply) => {
      const { enterpriseId, taskId } = request.params;
      const { user, role } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const deleted = await deleteMemberTask(deps.db, {
        enterpriseId,
        taskId,
        userId: user.id,
        role,
      });
      await deps.chatEvents.publish(enterpriseId, 'task.updated', {
        deletedTaskId: deleted.id,
        roomId: deleted.sourceRoomId,
      });
      return reply.send({
        deletedId: deleted.id,
        sourceRoomId: deleted.sourceRoomId,
        sourceMessageId: deleted.sourceMessageId,
      });
    },
  );

  /* --- Server-Sent Events (SSE) Real-Time Stream --- */

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/chat/stream',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');

      reply.hijack();
      const raw = reply.raw;
      raw.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });

      const writeFrame = (eventName: string, data: unknown) => {
        if (raw.writableEnded || raw.destroyed) return;
        raw.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      writeFrame('ready', { enterpriseId, userId: user.id, timestamp: new Date().toISOString() });

      const unsubscribe = await deps.chatEvents.subscribe(enterpriseId, (event) => {
        if (event.type === 'company.event') {
          const inner = (event.payload as { event?: { targetUserId?: string | null } }).event;
          if (inner?.targetUserId && inner.targetUserId !== user.id) {
            return;
          }
        }
        writeFrame(event.type, event);
      });

      const heartbeat = setInterval(() => {
        if (raw.writableEnded || raw.destroyed) return;
        raw.write(': keepalive\n\n');
      }, 20_000);

      request.raw.on('close', () => {
        clearInterval(heartbeat);
        unsubscribe();
        if (!raw.writableEnded) {
          raw.end();
        }
      });
    },
  );
}
