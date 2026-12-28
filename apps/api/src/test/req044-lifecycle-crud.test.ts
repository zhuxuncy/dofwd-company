import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  createDb,
  enterprises,
  loadRuntimeConfig,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { ChatEventBus } from '../services/chat-events.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

const ONE_PX_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `Missing cookie ${name}`);
  return String(matched).split(';')[0]!;
}

function buildMultipartBody(
  fields: Record<string, string>,
  file: { fieldName: string; filename: string; contentType: string; buffer: Buffer },
): { contentType: string; body: Buffer } {
  const boundary = `----Req044Boundary${randomUUID().slice(0, 8)}`;
  const chunks: Buffer[] = [];
  for (const [key, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
      ),
    );
  }
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.fieldName}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
    ),
  );
  chunks.push(file.buffer);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(chunks),
  };
}

test('REQ-044 lifecycle CRUD, tiered safety rules, solo HQ auto-reply, post-approval revision, and owner enterprise delete', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;

  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req044-test`,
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
    runtimeMeta: { apiPort: config.apiPort, gatewayPort: config.gatewayPort, s3Bucket: config.s3Bucket },
    registrationMode: 'open',
  });
  const chatEvents = new ChatEventBus(redis);

  const suffix = randomUUID().slice(0, 6);
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    // --- Register owner A and future collaborator B ---
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `r44a-${suffix}@dofwd.local`,
        password: `Req044!${suffix}Aa`,
        displayName: '负责人A',
      },
    });
    assert.equal(regA.statusCode, 201, regA.body);
    const cookieA = cookieHeader(regA, 'dc_user_sid');
    const userA = regA.json().user.id as string;
    createdUserIds.push(userA);

    const emailB = `r44b-${suffix}@dofwd.local`;
    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: emailB,
        password: `Req044!${suffix}Bb`,
        displayName: '协作成员B',
      },
    });
    assert.equal(regB.statusCode, 201, regB.body);
    const cookieB = cookieHeader(regB, 'dc_user_sid');
    createdUserIds.push(regB.json().user.id as string);

    const entSlug = `r44-${suffix}`;
    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: {
        name: `Req044Corp-${suffix}`,
        slug: entSlug,
        template: 'robot-marketing',
        autoActivateTeam: true,
      },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    // Upload enterprise logo so we can verify public logo endpoint goes 200 -> 404 on enterprise delete.
    const entLogoRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/logo`,
      headers: { cookie: cookieA, 'content-type': 'application/octet-stream' },
      payload: ONE_PX_PNG,
    });
    assert.equal(entLogoRes.statusCode, 200, entLogoRes.body);
    const publicLogoBefore = await app.inject({
      method: 'GET',
      url: `/api/public/p/${entSlug}/logo`,
    });
    assert.equal(publicLogoBefore.statusCode, 200);

    // Seed an active project for campaigns
    const projectCode = 'embodied-launch';
    const projCreateEmpty = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/projects`,
      headers: { cookie: cookieA },
      payload: {
        code: `empty-${suffix}`,
        name: '空测试项目',
        objective: '验证无活动项目可硬删除',
        active: false,
        budgetLimit: 10,
        targetCount: 5,
        deadlineAt: new Date(Date.now() + 30 * 86400_000).toISOString(),
      },
    });
    assert.equal(projCreateEmpty.statusCode, 201, projCreateEmpty.body);
    const emptyProjectId = projCreateEmpty.json().project.id as string;

    // --- 1. L1 Screenshot PATCH ---
    const profilePut = await app.inject({
      method: 'PUT',
      url: `/api/enterprises/${entId}/product-profile`,
      headers: { cookie: cookieA },
      payload: {
        productName: `智协产品${suffix}`,
        tagline: 'AI 团队协同与内容发布闭环',
        ctaText: '立即体验',
      },
    });
    assert.equal(profilePut.statusCode, 200, profilePut.body);

    const shotForm = buildMultipartBody(
      { kind: 'screenshot', title: '旧截图标题', caption: '旧说明', sceneTags: '首页,工作台' },
      { fieldName: 'file', filename: 'shot.png', contentType: 'image/png', buffer: ONE_PX_PNG },
    );
    const shotUpload = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/product-profile/brand-assets`,
      headers: { cookie: cookieA, 'content-type': shotForm.contentType },
      payload: shotForm.body,
    });
    assert.equal(shotUpload.statusCode, 201, shotUpload.body);
    const shotId = shotUpload.json().asset.id as string;

    const shotPatch = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/product-profile/brand-assets/${shotId}`,
      headers: { cookie: cookieA },
      payload: { title: '主界面全景图', caption: '更新后的截图说明', sceneTags: ['全景', '桌面端'] },
    });
    assert.equal(shotPatch.statusCode, 200, shotPatch.body);
    assert.equal(shotPatch.json().asset.title, '主界面全景图');
    assert.equal(shotPatch.json().asset.caption, '更新后的截图说明');
    assert.deepEqual(shotPatch.json().asset.sceneTags, ['全景', '桌面端']);
    assert.ok(
      shotPatch
        .json()
        .profile.brandScreenshots.some((s: { id: string; title: string }) => s.id === shotId && s.title === '主界面全景图'),
    );

    // --- 2. L2 Evidence PATCH, single-file DELETE, unreferenced DELETE vs cited 409 ---
    const evUncitedRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/evidence`,
      headers: { cookie: cookieA },
      payload: {
        code: `EV_FREE_${suffix.toUpperCase()}`,
        title: '待编辑证据',
        claimText: '初始证据主张',
        sourceType: 'document',
      },
    });
    assert.equal(evUncitedRes.statusCode, 201, evUncitedRes.body);
    const evUncitedId = evUncitedRes.json().item.id as string;

    const evFile1Res = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/evidence/${evUncitedId}/files`,
      headers: {
        cookie: cookieA,
        'content-type': 'application/octet-stream',
        'x-file-name': encodeURIComponent('note-1.txt'),
        'x-file-mime': 'text/plain',
      },
      payload: Buffer.from('first evidence attachment'),
    });
    assert.equal(evFile1Res.statusCode, 201, evFile1Res.body);
    const evFile1Id = evFile1Res.json().file.id as string;

    const evFile2Res = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/evidence/${evUncitedId}/files`,
      headers: {
        cookie: cookieA,
        'content-type': 'application/octet-stream',
        'x-file-name': encodeURIComponent('note-2.txt'),
        'x-file-mime': 'text/plain',
      },
      payload: Buffer.from('second evidence attachment'),
    });
    assert.equal(evFile2Res.statusCode, 201, evFile2Res.body);

    const evPatch = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/evidence/${evUncitedId}`,
      headers: { cookie: cookieA },
      payload: { title: '已编辑证据', summary: '更新后的证据说明', sourceType: 'claim', tags: ['实测'] },
    });
    assert.equal(evPatch.statusCode, 200, evPatch.body);
    assert.equal(evPatch.json().item.title, '已编辑证据');
    assert.equal(evPatch.json().item.claimText, '更新后的证据说明');

    const evFileDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/evidence/${evUncitedId}/files/${evFile1Id}`,
      headers: { cookie: cookieA },
    });
    assert.equal(evFileDel.statusCode, 200, evFileDel.body);
    assert.equal(evFileDel.json().deletedId, evFile1Id);

    const evListAfterFileDel = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/evidence`,
      headers: { cookie: cookieA },
    });
    const uncitedAfter = evListAfterFileDel.json().items.find((i: { id: string }) => i.id === evUncitedId);
    assert.equal(uncitedAfter.files.length, 1);

    const evCitedRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/evidence`,
      headers: { cookie: cookieA },
      payload: {
        code: `EV_USED_${suffix.toUpperCase()}`,
        title: '被活动引用证据',
        claimText: '实测可节省 40% 时间',
        sourceType: 'claim',
      },
    });
    assert.equal(evCitedRes.statusCode, 201, evCitedRes.body);
    const evCitedId = evCitedRes.json().item.id as string;

    // --- 3. Campaign CRUD: PATCH, duplicate, hard-delete draft, publish -> unpublish (404), archive, unarchive ---
    const draftCampRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: cookieA },
      payload: {
        projectCode,
        slug: `draft-${suffix}`,
        title: '初始草稿活动',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        targetAudience: '产品经理',
        brief: '验证草稿活动编辑、复制与硬删除',
        citedEvidenceIds: [evCitedId],
      },
    });
    assert.equal(draftCampRes.statusCode, 201, draftCampRes.body);
    const draftCampId = draftCampRes.json().campaign.id as string;

    // Cited evidence must reject deletion with 409
    const evCitedDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/evidence/${evCitedId}`,
      headers: { cookie: cookieA },
    });
    assert.equal(evCitedDel.statusCode, 409, evCitedDel.body);

    // Unreferenced evidence deletes cleanly
    const evUncitedDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/evidence/${evUncitedId}`,
      headers: { cookie: cookieA },
    });
    assert.equal(evUncitedDel.statusCode, 200, evUncitedDel.body);

    const campPatch = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/campaigns/${draftCampId}`,
      headers: { cookie: cookieA },
      payload: { title: '已更新草稿标题', brief: '更新后的推广简报说明' },
    });
    assert.equal(campPatch.statusCode, 200, campPatch.body);
    assert.equal(campPatch.json().campaign.title, '已更新草稿标题');

    const campDup = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${draftCampId}/duplicate`,
      headers: { cookie: cookieA },
    });
    assert.equal(campDup.statusCode, 201, campDup.body);
    const dupCampId = campDup.json().campaign.id as string;
    assert.notEqual(dupCampId, draftCampId);
    assert.equal(campDup.json().campaign.status, 'draft');

    const dupDelete = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/campaigns/${dupCampId}`,
      headers: { cookie: cookieA },
    });
    assert.equal(dupDelete.statusCode, 200, dupDelete.body);
    assert.equal(dupDelete.json().mode, 'deleted');

    // Public landing page campaign: publish -> 200 -> unpublish -> 404 -> archive -> unarchive
    const landingSlug = `land-${suffix}`;
    const landCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: cookieA },
      payload: {
        projectCode,
        slug: landingSlug,
        title: '落地页生命周期测试',
        channel: 'landing',
        adapterMode: 'public_landing',
        contentFormat: 'landing_page',
        targetAudience: '创业团队',
        brief: '测试公开落地页发布、下线与归档恢复',
      },
    });
    assert.equal(landCreate.statusCode, 201, landCreate.body);
    const landId = landCreate.json().campaign.id as string;

    const landRev = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${landId}/revisions`,
      headers: { cookie: cookieA },
      payload: {
        headline: '一站式 AI 协作工作台',
        body: '帮助团队从定位到发布全流程高效推进。',
        summary: '初始落地页正文',
      },
    });
    assert.equal(landRev.statusCode, 200, landRev.body);

    const landApprove = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${landId}/reviews`,
      headers: { cookie: cookieA },
      payload: {
        decision: 'approved',
        rationale: '单人公司审核通过落地页',
        overrideGuardrails: true,
        overrideReason: 'REQ-044 生命周期测试',
      },
    });
    assert.equal(landApprove.statusCode, 201, landApprove.body);

    const landPub = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${landId}/publish`,
      headers: { cookie: cookieA },
      payload: { note: '正式上线验证' },
    });
    assert.equal(landPub.statusCode, 200, landPub.body);

    const publicBeforeUnpub = await app.inject({
      method: 'GET',
      url: `/api/public/p/${entSlug}/${landingSlug}`,
    });
    assert.equal(publicBeforeUnpub.statusCode, 200, publicBeforeUnpub.body);

    const landUnpub = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${landId}/unpublish`,
      headers: { cookie: cookieA },
    });
    assert.equal(landUnpub.statusCode, 200, landUnpub.body);
    assert.equal(landUnpub.json().campaign.status, 'approved');

    const publicAfterUnpub = await app.inject({
      method: 'GET',
      url: `/api/public/p/${entSlug}/${landingSlug}`,
    });
    assert.equal(publicAfterUnpub.statusCode, 404, publicAfterUnpub.body);

    const landArchive = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/campaigns/${landId}`,
      headers: { cookie: cookieA },
    });
    assert.equal(landArchive.statusCode, 200, landArchive.body);
    assert.equal(landArchive.json().mode, 'archived');

    const listDefault = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: cookieA },
    });
    assert.equal(
      listDefault.json().campaigns.some((c: { id: string }) => c.id === landId),
      false,
    );

    const listArchived = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/campaigns?includeArchived=1`,
      headers: { cookie: cookieA },
    });
    assert.equal(
      listArchived.json().campaigns.some((c: { id: string }) => c.id === landId),
      true,
    );

    const landUnarchive = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${landId}/unarchive`,
      headers: { cookie: cookieA },
    });
    assert.equal(landUnarchive.statusCode, 200, landUnarchive.body);
    assert.equal(landUnarchive.json().campaign.archivedAt, null);

    // --- 4. L4 Memory inactive DELETE vs active 409 ---
    const memCandRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/memories`,
      headers: { cookie: cookieA },
      payload: {
        category: 'marketing',
        title: '候选经验可删除',
        lessonText: '开头 3 秒直击痛点可提升完读率',
      },
    });
    assert.equal(memCandRes.statusCode, 201, memCandRes.body);
    const memCandId = memCandRes.json().memory.id as string;

    const memCandDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/memories/${memCandId}`,
      headers: { cookie: cookieA },
    });
    assert.equal(memCandDel.statusCode, 200, memCandDel.body);

    const memActiveRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/memories`,
      headers: { cookie: cookieA },
      payload: {
        category: 'marketing',
        title: '已生效经验不可直删',
        lessonText: '优先使用真实产品截图作为封面主图',
      },
    });
    assert.equal(memActiveRes.statusCode, 201, memActiveRes.body);
    const memActiveId = memActiveRes.json().memory.id as string;

    const memApprove = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/memories/${memActiveId}/approve`,
      headers: { cookie: cookieA },
      payload: {},
    });
    assert.equal(memApprove.statusCode, 200, memApprove.body);

    const memActiveDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/memories/${memActiveId}`,
      headers: { cookie: cookieA },
    });
    assert.equal(memActiveDel.statusCode, 409, memActiveDel.body);

    const memRevoke = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/memories/${memActiveId}/revoke`,
      headers: { cookie: cookieA },
      payload: { reason: '验证撤回后可删除' },
    });
    assert.equal(memRevoke.statusCode, 200, memRevoke.body);

    const memRevokedDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/memories/${memActiveId}`,
      headers: { cookie: cookieA },
    });
    assert.equal(memRevokedDel.statusCode, 200, memRevokedDel.body);

    // --- 5. Chat rooms, messages, solo HQ auto-reply, request_ai_revision, tasks ---
    const roomsRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/chat/rooms`,
      headers: { cookie: cookieA },
    });
    const hqRoom = (roomsRes.json().channels as Array<{ id: string; slug: string }>).find(
      (r) => r.slug === 'marketing-hq',
    );
    assert.ok(hqRoom, 'Expected default # 营销总控台 room');

    // Default channel rejects PATCH & DELETE with 409
    const hqPatch = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/chat/rooms/${hqRoom.id}`,
      headers: { cookie: cookieA },
      payload: { title: '试图改名' },
    });
    assert.equal(hqPatch.statusCode, 409, hqPatch.body);

    const hqDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/chat/rooms/${hqRoom.id}`,
      headers: { cookie: cookieA },
    });
    assert.equal(hqDel.statusCode, 409, hqDel.body);

    // Custom campaign room PATCH + DELETE
    const customRoomRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms`,
      headers: { cookie: cookieA },
      payload: { kind: 'campaign_room', title: '战役临时群', description: '旧群描述' },
    });
    assert.equal(customRoomRes.statusCode, 201, customRoomRes.body);
    const customRoomId = customRoomRes.json().room.id as string;

    const customRoomPatch = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/chat/rooms/${customRoomId}`,
      headers: { cookie: cookieA },
      payload: { title: '战役冲刺群', description: '新群描述' },
    });
    assert.equal(customRoomPatch.statusCode, 200, customRoomPatch.body);
    assert.equal(customRoomPatch.json().room.title, '战役冲刺群');

    const customRoomDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/chat/rooms/${customRoomId}`,
      headers: { cookie: cookieA },
    });
    assert.equal(customRoomDel.statusCode, 200, customRoomDel.body);

    const roomsAfterDel = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/chat/rooms`,
      headers: { cookie: cookieA },
    });
    assert.equal(
      (roomsAfterDel.json().channels as Array<{ id: string }>).some((r) => r.id === customRoomId),
      false,
    );

    // 1-person `# 营销总控台` auto-reply trigger + human message DELETE
    const soloMsgRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${hqRoom.id}/messages`,
      headers: { cookie: cookieA },
      payload: { content: '帮我想三个面向独立开发者的推广选题', syncAi: false },
    });
    assert.equal(soloMsgRes.statusCode, 201, soloMsgRes.body);
    assert.equal(soloMsgRes.json().aiTriggered, true);
    assert.ok(soloMsgRes.json().targetRoles.length >= 1);
    const soloMsgId = soloMsgRes.json().message.id as string;

    const soloMsgDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/chat/messages/${soloMsgId}`,
      headers: { cookie: cookieA },
    });
    assert.equal(soloMsgDel.statusCode, 200, soloMsgDel.body);
    assert.equal(soloMsgDel.json().deletedId, soloMsgId);

    // Campaign relay -> approve -> reject DELETE of finalized review card (409) -> request_ai_revision
    const launchRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${hqRoom.id}/launch-campaign-relay`,
      headers: { cookie: cookieA },
      payload: {
        goal: '验证已批准卡片保护与继续微调重做',
        channel: 'xiaohongshu',
        mediaMode: 'graphic',
        skipPositioning: false,
      },
    });
    assert.equal(launchRes.statusCode, 201, launchRes.body);
    const posMsgId = launchRes.json().message.id as string;

    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/messages/${posMsgId}/card-action`,
      headers: { cookie: cookieA },
      payload: { action: 'confirm_positioning' },
    });
    assert.equal(confirmRes.statusCode, 200, confirmRes.body);
    const reviewMsgId = confirmRes.json().reviewMessage.id as string;
    const reviewGuardrails = (confirmRes.json().reviewMessage.cardPayload.guardrails ?? {}) as {
      blockingCount?: number;
    };

    const approveCardRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/messages/${reviewMsgId}/card-action`,
      headers: { cookie: cookieA },
      payload: {
        action: 'review_approve',
        rationale: '确认批准以验证删除保护与微调重做',
        ...(reviewGuardrails.blockingCount && reviewGuardrails.blockingCount > 0
          ? { overrideGuardrails: true, overrideReason: 'REQ-044 测试放行' }
          : {}),
      },
    });
    assert.equal(approveCardRes.statusCode, 200, approveCardRes.body);

    const delFinalizedCard = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/chat/messages/${reviewMsgId}`,
      headers: { cookie: cookieA },
    });
    assert.equal(delFinalizedCard.statusCode, 409, delFinalizedCard.body);

    const reviseRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/messages/${reviewMsgId}/card-action`,
      headers: { cookie: cookieA },
      payload: { action: 'request_ai_revision', rationale: '把标题改得更简洁并突出免费体验' },
    });
    assert.equal(reviseRes.statusCode, 200, reviseRes.body);
    assert.equal(reviseRes.json().revisedReviewMessage.cardType, 'review_request');
    assert.notEqual(reviseRes.json().revisedReviewMessage.id, reviewMsgId);

    // Task PATCH + DELETE
    const taskCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/tasks`,
      headers: { cookie: cookieA },
      payload: {
        title: '初始任务标题',
        description: '旧描述',
        priority: 'normal',
        assigneeType: 'human',
        assigneeUserId: userA,
        roomId: hqRoom.id,
      },
    });
    assert.equal(taskCreate.statusCode, 201, taskCreate.body);
    const taskId = taskCreate.json().task.id as string;

    const taskPatch = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/chat/tasks/${taskId}`,
      headers: { cookie: cookieA },
      payload: { title: '已更新任务标题', description: '新描述', priority: 'urgent' },
    });
    assert.equal(taskPatch.statusCode, 200, taskPatch.body);
    assert.equal(taskPatch.json().task.title, '已更新任务标题');
    assert.equal(taskPatch.json().task.priority, 'urgent');

    const taskDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/chat/tasks/${taskId}`,
      headers: { cookie: cookieA },
    });
    assert.equal(taskDel.statusCode, 200, taskDel.body);
    assert.equal(taskDel.json().deletedId, taskId);

    // Invite member B so formalMemberCount === 2, verify HQ stays silent without @mention
    const inviteRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/invitations`,
      headers: { cookie: cookieA },
      payload: {
        kind: 'direct_email',
        targetEmail: emailB,
        permissions: ['campaign:create'],
      },
    });
    assert.equal(inviteRes.statusCode, 201, inviteRes.body);
    const inviteId = inviteRes.json().invitation.id as string;

    const acceptRes = await app.inject({
      method: 'POST',
      url: `/api/personal/invitations/${inviteId}/accept`,
      headers: { cookie: cookieB },
    });
    assert.equal(acceptRes.statusCode, 200, acceptRes.body);

    const duoMsgRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/chat/rooms/${hqRoom.id}/messages`,
      headers: { cookie: cookieA },
      payload: { content: '我们明天下午一起对一下节奏', syncAi: false },
    });
    assert.equal(duoMsgRes.statusCode, 201, duoMsgRes.body);
    assert.equal(duoMsgRes.json().aiTriggered, false);
    assert.deepEqual(duoMsgRes.json().targetRoles, []);

    // --- 6. Project delete/archive + unarchive ---
    const emptyProjDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/projects/${emptyProjectId}`,
      headers: { cookie: cookieA },
    });
    assert.equal(emptyProjDel.statusCode, 200, emptyProjDel.body);
    assert.equal(emptyProjDel.json().mode, 'deleted');

    const ctrlRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/control`,
      headers: { cookie: cookieA },
    });
    assert.equal(ctrlRes.statusCode, 200, ctrlRes.body);
    const activeProj = (ctrlRes.json().projects as Array<{ id: string; code: string }>).find(
      (p) => p.code === projectCode,
    );
    assert.ok(activeProj, 'Expected active project with campaigns');

    const usedProjDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/projects/${activeProj.id}`,
      headers: { cookie: cookieA },
    });
    assert.equal(usedProjDel.statusCode, 200, usedProjDel.body);
    assert.equal(usedProjDel.json().mode, 'archived');

    const projUnarchive = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/projects/${activeProj.id}/unarchive`,
      headers: { cookie: cookieA },
    });
    assert.equal(projUnarchive.statusCode, 200, projUnarchive.body);
    assert.equal(projUnarchive.json().project.archivedAt, null);

    // --- 7. Enterprise PATCH + owner-only DELETE ---
    const renamedName = `Req044Renamed-${suffix}`;
    const entPatch = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}`,
      headers: { cookie: cookieA },
      payload: { name: renamedName, description: '更新后的企业备注' },
    });
    assert.equal(entPatch.statusCode, 200, entPatch.body);
    assert.equal(entPatch.json().enterprise.name, renamedName);

    // Non-owner delete -> 403
    const nonOwnerDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}`,
      headers: { cookie: cookieB },
      payload: { confirmName: renamedName },
    });
    assert.equal(nonOwnerDel.statusCode, 403, nonOwnerDel.body);

    // Wrong confirmName -> 400
    const wrongConfirmDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}`,
      headers: { cookie: cookieA },
      payload: { confirmName: 'WRONG-NAME' },
    });
    assert.equal(wrongConfirmDel.statusCode, 400, wrongConfirmDel.body);

    // Exact confirmName by owner -> 200
    const validOwnerDel = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}`,
      headers: { cookie: cookieA },
      payload: { confirmName: renamedName },
    });
    assert.equal(validOwnerDel.statusCode, 200, validOwnerDel.body);
    assert.equal(validOwnerDel.json().deletedId, entId);

    // Public logo returns 404 after deletion, enterprise list no longer includes it
    const publicLogoAfter = await app.inject({
      method: 'GET',
      url: `/api/public/p/${entSlug}/logo`,
    });
    assert.equal(publicLogoAfter.statusCode, 404, publicLogoAfter.body);

    const listEntsAfter = await app.inject({
      method: 'GET',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
    });
    assert.equal(
      listEntsAfter.json().enterprises.some((e: { id: string }) => e.id === entId),
      false,
    );
  } finally {
    if (createdEntIds.length > 0) {
      await db.delete(enterprises).where(inArray(enterprises.id, createdEntIds)).catch(() => undefined);
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => undefined);
    }
    await app.close();
    await chatEvents.close();
    await redis.close();
    await dbHandle.close();
  }
});
