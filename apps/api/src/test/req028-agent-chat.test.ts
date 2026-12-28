import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  auditLogs,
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
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `expected cookie ${name} to be set`);
  return String(matched).split(';')[0]!;
}

test('REQ-028 integration: 3 default channels, anti-interrupt @mention/slash orchestration, 1v1 AI/human DMs, bi-directional task queue, Plan A review card, private workspace save, SSE live sync & 403 isolation', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  await runMigrations(config.databaseUrl); // migration 0020 idempotency check

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req028-test`,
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
  const gwPort = (gateway.address() as AddressInfo).port;

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl: `http://127.0.0.1:${gwPort}`,
    registrationMode: 'open',
  });

  await app.listen({ host: '127.0.0.1', port: 0 });
  const apiBase = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

  const suffix = randomUUID().slice(0, 8);
  const pass = 'StrongPass123!';
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  let sseAbort: AbortController | null = null;
  let readLoop: Promise<void> | null = null;

  try {
    async function register(label: string, name: string) {
      const reg = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { email: `req028-${label}-${suffix}@test.local`, displayName: name, password: pass },
      });
      assert.equal(reg.statusCode, 201, reg.body);
      const userId = reg.json().user.id as string;
      const cookie = cookieHeader(reg, 'dc_user_sid');
      createdUserIds.push(userId);
      return { userId, cookie, name };
    }

    async function inviteAccept(entId: string, ownerCookie: string, userCookie: string, permissions: string[]) {
      const inv = await app.inject({
        method: 'POST',
        url: `/api/enterprises/${entId}/invitations`,
        headers: { cookie: ownerCookie },
        payload: {
          kind: 'share_link',
          presetLabel: '成员',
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

    const owner = await register('owner', `负责人_${suffix}`);
    const alice = await register('alice', `林晓_${suffix}`);
    const bob = await register('bob', `周明_${suffix}`);
    const outsider = await register('outsider', `外部_${suffix}`);

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: owner.cookie },
      payload: {
        name: `REQ028 协作公司-${suffix}`,
        slug: `req028-${suffix}`,
        template: 'robot-marketing',
        autoActivateTeam: true,
        productPreset: 'airumo',
      },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    const entBRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: outsider.cookie },
      payload: { name: `隔离公司B-${suffix}`, slug: `req028-b-${suffix}`, template: 'robot-marketing' },
    });
    const entBId = entBRes.json().enterprise.id as string;
    createdEntIds.push(entBId);

    await inviteAccept(entId, owner.cookie, alice.cookie, ['campaign:create', 'analytics:view']);
    await inviteAccept(entId, owner.cookie, bob.cookie, ['campaign:review', 'analytics:view']);

    // Enable dual review for Plan A recusal check
    await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/settings/dual-review`,
      headers: { cookie: owner.cookie },
      payload: { enabled: true },
    });

    // Configure company synthetic_mock model pool (chat)
    const chatProv = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/models/providers`,
      headers: { cookie: owner.cookie },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'chat',
        name: '公司主对话模拟',
        defaultModel: 'mock-robot-v1',
        enabled: true,
        isDefault: true,
      },
    });
    assert.equal(chatProv.statusCode, 201, chatProv.body);
    const chatProvId = chatProv.json().provider.id as string;

    // 1. Default 3 channels are provisioned idempotently
    const roomsRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/chat/rooms`,
      headers: { cookie: alice.cookie },
    });
    assert.equal(roomsRes.statusCode, 200, roomsRes.body);
    const slugs = (roomsRes.json().channels as Array<{ slug: string }>).map((c) => c.slug);
    assert.deepEqual(slugs, ['marketing-hq', 'content-studio', 'analytics-review']);
    const hqId = roomsRes.json().channels[0].id as string;

    // 2. Real SSE stream subscription by Alice
    sseAbort = new AbortController();
    const sseRes = await fetch(`${apiBase}/api/enterprises/${entId}/chat/stream`, {
      headers: { cookie: alice.cookie },
      signal: sseAbort.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    const receivedChunks: string[] = [];
    readLoop = (async () => {
      let sseAbort: AbortController | null = null;
  let readLoop: Promise<void> | null = null;

  try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          receivedChunks.push(decoder.decode(value, { stream: true }));
        }
      } catch {
        // aborted at end
      }
    })();

    // Give SSE connection a moment to register subscriber
    await new Promise((r) => setTimeout(r, 150));

    // 3. Anti-interrupt: plain group chat message triggers 0 AI replies and 0 model_requests
    const plainRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${hqId}/messages`,
      headers: { cookie: owner.cookie },
      payload: { content: '大家今天下午三点对一下渠道排期。', syncAi: true },
    });
    assert.equal(plainRes.statusCode, 201, plainRes.body);
    assert.equal(plainRes.json().aiTriggered, false);
    const reqsAfterPlain = await dbHandle.db
      .select()
      .from(modelRequests)
      .where(eq(modelRequests.enterpriseId, entId));
    assert.equal(reqsAfterPlain.length, 0, 'plain group message must NOT call model gateway');

    // 4. Explicit @AI mention invokes packages/agent-runtime + company model pool and logs billing to entId
    const mentionRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${hqId}/messages`,
      headers: { cookie: alice.cookie },
      payload: { content: '@产品定位参谋 请给我两个核心卖点切入角度', syncAi: true },
    });
    assert.equal(mentionRes.statusCode, 201, mentionRes.body);
    assert.equal(mentionRes.json().aiTriggered, true);
    assert.equal(mentionRes.json().aiMessages.length, 1);
    assert.equal(mentionRes.json().aiMessages[0].senderRoleKey, 'role_a07');

    const reqsAfterMention = await dbHandle.db
      .select()
      .from(modelRequests)
      .where(eq(modelRequests.enterpriseId, entId));
    assert.equal(
      reqsAfterMention.length,
      1,
      `expected 1 model request, got 0. aiReply=${JSON.stringify(mentionRes.json().aiMessages[0])}`,
    );
    assert.equal(reqsAfterMention[0]!.providerId, chatProvId);

    // 5. 1v1 AI DM directly responds via agent-runtime
    const aiDmRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms`,
      headers: { cookie: alice.cookie },
      payload: { kind: 'dm_ai', dmAiRoleKey: 'role_a04' },
    });
    assert.equal(aiDmRes.statusCode, 201, aiDmRes.body);
    const aiDmId = aiDmRes.json().room.id as string;

    const aiDmMsg = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${aiDmId}/messages`,
      headers: { cookie: alice.cookie },
      payload: { content: '帮我想 3 个小红书爆款开头', syncAi: true },
    });
    assert.equal(aiDmMsg.statusCode, 201, aiDmMsg.body);
    assert.equal(aiDmMsg.json().aiTriggered, true);
    assert.equal(aiDmMsg.json().aiMessages[0].senderRoleKey, 'role_a04');

    // 6. 1v1 Human DM NEVER triggers AI
    const hDmRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms`,
      headers: { cookie: owner.cookie },
      payload: { kind: 'dm_human', targetUserId: bob.userId },
    });
    assert.equal(hDmRes.statusCode, 201, hDmRes.body);
    const hDmId = hDmRes.json().room.id as string;
    const hDmMsg = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${hDmId}/messages`,
      headers: { cookie: owner.cookie },
      payload: { content: '@产品定位参谋 这是我和周明的私聊不该触发 AI', syncAi: true },
    });
    assert.equal(hDmMsg.statusCode, 201, hDmMsg.body);
    assert.equal(hDmMsg.json().aiTriggered, false);

    // 7. Bi-directional Task Queue:
    //    (a) Owner assigns task to Alice -> Alice sees in assignedToMe, Owner sees in assignedByMe
    const taskRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/tasks`,
      headers: { cookie: owner.cookie },
      payload: {
        title: '整理小红书竞品标题库',
        description: '收集 10 条高赞笔记标题',
        priority: 'high',
        assigneeType: 'human',
        assigneeUserId: alice.userId,
        roomId: hqId,
      },
    });
    assert.equal(taskRes.statusCode, 201, taskRes.body);
    const humanTaskId = taskRes.json().task.id as string;
    assert.equal(taskRes.json().message.cardType, 'task_assignment');

    const aliceQueue = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/chat/my-tasks`,
      headers: { cookie: alice.cookie },
    });
    assert.equal(aliceQueue.statusCode, 200);
    assert.ok(aliceQueue.json().assignedToMe.tasks.some((t: { id: string }) => t.id === humanTaskId));

    const ownerQueue = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/chat/my-tasks`,
      headers: { cookie: owner.cookie },
    });
    assert.ok(ownerQueue.json().assignedByMe.tasks.some((t: { id: string }) => t.id === humanTaskId));

    // Third-party Bob cannot mutate Owner->Alice task (403)
    const bobMutate = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/chat/tasks/${humanTaskId}`,
      headers: { cookie: bob.cookie },
      payload: { status: 'done' },
    });
    assert.equal(bobMutate.statusCode, 403);

    // Alice marks done -> card & both queues update
    const aliceDone = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/chat/tasks/${humanTaskId}`,
      headers: { cookie: alice.cookie },
      payload: { status: 'done' },
    });
    assert.equal(aliceDone.statusCode, 200, aliceDone.body);
    assert.equal(aliceDone.json().task.status, 'done');
    assert.equal(aliceDone.json().message.cardPayload.status, 'done');

    //    (b) Alice assigns task to AI employee -> executes via agent-runtime, completes & appears in assignedByMe
    const aiTaskRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/tasks`,
      headers: { cookie: alice.cookie },
      payload: {
        title: '提炼本周主打卖点文案',
        assigneeType: 'ai_role',
        assigneeRoleKey: 'role_a07',
        roomId: hqId,
        syncAi: true,
      },
    });
    assert.equal(aiTaskRes.statusCode, 201, aiTaskRes.body);
    assert.equal(aiTaskRes.json().task.status, 'done');
    assert.ok(aiTaskRes.json().task.resultSummary);

    const aliceQueue2 = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/chat/my-tasks`,
      headers: { cookie: alice.cookie },
    });
    assert.ok(
      aliceQueue2.json().assignedByMe.tasks.some(
        (t: { id: string; assigneeType: string; status: string }) =>
          t.id === aiTaskRes.json().task.id && t.assigneeType === 'ai_role' && t.status === 'done',
      ),
    );

    // 8. Campaign assigned_by_me + Plan A review card + dual-review self-approval 409 + save_to_workspace private
    const ctrlRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/control`,
      headers: { cookie: owner.cookie },
    });
    const projectCode = ctrlRes.json().projects[0].code as string;

    const campRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: owner.cookie },
      payload: {
        projectCode,
        slug: `req028-camp-${suffix}`,
        title: '审校卡验收活动',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        targetAudience: '职场效率人群',
        brief: '验证聊天审校卡与私有空间一键沉淀',
        assigneeUserId: alice.userId,
        reviewerUserId: bob.userId,
        budgetUnits: 1,
      },
    });
    assert.equal(campRes.statusCode, 201, campRes.body);
    const campId = campRes.json().campaign.id as string;

    // Campaign assigned_by_me scope returns owner-delegated campaign
    const delegatedList = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/campaigns?scope=assigned_by_me`,
      headers: { cookie: owner.cookie },
    });
    assert.equal(delegatedList.statusCode, 200);
    assert.ok(delegatedList.json().campaigns.some((c: { id: string }) => c.id === campId));

    // Post /review card in HQ
    const revCmd = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${hqId}/messages`,
      headers: { cookie: alice.cookie },
      payload: { content: '/review', linkedCampaignId: campId, syncAi: true },
    });
    assert.equal(revCmd.statusCode, 201, revCmd.body);
    const revCardMsgId = revCmd.json().aiMessages[0].id as string;
    assert.equal(revCmd.json().aiMessages[0].cardType, 'review_request');

    // Generate copy so campaign can be reviewed in_review
    await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/generate`,
      headers: { cookie: owner.cookie },
      payload: { providerId: chatProvId, asyncQueue: false },
    });

    // Save draft/review card to Alice's private workspace
    const saveCard = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/messages/${revCardMsgId}/card-action`,
      headers: { cookie: alice.cookie },
      payload: { action: 'save_to_workspace' },
    });
    assert.equal(saveCard.statusCode, 200, saveCard.body);
    assert.equal(saveCard.json().workspaceItem.visibility, 'private');

    // Designated reviewer Bob approves via review_request card
    const bobApprove = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/messages/${revCardMsgId}/card-action`,
      headers: { cookie: bob.cookie },
      payload: { action: 'review_approve', rationale: '聊天审校通过，可放行发布' },
    });
    assert.equal(bobApprove.statusCode, 200, bobApprove.body);
    assert.equal(bobApprove.json().message.cardPayload.verdict, 'approved');

    // Owner tries to self-approve a campaign created by Owner when dual review is enabled -> 409 RECUSAL_CONFLICT
    const camp2Res = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: owner.cookie },
      payload: {
        projectCode,
        slug: `req028-self-${suffix}`,
        title: '双人复核防自审活动',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        targetAudience: '职场效率人群',
        brief: '验证防自审拦截',
        budgetUnits: 1,
      },
    });
    const camp2Id = camp2Res.json().campaign.id as string;
    await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${camp2Id}/generate`,
      headers: { cookie: owner.cookie },
      payload: { providerId: chatProvId, asyncQueue: false },
    });
    const revCmd2 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${hqId}/messages`,
      headers: { cookie: owner.cookie },
      payload: { content: '/review', linkedCampaignId: camp2Id, syncAi: true },
    });
    const revCard2Id = revCmd2.json().aiMessages[0].id as string;
    const selfApprove = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/messages/${revCard2Id}/card-action`,
      headers: { cookie: owner.cookie },
      payload: { action: 'review_approve', rationale: '自审尝试' },
    });
    assert.equal(selfApprove.statusCode, 409, selfApprove.body);

    // 8b. Workspace <-> Agent Chat bidirectional integration & dual-privacy AI auto-read guard
    const privDraftRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/workspaces/items`,
      headers: { cookie: alice.cookie },
      payload: {
        ownerType: 'human',
        itemType: 'copy_draft',
        title: 'Alice 私有爆款草稿',
        summary: '仅供 Alice 和内容创作专家私聊参考',
        content: '秘密卖点：三秒生成周报框架。',
        tags: ['secret'],
      },
    });
    assert.equal(privDraftRes.statusCode, 201, privDraftRes.body);
    const privDraftId = privDraftRes.json().item.id as string;

    // Share Alice's draft ONLY with AI role_a04 (not Bob)
    const shareAiOnly = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entId}/workspaces/items/${privDraftId}/sharing`,
      headers: { cookie: alice.cookie },
      payload: { visibility: 'shared', targetUserIds: [], targetRoleKeys: ['role_a04'] },
    });
    assert.equal(shareAiOnly.statusCode, 200, shareAiOnly.body);

    // Alice 1v1 DM with role_a04 -> MUST auto-reference privDraftId
    const aliceDmContent = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms`,
      headers: { cookie: alice.cookie },
      payload: { kind: 'dm_ai', dmAiRoleKey: 'role_a04' },
    });
    const aliceDmContentId = aliceDmContent.json().room.id as string;
    const aliceAsk = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${aliceDmContentId}/messages`,
      headers: { cookie: alice.cookie },
      payload: { content: '帮我润色刚才那份草稿', syncAi: true },
    });
    assert.equal(aliceAsk.statusCode, 201, aliceAsk.body);
    const aliceRefs = (aliceAsk.json().aiMessages[0].cardPayload?.referencedWorkspaceItems ?? []) as Array<{ id: string; source: string }>;
    assert.ok(aliceRefs.some((r) => r.id === privDraftId && r.source === 'auto'), 'Alice 1v1 DM must auto-reference her own AI-shared draft');

    // Bob 1v1 DM with role_a04 -> MUST NOT leak Alice's private draft!
    const bobDmContent = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms`,
      headers: { cookie: bob.cookie },
      payload: { kind: 'dm_ai', dmAiRoleKey: 'role_a04' },
    });
    const bobDmContentId = bobDmContent.json().room.id as string;
    const bobAsk = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${bobDmContentId}/messages`,
      headers: { cookie: bob.cookie },
      payload: { content: '最近有什么秘密卖点草稿吗', syncAi: true },
    });
    assert.equal(bobAsk.statusCode, 201, bobAsk.body);
    const bobRefs = (bobAsk.json().aiMessages[0].cardPayload?.referencedWorkspaceItems ?? []) as Array<{ id: string }>;
    assert.equal(bobRefs.some((r) => r.id === privDraftId), false, 'Bob 1v1 DM must NEVER leak Alice private draft');

    // Group chat @内容创作专家 -> MUST NOT auto-inject Alice's shared/non-public draft!
    const groupMentionBefore = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${hqId}/messages`,
      headers: { cookie: alice.cookie },
      payload: { content: '@内容创作专家 帮我看下卖点', syncAi: true },
    });
    assert.equal(groupMentionBefore.statusCode, 201, groupMentionBefore.body);
    const groupRefsBefore = (groupMentionBefore.json().aiMessages[0].cardPayload?.referencedWorkspaceItems ?? []) as Array<{ id: string }>;
    assert.equal(groupRefsBefore.some((r) => r.id === privDraftId), false, 'Group chat must NEVER auto-inject non-public draft');

    // Bob cannot send Alice's private draft to chat -> 403
    const bobSendForbidden = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/workspaces/items/${privDraftId}/send-to-chat`,
      headers: { cookie: bob.cookie },
      payload: { roomId: hqId, note: '尝试越权分享' },
    });
    assert.equal(bobSendForbidden.statusCode, 403, bobSendForbidden.body);

    // Promote to L3 knowledge: Bob lacks product:edit -> 403; Owner has product:edit -> 201
    const bobPromoteForbidden = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/workspaces/items/${privDraftId}/promote-knowledge`,
      headers: { cookie: bob.cookie },
      payload: { category: 'channel_rule', roleKeys: ['role_a04'] },
    });
    assert.equal(bobPromoteForbidden.statusCode, 403, bobPromoteForbidden.body);

    const ownerPromote = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/workspaces/items/${privDraftId}/promote-knowledge`,
      headers: { cookie: owner.cookie },
      payload: { category: 'channel_rule', roleKeys: ['role_a04'] },
    });
    assert.equal(ownerPromote.statusCode, 201, ownerPromote.body);
    assert.equal(ownerPromote.json().doc.category, 'channel_rule');

    // Switch item to enterprise public + opt-in role_a04 -> Group chat auto-reads it!
    const pubOptIn = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entId}/workspaces/items/${privDraftId}/sharing`,
      headers: { cookie: alice.cookie },
      payload: { visibility: 'enterprise', targetRoleKeys: ['role_a04'] },
    });
    assert.equal(pubOptIn.statusCode, 200, pubOptIn.body);

    const groupMentionAfter = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${hqId}/messages`,
      headers: { cookie: bob.cookie },
      payload: { content: '@内容创作专家 参考公开卖点写一段开场', syncAi: true },
    });
    assert.equal(groupMentionAfter.statusCode, 201, groupMentionAfter.body);
    const groupAfterAiMsg = groupMentionAfter.json().aiMessages[0];
    const groupRefsAfter = (groupAfterAiMsg.cardPayload?.referencedWorkspaceItems ?? []) as Array<{ id: string; source: string }>;
    assert.ok(groupRefsAfter.some((r) => r.id === privDraftId && r.source === 'auto'), 'Group chat must auto-read opted-in enterprise item');
    assert.equal(groupAfterAiMsg.cardPayload?.executionTrace?.runtimeEngine, 'deepseek-harness', 'AI reply must include DeepSeek Harness executionTrace');
    assert.ok(Array.isArray(groupAfterAiMsg.cardPayload?.executionTrace?.skills), 'executionTrace must include skills array');

    // Thinking trace check on reasoning-oriented prompt / role_a07
    const thinkCheck = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${hqId}/messages`,
      headers: { cookie: alice.cookie },
      payload: { content: '@产品定位参谋 思考并总结产品核心定位', syncAi: true },
    });
    assert.equal(thinkCheck.statusCode, 201, thinkCheck.body);
    const thinkMsg = thinkCheck.json().aiMessages[0];
    assert.ok(thinkMsg.cardPayload?.thinking?.text, 'Reasoning AI reply must carry collapsible thinking trace');
    assert.ok(thinkMsg.cardPayload?.executionTrace?.skills?.length > 0, 'Positioning role must expose active skills');

    // /一键三步出稿 must attach 3-step subagents collaboration trace
    const draftCmd = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${hqId}/messages`,
      headers: { cookie: owner.cookie },
      payload: { content: '/一键三步出稿 三步协作卡片验证', syncAi: true },
    });
    assert.equal(draftCmd.statusCode, 201, draftCmd.body);
    const draftAiMsg = draftCmd.json().aiMessages[0];
    assert.equal(draftAiMsg.cardType, 'campaign_draft', `Expected campaign_draft, got content: ${draftAiMsg.content}`);
    assert.equal(draftAiMsg.cardPayload?.subagents?.length, 3, 'Pipeline draft card must include 3 subagent steps');

    // Send workspace item card to chat & trigger AI
    const sendCardRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/workspaces/items/${privDraftId}/send-to-chat`,
      headers: { cookie: alice.cookie },
      payload: { targetAiRoleKey: 'role_a04', note: '帮我扩写成 3 个开头', triggerAi: true, syncAi: true },
    });
    assert.equal(sendCardRes.statusCode, 201, sendCardRes.body);
    assert.equal(sendCardRes.json().message.cardType, 'workspace_item');
    assert.equal(sendCardRes.json().message.cardPayload.itemId, privDraftId);
    assert.ok(sendCardRes.json().aiMessages.length >= 1, 'send-to-chat with triggerAi must reply');

    // Save plain AI reply directly to AI role archive (defaults to private)
    const aiReplyMsgId = aliceAsk.json().aiMessages[0].id as string;
    const saveAiArchive = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/messages/${aiReplyMsgId}/card-action`,
      headers: { cookie: alice.cookie },
      payload: { action: 'save_to_workspace', targetOwnerType: 'ai_role', targetRoleKey: 'role_a04' },
    });
    assert.equal(saveAiArchive.statusCode, 200, saveAiArchive.body);
    assert.equal(saveAiArchive.json().workspaceItem.ownerType, 'ai_role');
    assert.equal(saveAiArchive.json().workspaceItem.ownerRoleKey, 'role_a04');
    assert.equal(saveAiArchive.json().workspaceItem.visibility, 'private');

    // 8b. Direct chat attachments (image + markdown) + Vision AI + cross-DM 403 + save_attachment_to_workspace
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const uploadImg = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${aiDmId}/attachments`,
      headers: {
        cookie: alice.cookie,
        'content-type': 'application/octet-stream',
        'x-file-name': encodeURIComponent('ui-shot.png'),
        'x-file-mime': 'image/png',
      },
      payload: tinyPng,
    });
    assert.equal(uploadImg.statusCode, 201, uploadImg.body);
    const imgAtt = uploadImg.json().attachment as { fileId: string; url: string; kind: string };
    assert.equal(imgAtt.kind, 'image');

    const uploadMd = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${aiDmId}/attachments`,
      headers: {
        cookie: alice.cookie,
        'content-type': 'application/octet-stream',
        'x-file-name': encodeURIComponent('brief-notes.md'),
        'x-file-mime': 'text/markdown',
      },
      payload: Buffer.from('# 补充说明\n目标群体为独立开发者与产品团队。', 'utf8'),
    });
    assert.equal(uploadMd.statusCode, 201, uploadMd.body);
    const mdAtt = uploadMd.json().attachment as { fileId: string; url: string; kind: string };
    assert.equal(mdAtt.kind, 'file');

    // Cross-user DM attachment read MUST return 403
    const bobReadAliceImg = await app.inject({
      method: 'GET',
      url: imgAtt.url,
      headers: { cookie: bob.cookie },
    });
    assert.equal(bobReadAliceImg.statusCode, 403, 'Bob must not access Alice private AI DM attachment');

    // Alice downloads her own attachment cleanly
    const aliceReadImg = await app.inject({
      method: 'GET',
      url: imgAtt.url,
      headers: { cookie: alice.cookie },
    });
    assert.equal(aliceReadImg.statusCode, 200);
    assert.equal(aliceReadImg.headers['content-type'], 'image/png');

    // Send message with image + markdown attachment to AI DM -> Vision synthetic_mock sees the image!
    const sendAttMsg = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${aiDmId}/messages`,
      headers: { cookie: alice.cookie },
      payload: {
        content: '请查看这张截图和补充文档',
        attachmentFileIds: [imgAtt.fileId, mdAtt.fileId],
        syncAi: true,
      },
    });
    assert.equal(sendAttMsg.statusCode, 201, sendAttMsg.body);
    assert.equal(sendAttMsg.json().message.cardPayload.attachments.length, 2);
    const visionReply = sendAttMsg.json().aiMessages[0];
    assert.ok(
      String(visionReply.content).includes('已查看 1 张附件图片'),
      `Expected vision mock to acknowledge image, got: ${visionReply.content}`,
    );

    // Save chat attachment to private workspace
    const saveAttRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/messages/${sendAttMsg.json().message.id}/card-action`,
      headers: { cookie: alice.cookie },
      payload: { action: 'save_attachment_to_workspace', attachmentFileId: imgAtt.fileId },
    });
    assert.equal(saveAttRes.statusCode, 200, saveAttRes.body);
    assert.equal(saveAttRes.json().workspaceItem.visibility, 'private');
    assert.equal(saveAttRes.json().workspaceItem.files.length, 1);

    // 8c. Configure company synthetic_mock audio & video models -> test /生成语音 & /生成视频
    const addAudioModel = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/models/providers`,
      headers: { cookie: owner.cookie },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'audio',
        name: '模拟语音',
        defaultModel: 'mock-audio-v1',
        enabled: true,
        isAudioDefault: true,
      },
    });
    assert.equal(addAudioModel.statusCode, 201, addAudioModel.body);

    const addVideoModel = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/models/providers`,
      headers: { cookie: owner.cookie },
      payload: {
        vendor: 'synthetic_mock',
        purposeScope: 'video',
        name: '模拟视频',
        defaultModel: 'mock-video-v1',
        enabled: true,
        isVideoDefault: true,
      },
    });
    assert.equal(addVideoModel.statusCode, 201, addVideoModel.body);

    const audioCmd = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${hqId}/messages`,
      headers: { cookie: owner.cookie },
      payload: { content: '/生成语音 欢迎体验企业协作工作台', syncAi: true },
    });
    assert.equal(audioCmd.statusCode, 201, audioCmd.body);
    const audioMsg = audioCmd.json().aiMessages[0];
    assert.equal(audioMsg.cardType, 'media_asset', audioMsg.content);
    assert.equal(audioMsg.cardPayload.mediaKind, 'audio');
    const audioDl = await app.inject({
      method: 'GET',
      url: String(audioMsg.cardPayload.url),
      headers: { cookie: owner.cookie },
    });
    assert.equal(audioDl.statusCode, 200);
    assert.equal(audioDl.headers['content-type'], 'audio/wav');
    assert.equal(audioDl.rawPayload.subarray(0, 4).toString('ascii'), 'RIFF');

    const videoCmd = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${hqId}/messages`,
      headers: { cookie: owner.cookie },
      payload: { content: '/生成视频 产品开场演示短片', syncAi: true },
    });
    assert.equal(videoCmd.statusCode, 201, videoCmd.body);
    const videoMsg = videoCmd.json().aiMessages[0];
    assert.equal(videoMsg.cardType, 'media_asset', videoMsg.content);
    assert.equal(videoMsg.cardPayload.mediaKind, 'video');
    const videoDl = await app.inject({
      method: 'GET',
      url: String(videoMsg.cardPayload.url),
      headers: { cookie: owner.cookie },
    });
    assert.equal(videoDl.statusCode, 200);
    assert.equal(videoDl.headers['content-type'], 'video/mp4');
    assert.equal(videoDl.rawPayload.subarray(4, 8).toString('ascii'), 'ftyp');

    // Save media_asset card to private workspace (copies video file)
    const saveVideoCard = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/messages/${videoMsg.id}/card-action`,
      headers: { cookie: owner.cookie },
      payload: { action: 'save_to_workspace', targetOwnerType: 'human' },
    });
    assert.equal(saveVideoCard.statusCode, 200, saveVideoCard.body);
    assert.equal(saveVideoCard.json().workspaceItem.files.length, 1);

    // 9. Cross-enterprise 403 isolation
    const crossChecks = await Promise.all([
      app.inject({ method: 'GET', url: `/api/enterprises/${entId}/chat/rooms`, headers: { cookie: outsider.cookie } }),
      app.inject({ method: 'GET', url: `/api/enterprises/${entId}/chat/rooms/${hqId}/messages`, headers: { cookie: outsider.cookie } }),
      app.inject({ method: 'GET', url: `/api/enterprises/${entId}/chat/my-tasks`, headers: { cookie: outsider.cookie } }),
      fetch(`${apiBase}/api/enterprises/${entId}/chat/stream`, { headers: { cookie: outsider.cookie } }),
    ]);
    for (const res of crossChecks) {
      const code = 'statusCode' in res ? res.statusCode : res.status;
      assert.equal(code, 403, `expected 403 cross-enterprise isolation, got ${code}`);
    }

    // 10. Verify SSE received live events
    await new Promise((r) => setTimeout(r, 200));
    const sseText = receivedChunks.join('');
    assert.ok(sseText.includes('event: ready'), 'SSE must send ready frame');
    assert.ok(sseText.includes('event: message.created'), 'SSE must push message.created');
    assert.ok(sseText.includes('event: message.stream.start'), 'SSE must push message.stream.start');
    assert.ok(sseText.includes('event: message.stream.delta'), 'SSE must push message.stream.delta');
    assert.ok(sseText.includes('event: message.stream.end'), 'SSE must push message.stream.end');
    assert.ok(sseText.includes('event: ai.thinking'), 'SSE must push ai.thinking');
    assert.ok(sseText.includes('event: task.updated'), 'SSE must push task.updated');
    assert.ok(sseText.includes('event: card.updated'), 'SSE must push card.updated');

    sseAbort.abort();
    await readLoop;
    sseAbort = null;
    readLoop = null;
  } finally {
    if (sseAbort) sseAbort.abort();
    if (readLoop) await readLoop.catch(() => undefined);
    app.server.closeAllConnections?.();
    await app.close();
    await new Promise<void>((resolveClose) => gateway.close(() => resolveClose()));
    if (createdEntIds.length > 0) {
      await dbHandle.db.delete(modelRequests).where(inArray(modelRequests.enterpriseId, createdEntIds));
      await dbHandle.db.delete(auditLogs).where(inArray(auditLogs.enterpriseId, createdEntIds));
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
