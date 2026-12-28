import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { ENTERPRISE_PERMISSIONS, MODEL_PURPOSES } from '@dofwd-company/contracts';
import {
  accountModelDefaults,
  adminUsers,
  auditLogs,
  createDb,
  deriveGatewayInternalToken,
  enterpriseModelDefaults,
  enterprises,
  loadRuntimeConfig,
  modelProviders,
  modelRequests,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { and, eq, inArray } from 'drizzle-orm';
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

test('REQ-027 integration: company 6-purpose model pool, models:manage permission, keyHint masking, 409 no-fallback & migration 0019 idempotency', async () => {
  assert.equal(ENTERPRISE_PERMISSIONS.length, 10);
  assert.ok(ENTERPRISE_PERMISSIONS.includes('models:manage'));
  assert.deepEqual([...MODEL_PURPOSES], ['chat', 'reasoning', 'vision', 'image', 'video', 'audio']);

  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  // Second pass confirms migration 0019 idempotency.
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req027-test`,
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
  await new Promise<void>((resolveListen) => gatewayServer.listen(0, '127.0.0.1', resolveListen));
  const gatewayPort = (gatewayServer.address() as AddressInfo).port;
  const gatewayUrl = `http://127.0.0.1:${gatewayPort}`;

  const suffix = randomUUID().slice(0, 8);
  const adminName = `req027-admin-${suffix}`;
  const createdEnterpriseIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdPlatformProviderIds: string[] = [];

  await dbHandle.db.insert(adminUsers).values({
    username: adminName,
    displayName: 'REQ027 Admin',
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
    async function registerUser(label: string) {
      const reg = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: {
          email: `req027-${label}-${suffix}@test.local`,
          displayName: `成员_${label}`,
          password: 'UserPass123!',
        },
      });
      assert.equal(reg.statusCode, 201, reg.body);
      const userId = reg.json().user.id as string;
      const cookie = cookieHeader(reg, 'dc_user_sid');
      createdUserIds.push(userId);
      return { userId, cookie };
    }

    async function inviteAndAccept(entId: string, ownerCookie: string, userCookie: string, permissions: string[]) {
      const inv = await app.inject({
        method: 'POST',
        url: `/api/enterprises/${entId}/invitations`,
        headers: { cookie: ownerCookie },
        payload: {
          kind: 'share_link',
          presetLabel: '测试成员',
          permissions,
          expiresInDays: 3,
          maxUses: 1,
        },
      });
      assert.equal(inv.statusCode, 201, inv.body);
      const token = String(inv.json().invitePath).split('/').pop()!;
      const acc = await app.inject({
        method: 'POST',
        url: `/api/invitations/${token}/accept`,
        headers: { cookie: userCookie },
        payload: {},
      });
      assert.equal(acc.statusCode, 200, acc.body);
    }

    const ownerA = await registerUser('ownerA');
    const memberA = await registerUser('memberA');
    const managerA = await registerUser('managerA');
    const ownerB = await registerUser('ownerB');

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/admin/auth/login',
      payload: { username: adminName, password: 'AdminPass123!' },
    });
    assert.equal(adminLogin.statusCode, 200, adminLogin.body);
    const adminCookie = cookieHeader(adminLogin, 'dc_admin_sid');

    // Create a platform fallback chat model (must NEVER be silently billed when pinned company model is disabled).
    const platRes = await app.inject({
      method: 'POST',
      url: '/api/admin/models/providers',
      headers: { cookie: adminCookie },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'chat',
        name: `平台兜底-${suffix}`,
        defaultModel: 'mock-robot-v1',
        enabled: true,
        isDefault: true,
      },
    });
    assert.equal(platRes.statusCode, 201, platRes.body);
    createdPlatformProviderIds.push(platRes.json().provider.id as string);

    // Create Enterprise A & B
    const entARes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerA.cookie },
      payload: { name: 'REQ027 模型池公司A', slug: `req027-a-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entARes.statusCode, 201, entARes.body);
    const entAId = entARes.json().enterprise.id as string;
    createdEnterpriseIds.push(entAId);

    const entBRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerB.cookie },
      payload: { name: 'REQ027 隔离公司B', slug: `req027-b-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entBRes.statusCode, 201, entBRes.body);
    const entBId = entBRes.json().enterprise.id as string;
    createdEnterpriseIds.push(entBId);

    // Invite ordinary memberA (without models:manage) and managerA (with models:manage)
    await inviteAndAccept(entAId, ownerA.cookie, memberA.cookie, ['campaign:create', 'analytics:view']);
    await inviteAndAccept(entAId, ownerA.cookie, managerA.cookie, ['models:manage', 'analytics:view']);

    // 1. Owner creates company chat, image, video, and audio models with pricing & API key hint
    const secretKey = `sk-ent-secret-${suffix}7788`;
    const chatCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/models/providers`,
      headers: { cookie: ownerA.cookie },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'chat',
        name: `公司主对话-${suffix}`,
        defaultModel: 'mock-robot-v1',
        apiKey: secretKey,
        pricingJson: { currency: 'CNY', inputPerMillion: 1.5, outputPerMillion: 4.5, source: 'custom' },
        enabled: true,
        isDefault: true,
      },
    });
    assert.equal(chatCreate.statusCode, 201, chatCreate.body);
    const entChatId = chatCreate.json().provider.id as string;
    assert.ok(chatCreate.json().provider.keyHint?.endsWith('7788'));
    assert.equal(chatCreate.json().provider.pricingJson.currency, 'CNY');

    const imgCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/models/providers`,
      headers: { cookie: ownerA.cookie },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'image',
        name: `公司生图-${suffix}`,
        defaultModel: 'mock-image-v1',
        enabled: true,
        isImageDefault: true,
      },
    });
    assert.equal(imgCreate.statusCode, 201, imgCreate.body);
    const entImgId = imgCreate.json().provider.id as string;

    const videoCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/models/providers`,
      headers: { cookie: ownerA.cookie },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'video',
        name: `公司视频-${suffix}`,
        defaultModel: 'mock-video-v1',
        enabled: true,
        isVideoDefault: true,
      },
    });
    assert.equal(videoCreate.statusCode, 201, videoCreate.body);
    const entVideoId = videoCreate.json().provider.id as string;

    // Delegated managerA (models:manage) can create & probe the audio model!
    const audioCatalog = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/models/providers/catalog`,
      headers: { cookie: managerA.cookie },
      payload: { vendor: 'synthetic_mock', purposeScope: 'audio' },
    });
    assert.equal(audioCatalog.statusCode, 200, audioCatalog.body);
    assert.deepEqual(audioCatalog.json().models, ['mock-audio-v1']);

    const audioProbe = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/models/providers/probe`,
      headers: { cookie: managerA.cookie },
      payload: { vendor: 'synthetic_mock', purposeScope: 'audio', model: 'mock-audio-v1' },
    });
    assert.equal(audioProbe.statusCode, 200, audioProbe.body);
    assert.equal(audioProbe.json().ok, true);
    assert.match(audioProbe.json().message, /音频\/语音/);

    const audioCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/models/providers`,
      headers: { cookie: managerA.cookie },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'audio',
        name: `公司语音-${suffix}`,
        defaultModel: 'mock-audio-v1',
        enabled: true,
        isAudioDefault: true,
      },
    });
    assert.equal(audioCreate.statusCode, 201, audioCreate.body);
    const entAudioId = audioCreate.json().provider.id as string;
    assert.equal(audioCreate.json().provider.capabilities.audio, true);
    assert.equal(audioCreate.json().provider.capabilities.audioOnly, true);
    assert.equal(audioCreate.json().provider.capabilities.mediaOnly, true);

    // 2. Guard: pure audio/image/video cannot be assigned to chat/reasoning/vision or called via /infer
    for (const badId of [entAudioId, entImgId, entVideoId]) {
      const badDefaults = await app.inject({
        method: 'PUT',
        url: `/api/enterprises/${entAId}/models/defaults`,
        headers: { cookie: ownerA.cookie },
        payload: {
          version: 0,
          mode: 'custom',
          choices: { chat: badId, reasoning: null, vision: null, image: null, video: null, audio: null },
        },
      });
      assert.equal(badDefaults.statusCode, 400, `expected 400 for assigning ${badId} to chat`);

      const badInfer = await app.inject({
        method: 'POST',
        url: `/api/enterprises/${entAId}/models/infer`,
        headers: { cookie: ownerA.cookie },
        payload: {
          requestId: `req027-bad-${badId.slice(0, 8)}-${suffix}`,
          providerId: badId,
          purpose: 'req027-guard',
          prompt: '纯媒体模型不允许文本推理',
        },
      });
      assert.equal(badInfer.statusCode, 400, `expected 400 for inferring with ${badId}`);
    }

    // 3. Save all 6 purpose defaults + optimistic lock verification
    const saveDefaults = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entAId}/models/defaults`,
      headers: { cookie: managerA.cookie },
      payload: {
        version: 0,
        mode: 'custom',
        choices: {
          chat: entChatId,
          reasoning: entChatId,
          vision: entChatId,
          image: entImgId,
          video: entVideoId,
          audio: entAudioId,
        },
      },
    });
    assert.equal(saveDefaults.statusCode, 200, saveDefaults.body);
    assert.equal(saveDefaults.json().version, 1);
    assert.equal(saveDefaults.json().effective.audio, entAudioId);

    const staleSave = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entAId}/models/defaults`,
      headers: { cookie: ownerA.cookie },
      payload: {
        version: 0,
        mode: 'platform',
        choices: { chat: null, reasoning: null, vision: null, image: null, video: null, audio: null },
      },
    });
    assert.equal(staleSave.statusCode, 409, staleSave.body);

    // 4. Ordinary member (zero personal models, no models:manage):
    //    - can infer directly using company pool
    //    - sees capability readiness with strictly null keyHint and no secrets
    //    - receives 403 on all write/probe/catalog endpoints
    const memberInfer = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/models/infer`,
      headers: { cookie: memberA.cookie },
      payload: {
        requestId: `req027-mem-${suffix}`,
        routingPurpose: 'chat',
        purpose: 'req027-member-zero-config',
        prompt: '普通成员免配置直接调用公司模型池',
      },
    });
    assert.equal(memberInfer.statusCode, 200, memberInfer.body);
    assert.equal(memberInfer.json().request.providerId, entChatId);

    const memberCatalog = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entAId}/models/catalog`,
      headers: { cookie: memberA.cookie },
    });
    assert.equal(memberCatalog.statusCode, 200, memberCatalog.body);
    assert.equal(memberCatalog.json().canManageModels, false);
    assert.equal(memberCatalog.body.includes(secretKey), false);
    assert.equal(memberCatalog.body.includes('7788'), false);
    assert.equal(memberCatalog.body.includes('encryptedApiKey'), false);
    for (const item of memberCatalog.json().enterprise as Array<{ keyHint: string | null }>) {
      assert.equal(item.keyHint, null, 'ordinary member must NEVER see enterprise keyHint');
    }

    const memberWriteChecks = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/enterprises/${entAId}/models/providers`,
        headers: { cookie: memberA.cookie },
        payload: { vendor: 'synthetic_mock', name: '越权添加', defaultModel: 'mock-robot-v1' },
      }),
      app.inject({
        method: 'PATCH',
        url: `/api/enterprises/${entAId}/models/providers/${entChatId}`,
        headers: { cookie: memberA.cookie },
        payload: { name: '越权编辑' },
      }),
      app.inject({
        method: 'DELETE',
        url: `/api/enterprises/${entAId}/models/providers/${entAudioId}`,
        headers: { cookie: memberA.cookie },
      }),
      app.inject({
        method: 'PUT',
        url: `/api/enterprises/${entAId}/models/defaults`,
        headers: { cookie: memberA.cookie },
        payload: {
          version: 1,
          mode: 'platform',
          choices: { chat: null, reasoning: null, vision: null, image: null, video: null, audio: null },
        },
      }),
      app.inject({
        method: 'POST',
        url: `/api/enterprises/${entAId}/models/providers/probe`,
        headers: { cookie: memberA.cookie },
        payload: { vendor: 'synthetic_mock', purposeScope: 'chat', model: 'mock-robot-v1' },
      }),
      app.inject({
        method: 'POST',
        url: `/api/enterprises/${entAId}/models/providers/catalog`,
        headers: { cookie: memberA.cookie },
        payload: { vendor: 'synthetic_mock', purposeScope: 'chat' },
      }),
    ]);
    for (const res of memberWriteChecks) {
      assert.equal(res.statusCode, 403, `expected 403 for member write check, got ${res.statusCode}: ${res.body}`);
    }

    // 5. Cross-enterprise isolation: ownerB receives 403 on Enterprise A models
    const crossChecks = await Promise.all([
      app.inject({
        method: 'GET',
        url: `/api/enterprises/${entAId}/models/catalog`,
        headers: { cookie: ownerB.cookie },
      }),
      app.inject({
        method: 'GET',
        url: `/api/enterprises/${entAId}/models/defaults`,
        headers: { cookie: ownerB.cookie },
      }),
      app.inject({
        method: 'POST',
        url: `/api/enterprises/${entAId}/models/providers`,
        headers: { cookie: ownerB.cookie },
        payload: { vendor: 'synthetic_mock', name: '跨公司越权', defaultModel: 'mock-robot-v1' },
      }),
    ]);
    for (const res of crossChecks) {
      assert.equal(res.statusCode, 403, `expected 403 for cross-enterprise access, got ${res.statusCode}`);
    }

    // 6. Disabling pinned company chat triggers 409 CONFLICT on BOTH auto-route AND explicit providerId (NO silent fallback to platform!)
    const disableRes = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entAId}/models/providers/${entChatId}`,
      headers: { cookie: ownerA.cookie },
      payload: { enabled: false },
    });
    assert.equal(disableRes.statusCode, 200, disableRes.body);

    const autoBlocked = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/models/infer`,
      headers: { cookie: memberA.cookie },
      payload: {
        requestId: `req027-auto-blk-${suffix}`,
        routingPurpose: 'chat',
        purpose: 'req027-no-fallback',
        prompt: '禁止静默切换至平台计费',
      },
    });
    assert.equal(autoBlocked.statusCode, 409, autoBlocked.body);

    const explicitBlocked = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/models/infer`,
      headers: { cookie: memberA.cookie },
      payload: {
        requestId: `req027-exp-blk-${suffix}`,
        providerId: entChatId,
        routingPurpose: 'chat',
        purpose: 'req027-no-fallback-explicit',
        prompt: '显式指定已停用模型必须 409',
      },
    });
    assert.equal(explicitBlocked.statusCode, 409, explicitBlocked.body);

    // 7. Revoke models:manage from managerA -> subsequent write returns 403
    const revokeRes = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entAId}/members/${managerA.userId}/permissions`,
      headers: { cookie: ownerA.cookie },
      payload: { permissions: ['analytics:view'] },
    });
    assert.equal(revokeRes.statusCode, 200, revokeRes.body);
    const revokedWrite = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/models/providers`,
      headers: { cookie: managerA.cookie },
      payload: { vendor: 'synthetic_mock', name: '撤权后添加', defaultModel: 'mock-robot-v1' },
    });
    assert.equal(revokedWrite.statusCode, 403, revokedWrite.body);

    // 8. Verify 0019 SQL data migration idempotency on legacy personal model -> Enterprise B
    const [legacyPersonal] = await dbHandle.db
      .insert(modelProviders)
      .values({
        scope: 'personal',
        enterpriseId: null,
        ownerUserId: ownerB.userId,
        providerKind: 'synthetic_mock',
        vendor: 'synthetic_mock',
        region: 'default',
        purposeScope: 'chat',
        reasoningMode: 'auto',
        name: `历史个人模型-${suffix}`,
        baseUrl: '',
        defaultModel: 'mock-robot-v1',
        enabled: true,
        isDefault: true,
        isImageDefault: false,
        isVideoDefault: false,
        isAudioDefault: false,
        createdById: ownerB.userId,
      })
      .returning();
    assert.ok(legacyPersonal);

    await dbHandle.db.insert(accountModelDefaults).values({
      userId: ownerB.userId,
      version: 1,
      mode: 'personal',
      chatProviderId: legacyPersonal.id,
    });

    const migrationSql = readFileSync(
      resolve(config.repoRoot, 'packages/db/migrations/0019_enterprise_model_pool.sql'),
      'utf8',
    );
    await dbHandle.pool.query(migrationSql);
    await dbHandle.pool.query(migrationSql); // re-run confirms zero duplicate inserts

    const copiedRows = await dbHandle.db
      .select()
      .from(modelProviders)
      .where(
        and(
          eq(modelProviders.scope, 'enterprise'),
          eq(modelProviders.enterpriseId, entBId),
          eq(modelProviders.name, `历史个人模型-${suffix}`),
        ),
      );
    assert.equal(copiedRows.length, 1, 'migration 0019 must copy personal model once (idempotent)');

    const [entBDefaults] = await dbHandle.db
      .select()
      .from(enterpriseModelDefaults)
      .where(eq(enterpriseModelDefaults.enterpriseId, entBId));
    assert.ok(entBDefaults, 'enterprise_model_defaults must be initialized for migrated company');
    assert.equal(entBDefaults.chatProviderId, copiedRows[0]!.id);
  } finally {
    await app.close();
    await new Promise<void>((resolveClose) => gatewayServer.close(() => resolveClose()));
    if (createdEnterpriseIds.length > 0) {
      await dbHandle.db.delete(modelRequests).where(inArray(modelRequests.enterpriseId, createdEnterpriseIds));
      await dbHandle.db.delete(auditLogs).where(inArray(auditLogs.enterpriseId, createdEnterpriseIds));
      await dbHandle.db
        .delete(enterpriseModelDefaults)
        .where(inArray(enterpriseModelDefaults.enterpriseId, createdEnterpriseIds));
      await dbHandle.db
        .delete(modelProviders)
        .where(inArray(modelProviders.enterpriseId, createdEnterpriseIds));
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEnterpriseIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(accountModelDefaults).where(inArray(accountModelDefaults.userId, createdUserIds));
      await dbHandle.db.delete(modelProviders).where(inArray(modelProviders.ownerUserId, createdUserIds));
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    if (createdPlatformProviderIds.length > 0) {
      await dbHandle.db.delete(modelProviders).where(inArray(modelProviders.id, createdPlatformProviderIds));
    }
    await dbHandle.db.delete(adminUsers).where(eq(adminUsers.username, adminName));
    await redis.close();
    storage.destroy();
    await dbHandle.close();
  }
});
