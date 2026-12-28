import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import {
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

test('M2-A integration: evidence S3/revocation, model gateway encryption/idempotency, project version lock, and budget reservation rules', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-m2a-test`,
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
  const emailA = `m2a-a-${suffix}@test.local`;
  const emailB = `m2a-b-${suffix}@test.local`;
  const adminUser = `m2a-admin-${suffix}`;
  const createdEnterpriseIds: string[] = [];
  const createdProviderIds: string[] = [];
  const uploadedObjectKeys: string[] = [];

  await dbHandle.db.insert(adminUsers).values({
    username: adminUser,
    displayName: 'M2A Admin',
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
    // Auth setup
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: emailA, displayName: '甲公司负责人', password: 'UserPass123!' },
    });
    assert.equal(regA.statusCode, 201, regA.body);
    const cookieA = cookieHeader(regA, 'dc_user_sid');

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: emailB, displayName: '乙公司负责人', password: 'UserPass123!' },
    });
    assert.equal(regB.statusCode, 201, regB.body);
    const cookieB = cookieHeader(regB, 'dc_user_sid');

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/admin/auth/login',
      payload: { username: adminUser, password: 'AdminPass123!' },
    });
    assert.equal(adminLogin.statusCode, 200, adminLogin.body);
    const adminCookie = cookieHeader(adminLogin, 'dc_admin_sid');

    const entARes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: '机器人推广测试企业A', slug: `m2a-ent-a-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entARes.statusCode, 201, entARes.body);
    const entAId = entARes.json().enterprise.id as string;
    createdEnterpriseIds.push(entAId);

    const entBRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieB },
      payload: { name: '隔离公司B', slug: `m2a-ent-b-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entBRes.statusCode, 201, entBRes.body);
    createdEnterpriseIds.push(entBRes.json().enterprise.id as string);

    // 1. Evidence S3 upload, SHA-256 verification, cross-enterprise 403, and cross-project revocation
    const evCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/evidence`,
      headers: { cookie: cookieA },
      payload: {
        code: 'EV-SHARED-001',
        title: '核心续航实测报告',
        claimText: '连续巡检续航达到 8 小时（第三方实验室测试）。',
        sourceType: 'claim',
        projectCode: null,
      },
    });
    assert.equal(evCreate.statusCode, 201, evCreate.body);
    const evItemId = evCreate.json().item.id as string;

    const payloadBytes = Buffer.from('robot endurance lab report v1\n', 'utf8');
    const expectedSha = createHash('sha256').update(payloadBytes).digest('hex');

    const uploadRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/evidence/${evItemId}/files`,
      headers: {
        cookie: cookieA,
        'content-type': 'application/octet-stream',
        'x-file-name': encodeURIComponent('endurance-v1.txt'),
        'x-file-mime': 'text/plain',
      },
      payload: payloadBytes,
    });
    assert.equal(uploadRes.statusCode, 201, uploadRes.body);
    const fileId = uploadRes.json().file.id as string;
    assert.equal(uploadRes.json().file.sha256, expectedSha);
    uploadedObjectKeys.push(`enterprises/${entAId}/evidence/${evItemId}/${fileId}-endurance-v1.txt`);

    const downloadOk = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entAId}/evidence/files/${fileId}/download`,
      headers: { cookie: cookieA },
    });
    assert.equal(downloadOk.statusCode, 200);
    assert.equal(downloadOk.headers['x-evidence-sha256'], expectedSha);
    assert.equal(downloadOk.rawPayload.toString('utf8'), payloadBytes.toString('utf8'));

    // Cross-enterprise user MUST be rejected with 403
    const downloadCross = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entAId}/evidence/files/${fileId}/download`,
      headers: { cookie: cookieB },
    });
    assert.equal(downloadCross.statusCode, 403);

    // Cross-project revocation returns all enterprise project codes and blocks downloads
    const revokeRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/evidence/${evItemId}/revoke`,
      headers: { cookie: cookieA },
      payload: { reason: '参数已更新，撤回旧口径' },
    });
    assert.equal(revokeRes.statusCode, 200, revokeRes.body);
    assert.ok(revokeRes.json().affectedProjectCodes.length >= 3);

    const downloadAfterRevoke = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entAId}/evidence/files/${fileId}/download`,
      headers: { cookie: cookieA },
    });
    assert.equal(downloadAfterRevoke.statusCode, 409);

    const doubleRevoke = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/evidence/${evItemId}/revoke`,
      headers: { cookie: cookieA },
      payload: { reason: '重复撤回测试' },
    });
    assert.equal(doubleRevoke.statusCode, 409);

    // 2. Gateway internal auth guard
    const unauthGw = await fetch(`${gatewayUrl}/internal/providers`, { method: 'POST', body: '{}' });
    assert.equal(unauthGw.status, 401);

    // 3. Platform provider encryption & no secret leakage
    const plainSecret = `sk-test-secret-do-not-leak-${suffix}`;
    const platProv = await app.inject({
      method: 'POST',
      url: '/api/admin/models/providers',
      headers: { cookie: adminCookie },
      payload: {
        providerKind: 'openai_compatible',
        name: `平台加密校验-${suffix}`,
        baseUrl: 'https://example.invalid/v1',
        defaultModel: 'deepseek-chat',
        apiKey: plainSecret,
        enabled: false,
        isDefault: false,
      },
    });
    assert.equal(platProv.statusCode, 201, platProv.body);
    const platProvId = platProv.json().provider.id as string;
    createdProviderIds.push(platProvId);
    assert.equal(platProv.body.includes(plainSecret), false);
    assert.equal('encryptedApiKey' in platProv.json().provider, false);

    const [dbProv] = await dbHandle.db
      .select({ encryptedApiKey: modelProviders.encryptedApiKey })
      .from(modelProviders)
      .where(eq(modelProviders.id, platProvId));
    assert.ok(dbProv?.encryptedApiKey && dbProv.encryptedApiKey.split(':').length === 3);
    assert.notEqual(dbProv.encryptedApiKey, plainSecret);

    const platList = await app.inject({
      method: 'GET',
      url: '/api/admin/models/providers',
      headers: { cookie: adminCookie },
    });
    assert.equal(platList.statusCode, 200);
    assert.equal(platList.body.includes(plainSecret), false);
    assert.equal(platList.body.includes('encryptedApiKey'), false);

    // 4. Synthetic mock provider test + idempotent inference + unknown non-retry guard
    const mockProv = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/models/providers`,
      headers: { cookie: cookieA },
      payload: {
        providerKind: 'synthetic_mock',
        name: '验收合成模拟',
        defaultModel: 'mock-robot-v1',
        enabled: true,
        isDefault: true,
      },
    });
    assert.equal(mockProv.statusCode, 201, mockProv.body);
    const mockProvId = mockProv.json().provider.id as string;

    const testRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/models/providers/${mockProvId}/test`,
      headers: { cookie: cookieA },
    });
    assert.equal(testRes.statusCode, 200, testRes.body);
    assert.equal(testRes.json().ok, true);

    const infer1 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/models/infer`,
      headers: { cookie: cookieA },
      payload: {
        providerId: mockProvId,
        requestId: `req-${suffix}-1`,
        purpose: 'm2a-test',
        prompt: '生成巡检机器人卖点一句话',
      },
    });
    assert.equal(infer1.statusCode, 200, infer1.body);
    assert.equal(infer1.json().idempotent, false);
    assert.equal(infer1.json().request.status, 'succeeded');
    assert.ok(infer1.json().request.inputTokens > 0);
    assert.ok(infer1.json().request.outputTokens > 0);

    const inferDup = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/models/infer`,
      headers: { cookie: cookieA },
      payload: {
        providerId: mockProvId,
        requestId: `req-${suffix}-1`,
        purpose: 'm2a-test',
        prompt: '生成巡检机器人卖点一句话',
      },
    });
    assert.equal(inferDup.statusCode, 200, inferDup.body);
    assert.equal(inferDup.json().idempotent, true);
    assert.equal(inferDup.json().request.id, infer1.json().request.id);

    // Timeout -> unknown -> second call with same requestId rejected (409)
    const inferUnknown = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/models/infer`,
      headers: { cookie: cookieA },
      payload: {
        providerId: mockProvId,
        requestId: `req-${suffix}-timeout`,
        purpose: 'm2a-test',
        prompt: '请执行 [SIMULATE_TIMEOUT]',
      },
    });
    assert.equal(inferUnknown.statusCode, 200, inferUnknown.body);
    assert.equal(inferUnknown.json().request.status, 'unknown');

    const inferRetryUnknown = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/models/infer`,
      headers: { cookie: cookieA },
      payload: {
        providerId: mockProvId,
        requestId: `req-${suffix}-timeout`,
        purpose: 'm2a-test',
        prompt: '重试测试',
      },
    });
    assert.equal(inferRetryUnknown.statusCode, 409);

    // 5. Project CRUD + optimistic lock + budget reservation state machine
    const projCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/projects`,
      headers: { cookie: cookieA },
      payload: {
        code: `proj-${suffix}`,
        name: '预算测试项目',
        objective: '验证预算预占与乐观锁',
        active: true,
        budgetLimit: 10,
        targetCount: 2,
        deadlineAt: new Date(Date.now() + 14 * 86400_000).toISOString(),
        channelsJson: ['wechat'],
      },
    });
    assert.equal(projCreate.statusCode, 201, projCreate.body);
    const project = projCreate.json().project;
    assert.equal(project.version, 1);

    const badVerPatch = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entAId}/projects/${project.id}`,
      headers: { cookie: cookieA },
      payload: { expectedVersion: 9, name: '不应成功' },
    });
    assert.equal(badVerPatch.statusCode, 409);

    const res1 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/budget/reservations`,
      headers: { cookie: cookieA },
      payload: { projectCode: project.code, taskKey: `tk-${suffix}-1`, units: 6 },
    });
    assert.equal(res1.statusCode, 201, res1.body);
    const reservation1Id = res1.json().reservation.id as string;

    // Idempotent duplicate taskKey
    const res1Dup = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/budget/reservations`,
      headers: { cookie: cookieA },
      payload: { projectCode: project.code, taskKey: `tk-${suffix}-1`, units: 6 },
    });
    assert.equal(res1Dup.statusCode, 200);
    assert.equal(res1Dup.json().idempotent, true);

    // Over-budget rejected
    const resOver = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/budget/reservations`,
      headers: { cookie: cookieA },
      payload: { projectCode: project.code, taskKey: `tk-${suffix}-over`, units: 5 },
    });
    assert.equal(resOver.statusCode, 409);

    // Mark reconcile keeps units committed -> lowering budget below 6 must fail
    const markRec = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/budget/reservations/${reservation1Id}/transition`,
      headers: { cookie: cookieA },
      payload: { action: 'mark_reconcile', reason: '等待上游回执对账' },
    });
    assert.equal(markRec.statusCode, 200);
    assert.equal(markRec.json().reservation.status, 'reconcile_required');

    const shrinkFail = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entAId}/projects/${project.id}`,
      headers: { cookie: cookieA },
      payload: { expectedVersion: 1, budgetLimit: 5 },
    });
    assert.equal(shrinkFail.statusCode, 409);

    // Release frees units, settle reaches terminal state
    const relRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/budget/reservations/${reservation1Id}/transition`,
      headers: { cookie: cookieA },
      payload: { action: 'release', reason: '确认未扣款，释放额度' },
    });
    assert.equal(relRes.statusCode, 200);
    assert.equal(relRes.json().reservation.status, 'released');

    const res2 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/budget/reservations`,
      headers: { cookie: cookieA },
      payload: { projectCode: project.code, taskKey: `tk-${suffix}-2`, units: 8 },
    });
    assert.equal(res2.statusCode, 201);
    const res2Id = res2.json().reservation.id as string;

    const settleRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/budget/reservations/${res2Id}/transition`,
      headers: { cookie: cookieA },
      payload: { action: 'settle', reason: '执行完成入账' },
    });
    assert.equal(settleRes.statusCode, 200);

    const illegalAfterSettle = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/budget/reservations/${res2Id}/transition`,
      headers: { cookie: cookieA },
      payload: { action: 'release', reason: '终态不应允许释放' },
    });
    assert.equal(illegalAfterSettle.statusCode, 409);
  } finally {
    await app.close();
    await new Promise<void>((resolve) => gatewayServer.close(() => resolve()));
    for (const key of uploadedObjectKeys) {
      await storage.deleteObject(key).catch(() => undefined);
    }
    if (createdEnterpriseIds.length > 0) {
      await dbHandle.db.delete(modelRequests).where(inArray(modelRequests.enterpriseId, createdEnterpriseIds));
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEnterpriseIds));
    }
    if (createdProviderIds.length > 0) {
      await dbHandle.db.delete(modelProviders).where(inArray(modelProviders.id, createdProviderIds));
    }
    await dbHandle.db.delete(users).where(inArray(users.email, [emailA, emailB]));
    await dbHandle.db.delete(adminUsers).where(eq(adminUsers.username, adminUser));
    await redis.close();
    storage.destroy();
    await dbHandle.close();
  }
});
