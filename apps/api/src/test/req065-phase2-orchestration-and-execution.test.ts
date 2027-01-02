import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  controlStops,
  createDb,
  dshChatSessionBindings,
  enterprises,
  loadRuntimeConfig,
  users,
} from '@dofwd-company/db';
import { eq } from 'drizzle-orm';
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

test('REQ-065 Phase 2: coordinator planning, MCP execution, checkpoint/publish gates, budget fuse and control stop guard', async () => {
  const config = loadRuntimeConfig();
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req065p2-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });

  const promptedCalls: Array<{ sessionId: string; agentPreset: string; prompt: string }> = [];
  const mockDsh = {
    async createAndPromptSession(
      _enterpriseId: string,
      input: { sessionId: string; agentPreset: string; prompt: string },
    ) {
      promptedCalls.push(input);
      return { sessionId: input.sessionId, workspaceId: 'ws-mock', accepted: true };
    },
    async getSessionLatestTurnSummary() {
      return { turnEnded: true, lastAssistantText: '模拟助手完成报告', eventCount: 4 };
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
  const gateway = {} as ModelGatewayClient;
  const mcpDeps = { db, storage, chatEvents, gateway };

  const suffix = randomUUID().slice(0, 6);
  let entId: string | null = null;
  let userId: string | null = null;

  try {
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `req065p2-${suffix}@dofwd.local`,
        password: `Req065p2!${suffix}Aa`,
        displayName: 'REQ065 P2 Owner',
      },
    });
    assert.equal(reg.statusCode, 201);
    const cookie = extractCookie(reg.headers);
    userId = reg.json().user.id as string;

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie },
      payload: { name: `REQ065 P2 Co ${suffix}`, slug: `req065p2-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201);
    entId = entRes.json().enterprise.id as string;

    // 1. Create checkpoint-mode Xiaohongshu growth goal with ¥10 budget cap
    const goalRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/goals`,
      headers: { cookie },
      payload: {
        title: '小红书图文增长闭环',
        objective: '每周产出 3 篇职场痛点场景图文，严守人工发布确认。',
        budgetCapRmb: 10,
        controlMode: 'checkpoint',
        principles: ['优先职场真实痛点场景'],
      },
    });
    assert.equal(goalRes.statusCode, 201);
    const goalId = goalRes.json().goal.id as string;

    // 2. Start cycle planning -> dispatches coordinator DSH session & creates team binding
    const startRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}/cycles/start`,
      headers: { cookie },
      payload: { dispatchAi: true },
    });
    assert.equal(startRes.statusCode, 201);
    const { cycle, dshSessionId: planSessionId, threadId: planThreadId, dispatched } = startRes.json();
    assert.equal(dispatched, true);
    assert.ok(planThreadId);
    assert.equal(promptedCalls.length, 1);
    assert.equal(promptedCalls[0]!.agentPreset, 'company-coordinator');

    const [binding] = await db
      .select()
      .from(dshChatSessionBindings)
      .where(eq(dshChatSessionBindings.dshSessionId, planSessionId));
    assert.ok(binding);
    assert.equal(binding.lastActorUserId, userId);

    const coordinatorActor: VerifiedMcpActor = {
      enterpriseId: entId,
      userId,
      displayName: 'REQ065 P2 Owner',
      role: 'owner',
      permissions: ['campaign:create', 'campaign:review', 'channels:manage', 'product:edit', 'analytics:view'],
      roleKey: 'role_a01',
      roomId: binding.id,
      dshSessionId: planSessionId,
      roomKind: 'thread',
      isGroupSession: false,
    };

    // 3. MCP company_get_operating_goal_context
    const ctx = (await executeCompanyMcpTool(mcpDeps, coordinatorActor, 'company_get_operating_goal_context', {
      goalId,
    })) as { goal: { principles: string[]; remainingBudgetRmb: number }; playbookExamples: unknown[] };
    assert.deepEqual(ctx.goal.principles, ['优先职场真实痛点场景']);
    assert.equal(ctx.goal.remainingBudgetRmb, 10);
    assert.ok(ctx.playbookExamples.length >= 3);

    // 4. Reject >10 nodes and wrong expectedPlanVersion (409)
    const eleven = Array.from({ length: 11 }, (_, i) => ({
      nodeKey: `n${i}`,
      nodeKind: 'custom',
      title: `节点 ${i}`,
    }));
    await assert.rejects(
      () =>
        executeCompanyMcpTool(mcpDeps, coordinatorActor, 'company_propose_cycle_plan', {
          goalId,
          cycleId: cycle.id,
          expectedPlanVersion: 1,
          summary: '超限测试',
          nodes: eleven,
        }),
      /10/,
    );

    await assert.rejects(
      () =>
        executeCompanyMcpTool(mcpDeps, coordinatorActor, 'company_propose_cycle_plan', {
          goalId,
          cycleId: cycle.id,
          expectedPlanVersion: 99,
          summary: '冲突测试',
          nodes: [{ nodeKey: 'res', nodeKind: 'research', title: '调研' }],
        }),
      /版本冲突/,
    );

    // 5. Propose valid 5-node Xiaohongshu growth DAG
    const planRes = (await executeCompanyMcpTool(mcpDeps, coordinatorActor, 'company_propose_cycle_plan', {
      goalId,
      cycleId: cycle.id,
      expectedPlanVersion: 1,
      summary: '先调研痛点，再出策略（卡点确认），然后创作草稿、人工发布并复盘。',
      nodes: [
        { nodeKey: 'research', nodeKind: 'research', title: '爆款痛点调研', ownerRoleKey: 'role_a02' },
        { nodeKey: 'strategy', nodeKind: 'strategy', title: '本轮选题策略', dependsOn: ['research'], ownerRoleKey: 'coordinator' },
        { nodeKey: 'content', nodeKind: 'content_creation', title: '图文草稿创作', dependsOn: ['strategy'], ownerRoleKey: 'role_a04' },
        { nodeKey: 'publish', nodeKind: 'publish_gate', title: '人工发布确认', dependsOn: ['content'], ownerRoleKey: 'coordinator' },
        { nodeKey: 'review', nodeKind: 'data_review', title: '同步数据复盘', dependsOn: ['publish'], ownerRoleKey: 'role_a05' },
      ],
    })) as { cycle: { planVersion: number }; nodes: Array<{ id: string; nodeKey: string }>; revision: { toVersion: number } };
    assert.equal(planRes.cycle.planVersion, 2);
    assert.equal(planRes.revision.toVersion, 2);
    assert.equal(planRes.nodes.length, 5);

    const idOf = (k: string) => planRes.nodes.find((n) => n.nodeKey === k)!.id;

    // 6. Execute node 1 (research) and write back whitebox result with cost ¥3
    const run1 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/nodes/${idOf('research')}/run`,
      headers: { cookie },
      payload: { dispatchAi: true },
    });
    assert.equal(run1.statusCode, 200);
    assert.equal(run1.json().awaitingHuman, false);
    assert.ok(run1.json().threadId);

    const upd1 = (await executeCompanyMcpTool(mcpDeps, coordinatorActor, 'company_update_operating_node_result', {
      nodeId: idOf('research'),
      status: 'completed',
      outputSummary: '提炼出 3 个高互动职场痛点方向',
      outputMetrics: { samplePosts: 18 },
      artifactRefs: [{ kind: 'workspace_item', id: 'ws-item-1', title: '小红书痛点调研报告' }],
      costRmb: 3,
    })) as { node: { status: string }; gateEnforced: boolean; goalSpentRmb: number };
    assert.equal(upd1.node.status, 'completed');
    assert.equal(upd1.gateEnforced, false);
    assert.equal(upd1.goalSpentRmb, 3);

    // 7. Checkpoint guardrail: strategy completed by AI MUST become awaiting_human, blocking content!
    const run2 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/nodes/${idOf('strategy')}/run`,
      headers: { cookie },
      payload: { dispatchAi: true },
    });
    assert.equal(run2.statusCode, 200);

    const upd2 = (await executeCompanyMcpTool(mcpDeps, coordinatorActor, 'company_update_operating_node_result', {
      nodeId: idOf('strategy'),
      status: 'completed',
      outputSummary: '建议本周产出 3 篇职场场景对比图文',
      costRmb: 1,
    })) as { node: { status: string }; gateEnforced: boolean };
    assert.equal(upd2.gateEnforced, true);
    assert.equal(upd2.node.status, 'awaiting_human');

    // Downstream content creation blocked while strategy awaits human approval
    const blockedContentRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/nodes/${idOf('content')}/run`,
      headers: { cookie },
      payload: { dispatchAi: true },
    });
    assert.equal(blockedContentRes.statusCode, 409);

    // Human approves strategy gate -> content becomes runnable
    const approveStrategy = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/nodes/${idOf('strategy')}/gate`,
      headers: { cookie },
      payload: { action: 'approve', note: '方向可以，按这个做' },
    });
    assert.equal(approveStrategy.statusCode, 200);
    assert.equal(approveStrategy.json().node.status, 'completed');

    // 8. Execute content and publish_gate (even if mode switches to async_auto, publish_gate never auto-completes!)
    await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
      headers: { cookie },
      payload: { controlMode: 'async_auto' },
    });

    await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/nodes/${idOf('content')}/run`,
      headers: { cookie },
      payload: { dispatchAi: true },
    });
    await executeCompanyMcpTool(mcpDeps, coordinatorActor, 'company_update_operating_node_result', {
      nodeId: idOf('content'),
      status: 'completed',
      outputSummary: '已完成 3 篇小红书图文草稿',
      costRmb: 2,
    });

    const runPublish = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/nodes/${idOf('publish')}/run`,
      headers: { cookie },
      payload: { dispatchAi: true },
    });
    assert.equal(runPublish.statusCode, 200);
    assert.equal(runPublish.json().awaitingHuman, true);
    assert.equal(runPublish.json().node.status, 'awaiting_human');
    assert.equal(runPublish.json().dispatched, false);

    // Even if AI attempts to force-complete publish_gate, backend keeps it awaiting_human
    const forcePub = (await executeCompanyMcpTool(mcpDeps, coordinatorActor, 'company_update_operating_node_result', {
      nodeId: idOf('publish'),
      status: 'completed',
      outputSummary: 'AI 尝试代发',
    })) as { node: { status: string }; gateEnforced: boolean };
    assert.equal(forcePub.gateEnforced, true);
    assert.equal(forcePub.node.status, 'awaiting_human');

    // 9. Budget fuse: node cost pushes spentRmb to ¥10 (>= budgetCapRmb ¥10) -> auto-paused!
    const fuseRes = (await executeCompanyMcpTool(mcpDeps, coordinatorActor, 'company_update_operating_node_result', {
      nodeId: idOf('review'),
      status: 'pending' as never,
    }).catch(() => null));
    void fuseRes;
    const updBudget = (await executeCompanyMcpTool(mcpDeps, coordinatorActor, 'company_update_operating_node_result', {
      nodeId: idOf('content'),
      status: 'completed',
      costRmb: 6, // total 3 + 1 + 6 = 10 == cap
    })) as { budgetFuseTripped: boolean; goalSpentRmb: number };
    assert.equal(updBudget.budgetFuseTripped, true);
    assert.equal(updBudget.goalSpentRmb, 10);

    const afterFuseGoal = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
      headers: { cookie },
    });
    assert.equal(afterFuseGoal.json().goal.status, 'paused');

    // Approve publish gate, then verify controlStops blocks starting a new cycle even after resuming
    await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/nodes/${idOf('publish')}/gate`,
      headers: { cookie },
      payload: { action: 'approve', note: '已手动发布' },
    });
    await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
      headers: { cookie },
      payload: { status: 'active', budgetCapRmb: 50 },
    });

    await db.insert(controlStops).values({
      enterpriseId: entId,
      projectScope: '*',
      mode: 'stop',
      reason: '演练紧急停派',
      active: true,
      triggeredByUserId: userId,
      controlRevision: 1,
    });

    const stoppedRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}/cycles/start`,
      headers: { cookie },
      payload: { forceNew: true },
    });
    assert.equal(stoppedRes.statusCode, 403);
  } finally {
    await chatEvents.close();
    await app.close();
    if (entId) await db.delete(enterprises).where(eq(enterprises.id, entId));
    if (userId) await db.delete(users).where(eq(users.id, userId));
    await redis.close();
    await dbHandle.close();
  }
});
