import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  chatRooms,
  createDb,
  deriveGatewayInternalToken,
  dshChatSessionBindings,
  enterprises,
  loadRuntimeConfig,
  modelProviders,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { and, eq, inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { renderCompanyCordisPatchYaml, ROLE_PRESET_ID } from '../dsh/config.js';
import { CompanyDshManager, runWriteRuntimeLocally } from '../dsh/manager.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `expected cookie ${name} to be set`);
  return String(matched).split(';')[0]!;
}

test('REQ-030 Phase 2: company DSH config renderer, write-runtime guards, single-container concurrency dedup, triple multi-member isolation, WS remote.mux upgrade & token revocation', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);

  // 1. Pure config rendering check (zero secrets, all 5 AI role presets, subagents, telemetry disabled)
  const testApiSecret = 'sk-must-never-appear-in-patch-yaml';
  const renderedYaml = renderCompanyCordisPatchYaml({
    enterpriseId: '00000000-0000-0000-0000-000000000001',
    gatewayBaseUrl: 'http://host.docker.internal:3202/v1',
    mcpUrl: 'http://host.docker.internal:3200/api/dsh/mcp',
    enableCompanyPlugin: true,
    models: [
      {
        id: '00000000-0000-0000-0000-000000000099',
        name: 'DeepSeek Flash',
        scope: 'enterprise',
        providerKind: 'openai_compatible',
        vendor: 'deepseek',
        purposeScope: 'chat',
        reasoningMode: 'auto',
        defaultModel: 'deepseek-flash',
        isDefault: true,
      },
    ],
    productProfileSummary: '通用协作产品背景',
  });
  assert.ok(!renderedYaml.includes(testApiSecret));
  assert.ok(renderedYaml.includes('session-telemetry-otel'));
  assert.ok(renderedYaml.includes('DOFWD_GATEWAY_TOKEN'));
  for (const presetId of Object.values(ROLE_PRESET_ID)) {
    assert.ok(renderedYaml.includes(`id: "${presetId}"`), `missing preset ${presetId}`);
  }
  assert.ok(renderedYaml.includes('@deepseek-ai/dsh-tool-subagent'));
  assert.ok(renderedYaml.includes('mode: \'company-mcp\''));

  // 2. write-runtime.mjs blocks path traversal and .sh script injection
  const tmpGuardDir = join('/tmp', `dofwd-write-guard-${randomUUID().slice(0, 8)}`);
  await assert.rejects(() =>
    runWriteRuntimeLocally(tmpGuardDir, {
      roleSkills: [
        { roleKey: 'role_a07', skillKey: 'bad-path', files: [{ path: '../evil.md', content: 'x' }] },
      ],
    }),
  );
  await assert.rejects(() =>
    runWriteRuntimeLocally(tmpGuardDir, {
      roleSkills: [
        { roleKey: 'role_a07', skillKey: 'bad-ext', files: [{ path: 'scripts/run.sh', content: 'echo hi' }] },
      ],
    }),
  );

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req030-p2-test`,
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
  const gateway = buildGatewayServer({
    db: dbHandle.db,
    masterKeyHex: config.gatewayMasterKey,
    internalToken,
  });
  await new Promise<void>((resolveListen) => gateway.listen(0, '127.0.0.1', resolveListen));
  const gwBase = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;

  const stubCalls: Array<{ enterpriseId: string; instanceId: string; homeDir: string }> = [];
  const observedUpstreamCookies: string[] = [];
  const mockSessionsStore = new Map<string, Array<{ id: string; title: string }>>();

  const dshManager = new CompanyDshManager({
    db: dbHandle.db,
    storage,
    gatewayProxyUrl: `${gwBase}/v1`,
    mcpUrl: 'http://127.0.0.1:3200/api/dsh/mcp',
    mode: 'stub',
    stubLauncher: async ({ enterpriseId, instanceId, homeDir }) => {
      stubCalls.push({ enterpriseId, instanceId, homeDir });
      const internalCookie = `dsh_internal_sid=${instanceId.slice(0, 8)}`;
      const openSockets = new Set<import('node:stream').Duplex>();

      const srv = createServer(async (req, res) => {
        observedUpstreamCookies.push(req.headers.cookie ?? '');
        const reqPath = (req.url ?? '/').split('?', 1)[0];
        const chunks: Buffer[] = [];
        for await (const ch of req) chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
        const bodyText = Buffer.concat(chunks).toString('utf8');

        res.setHeader('set-cookie', 'dsh_leak_attempt=should_be_stripped; Path=/');
        res.setHeader('content-type', 'application/json; charset=utf-8');
        if (reqPath === '/api/session/list') {
          const list = mockSessionsStore.get(enterpriseId) ?? [];
          const bodyObj = bodyText ? (JSON.parse(bodyText) as { rpcId?: string }) : {};
          if (bodyObj.rpcId) {
            res.end(
              JSON.stringify({
                type: 'server-response',
                rpcId: bodyObj.rpcId,
                result: {
                  ok: true,
                  value: {
                    items: list.map((s) => ({
                      sessionId: s.id,
                      blank: false,
                      running: false,
                      updatedAt: Date.now(),
                      projections: { values: { title: s.title } },
                    })),
                  },
                },
              }),
            );
            return;
          }
          res.end(JSON.stringify({ sessions: list }));
          return;
        }
        res.end(JSON.stringify({ ok: true, path: reqPath, received: bodyText ? JSON.parse(bodyText) : null }));
      });

      srv.on('upgrade', (req, socket) => {
        openSockets.add(socket);
        socket.once('close', () => openSockets.delete(socket));
        observedUpstreamCookies.push(req.headers.cookie ?? '');
        const key = String(req.headers['sec-websocket-key'] ?? '');
        const accept = createHash('sha1')
          .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
          .digest('base64');
        socket.write(
          [
            'HTTP/1.1 101 Switching Protocols',
            'Upgrade: websocket',
            'Connection: Upgrade',
            `Sec-WebSocket-Accept: ${accept}`,
            'Set-Cookie: dsh_ws_secret=must_not_leak',
            '',
            '',
          ].join('\r\n'),
        );
        socket.on('data', (buf) => {
          socket.write(buf); // echo raw frame bytes cleanly
        });
      });

      await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
      const port = (srv.address() as AddressInfo).port;
      return {
        port,
        cookie: internalCookie,
        stop: () =>
          new Promise<void>((r) => {
            for (const s of openSockets) s.destroy();
            openSockets.clear();
            srv.closeAllConnections?.();
            srv.close(() => r());
          }),
      };
    },
  });

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl: gwBase,
    registrationMode: 'open',
    dshManager,
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const apiPort = (app.server.address() as AddressInfo).port;
  const apiBase = `http://127.0.0.1:${apiPort}`;

  const suffix = randomUUID().slice(0, 8);
  const pass = 'StrongPass123!';
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    async function register(label: string) {
      const reg = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { email: `req030-p2-${label}-${suffix}@test.local`, displayName: `User ${label}`, password: pass },
      });
      assert.equal(reg.statusCode, 201, reg.body);
      const userId = reg.json().user.id as string;
      const cookie = cookieHeader(reg, 'dc_user_sid');
      createdUserIds.push(userId);
      return { userId, cookie };
    }

    async function inviteMember(entId: string, ownerCookie: string, memberCookie: string) {
      const inv = await app.inject({
        method: 'POST',
        url: `/api/enterprises/${entId}/invitations`,
        headers: { cookie: ownerCookie },
        payload: { kind: 'share_link', presetLabel: '成员', permissions: [], expiresInDays: 3, maxUses: 1 },
      });
      assert.equal(inv.statusCode, 201, inv.body);
      const token = String(inv.json().invitePath).split('/').pop()!;
      const acc = await app.inject({
        method: 'POST',
        url: `/api/invitations/${token}/accept`,
        headers: { cookie: memberCookie },
      });
      assert.equal(acc.statusCode, 200, acc.body);
    }

    const ownerA = await register('ownera');
    const memberA1 = await register('mema1');
    const memberA2 = await register('mema2');
    const ownerB = await register('ownerb');

    const entARes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerA.cookie },
      payload: { name: `Company A ${suffix}`, slug: `req030-p2-a-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entARes.statusCode, 201, entARes.body);
    const entAId = entARes.json().enterprise.id as string;
    createdEntIds.push(entAId);

    const entBRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerB.cookie },
      payload: { name: `Company B ${suffix}`, slug: `req030-p2-b-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entBRes.statusCode, 201, entBRes.body);
    const entBId = entBRes.json().enterprise.id as string;
    createdEntIds.push(entBId);

    await inviteMember(entAId, ownerA.cookie, memberA1.cookie);
    await inviteMember(entAId, ownerA.cookie, memberA2.cookie);

    // 3. Concurrent wakes launch exactly 1 instance for Company A, distinct from Company B
    const [wake1, wake2, wakeB] = await Promise.all([
      fetch(`${apiBase}/api/enterprises/${entAId}/dsh/wake`, { method: 'POST', headers: { cookie: ownerA.cookie } }),
      fetch(`${apiBase}/api/enterprises/${entAId}/dsh/wake`, { method: 'POST', headers: { cookie: memberA1.cookie } }),
      fetch(`${apiBase}/api/enterprises/${entBId}/dsh/wake`, { method: 'POST', headers: { cookie: ownerB.cookie } }),
    ]);
    assert.equal(wake1.status, 200);
    assert.equal(wake2.status, 200);
    assert.equal(wakeB.status, 200);

    const callsA = stubCalls.filter((c) => c.enterpriseId === entAId);
    const callsB = stubCalls.filter((c) => c.enterpriseId === entBId);
    assert.equal(callsA.length, 1, 'concurrent wakes must deduplicate to 1 company instance');
    assert.equal(callsB.length, 1);
    assert.notEqual(callsA[0]!.homeDir, callsB[0]!.homeDir, 'companies must have isolated volumes/dirs');

    // Verify real written runtime files & skills (no raw vendor keys)
    const homeA = callsA[0]!.homeDir;
    const credsContent = readFileSync(join(homeA, '.dsh/.credentials.yaml'), 'utf8');
    const tokenMatch = /DOFWD_GATEWAY_TOKEN:\s*"([^"]+)"/.exec(credsContent);
    assert.ok(tokenMatch?.[1], 'credentials file must contain short-lived company token');
    const companyTokenA = tokenMatch[1]!;
    assert.ok(existsSync(join(homeA, '.dsh/dofwd-managed.patch.yml')));
    const a07SkillPath = join(homeA, '.dsh/dofwd-role-skills/role_a07/skills/positioning-goal-breakdown/SKILL.md');
    assert.ok(existsSync(a07SkillPath), 'expected normalized kebab-case DSH skill directory');
    const a07SkillContent = readFileSync(a07SkillPath, 'utf8');
    assert.match(a07SkillContent, /^name:\s*positioning-goal-breakdown$/m);
    assert.match(a07SkillContent, /^skill_key:\s*positioning\.goal_breakdown$/m);
    assert.match(a07SkillContent, /^description:\s*.+$/m);

    // Persist a marker file in Company A's volume to verify stop/wake preserves volume
    const volumeMarker = join(homeA, 'workspace/persist-check.txt');
    writeFileSync(volumeMarker, 'keep-me');

    // 4. Unauthenticated & cross-enterprise 401/403
    const unauthHttp = await fetch(`${apiBase}/api/enterprises/${entAId}/dsh/status`);
    assert.equal(unauthHttp.status, 401);
    const crossHttp = await fetch(`${apiBase}/api/enterprises/${entAId}/dsh/proxy/api/session/list`, {
      method: 'POST',
      headers: { cookie: ownerB.cookie, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(crossHttp.status, 403);

    // 5. Triple multi-member isolation: private dm_ai vs shared channel
    const dmRoomRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/chat/rooms`,
      headers: { cookie: memberA1.cookie },
      payload: { kind: 'dm_ai', dmAiRoleKey: 'role_a07' },
    });
    assert.equal(dmRoomRes.statusCode, 201, dmRoomRes.body);
    const dmRoomA1Id = dmRoomRes.json().room.id as string;

    const [hqRoom] = await dbHandle.db
      .select({ id: chatRooms.id })
      .from(chatRooms)
      .where(and(eq(chatRooms.enterpriseId, entAId), eq(chatRooms.kind, 'channel')));
    assert.ok(hqRoom);

    const dmSidA1 = `sess-dm-a1-${suffix}`;
    const groupSid = `sess-group-${suffix}`;
    mockSessionsStore.set(entAId, [
      { id: dmSidA1, title: 'Member A1 Private DM' },
      { id: groupSid, title: 'Company Group Channel' },
    ]);

    const bindDm = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/dsh/sessions/bind`,
      headers: { cookie: memberA1.cookie },
      payload: { roomId: dmRoomA1Id, roleKey: 'role_a07', dshSessionId: dmSidA1 },
    });
    assert.equal(bindDm.statusCode, 201, bindDm.body);

    const bindGroup = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/dsh/sessions/bind`,
      headers: { cookie: memberA1.cookie },
      payload: { roomId: hqRoom.id, roleKey: 'role_a04', dshSessionId: groupSid },
    });
    assert.equal(bindGroup.statusCode, 201, bindGroup.body);

    // Member A2 calls session/list -> must NOT see A1's private dm_ai, MUST see group session & zero set-cookie leak
    const listA2Res = await fetch(`${apiBase}/api/enterprises/${entAId}/dsh/proxy/api/session/list`, {
      method: 'POST',
      headers: { cookie: memberA2.cookie, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(listA2Res.status, 200);
    assert.equal(listA2Res.headers.get('set-cookie'), null, 'must strip internal DSH set-cookie');
    const listA2 = (await listA2Res.json()) as { sessions: Array<{ id: string }> };
    assert.deepEqual(listA2.sessions.map((s) => s.id), [groupSid]);

    // Owner sees BOTH sessions
    const listOwnerRes = await fetch(`${apiBase}/api/enterprises/${entAId}/dsh/proxy/api/session/list`, {
      method: 'POST',
      headers: { cookie: ownerA.cookie, 'content-type': 'application/json' },
      body: '{}',
    });
    const listOwner = (await listOwnerRes.json()) as { sessions: Array<{ id: string }> };
    assert.equal(listOwner.sessions.length, 2);

    // Member A2 calls session/list with official DSH RPC envelope -> must filter result.value.items
    const rpcId = randomUUID();
    const listA2RpcRes = await fetch(`${apiBase}/api/enterprises/${entAId}/dsh/proxy/api/session/list`, {
      method: 'POST',
      headers: { cookie: memberA2.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', method: 'session/list', rpcId, payload: { args: { _request: {} } } }),
    });
    assert.equal(listA2RpcRes.status, 200);
    const listA2Rpc = (await listA2RpcRes.json()) as {
      result: { ok: boolean; value: { items: Array<{ sessionId: string }> } };
    };
    assert.deepEqual(listA2Rpc.result.value.items.map((s) => s.sessionId), [groupSid]);

    // Member A2 probes nested address.sessionId on session/events -> 403!
    const eventsHijackRes = await fetch(`${apiBase}/api/enterprises/${entAId}/dsh/proxy/api/session/events`, {
      method: 'POST',
      headers: { cookie: memberA2.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'client-request',
        method: 'session/events',
        rpcId: randomUUID(),
        payload: { args: { request: { address: { kind: 'session', sessionId: dmSidA1 } } } },
      }),
    });
    assert.equal(eventsHijackRes.status, 403);

    // Runtime endpoint returns sanitized models & rolePresets with zero key/keyHint leakage
    const runtimeRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entAId}/dsh/runtime`,
      headers: { cookie: memberA1.cookie },
    });
    assert.equal(runtimeRes.statusCode, 200, runtimeRes.body);
    const runtimeJson = runtimeRes.json() as {
      status: { state: string };
      models: Array<Record<string, unknown>>;
      rolePresets: Record<string, string>;
    };
    assert.equal(runtimeJson.status.state, 'running');
    assert.equal(runtimeJson.rolePresets.role_a07, 'role-positioning');
    for (const m of runtimeJson.models) {
      assert.equal('keyHint' in m, false, 'runtime endpoint must never expose keyHint');
      assert.equal('encryptedApiKey' in m, false, 'runtime endpoint must never expose secrets');
    }

    // Member A2 directly prompts A1's private dm_ai -> 403!
    const hijackRes = await fetch(`${apiBase}/api/enterprises/${entAId}/dsh/proxy/api/session/prompt`, {
      method: 'POST',
      headers: { cookie: memberA2.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: dmSidA1, text: 'steal private chat' }),
    });
    assert.equal(hijackRes.status, 403);

    // Member A2 prompts shared group session -> 200 AND updates last_actor_user_id to A2!
    const groupPromptRes = await fetch(`${apiBase}/api/enterprises/${entAId}/dsh/proxy/api/session/prompt`, {
      method: 'POST',
      headers: { cookie: memberA2.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: groupSid, text: 'team prompt' }),
    });
    assert.equal(groupPromptRes.status, 200);
    const [updatedBinding] = await dbHandle.db
      .select()
      .from(dshChatSessionBindings)
      .where(eq(dshChatSessionBindings.dshSessionId, groupSid));
    assert.equal(updatedBinding?.lastActorUserId, memberA2.userId);

    // Upstream never received platform user cookie
    assert.ok(observedUpstreamCookies.length > 0);
    for (const c of observedUpstreamCookies) {
      assert.ok(!c.includes('dc_user_sid'), `platform cookie leaked to container: ${c}`);
    }

    // 6. Real WebSocket remote.mux upgrade (unauth 401, cross 403, valid 101 echo & no set-cookie)
    const testUpgrade = (cookie?: string) =>
      new Promise<{ status: number; setCookie: string | undefined; echoed?: string }>((resolveTest, rejectTest) => {
        const req = httpRequest({
          hostname: '127.0.0.1',
          port: apiPort,
          agent: false,
          path: `/api/enterprises/${entAId}/dsh/proxy/api/remote.mux`,
          headers: {
            Connection: 'Upgrade',
            Upgrade: 'websocket',
            'Sec-WebSocket-Version': '13',
            'Sec-WebSocket-Key': Buffer.from(randomUUID().slice(0, 16)).toString('base64'),
            ...(cookie ? { cookie } : {}),
          },
        });
        req.on('response', (res) => {
          const status = res.statusCode ?? 0;
          const setCookie = res.headers['set-cookie']?.join(';');
          res.resume();
          res.socket?.destroy();
          resolveTest({ status, setCookie });
        });
        req.on('upgrade', (res, sock) => {
          const setCookie = res.headers['set-cookie']?.join(';');
          sock.once('data', (chunk) => {
            sock.destroy();
            resolveTest({ status: res.statusCode ?? 101, setCookie, echoed: chunk.toString('utf8') });
          });
          sock.write('PING_MUX');
        });
        req.on('error', rejectTest);
        req.end();
      });

    assert.equal((await testUpgrade()).status, 401);
    assert.equal((await testUpgrade(ownerB.cookie)).status, 403);
    const validWs = await testUpgrade(memberA1.cookie);
    assert.equal(validWs.status, 101);
    assert.equal(validWs.setCookie, undefined, 'WS 101 must strip internal set-cookie');
    assert.equal(validWs.echoed, 'PING_MUX');

    // 6.5 Hot token rotation for resident containers (no restart, old token 401, new token 200, volume intact)
    const rotated = await dshManager.refreshTokenIfExpiring(entAId, true);
    assert.equal(rotated, true, 'forced token rotation must update running instance');
    assert.equal(
      stubCalls.filter((c) => c.enterpriseId === entAId).length,
      1,
      'token rotation must NOT restart the company container',
    );
    const oldTokenCheck = await fetch(`${gwBase}/v1/models`, {
      headers: { authorization: `Bearer ${companyTokenA}` },
    });
    assert.equal(oldTokenCheck.status, 401, 'rotated-out token must be revoked immediately');
    const rotatedCreds = readFileSync(join(homeA, '.dsh/.credentials.yaml'), 'utf8');
    const rotatedMatch = /DOFWD_GATEWAY_TOKEN:\s*"([^"]+)"/.exec(rotatedCreds);
    assert.ok(rotatedMatch?.[1] && rotatedMatch[1] !== companyTokenA, 'new token must be written');
    const newTokenCheck = await fetch(`${gwBase}/v1/models`, {
      headers: { authorization: `Bearer ${rotatedMatch[1]}` },
    });
    assert.equal(newTokenCheck.status, 200, 'new rotated token must be accepted immediately');
    assert.equal(readFileSync(volumeMarker, 'utf8'), 'keep-me');

    // 7. Stop revokes company token immediately; re-wake rotates token while keeping volume data
    const stopRes = await fetch(`${apiBase}/api/enterprises/${entAId}/dsh/stop`, {
      method: 'POST',
      headers: { cookie: ownerA.cookie },
    });
    assert.equal(stopRes.status, 204);

    const revokedCheck = await fetch(`${gwBase}/v1/models`, {
      headers: { authorization: `Bearer ${rotatedMatch[1]}` },
    });
    assert.equal(revokedCheck.status, 401, 'stopped container token must be revoked immediately');

    const wakeAgain = await fetch(`${apiBase}/api/enterprises/${entAId}/dsh/wake`, {
      method: 'POST',
      headers: { cookie: ownerA.cookie },
    });
    assert.equal(wakeAgain.status, 200);
    assert.equal(readFileSync(volumeMarker, 'utf8'), 'keep-me', 'volume data must survive stop/wake');
  } finally {
    await dshManager.close();
    app.server.closeAllConnections?.();
    await app.close();
    gateway.closeAllConnections?.();
    await new Promise<void>((resolveClose) => gateway.close(() => resolveClose()));
    if (createdEntIds.length > 0) {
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
