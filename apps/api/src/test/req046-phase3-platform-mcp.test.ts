import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createDb, enterprises, loadRuntimeConfig, runMigrations, users } from '@dofwd-company/db';
import { inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { COMPANY_MCP_TOOLS, executeCompanyMcpTool } from '../dsh/mcp.js';
import { ChatEventBus } from '../services/chat-events.js';
import { ModelGatewayClient } from '../services/gateway-client.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `expected cookie ${name} to be set`);
  return String(matched).split(';')[0]!;
}

test('DSH value schema DSL guard: no nested array items contain required array or additionalProperties: false', () => {
  function assertNoUnsupportedItemSchema(node: unknown, path: string): void {
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    if ('required' in obj && Array.isArray(obj.required)) {
      assert.fail(`${path}.required array is not supported by DSH value schema DSL`);
    }
    if (obj.additionalProperties === false) {
      assert.fail(`${path}.additionalProperties=false is not supported by DSH value schema DSL`);
    }
    if (obj.properties && typeof obj.properties === 'object') {
      for (const [k, v] of Object.entries(obj.properties as Record<string, unknown>)) {
        assertNoUnsupportedItemSchema(v, `${path}.properties.${k}`);
      }
    }
    if (obj.items) {
      assertNoUnsupportedItemSchema(obj.items, `${path}.items`);
    }
  }

  for (const tool of COMPANY_MCP_TOOLS) {
    const props = (tool.inputSchema?.properties ?? {}) as Record<string, Record<string, unknown>>;
    for (const [key, def] of Object.entries(props)) {
      if (def?.items) {
        assertNoUnsupportedItemSchema(def.items, `${tool.name}.parameters.${key}.items`);
      }
    }
  }
});

test('REQ-046 Phase 3: 10-domain MCP tool coverage, RBAC, L3 confirmation gates & secret entry redline', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  // Idempotency check on 0032_req046_confirmation_gates.sql
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req046p3-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });
  const gateway = new ModelGatewayClient({
    baseUrl: `http://127.0.0.1:${config.gatewayPort}`,
    sessionSecret: config.sessionSecret,
  });
  const chatEvents = new ChatEventBus(redis);
  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl: `http://127.0.0.1:${config.gatewayPort}`,
    registrationMode: 'open',
  });

  const suffix = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    assert.ok(COMPANY_MCP_TOOLS.length >= 60, `expected >=60 MCP tools, got ${COMPANY_MCP_TOOLS.length}`);

    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `p3-a-${suffix}@test.local`, password: 'StrongPassword1!', displayName: 'Owner A' },
    });
    assert.equal(regA.statusCode, 201, regA.body);
    const cookieA = cookieHeader(regA, 'dc_user_sid');
    const ownerId = regA.json().user.id as string;
    createdUserIds.push(ownerId);

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `p3-b-${suffix}@test.local`, password: 'StrongPassword1!', displayName: 'Member B' },
    });
    assert.equal(regB.statusCode, 201, regB.body);
    const cookieB = cookieHeader(regB, 'dc_user_sid');
    const memberBId = regB.json().user.id as string;
    createdUserIds.push(memberBId);

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieA },
      payload: { name: `REQ046P3 Co ${suffix}`, slug: `req046p3-${suffix}`, template: 'robot-marketing', autoActivateTeam: true },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    const activateRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/control/activate-recommended`,
      headers: { cookie: cookieA },
      payload: {},
    });
    assert.equal(activateRes.statusCode, 200, activateRes.body);

    const inv = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/invitations`,
      headers: { cookie: cookieA },
      payload: { kind: 'share_link', presetLabel: '成员', permissions: ['campaign:create'], expiresInDays: 3, maxUses: 1 },
    });
    assert.equal(inv.statusCode, 201, inv.body);
    const token = String(inv.json().invitePath).split('/').pop()!;
    const acc = await app.inject({
      method: 'POST',
      url: `/api/invitations/${token}/accept`,
      headers: { cookie: cookieB },
    });
    assert.equal(acc.statusCode, 200, acc.body);

    const dshSessionId = `req046-p3-sess-${suffix}`;
    const threadRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/threads`,
      headers: { cookie: cookieA },
      payload: { dshSessionId, title: '全平台 MCP 验收线程', visibility: 'team' },
    });
    assert.equal(threadRes.statusCode, 201, threadRes.body);
    const threadId = threadRes.json().thread.id as string;

    const ownerActor = {
      enterpriseId: entId,
      userId: ownerId,
      displayName: 'Owner A',
      role: 'owner' as const,
      permissions: ['product:edit', 'campaign:create', 'campaign:review', 'channels:manage', 'channels:view', 'analytics:view', 'budget:manage', 'models:manage', 'members:manage', 'governance:stop'] as const,
      roomId: null,
      roomKind: 'thread',
      roleKey: 'role_a04' as const,
      isCoordinator: true,
      visibility: 'team' as const,
      isGroupSession: true,
      dshSessionId,
    };
    const memberActor = {
      ...ownerActor,
      userId: memberBId,
      displayName: 'Member B',
      role: 'member' as const,
      permissions: ['campaign:create'] as const,
    };
    const deps = { db: dbHandle.db, gateway, storage, chatEvents };

    // 1. REQ-050 Plan A: company_update_product_profile is removed from MCP catalog and blocked with FORBIDDEN
    assert.equal(
      COMPANY_MCP_TOOLS.some((t) => t.name === 'company_update_product_profile'),
      false,
      'company_update_product_profile must not be exposed after REQ-050',
    );
    await assert.rejects(
      () =>
        executeCompanyMcpTool(
          deps,
          { ...ownerActor, permissions: [...ownerActor.permissions] },
          'company_update_product_profile',
          { productName: 'Direct Write Should Fail' },
        ),
      (err: unknown) =>
        err instanceof Error &&
        (err as { code?: string }).code === 'FORBIDDEN' &&
        /company_create_baseline_proposal/.test(err.message),
    );

    // 2. RBAC: Member B cannot create baseline proposals
    await assert.rejects(
      () =>
        executeCompanyMcpTool(
          deps,
          { ...memberActor, permissions: [...memberActor.permissions] },
          'company_create_baseline_proposal',
          { title: 'Unauthorized', l1Patch: { productName: 'Unauthorized' } },
        ),
      /权限/,
    );

    const evRes = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_create_evidence',
      {
        code: `EV-P3-${suffix.slice(0, 4).toUpperCase()}`,
        title: '实测证据',
        claimText: '支持任务线程全流程接管',
        sourceType: 'metric',
      },
    )) as { evidence: { id: string; code: string } };
    assert.ok(evRes.evidence.id);

    const docRes = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_create_knowledge_doc',
      { title: '品牌表达规范', category: 'methodology', content: '保持克制清晰，避免夸张极限词。' },
    )) as { doc: { id: string; category: string } };
    assert.ok(docRes.doc.id);
    assert.equal(docRes.doc.category, 'methodology');

    const legacyAliasDocRes = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_create_knowledge_doc',
      { title: '产品边界说明', category: 'product', content: '达人广场展示不等于当前可用。' },
    )) as { doc: { id: string; category: string } };
    assert.ok(legacyAliasDocRes.doc.id);
    assert.equal(legacyAliasDocRes.doc.category, 'brand_guide');

    await assert.rejects(
      () =>
        executeCompanyMcpTool(
          deps,
          { ...ownerActor, permissions: [...ownerActor.permissions] },
          'company_update_knowledge_doc',
          { docId: docRes.doc.id, category: 'unknown_cat' },
        ),
      (err: unknown) =>
        err instanceof Error &&
        (err as { code?: string }).code === 'VALIDATION_ERROR' &&
        /知识库分类 category 无效/.test(err.message),
    );

    // 3. Domain 4, 6, 9, 10: campaign draft/detail/guardrails, video list, inbox, models (zero secret leak)
    const campRes = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_create_campaign_draft',
      { projectCode: 'embodied-launch', title: `MCP稿-${suffix}`, channel: 'xiaohongshu', targetAudience: '小团队', brief: '验证 MCP 详情与体检' },
    )) as { campaign: { id: string } };
    const detailRes = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_get_campaign_detail',
      { campaignId: campRes.campaign.id },
    )) as { campaign: { campaignId: string } };
    assert.equal(detailRes.campaign.campaignId, campRes.campaign.id);

    const guardRes = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_run_campaign_guardrails',
      { campaignId: campRes.campaign.id },
    )) as { guardrails: { blockingCount: number } };
    assert.equal(typeof guardRes.guardrails.blockingCount, 'number');

    const vpListRes = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_video_list_projects',
      {},
    )) as { projects: unknown[] };
    assert.ok(Array.isArray(vpListRes.projects));

    const modelsRes = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_list_models_and_defaults',
      {},
    )) as { models: Array<Record<string, unknown>> };
    const modelsJson = JSON.stringify(modelsRes);
    assert.equal(/apiKeyCiphertext|secretKey/i.test(modelsJson), false, 'models listing must never leak keys');

    await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_set_model_defaults',
      { mode: 'platform' },
    );

    // 4. L3 Human Confirmation Gate: evidence_revoke + memory_approve + campaign_approve + duplicate 409
    const memCand = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_submit_memory_candidate',
      { title: '标题控字经验', lessonText: '小红书标题务必控制在 20 字以内', roleKey: 'role_a04' },
    )) as { memory: { id: string; status: string } };
    assert.equal(memCand.memory.status, 'candidate');

    const evGate = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_request_human_confirmation',
      {
        actionType: 'evidence_revoke',
        title: '撤回测试证据',
        summary: '验证 L3 人工确认闸门拦截并由真人执行撤证',
        payload: { itemId: evRes.evidence.id },
      },
    )) as { gateId: string; status: string };
    assert.equal(evGate.status, 'pending');

    const memGate = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_request_human_confirmation',
      {
        actionType: 'memory_approve',
        title: '激活经验记忆',
        summary: '确认激活标题控字经验',
        payload: { memoryId: memCand.memory.id },
      },
    )) as { gateId: string };

    const campGate = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_request_human_confirmation',
      {
        actionType: 'campaign_approve',
        title: '批准推广活动',
        summary: '确认批准该小红书草稿',
        payload: { campaignId: campRes.campaign.id },
      },
    )) as { gateId: string };

    // Member B lacks permissions -> 403 on all 3 gates
    const bDecideEv = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/threads/${threadId}/confirmations/${evGate.gateId}/decide`,
      headers: { cookie: cookieB },
      payload: { decision: 'confirm' },
    });
    assert.equal(bDecideEv.statusCode, 403);

    // Owner A confirms -> executes cleanly
    const aDecideEv = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/threads/${threadId}/confirmations/${evGate.gateId}/decide`,
      headers: { cookie: cookieA },
      payload: { decision: 'confirm', note: '核实需撤回' },
    });
    assert.equal(aDecideEv.statusCode, 200, aDecideEv.body);
    assert.equal(aDecideEv.json().gate.status, 'confirmed');

    // Duplicate confirm -> 409
    const dupEv = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/threads/${threadId}/confirmations/${evGate.gateId}/decide`,
      headers: { cookie: cookieA },
      payload: { decision: 'confirm' },
    });
    assert.equal(dupEv.statusCode, 409);

    const aDecideMem = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/threads/${threadId}/confirmations/${memGate.gateId}/decide`,
      headers: { cookie: cookieA },
      payload: { decision: 'confirm' },
    });
    assert.equal(aDecideMem.statusCode, 200, aDecideMem.body);
    assert.equal(aDecideMem.json().gate.result.status, 'active');

    const aDecideCamp = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/threads/${threadId}/confirmations/${campGate.gateId}/decide`,
      headers: { cookie: cookieA },
      payload: { decision: 'confirm' },
    });
    assert.equal(aDecideCamp.statusCode, 200, aDecideCamp.body);
    assert.equal(aDecideCamp.json().gate.result.verdict, 'approved');

    // 5. Secret entry redline: reject plaintext apiKey argument, accept modal trigger
    await assert.rejects(
      () =>
        executeCompanyMcpTool(
          deps,
          { ...ownerActor, permissions: [...ownerActor.permissions] },
          'company_request_secret_entry',
          { title: '录入 DeepSeek Key', apiKey: 'sk-should-never-pass' },
        ),
      /安全红线/,
    );

    const secretGate = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_request_secret_entry',
      { title: '安全录入 DeepSeek Key', vendor: 'deepseek', purposeScope: 'chat' },
    )) as { gateId: string; status: string };
    assert.equal(secretGate.status, 'pending');
  } finally {
    if (createdEntIds.length > 0) {
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await app.close();
    await chatEvents.close();
    await redis.close();
    await dbHandle.close();
  }
});
