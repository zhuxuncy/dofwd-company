import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  campaigns,
  createDb,
  dshChatSessionBindings,
  enterprises,
  loadRuntimeConfig,
  projects,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { eq, inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { renderCompanyCordisPatchYaml } from '../dsh/config.js';
import { executeCompanyMcpTool, type VerifiedMcpActor } from '../dsh/mcp.js';
import { ChatEventBus } from '../services/chat-events.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `expected cookie ${name} to be set`);
  return String(matched).split(';')[0]!;
}

test('REQ-072: A04 capability packs, single server read path, policy confirmation idempotency, copy-hash gate & zero-trust executionMode', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req072-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });
  const chatEvents = new ChatEventBus(redis);
  const gatewayStub = {} as unknown as ModelGatewayClient;

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl: 'http://127.0.0.1:3202',
    registrationMode: 'open',
  });

  const suffix = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    // 1. DSH preset check: role-a04 omits local skill-filesystem/tool-skill, other roles keep them.
    const patchYaml = renderCompanyCordisPatchYaml({
      enterpriseId: '00000000-0000-0000-0000-000000000001',
      gatewayBaseUrl: 'http://127.0.0.1:3202/v1',
      mcpUrl: 'http://127.0.0.1:3200/api/dsh/mcp',
      enableCompanyPlugin: true,
      models: [],
    });
    assert.ok(patchYaml.includes("catalogVersion: '11'"));
    const a04Start = patchYaml.indexOf('id: "preset-role-a04"');
    const a05Start = patchYaml.indexOf('id: "preset-role-a05"');
    assert.ok(a04Start > -1 && a05Start > a04Start);
    const a04Block = patchYaml.slice(a04Start, a05Start);
    const a05Block = patchYaml.slice(a05Start);
    assert.ok(!a04Block.includes('@deepseek-ai/dsh-skill-filesystem'), 'role-a04 must not mount local skill-filesystem');
    assert.ok(!a04Block.includes('@deepseek-ai/dsh-tool-skill'), 'role-a04 must not mount local tool-skill');
    assert.ok(a05Block.includes('@deepseek-ai/dsh-skill-filesystem'), 'non-A04 roles must keep local skill-filesystem');
    assert.ok(a05Block.includes('@deepseek-ai/dsh-tool-skill'), 'non-A04 roles must keep local tool-skill');

    // Setup two isolated enterprises.
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `req072-a-${suffix}@example.com`, password: 'Password123!', displayName: 'Owner A' },
    });
    assert.equal(regA.statusCode, 201, regA.body);
    const ownerAId = regA.json().user.id as string;
    createdUserIds.push(ownerAId);
    const cookieA = cookieHeader(regA, 'dc_user_sid');

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `req072-b-${suffix}@example.com`, password: 'Password123!', displayName: 'Owner B' },
    });
    assert.equal(regB.statusCode, 201, regB.body);
    const ownerBId = regB.json().user.id as string;
    createdUserIds.push(ownerBId);
    const cookieB = cookieHeader(regB, 'dc_user_sid');

    const entARes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: `REQ072 Co A ${suffix}`, slug: `req072-a-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entARes.statusCode, 201, entARes.body);
    const entAId = entARes.json().enterprise.id as string;
    const actRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/control/activate-recommended`,
      headers: { cookie: cookieA },
      payload: {},
    });
    assert.equal(actRes.statusCode, 200, actRes.body);
    const [projA] = await dbHandle.db
      .select({ code: projects.code })
      .from(projects)
      .where(eq(projects.enterpriseId, entAId))
      .limit(1);
    assert.ok(projA?.code, 'expected default project for enterprise A');
    const projectCode = projA.code;
    createdEntIds.push(entAId);

    const entBRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieB },
      payload: { name: `REQ072 Co B ${suffix}`, slug: `req072-b-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entBRes.statusCode, 201, entBRes.body);
    const entBId = entBRes.json().enterprise.id as string;
    createdEntIds.push(entBId);

    // Register a thread binding (interactive) and an operating_hub binding (autonomous).
    const threadRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/threads`,
      headers: { cookie: cookieA },
      payload: {
        dshSessionId: `thread-req072-${suffix}`,
        title: 'REQ072 Thread',
        visibility: 'team',
      },
    });
    assert.equal(threadRes.statusCode, 201, threadRes.body);
    const threadId = threadRes.json().thread.id as string;
    const threadSid = threadRes.json().thread.dshSessionId as string;

    const opHubSid = `ophub-req072-${suffix}`;
    await dbHandle.db.insert(dshChatSessionBindings).values({
      enterpriseId: entAId,
      roomKind: 'operating_hub',
      dshSessionId: opHubSid,
      roleKey: 'role_a04',
      lastActorUserId: ownerAId,
      visibility: 'team',
    });

    const mcpDeps = { db: dbHandle.db, gateway: gatewayStub, storage, chatEvents };

    const makeActor = (roomKind: string, dshSessionId: string): VerifiedMcpActor => ({
      enterpriseId: entAId,
      userId: ownerAId,
      displayName: 'Owner A',
      role: 'owner',
      permissions: ['product:edit', 'members:manage', 'campaign:create', 'campaign:review', 'channels:manage'],
      roomId: null,
      roomKind,
      roleKey: 'role_a04',
      isCoordinator: false,
      visibility: 'team',
      isGroupSession: true,
      dshSessionId,
    });
    const threadActor = makeActor('thread', threadSid);
    const opHubActor = makeActor('operating_hub', opHubSid);

    // 2. Both packs active & disabling XHS does not break WeChat OA's shared skill read.
    const listRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entAId}/capabilities`,
      headers: { cookie: cookieA },
    });
    assert.equal(listRes.statusCode, 200, listRes.body);
    assert.equal(listRes.json().capabilities.length, 2);

    const disableXhs = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entAId}/capabilities/content.xhs`,
      headers: { cookie: cookieA },
      payload: { enabled: false },
    });
    assert.equal(disableXhs.statusCode, 200, disableXhs.body);

    // Disabled XHS rejects skill load; WeChat OA still loads shared humanize skill.
    await assert.rejects(() =>
      executeCompanyMcpTool(mcpDeps, threadActor, 'company_load_capability_skill', {
        capabilityId: 'content.xhs',
        skillKey: 'content.humanize_polish',
      }),
    );
    const sharedLoad = (await executeCompanyMcpTool(
      mcpDeps,
      threadActor,
      'company_load_capability_skill',
      { capabilityId: 'content.wechat_oa', skillKey: 'content.humanize_polish', runId: `run-${suffix}` },
    )) as { skillKey: string; instructions: string };
    assert.equal(sharedLoad.skillKey, 'content.humanize_polish');
    assert.ok(sharedLoad.instructions.length > 10);

    // Re-enable XHS, then disable shared optional skill -> real-time FORBIDDEN immediately.
    await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entAId}/capabilities/content.xhs`,
      headers: { cookie: cookieA },
      payload: { enabled: true },
    });
    await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entAId}/skills/official/content.humanize_polish`,
      headers: { cookie: cookieA },
      payload: { enabled: false },
    });
    await assert.rejects(() =>
      executeCompanyMcpTool(mcpDeps, threadActor, 'company_load_capability_skill', {
        capabilityId: 'content.xhs',
        skillKey: 'content.humanize_polish',
      }),
    );

    // Disable required XHS skill -> load fails with missing required message.
    await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entAId}/skills/official/content.xiaohongshu_note`,
      headers: { cookie: cookieA },
      payload: { enabled: false },
    });
    await assert.rejects(
      () =>
        executeCompanyMcpTool(mcpDeps, threadActor, 'company_load_capability_skill', {
          capabilityId: 'content.xhs',
          skillKey: 'content.social_card_design',
        }),
      (err: unknown) => err instanceof Error && err.message.includes('必需技能'),
    );
    // Re-enable required XHS skill.
    await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entAId}/skills/official/content.xiaohongshu_note`,
      headers: { cookie: cookieA },
      payload: { enabled: true },
    });

    // 3. Policy proposal + confirmation gate: idempotency, conflict check, cross-channel & cross-enterprise isolation.
    const prop = (await executeCompanyMcpTool(
      mcpDeps,
      threadActor,
      'company_propose_capability_policy',
      {
        capabilityId: 'content.xhs',
        title: '小红书默认输出 5 个候选标题',
        rationale: '用户明确要求以后每次出 5 个标题',
        when: { channel: 'xiaohongshu', needsNewVisual: true },
        change: { candidateTitleCount: 5, confirmCopyBeforeVisual: true },
      },
    )) as { proposalId: string; contentSha256: string };

    const gateRes = (await executeCompanyMcpTool(
      mcpDeps,
      threadActor,
      'company_request_human_confirmation',
      {
        actionType: 'capability_policy_apply',
        title: '小红书工作方式调整',
        summary: '确认后小红书新配图任务将默认给出 5 个候选标题',
        payload: { proposalId: prop.proposalId, expectedSha256: prop.contentSha256 },
      },
    )) as { gateId: string };

    // Draft a second concurrent proposal based on R0 to verify optimistic concurrency rejection later.
    const staleProp = (await executeCompanyMcpTool(
      mcpDeps,
      threadActor,
      'company_propose_capability_policy',
      {
        capabilityId: 'content.xhs',
        title: '并发过期提案（基于 R0）',
        rationale: '验证并发冲突返回 409',
        when: { channel: 'xiaohongshu' },
        change: { draftDisplayOrder: 'body_first' },
      },
    )) as { proposalId: string; contentSha256: string };

    // Confirm artifacts endpoint attaches capabilityProposalPreview for pending gate.
    const artifactsBefore = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entAId}/threads/${threadId}/artifacts`,
      headers: { cookie: cookieA },
    });
    assert.equal(artifactsBefore.statusCode, 200, artifactsBefore.body);
    const pendingGate = (artifactsBefore.json().pendingConfirmations ?? []).find(
      (g: { id: string }) => g.id === gateRes.gateId,
    );
    assert.ok(pendingGate?.capabilityProposalPreview, 'expected capabilityProposalPreview on pending gate');
    assert.equal(pendingGate.capabilityProposalPreview.proposalId, prop.proposalId);

    // Confirm via thread endpoint (R0 -> R1).
    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/threads/${threadId}/confirmations/${gateRes.gateId}/decide`,
      headers: { cookie: cookieA },
      payload: { decision: 'confirm', note: '以后这样做' },
    });
    assert.equal(confirmRes.statusCode, 200, confirmRes.body);
    assert.equal(confirmRes.json().gate.result.appliedRevision, 1);

    // Stale concurrent proposal based on R0 is rejected with 409 CONFLICT and marked superseded.
    const staleApply = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/capabilities/content.xhs/proposals/${staleProp.proposalId}/apply`,
      headers: { cookie: cookieA },
      payload: { expectedSha256: staleProp.contentSha256 },
    });
    assert.equal(staleApply.statusCode, 409, staleApply.body);

    // Repeating apply via REST is strictly idempotent (still R1, alreadyApplied=true).
    const repeatApply = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/capabilities/content.xhs/proposals/${prop.proposalId}/apply`,
      headers: { cookie: cookieA },
      payload: { expectedSha256: prop.contentSha256 },
    });
    assert.equal(repeatApply.statusCode, 200, repeatApply.body);
    assert.equal(repeatApply.json().alreadyApplied, true);
    assert.equal(repeatApply.json().appliedRevision, 1);

    // Verify WeChat OA and Enterprise B are unaffected.
    const wechatPlan = (await executeCompanyMcpTool(
      mcpDeps,
      threadActor,
      'company_resolve_capability_plan',
      { channel: '公众号', needsNewVisual: true },
    )) as { revision: number; effectivePolicy: { candidateTitleCount: number } };
    assert.equal(wechatPlan.revision, 0);
    assert.equal(wechatPlan.effectivePolicy.candidateTitleCount, 3);

    const entBCaps = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entBId}/capabilities`,
      headers: { cookie: cookieB },
    });
    const entBXhs = entBCaps.json().capabilities.find((c: { capabilityId: string }) => c.capabilityId === 'content.xhs');
    assert.equal(entBXhs.revision, 0);
    assert.equal(entBXhs.activeRules.length, 0);

    // 4. Zero-trust executionMode derivation & copy-hash invalidation across design_cards + generate_image.
    const forgedPlan = (await executeCompanyMcpTool(
      mcpDeps,
      threadActor,
      'company_resolve_capability_plan',
      { channel: 'xiaohongshu', needsNewVisual: true, executionMode: 'autonomous' },
    )) as { executionMode: string; effectivePolicy: { confirmCopyBeforeVisual: boolean; candidateTitleCount: number } };
    assert.equal(forgedPlan.executionMode, 'interactive', 'model cannot spoof autonomous mode in a thread session');
    assert.equal(forgedPlan.effectivePolicy.confirmCopyBeforeVisual, true);
    assert.equal(forgedPlan.effectivePolicy.candidateTitleCount, 5);

    const autoPlan = (await executeCompanyMcpTool(
      mcpDeps,
      opHubActor,
      'company_resolve_capability_plan',
      { channel: 'xiaohongshu', needsNewVisual: true },
    )) as { executionMode: string; interactiveGateBypassed: boolean; effectivePolicy: { confirmCopyBeforeVisual: boolean } };
    assert.equal(autoPlan.executionMode, 'autonomous');
    assert.equal(autoPlan.interactiveGateBypassed, true);
    assert.equal(autoPlan.effectivePolicy.confirmCopyBeforeVisual, false);

    // Create a campaign, confirm copy, then edit copy -> stale hash blocks both design_cards and generate_image.
    const [camp] = await dbHandle.db
      .insert(campaigns)
      .values({
        enterpriseId: entAId,
        projectCode,
        slug: `req072-camp-${suffix}`,
        title: 'REQ072 门禁测试活动',
        channel: 'xiaohongshu',
        adapterMode: 'manual',
        targetAudience: '个人开发者',
        brief: '测试文案指纹失配阻断',
        copyHeadline: '原始标题',
        copyBody: '原始正文内容',
        creativeArchetype: 'tutorial_guide',
        creationStage: 'copy_draft',
        createdByUserId: ownerAId,
      })
      .returning();

    await executeCompanyMcpTool(mcpDeps, threadActor, 'company_advance_campaign_stage', {
      campaignId: camp!.id,
      step: 'confirm_copy',
    });
    const [afterConfirm] = await dbHandle.db
      .select({ approvedCopySha256: campaigns.approvedCopySha256 })
      .from(campaigns)
      .where(eq(campaigns.id, camp!.id));
    assert.ok(afterConfirm?.approvedCopySha256, 'confirm_copy must persist approvedCopySha256');

    // Modify body without re-confirming copy.
    await dbHandle.db
      .update(campaigns)
      .set({ copyBody: '改稿后的全新正文内容' })
      .where(eq(campaigns.id, camp!.id));

    await assert.rejects(
      () =>
        executeCompanyMcpTool(mcpDeps, threadActor, 'company_design_cards', {
          campaignId: camp!.id,
          slides: [{ layout: 'editorial_cover', title: '测试封面' }],
        }),
      (err: unknown) => err instanceof Error && err.message.includes('旧确认已失效'),
    );
    await assert.rejects(
      () =>
        executeCompanyMcpTool(mcpDeps, threadActor, 'company_generate_image', {
          campaignId: camp!.id,
          prompt: 'clean minimalist desk illustration, no text',
        }),
      (err: unknown) => err instanceof Error && err.message.includes('旧确认已失效'),
    );

    // 5. Revoke rule & reset to standard append new revisions (R1 -> R2 -> R3) and run records are queryable.
    const capAfterR1 = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entAId}/capabilities`,
      headers: { cookie: cookieA },
    });
    const xhsR1 = capAfterR1.json().capabilities.find((c: { capabilityId: string }) => c.capabilityId === 'content.xhs');
    const ruleId = xhsR1.activeRules[0].ruleId as string;

    const revokeRes = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entAId}/capabilities/content.xhs/rules/${ruleId}`,
      headers: { cookie: cookieA },
    });
    assert.equal(revokeRes.statusCode, 200, revokeRes.body);
    assert.equal(revokeRes.json().capability.revision, 2);
    assert.equal(revokeRes.json().capability.activeRules.length, 0);

    const resetRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entAId}/capabilities/content.xhs/reset-standard`,
      headers: { cookie: cookieA },
      payload: {},
    });
    assert.equal(resetRes.statusCode, 200, resetRes.body);
    assert.equal(resetRes.json().capability.revision, 3);
    assert.equal(resetRes.json().capability.mode, 'standard_only');
    assert.equal(resetRes.json().capability.revisionHistory.length, 3);

    const runsRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entAId}/capabilities/content.wechat_oa/runs`,
      headers: { cookie: cookieA },
    });
    assert.equal(runsRes.statusCode, 200, runsRes.body);
    const matchedRun = runsRes.json().runs.find((r: { runId: string }) => r.runId === `run-${suffix}`);
    assert.ok(matchedRun, 'run record must persist loaded skill');
    assert.ok(matchedRun.loadedSkillKeys.includes('content.humanize_polish'));
  } finally {
    if (createdEntIds.length > 0) {
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await app.close();
    await redis.close();
    await dbHandle.close();
  }
});
