import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  campaigns,
  createDb,
  dshChatSessionBindings,
  enterprises,
  loadRuntimeConfig,
  operatingCompanyBriefings,
  operatingNodeReviews,
  operatingNodes,
  projects,
  users,
} from '@dofwd-company/db';
import { evaluateOperatingHubWatches } from '@dofwd-company/governance';
import { and, eq } from 'drizzle-orm';
import { buildApp } from '../app.js';
import type { CompanyDshManager } from '../dsh/manager.js';
import { executeCompanyMcpTool, type VerifiedMcpActor } from '../dsh/mcp.js';
import { ChatEventBus } from '../services/chat-events.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function extractCookie(headers: Record<string, unknown>): string {
  const raw = headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  return String(list.find((item) => String(item).startsWith('dc_user_sid=')) ?? '').split(';')[0]!;
}

async function waitFor(fn: () => Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

test('REQ-069: two-tier A09/A01 QA loop, watching window + 24h reminder + T+7 auto-next-cycle, SSE event, and cascade delete', async () => {
  const config = loadRuntimeConfig();
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req069-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });

  const prompted: Array<{ sessionId: string; agentPreset: string; prompt: string }> = [];
  const mockDsh = {
    async createAndPromptSession(
      _entId: string,
      input: { sessionId: string; agentPreset: string; prompt: string },
    ) {
      prompted.push(input);
      return { sessionId: input.sessionId, workspaceId: 'ws-mock', accepted: true };
    },
    async getSessionLatestTurnSummary() {
      return { turnEnded: false, lastAssistantText: '', eventCount: 1 };
    },
    async getSessionActivityFeed(_entId: string, sid: string) {
      return {
        sessionId: sid,
        running: true,
        turnEnded: false,
        steps: [],
        lastAssistantText: '',
        rawEventCount: 1,
      };
    },
    async listSessionImageAttachments() {
      return [];
    },
    async readSessionImageAttachment() {
      return { buffer: Buffer.alloc(0), mimeType: 'image/png', name: 'x.png' };
    },
    async close() {},
  } as unknown as CompanyDshManager;

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl: `http://127.0.0.1:${config.gatewayPort}`,
    runtimeMeta: { apiPort: config.apiPort, gatewayPort: config.gatewayPort, s3Bucket: config.s3Bucket },
    registrationMode: 'open',
    dshManager: mockDsh,
  });
  const chatEvents = new ChatEventBus(redis);
  const mcpDeps = {
    db,
    dsh: mockDsh,
    storage,
    chatEvents,
    gateway: {} as ModelGatewayClient,
  };

  const suffix = randomUUID().slice(0, 6);
  let entId: string | null = null;
  let userId: string | null = null;

  try {
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `req069-${suffix}@dofwd.local`,
        password: `Req069!${suffix}Aa`,
        displayName: 'REQ069 Owner',
      },
    });
    assert.equal(reg.statusCode, 201);
    const cookie = extractCookie(reg.headers);
    userId = reg.json().user.id as string;

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie },
      payload: { name: `REQ069 Co ${suffix}`, slug: `req069-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201);
    entId = entRes.json().enterprise.id as string;

    const [proj] = await db.select().from(projects).where(eq(projects.enterpriseId, entId)).limit(1);
    const [camp] = await db
      .insert(campaigns)
      .values({
        enterpriseId: entId,
        projectCode: proj!.code,
        slug: `req069-camp-${suffix}`,
        title: `REQ069 草稿 ${suffix}`,
        channel: 'xiaohongshu',
        adapterMode: 'manual',
        targetAudience: '职场人群',
        brief: '活体公司测试草稿',
        status: 'approved',
        createdByUserId: userId,
      })
      .returning();

    // 1. Create goal & start cycle
    const goalRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/goals`,
      headers: { cookie },
      payload: {
        title: '活体公司闭环验证目标',
        objective: '验证 A09 打回重做/升级仲裁、watching 等待观察、T+7 解锁复盘与自动开启下一轮',
        controlMode: 'async_auto',
        budgetCapRmb: 50,
        reviewIntervalDays: 7,
      },
    });
    assert.equal(goalRes.statusCode, 201);
    const goalId = goalRes.json().goal.id as string;

    const startRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}/cycles/start`,
      headers: { cookie },
      payload: { dispatchAi: true },
    });
    assert.equal(startRes.statusCode, 201);
    const cycleId = startRes.json().cycle.id as string;
    const planSid = startRes.json().dshSessionId as string;

    const [planBinding] = await db
      .select()
      .from(dshChatSessionBindings)
      .where(eq(dshChatSessionBindings.dshSessionId, planSid));

    const actor: VerifiedMcpActor = {
      enterpriseId: entId,
      userId,
      displayName: 'REQ069 Owner',
      role: 'owner',
      permissions: ['campaign:create', 'campaign:review', 'channels:manage', 'product:edit', 'analytics:view'],
      roleKey: 'role_a01',
      roomId: planBinding!.id,
      dshSessionId: planSid,
      roomKind: 'operating_hub',
      isGroupSession: true,
    };

    await executeCompanyMcpTool(mcpDeps, actor, 'company_propose_cycle_plan', {
      goalId,
      cycleId,
      expectedPlanVersion: 1,
      summary: '内容创作 → 复盘观察',
      nodes: [
        { nodeKey: 'content', nodeKind: 'content_creation', title: '制作图文', ownerRoleKey: 'role_a04', dependsOn: [] },
        { nodeKey: 'review', nodeKind: 'data_review', title: '7天复盘', ownerRoleKey: 'role_a05', dependsOn: ['content'] },
      ],
    });

    const getDetail = async () => {
      const r = await app.inject({
        method: 'GET',
        url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
        headers: { cookie },
      });
      assert.equal(r.statusCode, 200);
      return r.json().goal as {
        cycles: Array<{
          id: string;
          cycleNo: number;
          status: string;
          metricsSnapshotJson?: { planningSession?: { dshSessionId?: string } };
        }>;
        nodes: Array<{ id: string; nodeKey: string; status: string; qaStatus: string; qaRounds: number; qaScore: number | null; watchConditionJson: { type?: string; publishedAt?: string | null } }>;
        reviews: Array<{ verdict: string; score: number | null }>;
        briefings: Array<{ kind: string; dedupeKey: string | null }>;
        spentRmb: number;
      };
    };

    await waitFor(async () => {
      const g = await getDetail();
      return g.nodes.find((n) => n.nodeKey === 'content')?.status === 'running';
    });
    const contentId = (await getDetail()).nodes.find((n) => n.nodeKey === 'content')!.id;
    const reviewId = (await getDetail()).nodes.find((n) => n.nodeKey === 'review')!.id;

    // 2. A04 submits draft -> automatically triggers A09 QA review (qaStatus='pending', NOT completed!)
    const submitContent = (await executeCompanyMcpTool(
      mcpDeps,
      actor,
      'company_update_operating_node_result',
      {
        nodeId: contentId,
        status: 'completed',
        outputSummary: '初稿完成，含配图',
        artifactRefs: [{ kind: 'campaign', id: camp!.id, title: camp!.title }],
        costRmb: 1.5,
      },
    )) as { qaDispatched?: boolean; qaSessionId?: string; node?: { qaStatus: string; status: string } };
    assert.equal(submitContent.qaDispatched, true);
    assert.equal(submitContent.node?.qaStatus, 'pending');
    assert.equal(submitContent.node?.status, 'running');

    // A09 rejects round 1 (score 60) -> auto-returns to needs_revision + auto-rework dispatches content back to running
    const qaReject1 = (await executeCompanyMcpTool(
      mcpDeps,
      { ...actor, roleKey: 'role_a09', dshSessionId: submitContent.qaSessionId ?? actor.dshSessionId },
      'company_submit_node_qa_review',
      {
        nodeId: contentId,
        score: 60,
        findings: ['标题太像功能清单'],
        revisionInstructions: '改为真实职场痛点对比开场',
        summary: '未达 75 分线，打回重做',
        costRmb: 0.5,
      },
    )) as { outcome: { verdict: string; nextQaRounds: number } };
    assert.equal(qaReject1.outcome.verdict, 'rejected');
    assert.equal(qaReject1.outcome.nextQaRounds, 1);

    await waitFor(async () => {
      const g = await getDetail();
      return g.nodes.find((n) => n.nodeKey === 'content')?.status === 'running';
    });

    // A09 approves round 2 (score 88) -> marks completed, writes gm_summary briefing, counts QA cost, unlocks review
    const qaApprove = (await executeCompanyMcpTool(
      mcpDeps,
      { ...actor, roleKey: 'role_a09', dshSessionId: submitContent.qaSessionId ?? actor.dshSessionId },
      'company_submit_node_qa_review',
      {
        nodeId: contentId,
        score: 88,
        summary: '已改为痛点场景对比，事实准确',
        gmSummary: 'A01 总经理已汇总呈报，允许进入下一阶段',
        costRmb: 0.5,
      },
    )) as { outcome: { verdict: string; nextNodeStatus: string } };
    assert.equal(qaApprove.outcome.verdict, 'approved');
    assert.equal(qaApprove.outcome.nextNodeStatus, 'completed');

    // Wait for auto-pilot to finish launching downstream review node before putting it into watching
    await waitFor(async () => {
      const g = await getDetail();
      return g.nodes.find((n) => n.nodeKey === 'review')?.status === 'running';
    });

    const afterQa = await getDetail();
    assert.equal(afterQa.reviews.length, 2);
    assert.equal(afterQa.spentRmb, 2.5); // 1.5 node + 0.5 + 0.5 QA reviews
    assert.ok(afterQa.briefings.some((b) => b.kind === 'qa_review'));
    assert.ok(afterQa.briefings.some((b) => b.kind === 'gm_summary'));

    // 3. Put data_review node into watching ('await_publish_url')
    await executeCompanyMcpTool(mcpDeps, actor, 'company_put_node_into_watch', {
      nodeId: reviewId,
      watchType: 'await_publish_url',
      waitingReason: '等待发布小红书并回填真实链接',
      campaignIds: [camp!.id],
      observationDays: 7,
    });

    // Simulate >24h elapsed without publish URL -> generates exactly ONE daily reminder
    const plus25h = new Date(Date.now() + 25 * 60 * 60 * 1000);
    const r1 = await evaluateOperatingHubWatches(db, { enterpriseId: entId, goalId, trigger: 'timer', now: plus25h });
    assert.equal(r1.briefingsCreated, 1);
    const r1Dup = await evaluateOperatingHubWatches(db, { enterpriseId: entId, goalId, trigger: 'timer', now: plus25h });
    assert.equal(r1Dup.briefingsCreated, 0);

    // Backfill published URL -> immediately switches node to 'await_observation_window'
    await db
      .update(campaigns)
      .set({ publishedUrl: 'https://www.xiaohongshu.com/explore/req069test', status: 'published' })
      .where(eq(campaigns.id, camp!.id));

    const rPub = await evaluateOperatingHubWatches(db, { enterpriseId: entId, goalId, trigger: 'publish_url' });
    assert.equal(rPub.briefingsCreated, 1);
    const watchingState = (await getDetail()).nodes.find((n) => n.nodeKey === 'review')!;
    assert.equal(watchingState.watchConditionJson.type, 'await_observation_window');

    // Simulate T+8 days -> unlocks review node back to pending with wakeup action 'advance'
    const plus8d = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000);
    const rUnlock = await evaluateOperatingHubWatches(db, { enterpriseId: entId, goalId, trigger: 'timer', now: plus8d });
    assert.equal(rUnlock.wakeups.length, 1);
    assert.equal(rUnlock.wakeups[0]!.action, 'advance');
    assert.equal((await getDetail()).nodes.find((n) => n.nodeKey === 'review')?.status, 'pending');

    // Complete review & approve QA -> background triggerOperatingHubWatchWakeup auto-starts Cycle 2
    await executeCompanyMcpTool(mcpDeps, actor, 'company_update_operating_node_result', {
      nodeId: reviewId,
      status: 'completed',
      outputSummary: 'T+7 正式复盘完成',
    });
    await executeCompanyMcpTool(mcpDeps, { ...actor, roleKey: 'role_a09' }, 'company_submit_node_qa_review', {
      nodeId: reviewId,
      score: 90,
      summary: '复盘数据真实完整',
    });
    await waitFor(async () => {
      const g = await getDetail();
      const cycle2 = g.cycles.find((c) => c.cycleNo === 2);
      return (
        g.cycles.length === 2 &&
        Boolean(cycle2?.metricsSnapshotJson?.planningSession?.dshSessionId) &&
        g.briefings.some((b) => b.kind === 'cycle_auto_started')
      );
    });

    // 4. Archive goal, reset any running nodes, & delete -> verifies cascade cleanup of reviews, briefings, and ALL hidden session bindings
    await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
      headers: { cookie },
      payload: { status: 'archived' },
    });
    const preDeleteDetail = await getDetail();
    for (const node of preDeleteDetail.nodes) {
      if (node.status === 'running') {
        await app.inject({
          method: 'POST',
          url: `/api/enterprises/${entId}/operating-hub/nodes/${node.id}/reset`,
          headers: { cookie },
          payload: {},
        });
      }
    }

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
      headers: { cookie },
    });
    assert.equal(delRes.statusCode, 200);

    const [remReviews, remBriefings, remNodes, remBindings] = await Promise.all([
      db.select().from(operatingNodeReviews).where(eq(operatingNodeReviews.goalId, goalId)),
      db.select().from(operatingCompanyBriefings).where(eq(operatingCompanyBriefings.goalId, goalId)),
      db.select().from(operatingNodes).where(eq(operatingNodes.goalId, goalId)),
      db
        .select()
        .from(dshChatSessionBindings)
        .where(and(eq(dshChatSessionBindings.enterpriseId, entId), eq(dshChatSessionBindings.roomKind, 'operating_hub'))),
    ]);
    assert.equal(remReviews.length, 0);
    assert.equal(remBriefings.length, 0);
    assert.equal(remNodes.length, 0);
    assert.equal(remBindings.length, 0, `Remaining bindings: ${JSON.stringify(remBindings)}`);
  } finally {
    await chatEvents.close();
    await app.close();
    if (entId) await db.delete(enterprises).where(eq(enterprises.id, entId));
    if (userId) await db.delete(users).where(eq(users.id, userId));
    await redis.close();
    await dbHandle.close();
  }
});
