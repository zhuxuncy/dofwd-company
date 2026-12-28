import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  chatMessages,
  createDb,
  dshChatSessionBindings,
  enterprises,
  experienceMemories,
  loadRuntimeConfig,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { eq, inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `Missing cookie ${name}`);
  return String(matched).split(';')[0]!;
}

test('REQ-032 Phase 1: composite cursor pagination, /new /compact /remember, dm_human guard, and DSH topic session chain', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req032-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });
  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl: `http://127.0.0.1:${config.gatewayPort}`,
    registrationMode: 'open',
  });

  const suffix = randomUUID().slice(0, 8);
  const pass = `Req032!${suffix}Aa`;
  const createdUserIds: string[] = [];
  const createdEnterpriseIds: string[] = [];

  try {
    // 1. Register owner & second member
    const ownerRes = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `req032-owner-${suffix}@dofwd.local`,
        password: pass,
        displayName: '林owner',
      },
    });
    assert.equal(ownerRes.statusCode, 201, ownerRes.body);
    const owner = ownerRes.json().user as { id: string };
    const ownerCookie = cookieHeader(ownerRes, 'dc_user_sid');
    createdUserIds.push(owner.id);

    const mateRes = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `req032-mate-${suffix}@dofwd.local`,
        password: pass,
        displayName: '陈mate',
      },
    });
    assert.equal(mateRes.statusCode, 201, mateRes.body);
    const mate = mateRes.json().user as { id: string };
    const mateCookie = cookieHeader(mateRes, 'dc_user_sid');
    createdUserIds.push(mate.id);

    // 2. Create enterprise & invite second member via share link
    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerCookie },
      payload: { name: `REQ032-${suffix}`, slug: `req032-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    const enterpriseId = entRes.json().enterprise.id as string;
    createdEnterpriseIds.push(enterpriseId);

    const inv = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/invitations`,
      headers: { cookie: ownerCookie },
      payload: { kind: 'share_link', presetLabel: '成员', permissions: [], expiresInDays: 3, maxUses: 1 },
    });
    assert.equal(inv.statusCode, 201, inv.body);
    const token = String(inv.json().invitePath).split('/').pop()!;
    const acc = await app.inject({
      method: 'POST',
      url: `/api/invitations/${token}/accept`,
      headers: { cookie: mateCookie },
    });
    assert.equal(acc.statusCode, 200, acc.body);

    const roomsRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${enterpriseId}/chat/rooms`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(roomsRes.statusCode, 200);
    const hqRoomId = roomsRes.json().channels[0].id as string;

    // 3. Seed 25 messages (including identical timestamps to verify composite cursor tie-breaking)
    const baseTime = Date.now() - 120_000;
    const seededIds: string[] = [];
    const rows = Array.from({ length: 25 }, (_, i) => {
      const id = randomUUID();
      seededIds.push(id);
      const ts = new Date(baseTime + Math.floor(i / 2) * 1000);
      return {
        id,
        enterpriseId,
        roomId: hqRoomId,
        senderType: 'human',
        senderUserId: owner.id,
        content: `分页测试消息 #${i + 1}`,
        mentionsJson: [],
        createdAt: ts,
      };
    });
    await db.insert(chatMessages).values(rows);

    const collected = new Set<string>();
    let before: string | null = null;
    let beforeId: string | null = null;
    let pages = 0;
    let newestLoaded: { id: string; createdAt: string } | null = null;

    while (pages < 10) {
      pages += 1;
      const qs = new URLSearchParams({ limit: '10' });
      if (before && beforeId) {
        qs.set('before', before);
        qs.set('beforeId', beforeId);
      }
      const pageRes = await app.inject({
        method: 'GET',
        url: `/api/enterprises/${enterpriseId}/chat/rooms/${hqRoomId}/messages?${qs.toString()}`,
        headers: { cookie: ownerCookie },
      });
      assert.equal(pageRes.statusCode, 200, pageRes.body);
      const body = pageRes.json() as {
        messages: Array<{ id: string; createdAt: string }>;
        hasMore: boolean;
        nextCursor: { beforeCreatedAt: string; beforeId: string } | null;
      };
      if (!newestLoaded && body.messages.length > 0) {
        newestLoaded = body.messages[body.messages.length - 1]!;
      }
      for (const m of body.messages) {
        assert.equal(collected.has(m.id), false, `Duplicate message id across pages: ${m.id}`);
        collected.add(m.id);
      }
      if (!body.hasMore) break;
      assert.ok(body.nextCursor?.beforeCreatedAt && body.nextCursor?.beforeId);
      before = body.nextCursor.beforeCreatedAt;
      beforeId = body.nextCursor.beforeId;
    }

    for (const id of seededIds) {
      assert.equal(collected.has(id), true, `Missing seeded message id across pagination: ${id}`);
    }
    assert.ok(newestLoaded);

    // 4. Group /new, /compact, /remember commands + incremental `after` sync
    const newRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/chat/rooms/${hqRoomId}/messages`,
      headers: { cookie: ownerCookie },
      payload: { content: '/new Q1 冷启动战役', syncAi: true },
    });
    assert.equal(newRes.statusCode, 201, newRes.body);
    const newBody = newRes.json();
    assert.equal(newBody.aiTriggered, true);
    assert.equal(newBody.aiMessages[0].cardType, 'topic_divider');
    assert.match(newBody.aiMessages[0].content, /Q1 冷启动战役/);

    await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/chat/rooms/${hqRoomId}/messages`,
      headers: { cookie: ownerCookie },
      payload: { content: '我们把预算控制在 200 元以内。' },
    });
    await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/chat/rooms/${hqRoomId}/messages`,
      headers: { cookie: mateCookie },
      payload: { content: '同意，优先做小红书与知乎有机分发。' },
    });
    const compactRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/chat/rooms/${hqRoomId}/messages`,
      headers: { cookie: ownerCookie },
      payload: { content: '/compact', syncAi: true },
    });
    assert.equal(compactRes.statusCode, 201, compactRes.body);
    const compactBody = compactRes.json();
    assert.equal(compactBody.aiMessages[0].cardType, 'context_compact');
    assert.ok(compactBody.aiMessages[0].cardPayload.summary);
    assert.ok(compactBody.aiMessages[0].cardPayload.coveredCount >= 2);

    const rememberRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/chat/rooms/${hqRoomId}/messages`,
      headers: { cookie: ownerCookie },
      payload: { content: '/remember 小红书标题禁止出现极限词', syncAi: true },
    });
    assert.equal(rememberRes.statusCode, 201, rememberRes.body);
    assert.match(rememberRes.json().aiMessages[0].content, /经验候选/);

    const memRows = await db
      .select()
      .from(experienceMemories)
      .where(eq(experienceMemories.enterpriseId, enterpriseId));
    assert.equal(memRows.length, 1);
    assert.equal(memRows[0]!.status, 'candidate');

    // Incremental `after` sync returns only messages after `newestLoaded`
    const incRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${enterpriseId}/chat/rooms/${hqRoomId}/messages?after=${encodeURIComponent(newestLoaded.createdAt)}&afterId=${newestLoaded.id}&limit=100`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(incRes.statusCode, 200);
    const incMsgs = incRes.json().messages as Array<{ cardType: string | null }>;
    assert.ok(incMsgs.some((m) => m.cardType === 'topic_divider'));
    assert.ok(incMsgs.some((m) => m.cardType === 'context_compact'));

    // 5. dm_human strictly ignores /new & /compact
    const dmHumanRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/chat/rooms`,
      headers: { cookie: ownerCookie },
      payload: { kind: 'dm_human', targetUserId: mate.id },
    });
    assert.equal(dmHumanRes.statusCode, 201, dmHumanRes.body);
    const dmHumanId = dmHumanRes.json().room.id as string;

    const dmHumanNew = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/chat/rooms/${dmHumanId}/messages`,
      headers: { cookie: ownerCookie },
      payload: { content: '/new', syncAi: true },
    });
    assert.equal(dmHumanNew.statusCode, 201);
    assert.equal(dmHumanNew.json().aiTriggered, false);

    // 6. DSH session chain archiving & cross-member isolation
    const dmAiRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/chat/rooms`,
      headers: { cookie: ownerCookie },
      payload: { kind: 'dm_ai', dmAiRoleKey: 'role_a07' },
    });
    assert.equal(dmAiRes.statusCode, 201, dmAiRes.body);
    const dmAiId = dmAiRes.json().room.id as string;

    const sid1 = `sess-1-${suffix}`;
    const bind1 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/dsh/sessions/bind`,
      headers: { cookie: ownerCookie },
      payload: { roomId: dmAiId, roleKey: 'role_a07', dshSessionId: sid1 },
    });
    assert.equal(bind1.statusCode, 201, bind1.body);
    assert.equal(bind1.json().binding.status, 'active');
    assert.equal(bind1.json().binding.sequenceNo, 1);

    // Member B cannot rotate member A's dm_ai topic -> 403!
    const hijackRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/dsh/sessions/new-topic`,
      headers: { cookie: mateCookie },
      payload: { roomId: dmAiId, roleKey: 'role_a07', dshSessionId: `hijack-${suffix}` },
    });
    assert.equal(hijackRes.statusCode, 403, hijackRes.body);

    const sid2 = `sess-2-${suffix}`;
    const rotateRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/dsh/sessions/new-topic`,
      headers: { cookie: ownerCookie },
      payload: {
        roomId: dmAiId,
        roleKey: 'role_a07',
        dshSessionId: sid2,
        topicLabel: '第二话题',
      },
    });
    assert.equal(rotateRes.statusCode, 201, rotateRes.body);
    assert.equal(rotateRes.json().binding.status, 'active');
    assert.equal(rotateRes.json().binding.sequenceNo, 2);
    assert.deepEqual(rotateRes.json().archivedSessionIds, [sid1]);

    const listRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${enterpriseId}/dsh/sessions`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(listRes.statusCode, 200);
    const sessions = listRes.json().sessions as Array<{
      dshSessionId: string;
      status: string;
      sequenceNo: number;
      archivedAt: string | null;
    }>;
    assert.equal(sessions.length, 2);
    assert.equal(sessions[0]!.dshSessionId, sid2);
    assert.equal(sessions[0]!.status, 'active');
    assert.equal(sessions[1]!.dshSessionId, sid1);
    assert.equal(sessions[1]!.status, 'archived');
    assert.ok(sessions[1]!.archivedAt);

    // Partial unique index check: inserting a second active row must fail
    await assert.rejects(() =>
      db.insert(dshChatSessionBindings).values({
        enterpriseId,
        roomId: dmAiId,
        roomKind: 'dm_ai',
        roleKey: 'role_a07',
        ownerUserId: owner.id,
        dshSessionId: `dup-active-${suffix}`,
        status: 'active',
        sequenceNo: 3,
      }),
    );

    // Member B must NOT see member A's dm_ai bindings
    const mateList = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${enterpriseId}/dsh/sessions`,
      headers: { cookie: mateCookie },
    });
    assert.equal(mateList.statusCode, 200);
    assert.equal(mateList.json().sessions.length, 0);
  } finally {
    await app.close();
    if (createdEnterpriseIds.length > 0) {
      await db.delete(enterprises).where(inArray(enterprises.id, createdEnterpriseIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await redis.close();
    await dbHandle.close();
  }
});
