import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  adminUsers,
  createDb,
  deriveGatewayInternalToken,
  enterprises,
  loadRuntimeConfig,
  modelConnections,
  modelProviders,
  modelRequests,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { issueDshGatewayToken } from '@dofwd-company/governance';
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

test('REQ-057 integration: two-layer model_connections -> model_providers, selections materialization, RBAC, key rotation, disable 409, DSH /v1/models, web search & platform defaults', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  // Second pass confirms migration 0043 idempotency.
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req057-${randomUUID().slice(0, 6)}`,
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

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    runtimeMeta: { apiPort: config.apiPort, gatewayPort, s3Bucket: config.s3Bucket },
    registrationMode: 'open',
  });

  const suffix = randomUUID().slice(0, 8);
  const adminName = `req057-admin-${suffix}`;
  const createdAdminIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];
  const createdPlatConnIds: string[] = [];

  try {
    // 1. Seed temp admin & login
    const [adm] = await dbHandle.db
      .insert(adminUsers)
      .values({
        username: adminName,
        displayName: 'REQ057 Admin',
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

    // 2. Register owner + ordinary member and create enterprise
    const regOwner = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `r57-owner-${suffix}@example.com`, password: 'StrongPassword123!', displayName: 'Owner' },
    });
    assert.equal(regOwner.statusCode, 201, regOwner.body);
    const ownerCookie = cookieHeader(regOwner, 'dc_user_sid');
    const ownerId = regOwner.json().user.id as string;
    createdUserIds.push(ownerId);

    const regMember = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `r57-member-${suffix}@example.com`, password: 'StrongPassword123!', displayName: 'Member' },
    });
    assert.equal(regMember.statusCode, 201, regMember.body);
    const memberCookie = cookieHeader(regMember, 'dc_user_sid');
    const memberId = regMember.json().user.id as string;
    createdUserIds.push(memberId);

    const createEnt = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerCookie },
      payload: { name: `REQ057 Corp ${suffix}`, slug: `r57-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(createEnt.statusCode, 201, createEnt.body);
    const enterpriseId = createEnt.json().enterprise.id as string;
    createdEntIds.push(enterpriseId);

    // Invite & accept member (without models:manage permission)
    const inviteRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/invitations`,
      headers: { cookie: ownerCookie },
      payload: {
        kind: 'share_link',
        presetLabel: '测试成员',
        permissions: [],
        expiresInDays: 3,
        maxUses: 1,
      },
    });
    assert.equal(inviteRes.statusCode, 201, inviteRes.body);
    const token = String(inviteRes.json().invitePath).split('/').pop()!;
    const acceptRes = await app.inject({
      method: 'POST',
      url: `/api/invitations/${token}/accept`,
      headers: { cookie: memberCookie },
      payload: {},
    });
    assert.equal(acceptRes.statusCode, 200, acceptRes.body);

    // 3. Create platform synthetic_mock connection (no model selected yet) & set 6 platform defaults (incl. reasoning & vision)
    const platConnRes = await app.inject({
      method: 'POST',
      url: '/api/admin/models/connections',
      headers: { cookie: adminCookie },
      payload: { vendor: 'synthetic_mock', name: `PlatMock ${suffix}` },
    });
    assert.equal(platConnRes.statusCode, 201, platConnRes.body);
    const platConnId = platConnRes.json().connection.id as string;
    createdPlatConnIds.push(platConnId);
    assert.equal('encryptedApiKey' in platConnRes.json().connection, false);

    const platDefaultsRes = await app.inject({
      method: 'PUT',
      url: '/api/admin/models/defaults',
      headers: { cookie: adminCookie },
      payload: {
        selections: {
          chat: { connectionId: platConnId, model: 'mock-robot-v1' },
          reasoning: { connectionId: platConnId, model: 'mock-reasoner-v1' },
          vision: { connectionId: platConnId, model: 'mock-vision-v1' },
          image: { connectionId: platConnId, model: 'mock-image-v1' },
          video: { connectionId: platConnId, model: 'mock-video-v1' },
          audio: { connectionId: platConnId, model: 'mock-audio-v1' },
        },
      },
    });
    assert.equal(platDefaultsRes.statusCode, 200, platDefaultsRes.body);
    const platDef = platDefaultsRes.json().defaults;
    assert.ok(platDef.inherited.chat);
    assert.ok(platDef.inherited.reasoning);
    assert.ok(platDef.inherited.vision);
    assert.notEqual(platDef.inherited.chat, platDef.inherited.reasoning);
    assert.notEqual(platDef.inherited.chat, platDef.inherited.vision);

    // 4. Enterprise adds ONLY a vendor connection (no pre-created models!) + Qwen key for web search test
    const entConnRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/models/connections`,
      headers: { cookie: ownerCookie },
      payload: { vendor: 'synthetic_mock', name: `EntMock ${suffix}` },
    });
    assert.equal(entConnRes.statusCode, 201, entConnRes.body);
    const entConnId = entConnRes.json().connection.id as string;
    assert.equal('encryptedApiKey' in entConnRes.json().connection, false);

    const qwenConnRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/models/connections`,
      headers: { cookie: ownerCookie },
      payload: {
        vendor: 'qwen',
        region: 'cn',
        name: `EntQwen ${suffix}`,
        apiKey: `sk-test-qwen-key-${suffix}-1234`,
      },
    });
    assert.equal(qwenConnRes.statusCode, 201, qwenConnRes.body);
    const qwenConnId = qwenConnRes.json().connection.id as string;
    assert.equal('encryptedApiKey' in qwenConnRes.json().connection, false);
    assert.ok(qwenConnRes.json().connection.keyHint);

    // Member (no models:manage) cannot see keyHint or write connections
    const memberCatalog = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${enterpriseId}/models/catalog`,
      headers: { cookie: memberCookie },
    });
    assert.equal(memberCatalog.statusCode, 200, memberCatalog.body);
    assert.equal(memberCatalog.body.includes('encryptedApiKey'), false);
    const memberQwen = (memberCatalog.json().enterpriseConnections as Array<{ id: string; keyHint: string | null }>).find(
      (c) => c.id === qwenConnId,
    );
    assert.equal(memberQwen?.keyHint, null, 'ordinary member must not see enterprise keyHint');

    // Fresh Qwen connection immediately appears as native web search candidate (even with 0 model_providers rows)
    const wsCatalog = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${enterpriseId}/web-search/catalog`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(wsCatalog.statusCode, 200, wsCatalog.body);
    const wsNative = (wsCatalog.json().nativeCandidates as Array<{ connectionId?: string; vendor: string }>).find(
      (c) => c.connectionId === qwenConnId,
    );
    assert.ok(wsNative, 'fresh Qwen connection must appear in web search native candidates');

    // Enterprise can bind web search directly to a specific model on that connectionId (auto-materializing qwen4-max)
    const wsBind = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${enterpriseId}/web-search/default`,
      headers: { cookie: ownerCookie },
      payload: { mode: 'native_model', connectionId: qwenConnId, model: 'qwen4-max' },
    });
    assert.equal(wsBind.statusCode, 200, wsBind.body);
    assert.equal(wsBind.json().defaultSetting.mode, 'native_model');
    assert.equal(wsBind.json().defaultSetting.resolved.vendor, 'qwen');
    assert.equal(wsBind.json().defaultSetting.resolved.model, 'qwen4-max');

    // Pure media model must be rejected for web search
    const wsMediaBad = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${enterpriseId}/web-search/default`,
      headers: { cookie: ownerCookie },
      payload: { mode: 'native_model', connectionId: qwenConnId, model: 'wan2.6-t2v' },
    });
    assert.equal(wsMediaBad.statusCode, 400, wsMediaBad.body);

    // 5. Security boundary: enterprise MUST NOT materialize models on a platform connection
    const forbidRes = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${enterpriseId}/models/defaults`,
      headers: { cookie: ownerCookie },
      payload: {
        version: 0,
        mode: 'custom',
        choices: { chat: null, reasoning: null, vision: null, image: null, video: null, audio: null },
        selections: {
          chat: { connectionId: platConnId, model: 'mock-evil-custom-v1' },
        },
      },
    });
    assert.equal(forbidRes.statusCode, 403, forbidRes.body);

    // 6. Enterprise picks multiple capabilities from ONE connection via selections (idempotent materialization)
    const catBeforePick = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${enterpriseId}/models/catalog`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(catBeforePick.statusCode, 200, catBeforePick.body);
    const currentVersion = catBeforePick.json().defaults.version as number;

    const pickRes = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${enterpriseId}/models/defaults`,
      headers: { cookie: ownerCookie },
      payload: {
        version: currentVersion,
        mode: 'custom',
        choices: { chat: null, reasoning: null, vision: null, image: null, video: null, audio: null },
        selections: {
          chat: { connectionId: entConnId, model: 'mock-robot-v1' },
          image: { connectionId: entConnId, model: 'mock-image-v1' },
          video: { connectionId: entConnId, model: 'mock-video-v1' },
        },
      },
    });
    assert.equal(pickRes.statusCode, 200, pickRes.body);
    const chosenChatId = pickRes.json().choices.chat as string;
    const chosenImgId = pickRes.json().choices.image as string;
    const chosenVideoId = pickRes.json().choices.video as string;
    assert.ok(chosenChatId && chosenImgId && chosenVideoId);

    // Re-selecting the same model must reuse the exact same provider UUID (idempotent)
    const pickAgain = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${enterpriseId}/models/defaults`,
      headers: { cookie: ownerCookie },
      payload: {
        version: currentVersion + 1,
        mode: 'custom',
        choices: { chat: null, reasoning: null, vision: null, image: chosenImgId, video: chosenVideoId, audio: null },
        selections: {
          chat: { connectionId: entConnId, model: 'mock-robot-v1' },
        },
      },
    });
    assert.equal(pickAgain.statusCode, 200, pickAgain.body);
    assert.equal(pickAgain.json().choices.chat, chosenChatId);

    // 7. Key rotation on connection atomically propagates to all child model_providers rows
    const rotateRes = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${enterpriseId}/models/connections/${qwenConnId}`,
      headers: { cookie: ownerCookie },
      payload: { apiKey: `sk-rotated-qwen-${suffix}-9999` },
    });
    assert.equal(rotateRes.statusCode, 200, rotateRes.body);
    const newHint = rotateRes.json().connection.keyHint as string;
    assert.ok(newHint.includes('9999'));
    const qwenChildren = await dbHandle.db
      .select({ keyHint: modelProviders.keyHint })
      .from(modelProviders)
      .where(eq(modelProviders.connectionId, qwenConnId));
    assert.ok(qwenChildren.length >= 1);
    assert.ok(qwenChildren.every((c) => c.keyHint === newHint));

    // 8. Disabling parent connection marks bound defaults invalid, blocks infer with 409, and hides from DSH /v1/models
    const dshGrant = await issueDshGatewayToken(dbHandle.db, {
      enterpriseId,
      instanceId: `inst-${suffix}`,
    });

    const modelsBefore = await fetch(`${gatewayUrl}/v1/models`, {
      headers: { authorization: `Bearer ${dshGrant.token}` },
    });
    assert.equal(modelsBefore.status, 200);
    const beforeList = (await modelsBefore.json()) as { data: Array<{ id: string }> };
    assert.ok(beforeList.data.some((m) => m.id === chosenChatId));

    const disableRes = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${enterpriseId}/models/connections/${entConnId}`,
      headers: { cookie: ownerCookie },
      payload: { enabled: false },
    });
    assert.equal(disableRes.statusCode, 200, disableRes.body);

    const catAfterDisable = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${enterpriseId}/models/catalog`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(catAfterDisable.statusCode, 200);
    assert.deepEqual(catAfterDisable.json().defaults.invalidPurposes, ['chat', 'image', 'video']);

    const inferWhileDisabled = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/models/infer`,
      headers: { cookie: ownerCookie },
      payload: { requestId: `r57-dis-${suffix}`, purpose: 'test', prompt: 'hello' },
    });
    assert.equal(inferWhileDisabled.statusCode, 409, inferWhileDisabled.body);

    const modelsAfter = await fetch(`${gatewayUrl}/v1/models`, {
      headers: { authorization: `Bearer ${dshGrant.token}` },
    });
    const afterList = (await modelsAfter.json()) as { data: Array<{ id: string }> };
    assert.equal(afterList.data.some((m) => m.id === chosenChatId), false);

    // Re-enable connection restores everything cleanly
    const enableRes = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${enterpriseId}/models/connections/${entConnId}`,
      headers: { cookie: ownerCookie },
      payload: { enabled: true },
    });
    assert.equal(enableRes.statusCode, 200);

    const inferAfterEnable = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/models/infer`,
      headers: { cookie: ownerCookie },
      payload: { requestId: `r57-ok-${suffix}`, purpose: 'test', prompt: 'hello after re-enable' },
    });
    assert.equal(inferAfterEnable.statusCode, 200, inferAfterEnable.body);
    assert.equal(inferAfterEnable.json().request.status, 'succeeded');

    // 9. Soft-delete vs hard-delete:
    //    Connection with historical model_requests is soft-deleted (keys wiped, removed from list,
    //    billing receipts preserved, bound defaults stay invalid with 409 no-fallback).
    const delSoft = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${enterpriseId}/models/connections/${entConnId}`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(delSoft.statusCode, 200, delSoft.body);
    assert.equal(delSoft.json().mode, 'soft_deleted');

    const catAfterSoftDelete = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${enterpriseId}/models/catalog`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(catAfterSoftDelete.statusCode, 200, catAfterSoftDelete.body);
    assert.equal(
      (catAfterSoftDelete.json().enterpriseConnections as Array<{ id: string }>).some((c) => c.id === entConnId),
      false,
      'soft-deleted connection must disappear from catalog list',
    );
    assert.deepEqual(catAfterSoftDelete.json().defaults.invalidPurposes, ['chat', 'image', 'video']);

    const [archivedConn] = await dbHandle.db
      .select({
        enabled: modelConnections.enabled,
        deletedAt: modelConnections.deletedAt,
        encryptedApiKey: modelConnections.encryptedApiKey,
        keyHint: modelConnections.keyHint,
      })
      .from(modelConnections)
      .where(eq(modelConnections.id, entConnId));
    assert.ok(archivedConn?.deletedAt);
    assert.equal(archivedConn?.enabled, false);
    assert.equal(archivedConn?.encryptedApiKey, null);
    assert.equal(archivedConn?.keyHint, null);

    const archivedChildren = await dbHandle.db
      .select({
        enabled: modelProviders.enabled,
        encryptedApiKey: modelProviders.encryptedApiKey,
        keyHint: modelProviders.keyHint,
      })
      .from(modelProviders)
      .where(eq(modelProviders.connectionId, entConnId));
    assert.ok(archivedChildren.length >= 1);
    assert.ok(archivedChildren.every((c) => !c.enabled && c.encryptedApiKey === null && c.keyHint === null));

    const keptReceipts = await dbHandle.db
      .select({ id: modelRequests.id })
      .from(modelRequests)
      .where(eq(modelRequests.enterpriseId, enterpriseId));
    assert.ok(keptReceipts.length >= 1, 'historical model_requests receipts must be preserved');

    const inferAfterSoftDelete = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/models/infer`,
      headers: { cookie: ownerCookie },
      payload: { requestId: `r57-softdel-${suffix}`, purpose: 'test', prompt: 'must not fallback' },
    });
    assert.equal(inferAfterSoftDelete.statusCode, 409, inferAfterSoftDelete.body);

    // Unused connection is hard-deleted physically
    const tempConnRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/models/connections`,
      headers: { cookie: ownerCookie },
      payload: { vendor: 'synthetic_mock', name: `TempConn ${suffix}` },
    });
    assert.equal(tempConnRes.statusCode, 201);
    const tempConnId = tempConnRes.json().connection.id as string;
    const delOk = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${enterpriseId}/models/connections/${tempConnId}`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(delOk.statusCode, 200, delOk.body);
    assert.equal(delOk.json().mode, 'hard_deleted');
    const [goneConn] = await dbHandle.db
      .select({ id: modelConnections.id })
      .from(modelConnections)
      .where(eq(modelConnections.id, tempConnId));
    assert.equal(goneConn, undefined);
  } finally {
    if (createdEntIds.length > 0) {
      await dbHandle.db.delete(modelRequests).where(inArray(modelRequests.enterpriseId, createdEntIds));
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdPlatConnIds.length > 0) {
      await dbHandle.db.delete(modelConnections).where(inArray(modelConnections.id, createdPlatConnIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    if (createdAdminIds.length > 0) {
      await dbHandle.db.delete(adminUsers).where(inArray(adminUsers.id, createdAdminIds));
    }
    await app.close();
    await new Promise<void>((resolveClose) => gatewayServer.close(() => resolveClose()));
    await redis.close();
    await dbHandle.close();
  }
});
