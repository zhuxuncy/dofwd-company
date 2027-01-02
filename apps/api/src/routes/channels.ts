import {
  CHANNEL_EXTENSION_PROTOCOL_VERSION,
  channelContentsQuerySchema,
  channelDashboardQuerySchema,
  createChannelAccountSchema,
  CREATOR_PLATFORMS,
  DomainError,
  importChannelDataSchema,
  updateChannelAccountSchema,
  webhookChannelPayloadSchema,
  type ChannelWebhookPingResponse,
  type CreatorPlatform,
} from '@dofwd-company/contracts';
import type { AppDatabase } from '@dofwd-company/db';
import {
  createChannelAccount,
  deleteChannelAccount,
  evaluateOperatingHubWatches,
  getChannelAccountForSync,
  getChannelDashboard,
  ingestChannelData,
  listChannelAccounts,
  listChannelContentsPage,
  parseChannelCsv,
  recordFailedChannelSync,
  rotateChannelWebhookSecret,
  updateChannelAccount,
  verifyAndLoadWebhookAccount,
} from '@dofwd-company/governance';
import type { FastifyInstance } from 'fastify';
import {
  requireEnterpriseAnyPermission,
  requireEnterprisePermission,
} from '../plugins/auth.js';
import {
  defaultOfficialChannelSyncAdapter,
  type ChannelOfficialSyncAdapter,
} from '../services/channel-sync.js';
import type { CompanyEventEmitter } from '../services/company-event-emitter.js';
import type { RedisService } from '../services/redis.js';
import { parseOrThrow } from '../utils/validate.js';

export function registerChannelRoutes(
  app: FastifyInstance,
  deps: {
    db: AppDatabase;
    redis: RedisService;
    sessionSecret: string;
    channelSyncAdapter?: ChannelOfficialSyncAdapter;
    companyEvents?: CompanyEventEmitter;
  },
): void {
  const syncAdapter = deps.channelSyncAdapter ?? defaultOfficialChannelSyncAdapter;

  app.get<{ Params: { enterpriseId: string }; Querystring: { platform?: string } }>(
    '/api/enterprises/:enterpriseId/channels/accounts',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseAnyPermission(request, deps, enterpriseId, [
        'channels:view',
        'channels:manage',
      ]);
      const rawPlatform = request.query.platform;
      const platform =
        rawPlatform && CREATOR_PLATFORMS.includes(rawPlatform as CreatorPlatform)
          ? (rawPlatform as CreatorPlatform)
          : undefined;
      const accounts = await listChannelAccounts(deps.db, enterpriseId, platform);
      return reply.send({ accounts });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/channels/accounts',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'channels:manage');
      const input = parseOrThrow(createChannelAccountSchema, request.body, 'channel.account.create');
      const result = await createChannelAccount(
        deps.db,
        {
          enterpriseId,
          userId: user.id,
          ...input,
        },
        deps.sessionSecret,
      );
      return reply.code(201).send(result);
    },
  );

  app.patch<{ Params: { enterpriseId: string; accountId: string } }>(
    '/api/enterprises/:enterpriseId/channels/accounts/:accountId',
    async (request, reply) => {
      const { enterpriseId, accountId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'channels:manage');
      const patch = parseOrThrow(updateChannelAccountSchema, request.body, 'channel.account.update');
      const account = await updateChannelAccount(
        deps.db,
        enterpriseId,
        accountId,
        user.id,
        patch,
        deps.sessionSecret,
      );
      return reply.send({ account });
    },
  );

  app.delete<{ Params: { enterpriseId: string; accountId: string } }>(
    '/api/enterprises/:enterpriseId/channels/accounts/:accountId',
    async (request, reply) => {
      const { enterpriseId, accountId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'channels:manage');
      const result = await deleteChannelAccount(deps.db, enterpriseId, accountId, user.id);
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; accountId: string } }>(
    '/api/enterprises/:enterpriseId/channels/accounts/:accountId/rotate-webhook',
    async (request, reply) => {
      const { enterpriseId, accountId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'channels:manage');
      const result = await rotateChannelWebhookSecret(
        deps.db,
        enterpriseId,
        accountId,
        user.id,
        deps.sessionSecret,
      );
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; accountId: string } }>(
    '/api/enterprises/:enterpriseId/channels/accounts/:accountId/import',
    async (request, reply) => {
      const { enterpriseId, accountId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'channels:manage');
      const input = parseOrThrow(importChannelDataSchema, request.body, 'channel.import');

      const { account } = await getChannelAccountForSync(
        deps.db,
        enterpriseId,
        accountId,
        deps.sessionSecret,
      );

      let snapshots = input.snapshots ?? [];
      let contents = input.contents ?? [];
      let source: 'csv_import' | 'json_import' = 'json_import';

      if (input.format === 'csv') {
        if (!input.csvText || !input.csvText.trim()) {
          throw new DomainError('VALIDATION_ERROR', '请粘贴或上传 CSV 内容', {
            operation: 'channel.import',
            field: 'csvText',
          });
        }
        const parsed = parseChannelCsv(input.csvText);
        snapshots = parsed.snapshots;
        contents = parsed.contents;
        source = 'csv_import';
      } else if (snapshots.length === 0 && contents.length === 0) {
        throw new DomainError('VALIDATION_ERROR', 'JSON 导入至少需要包含 snapshots 或 contents 数组', {
          operation: 'channel.import',
        });
      }

      const result = await ingestChannelData(deps.db, {
        enterpriseId,
        accountId,
        platform: account.platform,
        source,
        triggeredByUserId: user.id,
        snapshots,
        contents,
      });
      await deps.companyEvents?.emitChannelSync({
        enterpriseId,
        platform: account.platform,
        accountLabel: account.displayName || account.platform,
        ok: true,
        importedSnapshots: result.snapshotsUpserted,
        importedContents: result.contentsUpserted,
      });
      void evaluateOperatingHubWatches(deps.db, { enterpriseId, trigger: 'channel_sync' }).catch(() => undefined);
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; accountId: string } }>(
    '/api/enterprises/:enterpriseId/channels/accounts/:accountId/sync',
    async (request, reply) => {
      const { enterpriseId, accountId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'channels:manage');
      const ctx = await getChannelAccountForSync(
        deps.db,
        enterpriseId,
        accountId,
        deps.sessionSecret,
      );

      if (ctx.account.ingestTrack !== 'official_api') {
        throw new DomainError(
          'VALIDATION_ERROR',
          '该账号使用 CSV / Webhook 轨道，不支持官方 API 自动同步，请使用导入或 Webhook 推送',
          { operation: 'channel.sync', field: 'ingestTrack' },
        );
      }

      try {
        const output = await syncAdapter.syncAccount(ctx);
        const result = await ingestChannelData(deps.db, {
          enterpriseId,
          accountId,
          platform: ctx.account.platform,
          source: 'official_api',
          triggeredByUserId: user.id,
          snapshots: output.snapshots,
          contents: output.contents,
        });
        await deps.companyEvents?.emitChannelSync({
          enterpriseId,
          platform: ctx.account.platform,
          accountLabel: ctx.account.displayName || ctx.account.platform,
          ok: true,
          importedSnapshots: result.snapshotsUpserted,
          importedContents: result.contentsUpserted,
        });
        void evaluateOperatingHubWatches(deps.db, { enterpriseId, trigger: 'channel_sync' }).catch(() => undefined);
        return reply.send(result);
      } catch (error) {
        const message = error instanceof Error ? error.message : '官方 API 同步失败';
        await recordFailedChannelSync(deps.db, {
          enterpriseId,
          accountId,
          platform: ctx.account.platform,
          source: 'official_api',
          triggeredByUserId: user.id,
          errorMessage: message,
        }).catch(() => undefined);
        await deps.companyEvents?.emitChannelSync({
          enterpriseId,
          platform: ctx.account.platform,
          accountLabel: ctx.account.displayName || ctx.account.platform,
          ok: false,
          errorMessage: message,
        });
        throw error;
      }
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/channels/dashboard',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseAnyPermission(request, deps, enterpriseId, [
        'channels:view',
        'channels:manage',
      ]);
      const query = parseOrThrow(channelDashboardQuerySchema, request.query, 'channel.dashboard');
      const dashboard = await getChannelDashboard(deps.db, enterpriseId, query);
      return reply.send(dashboard);
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/channels/contents',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseAnyPermission(request, deps, enterpriseId, [
        'channels:view',
        'channels:manage',
      ]);
      const query = parseOrThrow(channelContentsQuerySchema, request.query, 'channel.contents');
      const result = await listChannelContentsPage(deps.db, enterpriseId, query);
      return reply.send(result);
    },
  );

  // Scoped Fastify plugin isolates raw-buffer JSON parsing and extension-only CORS
  // solely to the external Webhook endpoints without affecting the rest of the API.
  const ALLOWED_EXTENSION_ORIGIN_RE =
    /^(chrome-extension|moz-extension|safari-web-extension):\/\/[a-zA-Z0-9._-]+$/;
  const resolveAllowedExtensionOrigin = (originHeader: string | string[] | undefined): string | null => {
    const raw = Array.isArray(originHeader) ? originHeader[0] : originHeader;
    if (!raw) return null;
    return ALLOWED_EXTENSION_ORIGIN_RE.test(raw) ? raw : null;
  };

  app.register(async (webhookScope) => {
    webhookScope.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer', bodyLimit: 2 * 1024 * 1024 },
      (_request, body, done) => done(null, body),
    );

    webhookScope.addHook('onSend', async (request, reply, payload) => {
      const allowedOrigin = resolveAllowedExtensionOrigin(request.headers.origin);
      if (allowedOrigin) {
        reply.header('access-control-allow-origin', allowedOrigin);
        reply.header('vary', 'Origin');
        reply.header('access-control-allow-methods', 'GET, POST, OPTIONS');
        reply.header(
          'access-control-allow-headers',
          'Content-Type, x-channel-webhook-token, x-channel-webhook-signature',
        );
        if (request.headers['access-control-request-private-network'] === 'true') {
          reply.header('access-control-allow-private-network', 'true');
        }
        reply.header('access-control-max-age', '600');
      }
      return payload;
    });

    webhookScope.options('/api/webhooks/channels/:accountId', async (_request, reply) => {
      return reply.code(204).send();
    });

    webhookScope.options('/api/webhooks/channels/:accountId/ping', async (_request, reply) => {
      return reply.code(204).send();
    });

    webhookScope.get<{ Params: { accountId: string } }>(
      '/api/webhooks/channels/:accountId/ping',
      async (request, reply) => {
        const { accountId } = request.params;
        const verified = await verifyAndLoadWebhookAccount(
          deps.db,
          accountId,
          Buffer.alloc(0),
          {
            signature: request.headers['x-channel-webhook-signature'],
            token: request.headers['x-channel-webhook-token'],
          },
          deps.sessionSecret,
        );

        const body: ChannelWebhookPingResponse = {
          ok: true,
          protocolVersion: CHANNEL_EXTENSION_PROTOCOL_VERSION,
          enterprise: { id: verified.enterpriseId, name: verified.enterpriseName },
          account: {
            id: verified.accountId,
            platform: verified.platform,
            displayName: verified.displayName,
            accountHandle: verified.accountHandle,
            status: verified.status,
            lastSyncAt: verified.lastSyncAt,
          },
          capabilities: {
            maxSnapshotsPerPush: 200,
            maxContentsPerPush: 200,
            supportsSubmissionId: true,
          },
        };
        return reply.send(body);
      },
    );

    webhookScope.post<{ Params: { accountId: string } }>(
      '/api/webhooks/channels/:accountId',
      async (request, reply) => {
        const { accountId } = request.params;
        const rawBody = Buffer.isBuffer(request.body)
          ? request.body
          : Buffer.from(JSON.stringify(request.body ?? {}), 'utf8');

        const verified = await verifyAndLoadWebhookAccount(
          deps.db,
          accountId,
          rawBody,
          {
            signature: request.headers['x-channel-webhook-signature'],
            token: request.headers['x-channel-webhook-token'],
          },
          deps.sessionSecret,
        );

        let parsedJson: unknown;
        try {
          parsedJson = rawBody.length > 0 ? JSON.parse(rawBody.toString('utf8')) : {};
        } catch {
          throw new DomainError('VALIDATION_ERROR', 'Webhook 请求体不是合法 JSON', {
            operation: 'channel.webhook',
          });
        }

        const payload = parseOrThrow(webhookChannelPayloadSchema, parsedJson, 'channel.webhook');
        if (payload.snapshots.length === 0 && payload.contents.length === 0) {
          throw new DomainError('VALIDATION_ERROR', 'Webhook 载荷至少需包含 snapshots 或 contents', {
            operation: 'channel.webhook',
          });
        }

        if (payload.submissionId) {
          const cached = await deps.redis.getChannelWebhookReceipt<Record<string, unknown>>(
            verified.accountId,
            payload.submissionId,
          );
          if (cached) {
            return reply.send({ ok: true, deduplicated: true, ...cached });
          }
        }

        const result = await ingestChannelData(deps.db, {
          enterpriseId: verified.enterpriseId,
          accountId: verified.accountId,
          platform: verified.platform,
          source: 'webhook',
          triggeredByUserId: null,
          snapshots: payload.snapshots,
          contents: payload.contents,
        });
        await deps.companyEvents?.emitChannelSync({
          enterpriseId: verified.enterpriseId,
          platform: verified.platform,
          accountLabel: verified.platform,
          ok: true,
          importedSnapshots: result.snapshotsUpserted,
          importedContents: result.contentsUpserted,
        });

        if (payload.submissionId) {
          await deps.redis.setChannelWebhookReceipt(
            verified.accountId,
            payload.submissionId,
            result,
          );
        }

        return reply.send({ ok: true, deduplicated: false, ...result });
      },
    );
  });
}
