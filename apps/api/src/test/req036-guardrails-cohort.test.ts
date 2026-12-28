import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  auditLogs,
  campaigns,
  createDb,
  dshChatSessionBindings,
  enterprises,
  loadRuntimeConfig,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { ensureDefaultCompanyRooms, issueDshGatewayToken } from '@dofwd-company/governance';
import { and, eq, inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { executeCompanyMcpTool } from '../dsh/mcp.js';
import { ChatEventBus } from '../services/chat-events.js';
import { ModelGatewayClient } from '../services/gateway-client.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `Missing cookie ${name}`);
  return String(matched).split(';')[0]!;
}

test('REQ-036: multi-platform redline guardrails, override audit, overseas toggle, 1/3/7-day cohort review, weekly card & MCP RBAC', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;

  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req036-test`,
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
  const gateway = new ModelGatewayClient({
    baseUrl: `http://127.0.0.1:${config.gatewayPort}`,
    sessionSecret: config.sessionSecret,
  });

  const suffix = randomUUID().slice(0, 6);
  const createdEntIds: string[] = [];
  const createdUserIds: string[] = [];

  try {
    // 1. Register owner & limited member (without analytics:view / channels:view)
    const regOwner = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `r36-owner-${suffix}@dofwd.local`, password: `Req036!${suffix}Aa`, displayName: '红线验收负责人' },
    });
    assert.equal(regOwner.statusCode, 201);
    const ownerId = regOwner.json().user.id as string;
    const ownerCookie = cookieHeader(regOwner, 'dc_user_sid');
    createdUserIds.push(ownerId);

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerCookie },
      payload: {
        name: `Guard-${suffix}`,
        slug: `r36-${suffix}`,
        template: 'robot-marketing',
        autoActivateTeam: true,
      },
    });
    assert.equal(entRes.statusCode, 201);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    // Default xhsOverseasModelGuardEnabled MUST be false
    const listEnts = await app.inject({ method: 'GET', url: '/api/enterprises', headers: { cookie: ownerCookie } });
    const entRow = listEnts.json().enterprises.find((e: { id: string }) => e.id === entId);
    assert.equal(entRow.xhsOverseasModelGuardEnabled, false);

    // 2. Create XHS campaign with blocking violations (>20 chars + external link + hard diversion + Claude)
    const ctrl = await app.inject({ method: 'GET', url: `/api/enterprises/${entId}/control`, headers: { cookie: ownerCookie } });
    const projectCode = ctrl.json().projects[0].code as string;

    const campRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: ownerCookie },
      payload: {
        projectCode,
        slug: `xhs-guard-${suffix}`,
        title: '超过二十个字符的小红书违规标题实测案例展示',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        contentFormat: 'xiaohongshu',
        targetAudience: '创业团队负责人',
        brief: '测试红线校验与 Claude 品牌词提醒',
        budgetUnits: 1,
      },
    });
    assert.equal(campRes.statusCode, 201);
    const campId = campRes.json().campaign.id as string;

    await db
      .update(campaigns)
      .set({
        status: 'in_review',
        copyHeadline: '超过二十个字符的小红书违规标题实测案例展示',
        copyBody: '详情见 https://example.com 私信我领取，内置 Claude 能力对比。',
      })
      .where(eq(campaigns.id, campId));

    // Guardrail GET shows 3 blocking issues, 0 overseas warning (default false)
    const gOff = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/campaigns/${campId}/guardrails`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(gOff.statusCode, 200);
    assert.equal(gOff.json().guardrails.blockingCount, 3);
    assert.equal(
      gOff.json().guardrails.issues.some((i: { id: string }) => i.id === 'xhs_overseas_model_name'),
      false,
    );

    // Toggle overseas model guard ON -> warning appears
    const toggleOn = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/settings/guardrails`,
      headers: { cookie: ownerCookie },
      payload: { xhsOverseasModelGuardEnabled: true },
    });
    assert.equal(toggleOn.statusCode, 200);
    assert.equal(toggleOn.json().xhsOverseasModelGuardEnabled, true);

    const gOn = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/campaigns/${campId}/guardrails`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(
      gOn.json().guardrails.issues.some((i: { id: string }) => i.id === 'xhs_overseas_model_name'),
      true,
    );

    // Review approval MUST be blocked without overrideGuardrails
    const blockedApprove = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/reviews`,
      headers: { cookie: ownerCookie },
      payload: { decision: 'approved', rationale: '试图跳过红线直接通过' },
    });
    assert.equal(blockedApprove.statusCode, 400);
    assert.equal(blockedApprove.json().error.code, 'VALIDATION_ERROR');

    // Authorized reviewer explicitly overrides -> succeeds AND logs audit entry
    const overrideApprove = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/reviews`,
      headers: { cookie: ownerCookie },
      payload: {
        decision: 'approved',
        rationale: '已评估活动背景，已知风险仍提交',
        overrideGuardrails: true,
        overrideReason: '测试环境强放行',
      },
    });
    assert.equal(overrideApprove.statusCode, 201, overrideApprove.body);

    const overrideAudits = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.enterpriseId, entId), eq(auditLogs.action, 'campaign.review_approved')));
    assert.equal(overrideAudits.length, 1);
    const meta = overrideAudits[0]!.metadataJson as { guardrailOverride?: boolean; overriddenRuleIds?: string[] };
    assert.equal(meta.guardrailOverride, true);
    assert.ok(meta.overriddenRuleIds?.includes('xhs_title_length'));

    // 3. Ingest multi-day creator channel content snapshots for 1/3/7-day cohort comparison
    const accRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/channels/accounts`,
      headers: { cookie: ownerCookie },
      payload: {
        platform: 'xiaohongshu',
        displayName: '测试小红书主号',
        ingestTrack: 'csv_webhook',
      },
    });
    assert.equal(accRes.statusCode, 201);
    const accId = accRes.json().account.id as string;

    const now = new Date();
    const dayAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
    const dateKey = (d: Date) => d.toISOString().slice(0, 10);

    const pubPrev = dayAgo(12);
    const pubCur = dayAgo(4);

    const importRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/channels/accounts/${accId}/import`,
      headers: { cookie: ownerCookie },
      payload: {
        format: 'json',
        snapshots: [
          { snapshotDate: dateKey(dayAgo(7)), followers: 1000, views: 5000, likes: 300, bookmarks: 100, comments: 20, shares: 10, clicks: 40 },
          { snapshotDate: dateKey(now), followers: 1240, views: 9000, likes: 540, bookmarks: 200, comments: 40, shares: 25, clicks: 95 },
        ],
        contents: [
          {
            externalContentId: 'note-prev',
            title: '上一期爆款笔记',
            publishedAt: pubPrev.toISOString(),
            snapshotDate: dateKey(new Date(pubPrev.getTime() + 1 * 86_400_000)),
            snapshotAt: new Date(pubPrev.getTime() + 1 * 86_400_000).toISOString(),
            views: 1000, likes: 60, bookmarks: 30, comments: 10, shares: 5, clicks: 20,
          },
          {
            externalContentId: 'note-prev',
            title: '上一期爆款笔记',
            publishedAt: pubPrev.toISOString(),
            snapshotDate: dateKey(new Date(pubPrev.getTime() + 3 * 86_400_000)),
            snapshotAt: new Date(pubPrev.getTime() + 3 * 86_400_000).toISOString(),
            views: 2000, likes: 120, bookmarks: 60, comments: 20, shares: 10, clicks: 40,
          },
          {
            externalContentId: 'note-cur',
            title: '本期小红书笔记',
            publishedAt: pubCur.toISOString(),
            snapshotDate: dateKey(new Date(pubCur.getTime() + 1 * 86_400_000)),
            snapshotAt: new Date(pubCur.getTime() + 1 * 86_400_000).toISOString(),
            views: 1800, likes: 120, bookmarks: 60, comments: 18, shares: 12, clicks: 42,
          },
          {
            externalContentId: 'note-cur',
            title: '本期小红书笔记',
            publishedAt: pubCur.toISOString(),
            snapshotDate: dateKey(new Date(pubCur.getTime() + 3 * 86_400_000)),
            snapshotAt: new Date(pubCur.getTime() + 3 * 86_400_000).toISOString(),
            views: 3600, likes: 240, bookmarks: 120, comments: 36, shares: 24, clicks: 88,
          },
        ],
      },
    });
    assert.equal(importRes.statusCode, 200, importRes.body);

    const cohortRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/analytics/cohort-review`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(cohortRes.statusCode, 200, cohortRes.body);
    const cohort = cohortRes.json();
    assert.equal(cohort.hasBaseline, true);
    assert.equal(cohort.latestComparison['1'].viewsMultiple, 1.8);
    assert.equal(cohort.latestComparison['3'].viewsMultiple, 1.8);
    assert.equal(cohort.latestComparison['7'].viewsMultiple, null);
    assert.equal(cohort.platformShare[0].followerDelta7d, 240);

    // 4. Manual weekly report card posted to # 渠道数据与复盘
    const weeklyRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/analytics/weekly-report-card`,
      headers: { cookie: ownerCookie },
      payload: { focusDay: 1 },
    });
    assert.equal(weeklyRes.statusCode, 201, weeklyRes.body);
    assert.equal(weeklyRes.json().message.cardType, 'cohort_weekly_report');

    // 5. DSH MCP company_get_cohort_review respects enterprise & permission isolation
    await ensureDefaultCompanyRooms(db, entId, ownerId);
    const { token } = await issueDshGatewayToken(db, {
      enterpriseId: entId,
      instanceId: `mcp-r36-${suffix}`,
    });
    const dshSessionId = `sess-r36-${suffix}`;
    const roomId = weeklyRes.json().roomId as string;
    await db.insert(dshChatSessionBindings).values({
      enterpriseId: entId,
      roomId,
      roomKind: 'channel',
      roleKey: 'role_a03',
      dshSessionId,
      lastActorUserId: ownerId,
    });

    const mcpRes = await app.inject({
      method: 'POST',
      url: '/api/dsh/mcp',
      headers: {
        authorization: `Bearer ${token}`,
        'x-dofwd-session-id': dshSessionId,
      },
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'company_get_cohort_review', arguments: {} },
      },
    });
    assert.equal(mcpRes.statusCode, 200, mcpRes.body);
    const parsedMcp = JSON.parse(mcpRes.json().result.content[0].text);
    assert.equal(parsedMcp.latestComparison['1'].viewsMultiple, 1.8);

    // Negative RBAC test: member without analytics:view / channels:view is denied
    await assert.rejects(
      () =>
        executeCompanyMcpTool(
          { db, gateway, storage, chatEvents },
          {
            enterpriseId: entId,
            userId: ownerId,
            displayName: '无权成员',
            role: 'member',
            permissions: ['campaign:create'],
            roomId,
            roomKind: 'channel',
            roleKey: 'role_a03',
            isGroupSession: true,
            dshSessionId: 'sess-denied-r36',
          },
          'company_get_cohort_review',
          {},
        ),
      /权限|FORBIDDEN/,
    );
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
  }
});
