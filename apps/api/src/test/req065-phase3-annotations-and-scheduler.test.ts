import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  controlStops,
  createDb,
  dshChatSessionBindings,
  enterpriseMemberships,
  enterprises,
  experienceMemories,
  loadRuntimeConfig,
  operatingCycles,
  operatingNodes,
  users,
} from '@dofwd-company/db';
import { recoverDueOperatingHubCycles } from '@dofwd-company/governance';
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

test('REQ-065 Phase 3: annotations, replan diff, 3-strike revision fuse, L4 memory promotion and Worker idempotent cycle recovery', async () => {
  const config = loadRuntimeConfig();
  const dbHandle = createDb(config.databaseUrl);
  const { db } = dbHandle;
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req065p3-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });

  const prompted: Array<{ sessionId: string; prompt: string }> = [];
  const mockDsh = {
    async createAndPromptSession(
      _entId: string,
      input: { sessionId: string; agentPreset: string; prompt: string },
    ) {
      prompted.push(input);
      return { sessionId: input.sessionId, workspaceId: 'ws-mock', accepted: true };
    },
    async getSessionLatestTurnSummary() {
      return { turnEnded: true, lastAssistantText: 'ok', eventCount: 2 };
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
  const mcpDeps = { db, storage, chatEvents, gateway: {} as ModelGatewayClient };

  const suffix = randomUUID().slice(0, 6);
  let entId: string | null = null;
  const createdUsers: string[] = [];

  try {
    const regOwner = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `req065p3-o-${suffix}@dofwd.local`,
        password: `Req065p3!${suffix}Aa`,
        displayName: 'REQ065 P3 Owner',
      },
    });
    assert.equal(regOwner.statusCode, 201);
    const ownerCookie = extractCookie(regOwner.headers);
    const ownerId = regOwner.json().user.id as string;
    createdUsers.push(ownerId);

    const regMember = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `req065p3-m-${suffix}@dofwd.local`,
        password: `Req065p3!${suffix}Bb`,
        displayName: 'REQ065 P3 Member',
      },
    });
    assert.equal(regMember.statusCode, 201);
    const memberCookie = extractCookie(regMember.headers);
    const memberId = regMember.json().user.id as string;
    createdUsers.push(memberId);

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerCookie },
      payload: { name: `REQ065 P3 Co ${suffix}`, slug: `req065p3-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201);
    entId = entRes.json().enterprise.id as string;

    await db.insert(enterpriseMemberships).values({
      enterpriseId: entId,
      userId: memberId,
      role: 'member',
    });

    // Create goal + start cycle + propose initial 2-node plan
    const goalRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/goals`,
      headers: { cookie: ownerCookie },
      payload: {
        title: '小红书痛点内容迭代',
        objective: '验证真人批注触发动态改路线与长期原则沉淀。',
        budgetCapRmb: 50,
        reviewIntervalDays: 7,
      },
    });
    const goalId = goalRes.json().goal.id as string;

    const startRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}/cycles/start`,
      headers: { cookie: ownerCookie },
      payload: { dispatchAi: false },
    });
    const cycleId = startRes.json().cycle.id as string;
    const sessionId = startRes.json().dshSessionId as string;

    const [binding] = await db
      .select()
      .from(dshChatSessionBindings)
      .where(eq(dshChatSessionBindings.dshSessionId, sessionId));

    const coordActor: VerifiedMcpActor = {
      enterpriseId: entId,
      userId: ownerId,
      displayName: 'REQ065 P3 Owner',
      role: 'owner',
      permissions: ['campaign:create', 'campaign:review', 'channels:manage', 'product:edit', 'analytics:view'],
      roleKey: 'role_a01',
      roomId: binding!.id,
      dshSessionId: sessionId,
      roomKind: 'thread',
      isGroupSession: false,
    };

    const planRes = (await executeCompanyMcpTool(mcpDeps, coordActor, 'company_propose_cycle_plan', {
      goalId,
      cycleId,
      expectedPlanVersion: 1,
      summary: '初版 2 节点计划',
      nodes: [
        { nodeKey: 'strategy', nodeKind: 'strategy', title: '本周选题策略', ownerRoleKey: 'coordinator' },
        { nodeKey: 'content', nodeKind: 'content_creation', title: '图文草稿创作', dependsOn: ['strategy'], ownerRoleKey: 'role_a04' },
      ],
    })) as { nodes: Array<{ id: string; nodeKey: string }> };
    const strategyId = planRes.nodes.find((n) => n.nodeKey === 'strategy')!.id;
    const contentId = planRes.nodes.find((n) => n.nodeKey === 'content')!.id;

    // 1. Member can post `note`, forbidden from `correct` or `promoteAsPrinciple`
    const memberNote = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/annotations`,
      headers: { cookie: memberCookie },
      payload: { goalId, nodeId: strategyId, stance: 'note', content: '提醒关注评论区高频词' },
    });
    assert.equal(memberNote.statusCode, 201);
    assert.equal(memberNote.json().annotation.status, 'applied');

    const memberCorrect = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/annotations`,
      headers: { cookie: memberCookie },
      payload: { goalId, nodeId: strategyId, stance: 'correct', content: '普通成员越权纠偏' },
    });
    assert.equal(memberCorrect.statusCode, 403);

    const memberPrinciple = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/annotations`,
      headers: { cookie: memberCookie },
      payload: { goalId, stance: 'note', content: '普通成员越权写长期原则', promoteAsPrinciple: true },
    });
    assert.equal(memberPrinciple.statusCode, 403);

    // 2. Owner posts `correct` with `promoteAsPrinciple: true` -> acknowledged & principle injected
    const corr1Res = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/annotations`,
      headers: { cookie: ownerCookie },
      payload: {
        goalId,
        nodeId: strategyId,
        stance: 'correct',
        content: '别老写功能清单，先搜小红书职场痛点爆款再定选题。',
        promoteAsPrinciple: true,
        dispatchAi: true,
      },
    });
    assert.equal(corr1Res.statusCode, 201);
    assert.equal(corr1Res.json().principleAdded, true);
    assert.equal(corr1Res.json().annotation.status, 'acknowledged');
    assert.equal(prompted.length, 1);
    const ann1Id = corr1Res.json().annotation.id as string;

    const ctxAfter = (await executeCompanyMcpTool(mcpDeps, coordActor, 'company_get_operating_goal_context', {
      goalId,
    })) as { goal: { principles: string[] } };
    assert.ok(ctxAfter.goal.principles.includes('别老写功能清单，先搜小红书职场痛点爆款再定选题。'));

    // 3. Wrong expectedPlanVersion rejected (409), valid applyAnnotationReplan inserts node + marks downstream needs_revision
    await assert.rejects(
      () =>
        executeCompanyMcpTool(mcpDeps, coordActor, 'company_apply_annotation_replan', {
          goalId,
          cycleId,
          annotationId: ann1Id,
          expectedPlanVersion: 99,
          aiResponse: {
            understoodOpinion: '先做痛点调研',
            deviationDiagnosis: '缺少调研',
            plannedChangesSummary: '插入调研节点',
          },
          reason: '冲突测试',
        }),
      /冲突/,
    );

    const replan1 = (await executeCompanyMcpTool(mcpDeps, coordActor, 'company_apply_annotation_replan', {
      goalId,
      cycleId,
      annotationId: ann1Id,
      expectedPlanVersion: 2,
      aiResponse: {
        understoodOpinion: '停止罗列功能清单，改为从职场真实痛点切入',
        deviationDiagnosis: '初版缺少小红书爆款痛点调研步骤',
        plannedChangesSummary: '在选题前插入「爆款痛点调研」，并将「图文草稿创作」标为待修订重跑',
      },
      reason: '按老板批注增加痛点调研并重排下游',
      nodes: [
        { nodeKey: 'pain_research', nodeKind: 'research', title: '爆款痛点调研', ownerRoleKey: 'role_a02' },
        { nodeKey: 'strategy', nodeKind: 'strategy', title: '本周选题策略', dependsOn: ['pain_research'], ownerRoleKey: 'coordinator' },
        { nodeKey: 'content', nodeKind: 'content_creation', title: '图文草稿创作', dependsOn: ['strategy'], ownerRoleKey: 'role_a04' },
      ],
      markRevisionNodeKeys: ['content'],
    })) as {
      cycle: { planVersion: number };
      revision: { diffJson: { added: string[]; markedRevision: string[] } };
      annotation: { status: string; aiResponseJson: { understoodOpinion: string } };
    };
    assert.equal(replan1.cycle.planVersion, 3);
    assert.deepEqual(replan1.revision.diffJson.added, ['pain_research']);
    assert.deepEqual(replan1.revision.diffJson.markedRevision, ['content']);
    assert.equal(replan1.annotation.status, 'applied');
    assert.equal(replan1.annotation.aiResponseJson.understoodOpinion, '停止罗列功能清单，改为从职场真实痛点切入');

    // 4. Promote annotation into L4 experience_memories candidate with source traceability
    const promoteRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/operating-hub/annotations/${ann1Id}/promote-memory`,
      headers: { cookie: ownerCookie },
      payload: { category: 'marketing', title: '小红书拒绝功能清单' },
    });
    assert.equal(promoteRes.statusCode, 201);
    const memId = promoteRes.json().memory.id as string;
    const [memRow] = await db.select().from(experienceMemories).where(eq(experienceMemories.id, memId));
    assert.ok(memRow);
    assert.equal(memRow.status, 'candidate');
    assert.equal(memRow.sourceRef, `operating_hub:annotation:${ann1Id}`);

    // 5. 3-strike revision fuse on `content` node (currently revisionNo = 2 after replan1)
    // Apply 2 more revisions -> revisionNo becomes 4, then 4th attempt MUST trip fuse and pause goal!
    for (const expectedVer of [3, 4]) {
      await executeCompanyMcpTool(mcpDeps, coordActor, 'company_apply_annotation_replan', {
        goalId,
        cycleId,
        annotationId: ann1Id,
        expectedPlanVersion: expectedVer,
        aiResponse: { understoodOpinion: '继续调整', deviationDiagnosis: '细节偏差', plannedChangesSummary: '再次修订' },
        reason: `第 ${expectedVer} 次修订`,
        markRevisionNodeKeys: ['content'],
      });
    }
    await assert.rejects(
      () =>
        executeCompanyMcpTool(mcpDeps, coordActor, 'company_apply_annotation_replan', {
          goalId,
          cycleId,
          annotationId: ann1Id,
          expectedPlanVersion: 5,
          aiResponse: { understoodOpinion: '第4次调整', deviationDiagnosis: '反复偏差', plannedChangesSummary: '尝试再改' },
          reason: '触发熔断',
          markRevisionNodeKeys: ['content'],
        }),
      /3 次/,
    );
    const fusedGoalRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(fusedGoalRes.json().goal.status, 'paused');
    const fusedContent = fusedGoalRes.json().goal.nodes.find((n: { id: string }) => n.id === contentId);
    assert.equal(fusedContent.status, 'awaiting_human');

    // 6. Worker idempotent periodic cycle recovery
    await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/operating-hub/goals/${goalId}`,
      headers: { cookie: ownerCookie },
      payload: { status: 'active' },
    });
    await db
      .update(operatingNodes)
      .set({ status: 'completed' })
      .where(eq(operatingNodes.cycleId, cycleId));
    const pastDue = new Date(Date.now() - 60_000);
    await db
      .update(operatingCycles)
      .set({ nextReviewAt: pastDue })
      .where(eq(operatingCycles.id, cycleId));

    const sweep1 = await recoverDueOperatingHubCycles(db, 'test-worker-1');
    assert.equal(sweep1.length, 1);
    assert.equal(sweep1[0]!.action, 'advanced');
    const cycle2Id = sweep1[0]!.nextCycleId!;

    // Immediate second sweep must be a no-op (no duplicate cycles created)
    const sweep2 = await recoverDueOperatingHubCycles(db, 'test-worker-2');
    assert.equal(sweep2.filter((r) => r.goalId === goalId).length, 0);

    // Emergency control stop prevents Worker from advancing cycle 2 even when due
    await db.insert(controlStops).values({
      enterpriseId: entId,
      projectScope: '*',
      mode: 'stop',
      reason: '演练急停阻断 Worker',
      active: true,
      triggeredByUserId: ownerId,
      controlRevision: 1,
    });
    await db
      .update(operatingCycles)
      .set({ nextReviewAt: pastDue })
      .where(eq(operatingCycles.id, cycle2Id));
    const sweepStopped = await recoverDueOperatingHubCycles(db, 'test-worker-3');
    const hit = sweepStopped.find((r) => r.cycleId === cycle2Id);
    assert.equal(hit?.action, 'skipped_stop');
  } finally {
    await chatEvents.close();
    await app.close();
    if (entId) await db.delete(enterprises).where(eq(enterprises.id, entId));
    for (const uid of createdUsers) await db.delete(users).where(eq(users.id, uid));
    await redis.close();
    await dbHandle.close();
  }
});
