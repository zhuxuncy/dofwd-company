import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  campaignAssets,
  campaigns,
  createDb,
  dshChatSessionBindings,
  enterprises,
  loadRuntimeConfig,
  modelProviders,
  modelRequests,
  projects,
  users,
} from '@dofwd-company/db';
import { eq } from 'drizzle-orm';
import { buildApp } from '../app.js';
import type { CompanyDshManager } from '../dsh/manager.js';
import { executeCompanyMcpTool, type VerifiedMcpActor } from '../dsh/mcp.js';
import { filterVisibleSessions } from '../dsh/proxy.js';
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

test('REQ-066: session isolation, Auto-Pilot continuous advance, real cost attribution, live feed and artifact hydration', async () => {
  const config = loadRuntimeConfig();
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req066-test`,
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
      return { turnEnded: false, lastAssistantText: '', eventCount: 2 };
    },
    async getSessionActivityFeed(_entId: string, sid: string) {
      return {
        sessionId: sid,
        running: true,
        turnEnded: false,
        steps: [
          { seq: 1, kind: 'tool' as const, label: '全网搜索调研资料', detail: 'AI 效率痛点', status: 'done' as const },
          { seq: 2, kind: 'tool' as const, label: '抓取网页核验来源', status: 'running' as const },
        ],
        lastAssistantText: '',
        rawEventCount: 3,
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
        email: `req066-${suffix}@dofwd.local`,
        password: `Req066!${suffix}Aa`,
        displayName: 'REQ066 Owner',
      },
    });
    assert.equal(reg.statusCode, 201);
    const cookie = extractCookie(reg.headers);
    userId = reg.json().user.id as string;

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie },
      payload: { name: `REQ066 Co ${suffix}`, slug: `req066-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201);
    entId = entRes.json().enterprise.id as string;

    // 1. Create goal & start cycle planning
    const goalRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/goals`,
      headers: { cookie },
      payload: {
        title: '小红书作战室自动推进演练',
        objective: '验证 Auto-Pilot 连续推进至卡点、费用自动归因与会话隔离。',
        budgetCapRmb: 20,
        controlMode: 'checkpoint',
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
    const planSessionId = startRes.json().dshSessionId as string;

    // 2. Verify session isolation: roomKind='operating_hub', hidden from /threads AND filterVisibleSessions (even for owner)
    const [planBinding] = await db
      .select()
      .from(dshChatSessionBindings)
      .where(eq(dshChatSessionBindings.dshSessionId, planSessionId));
    assert.equal(planBinding?.roomKind, 'operating_hub');

    const threadsRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/threads`,
      headers: { cookie },
    });
    assert.equal(threadsRes.statusCode, 200);
    const threadSids = (threadsRes.json().threads as Array<{ dshSessionId: string }>).map(
      (t) => t.dshSessionId,
    );
    assert.equal(threadSids.includes(planSessionId), false);

    const visibleSessions = filterVisibleSessions(
      [{ id: planSessionId }, { id: 'normal-thread-1' }],
      [
        { dshSessionId: planSessionId, roomKind: 'operating_hub', ownerUserId: userId, visibility: 'team' },
        { dshSessionId: 'normal-thread-1', roomKind: 'thread', ownerUserId: userId, visibility: 'private' },
      ],
      { userId, role: 'owner' },
    );
    assert.deepEqual(visibleSessions.map((s) => s.id), ['normal-thread-1']);

    // 3. Coordinator proposes 4-node plan -> Auto-Pilot MUST automatically start node 1 (research)!
    const coordActor: VerifiedMcpActor = {
      enterpriseId: entId,
      userId,
      displayName: 'REQ066 Owner',
      role: 'owner',
      permissions: ['campaign:create', 'campaign:review', 'channels:manage', 'product:edit', 'analytics:view'],
      roleKey: 'role_a01',
      roomId: planBinding!.id,
      dshSessionId: planSessionId,
      roomKind: 'operating_hub',
      isGroupSession: true,
    };

    const planRes = (await executeCompanyMcpTool(mcpDeps, coordActor, 'company_propose_cycle_plan', {
      goalId,
      cycleId,
      expectedPlanVersion: 1,
      summary: '自动连续推进 4 步：调研 → 策略卡点 → 图文草稿 → 发布闸门',
      nodes: [
        { nodeKey: 'research', nodeKind: 'research', title: '痛点调研', ownerRoleKey: 'role_a02' },
        { nodeKey: 'strategy', nodeKind: 'strategy', title: '选题策略', dependsOn: ['research'], ownerRoleKey: 'coordinator' },
        { nodeKey: 'content', nodeKind: 'content_creation', title: '小红书图文草稿', dependsOn: ['strategy'], ownerRoleKey: 'role_a04' },
        { nodeKey: 'publish', nodeKind: 'publish_gate', title: '人工发布确认', dependsOn: ['content'], ownerRoleKey: 'coordinator' },
      ],
    })) as { nodes: Array<{ id: string; nodeKey: string }> };
    const idOf = (k: string) => planRes.nodes.find((n) => n.nodeKey === k)!.id;

    await waitFor(async () => {
      const d = await app.inject({
        method: 'GET',
        url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
        headers: { cookie },
      });
      const research = d.json().goal.nodes.find((n: { nodeKey: string }) => n.nodeKey === 'research');
      return research?.status === 'running';
    });

    // 4. Verify live feed endpoint works without wire field error
    const liveRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/operating-hub/nodes/${idOf('research')}/live`,
      headers: { cookie },
    });
    assert.equal(liveRes.statusCode, 200);
    assert.equal(liveRes.json().liveFeed.steps.length, 2);

    // 5. Real cost attribution: insert model_requests row with ¥1.25 while research is running
    const [provider] = await db
      .insert(modelProviders)
      .values({
        scope: 'enterprise',
        enterpriseId: entId,
        providerKind: 'openai_compatible',
        vendor: 'custom',
        name: `REQ066 Mock Provider ${suffix}`,
        defaultModel: 'mock-model',
        createdById: userId,
      })
      .returning();

    await db.insert(modelRequests).values({
      enterpriseId: entId,
      providerId: provider!.id,
      userId,
      requestId: `req066-cost-${suffix}`,
      purpose: 'dsh.openai-completions',
      model: 'mock-model',
      status: 'succeeded',
      inputTokens: 1000,
      outputTokens: 500,
      costMicroCny: 1_250_000, // ¥1.25
    });

    // Completing node 1 WITHOUT explicit costRmb must auto-attribute ¥1.25 AND auto-start node 2 (strategy)!
    const upd1 = (await executeCompanyMcpTool(mcpDeps, coordActor, 'company_update_operating_node_result', {
      nodeId: idOf('research'),
      status: 'completed',
      outputSummary: '痛点调研完成，输出 6 条痛点清单',
    })) as { node: { costRmb: number }; goalSpentRmb: number };
    assert.equal(upd1.node.costRmb, 1.25);
    assert.equal(upd1.goalSpentRmb, 1.25);

    await waitFor(async () => {
      const d = await app.inject({
        method: 'GET',
        url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
        headers: { cookie },
      });
      const strat = d.json().goal.nodes.find((n: { nodeKey: string }) => n.nodeKey === 'strategy');
      return strat?.status === 'running';
    });

    // 6. Strategy completes -> routes through A09 independent QA -> then forced to awaiting_human in checkpoint mode!
    const upd2 = (await executeCompanyMcpTool(mcpDeps, coordActor, 'company_update_operating_node_result', {
      nodeId: idOf('strategy'),
      status: 'completed',
      outputSummary: '本轮 2 篇职场场景选题',
    })) as { node: { status: string; qaStatus: string }; gateEnforced: boolean; qaDispatched?: boolean };
    assert.equal(upd2.gateEnforced, true);
    assert.equal(upd2.qaDispatched, true);
    assert.equal(upd2.node.qaStatus, 'pending');

    const stratQa = (await executeCompanyMcpTool(mcpDeps, coordActor, 'company_submit_node_qa_review', {
      nodeId: idOf('strategy'),
      score: 90,
      summary: '选题聚焦痛点且无违规',
    })) as { node: { status: string } };
    assert.equal(stratQa.node.status, 'awaiting_human');

    // Verify Level 1 goal list headline clearly tells the boss to review strategy
    const listRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/operating-hub/goals`,
      headers: { cookie },
    });
    const summary = listRes.json().goals[0];
    assert.equal(summary.nextActionState, 'awaiting_human');
    assert.ok(summary.actionHeadline.includes('选题策略'));

    // 7. Boss approves strategy with autoAdvance: true -> Auto-Pilot launches content_creation!
    const approveRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/nodes/${idOf('strategy')}/gate`,
      headers: { cookie },
      payload: { action: 'approve', note: '方案可以，自动出稿', autoAdvance: true },
    });
    assert.equal(approveRes.statusCode, 200);

    await waitFor(async () => {
      const d = await app.inject({
        method: 'GET',
        url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
        headers: { cookie },
      });
      const content = d.json().goal.nodes.find((n: { nodeKey: string }) => n.nodeKey === 'content');
      return content?.status === 'running';
    });

    // Verify content_creation prompt instructs autoRunAll: true
    const contentPrompt = prompted.find((p) => p.agentPreset === 'role-a04')?.prompt ?? '';
    assert.ok(contentPrompt.includes('autoRunAll: true'));

    // 8. Seed a campaign + asset linked to content_creation, verify hydrated gallery & publish_gate auto-stop
    const [proj] = await db.select().from(projects).where(eq(projects.enterpriseId, entId)).limit(1);
    const [camp] = await db
      .insert(campaigns)
      .values({
        enterpriseId: entId,
        projectCode: proj!.code,
        slug: `req066-camp-${suffix}`,
        title: '职场 AI 避坑指南',
        channel: 'xiaohongshu',
        adapterMode: 'manual',
        targetAudience: '职场新人',
        brief: '图文草稿测试',
        copyHeadline: '别再开 5 个 AI 窗口来回复制了',
        copyBody: '真实痛点对比正文',
        status: 'draft',
        createdByUserId: userId,
      })
      .returning();

    const [asset] = await db
      .insert(campaignAssets)
      .values({
        enterpriseId: entId,
        campaignId: camp!.id,
        kind: 'card',
        model: 'editorial-renderer',
        prompt: '封面图：职场痛点',
        aspectRatio: '3:4',
        objectKey: `test/req066-${suffix}.png`,
        mimeType: 'image/png',
        sizeBytes: 1234,
        sha256: `sha-${suffix}`,
        isCover: true,
        createdByUserId: userId,
      })
      .returning();

    await executeCompanyMcpTool(mcpDeps, coordActor, 'company_update_operating_node_result', {
      nodeId: idOf('content'),
      status: 'completed',
      outputSummary: '已产出一整套小红书图文草稿',
      artifactRefs: [{ kind: 'campaign', id: camp!.id, title: camp!.title }],
    });
    // A09 approves content draft -> unlocks publish_gate!
    await executeCompanyMcpTool(mcpDeps, coordActor, 'company_submit_node_qa_review', {
      nodeId: idOf('content'),
      score: 88,
      summary: '图文质量过关，事实准确',
    });

    // Auto-Pilot must advance to publish_gate and STOP at awaiting_human!
    await waitFor(async () => {
      const d = await app.inject({
        method: 'GET',
        url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
        headers: { cookie },
      });
      const pub = d.json().goal.nodes.find((n: { nodeKey: string }) => n.nodeKey === 'publish');
      return pub?.status === 'awaiting_human';
    });

    const contentLive = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/operating-hub/nodes/${idOf('content')}/live`,
      headers: { cookie },
    });
    assert.equal(contentLive.statusCode, 200);
    const hydrated = contentLive.json().hydratedArtifacts;
    assert.equal(hydrated.length, 1);
    assert.equal(hydrated[0].campaign.id, camp!.id);
    assert.equal(hydrated[0].campaign.assets[0].id, asset!.id);
    assert.ok(hydrated[0].campaign.assets[0].fileUrl.includes(`/campaigns/${camp!.id}/assets/${asset!.id}/file`));
  } finally {
    await chatEvents.close();
    await app.close();
    if (entId) await db.delete(enterprises).where(eq(enterprises.id, entId));
    if (userId) await db.delete(users).where(eq(users.id, userId));
    await redis.close();
    await dbHandle.close();
  }
});
