import {
  createProductAnalyticsSourceSchema,
  DomainError,
  importProductAnalyticsSchema,
  PRODUCT_ANALYTICS_PROTOCOL_VERSION,
  productAnalyticsDashboardQuerySchema,
  updateProductAnalyticsSourceSchema,
  webhookProductAnalyticsPayloadSchema,
  type ProductAnalyticsWebhookPingResponse,
} from '@dofwd-company/contracts';
import type { AppDatabase } from '@dofwd-company/db';
import {
  assertProductAnalyticsSourceExists,
  createProductAnalyticsSource,
  deleteProductAnalyticsSource,
  getProductAnalyticsDashboard,
  ingestProductAnalyticsSnapshots,
  listProductAnalyticsSources,
  rotateProductAnalyticsWebhookSecret,
  updateProductAnalyticsSource,
  verifyAndLoadProductAnalyticsWebhookSource,
} from '@dofwd-company/governance';
import type { FastifyInstance } from 'fastify';
import {
  requireEnterpriseAnyPermission,
  requireEnterprisePermission,
} from '../plugins/auth.js';
import type { CompanyEventEmitter } from '../services/company-event-emitter.js';
import type { RedisService } from '../services/redis.js';
import { parseOrThrow } from '../utils/validate.js';

export function registerProductAnalyticsRoutes(
  app: FastifyInstance,
  deps: {
    db: AppDatabase;
    redis: RedisService;
    sessionSecret: string;
    companyEvents?: CompanyEventEmitter;
  },
): void {
  const VIEW_PERMS = ['analytics:view', 'channels:view', 'channels:manage'] as const;

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/product-analytics/sources',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseAnyPermission(request, deps, enterpriseId, [...VIEW_PERMS]);
      const sources = await listProductAnalyticsSources(deps.db, enterpriseId);
      return reply.send({ sources });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/product-analytics/sources',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'channels:manage');
      const input = parseOrThrow(
        createProductAnalyticsSourceSchema,
        request.body,
        'product_analytics.source.create',
      );
      const created = await createProductAnalyticsSource(
        deps.db,
        { enterpriseId, userId: user.id, ...input },
        deps.sessionSecret,
      );
      return reply.code(201).send(created);
    },
  );

  app.patch<{ Params: { enterpriseId: string; sourceId: string } }>(
    '/api/enterprises/:enterpriseId/product-analytics/sources/:sourceId',
    async (request, reply) => {
      const { enterpriseId, sourceId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'channels:manage');
      const patch = parseOrThrow(
        updateProductAnalyticsSourceSchema,
        request.body,
        'product_analytics.source.update',
      );
      const source = await updateProductAnalyticsSource(
        deps.db,
        enterpriseId,
        sourceId,
        user.id,
        patch,
      );
      return reply.send({ source });
    },
  );

  app.delete<{ Params: { enterpriseId: string; sourceId: string } }>(
    '/api/enterprises/:enterpriseId/product-analytics/sources/:sourceId',
    async (request, reply) => {
      const { enterpriseId, sourceId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'channels:manage');
      const result = await deleteProductAnalyticsSource(deps.db, enterpriseId, sourceId, user.id);
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; sourceId: string } }>(
    '/api/enterprises/:enterpriseId/product-analytics/sources/:sourceId/rotate-webhook',
    async (request, reply) => {
      const { enterpriseId, sourceId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'channels:manage');
      const result = await rotateProductAnalyticsWebhookSecret(
        deps.db,
        enterpriseId,
        sourceId,
        user.id,
        deps.sessionSecret,
      );
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; sourceId: string } }>(
    '/api/enterprises/:enterpriseId/product-analytics/sources/:sourceId/import',
    async (request, reply) => {
      const { enterpriseId, sourceId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'channels:manage');
      await assertProductAnalyticsSourceExists(deps.db, enterpriseId, sourceId);
      const input = parseOrThrow(
        importProductAnalyticsSchema,
        request.body,
        'product_analytics.import',
      );
      const result = await ingestProductAnalyticsSnapshots(deps.db, {
        enterpriseId,
        sourceId,
        ingestSource: input.source,
        triggeredByUserId: user.id,
        snapshots: input.snapshots,
      });
      await deps.companyEvents?.emitProductAnalyticsChange({
        enterpriseId,
        sourceName: sourceId.slice(0, 8),
        importedRows: result.snapshotsUpserted,
      });
      return reply.send({ ok: true, ...result });
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/product-analytics/dashboard',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseAnyPermission(request, deps, enterpriseId, [...VIEW_PERMS]);
      const query = parseOrThrow(
        productAnalyticsDashboardQuerySchema,
        request.query,
        'product_analytics.dashboard',
      );
      const dashboard = await getProductAnalyticsDashboard(deps.db, enterpriseId, {
        days: query.days as 7 | 30 | 90,
        sourceId: query.sourceId,
      });
      return reply.send(dashboard);
    },
  );

  // Scoped plugin isolates raw-buffer JSON parsing solely to product analytics Webhook endpoints.
  const ALLOWED_EXTENSION_ORIGIN_RE =
    /^(chrome-extension|moz-extension|safari-web-extension):\/\/[a-zA-Z0-9._-]+$/;

  app.register(async (webhookScope) => {
    webhookScope.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer', bodyLimit: 2 * 1024 * 1024 },
      (_request, body, done) => done(null, body),
    );

    webhookScope.addHook('onSend', async (request, reply, payload) => {
      const rawOrigin = Array.isArray(request.headers.origin)
        ? request.headers.origin[0]
        : request.headers.origin;
      if (rawOrigin && ALLOWED_EXTENSION_ORIGIN_RE.test(rawOrigin)) {
        reply.header('access-control-allow-origin', rawOrigin);
        reply.header('vary', 'Origin');
        reply.header('access-control-allow-methods', 'GET, POST, OPTIONS');
        reply.header(
          'access-control-allow-headers',
          'Content-Type, x-product-webhook-token, x-product-webhook-signature',
        );
        reply.header('access-control-max-age', '600');
      }
      return payload;
    });

    webhookScope.options('/api/webhooks/product-analytics/:sourceId', async (_request, reply) => {
      return reply.code(204).send();
    });

    webhookScope.options('/api/webhooks/product-analytics/:sourceId/ping', async (_request, reply) => {
      return reply.code(204).send();
    });

    webhookScope.get<{ Params: { sourceId: string } }>(
      '/api/webhooks/product-analytics/:sourceId/ping',
      async (request, reply) => {
        const { sourceId } = request.params;
        const verified = await verifyAndLoadProductAnalyticsWebhookSource(
          deps.db,
          sourceId,
          Buffer.alloc(0),
          {
            signature: request.headers['x-product-webhook-signature'],
            token: request.headers['x-product-webhook-token'],
          },
          deps.sessionSecret,
        );

        const body: ProductAnalyticsWebhookPingResponse = {
          ok: true,
          protocolVersion: PRODUCT_ANALYTICS_PROTOCOL_VERSION,
          enterprise: { id: verified.enterpriseId, name: verified.enterpriseName },
          source: {
            id: verified.sourceId,
            name: verified.name,
            providerType: verified.providerType,
            status: verified.status,
            lastSyncAt: verified.lastSyncAt,
          },
          capabilities: {
            maxSnapshotsPerPush: 200,
            supportsSubmissionId: true,
            supportsPartialMerge: true,
          },
        };
        return reply.send(body);
      },
    );

    webhookScope.post<{ Params: { sourceId: string } }>(
      '/api/webhooks/product-analytics/:sourceId',
      async (request, reply) => {
        const { sourceId } = request.params;
        const rawBody = Buffer.isBuffer(request.body)
          ? request.body
          : Buffer.from(JSON.stringify(request.body ?? {}), 'utf8');

        const verified = await verifyAndLoadProductAnalyticsWebhookSource(
          deps.db,
          sourceId,
          rawBody,
          {
            signature: request.headers['x-product-webhook-signature'],
            token: request.headers['x-product-webhook-token'],
          },
          deps.sessionSecret,
        );

        let parsedJson: unknown;
        try {
          parsedJson = rawBody.length > 0 ? JSON.parse(rawBody.toString('utf8')) : {};
        } catch {
          throw new DomainError('VALIDATION_ERROR', 'Webhook 请求体不是合法 JSON', {
            operation: 'product_analytics.webhook',
          });
        }

        const payload = parseOrThrow(
          webhookProductAnalyticsPayloadSchema,
          parsedJson,
          'product_analytics.webhook',
        );

        if (payload.submissionId) {
          const cached = await deps.redis.getProductAnalyticsWebhookReceipt<{
            snapshotsUpserted: number;
            runId: string;
          }>(verified.sourceId, payload.submissionId);
          if (cached) {
            return reply.send({ ok: true, deduplicated: true, ...cached });
          }
        }

        const result = await ingestProductAnalyticsSnapshots(deps.db, {
          enterpriseId: verified.enterpriseId,
          sourceId: verified.sourceId,
          ingestSource: 'webhook',
          triggeredByUserId: null,
          snapshots: payload.snapshots,
        });
        await deps.companyEvents?.emitProductAnalyticsChange({
          enterpriseId: verified.enterpriseId,
          sourceName: verified.sourceId.slice(0, 8),
          importedRows: result.snapshotsUpserted,
        });

        if (payload.submissionId) {
          await deps.redis.setProductAnalyticsWebhookReceipt(
            verified.sourceId,
            payload.submissionId,
            result,
          );
        }

        return reply.send({ ok: true, deduplicated: false, ...result });
      },
    );
  });
}
