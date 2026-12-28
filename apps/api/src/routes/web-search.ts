import {
  DomainError,
  WEB_SEARCH_VENDOR_PRESETS,
  createWebSearchProviderSchema,
  detectMediaKind,
  isNativeWebSearchVendor,
  resolveNativeSearchModel,
  saveEnterpriseWebSearchDefaultSchema,
  testWebSearchProviderSchema,
  updateWebSearchProviderSchema,
  type WebSearchTestResult,
} from '@dofwd-company/contracts';
import { modelConnections, modelProviders, type AppDatabase } from '@dofwd-company/db';
import { and, eq, isNull, or } from 'drizzle-orm';
import {
  appendAuditLog,
  createWebSearchProvider,
  deleteWebSearchProvider,
  getWebSearchProviderWithSecretById,
  listEnterpriseWebSearchCatalog,
  listPlatformWebSearchProviders,
  saveEnterpriseWebSearchDefault,
  updateWebSearchProvider,
} from '@dofwd-company/governance';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  requireAdmin,
  requireEnterpriseMember,
  requireEnterprisePermission,
} from '../plugins/auth.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import type { RedisService } from '../services/redis.js';
import { executeWebSearchWithProvider } from '../services/web-search-service.js';
import { parseOrThrow } from '../utils/validate.js';

const uuidSchema = z.string().uuid('标识格式无效');

async function runConnectivityTest(
  resolved: Awaited<ReturnType<typeof getWebSearchProviderWithSecretById>>,
  query: string,
): Promise<WebSearchTestResult> {
  try {
    const out = await executeWebSearchWithProvider({
      provider: {
        id: resolved.provider.id,
        scope: resolved.provider.scope,
        vendor: resolved.provider.vendor,
        name: resolved.provider.name,
        baseUrl: resolved.provider.baseUrl,
        defaultMaxResults: Math.min(3, resolved.provider.defaultMaxResults),
      },
      apiKey: resolved.apiKey,
      input: { query, maxResults: 3 },
    });
    return {
      ok: true,
      vendor: out.vendor,
      latencyMs: out.latencyMs,
      resultCount: out.results.length,
      sampleTitle: out.results[0]?.title ?? null,
      message: out.isMock
        ? `模拟搜索连通正常（返回 ${out.results.length} 条示例结果）`
        : `搜索连通正常（命中 ${out.results.length} 条结果）`,
      isMock: out.isMock,
    };
  } catch (err) {
    return {
      ok: false,
      vendor: resolved.provider.vendor,
      latencyMs: 0,
      resultCount: 0,
      sampleTitle: null,
      message: err instanceof Error ? err.message : '搜索源连通测试失败',
      isMock: resolved.provider.vendor === 'mock',
    };
  }
}

export function registerWebSearchRoutes(
  app: FastifyInstance,
  deps: { db: AppDatabase; redis: RedisService; sessionSecret: string; gateway?: ModelGatewayClient },
): void {
  const { db, redis, sessionSecret, gateway } = deps;

  // --- Enterprise routes ---
  app.get('/api/enterprises/:enterpriseId/web-search/catalog', async (request) => {
    const enterpriseId = parseOrThrow(
      uuidSchema,
      (request.params as { enterpriseId: string }).enterpriseId,
      'web_search.enterprise.catalog',
    );
    const { permissions } = await requireEnterpriseMember(request, { db, redis }, enterpriseId, 'member');
    return listEnterpriseWebSearchCatalog(db, enterpriseId, permissions.includes('models:manage'));
  });

  app.put('/api/enterprises/:enterpriseId/web-search/default', async (request) => {
    const enterpriseId = parseOrThrow(
      uuidSchema,
      (request.params as { enterpriseId: string }).enterpriseId,
      'web_search.enterprise.default',
    );
    const { user } = await requireEnterprisePermission(
      request,
      { db, redis },
      enterpriseId,
      'models:manage',
    );
    const rawInput = parseOrThrow(
      saveEnterpriseWebSearchDefaultSchema,
      request.body,
      'web_search.enterprise.default',
    );
    let input = rawInput;
    if (rawInput.mode === 'native_model' && !rawInput.modelProviderId && rawInput.connectionId) {
      const [conn] = await db
        .select({
          id: modelConnections.id,
          scope: modelConnections.scope,
          enterpriseId: modelConnections.enterpriseId,
          vendor: modelConnections.vendor,
          providerKind: modelConnections.providerKind,
          enabled: modelConnections.enabled,
        })
        .from(modelConnections)
        .where(
          and(
            eq(modelConnections.id, rawInput.connectionId),
            eq(modelConnections.enabled, true),
            isNull(modelConnections.deletedAt),
            or(
              and(eq(modelConnections.scope, 'enterprise'), eq(modelConnections.enterpriseId, enterpriseId)),
              eq(modelConnections.scope, 'platform'),
            ),
          ),
        )
        .limit(1);
      if (!conn || conn.providerKind === 'synthetic_mock' || !isNativeWebSearchVendor(conn.vendor)) {
        throw new DomainError('VALIDATION_ERROR', '所选供应商连接不支持自带联网或已停用', {
          operation: 'web_search.enterprise.default',
        });
      }
      const requestedModel = rawInput.model?.trim() || null;
      if (requestedModel && detectMediaKind(conn.vendor, requestedModel) !== null) {
        throw new DomainError('VALIDATION_ERROR', '纯图片 / 视频 / 音频模型不能用于联网搜索', {
          operation: 'web_search.enterprise.default',
          field: 'model',
        });
      }
      if (conn.scope === 'enterprise' && gateway) {
        const searchModel = requestedModel ?? resolveNativeSearchModel(conn.vendor, 'chat', '');
        const ensured = await gateway.ensureConnectionModel(conn.id, {
          model: searchModel,
          purposeScope: 'chat',
          createdById: user.id,
        });
        input = { ...rawInput, modelProviderId: ensured.provider.id };
      } else {
        const [existingProv] = await db
          .select({ id: modelProviders.id })
          .from(modelProviders)
          .where(
            requestedModel
              ? and(
                  eq(modelProviders.connectionId, conn.id),
                  eq(modelProviders.defaultModel, requestedModel),
                  eq(modelProviders.enabled, true),
                )
              : and(eq(modelProviders.connectionId, conn.id), eq(modelProviders.enabled, true)),
          )
          .limit(1);
        if (existingProv) {
          input = { ...rawInput, modelProviderId: existingProv.id };
        } else {
          throw new DomainError(
            'VALIDATION_ERROR',
            '平台供应商暂未开放该模型，请联系平台管理员在「平台默认模型」中配置',
            { operation: 'web_search.enterprise.default' },
          );
        }
      }
    }
    const setting = await saveEnterpriseWebSearchDefault(db, {
      enterpriseId,
      userId: user.id,
      input,
    });
    await appendAuditLog(db, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: user.id,
      action: 'enterprise.web_search_default_updated',
      targetType: 'enterprise_model_defaults',
      targetId: enterpriseId,
      outcome: 'allowed',
      metadata: {
        mode: setting.mode,
        providerId: setting.providerId,
        modelProviderId: setting.modelProviderId,
      },
    });
    return listEnterpriseWebSearchCatalog(db, enterpriseId, true);
  });

  app.post('/api/enterprises/:enterpriseId/web-search/providers', async (request, reply) => {
    const enterpriseId = parseOrThrow(
      uuidSchema,
      (request.params as { enterpriseId: string }).enterpriseId,
      'web_search.enterprise.create',
    );
    const { user } = await requireEnterprisePermission(
      request,
      { db, redis },
      enterpriseId,
      'models:manage',
    );
    const input = parseOrThrow(createWebSearchProviderSchema, request.body, 'web_search.enterprise.create');
    const provider = await createWebSearchProvider(
      db,
      { scope: 'enterprise', enterpriseId, createdBy: user.id, input },
      sessionSecret,
    );
    await appendAuditLog(db, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: user.id,
      action: 'web_search.provider.created',
      targetType: 'web_search_provider',
      targetId: provider.id,
      outcome: 'allowed',
      metadata: { vendor: provider.vendor, name: provider.name, isDefault: provider.isDefault },
    });
    return reply.code(201).send({ provider });
  });

  app.patch('/api/enterprises/:enterpriseId/web-search/providers/:providerId', async (request) => {
    const params = request.params as { enterpriseId: string; providerId: string };
    const enterpriseId = parseOrThrow(uuidSchema, params.enterpriseId, 'web_search.enterprise.update');
    const providerId = parseOrThrow(uuidSchema, params.providerId, 'web_search.enterprise.update');
    const { user } = await requireEnterprisePermission(
      request,
      { db, redis },
      enterpriseId,
      'models:manage',
    );
    const input = parseOrThrow(updateWebSearchProviderSchema, request.body, 'web_search.enterprise.update');
    const provider = await updateWebSearchProvider(
      db,
      { scope: 'enterprise', enterpriseId, providerId, input },
      sessionSecret,
    );
    await appendAuditLog(db, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: user.id,
      action: 'web_search.provider.updated',
      targetType: 'web_search_provider',
      targetId: provider.id,
      outcome: 'allowed',
      metadata: {
        vendor: provider.vendor,
        name: provider.name,
        enabled: provider.enabled,
        isDefault: provider.isDefault,
        keyRotated: Boolean(input.apiKey?.trim()),
      },
    });
    return { provider };
  });

  app.delete('/api/enterprises/:enterpriseId/web-search/providers/:providerId', async (request) => {
    const params = request.params as { enterpriseId: string; providerId: string };
    const enterpriseId = parseOrThrow(uuidSchema, params.enterpriseId, 'web_search.enterprise.delete');
    const providerId = parseOrThrow(uuidSchema, params.providerId, 'web_search.enterprise.delete');
    const { user } = await requireEnterprisePermission(
      request,
      { db, redis },
      enterpriseId,
      'models:manage',
    );
    const deleted = await deleteWebSearchProvider(db, {
      scope: 'enterprise',
      enterpriseId,
      providerId,
    });
    await appendAuditLog(db, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: user.id,
      action: 'web_search.provider.deleted',
      targetType: 'web_search_provider',
      targetId: deleted.id,
      outcome: 'allowed',
      metadata: { vendor: deleted.vendor, name: deleted.name },
    });
    return { deleted: true, id: deleted.id };
  });

  app.post('/api/enterprises/:enterpriseId/web-search/providers/:providerId/test', async (request) => {
    const params = request.params as { enterpriseId: string; providerId: string };
    const enterpriseId = parseOrThrow(uuidSchema, params.enterpriseId, 'web_search.enterprise.test');
    const providerId = parseOrThrow(uuidSchema, params.providerId, 'web_search.enterprise.test');
    await requireEnterprisePermission(request, { db, redis }, enterpriseId, 'models:manage');
    const input = parseOrThrow(
      testWebSearchProviderSchema,
      request.body ?? {},
      'web_search.enterprise.test',
    );
    const resolved = await getWebSearchProviderWithSecretById(
      db,
      { scope: 'enterprise', enterpriseId, providerId },
      sessionSecret,
    );
    return runConnectivityTest(resolved, input.query ?? 'AI agent collaboration');
  });

  // --- Platform admin routes ---
  app.get('/api/admin/web-search/providers', async (request) => {
    await requireAdmin(request, { db, redis });
    const providers = await listPlatformWebSearchProviders(db);
    return { vendors: [...WEB_SEARCH_VENDOR_PRESETS], providers };
  });

  app.post('/api/admin/web-search/providers', async (request, reply) => {
    const admin = await requireAdmin(request, { db, redis });
    const input = parseOrThrow(createWebSearchProviderSchema, request.body, 'web_search.admin.create');
    const provider = await createWebSearchProvider(
      db,
      { scope: 'platform', enterpriseId: null, createdBy: admin.id, input },
      sessionSecret,
    );
    await appendAuditLog(db, {
      enterpriseId: null,
      scope: 'platform',
      actorType: 'admin',
      actorId: admin.id,
      action: 'admin.web_search.provider.created',
      targetType: 'web_search_provider',
      targetId: provider.id,
      outcome: 'allowed',
      metadata: { vendor: provider.vendor, name: provider.name, isDefault: provider.isDefault },
    });
    return reply.code(201).send({ provider });
  });

  app.patch('/api/admin/web-search/providers/:providerId', async (request) => {
    const providerId = parseOrThrow(
      uuidSchema,
      (request.params as { providerId: string }).providerId,
      'web_search.admin.update',
    );
    const admin = await requireAdmin(request, { db, redis });
    const input = parseOrThrow(updateWebSearchProviderSchema, request.body, 'web_search.admin.update');
    const provider = await updateWebSearchProvider(
      db,
      { scope: 'platform', enterpriseId: null, providerId, input },
      sessionSecret,
    );
    await appendAuditLog(db, {
      enterpriseId: null,
      scope: 'platform',
      actorType: 'admin',
      actorId: admin.id,
      action: 'admin.web_search.provider.updated',
      targetType: 'web_search_provider',
      targetId: provider.id,
      outcome: 'allowed',
      metadata: {
        vendor: provider.vendor,
        name: provider.name,
        enabled: provider.enabled,
        isDefault: provider.isDefault,
        keyRotated: Boolean(input.apiKey?.trim()),
      },
    });
    return { provider };
  });

  app.delete('/api/admin/web-search/providers/:providerId', async (request) => {
    const providerId = parseOrThrow(
      uuidSchema,
      (request.params as { providerId: string }).providerId,
      'web_search.admin.delete',
    );
    const admin = await requireAdmin(request, { db, redis });
    const deleted = await deleteWebSearchProvider(db, {
      scope: 'platform',
      enterpriseId: null,
      providerId,
    });
    await appendAuditLog(db, {
      enterpriseId: null,
      scope: 'platform',
      actorType: 'admin',
      actorId: admin.id,
      action: 'admin.web_search.provider.deleted',
      targetType: 'web_search_provider',
      targetId: deleted.id,
      outcome: 'allowed',
      metadata: { vendor: deleted.vendor, name: deleted.name },
    });
    return { deleted: true, id: deleted.id };
  });

  app.post('/api/admin/web-search/providers/:providerId/test', async (request) => {
    const providerId = parseOrThrow(
      uuidSchema,
      (request.params as { providerId: string }).providerId,
      'web_search.admin.test',
    );
    await requireAdmin(request, { db, redis });
    const input = parseOrThrow(
      testWebSearchProviderSchema,
      request.body ?? {},
      'web_search.admin.test',
    );
    const resolved = await getWebSearchProviderWithSecretById(
      db,
      { scope: 'platform', enterpriseId: null, providerId },
      sessionSecret,
    );
    return runConnectivityTest(resolved, input.query ?? 'AI agent collaboration');
  });
}
