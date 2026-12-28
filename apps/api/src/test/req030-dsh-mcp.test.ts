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
  enterpriseMemberships,
  enterprises,
  experienceMemories,
  loadRuntimeConfig,
  modelProviders,
  modelRequests,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { issueDshGatewayToken, revokeDshGatewayTokens } from '@dofwd-company/governance';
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

test('REQ-030 Phase 3: company MCP /api/dsh/mcp live initiator RBAC (grant/revoke without restart), private workspace vs group isolation, L4 candidate rule, redline tool blocks & cross-enterprise 403', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req030-p3-test`,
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
  ) {
    return app.inject({
      method: 'POST',
      url: '/api/dsh/mcp',
      headers: {
        authorization: `Bearer ${token}`,
        ...(sessionId ? { 'x-dofwd-session-id': sessionId } : {}),
      },
      payload: { jsonrpc: '2.0', id: 1, method, params },
    });
  }

  try {
    async function register(label: string) {
      const reg = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { email: `req030-p3-${label}-${suffix}@test.local`, displayName: `User ${label}`, password: pass },
      });
      assert.equal(reg.statusCode, 201, reg.body);
      const userId = reg.json().user.id as string;
      const cookie = cookieHeader(reg, 'dc_user_sid');
      createdUserIds.push(userId);
      return { userId, cookie };
    }

    async function inviteMember(entId: string, ownerCookie: string, memberCookie: string, permissions: string[]) {
      const inv = await app.inject({
        method: 'POST',
        url: `/api/enterprises/${entId}/invitations`,
        headers: { cookie: ownerCookie },
        payload: { kind: 'share_link', presetLabel: '成员', permissions, expiresInDays: 3, maxUses: 1 },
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
    const ownerOther = await register('ownerother');

    const entARes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerA.cookie },
      payload: { name: `MCP Co A ${suffix}`, slug: `req030-p3-a-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entARes.statusCode, 201, entARes.body);
    const entAId = entARes.json().enterprise.id as string;
    createdEntIds.push(entAId);

    const entOtherRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerOther.cookie },
      payload: { name: `MCP Co B ${suffix}`, slug: `req030-p3-b-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entOtherRes.statusCode, 201, entOtherRes.body);
    const entOtherId = entOtherRes.json().enterprise.id as string;
    createdEntIds.push(entOtherId);

    await inviteMember(entAId, ownerA.cookie, memberA.cookie, []);
    await inviteMember(entAId, ownerA.cookie, memberB.cookie, []);

    // Add a company image model for company_generate_image testing
    const imgModel = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/models/providers`,
      headers: { cookie: ownerA.cookie },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'image',
        name: 'MCP Mock Image',
        defaultModel: 'mock-image-v1',
        enabled: true,
        isImageDefault: true,
      },
    });
    assert.equal(imgModel.statusCode, 201, imgModel.body);

    const { token: tokenA } = await issueDshGatewayToken(dbHandle.db, {
      enterpriseId: entAId,
      instanceId: `ent-${entAId}`,
    });
    const { token: tokenOther } = await issueDshGatewayToken(dbHandle.db, {
      enterpriseId: entOtherId,
      instanceId: `ent-${entOtherId}`,
    });

    // 1. Auth checks & tools/list redline verification
    assert.equal((await mcpCall('invalid-token', 'tools/list')).statusCode, 401);
    const initRes = await mcpCall(tokenA, 'initialize');
    assert.equal(initRes.statusCode, 200);
    assert.equal(initRes.json().result.serverInfo.name, 'dofwd-company-mcp');

    const listRes = await mcpCall(tokenA, 'tools/list');
    assert.equal(listRes.statusCode, 200);
    const toolNames = (listRes.json().result.tools as Array<{ name: string }>).map((t) => t.name);
    assert.ok(toolNames.includes('company_get_product_profile'));
    assert.ok(toolNames.includes('company_create_campaign_draft'));
    assert.ok(!toolNames.some((n) => /approve_review|publish_campaign|activate_memory|bash|shell/.test(n)));

    // 2. Missing / forged X-DoFwd-Session-Id rejected with 403 (never falls back to owner!)
    assert.equal(
      (await mcpCall(tokenA, 'tools/call', { name: 'company_get_product_profile', arguments: {} })).statusCode,
      403,
    );
    assert.equal(
      (await mcpCall(tokenA, 'tools/call', { name: 'company_get_product_profile', arguments: {} }, 'forged-sid')).statusCode,
      403,
    );

    // Prepare sessions: memberA private DM, memberB private DM, shared group channel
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

    const [hqRoom] = await dbHandle.db
      .select({ id: chatRooms.id })
      .from(chatRooms)
      .where(and(eq(chatRooms.enterpriseId, entAId), eq(chatRooms.kind, 'channel')));
    assert.ok(hqRoom);

    const sidDmA = `mcp-dm-a-${suffix}`;
    const sidDmB = `mcp-dm-b-${suffix}`;
    const sidGroup = `mcp-group-${suffix}`;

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
        roomId: hqRoom.id,
        roomKind: 'channel',
        roleKey: 'role_a04',
        ownerUserId: null,
        lastActorUserId: memberA.userId,
        dshSessionId: sidGroup,
      },
    ]);

    // 3. Cross-enterprise token cannot access Company A session -> 403
    assert.equal(
      (await mcpCall(tokenOther, 'tools/call', { name: 'company_get_product_profile', arguments: {} }, sidDmA)).statusCode,
      403,
    );

    // 4. Disallowed redline tool name -> 403
    assert.equal(
      (await mcpCall(tokenA, 'tools/call', { name: 'publish_campaign', arguments: {} }, sidDmA)).statusCode,
      403,
    );

    // 5. Live 10-permission RBAC without restarting any container!
    assert.equal(
      (await mcpCall(tokenA, 'tools/call', {
        name: 'company_create_campaign_draft',
        arguments: { title: 'Blocked Draft', channel: 'xiaohongshu', targetAudience: '团队', brief: '测试无权拦截' },
      }, sidDmA)).statusCode,
      403,
    );
    assert.equal(
      (await mcpCall(tokenA, 'tools/call', { name: 'company_get_analytics', arguments: {} }, sidDmA)).statusCode,
      403,
    );
    assert.equal(
      (await mcpCall(tokenA, 'tools/call', { name: 'company_generate_image', arguments: { prompt: '封面图' } }, sidDmA)).statusCode,
      403,
    );

    // Grant campaign:create live in DB
    await dbHandle.db
      .update(enterpriseMemberships)
      .set({ permissionsJson: ['campaign:create'] })
      .where(and(eq(enterpriseMemberships.enterpriseId, entAId), eq(enterpriseMemberships.userId, memberA.userId)));

    const draftOk = await mcpCall(tokenA, 'tools/call', {
      name: 'company_create_campaign_draft',
      arguments: { title: 'MCP Draft OK', channel: 'xiaohongshu', targetAudience: '小团队负责人', brief: '实时授权创建草稿' },
    }, sidDmA);
    assert.equal(draftOk.statusCode, 200, draftOk.body);
    assert.equal(draftOk.json().result.structuredContent.campaign.status, 'draft');

    const imgOk = await mcpCall(tokenA, 'tools/call', {
      name: 'company_generate_image',
      arguments: { prompt: '极简科技封面图' },
    }, sidDmA);
    assert.equal(imgOk.statusCode, 200, imgOk.body);
    assert.ok(imgOk.json().result.structuredContent.assetId);

    // Revoke campaign:create live in DB -> immediate 403!
    await dbHandle.db
      .update(enterpriseMemberships)
      .set({ permissionsJson: [] })
      .where(and(eq(enterpriseMemberships.enterpriseId, entAId), eq(enterpriseMemberships.userId, memberA.userId)));
    assert.equal(
      (await mcpCall(tokenA, 'tools/call', {
        name: 'company_create_campaign_draft',
        arguments: { title: 'Revoked Draft', channel: 'xiaohongshu', targetAudience: '团队', brief: '撤权后应拦截' },
      }, sidDmA)).statusCode,
      403,
    );

    // 6. Private workspace default + strict group room isolation
    const saveRes = await mcpCall(tokenA, 'tools/call', {
      name: 'company_save_workspace_item',
      arguments: { title: 'Member A Secret Note', content: '仅本人可见的机密草稿' },
    }, sidDmA);
    assert.equal(saveRes.statusCode, 200, saveRes.body);
    const privateItem = saveRes.json().result.structuredContent.item as { id: string; visibility: string };
    assert.equal(privateItem.visibility, 'private');

    // Member A in private DM can read own item
    const readSelfDm = await mcpCall(tokenA, 'tools/call', {
      name: 'company_read_workspace_item',
      arguments: { itemId: privateItem.id },
    }, sidDmA);
    assert.equal(readSelfDm.statusCode, 200, readSelfDm.body);
    assert.equal(readSelfDm.json().result.structuredContent.item.id, privateItem.id);

    // Member B in private DM cannot read A's private item -> 403
    const readOtherDm = await mcpCall(tokenA, 'tools/call', {
      name: 'company_read_workspace_item',
      arguments: { itemId: privateItem.id },
    }, sidDmB);
    assert.equal(readOtherDm.statusCode, 403);

    // Even Member A inside a GROUP channel MUST NOT see or read private items!
    const listGroup = await mcpCall(tokenA, 'tools/call', {
      name: 'company_list_workspace_items',
      arguments: {},
    }, sidGroup);
    assert.equal(listGroup.statusCode, 200, listGroup.body);
    const groupIds = (listGroup.json().result.structuredContent.items as Array<{ id: string }>).map((i) => i.id);
    assert.ok(!groupIds.includes(privateItem.id), 'group channel must never leak private items');

    const readInGroup = await mcpCall(tokenA, 'tools/call', {
      name: 'company_read_workspace_item',
      arguments: { itemId: privateItem.id },
    }, sidGroup);
    assert.equal(readInGroup.statusCode, 403);

    // 7. L4 experience memory candidate enforcement (always status='candidate')
    const memRes = await mcpCall(tokenA, 'tools/call', {
      name: 'company_submit_memory_candidate',
      arguments: {
        title: 'MCP 提炼候选经验',
        lessonText: '优先用痛点对比切入开头',
        roleKey: 'role_a04',
      },
    }, sidDmA);
    assert.equal(memRes.statusCode, 200, memRes.body);
    const memId = memRes.json().result.structuredContent.memory.id as string;
    assert.equal(memRes.json().result.structuredContent.memory.status, 'candidate');
    const [memRow] = await dbHandle.db
      .select({ status: experienceMemories.status })
      .from(experienceMemories)
      .where(eq(experienceMemories.id, memId));
    assert.equal(memRow?.status, 'candidate');

    // 8. Revoked token immediately rejected
    await revokeDshGatewayTokens(dbHandle.db, { enterpriseId: entAId });
    assert.equal((await mcpCall(tokenA, 'tools/list')).statusCode, 401);
  } finally {
    app.server.closeAllConnections?.();
    await app.close();
    gateway.closeAllConnections?.();
    await new Promise<void>((r) => gateway.close(() => r()));
    if (createdEntIds.length > 0) {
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
