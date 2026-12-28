import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  adminUsers,
  createDb,
  enterprises,
  loadRuntimeConfig,
  modelProviders,
  runMigrations,
  users,
  webSearchLogs,
  webSearchProviders,
} from '@dofwd-company/db';
import { issueDshGatewayToken, listPlatformWebSearchProviders } from '@dofwd-company/governance';
import { eq, inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { COMPANY_MCP_TOOLS, executeCompanyMcpTool } from '../dsh/mcp.js';
import { ChatEventBus } from '../services/chat-events.js';
import { ModelGatewayClient } from '../services/gateway-client.js';
import { hashPassword } from '../services/password.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `expected cookie ${name} to be set`);
  return String(matched).split(';')[0]!;
}

test('REQ-056: web search dual-scope CRUD, RBAC, quota, priority, MCP tools/list & advisory call logging', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  // Idempotency check on 0041_web_search_providers.sql
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req056-${randomUUID().slice(0, 6)}`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });
  const gateway = new ModelGatewayClient({
    baseUrl: `http://127.0.0.1:${config.gatewayPort}`,
    sessionSecret: config.sessionSecret,
  });
  const chatEvents = new ChatEventBus(redis);

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    runtimeMeta: { apiPort: config.apiPort, gatewayPort: config.gatewayPort, s3Bucket: config.s3Bucket },
    registrationMode: 'open',
  });

  const suffix = randomUUID().slice(0, 8);
  const adminName = `req056-admin-${suffix}`;
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];
  const createdPlatformProviderIds: string[] = [];
  const createdAdminIds: string[] = [];

  try {
    // Seed temporary platform admin
    const [adm] = await dbHandle.db
      .insert(adminUsers)
      .values({
        username: adminName,
        displayName: 'REQ056 Admin',
        passwordHash: hashPassword('AdminPass123!'),
        isOwner: true,
      })
      .returning({ id: adminUsers.id });
    createdAdminIds.push(adm!.id);

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/admin/auth/login',
      payload: { username: adminName, password: 'AdminPass123!' },
    });
    assert.equal(adminLogin.statusCode, 200, adminLogin.body);
    const adminCookie = cookieHeader(adminLogin, 'dc_admin_sid');

    // Register owner & ordinary member
    const regOwner = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `ws-owner-${suffix}@example.com`, password: 'StrongPassword123!', displayName: 'WsOwner' },
    });
    assert.equal(regOwner.statusCode, 201, regOwner.body);
    const ownerCookie = cookieHeader(regOwner, 'dc_user_sid');
    const ownerId = (regOwner.json() as { user: { id: string } }).user.id;
    createdUserIds.push(ownerId);

    const regMember = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `ws-member-${suffix}@example.com`, password: 'StrongPassword123!', displayName: 'WsMember' },
    });
    assert.equal(regMember.statusCode, 201, regMember.body);
    const memberCookie = cookieHeader(regMember, 'dc_user_sid');
    const memberId = (regMember.json() as { user: { id: string } }).user.id;
    createdUserIds.push(memberId);

    // Create enterprise and invite ordinary member
    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerCookie },
      payload: { name: `搜索测试公司 ${suffix}`, slug: `ws-ent-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    const entId = (entRes.json() as { enterprise: { id: string } }).enterprise.id;
    createdEntIds.push(entId);

    const inviteRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/invitations`,
      headers: { cookie: ownerCookie },
      payload: {
        kind: 'share_link',
        presetLabel: '普通成员',
        permissions: [],
        expiresInDays: 3,
        maxUses: 1,
      },
    });
    assert.equal(inviteRes.statusCode, 201, inviteRes.body);
    const inviteToken = String((inviteRes.json() as { invitePath: string }).invitePath).split('/').pop()!;
    assert.ok(inviteToken);
    const acceptRes = await app.inject({
      method: 'POST',
      url: `/api/invitations/${inviteToken}/accept`,
      headers: { cookie: memberCookie },
      payload: {},
    });
    assert.equal(acceptRes.statusCode, 200, acceptRes.body);

    // 0) When no provider is configured, company_web_search returns structured { configured: false } (NOT HTTP 400).
    const existingPlatformProviders = await listPlatformWebSearchProviders(dbHandle.db);
    if (!existingPlatformProviders.some((p) => p.enabled)) {
      const unconfiguredOut = (await executeCompanyMcpTool(
        { db: dbHandle.db, gateway, storage, chatEvents, sessionSecret: config.sessionSecret },
        {
          enterpriseId: entId,
          userId: ownerId,
          displayName: 'WsOwner',
          role: 'owner',
          permissions: ['models:manage'],
          roomId: null,
          roomKind: 'task_thread',
          roleKey: 'role_a01',
          isCoordinator: true,
          isGroupSession: false,
          dshSessionId: `sess-unconf-${suffix}`,
        },
        'company_web_search',
        { query: '未配置测试' },
      )) as { configured: boolean; results: unknown[]; message: string; actionHint: string };
      assert.equal(unconfiguredOut.configured, false);
      assert.deepEqual(unconfiguredOut.results, []);
      assert.ok(unconfiguredOut.message.includes('联网搜索'));
      assert.ok(unconfiguredOut.actionHint.includes('不要重复调用'));
    }

    // 0.5) Native model fallback: adding an enterprise Qwen media-key row enables zero-extra-key search via qwen-plus.
    const [qwenRow] = await dbHandle.db
      .insert(modelProviders)
      .values({
        scope: 'enterprise',
        enterpriseId: entId,
        providerKind: 'openai_compat',
        vendor: 'qwen',
        region: 'cn',
        purposeScope: 'image',
        name: `百炼千问-${suffix}`,
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        defaultModel: 'qwen-image-3.0',
        encryptedApiKey: 'test-cipher-envelope',
        keyHint: 'sk-q••••test',
        enabled: true,
        isDefault: false,
        createdById: ownerId,
      })
      .returning({ id: modelProviders.id });

    const fallbackCatalogRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/web-search/catalog`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(fallbackCatalogRes.statusCode, 200, fallbackCatalogRes.body);
    const fbCat = fallbackCatalogRes.json() as {
      nativeFallback: { providerId: string; vendor: string; model: string; scope: string } | null;
    };
    assert.ok(fbCat.nativeFallback);
    assert.equal(fbCat.nativeFallback.providerId, qwenRow!.id);
    assert.equal(fbCat.nativeFallback.vendor, 'qwen');
    assert.equal(fbCat.nativeFallback.model, 'qwen-plus');
    assert.equal(fbCat.nativeFallback.scope, 'enterprise');

    const stubGateway = Object.assign(Object.create(Object.getPrototypeOf(gateway)), gateway, {
      async nativeWebSearch(input: { query: string }) {
        return {
          available: true as const,
          providerId: qwenRow!.id,
          providerName: `百炼千问-${suffix}`,
          vendor: 'qwen' as const,
          model: 'qwen-plus',
          scope: 'enterprise' as const,
          query: input.query,
          summary: '千问联网摘要：Coze 与 Dify 定位差异明显。',
          results: [
            { title: 'Dify 官网', url: 'https://dify.ai', snippet: '开源 LLMOps 平台', publishedAt: null, source: 'Dify' },
          ],
          latencyMs: 320,
        };
      },
    }) as ModelGatewayClient;

    if (!existingPlatformProviders.some((p) => p.enabled)) {
      const nativeOut = (await executeCompanyMcpTool(
        { db: dbHandle.db, gateway: stubGateway, storage, chatEvents, sessionSecret: config.sessionSecret },
        {
          enterpriseId: entId,
          userId: ownerId,
          displayName: 'WsOwner',
          role: 'owner',
          permissions: ['models:manage'],
          roomId: null,
          roomKind: 'task_thread',
          roleKey: 'role_a01',
          isCoordinator: true,
          isGroupSession: false,
          dshSessionId: `sess-native-${suffix}`,
        },
        'company_web_search',
        { query: 'Coze Dify 对比' },
      )) as { vendor: string; model: string; summary: string; results: Array<{ url: string }> };
      assert.equal(nativeOut.vendor, 'model_native:qwen');
      assert.equal(nativeOut.model, 'qwen-plus');
      assert.ok(nativeOut.summary.includes('千问联网摘要'));
      assert.equal(nativeOut.results[0]!.url, 'https://dify.ai');

      const nativeLogs = await dbHandle.db
        .select()
        .from(webSearchLogs)
        .where(eq(webSearchLogs.enterpriseId, entId));
      assert.ok(nativeLogs.some((l) => l.vendor === 'model_native:qwen' && l.status === 'ok'));
      await dbHandle.db.delete(webSearchLogs).where(eq(webSearchLogs.enterpriseId, entId));
    }

    // 1) Platform admin creates shared mock provider & tests connectivity
    const platCreate = await app.inject({
      method: 'POST',
      url: '/api/admin/web-search/providers',
      headers: { cookie: adminCookie },
      payload: { vendor: 'mock', name: `平台模拟搜索-${suffix}`, isDefault: true, defaultMaxResults: 3 },
    });
    assert.equal(platCreate.statusCode, 201, platCreate.body);
    const platProviderId = (platCreate.json() as { provider: { id: string } }).provider.id;
    createdPlatformProviderIds.push(platProviderId);

    const platTest = await app.inject({
      method: 'POST',
      url: `/api/admin/web-search/providers/${platProviderId}/test`,
      headers: { cookie: adminCookie },
      payload: { query: 'Dify 竞品' },
    });
    assert.equal(platTest.statusCode, 200, platTest.body);
    assert.equal((platTest.json() as { ok: boolean; isMock: boolean }).ok, true);
    assert.equal((platTest.json() as { isMock: boolean }).isMock, true);

    // 2) Ordinary member cannot create/edit/delete enterprise providers (403)
    const memberCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/web-search/providers`,
      headers: { cookie: memberCookie },
      payload: { vendor: 'mock', name: '越权创建' },
    });
    assert.equal(memberCreate.statusCode, 403, memberCreate.body);

    // 3) Enterprise owner creates enterprise mock provider with monthlyQuota=2 & priority override
    const entCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/web-search/providers`,
      headers: { cookie: ownerCookie },
      payload: {
        vendor: 'tavily',
        name: `公司Tavily-${suffix}`,
        apiKey: 'tvly-secret-key-987654',
        isDefault: false,
      },
    });
    assert.equal(entCreate.statusCode, 201, entCreate.body);
    const tavilyId = (entCreate.json() as { provider: { id: string; keyHint: string | null } }).provider.id;
    assert.equal((entCreate.json() as { provider: { keyHint: string | null } }).provider.keyHint, 'tvly••••7654');

    // Ordinary member catalog MUST hide keyHint on both enterprise & platform items
    const memberCatalog = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/web-search/catalog`,
      headers: { cookie: memberCookie },
    });
    assert.equal(memberCatalog.statusCode, 200, memberCatalog.body);
    const memCatBody = memberCatalog.json() as {
      canManage: boolean;
      enterprise: Array<{ id: string; keyHint: string | null; hasApiKey: boolean }>;
      platform: Array<{ id: string; keyHint: string | null }>;
      effectiveProviderId: string | null;
    };
    assert.equal(memCatBody.canManage, false);
    const memTavily = memCatBody.enterprise.find((p) => p.id === tavilyId);
    assert.ok(memTavily);
    assert.equal(memTavily.keyHint, null);
    assert.equal(memTavily.hasApiKey, true);
    assert.equal(memCatBody.effectiveProviderId, tavilyId, 'enterprise provider must override platform default');

    // Delete Tavily provider so we can test mock default priority & monthly quota
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/web-search/providers/${tavilyId}`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(delRes.statusCode, 200, delRes.body);

    const entMockCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/web-search/providers`,
      headers: { cookie: ownerCookie },
      payload: {
        vendor: 'mock',
        name: `公司模拟-${suffix}`,
        isDefault: true,
        defaultMaxResults: 2,
        monthlyQuota: 2,
      },
    });
    assert.equal(entMockCreate.statusCode, 201, entMockCreate.body);
    const entMockId = (entMockCreate.json() as { provider: { id: string } }).provider.id;

    // 4) MCP tools/list exposes company_web_search
    assert.ok(COMPANY_MCP_TOOLS.some((t) => t.name === 'company_web_search'));
    const { token: mcpToken } = await issueDshGatewayToken(dbHandle.db, {
      enterpriseId: entId,
      instanceId: `test-req056-${suffix}`,
    });
    const listRes = await app.inject({
      method: 'POST',
      url: '/api/dsh/mcp',
      headers: { authorization: `Bearer ${mcpToken}` },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    assert.equal(listRes.statusCode, 200, listRes.body);
    const listedTools = (listRes.json() as { result: { tools: Array<{ name: string }> } }).result.tools;
    assert.ok(listedTools.some((t) => t.name === 'company_web_search'));

    // 5) Coordinator invokes company_web_search (uses enterprise mock provider: usage 1/2)
    const coordOut = (await executeCompanyMcpTool(
      { db: dbHandle.db, gateway, storage, chatEvents, sessionSecret: config.sessionSecret },
      {
        enterpriseId: entId,
        userId: ownerId,
        displayName: 'WsOwner',
        role: 'owner',
        permissions: ['models:manage'],
        roomId: null,
        roomKind: 'task_thread',
        roleKey: 'role_a01',
        isCoordinator: true,
        isGroupSession: false,
        dshSessionId: `sess-coord-${suffix}`,
      },
      'company_web_search',
      { query: 'Coze Dify 对比' },
    )) as { providerName: string; isMock: boolean; results: unknown[] };
    assert.equal(coordOut.providerName, `公司模拟-${suffix}`);
    assert.equal(coordOut.isMock, true);
    assert.equal(coordOut.results.length, 2);

    // 6) Advisory-only role_a03 is ALLOWED to call company_web_search (usage 2/2)
    const advOut = (await executeCompanyMcpTool(
      { db: dbHandle.db, gateway, storage, chatEvents, sessionSecret: config.sessionSecret },
      {
        enterpriseId: entId,
        userId: memberId,
        displayName: 'WsMember',
        role: 'member',
        permissions: [],
        roomId: null,
        roomKind: 'task_thread',
        roleKey: 'role_a03',
        isCoordinator: false,
        isGroupSession: false,
        dshSessionId: `sess-a03-${suffix}`,
      },
      'company_web_search',
      { query: 'Poe OpenRouter 定位', maxResults: 1 },
    )) as { results: unknown[] };
    assert.equal(advOut.results.length, 1);

    // 7) 3rd call hits monthlyQuota=2 -> QUOTA_EXCEEDED (429)
    await assert.rejects(
      () =>
        executeCompanyMcpTool(
          { db: dbHandle.db, gateway, storage, chatEvents, sessionSecret: config.sessionSecret },
          {
            enterpriseId: entId,
            userId: ownerId,
            displayName: 'WsOwner',
            role: 'owner',
            permissions: ['models:manage'],
            roomId: null,
            roomKind: 'task_thread',
            roleKey: 'role_a01',
            isCoordinator: true,
            isGroupSession: false,
            dshSessionId: `sess-quota-${suffix}`,
          },
          'company_web_search',
          { query: '超配额测试' },
        ),
      (err: unknown) =>
        err instanceof Error &&
        'httpStatus' in err &&
        (err as { httpStatus: number }).httpStatus === 429,
    );

    // Verify audit logs persisted
    const logs = await dbHandle.db
      .select()
      .from(webSearchLogs)
      .where(eq(webSearchLogs.enterpriseId, entId));
    assert.equal(logs.length, 2);
    assert.ok(logs.every((l) => l.providerId === entMockId && l.status === 'ok'));

    // 8) 7th capability unified default routing & anti-silent-fallback checks
    const memSetDefault = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entId}/web-search/default`,
      headers: { cookie: memberCookie },
      payload: { mode: 'disabled' },
    });
    assert.equal(memSetDefault.statusCode, 403, memSetDefault.body);

    // Explicitly pin native_model (Qwen) — overrides even active standalone mock providers
    const pinNativeRes = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entId}/web-search/default`,
      headers: { cookie: ownerCookie },
      payload: { mode: 'native_model', modelProviderId: qwenRow!.id },
    });
    assert.equal(pinNativeRes.statusCode, 200, pinNativeRes.body);
    const pinnedNativeOut = (await executeCompanyMcpTool(
      { db: dbHandle.db, gateway: stubGateway, storage, chatEvents, sessionSecret: config.sessionSecret },
      {
        enterpriseId: entId,
        userId: ownerId,
        displayName: 'WsOwner',
        role: 'owner',
        permissions: ['models:manage'],
        roomId: null,
        roomKind: 'task_thread',
        roleKey: 'role_a01',
        isCoordinator: true,
        isGroupSession: false,
        dshSessionId: `sess-pin-native-${suffix}`,
      },
      'company_web_search',
      { query: '显式锁定千问测试' },
    )) as { vendor: string; model: string };
    assert.equal(pinnedNativeOut.vendor, 'model_native:qwen');
    assert.equal(pinnedNativeOut.model, 'qwen-plus');

    // Disabling pinned Qwen MUST report invalid & return { conflict: true } (NO silent fallback to platform/enterprise mock)
    await dbHandle.db
      .update(modelProviders)
      .set({ enabled: false })
      .where(eq(modelProviders.id, qwenRow!.id));
    const invalidCatRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/web-search/catalog`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(invalidCatRes.statusCode, 200, invalidCatRes.body);
    assert.equal(
      (invalidCatRes.json() as { defaultSetting: { invalid: boolean } }).defaultSetting.invalid,
      true,
    );
    const conflictNativeOut = (await executeCompanyMcpTool(
      { db: dbHandle.db, gateway: stubGateway, storage, chatEvents, sessionSecret: config.sessionSecret },
      {
        enterpriseId: entId,
        userId: ownerId,
        displayName: 'WsOwner',
        role: 'owner',
        permissions: ['models:manage'],
        roomId: null,
        roomKind: 'task_thread',
        roleKey: 'role_a01',
        isCoordinator: true,
        isGroupSession: false,
        dshSessionId: `sess-pin-native-bad-${suffix}`,
      },
      'company_web_search',
      { query: '失效锁定测试' },
    )) as { conflict?: boolean; results: unknown[] };
    assert.equal(conflictNativeOut.conflict, true);
    assert.deepEqual(conflictNativeOut.results, []);

    // Pin standalone provider, then disable it -> must return { conflict: true } (NO silent fallback)
    const pinProvRes = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entId}/web-search/default`,
      headers: { cookie: ownerCookie },
      payload: { mode: 'provider', providerId: entMockId },
    });
    assert.equal(pinProvRes.statusCode, 200, pinProvRes.body);
    await dbHandle.db
      .update(webSearchProviders)
      .set({ enabled: false })
      .where(eq(webSearchProviders.id, entMockId));
    const conflictProvOut = (await executeCompanyMcpTool(
      { db: dbHandle.db, gateway: stubGateway, storage, chatEvents, sessionSecret: config.sessionSecret },
      {
        enterpriseId: entId,
        userId: ownerId,
        displayName: 'WsOwner',
        role: 'owner',
        permissions: ['models:manage'],
        roomId: null,
        roomKind: 'task_thread',
        roleKey: 'role_a01',
        isCoordinator: true,
        isGroupSession: false,
        dshSessionId: `sess-pin-prov-bad-${suffix}`,
      },
      'company_web_search',
      { query: '搜索源停用测试' },
    )) as { conflict?: boolean; results: unknown[] };
    assert.equal(conflictProvOut.conflict, true);
    assert.deepEqual(conflictProvOut.results, []);

    // Explicitly disabled -> returns { disabled: true, results: [] }
    const disableRes = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entId}/web-search/default`,
      headers: { cookie: ownerCookie },
      payload: { mode: 'disabled' },
    });
    assert.equal(disableRes.statusCode, 200, disableRes.body);
    const disabledOut = (await executeCompanyMcpTool(
      { db: dbHandle.db, gateway: stubGateway, storage, chatEvents, sessionSecret: config.sessionSecret },
      {
        enterpriseId: entId,
        userId: ownerId,
        displayName: 'WsOwner',
        role: 'owner',
        permissions: ['models:manage'],
        roomId: null,
        roomKind: 'task_thread',
        roleKey: 'role_a01',
        isCoordinator: true,
        isGroupSession: false,
        dshSessionId: `sess-disabled-${suffix}`,
      },
      'company_web_search',
      { query: '关闭联网测试' },
    )) as { disabled?: boolean; results: unknown[] };
    assert.equal(disabledOut.disabled, true);
    assert.deepEqual(disabledOut.results, []);

    // Restore auto -> resolves to active platform mock provider
    const autoRes = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entId}/web-search/default`,
      headers: { cookie: ownerCookie },
      payload: { mode: 'auto' },
    });
    assert.equal(autoRes.statusCode, 200, autoRes.body);
    assert.equal(
      (autoRes.json() as { defaultSetting: { resolved: { id: string } | null } }).defaultSetting.resolved?.id,
      platProviderId,
    );
  } finally {
    if (createdPlatformProviderIds.length > 0) {
      await dbHandle.db
        .delete(webSearchProviders)
        .where(inArray(webSearchProviders.id, createdPlatformProviderIds));
    }
    if (createdEntIds.length > 0) {
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    if (createdAdminIds.length > 0) {
      await dbHandle.db.delete(adminUsers).where(inArray(adminUsers.id, createdAdminIds));
    }
    await app.close();
    await chatEvents.close();
    await redis.close();
    storage.destroy();
    await dbHandle.close();
  }
});
