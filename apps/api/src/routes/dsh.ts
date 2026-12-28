import {
  AI_ROLE_KEYS,
  computeModelDefaults,
  deriveModelCapabilities,
  DomainError,
  dshProviderRouteFor,
  getModelReasoningProfile,
  normalizeModelDefaultMode,
  type ModelProviderScope,
  type SavedModelDefaults,
} from '@dofwd-company/contracts';
import {
  chatRooms,
  dshChatSessionBindings,
  enterpriseModelDefaults,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { COORDINATOR_PRESET_ID, loadCompanyEnabledModels, ROLE_PRESET_ID } from '../dsh/config.js';
import { requireEnterpriseMember } from '../plugins/auth.js';
import type { CompanyDshManager } from '../dsh/manager.js';
import { handleCompanyDshMcp } from '../dsh/mcp.js';
import { proxyDshHttpRequest } from '../dsh/proxy.js';
import type { ChatEventBus } from '../services/chat-events.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import type { RedisService } from '../services/redis.js';
import type { StorageService } from '../services/s3.js';
import { parseOrThrow } from '../utils/validate.js';

const uuidSchema = z.string().uuid('企业或房间标识无效');

const bindSessionSchema = z.object({
  roomId: z.string().uuid(),
  roleKey: z.enum(AI_ROLE_KEYS),
  dshSessionId: z.string().trim().min(1).max(200),
});

const newTopicSchema = z.object({
  roomId: z.string().uuid(),
  roleKey: z.enum(AI_ROLE_KEYS),
  dshSessionId: z.string().trim().min(1).max(200),
  topicLabel: z.string().trim().max(120).optional(),
});

export function registerDshRoutes(
  app: FastifyInstance,
  deps: {
    db: AppDatabase;
    redis: RedisService;
    dsh: CompanyDshManager;
    gateway: ModelGatewayClient;
    storage: StorageService;
    chatEvents: ChatEventBus;
    sessionSecret: string;
  },
): void {
  const authDeps = { db: deps.db, redis: deps.redis };

  app.post('/api/dsh/mcp', async (request, reply) => {
    return handleCompanyDshMcp(request, reply, {
      db: deps.db,
      dsh: deps.dsh,
      gateway: deps.gateway,
      storage: deps.storage,
      chatEvents: deps.chatEvents,
      sessionSecret: deps.sessionSecret,
    });
  });

  app.get('/api/enterprises/:enterpriseId/dsh/status', async (request) => {
    const enterpriseId = parseOrThrow(uuidSchema, (request.params as { enterpriseId: string }).enterpriseId, 'dsh.status');
    await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
    return { status: await deps.dsh.status(enterpriseId) };
  });

  app.get('/api/enterprises/:enterpriseId/dsh/runtime', async (request) => {
    const enterpriseId = parseOrThrow(uuidSchema, (request.params as { enterpriseId: string }).enterpriseId, 'dsh.runtime');
    await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
    const [status, allEnabled, savedRows] = await Promise.all([
      deps.dsh.status(enterpriseId),
      loadCompanyEnabledModels(deps.db, enterpriseId),
      deps.db
        .select()
        .from(enterpriseModelDefaults)
        .where(eq(enterpriseModelDefaults.enterpriseId, enterpriseId)),
    ]);

    const models = allEnabled
      .map((item) => {
        const capabilities = deriveModelCapabilities({
          vendor: item.vendor,
          model: item.defaultModel,
          purposeScope: item.purposeScope,
          reasoningMode: item.reasoningMode,
        });
        const profile = getModelReasoningProfile(item.vendor, item.defaultModel, item.reasoningMode);
        return {
          id: item.id,
          name: item.name,
          scope: item.scope,
          vendor: item.vendor,
          defaultModel: item.defaultModel,
          providerRoute: dshProviderRouteFor(item.providerKind, item.vendor),
          isDefault: item.isDefault,
          reasoningEfforts: profile.efforts ? Object.keys(profile.efforts) : [],
          capabilities,
        };
      })
      .filter((m) => !m.capabilities.mediaOnly);

    const savedRow = savedRows[0];
    const saved: SavedModelDefaults | undefined = savedRow
      ? {
          mode: normalizeModelDefaultMode(savedRow.mode),
          version: savedRow.version,
          choices: {
            chat: savedRow.chatProviderId,
            reasoning: savedRow.reasoningProviderId,
            vision: savedRow.visionProviderId,
            image: savedRow.imageProviderId,
            video: savedRow.videoProviderId,
            audio: savedRow.audioProviderId,
          },
        }
      : undefined;

    const computed = computeModelDefaults(
      models.map((m) => ({
        id: m.id,
        scope: m.scope as ModelProviderScope,
        enabled: true,
        isDefault: m.isDefault,
        isImageDefault: false,
        isVideoDefault: false,
        isAudioDefault: false,
        capabilities: m.capabilities,
      })),
      saved,
    );
    const chosenId = computed.invalidPurposes.includes('chat')
      ? null
      : (computed.effective.chat ?? computed.effective.reasoning ?? models[0]?.id ?? null);
    const chosenModel = chosenId ? models.find((m) => m.id === chosenId) ?? null : null;

    return {
      status,
      models: models.map(({ capabilities: _caps, ...pub }) => pub),
      defaultModel: chosenModel
        ? {
            provider: chosenModel.providerRoute,
            model: chosenModel.id,
            ...(chosenModel.reasoningEfforts.includes('medium') ? { reasoningEffort: 'medium' } : {}),
          }
        : null,
      coordinatorPreset: COORDINATOR_PRESET_ID,
      rolePresets: {
        ...ROLE_PRESET_ID,
        coordinator: COORDINATOR_PRESET_ID,
      },
    };
  });

  app.post('/api/enterprises/:enterpriseId/dsh/wake', async (request) => {
    const enterpriseId = parseOrThrow(uuidSchema, (request.params as { enterpriseId: string }).enterpriseId, 'dsh.wake');
    await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
    await deps.dsh.ensureRunning(enterpriseId);
    return { status: await deps.dsh.status(enterpriseId) };
  });

  app.post('/api/enterprises/:enterpriseId/dsh/sync', async (request) => {
    const enterpriseId = parseOrThrow(uuidSchema, (request.params as { enterpriseId: string }).enterpriseId, 'dsh.sync');
    await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
    const result = await deps.dsh.syncCompanyConfig(enterpriseId);
    return result;
  });

  app.post('/api/enterprises/:enterpriseId/dsh/stop', async (request, reply) => {
    const enterpriseId = parseOrThrow(uuidSchema, (request.params as { enterpriseId: string }).enterpriseId, 'dsh.stop');
    const member = await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
    if (
      member.role !== 'owner' &&
      member.role !== 'admin' &&
      !member.permissions.includes('models:manage')
    ) {
      throw new DomainError('FORBIDDEN', '仅公司负责人、管理员或具备模型管理权限的成员可停止公司 DSH 容器', {
        operation: 'dsh.stop',
      });
    }
    await deps.dsh.stop(enterpriseId);
    return reply.code(204).send();
  });

  app.get('/api/enterprises/:enterpriseId/dsh/sessions', async (request) => {
    const enterpriseId = parseOrThrow(uuidSchema, (request.params as { enterpriseId: string }).enterpriseId, 'dsh.sessions.list');
    const member = await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
    const rows = await deps.db
      .select()
      .from(dshChatSessionBindings)
      .where(eq(dshChatSessionBindings.enterpriseId, enterpriseId))
      .orderBy(desc(dshChatSessionBindings.sequenceNo), desc(dshChatSessionBindings.updatedAt));

    const visible =
      member.role === 'owner'
        ? rows
        : rows.filter((r) => r.roomKind !== 'dm_ai' || r.ownerUserId === member.user.id);
    return { sessions: visible };
  });

  app.post('/api/enterprises/:enterpriseId/dsh/sessions/bind', async (request, reply) => {
    const enterpriseId = parseOrThrow(uuidSchema, (request.params as { enterpriseId: string }).enterpriseId, 'dsh.sessions.bind');
    const member = await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
    const body = parseOrThrow(bindSessionSchema, request.body, 'dsh.sessions.bind');

    const [room] = await deps.db
      .select()
      .from(chatRooms)
      .where(and(eq(chatRooms.id, body.roomId), eq(chatRooms.enterpriseId, enterpriseId)))
      .limit(1);
    if (!room) {
      throw new DomainError('NOT_FOUND', '聊天房间不存在', { operation: 'dsh.sessions.bind' });
    }
    if (room.kind === 'dm_human') {
      throw new DomainError('VALIDATION_ERROR', '真人私聊房间不支持绑定 AI DSH 会话', {
        operation: 'dsh.sessions.bind',
      });
    }
    if (
      room.kind === 'dm_ai' &&
      room.createdByUserId &&
      room.createdByUserId !== member.user.id &&
      member.role !== 'owner'
    ) {
      throw new DomainError('FORBIDDEN', '无权绑定他人的 AI 私聊房间', {
        operation: 'dsh.sessions.bind',
      });
    }

    const [existing] = await deps.db
      .select()
      .from(dshChatSessionBindings)
      .where(
        and(
          eq(dshChatSessionBindings.enterpriseId, enterpriseId),
          eq(dshChatSessionBindings.roomId, room.id),
          eq(dshChatSessionBindings.roleKey, body.roleKey),
          eq(dshChatSessionBindings.status, 'active'),
        ),
      )
      .limit(1);

    if (existing) {
      if (
        existing.roomKind === 'dm_ai' &&
        existing.ownerUserId &&
        existing.ownerUserId !== member.user.id &&
        member.role !== 'owner'
      ) {
        throw new DomainError('FORBIDDEN', '无权修改其他成员的 AI 私聊绑定', {
          operation: 'dsh.sessions.bind',
        });
      }
      return reply.code(200).send({ binding: existing });
    }

    const [inserted] = await deps.db
      .insert(dshChatSessionBindings)
      .values({
        enterpriseId,
        roomId: room.id,
        roomKind: room.kind,
        roleKey: body.roleKey,
        ownerUserId: room.kind === 'dm_ai' ? member.user.id : null,
        lastActorUserId: member.user.id,
        dshSessionId: body.dshSessionId,
        status: 'active',
        sequenceNo: 1,
        topicLabel: '',
      })
      .returning();

    return reply.code(201).send({ binding: inserted });
  });

  app.post('/api/enterprises/:enterpriseId/dsh/sessions/new-topic', async (request, reply) => {
    const enterpriseId = parseOrThrow(uuidSchema, (request.params as { enterpriseId: string }).enterpriseId, 'dsh.sessions.new_topic');
    const member = await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
    const body = parseOrThrow(newTopicSchema, request.body, 'dsh.sessions.new_topic');

    const [room] = await deps.db
      .select()
      .from(chatRooms)
      .where(and(eq(chatRooms.id, body.roomId), eq(chatRooms.enterpriseId, enterpriseId)))
      .limit(1);
    if (!room) {
      throw new DomainError('NOT_FOUND', '聊天房间不存在', { operation: 'dsh.sessions.new_topic' });
    }
    if (room.kind === 'dm_human') {
      throw new DomainError('VALIDATION_ERROR', '真人私聊房间不支持切换 AI 会话话题', {
        operation: 'dsh.sessions.new_topic',
      });
    }
    if (
      room.kind === 'dm_ai' &&
      room.createdByUserId &&
      room.createdByUserId !== member.user.id &&
      member.role !== 'owner'
    ) {
      throw new DomainError('FORBIDDEN', '无权操作他人的 AI 私聊会话', {
        operation: 'dsh.sessions.new_topic',
      });
    }

    const result = await deps.db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(dshChatSessionBindings)
        .where(
          and(
            eq(dshChatSessionBindings.enterpriseId, enterpriseId),
            eq(dshChatSessionBindings.roomId, room.id),
            eq(dshChatSessionBindings.roleKey, body.roleKey),
          ),
        )
        .orderBy(desc(dshChatSessionBindings.sequenceNo));

      for (const row of existingRows) {
        if (
          row.roomKind === 'dm_ai' &&
          row.ownerUserId &&
          row.ownerUserId !== member.user.id &&
          member.role !== 'owner'
        ) {
          throw new DomainError('FORBIDDEN', '无权操作他人的 AI 私聊会话', {
            operation: 'dsh.sessions.new_topic',
          });
        }
      }

      const activeRows = existingRows.filter((r) => r.status === 'active');
      const maxSeq = existingRows.reduce((max, r) => Math.max(max, r.sequenceNo ?? 1), 0);
      const nextSeq = maxSeq + 1;
      const now = new Date();

      if (activeRows.length > 0) {
        await tx
          .update(dshChatSessionBindings)
          .set({ status: 'archived', archivedAt: now, updatedAt: now })
          .where(
            and(
              eq(dshChatSessionBindings.enterpriseId, enterpriseId),
              eq(dshChatSessionBindings.roomId, room.id),
              eq(dshChatSessionBindings.roleKey, body.roleKey),
              eq(dshChatSessionBindings.status, 'active'),
            ),
          );
      }

      const [inserted] = await tx
        .insert(dshChatSessionBindings)
        .values({
          enterpriseId,
          roomId: room.id,
          roomKind: room.kind,
          roleKey: body.roleKey,
          ownerUserId: room.kind === 'dm_ai' ? member.user.id : null,
          lastActorUserId: member.user.id,
          dshSessionId: body.dshSessionId,
          status: 'active',
          sequenceNo: nextSeq,
          topicLabel: body.topicLabel ?? '',
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      return {
        binding: inserted!,
        archivedSessionIds: activeRows.map((r) => r.dshSessionId),
      };
    });

    return reply.code(201).send(result);
  });

  app.all('/api/enterprises/:enterpriseId/dsh/proxy/*', async (request, reply) => {
    const params = request.params as { enterpriseId: string; '*': string };
    const enterpriseId = parseOrThrow(uuidSchema, params.enterpriseId, 'dsh.proxy');
    const member = await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
    const rawSuffix = params['*'] ?? '';
    const query = request.raw.url?.includes('?')
      ? request.raw.url.slice(request.raw.url.indexOf('?'))
      : '';
    const targetPath = `/${rawSuffix}${query}`;

    // Re-serialize parsed JSON body when Fastify consumed the stream via its default parser.
    let rawBody: Buffer | undefined;
    if (request.body !== undefined) {
      if (Buffer.isBuffer(request.body)) {
        rawBody = request.body;
      } else if (typeof request.body === 'string') {
        rawBody = Buffer.from(request.body, 'utf8');
      } else {
        rawBody = Buffer.from(JSON.stringify(request.body), 'utf8');
      }
    }

    reply.hijack();
    try {
      await proxyDshHttpRequest(request.raw, reply.raw, {
        db: deps.db,
        dsh: deps.dsh,
        enterpriseId,
        targetPath,
        viewer: { userId: member.user.id, role: member.role },
        rawBody,
      });
    } catch (error) {
      if (!reply.raw.headersSent) {
        const status =
          error instanceof DomainError
            ? error.httpStatus
            : 500;
        const body =
          error instanceof DomainError
            ? error.toResponseBody()
            : {
                error: {
                  code: 'PERMANENT_FAILURE',
                  message: error instanceof Error ? error.message : 'DSH 代理转发失败',
                  operation: 'dsh.proxy',
                },
              };
        reply.raw.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
        reply.raw.end(JSON.stringify(body));
      } else {
        reply.raw.destroy();
      }
    }
  });
}
