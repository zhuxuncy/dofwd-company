import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  auditLogs,
  createDb,
  dshChatSessionBindings,
  enterprises,
  loadRuntimeConfig,
  operatingCycles,
  operatingNodes,
  users,
} from '@dofwd-company/db';
import { and, eq } from 'drizzle-orm';
import { buildApp } from '../app.js';
import type { CompanyDshManager } from '../dsh/manager.js';
import { executeCompanyMcpTool, type VerifiedMcpActor } from '../dsh/mcp.js';
import { ChatEventBus } from '../services/chat-events.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import { advanceOperatingCycleAutoPilot } from '../services/operating-hub-runner.js';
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

test('REQ-068: goal deletion guards + cascade cleanup, node reset, and parallel DAG auto-pilot dispatch', async () => {
  const config = loadRuntimeConfig();
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req068-test`,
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
        email: `req068-${suffix}@dofwd.local`,
        password: `Req068!${suffix}Aa`,
        displayName: 'REQ068 Owner',
      },
    });
    assert.equal(reg.statusCode, 201);
    const cookie = extractCookie(reg.headers);
    userId = reg.json().user.id as string;

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie },
      payload: { name: `REQ068 Co ${suffix}`, slug: `req068-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201);
    entId = entRes.json().enterprise.id as string;

    // 1. Create goal and start cycle planning
    const goalRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/goals`,
      headers: { cookie },
      payload: {
        title: '并行测试目标',
        objective: '验证菱形并行 DAG 调度与完整删除生命周期',
        controlMode: 'async_auto',
        budgetCapRmb: 50,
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

    const [planBinding] = await db
      .select()
      .from(dshChatSessionBindings)
      .where(eq(dshChatSessionBindings.dshSessionId, planSessionId));
    assert.equal(planBinding?.roomKind, 'operating_hub');

    const actor: VerifiedMcpActor = {
      enterpriseId: entId,
      userId,
      displayName: 'REQ068 Owner',
      role: 'owner',
      permissions: ['campaign:create', 'campaign:review', 'channels:manage', 'product:edit', 'analytics:view'],
      roleKey: 'role_a01',
      roomId: planBinding!.id,
      dshSessionId: planSessionId,
      roomKind: 'operating_hub',
      isGroupSession: true,
    };

    // Propose diamond DAG: n1 -> [n2a, n2b] -> n3
    const planRes = (await executeCompanyMcpTool(
      mcpDeps,
      actor,
      'company_propose_cycle_plan',
      {
        goalId,
        cycleId,
        expectedPlanVersion: 1,
        summary: '菱形并行测试路线',
        nodes: [
          { nodeKey: 'n1', nodeKind: 'research', title: '痛点调研', ownerRoleKey: 'role_a02', dependsOn: [] },
          { nodeKey: 'n2a', nodeKind: 'content_creation', title: '草稿 A', ownerRoleKey: 'role_a04', dependsOn: ['n1'] },
          { nodeKey: 'n2b', nodeKind: 'content_creation', title: '草稿 B', ownerRoleKey: 'role_a04', dependsOn: ['n1'] },
          { nodeKey: 'n3', nodeKind: 'data_review', title: '汇总复盘', ownerRoleKey: 'role_a05', dependsOn: ['n2a', 'n2b'] },
        ],
      },
    )) as { cycle?: { id: string } };
    assert.ok(planRes.cycle?.id);

    const detailAfterPlan = async () => {
      const r = await app.inject({
        method: 'GET',
        url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
        headers: { cookie },
      });
      return r.json().goal as { nodes: Array<{ id: string; nodeKey: string; status: string; dshSessionId: string | null }> };
    };

    // Wait for n1 to start automatically
    await waitFor(async () => {
      const g = await detailAfterPlan();
      return g.nodes.find((n) => n.nodeKey === 'n1')?.status === 'running';
    });

    const nodeIdOf = async (key: string) => {
      const g = await detailAfterPlan();
      return g.nodes.find((n) => n.nodeKey === key)!.id;
    };

    // 2. Active goal MUST reject DELETE with 409
    const delActive = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
      headers: { cookie },
    });
    assert.equal(delActive.statusCode, 409);

    // 3. Complete n1 -> auto-pilot MUST launch n2a and n2b IN PARALLEL, leaving n3 pending
    const n1Id = await nodeIdOf('n1');
    const completeN1 = (await executeCompanyMcpTool(
      mcpDeps,
      actor,
      'company_update_operating_node_result',
      { nodeId: n1Id, status: 'completed', outputSummary: '调研完成' },
    )) as { node?: { status: string } };
    assert.equal(completeN1.node?.status, 'completed');

    await waitFor(async () => {
      const g = await detailAfterPlan();
      const s2a = g.nodes.find((n) => n.nodeKey === 'n2a')?.status;
      const s2b = g.nodes.find((n) => n.nodeKey === 'n2b')?.status;
      return s2a === 'running' && s2b === 'running';
    });
    const afterParallel = await detailAfterPlan();
    assert.equal(afterParallel.nodes.find((n) => n.nodeKey === 'n3')?.status, 'pending');

    // 4. Archive goal while n2a/n2b are running -> DELETE MUST still reject with 409
    const archiveRes = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
      headers: { cookie },
      payload: { status: 'archived' },
    });
    assert.equal(archiveRes.statusCode, 200);

    const delWhileRunning = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
      headers: { cookie },
    });
    assert.equal(delWhileRunning.statusCode, 409);

    // 5. Reset running nodes n2a & n2b back to pending, and verify resetting completed n1 fails with 409
    const resetCompleted = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/nodes/${n1Id}/reset`,
      headers: { cookie },
      payload: { reason: 'should fail' },
    });
    assert.equal(resetCompleted.statusCode, 409);

    const n2aId = await nodeIdOf('n2a');
    const n2bId = await nodeIdOf('n2b');
    const reset2a = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/nodes/${n2aId}/reset`,
      headers: { cookie },
      payload: { reason: '中止测试' },
    });
    assert.equal(reset2a.statusCode, 200);
    assert.equal(reset2a.json().node.status, 'pending');
    assert.equal(reset2a.json().node.dshSessionId, null);

    const reset2b = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/nodes/${n2bId}/reset`,
      headers: { cookie },
      payload: { reason: '中止测试' },
    });
    assert.equal(reset2b.statusCode, 200);

    // Re-activate briefly to verify advanceOperatingCycleAutoPilot returns startedNodeIds with length 2
    await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
      headers: { cookie },
      payload: { status: 'active' },
    });
    const parallelRun = await advanceOperatingCycleAutoPilot(
      { db, dsh: mockDsh },
      { enterpriseId: entId, goalId, cycleId, userId },
    );
    assert.equal(parallelRun.action, 'started');
    assert.equal(parallelRun.startedNodeIds?.length, 2);

    // Reset again, archive, and permanently delete goal
    await app.inject({ method: 'POST', url: `/api/enterprises/${entId}/operating-hub/nodes/${n2aId}/reset`, headers: { cookie }, payload: {} });
    await app.inject({ method: 'POST', url: `/api/enterprises/${entId}/operating-hub/nodes/${n2bId}/reset`, headers: { cookie }, payload: {} });
    await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
      headers: { cookie },
      payload: { status: 'archived' },
    });

    const delOk = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
      headers: { cookie },
    });
    assert.equal(delOk.statusCode, 200);
    assert.equal(delOk.json().deletedGoalId, goalId);
    assert.ok(delOk.json().cleanedSessionBindings >= 1);

    // Verify cascade cleanup + audit log + 404 on refetch
    const getDeleted = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
      headers: { cookie },
    });
    assert.equal(getDeleted.statusCode, 404);

    const remainingCycles = await db.select().from(operatingCycles).where(eq(operatingCycles.goalId, goalId));
    const remainingNodes = await db.select().from(operatingNodes).where(eq(operatingNodes.goalId, goalId));
    const remainingBindings = await db
      .select()
      .from(dshChatSessionBindings)
      .where(and(eq(dshChatSessionBindings.enterpriseId, entId), eq(dshChatSessionBindings.roomKind, 'operating_hub')));
    const delAudit = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.enterpriseId, entId), eq(auditLogs.action, 'operating_hub.goal.delete')));

    assert.equal(remainingCycles.length, 0);
    assert.equal(remainingNodes.length, 0);
    assert.equal(remainingBindings.length, 0);
    assert.equal(delAudit.length, 1);
  } finally {
    await chatEvents.close();
    await app.close();
    if (entId) await db.delete(enterprises).where(eq(enterprises.id, entId));
    if (userId) await db.delete(users).where(eq(users.id, userId));
    await redis.close();
    await dbHandle.close();
  }
});
