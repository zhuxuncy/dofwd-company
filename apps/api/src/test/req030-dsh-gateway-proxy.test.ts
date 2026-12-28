import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  chatRooms,
  createDb,
  deriveGatewayInternalToken,
  dshChatSessionBindings,
  dshGatewayTokens,
  enterprises,
  loadRuntimeConfig,
  modelProviders,
  modelRequests,
  runMigrations,
  spendBudgets,
  users,
} from '@dofwd-company/db';
import {
  hashDshGatewayToken,
  issueDshGatewayToken,
  revokeDshGatewayTokens,
} from '@dofwd-company/governance';
import { and, eq, inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `expected cookie ${name} to be set`);
  return String(matched).split(';')[0]!;
}

test('REQ-030 Phase 1: migration 0021 idempotency, company DSH tokens, /v1/models isolation, /v1/chat/completions reasoning+tools+redaction+billing & budget gate', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  await runMigrations(config.databaseUrl); // migration 0021 idempotency check

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req030-p1-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });

  const testSecretKey = 'sk-secret-cross-chunk-9876543210';
  let capturedUpstreamBody: Record<string, unknown> | null = null;
  let capturedUpstreamAuth: string | undefined;

  const mockUpstream = createServer(async (req, res) => {
    capturedUpstreamAuth = req.headers.authorization;
    const chunks: Buffer[] = [];
    for await (const ch of req) chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
    capturedUpstreamBody = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
    });

    const write = (str: string) => res.write(str);
    write(
      `data: ${JSON.stringify({
        id: 'cmpl-up-1',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: '深度分析中...' }, finish_reason: null }],
      })}\n\n`,
    );
    // Deliberately split the secret API key across 3 separate SSE chunks to test KMP redaction!
    const p1 = testSecretKey.slice(0, 10);
    const p2 = testSecretKey.slice(10, 22);
    const p3 = testSecretKey.slice(22);
    write(`data: ${JSON.stringify({ id: 'cmpl-up-1', choices: [{ index: 0, delta: { content: `key=${p1}` } }] })}\n\n`);
    write(p2);
    write(`${p3} `);
    write(
      `data: ${JSON.stringify({
        id: 'cmpl-up-1',
        choices: [{ index: 0, delta: { content: '结论完成' } }],
      })}\n\n`,
    );
    write(
      `data: ${JSON.stringify({
        id: 'cmpl-up-1',
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_up_1',
                  type: 'function',
                  function: { name: 'read_product_profile', arguments: '{}' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      })}\n\n`,
    );
    write(
      `data: ${JSON.stringify({
        id: 'cmpl-up-1',
        choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      })}\n\n`,
    );
    write(
      `data: ${JSON.stringify({
        id: 'cmpl-up-1',
        choices: [],
        usage: {
          prompt_tokens: 120,
          completion_tokens: 45,
          total_tokens: 165,
          prompt_tokens_details: { cached_tokens: 30 },
          completion_tokens_details: { reasoning_tokens: 20 },
        },
      })}\n\n`,
    );
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((resolveListen) => mockUpstream.listen(0, '127.0.0.1', resolveListen));
  const upstreamPort = (mockUpstream.address() as AddressInfo).port;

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
  const gateway = buildGatewayServer({
    db: dbHandle.db,
    masterKeyHex: config.gatewayMasterKey,
    internalToken,
  });
  await new Promise<void>((resolveListen) => gateway.listen(0, '127.0.0.1', resolveListen));
  const gwPort = (gateway.address() as AddressInfo).port;
  const gwBase = `http://127.0.0.1:${gwPort}`;

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl: gwBase,
    registrationMode: 'open',
  });
  await app.listen({ host: '127.0.0.1', port: 0 });

  const suffix = randomUUID().slice(0, 8);
  const pass = 'StrongPass123!';
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    async function registerAndCreateEnt(label: string) {
      const reg = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: {
          email: `req030-p1-${label}-${suffix}@test.local`,
          displayName: `Owner ${label}`,
          password: pass,
        },
      });
      assert.equal(reg.statusCode, 201, reg.body);
      const userId = reg.json().user.id as string;
      const cookie = cookieHeader(reg, 'dc_user_sid');
      createdUserIds.push(userId);

      const ent = await app.inject({
        method: 'POST',
        url: '/api/enterprises',
        headers: { cookie },
        payload: { name: `REQ030 Company ${label}`, slug: `req030-${label}-${suffix}`, template: 'robot-marketing' },
      });
      assert.equal(ent.statusCode, 201, ent.body);
      const entId = ent.json().enterprise.id as string;
      createdEntIds.push(entId);
      return { userId, cookie, entId };
    }

    const entA = await registerAndCreateEnt('a');
    const entB = await registerAndCreateEnt('b');

    // Create providers inside Company A and Company B
    const mockResA = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entA.entId}/models/providers`,
      headers: { cookie: entA.cookie },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'chat',
        name: 'Company A Mock Chat',
        defaultModel: 'mock-robot-v1',
        enabled: true,
        isDefault: true,
      },
    });
    assert.equal(mockResA.statusCode, 201, mockResA.body);
    const mockModelAId = mockResA.json().provider.id as string;

    const dsResA = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entA.entId}/models/providers`,
      headers: { cookie: entA.cookie },
      payload: {
        vendor: 'deepseek',
        purposeScope: 'chat',
        name: 'Company A DeepSeek Proxy Test',
        baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
        defaultModel: 'deepseek-flash',
        apiKey: testSecretKey,
        enabled: true,
      },
    });
    assert.equal(dsResA.statusCode, 201, dsResA.body);
    const dsModelAId = dsResA.json().provider.id as string;

    const disabledResA = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entA.entId}/models/providers`,
      headers: { cookie: entA.cookie },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'chat',
        name: 'Company A Disabled',
        defaultModel: 'mock-disabled-v1',
        enabled: false,
      },
    });
    assert.equal(disabledResA.statusCode, 201, disabledResA.body);
    const disabledModelAId = disabledResA.json().provider.id as string;

    const imageResA = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entA.entId}/models/providers`,
      headers: { cookie: entA.cookie },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'image',
        name: 'Company A Image Only',
        defaultModel: 'mock-image-v1',
        enabled: true,
      },
    });
    assert.equal(imageResA.statusCode, 201, imageResA.body);
    const imageModelAId = imageResA.json().provider.id as string;

    const mockResB = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entB.entId}/models/providers`,
      headers: { cookie: entB.cookie },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'chat',
        name: 'Company B Secret Model',
        defaultModel: 'mock-b-v1',
        enabled: true,
      },
    });
    assert.equal(mockResB.statusCode, 201, mockResB.body);
    const mockModelBId = mockResB.json().provider.id as string;

    // 1. Issue & rotate company-level DSH token (hash only stored in DB)
    const first = await issueDshGatewayToken(dbHandle.db, {
      enterpriseId: entA.entId,
      instanceId: `ent-${entA.entId}`,
    });
    const [storedFirst] = await dbHandle.db
      .select()
      .from(dshGatewayTokens)
      .where(eq(dshGatewayTokens.digest, hashDshGatewayToken(first.token)));
    assert.ok(storedFirst, 'token digest must be stored');
    assert.notEqual(storedFirst.digest, first.token, 'plaintext token must never be stored');

    const second = await issueDshGatewayToken(dbHandle.db, {
      enterpriseId: entA.entId,
      instanceId: `ent-${entA.entId}`,
    });
    const oldCheck = await fetch(`${gwBase}/v1/models`, {
      headers: { authorization: `Bearer ${first.token}` },
    });
    assert.equal(oldCheck.status, 401, 'rotated old token must immediately return 401');

    // 2. /v1/models isolation & zero secret leak
    const modelsRes = await fetch(`${gwBase}/v1/models`, {
      headers: { authorization: `Bearer ${second.token}` },
    });
    assert.equal(modelsRes.status, 200);
    const modelsText = await modelsRes.text();
    assert.ok(!modelsText.includes(testSecretKey), 'must not leak API key');
    assert.ok(!modelsText.includes('keyHint'), 'must not expose keyHint');
    assert.ok(!modelsText.includes('encryptedApiKey'), 'must not expose encryptedApiKey');
    const modelsJson = JSON.parse(modelsText) as { data: Array<{ id: string; dshProvider: string; reasoning: { supported: boolean } }> };
    const returnedIds = modelsJson.data.map((m) => m.id);
    assert.ok(returnedIds.includes(mockModelAId));
    assert.ok(returnedIds.includes(dsModelAId));
    assert.ok(!returnedIds.includes(disabledModelAId), 'disabled model must be excluded');
    assert.ok(!returnedIds.includes(imageModelAId), 'image-only model must be excluded');
    assert.ok(!returnedIds.includes(mockModelBId), 'other company model must be excluded');

    // 3. Cross-company, disabled, and image-only rejections
    const crossRes = await fetch(`${gwBase}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${second.token}` },
      body: JSON.stringify({ model: mockModelBId, messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(crossRes.status, 403);

    const disabledRes = await fetch(`${gwBase}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${second.token}` },
      body: JSON.stringify({ model: disabledModelAId, messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(disabledRes.status, 409);

    const imgCallRes = await fetch(`${gwBase}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${second.token}` },
      body: JSON.stringify({ model: imageModelAId, messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(imgCallRes.status, 400);

    // 4. synthetic_mock streaming tool_calls + reasoning + usage
    const mockStreamRes = await fetch(`${gwBase}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${second.token}` },
      body: JSON.stringify({
        model: mockModelAId,
        stream: true,
        tools: [{ type: 'function', function: { name: 'get_profile', parameters: { type: 'object', properties: {} } } }],
        messages: [{ role: 'user', content: '查档案 [SIMULATE_TOOL_CALL]' }],
      }),
    });
    assert.equal(mockStreamRes.status, 200);
    const mockSse = await mockStreamRes.text();
    assert.ok(mockSse.includes('reasoning_content'));
    assert.ok(mockSse.includes('get_profile'));
    assert.ok(mockSse.includes('"finish_reason":"tool_calls"'));
    assert.ok(mockSse.includes('[DONE]'));

    // 5. Controlled upstream DeepSeek proxy: reasoning translation, tools passthrough, cross-chunk key redaction & actor billing attribution
    const [hqRoom] = await dbHandle.db
      .select({ id: chatRooms.id })
      .from(chatRooms)
      .where(eq(chatRooms.enterpriseId, entA.entId))
      .limit(1);
    assert.ok(hqRoom, 'company A should have a default chat room');

    const dshSessionId = `dsh-sess-${suffix}`;
    await dbHandle.db.insert(dshChatSessionBindings).values({
      enterpriseId: entA.entId,
      roomId: hqRoom.id,
      roomKind: 'dm_ai',
      roleKey: 'role_a07',
      ownerUserId: entA.userId,
      lastActorUserId: entA.userId,
      dshSessionId,
    });

    const proxyTools = [
      { type: 'function', function: { name: 'read_product_profile', parameters: { type: 'object', properties: {} } } },
    ];
    const dsStreamRes = await fetch(`${gwBase}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${second.token}`,
        'x-dofwd-session-id': dshSessionId,
      },
      body: JSON.stringify({
        model: dsModelAId,
        stream: true,
        reasoning_effort: 'high',
        tools: proxyTools,
        messages: [{ role: 'user', content: '分析定位' }],
      }),
    });
    assert.equal(dsStreamRes.status, 200);
    const dsSse = await dsStreamRes.text();

    assert.equal(capturedUpstreamAuth, `Bearer ${testSecretKey}`);
    const upstreamPayload = capturedUpstreamBody as Record<string, unknown> | null;
    assert.ok(upstreamPayload, 'upstream should receive translated payload');
    assert.deepEqual(upstreamPayload.thinking, { type: 'enabled' });
    assert.equal(upstreamPayload.reasoning_effort, undefined);
    assert.deepEqual(upstreamPayload.tools, proxyTools);
    assert.deepEqual(upstreamPayload.stream_options, { include_usage: true });

    // Crucial: ensure raw API key split across SSE chunks was completely redacted!
    assert.ok(!dsSse.includes(testSecretKey), 'SSE stream leaked raw upstream API key');
    assert.ok(!dsSse.includes(testSecretKey.slice(0, 12)), 'SSE stream leaked partial API key prefix');
    assert.ok(dsSse.includes('深度分析中...'));
    assert.ok(dsSse.includes('read_product_profile'));
    assert.ok(dsSse.includes('结论完成'));

    // Verify usage & actor attribution persisted to model_requests
    const reqRows = await dbHandle.db
      .select()
      .from(modelRequests)
      .where(and(eq(modelRequests.enterpriseId, entA.entId), eq(modelRequests.providerId, dsModelAId)));
    assert.equal(reqRows.length, 1);
    const row = reqRows[0]!;
    assert.equal(row.status, 'succeeded');
    assert.equal(row.userId, entA.userId, 'should attribute billing to last_actor_user_id');
    assert.equal(row.inputTokens, 120);
    assert.equal(row.outputTokens, 45);
    assert.equal(row.cacheReadTokens, 30);
    assert.equal(row.reasoningTokens, 20);

    // 6. Enterprise budget hard cap blocks further calls with 429
    await dbHandle.db.insert(spendBudgets).values({
      scopeType: 'enterprise',
      targetKey: entA.entId,
      enterpriseApplyScope: 'all',
      monthlyCnyCapMicro: 1, // tiny cap already exceeded or hit once priced
      blockOnCap: true,
      updatedById: entA.userId,
    });
    // Ensure at least 1 micro-CNY spent on the succeeded row
    await dbHandle.db
      .update(modelRequests)
      .set({ billingCurrency: 'CNY', costMicroCny: 100 })
      .where(eq(modelRequests.id, row.id));

    const blockedRes = await fetch(`${gwBase}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${second.token}` },
      body: JSON.stringify({ model: dsModelAId, messages: [{ role: 'user', content: 'should block' }] }),
    });
    assert.equal(blockedRes.status, 429);

    // 7. Revoke token immediately blocks access with 401
    await revokeDshGatewayTokens(dbHandle.db, { enterpriseId: entA.entId });
    const afterRevoke = await fetch(`${gwBase}/v1/models`, {
      headers: { authorization: `Bearer ${second.token}` },
    });
    assert.equal(afterRevoke.status, 401);
  } finally {
    await app.close();
    await new Promise<void>((resolveClose) => gateway.close(() => resolveClose()));
    await new Promise<void>((resolveClose) => mockUpstream.close(() => resolveClose()));
    if (createdEntIds.length > 0) {
      await dbHandle.db.delete(spendBudgets).where(inArray(spendBudgets.targetKey, createdEntIds));
      await dbHandle.db.delete(modelRequests).where(inArray(modelRequests.enterpriseId, createdEntIds));
      await dbHandle.db.delete(modelProviders).where(inArray(modelProviders.enterpriseId, createdEntIds));
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await redis.close();
    storage.destroy();
    await dbHandle.close();
  }
});
