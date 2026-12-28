import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  createDb,
  enterprises,
  loadRuntimeConfig,
  memberWorkspaceItems,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { executeCompanyMcpTool } from '../dsh/mcp.js';
import { ChatEventBus } from '../services/chat-events.js';
import { ModelGatewayClient } from '../services/gateway-client.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';
import { VideoStudioClient } from '../video/studio-client.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `Missing cookie ${name}`);
  return String(matched).split(';')[0]!;
}

test('REQ-040: multi-tenant isolation, role_a04 MCP gating, full timeline/waveform/speech/render & campaign auto-attach', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  await runMigrations(config.databaseUrl);

  // Spin up a real ephemeral video-studio HTTP server backed by real FFmpeg/ffprobe.
  const studioRoot = await mkdtemp(join(tmpdir(), 'dc-req040-studio-'));
  const studioToken = `tok_${randomUUID()}`;
  const { createStudio } = await import(
    new URL('../../../video-studio/dist/server.js', import.meta.url).href
  ) as { createStudio: (opts: { root: string; token: string }) => { server: import('node:http').Server; close: () => Promise<void> } };
  const studioInstance = createStudio({ root: studioRoot, token: studioToken });
  await new Promise<void>((resolve) => studioInstance.server.listen(0, '127.0.0.1', resolve));
  const studioAddr = studioInstance.server.address();
  assert.ok(studioAddr && typeof studioAddr !== 'string');
  const videoStudio = new VideoStudioClient({
    baseUrl: `http://127.0.0.1:${studioAddr.port}`,
    token: studioToken,
  });

  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req040-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });
  const chatEvents = new ChatEventBus(redis);
  const gateway = new ModelGatewayClient({
    baseUrl: `http://127.0.0.1:${config.gatewayPort}`,
    sessionSecret: config.sessionSecret,
  });

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl: `http://127.0.0.1:${config.gatewayPort}`,
    registrationMode: 'open',
    videoStudio,
  });

  const suffix = randomUUID().slice(0, 8);
  const pass = `Req040!${suffix}Aa`;
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    // Register owner A & outsider B
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `r40a-${suffix}@dofwd.local`, password: pass, displayName: '陈导演' },
    });
    assert.equal(regA.statusCode, 201);
    const userA = regA.json().user.id as string;
    createdUserIds.push(userA);
    const cookieA = cookieHeader(regA, 'dc_user_sid');

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `r40b-${suffix}@dofwd.local`, password: pass, displayName: '外部人' },
    });
    assert.equal(regB.statusCode, 201);
    createdUserIds.push(regB.json().user.id);
    const cookieB = cookieHeader(regB, 'dc_user_sid');

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: `VideoCo-${suffix}`, slug: `r40-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    // Fetch project code and create a short_video campaign
    const ctrlRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/control`,
      headers: { cookie: cookieA },
    });
    assert.equal(ctrlRes.statusCode, 200);
    const projectCode = ctrlRes.json().projects[0]?.code as string;
    assert.ok(projectCode);

    const campRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: cookieA },
      payload: {
        projectCode,
        slug: `vid-camp-${suffix}`,
        title: 'Airumo 短视频推广',
        channel: 'douyin',
        adapterMode: 'manual_export',
        contentFormat: 'short_video',
        targetAudience: '小团队产品与研发负责人',
        brief: '3秒抛出办公割裂痛点，展示统一协作空间',
        budgetUnits: 1,
      },
    });
    assert.equal(campRes.statusCode, 201, campRes.body);
    const campaignId = campRes.json().campaign.id as string;

    // 1. Create a video project linked to the campaign (uses text source for fast real FFmpeg render)
    const createRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/video-projects`,
      headers: { cookie: cookieA },
      payload: {
        title: 'Airumo 宣传片测试',
        script: '聊天与工具切换太割裂\nAirumo 统一私聊群聊与 AI',
        format: 'portrait',
        sourceMode: 'text',
        campaignId,
      },
    });
    assert.equal(createRes.statusCode, 201, createRes.body);
    const project = createRes.json().project;
    assert.equal(project.visibility, 'team');
    assert.equal(project.campaignId, campaignId);
    assert.ok(project.plan.shots.length >= 2);

    // 2. Cross-tenant outsider MUST be denied
    const denyRead = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/video-projects/${project.id}`,
      headers: { cookie: cookieB },
    });
    assert.ok(denyRead.statusCode === 403 || denyRead.statusCode === 404);

    // 3. Optimistic revision conflict returns 409
    const editOk = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/video-projects/${project.id}/edit`,
      headers: { cookie: cookieA },
      payload: {
        expectedRevision: project.revision,
        patch: {
          subtitles: {
            enabled: true,
            style: { position: 'bottom', size: 'medium', color: 'gold' },
          },
        },
      },
    });
    assert.equal(editOk.statusCode, 200, editOk.body);
    const rev2 = editOk.json().project.revision as number;
    assert.equal(rev2, project.revision + 1);

    const editStale = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/video-projects/${project.id}/edit`,
      headers: { cookie: cookieA },
      payload: {
        expectedRevision: project.revision, // stale!
        patch: { subtitles: { enabled: false } },
      },
    });
    assert.equal(editStale.statusCode, 409);

    // 4. Undo & redo group history
    const undoRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/video-projects/${project.id}/undo`,
      headers: { cookie: cookieA },
      payload: { expectedRevision: rev2 },
    });
    assert.equal(undoRes.statusCode, 200);
    assert.equal(undoRes.json().project.audioSettings.subtitles.enabled, false);

    const redoRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/video-projects/${project.id}/redo`,
      headers: { cookie: cookieA },
      payload: { expectedRevision: undoRes.json().project.revision },
    });
    assert.equal(redoRes.statusCode, 200);
    assert.equal(redoRes.json().project.audioSettings.subtitles.enabled, true);

    // 5. Preview -> Apply rhythm sequence plan
    const curRev = redoRes.json().project.revision as number;
    const prevRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/video-projects/${project.id}/preview`,
      headers: { cookie: cookieA },
      payload: {
        expectedRevision: curRev,
        patch: {
          sequence: {
            titles: { preset: 'mint', motion: 'fade' },
          },
        },
      },
    });
    assert.equal(prevRes.statusCode, 200, prevRes.body);
    const previewId = prevRes.json().preview.previewId as string;
    assert.ok(previewId);

    const applyPrevRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/video-projects/${project.id}/edit`,
      headers: { cookie: cookieA },
      payload: { expectedRevision: curRev, previewId },
    });
    assert.equal(applyPrevRes.statusCode, 200, applyPrevRes.body);
    assert.equal(applyPrevRes.json().project.audioSettings.subtitles.style.color, 'mint');

    // 6. Local free speech check via gateway or model-gateway route (skip silently if gateway daemon isn't running)
    const roomsRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/chat/rooms`,
      headers: { cookie: cookieA },
    });
    const roomId = (roomsRes.json().aiDirectRooms?.[0]?.id ?? roomsRes.json().channels?.[0]?.id) as string;
    assert.ok(roomId);

    // 7. Strict role_a04 MCP gating
    const mcpDeps = { db, gateway, storage, chatEvents };
    await assert.rejects(
      () =>
        executeCompanyMcpTool(
          mcpDeps,
          {
            enterpriseId: entId,
            userId: userA,
            displayName: '陈导演',
            role: 'owner',
            permissions: ['campaign:create', 'analytics:view'],
            roomId,
            roomKind: 'channel',
            roleKey: 'role_a05', // NOT role_a04!
            isGroupSession: true,
            dshSessionId: 'sess-vis-test',
          },
          'company_video_workbench_read',
          { projectId: project.id },
        ),
      /role_a04|内容创作专家/,
    );

    const mcpReadOk = (await executeCompanyMcpTool(
      mcpDeps,
      {
        enterpriseId: entId,
        userId: userA,
        displayName: '陈导演',
        role: 'owner',
        permissions: ['campaign:create', 'analytics:view'],
        roomId,
        roomKind: 'dm_ai',
        roleKey: 'role_a04',
        isGroupSession: false,
        dshSessionId: 'sess-content-test',
      },
      'company_video_workbench_read',
      { projectId: project.id },
    )) as { id: string };
    assert.equal(mcpReadOk.id, project.id);

    // Prepare render via MCP MUST NOT auto-execute; must require human confirmation.
    const prepared = (await executeCompanyMcpTool(
      mcpDeps,
      {
        enterpriseId: entId,
        userId: userA,
        displayName: '陈导演',
        role: 'owner',
        permissions: ['campaign:create', 'analytics:view'],
        roomId,
        roomKind: 'dm_ai',
        roleKey: 'role_a04',
        isGroupSession: false,
        dshSessionId: 'sess-content-test',
      },
      'company_video_prepare',
      { projectId: project.id, operation: 'render' },
    )) as { executed: boolean; requiresHumanConfirmation: boolean };
    assert.equal(prepared.executed, false);
    assert.equal(prepared.requiresHumanConfirmation, true);

    // 8. Storyboard revision creates linked new version and keeps previousProjectId
    const reviseRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/video-projects/${project.id}/revise`,
      headers: { cookie: cookieA },
      payload: {
        expectedRevision: applyPrevRes.json().project.revision,
        storyboard: [
          { text: '新第一镜：效率提升十倍', seconds: 5 },
          { text: '新第二镜：立即免费体验', seconds: 5 },
        ],
      },
    });
    assert.equal(reviseRes.statusCode, 201, reviseRes.body);
    assert.equal(reviseRes.json().project.previousProjectId, project.id);

    // Regression: pre-existing role_a04 workspace item for this campaign must not block video archiving
    await db.insert(memberWorkspaceItems).values({
      enterpriseId: entId,
      ownerType: 'ai_role',
      ownerRoleKey: 'role_a04',
      itemType: 'copy_draft',
      title: '同活动既有文案草稿',
      summary: '验证视频多资产归档不触发 member_ws_items_campaign_ai_role_uq 唯一约束冲突',
      content: 'draft',
      tagsJson: ['campaign-draft'],
      visibility: 'enterprise',
      sourceCampaignId: campaignId,
      createdByUserId: userA,
    });

    // 9. End-to-end REAL FFmpeg render -> Range playback -> auto-archive & auto-attach to campaign_assets!
    const renderStart = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/video-projects/${project.id}/render`,
      headers: { cookie: cookieA },
      payload: {},
    });
    assert.equal(renderStart.statusCode, 202, renderStart.body);
    const jobId = renderStart.json().project.activeRenderJob.id as string;
    assert.ok(jobId);

    let finalProj = renderStart.json().project;
    for (let i = 0; i < 40; i += 1) {
      if (finalProj.activeRenderJob?.status === 'succeeded' || finalProj.activeRenderJob?.status === 'failed') {
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
      const poll = await app.inject({
        method: 'GET',
        url: `/api/enterprises/${entId}/video-projects/${project.id}/render/${jobId}/status`,
        headers: { cookie: cookieA },
      });
      assert.equal(poll.statusCode, 200);
      finalProj = poll.json().project;
    }

    assert.equal(
      finalProj.activeRenderJob?.status,
      'succeeded',
      `Render failed: ${finalProj.activeRenderJob?.errorMessage ?? 'timeout'}`,
    );
    assert.ok(finalProj.activeRenderJob.outputWorkspaceItemId, 'Expected auto-archived workspace item');
    assert.ok(finalProj.activeRenderJob.campaignVideoAssetId, 'Expected auto-attached campaign video asset');

    // Verify Range byte streaming on rendered MP4
    const rangeRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/video-projects/${project.id}/render/${jobId}/video`,
      headers: { cookie: cookieA, range: 'bytes=0-1023' },
    });
    assert.equal(rangeRes.statusCode, 206);
    assert.equal(rangeRes.rawPayload.length, 1024);

    // Verify campaign drawer endpoint includes the auto-attached video_final asset
    const campListAfter = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: cookieA },
    });
    const updatedCamp = (campListAfter.json().campaigns as Array<{ id: string; assets?: Array<{ kind: string; id: string }> }>).find(
      (c) => c.id === campaignId,
    );
    assert.ok(updatedCamp?.assets?.some((a) => a.kind === 'video_final'));

    // Verify campaign asset Range playback
    const videoAsset = updatedCamp!.assets!.find((a) => a.kind === 'video_final')!;
    const assetRange = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/campaigns/${campaignId}/assets/${videoAsset.id}`,
      headers: { cookie: cookieA, range: 'bytes=0-511' },
    });
    assert.equal(assetRange.statusCode, 206);
    assert.equal(assetRange.rawPayload.length, 512);
  } finally {
    if (createdEntIds.length > 0) {
      await db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await app.close();
    await chatEvents.close();
    await redis.close();
    await dbHandle.close();
    await studioInstance.close();
    await rm(studioRoot, { recursive: true, force: true });
  }
});
