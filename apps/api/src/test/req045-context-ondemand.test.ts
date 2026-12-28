import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  chatRooms,
  createDb,
  deriveGatewayInternalToken,
  dshChatSessionBindings,
  enterprises,
  evidenceItems,
  experienceMemories,
  knowledgeDocs,
  loadRuntimeConfig,
  memberWorkspaceItems,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { issueDshGatewayToken, revokeDshGatewayTokens } from '@dofwd-company/governance';
import { and, eq, inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { renderCompanyCordisPatchYaml } from '../dsh/config.js';
import { resetMcpReadCircuitBreakerForTest } from '../dsh/mcp.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `expected cookie ${name} to be set`);
  return String(matched).split(';')[0]!;
}

test('REQ-045: company_grep_assets, paginated workspace reads, privacy isolation, circuit breaker & thin persona', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req045-test`,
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
  await new Promise<void>((r) => gateway.listen(0, '127.0.0.1', r));
  const gwBase = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl: gwBase,
    registrationMode: 'open',
  });

  const suffix = randomUUID().slice(0, 8);
  const pass = 'StrongPass123!';
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  async function mcpCall(
    token: string,
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    extraHeaders?: Record<string, string>,
  ) {
    return app.inject({
      method: 'POST',
      url: '/api/dsh/mcp',
      headers: {
        authorization: `Bearer ${token}`,
        ...(sessionId ? { 'x-dofwd-session-id': sessionId } : {}),
        ...extraHeaders,
      },
      payload: { jsonrpc: '2.0', id: 1, method, params },
    });
  }

  try {
    resetMcpReadCircuitBreakerForTest();

    async function register(label: string) {
      const reg = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: {
          email: `req045-${label}-${suffix}@test.local`,
          displayName: `User ${label}`,
          password: pass,
        },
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
    const memberA = await register('mema');
    const memberB = await register('memb');
    const ownerB = await register('ownerb');

    const entARes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerA.cookie },
      payload: { name: `REQ045 Co A ${suffix}`, slug: `req045-a-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entARes.statusCode, 201, entARes.body);
    const entAId = entARes.json().enterprise.id as string;
    createdEntIds.push(entAId);

    const entBRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerB.cookie },
      payload: { name: `REQ045 Co B ${suffix}`, slug: `req045-b-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entBRes.statusCode, 201, entBRes.body);
    const entBId = entBRes.json().enterprise.id as string;
    createdEntIds.push(entBId);

    await inviteMember(entAId, ownerA.cookie, memberA.cookie);
    await inviteMember(entAId, ownerA.cookie, memberB.cookie);

    const { token: tokenA } = await issueDshGatewayToken(dbHandle.db, {
      enterpriseId: entAId,
      instanceId: `ent-${entAId}`,
    });
    const { token: tokenB } = await issueDshGatewayToken(dbHandle.db, {
      enterpriseId: entBId,
      instanceId: `ent-${entBId}`,
    });

    // 1. tools/list exposes company_grep_assets (all roles) & paginated company_read_workspace_item
    for (const roleKey of ['role_a04', 'role_a05', 'role_a07', 'role_a03']) {
      const listRes = await mcpCall(tokenA, 'tools/list', {}, undefined, { 'x-dofwd-role-key': roleKey });
      assert.equal(listRes.statusCode, 200, listRes.body);
      const tools = listRes.json().result.tools as Array<{
        name: string;
        inputSchema?: { properties?: Record<string, unknown> };
      }>;
      const grepTool = tools.find((t) => t.name === 'company_grep_assets');
      assert.ok(grepTool, `expected company_grep_assets for ${roleKey}`);
      const readTool = tools.find((t) => t.name === 'company_read_workspace_item');
      assert.ok(readTool, `expected company_read_workspace_item for ${roleKey}`);
      assert.ok(readTool.inputSchema?.properties?.offsetChars, 'missing offsetChars schema');
      assert.ok(readTool.inputSchema?.properties?.maxChars, 'missing maxChars schema');
    }

    // Create rooms & DSH session bindings
    const dmARes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/chat/rooms`,
      headers: { cookie: memberA.cookie },
      payload: { kind: 'dm_ai', dmAiRoleKey: 'role_a07' },
    });
    const dmARoomId = dmARes.json().room.id as string;

    const dmBRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/chat/rooms`,
      headers: { cookie: memberB.cookie },
      payload: { kind: 'dm_ai', dmAiRoleKey: 'role_a07' },
    });
    const dmBRoomId = dmBRes.json().room.id as string;

    const dmOtherEntRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entBId}/chat/rooms`,
      headers: { cookie: ownerB.cookie },
      payload: { kind: 'dm_ai', dmAiRoleKey: 'role_a07' },
    });
    const dmOtherEntRoomId = dmOtherEntRes.json().room.id as string;

    const [hqRoomA] = await dbHandle.db
      .select({ id: chatRooms.id })
      .from(chatRooms)
      .where(and(eq(chatRooms.enterpriseId, entAId), eq(chatRooms.kind, 'channel')));
    assert.ok(hqRoomA);

    const sidDmA = `req045-dm-a-${suffix}`;
    const sidDmB = `req045-dm-b-${suffix}`;
    const sidGroupA = `req045-group-a-${suffix}`;
    const sidGroupOwnerA = `req045-group-owner-a-${suffix}`;
    const sidOtherEnt = `req045-ent-b-${suffix}`;

    await dbHandle.db.insert(dshChatSessionBindings).values([
      {
        enterpriseId: entAId,
        roomId: dmARoomId,
        roomKind: 'dm_ai',
        roleKey: 'role_a07',
        ownerUserId: memberA.userId,
        lastActorUserId: memberA.userId,
        dshSessionId: sidDmA,
      },
      {
        enterpriseId: entAId,
        roomId: dmBRoomId,
        roomKind: 'dm_ai',
        roleKey: 'role_a07',
        ownerUserId: memberB.userId,
        lastActorUserId: memberB.userId,
        dshSessionId: sidDmB,
      },
      {
        enterpriseId: entAId,
        roomId: hqRoomA.id,
        roomKind: 'channel',
        roleKey: 'role_a04',
        ownerUserId: null,
        lastActorUserId: memberA.userId,
        dshSessionId: sidGroupA,
      },
      {
        enterpriseId: entAId,
        roomId: hqRoomA.id,
        roomKind: 'channel',
        roleKey: 'role_a05',
        ownerUserId: null,
        lastActorUserId: ownerA.userId,
        dshSessionId: sidGroupOwnerA,
      },
      {
        enterpriseId: entBId,
        roomId: dmOtherEntRoomId,
        roomKind: 'dm_ai',
        roleKey: 'role_a07',
        ownerUserId: ownerB.userId,
        lastActorUserId: ownerB.userId,
        dshSessionId: sidOtherEnt,
      },
    ]);

    // Seed L2 active + revoked evidence, L3 active knowledge doc, L4 active + candidate memory,
    // and workspace items (private, enterprise-public, and 20,000-char doc).
    const markerToken = `Q4GrepMarker_${suffix}`;
    const secretToken = `TOPSECRET_DM_ONLY_${suffix}`;
    const publicWsToken = `ENT_PUBLIC_GUIDE_${suffix}`;

    const [activeEv] = await dbHandle.db
      .insert(evidenceItems)
      .values({
        enterpriseId: entAId,
        code: `EV-045-${suffix.toUpperCase()}`,
        version: 1,
        title: '实测续航证据',
        claimText: `实验室连续巡检 12.5 小时 ${markerToken} 达标报告`,
        sourceType: 'manual_report',
        status: 'active',
        createdByUserId: ownerA.userId,
      })
      .returning({ id: evidenceItems.id });
    assert.ok(activeEv);

    const [revokedEv] = await dbHandle.db
      .insert(evidenceItems)
      .values({
        enterpriseId: entAId,
        code: `EV-REV-${suffix.toUpperCase()}`,
        version: 1,
        title: '已撤回旧证据',
        claimText: `过期数据 ${markerToken} 不得出现在 grep 结果`,
        sourceType: 'manual_report',
        status: 'revoked',
        createdByUserId: ownerA.userId,
      })
      .returning({ id: evidenceItems.id });
    assert.ok(revokedEv);

    const [activeKb] = await dbHandle.db
      .insert(knowledgeDocs)
      .values({
        enterpriseId: entAId,
        title: '行业投放方法论',
        category: 'industry',
        summary: `小红书图文种草结构 ${markerToken}`,
        content: `第一段：痛点开场。\n第二段：实测数据支撑。\n第三段：视觉卡片设计规范 ${markerToken}。`,
        roleKeysJson: ['role_a04'],
        tagsJson: ['xiaohongshu', 'graphic'],
        status: 'active',
        createdByUserId: ownerA.userId,
        updatedByUserId: ownerA.userId,
      })
      .returning({ id: knowledgeDocs.id });
    assert.ok(activeKb);

    const [activeMem] = await dbHandle.db
      .insert(experienceMemories)
      .values({
        enterpriseId: entAId,
        category: 'marketing',
        roleKey: 'role_a04',
        title: '封面标题复盘经验',
        lessonText: `小红书首图标题控制在 18 字内转化率提升显著 ${markerToken}`,
        status: 'active',
        tier: 'core',
        createdByUserId: ownerA.userId,
      })
      .returning({ id: experienceMemories.id });
    assert.ok(activeMem);

    const [candidateMem] = await dbHandle.db
      .insert(experienceMemories)
      .values({
        enterpriseId: entAId,
        category: 'marketing',
        roleKey: 'role_a04',
        title: '未审核候选记忆',
        lessonText: `候选状态 ${markerToken} 不得进入 grep 结果`,
        status: 'candidate',
        tier: 'archive',
        createdByUserId: ownerA.userId,
      })
      .returning({ id: experienceMemories.id });
    assert.ok(candidateMem);

    const [privateWs] = await dbHandle.db
      .insert(memberWorkspaceItems)
      .values({
        enterpriseId: entAId,
        ownerType: 'human',
        ownerUserId: memberA.userId,
        itemType: 'note',
        title: '成员A私密定价测算',
        summary: '仅本人可见',
        content: `内部推演稿：包含 ${markerToken} 与保密暗号 ${secretToken}`,
        tagsJson: ['private'],
        visibility: 'private',
        createdByUserId: memberA.userId,
      })
      .returning({ id: memberWorkspaceItems.id });
    assert.ok(privateWs);

    const [publicWs] = await dbHandle.db
      .insert(memberWorkspaceItems)
      .values({
        enterpriseId: entAId,
        ownerType: 'human',
        ownerUserId: memberA.userId,
        itemType: 'note',
        title: '全公司公开品牌手册',
        summary: '公开指南',
        content: `全员可见规范：${publicWsToken}`,
        tagsJson: ['brand'],
        visibility: 'enterprise',
        createdByUserId: memberA.userId,
      })
      .returning({ id: memberWorkspaceItems.id });
    assert.ok(publicWs);

    // 2a. Exact grep hits all 4 scopes (and excludes revoked evidence + candidate memory)
    const exactRes = await mcpCall(
      tokenA,
      'tools/call',
      { name: 'company_grep_assets', arguments: { query: markerToken, maxMatches: 10 } },
      sidDmA,
    );
    assert.equal(exactRes.statusCode, 200, exactRes.body);
    const exactOut = exactRes.json().result.structuredContent as {
      query: string;
      totalMatches: number;
      matches: Array<{ scope: string; id: string; matchMode: string; matchCount: number; snippets: Array<{ line: number; text: string }> }>;
      readHint: string;
    };
    assert.equal(exactOut.query, markerToken);
    assert.ok(exactOut.totalMatches >= 4);
    assert.ok(exactOut.readHint.includes('company_read_workspace_item'));
    const hitIds = new Set(exactOut.matches.map((m) => m.id));
    assert.ok(hitIds.has(activeEv.id), 'should match active evidence');
    assert.ok(hitIds.has(activeKb.id), 'should match active knowledge doc');
    assert.ok(hitIds.has(activeMem.id), 'should match active memory');
    assert.ok(hitIds.has(privateWs.id), 'should match own private workspace item in DM');
    assert.ok(!hitIds.has(revokedEv.id), 'must exclude revoked evidence');
    assert.ok(!hitIds.has(candidateMem.id), 'must exclude candidate memory');
    assert.ok(exactOut.matches.every((m) => m.matchMode === 'exact'));

    // 2b. Chinese 2-gram fallback when literal substring yields 0 hits
    const fuzzyRes = await mcpCall(
      tokenA,
      'tools/call',
      {
        name: 'company_grep_assets',
        arguments: { query: '小红书封面转化提升', scopes: ['memories', 'knowledge'] },
      },
      sidDmA,
    );
    assert.equal(fuzzyRes.statusCode, 200, fuzzyRes.body);
    const fuzzyOut = fuzzyRes.json().result.structuredContent as {
      matches: Array<{ id: string; matchMode: string }>;
    };
    assert.ok(fuzzyOut.matches.length >= 1, 'expected Chinese 2-gram fallback match');
    assert.ok(fuzzyOut.matches.some((m) => m.id === activeMem.id));
    assert.ok(fuzzyOut.matches.every((m) => m.matchMode === 'fuzzy_2gram'));

    // 2c. Safe regex match
    const regexRes = await mcpCall(
      tokenA,
      'tools/call',
      {
        name: 'company_grep_assets',
        arguments: { query: '连续巡检\\s+\\d+\\.\\d+\\s+小时', regex: true, scopes: ['evidence'] },
      },
      sidDmA,
    );
    assert.equal(regexRes.statusCode, 200, regexRes.body);
    const regexOut = regexRes.json().result.structuredContent as {
      matches: Array<{ id: string; matchMode: string }>;
    };
    assert.equal(regexOut.matches.length, 1);
    assert.equal(regexOut.matches[0]!.id, activeEv.id);
    assert.equal(regexOut.matches[0]!.matchMode, 'regex');

    // 2d. ReDoS pattern rejected with HTTP 400
    const redosRes = await mcpCall(
      tokenA,
      'tools/call',
      { name: 'company_grep_assets', arguments: { query: '([a-z]+)+$', regex: true } },
      sidDmA,
    );
    assert.equal(redosRes.statusCode, 400, redosRes.body);
    assert.equal(redosRes.json().error.code, -32602);

    // 3. Strict Privacy Isolation
    // 3a. Member A private DM finds own secret workspace item
    const dmASecret = await mcpCall(
      tokenA,
      'tools/call',
      { name: 'company_grep_assets', arguments: { query: secretToken } },
      sidDmA,
    );
    assert.equal(dmASecret.statusCode, 200, dmASecret.body);
    assert.equal(dmASecret.json().result.structuredContent.matches.length, 1);
    assert.equal(dmASecret.json().result.structuredContent.matches[0].id, privateWs.id);

    // 3b. Group channel MUST NOT leak private workspace item (even for Member A or Owner!)
    for (const grpSid of [sidGroupA, sidGroupOwnerA]) {
      const grpSecret = await mcpCall(
        tokenA,
        'tools/call',
        { name: 'company_grep_assets', arguments: { query: secretToken } },
        grpSid,
      );
      assert.equal(grpSecret.statusCode, 200, grpSecret.body);
      assert.equal(
        grpSecret.json().result.structuredContent.matches.length,
        0,
        `group session ${grpSid} must never leak private workspace items`,
      );
    }

    // 3c. Group channel DOES find enterprise-public workspace item
    const grpPublic = await mcpCall(
      tokenA,
      'tools/call',
      { name: 'company_grep_assets', arguments: { query: publicWsToken, scopes: ['workspace'] } },
      sidGroupA,
    );
    assert.equal(grpPublic.statusCode, 200, grpPublic.body);
    assert.equal(grpPublic.json().result.structuredContent.matches.length, 1);
    assert.equal(grpPublic.json().result.structuredContent.matches[0].id, publicWs.id);

    // 3d. Member B in private DM MUST NOT find Member A's private item
    const dmBSecret = await mcpCall(
      tokenA,
      'tools/call',
      { name: 'company_grep_assets', arguments: { query: secretToken } },
      sidDmB,
    );
    assert.equal(dmBSecret.statusCode, 200, dmBSecret.body);
    assert.equal(dmBSecret.json().result.structuredContent.matches.length, 0);

    // 3e. Another enterprise MUST NOT find Company A's private or public items
    const otherEntSecret = await mcpCall(
      tokenB,
      'tools/call',
      { name: 'company_grep_assets', arguments: { query: secretToken } },
      sidOtherEnt,
    );
    assert.equal(otherEntSecret.statusCode, 200, otherEntSecret.body);
    assert.equal(otherEntSecret.json().result.structuredContent.matches.length, 0);

    const otherEntMarker = await mcpCall(
      tokenB,
      'tools/call',
      { name: 'company_grep_assets', arguments: { query: markerToken } },
      sidOtherEnt,
    );
    assert.equal(otherEntMarker.statusCode, 200, otherEntMarker.body);
    assert.equal(otherEntMarker.json().result.structuredContent.matches.length, 0);

    // 4. Paginated company_read_workspace_item over a 20,000-char document
    const longContent = Array.from({ length: 200 }, (_, idx) => {
      const prefix = `P${String(idx).padStart(3, '0')}:`;
      return prefix.padEnd(100, '字');
    }).join('');
    assert.equal(longContent.length, 20000);

    const [longWs] = await dbHandle.db
      .insert(memberWorkspaceItems)
      .values({
        enterpriseId: entAId,
        ownerType: 'human',
        ownerUserId: memberA.userId,
        itemType: 'note',
        title: '超长 2 万字调研报告',
        summary: '用于验证分页读取',
        content: longContent,
        tagsJson: ['long'],
        visibility: 'private',
        createdByUserId: memberA.userId,
      })
      .returning({ id: memberWorkspaceItems.id });
    assert.ok(longWs);

    const page1 = await mcpCall(
      tokenA,
      'tools/call',
      { name: 'company_read_workspace_item', arguments: { itemId: longWs.id, offsetChars: 0 } },
      sidDmA,
    );
    assert.equal(page1.statusCode, 200, page1.body);
    const p1 = page1.json().result.structuredContent as {
      item: { id: string; content: string };
      pagination: { offsetChars: number; nextOffsetChars: number | null; totalChars: number; hasMore: boolean };
    };
    assert.equal(p1.item.id, longWs.id);
    assert.equal(p1.item.content.length, 8000);
    assert.deepEqual(p1.pagination, {
      offsetChars: 0,
      nextOffsetChars: 8000,
      totalChars: 20000,
      hasMore: true,
    });

    const page2 = await mcpCall(
      tokenA,
      'tools/call',
      { name: 'company_read_workspace_item', arguments: { itemId: longWs.id, offsetChars: p1.pagination.nextOffsetChars, maxChars: 8000 } },
      sidDmA,
    );
    assert.equal(page2.statusCode, 200, page2.body);
    const p2 = page2.json().result.structuredContent as typeof p1;
    assert.equal(p2.item.content.length, 8000);
    assert.deepEqual(p2.pagination, {
      offsetChars: 8000,
      nextOffsetChars: 16000,
      totalChars: 20000,
      hasMore: true,
    });

    const page3 = await mcpCall(
      tokenA,
      'tools/call',
      { name: 'company_read_workspace_item', arguments: { itemId: longWs.id, offsetChars: p2.pagination.nextOffsetChars, maxChars: 8000 } },
      sidDmA,
    );
    assert.equal(page3.statusCode, 200, page3.body);
    const p3 = page3.json().result.structuredContent as typeof p1;
    assert.equal(p3.item.content.length, 4000);
    assert.deepEqual(p3.pagination, {
      offsetChars: 16000,
      nextOffsetChars: null,
      totalChars: 20000,
      hasMore: false,
    });
    assert.equal(p1.item.content + p2.item.content + p3.item.content, longContent);

    // 5. Read-tool circuit breaker: 24 allowed, 25th blocked with HTTP 429
    resetMcpReadCircuitBreakerForTest();
    for (let i = 1; i <= 24; i += 1) {
      const okCall = await mcpCall(
        tokenA,
        'tools/call',
        { name: 'company_list_workspace_items', arguments: { limit: 1 } },
        sidDmA,
      );
      assert.equal(okCall.statusCode, 200, `expected read call #${i} to succeed, got ${okCall.statusCode}: ${okCall.body}`);
    }
    const blockedCall = await mcpCall(
      tokenA,
      'tools/call',
      { name: 'company_grep_assets', arguments: { query: publicWsToken } },
      sidDmA,
    );
    assert.equal(blockedCall.statusCode, 429, blockedCall.body);
    assert.equal(blockedCall.json().error.code, -32029);
    assert.ok(String(blockedCall.json().error.message).includes('24 次'));

    // Separate session is unaffected by sidDmA's circuit breaker
    const otherSessionOk = await mcpCall(
      tokenA,
      'tools/call',
      { name: 'company_list_workspace_items', arguments: { limit: 1 } },
      sidDmB,
    );
    assert.equal(otherSessionOk.statusCode, 200, otherSessionOk.body);

    // 6. Thin always-on persona & catalogVersion 4 check
    const hugeProfile = `# 产品定位\n核心卖点：极致效率。\n${'## 详细说明\n这里是非常长的背景描述内容，超过 1200 字会被结构化摘要压缩。\n'.repeat(40)}## 禁区红线\n严禁夸大未验证数据。`;
    const patchYaml = renderCompanyCordisPatchYaml({
      enterpriseId: entAId,
      gatewayBaseUrl: gwBase,
      mcpUrl: 'http://127.0.0.1:3200/api/dsh/mcp',
      enableCompanyPlugin: true,
      models: [],
      productProfileSummary: hugeProfile,
      coreMemoriesByRole: {
        role_a07: Array.from({ length: 12 }, (_, idx) => ({
          title: `记忆${idx + 1}`,
          lessonText: '保持结论简洁，引用有效证据编号。'.repeat(5),
        })),
      },
      recentGroupEpisodes: [
        { topic: '情景一', summary: '不应该注入全文' },
        { topic: '情景二', summary: '不应该注入全文' },
        { topic: '情景三', summary: '不应该注入全文' },
        { topic: '情景四', summary: '超出 3 条应截断' },
      ],
    });
    assert.ok(patchYaml.includes("catalogVersion: '4'"));
    assert.ok(patchYaml.includes('company_grep_assets'));
    assert.ok(patchYaml.includes('company_read_workspace_item'));
    assert.ok(!patchYaml.includes('情景四'));
    assert.ok(!patchYaml.includes('不应该注入全文'));

    await revokeDshGatewayTokens(dbHandle.db, { enterpriseId: entAId });
    await revokeDshGatewayTokens(dbHandle.db, { enterpriseId: entBId });
  } finally {
    resetMcpReadCircuitBreakerForTest();
    app.server.closeAllConnections?.();
    await app.close();
    gateway.closeAllConnections?.();
    await new Promise<void>((r) => gateway.close(() => r()));
    if (createdEntIds.length > 0) {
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
