import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  accountModelDefaults,
  adminUsers,
  createDb,
  deriveGatewayInternalToken,
  enterprises,
  loadRuntimeConfig,
  modelProviders,
  modelRequests,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { eq, inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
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

test('REQ-013 integration: account-scoped personal models, keyHint isolation, catalog/probe, defaults version lock, image-only guard, and pricing', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  // Second pass confirms migration 0005-0007 idempotency.
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-m5-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });

  const internalToken = deriveGatewayInternalToken(config.sessionSecret);
  const gatewayModuleUrl = pathToFileURL(
    resolve(config.repoRoot, 'apps/model-gateway/dist/server.js'),
  ).href;
  const { buildGatewayServer } = (await import(gatewayModuleUrl)) as {
    buildGatewayServer: (opts: {
      db: typeof dbHandle.db;
      masterKeyHex: string;
      internalToken: string;
    }) => Server;
  };
  const gatewayServer = buildGatewayServer({
    db: dbHandle.db,
    masterKeyHex: config.gatewayMasterKey,
    internalToken,
  });
  await new Promise<void>((resolve) => gatewayServer.listen(0, '127.0.0.1', resolve));
  const gatewayPort = (gatewayServer.address() as AddressInfo).port;
  const gatewayUrl = `http://127.0.0.1:${gatewayPort}`;

  const suffix = randomUUID().slice(0, 8);
  const emailA = `m5-a-${suffix}@test.local`;
  const emailB = `m5-b-${suffix}@test.local`;
  const adminName = `m5-admin-${suffix}`;
  const createdEnterpriseIds: string[] = [];
  const createdProviderIds: string[] = [];
  const createdUserIds: string[] = [];

  await dbHandle.db.insert(adminUsers).values({
    username: adminName,
    displayName: 'M5 Admin',
    passwordHash: hashPassword('AdminPass123!'),
    isOwner: true,
  });

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl,
  });

  try {
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: emailA, displayName: '用户甲', password: 'UserPass123!' },
    });
    assert.equal(regA.statusCode, 201, regA.body);
    const cookieA = cookieHeader(regA, 'dc_user_sid');
    createdUserIds.push(regA.json().user.id);

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: emailB, displayName: '用户乙', password: 'UserPass123!' },
    });
    assert.equal(regB.statusCode, 201, regB.body);
    const cookieB = cookieHeader(regB, 'dc_user_sid');
    createdUserIds.push(regB.json().user.id);

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/admin/auth/login',
      payload: { username: adminName, password: 'AdminPass123!' },
    });
    assert.equal(adminLogin.statusCode, 200, adminLogin.body);
    const adminCookie = cookieHeader(adminLogin, 'dc_admin_sid');

    // Create two AI companies under user A to verify account-scoped defaults apply across both.
    const ent1 = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: '账号模型测试公司1', slug: `m5-c1-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(ent1.statusCode, 201, ent1.body);
    const ent1Id = ent1.json().enterprise.id as string;
    createdEnterpriseIds.push(ent1Id);

    const ent2 = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: '账号模型测试公司2', slug: `m5-c2-${suffix}`, template: 'airumo-sandbox' },
    });
    assert.equal(ent2.statusCode, 201, ent2.body);
    const ent2Id = ent2.json().enterprise.id as string;
    createdEnterpriseIds.push(ent2Id);

    // 1. Admin creates a platform model with secret + pricing; user view must hide keyHint.
    const platSecret = `sk-plat-secret-${suffix}9876`;
    const platCreate = await app.inject({
      method: 'POST',
      url: '/api/admin/models/providers',
      headers: { cookie: adminCookie },
      payload: {
        vendor: 'deepseek',
        region: 'default',
        purposeScope: 'chat',
        name: `平台测试DeepSeek-${suffix}`,
        defaultModel: 'deepseek-chat',
        apiKey: platSecret,
        pricingJson: { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 8, source: 'custom' },
        enabled: true,
        isDefault: false,
      },
    });
    assert.equal(platCreate.statusCode, 201, platCreate.body);
    const platId = platCreate.json().provider.id as string;
    createdProviderIds.push(platId);
    assert.ok(platCreate.json().provider.keyHint?.endsWith('9876'));

    // Admin updates pricing inline
    const platPricePatch = await app.inject({
      method: 'PATCH',
      url: `/api/admin/models/providers/${platId}`,
      headers: { cookie: adminCookie },
      payload: {
        pricingJson: { currency: 'USD', inputPerMillion: 0.5, outputPerMillion: 1.5, source: 'custom' },
      },
    });
    assert.equal(platPricePatch.statusCode, 200, platPricePatch.body);
    assert.equal(platPricePatch.json().provider.pricingJson.currency, 'USD');

    // User A sees platform model with updated pricing and strictly null keyHint
    const userCatalog = await app.inject({
      method: 'GET',
      url: '/api/personal/models/providers',
      headers: { cookie: cookieA },
    });
    assert.equal(userCatalog.statusCode, 200, userCatalog.body);
    assert.ok(userCatalog.json().vendors.length >= 9);
    const visiblePlat = userCatalog.json().platform.find((p: { id: string }) => p.id === platId);
    assert.ok(visiblePlat);
    assert.equal(visiblePlat.keyHint, null);
    assert.equal(visiblePlat.pricingJson.currency, 'USD');
    assert.equal(visiblePlat.pricingJson.inputPerMillion, 0.5);
    assert.equal(userCatalog.body.includes(platSecret), false);
    assert.equal(userCatalog.body.includes('encryptedApiKey'), false);

    // 2. Personal catalog & probe for synthetic_mock (all / chat / image / video)
    const allCatalog = await app.inject({
      method: 'POST',
      url: '/api/personal/models/catalog',
      headers: { cookie: cookieA },
      payload: { vendor: 'synthetic_mock', purposeScope: 'all' },
    });
    assert.equal(allCatalog.statusCode, 200, allCatalog.body);
    assert.ok(allCatalog.json().models.includes('mock-robot-v1'));
    assert.ok(allCatalog.json().models.includes('mock-image-v1'));
    assert.ok(allCatalog.json().models.includes('mock-video-v1'));

    const chatCatalog = await app.inject({
      method: 'POST',
      url: '/api/personal/models/catalog',
      headers: { cookie: cookieA },
      payload: { vendor: 'synthetic_mock', purposeScope: 'chat' },
    });
    assert.equal(chatCatalog.statusCode, 200, chatCatalog.body);
    assert.ok(chatCatalog.json().models.includes('mock-robot-v1'));

    const imgCatalog = await app.inject({
      method: 'POST',
      url: '/api/personal/models/catalog',
      headers: { cookie: cookieA },
      payload: { vendor: 'synthetic_mock', purposeScope: 'image' },
    });
    assert.equal(imgCatalog.statusCode, 200, imgCatalog.body);
    assert.ok(imgCatalog.json().models.includes('mock-image-v1'));

    const videoCatalog = await app.inject({
      method: 'POST',
      url: '/api/personal/models/catalog',
      headers: { cookie: cookieA },
      payload: { vendor: 'synthetic_mock', purposeScope: 'video' },
    });
    assert.equal(videoCatalog.statusCode, 200, videoCatalog.body);
    assert.deepEqual(videoCatalog.json().models, ['mock-video-v1']);

    const imgProbe = await app.inject({
      method: 'POST',
      url: '/api/personal/models/probe',
      headers: { cookie: cookieA },
      payload: { vendor: 'synthetic_mock', purposeScope: 'image', model: 'mock-image-v1' },
    });
    assert.equal(imgProbe.statusCode, 200, imgProbe.body);
    assert.equal(imgProbe.json().ok, true);
    assert.match(imgProbe.json().message, /未触发出图/);

    const videoProbe = await app.inject({
      method: 'POST',
      url: '/api/personal/models/probe',
      headers: { cookie: cookieA },
      payload: { vendor: 'synthetic_mock', purposeScope: 'video', model: 'mock-video-v1' },
    });
    assert.equal(videoProbe.statusCode, 200, videoProbe.body);
    assert.equal(videoProbe.json().ok, true);
    assert.match(videoProbe.json().message, /未触发视频生成/);

    // 3. Create personal chat model with API key hint, edit leaving apiKey blank preserves keyHint
    const personalChat = await app.inject({
      method: 'POST',
      url: '/api/personal/models/providers',
      headers: { cookie: cookieA },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'chat',
        name: `个人主模拟-${suffix}`,
        defaultModel: 'mock-robot-v1',
        apiKey: 'sk-personal-keep-4321',
      },
    });
    assert.equal(personalChat.statusCode, 201, personalChat.body);
    const persChatId = personalChat.json().provider.id as string;
    const origHint = personalChat.json().provider.keyHint;
    assert.ok(origHint?.endsWith('4321'));

    const personalEdit = await app.inject({
      method: 'PATCH',
      url: `/api/personal/models/providers/${persChatId}`,
      headers: { cookie: cookieA },
      payload: { name: `个人主模拟-已改名-${suffix}`, apiKey: '' },
    });
    assert.equal(personalEdit.statusCode, 200, personalEdit.body);
    assert.equal(personalEdit.json().provider.keyHint, origHint);

    // Create personal image model
    const personalImg = await app.inject({
      method: 'POST',
      url: '/api/personal/models/providers',
      headers: { cookie: cookieA },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'image',
        name: `个人生图-${suffix}`,
        defaultModel: 'mock-image-v1',
      },
    });
    assert.equal(personalImg.statusCode, 201, personalImg.body);
    const persImgId = personalImg.json().provider.id as string;
    assert.equal(personalImg.json().provider.capabilities.imageOnly, true);
    assert.equal(personalImg.json().provider.capabilities.mediaOnly, true);

    // Create personal video model
    const personalVideo = await app.inject({
      method: 'POST',
      url: '/api/personal/models/providers',
      headers: { cookie: cookieA },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'video',
        name: `个人视频-${suffix}`,
        defaultModel: 'mock-video-v1',
      },
    });
    assert.equal(personalVideo.statusCode, 201, personalVideo.body);
    const persVideoId = personalVideo.json().provider.id as string;
    assert.equal(personalVideo.json().provider.capabilities.video, true);
    assert.equal(personalVideo.json().provider.capabilities.mediaOnly, true);

    // Cross-category edit guard: editing an existing chat model into a video model must fail 400.
    const crossCategoryEdit = await app.inject({
      method: 'PATCH',
      url: `/api/personal/models/providers/${persChatId}`,
      headers: { cookie: cookieA },
      payload: { defaultModel: 'mock-video-v1' },
    });
    assert.equal(crossCategoryEdit.statusCode, 400, crossCategoryEdit.body);

    // 4. Cross-account isolation: User B cannot patch/delete/test/catalog User A's personal model
    const crossPatch = await app.inject({
      method: 'PATCH',
      url: `/api/personal/models/providers/${persChatId}`,
      headers: { cookie: cookieB },
      payload: { name: '越权篡改' },
    });
    assert.equal(crossPatch.statusCode, 404);
    const crossDelete = await app.inject({
      method: 'DELETE',
      url: `/api/personal/models/providers/${persChatId}`,
      headers: { cookie: cookieB },
    });
    assert.equal(crossDelete.statusCode, 404);
    const crossCatalog = await app.inject({
      method: 'POST',
      url: '/api/personal/models/catalog',
      headers: { cookie: cookieB },
      payload: { providerId: persChatId, vendor: 'synthetic_mock', purposeScope: 'chat' },
    });
    assert.equal(crossCatalog.statusCode, 404);

    // 5. Defaults validation: platform mode with non-null choice rejected; image-only rejected for chat
    const badPlatformMode = await app.inject({
      method: 'POST',
      url: '/api/personal/models/defaults',
      headers: { cookie: cookieA },
      payload: {
        version: 0,
        mode: 'platform',
        choices: { chat: persChatId, reasoning: null, vision: null, image: null },
      },
    });
    assert.equal(badPlatformMode.statusCode, 400);

    const badImageAsChat = await app.inject({
      method: 'POST',
      url: '/api/personal/models/defaults',
      headers: { cookie: cookieA },
      payload: {
        version: 0,
        mode: 'custom',
        choices: { chat: persImgId, reasoning: null, vision: null, image: null },
      },
    });
    assert.equal(badImageAsChat.statusCode, 400);

    const badVideoAsChat = await app.inject({
      method: 'POST',
      url: '/api/personal/models/defaults',
      headers: { cookie: cookieA },
      payload: {
        version: 0,
        mode: 'custom',
        choices: { chat: persVideoId, reasoning: null, vision: null, image: null, video: null },
      },
    });
    assert.equal(badVideoAsChat.statusCode, 400);

    // Valid custom save (version 0 -> 1) including video default
    const saveDefaults = await app.inject({
      method: 'POST',
      url: '/api/personal/models/defaults',
      headers: { cookie: cookieA },
      payload: {
        version: 0,
        mode: 'custom',
        choices: {
          chat: persChatId,
          reasoning: persChatId,
          vision: persChatId,
          image: persImgId,
          video: persVideoId,
        },
      },
    });
    assert.equal(saveDefaults.statusCode, 200, saveDefaults.body);
    assert.equal(saveDefaults.json().version, 1);
    assert.equal(saveDefaults.json().effective.chat, persChatId);
    assert.equal(saveDefaults.json().effective.image, persImgId);
    assert.equal(saveDefaults.json().effective.video, persVideoId);

    // Backward-compatibility: omitting choices.video preserves the previously saved video default (version 1 -> 2).
    const saveWithoutVideo = await app.inject({
      method: 'POST',
      url: '/api/personal/models/defaults',
      headers: { cookie: cookieA },
      payload: {
        version: 1,
        mode: 'custom',
        choices: { chat: persChatId, reasoning: persChatId, vision: persChatId, image: persImgId },
      },
    });
    assert.equal(saveWithoutVideo.statusCode, 200, saveWithoutVideo.body);
    assert.equal(saveWithoutVideo.json().version, 2);
    assert.equal(saveWithoutVideo.json().effective.video, persVideoId);

    // Direct infer specifying a pure-video provider must fail 400.
    const inferVideoBlocked = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${ent1Id}/models/infer`,
      headers: { cookie: cookieA },
      payload: {
        requestId: `m5-video-blocked-${suffix}`,
        providerId: persVideoId,
        purpose: 'm5-video-guard',
        prompt: '纯视频模型不应接受文本推理',
      },
    });
    assert.equal(inferVideoBlocked.statusCode, 400, inferVideoBlocked.body);

    // Optimistic version conflict (stale version 0) -> 409
    const staleSave = await app.inject({
      method: 'POST',
      url: '/api/personal/models/defaults',
      headers: { cookie: cookieA },
      payload: {
        version: 0,
        mode: 'platform',
        choices: { chat: null, reasoning: null, vision: null, image: null },
      },
    });
    assert.equal(staleSave.statusCode, 409);

    // 6. Account-level default applies identically across BOTH AI companies under User A
    const infer1 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${ent1Id}/models/infer`,
      headers: { cookie: cookieA },
      payload: {
        requestId: `m5-c1-${suffix}`,
        routingPurpose: 'chat',
        purpose: 'm5-account-routing',
        prompt: '验证公司1账号默认路由',
      },
    });
    assert.equal(infer1.statusCode, 200, infer1.body);
    assert.equal(infer1.json().request.providerId, persChatId);

    const infer2 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${ent2Id}/models/infer`,
      headers: { cookie: cookieA },
      payload: {
        requestId: `m5-c2-${suffix}`,
        routingPurpose: 'chat',
        purpose: 'm5-account-routing',
        prompt: '验证公司2账号默认路由',
      },
    });
    assert.equal(infer2.statusCode, 200, infer2.body);
    assert.equal(infer2.json().request.providerId, persChatId);

    // 7. Disabling the pinned personal model surfaces invalidPurposes and blocks auto-infer (409) without silent fallback
    const disableRes = await app.inject({
      method: 'PATCH',
      url: `/api/personal/models/providers/${persChatId}`,
      headers: { cookie: cookieA },
      payload: { enabled: false },
    });
    assert.equal(disableRes.statusCode, 200, disableRes.body);

    const invalidDefaults = await app.inject({
      method: 'GET',
      url: '/api/personal/models/defaults',
      headers: { cookie: cookieA },
    });
    assert.equal(invalidDefaults.statusCode, 200);
    assert.ok(invalidDefaults.json().invalidPurposes.includes('chat'));
    assert.equal(invalidDefaults.json().effective.chat, null);

    const blockedInfer = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${ent1Id}/models/infer`,
      headers: { cookie: cookieA },
      payload: {
        requestId: `m5-blocked-${suffix}`,
        routingPurpose: 'chat',
        purpose: 'm5-invalid-default',
        prompt: '不应静默切换至其他模型',
      },
    });
    assert.equal(blockedInfer.statusCode, 409);

    // Provider with existing request receipts cannot be deleted (409)
    const delWithReceipts = await app.inject({
      method: 'DELETE',
      url: `/api/personal/models/providers/${persChatId}`,
      headers: { cookie: cookieA },
    });
    assert.equal(delWithReceipts.statusCode, 409);
  } finally {
    await app.close();
    await new Promise<void>((resolve) => gatewayServer.close(() => resolve()));
    if (createdEnterpriseIds.length > 0) {
      await dbHandle.db.delete(modelRequests).where(inArray(modelRequests.enterpriseId, createdEnterpriseIds));
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEnterpriseIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(accountModelDefaults).where(inArray(accountModelDefaults.userId, createdUserIds));
      await dbHandle.db.delete(modelProviders).where(inArray(modelProviders.ownerUserId, createdUserIds));
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    if (createdProviderIds.length > 0) {
      await dbHandle.db.delete(modelProviders).where(inArray(modelProviders.id, createdProviderIds));
    }
    await dbHandle.db.delete(adminUsers).where(eq(adminUsers.username, adminName));
    await redis.close();
    storage.destroy();
    await dbHandle.close();
  }
});
