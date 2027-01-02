import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  campaigns,
  createDb,
  dshChatSessionBindings,
  enterprises,
  loadRuntimeConfig,
  operatingCycles,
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

test('REQ-070: rolling parallel cycles, concurrency guards, global dashboard monitoring, and clean cascade delete', async () => {
  const config = loadRuntimeConfig();
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req070-test`,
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
        running: false,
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
        email: `req070-${suffix}@dofwd.local`,
        password: `Req070!${suffix}Aa`,
        displayName: 'REQ070 Owner',
      },
    });
    assert.equal(reg.statusCode, 201);
    const cookie = extractCookie(reg.headers);
    userId = reg.json().user.id as string;

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie },
      payload: { name: `REQ070 Co ${suffix}`, slug: `req070-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201);
    entId = entRes.json().enterprise.id as string;

    const [proj] = await db.select().from(projects).where(eq(projects.enterpriseId, entId)).limit(1);
    const [camp] = await db
      .insert(campaigns)
      .values({
        enterpriseId: entId,
        projectCode: proj!.code,
        slug: `req070-camp-${suffix}`,
        title: `第 1 批小红书稿件 ${suffix}`,
        channel: 'xiaohongshu',
        adapterMode: 'manual',
        targetAudience: '职场人群',
        brief: '滚动并行排期测试草稿',
        status: 'published',
        publishedUrl: 'https://www.xiaohongshu.com/explore/req070post1',
        createdByUserId: userId,
      })
      .returning();

    // Create goal with rollingIntervalDays=3, maxConcurrentCycles=2
    const goalRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/goals`,
      headers: { cookie },
      payload: {
        title: 'REQ-070 双轨滚动测试目标',
        objective: '第 1 轮进入观察期后自动滚动开启第 2 轮并行调研',
        controlMode: 'checkpoint',
        budgetCapRmb: 50,
        reviewIntervalDays: 7,
        rollingIntervalDays: 3,
        maxConcurrentCycles: 2,
      },
    });
    assert.equal(goalRes.statusCode, 201);
    const goalId = goalRes.json().goal.id as string;
    assert.equal(goalRes.json().goal.rollingIntervalDays, 3);
    assert.equal(goalRes.json().goal.maxConcurrentCycles, 2);

    // Start Cycle 1
    const start1 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}/cycles/start`,
      headers: { cookie },
      payload: { dispatchAi: false },
    });
    assert.equal(start1.statusCode, 201);
    const cycle1Id = start1.json().cycle.id as string;
    const planSid1 = start1.json().dshSessionId as string;

    // While Cycle 1 is still 'producing', manual rolling start MUST be rejected with 409
    const blockedWhileProducing = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}/cycles/rolling`,
      headers: { cookie },
      payload: { dispatchAi: false },
    });
    assert.equal(blockedWhileProducing.statusCode, 409);

    const [binding1] = await db
      .select()
      .from(dshChatSessionBindings)
      .where(eq(dshChatSessionBindings.dshSessionId, planSid1));

    const actor: VerifiedMcpActor = {
      enterpriseId: entId,
      userId,
      displayName: 'REQ070 Owner',
      role: 'owner',
      permissions: ['campaign:create', 'campaign:review', 'channels:manage', 'product:edit', 'analytics:view'],
      roleKey: 'role_a01',
      roomId: binding1!.id,
      dshSessionId: planSid1,
      roomKind: 'operating_hub',
      isGroupSession: true,
    };

    await executeCompanyMcpTool(mcpDeps, actor, 'company_propose_cycle_plan', {
      goalId,
      cycleId: cycle1Id,
      expectedPlanVersion: 1,
      summary: '第 1 轮复盘观察',
      nodes: [
        { nodeKey: 'review', nodeKind: 'data_review', title: '7天复盘', ownerRoleKey: 'role_a05', dependsOn: [] },
      ],
    });

    const [reviewNode] = await db
      .select()
      .from(operatingNodes)
      .where(and(eq(operatingNodes.cycleId, cycle1Id), eq(operatingNodes.nodeKey, 'review')));
    assert.ok(reviewNode);

    // Wait for the setImmediate auto-pilot launched by company_propose_cycle_plan to settle
    // before transitioning the review node to 'watching'.
    const settleDeadline = Date.now() + 2000;
    while (Date.now() < settleDeadline) {
      const [latestReview] = await db
        .select({ status: operatingNodes.status })
        .from(operatingNodes)
        .where(eq(operatingNodes.id, reviewNode!.id));
      if (latestReview?.status === 'running') break;
      await new Promise((r) => setTimeout(r, 20));
    }

    // Put review node into watching (await_publish_url) -> campaign already has publishedUrl -> switches Cycle 1 to 'observing'
    await executeCompanyMcpTool(mcpDeps, actor, 'company_put_node_into_watch', {
      nodeId: reviewNode!.id,
      watchType: 'await_publish_url',
      waitingReason: '等待发布链接',
      campaignIds: [camp!.id],
      observationDays: 7,
    });

    const obsEval = await evaluateOperatingHubWatches(db, { enterpriseId: entId, goalId, trigger: 'publish_url' });
    assert.equal(obsEval.briefingsCreated, 1);

    const [c1Updated] = await db.select().from(operatingCycles).where(eq(operatingCycles.id, cycle1Id));
    assert.equal(c1Updated!.phase, 'observing');
    assert.ok(c1Updated!.publishedAt);

    // Simulate +4 days elapsed -> evaluator emits 'start_rolling_cycle'
    const plus4d = new Date(c1Updated!.publishedAt!.getTime() + 4 * 24 * 60 * 60 * 1000);
    const rollEval = await evaluateOperatingHubWatches(db, { enterpriseId: entId, goalId, trigger: 'timer', now: plus4d });
    assert.ok(rollEval.wakeups.some((w) => w.action === 'start_rolling_cycle' && w.sourceCycleId === cycle1Id));

    // Manual trigger POST /cycles/rolling succeeds and links parentCycleId = cycle1Id
    const rollRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}/cycles/rolling`,
      headers: { cookie },
      payload: { dispatchAi: false },
    });
    assert.equal(rollRes.statusCode, 201);
    const cycle2 = rollRes.json().cycle as { id: string; cycleNo: number; phase: string; parentCycleId: string };
    assert.equal(cycle2.cycleNo, 2);
    assert.equal(cycle2.phase, 'producing');
    assert.equal(cycle2.parentCycleId, cycle1Id);

    // Attempting a 3rd rolling cycle hits maxConcurrentCycles=2 guard (409)
    const blockedCap = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}/cycles/rolling`,
      headers: { cookie },
      payload: { dispatchAi: false },
    });
    assert.equal(blockedCap.statusCode, 409);

    // Dashboard exposes global liveWorkforce, recentBriefings, and activeCycles
    const dashRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/operating-hub/dashboard`,
      headers: { cookie },
    });
    assert.equal(dashRes.statusCode, 200);
    const dash = dashRes.json();
    assert.equal(dash.liveWorkforce.producingCycleCount, 1);
    assert.equal(dash.liveWorkforce.observingCycleCount, 1);
    assert.equal(dash.liveWorkforce.watchingNodeCount, 1);
    assert.ok(dash.recentBriefings.length >= 1);

    // Archive and reset any running nodes, then permanently delete -> zero leftover bindings
    await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
      headers: { cookie },
      payload: { status: 'archived' },
    });
    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
      headers: { cookie },
    });
    for (const n of detailRes.json().goal.nodes as Array<{ id: string; status: string }>) {
      if (n.status === 'running') {
        await app.inject({
          method: 'POST',
          url: `/api/enterprises/${entId}/operating-hub/nodes/${n.id}/reset`,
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

    const remBindings = await db
      .select()
      .from(dshChatSessionBindings)
      .where(and(eq(dshChatSessionBindings.enterpriseId, entId), eq(dshChatSessionBindings.roomKind, 'operating_hub')));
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
