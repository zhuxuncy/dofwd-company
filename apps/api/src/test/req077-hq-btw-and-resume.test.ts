import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  createDb,
  enterprises,
  loadRuntimeConfig,
  operatingCycles,
  operatingGoals,
  operatingNodes,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { eq, inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { registerInterventionRoutes } from '../routes/interventions.js';
import { registerOperatingHubRoutes } from '../routes/operating-hub.js';
import {
  createWorkspaceItem,
} from '@dofwd-company/governance';
import { executeCompanyMcpTool, type VerifiedMcpActor } from '../dsh/mcp.js';
import {
  advanceOperatingCycleAutoPilot,
  getOperatingNodeLiveState,
  type OperatingHubDshRunner,
} from '../services/operating-hub-runner.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `expected cookie ${name} to be set`);
  return String(matched).split(';')[0]!;
}

test('REQ-077: /btw side-channel inquiry fallback, pause->resume auto-continuation & step_approval copy', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req077-test`,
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
    gatewayUrl: 'http://127.0.0.1:19999', // unreachable to force honest Chinese fallback
    registrationMode: 'open',
  });

  const suffix = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `req077-${suffix}@example.com`,
        password: 'Password123!',
        displayName: 'REQ077 Owner',
      },
    });
    assert.equal(regA.statusCode, 201, regA.body);
    createdUserIds.push(regA.json().user.id as string);
    const cookieA = cookieHeader(regA, 'dc_user_sid');

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: `REQ077 Co ${suffix}`, slug: `req077-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    const gRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/goals`,
      headers: { cookie: cookieA },
      payload: {
        title: 'REQ-077 总部大厅验证目标',
        objective: '验证旁路只读询问、暂停恢复自动续跑与每步确认提示语',
        budgetCapRmb: 60,
        controlMode: 'checkpoint',
      },
    });
    assert.equal(gRes.statusCode, 201, gRes.body);
    const goalId = gRes.json().goal.id as string;

    // 1. /btw inquiry when gateway fails must fall back honestly in Chinese (no raw 'active'), zero mutation
    const inqRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}/intervene`,
      headers: { cookie: cookieA },
      payload: { intent: 'inquiry', message: '现在做到哪一步了？' },
    });
    assert.equal(inqRes.statusCode, 200, inqRes.body);
    const inqBody = inqRes.json();
    assert.equal(inqBody.goalStatus, 'active');
    assert.equal(inqBody.controlRevision, 1);
    assert.ok(String(inqBody.intervention.responseSummary).includes('进行中'), inqBody.intervention.responseSummary);
    assert.ok(!String(inqBody.intervention.responseSummary).includes('「active」'), 'must not leak raw English active');

    // 2. step_approval gate message check
    const [cycle] = await dbHandle.db
      .insert(operatingCycles)
      .values({
        enterpriseId: entId,
        goalId,
        cycleNo: 1,
        stage: 'plan',
        planVersion: 1,
        status: 'active',
        phase: 'producing',
      })
      .returning();

    const [n1] = await dbHandle.db
      .insert(operatingNodes)
      .values({
        enterpriseId: entId,
        goalId,
        cycleId: cycle!.id,
        nodeKey: 'step_1',
        nodeKind: 'research',
        title: '已完成调研',
        description: 'done',
        ownerRoleKey: 'role_a02',
        status: 'completed',
        sortOrder: 0,
      })
      .returning();

    const [n2] = await dbHandle.db
      .insert(operatingNodes)
      .values({
        enterpriseId: entId,
        goalId,
        cycleId: cycle!.id,
        nodeKey: 'step_2',
        nodeKind: 'strategy',
        title: '待续跑策略节点',
        description: 'next',
        dependsOnJson: ['step_1'],
        ownerRoleKey: 'coordinator',
        status: 'pending',
        sortOrder: 1,
      })
      .returning();

    const launchedSessions: string[] = [];
    const mockDsh: OperatingHubDshRunner = {
      async createAndPromptSession(_entId, input) {
        launchedSessions.push(input.sessionId);
        return { sessionId: input.sessionId, workspaceId: 'ws-test', accepted: true };
      },
      async getSessionLatestTurnSummary() {
        return { turnEnded: false, lastAssistantText: '', eventCount: 1 };
      },
    };

    await dbHandle.db
      .update(operatingGoals)
      .set({ controlMode: 'step_approval' })
      .where(eq(operatingGoals.id, goalId));

    const gateRes = await advanceOperatingCycleAutoPilot(
      { db: dbHandle.db, dsh: mockDsh },
      { enterpriseId: entId, goalId, cycleId: cycle!.id, userId: createdUserIds[0]! },
    );
    assert.equal(gateRes.action, 'gated');
    assert.equal(gateRes.reason, 'step_approval');
    const [gatedRow] = await dbHandle.db
      .select({ outputSummary: operatingNodes.outputSummary })
      .from(operatingNodes)
      .where(eq(operatingNodes.id, n2!.id));
    assert.ok(
      gatedRow!.outputSummary.includes('当前为每步确认模式'),
      `unexpected step_approval message: ${gatedRow!.outputSummary}`,
    );

    // 3. Reset n2 to pending, pause goal, then verify resume via intervention route triggers auto-pilot!
    await dbHandle.db
      .update(operatingNodes)
      .set({ status: 'pending', outputSummary: '' })
      .where(eq(operatingNodes.id, n2!.id));
    await dbHandle.db
      .update(operatingGoals)
      .set({ controlMode: 'checkpoint', status: 'paused' })
      .where(eq(operatingGoals.id, goalId));

    const miniApp = Fastify();
    await miniApp.register(cookie, { secret: config.sessionSecret });
    const chatEventsStub = { publish: async () => undefined } as never;
    const mockGateway = {
      async infer() {
        return {
          request: {
            id: 'mock-req',
            enterpriseId: entId,
            providerId: 'mock-p',
            requestId: 'r1',
            purpose: 'operating_hub_btw_inquiry',
            model: 'mock',
            status: 'succeeded' as const,
            inputTokens: 10,
            outputTokens: 20,
            costMicroUsd: 0,
            finishReason: 'stop',
            responseText: '目前「已完成调研」已经做完，下一步「待续跑策略节点」正在等待恢复后启动。',
            errorMessage: null,
            createdAt: new Date().toISOString(),
            completedAt: new Date().toISOString(),
          },
          idempotent: false,
        };
      },
    };
    registerInterventionRoutes(miniApp, {
      db: dbHandle.db,
      redis,
      chatEvents: chatEventsStub,
      dsh: mockDsh,
      gateway: mockGateway,
    });
    registerOperatingHubRoutes(miniApp, {
      db: dbHandle.db,
      redis,
      dsh: mockDsh,
      chatEvents: chatEventsStub,
    });
    // Use mockGateway verification via real cookie session
    const btwRes = await miniApp.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}/intervene`,
      headers: { cookie: cookieA },
      payload: { intent: 'inquiry', message: '现在进展如何？' },
    });
    assert.equal(btwRes.statusCode, 200, btwRes.body);
    assert.equal(
      btwRes.json().intervention.responseSummary,
      '目前「已完成调研」已经做完，下一步「待续跑策略节点」正在等待恢复后启动。',
    );
    assert.equal(btwRes.json().goalStatus, 'paused', '/btw must NOT unpause a paused goal');

    // Path A: resume via POST /intervene
    const resumeRes = await miniApp.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}/intervene`,
      headers: { cookie: cookieA },
      payload: { intent: 'resume', message: '恢复继续跑' },
    });
    assert.equal(resumeRes.statusCode, 200, resumeRes.body);
    assert.equal(resumeRes.json().goalStatus, 'active');

    // Allow setImmediate wakeup to finish
    await new Promise((r) => setTimeout(r, 250));
    const [afterNode1] = await dbHandle.db
      .select({ status: operatingNodes.status })
      .from(operatingNodes)
      .where(eq(operatingNodes.id, n1!.id));
    const [afterNode2] = await dbHandle.db
      .select({ status: operatingNodes.status })
      .from(operatingNodes)
      .where(eq(operatingNodes.id, n2!.id));
    assert.equal(afterNode1!.status, 'completed', 'must never replay completed nodes');
    assert.equal(afterNode2!.status, 'running', 'intervene resume must auto-start next ready node');
    assert.equal(launchedSessions.length, 1);

    // Path B: pause -> reset n2 to pending -> resume via PATCH /goals/:goalId
    await dbHandle.db
      .update(operatingNodes)
      .set({ status: 'pending', outputSummary: '', dshSessionId: null })
      .where(eq(operatingNodes.id, n2!.id));
    await dbHandle.db
      .update(operatingGoals)
      .set({ status: 'paused' })
      .where(eq(operatingGoals.id, goalId));

    const patchResumeRes = await miniApp.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
      headers: { cookie: cookieA },
      payload: { status: 'active' },
    });
    assert.equal(patchResumeRes.statusCode, 200, patchResumeRes.body);
    assert.equal(patchResumeRes.json().goal.status, 'active');

    await new Promise((r) => setTimeout(r, 250));
    const [afterPatchNode1] = await dbHandle.db
      .select({ status: operatingNodes.status })
      .from(operatingNodes)
      .where(eq(operatingNodes.id, n1!.id));
    const [afterPatchNode2] = await dbHandle.db
      .select({ status: operatingNodes.status })
      .from(operatingNodes)
      .where(eq(operatingNodes.id, n2!.id));
    assert.equal(afterPatchNode1!.status, 'completed', 'PATCH resume must never replay completed nodes');
    assert.equal(afterPatchNode2!.status, 'running', 'PATCH resume must auto-start next ready node');
    assert.equal(launchedSessions.length, 2);

    // 4. Regression: A09 QA submit allowed (not blocked by REQ-047 advisory gate),
    // while A09 direct campaign writes and A03 QA submits remain strictly FORBIDDEN.
    const ownerUserId = createdUserIds[0]!;
    const a09Actor: VerifiedMcpActor = {
      enterpriseId: entId,
      userId: ownerUserId,
      displayName: 'Owner',
      role: 'owner',
      permissions: ['product:edit', 'campaign:create', 'campaign:review', 'analytics:view', 'budget:manage', 'governance:stop'],
      roomId: null,
      roomKind: 'operating_hub',
      roleKey: 'role_a09',
      isCoordinator: false,
      visibility: 'team',
      isGroupSession: true,
      dshSessionId: `ophub-qa-${randomUUID()}`,
    };
    const mcpDeps = {
      db: dbHandle.db,
      storage,
      gateway: mockGateway as never,
      chatEvents: chatEventsStub,
    };

    const qaOk = (await executeCompanyMcpTool(mcpDeps, a09Actor, 'company_submit_node_qa_review', {
      nodeId: n2!.id,
      score: 86,
      hasRedlineViolation: false,
      summary: 'A09 回归验证：证据完整且无红线问题',
    })) as { node: { qaStatus: string } };
    assert.equal(qaOk.node.qaStatus, 'approved');

    await assert.rejects(
      () =>
        executeCompanyMcpTool(mcpDeps, a09Actor, 'company_create_campaign_draft', {
          title: 'Should Be Blocked',
          channel: 'xiaohongshu',
          targetAudience: '职场人',
          brief: 'A09 不得绕过顾问门禁直接创建作品',
        }),
      /禁止直接调用写入工具/,
    );

    const a03Actor: VerifiedMcpActor = { ...a09Actor, roleKey: 'role_a03' };
    await assert.rejects(
      () =>
        executeCompanyMcpTool(mcpDeps, a03Actor, 'company_submit_node_qa_review', {
          nodeId: n2!.id,
          score: 90,
          summary: 'A03 不得冒充 A09 提交裁决',
        }),
      /禁止直接调用写入工具|仅 A09/,
    );

    // 5. Regression: operating_hub workspace save promotes to enterprise visibility;
    // operating_hub reads initiator's legacy private item; true group room stays 403.
    const savedWs = (await executeCompanyMcpTool(
      mcpDeps,
      { ...a09Actor, roleKey: 'role_a02', isCoordinator: false },
      'company_save_workspace_item',
      { title: '作战室调研报告', content: '下游与 A09 应可直接读取' },
    )) as { item: { id: string; visibility: string } };
    assert.equal(savedWs.item.visibility, 'enterprise');

    const legacyPrivate = await createWorkspaceItem(dbHandle.db, {
      enterpriseId: entId,
      viewer: { userId: ownerUserId, role: 'owner' },
      ownerType: 'human',
      itemType: 'note',
      title: '历史私有调研稿',
      summary: '遗留 private',
      content: '仅发起人历史节点产物',
      tags: ['legacy'],
    });
    assert.equal(legacyPrivate.visibility, 'private');

    const opReadLegacy = (await executeCompanyMcpTool(
      mcpDeps,
      a09Actor,
      'company_read_workspace_item',
      { itemId: legacyPrivate.id },
    )) as { item: { id: string } };
    assert.equal(opReadLegacy.item.id, legacyPrivate.id);

    const groupActor: VerifiedMcpActor = {
      ...a09Actor,
      roomKind: 'group',
      roleKey: 'role_a04',
    };
    await assert.rejects(
      () =>
        executeCompanyMcpTool(mcpDeps, groupActor, 'company_read_workspace_item', {
          itemId: legacyPrivate.id,
        }),
      /群聊上下文禁止读取/,
    );

    // 6. Regression: getOperatingNodeLiveState fetches qaLiveFeed and auto-escalates stalled QA.
    const qaSessionId = `ophub-qa-stall-${randomUUID()}`;
    const authorSessionId = `ophub-author-${randomUUID()}`;
    await dbHandle.db
      .update(operatingNodes)
      .set({
        status: 'running',
        qaStatus: 'pending',
        dshSessionId: authorSessionId,
        outputSummary: '初稿已提交等待审查',
        inputContextJson: { activeQaSessionId: qaSessionId, previousDshSessionIds: [qaSessionId] },
      })
      .where(eq(operatingNodes.id, n2!.id));

    const stallDsh: OperatingHubDshRunner = {
      ...mockDsh,
      async getSessionActivityFeed(_entId, sid) {
        if (sid === qaSessionId) {
          return {
            sessionId: sid,
            running: false,
            turnEnded: true,
            steps: [{ seq: 1, kind: 'turn', label: 'AI 完成本轮执行', status: 'done' }],
            lastAssistantText: '审查会话意外结束，未提交正式裁决。',
            rawEventCount: 1,
          };
        }
        return {
          sessionId: sid,
          running: false,
          turnEnded: true,
          steps: [],
          lastAssistantText: '作者已完成初稿。',
          rawEventCount: 1,
        };
      },
    };

    const liveRes = await getOperatingNodeLiveState(
      { db: dbHandle.db, dsh: stallDsh, chatEvents: chatEventsStub },
      { enterpriseId: entId, nodeId: n2!.id, userId: ownerUserId },
    );
    assert.equal(liveRes.synced, true);
    assert.equal(liveRes.qaLiveFeed?.sessionId, qaSessionId);
    assert.equal(liveRes.node.status, 'awaiting_human');
    assert.equal(liveRes.node.qaStatus, 'escalated');
    assert.ok(liveRes.node.outputSummary.includes('系统自动升级'));

    await miniApp.close();
  } finally {
    await app.close();
    if (createdEntIds.length > 0) {
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await redis.close();
    await dbHandle.pool.end();
  }
});
