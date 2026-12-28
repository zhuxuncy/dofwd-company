import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  createDb,
  enterprises,
  enterpriseProductProfiles,
  loadRuntimeConfig,
  projects,
  runMigrations,
  users,
} from '@dofwd-company/db';
import {
  applyBaselineProposalAtomic,
  approveExperienceMemory,
  createCampaign,
  createEvidenceItem,
  createExperienceMemory,
  createTaskThread,
  getProductProfile,
  listEvidenceWithFiles,
  upsertProductProfile,
} from '@dofwd-company/governance';
import { eq, inArray } from 'drizzle-orm';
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

test('DSH plugin-company jsonSchemaToDshParams forwards top-level enum and appends readable options', () => {
  const pluginPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../../docker/dsh/plugin-company/lib/index.js',
  );
  const src = readFileSync(pluginPath, 'utf8');
  // Extract sanitizeDshItemSchema + jsonSchemaToDshParams cleanly in isolated Function scope
  const startIdx = src.indexOf('function sanitizeDshItemSchema(');
  const endIdx = src.indexOf('async function installCompanyMcpTools(');
  assert.ok(startIdx > 0 && endIdx > startIdx, 'expected helper functions in plugin-company');
  const snippet = src.slice(startIdx, endIdx);
  const buildFn = new Function(`${snippet}; return jsonSchemaToDshParams;`);
  const jsonSchemaToDshParams = buildFn() as (schema: unknown) => Record<string, Record<string, unknown>>;

  const params = jsonSchemaToDshParams({
    type: 'object',
    properties: {
      actionType: {
        type: 'string',
        enum: ['baseline_change_apply', 'campaign_approve'],
        description: '动作类型',
      },
      evidenceOps: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['op'],
          properties: {
            op: { type: 'string', enum: ['create', 'revise', 'revoke'] },
          },
        },
      },
    },
    required: ['actionType'],
  });

  assert.deepEqual(params.actionType?.enum, ['baseline_change_apply', 'campaign_approve']);
  assert.equal(params.actionType?.required, true);
  assert.match(String(params.actionType?.description ?? ''), /baseline_change_apply/);
  const items = params.evidenceOps?.items as Record<string, unknown>;
  assert.equal(Array.isArray(items.required), false, 'nested items must not have required array');
  assert.equal(items.additionalProperties, true);
});

test('REQ-050: Baseline change proposals (Plan/Apply), optimistic lock, L2 pending_source/example_level guards', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  // Idempotency check on 0037_req050_baseline_change_proposals.sql
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req050-test`,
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
    // Verify MCP registration exposes proposal tools and hides direct L1 mutation tool
    const toolNames = new Set(COMPANY_MCP_TOOLS.map((t) => t.name));
    assert.equal(toolNames.has('company_update_product_profile'), false);
    assert.equal(toolNames.has('company_create_baseline_proposal'), true);
    assert.equal(toolNames.has('company_append_baseline_proposal_changes'), true);
    assert.equal(toolNames.has('company_get_baseline_proposal'), true);

    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `req050-${suffix}@example.com`,
        displayName: 'Founder REQ050',
        password: 'Password123!',
      },
    });
    assert.equal(reg.statusCode, 201, reg.body);
    const cookie = cookieHeader(reg, 'dc_user_sid');
    const userId = reg.json().user.id as string;
    createdUserIds.push(userId);

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie },
      payload: {
        name: `REQ050 Ent ${suffix}`,
        slug: `req050-${suffix}`,
        template: 'robot-marketing',
        autoActivateTeam: true,
      },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    // Seed initial L1 profile with custom brand visual pack (must be preserved!)
    await upsertProductProfile(dbHandle.db, {
      enterpriseId: entId,
      userId,
      profile: {
        productName: 'Airumo',
        tagline: '人与 AI 的会话空间',
        websiteUrl: 'https://airumo.cn/zh/',
        downloadUrl: 'https://airumo.cn/zh/download/',
        summary: '旧简介',
        targetAudiences: ['个人创作者'],
        valueProps: [{ title: '旧卖点', detail: '旧详情', proofHint: 'EV-01' }],
        useCases: ['日常沟通'],
        differentiators: ['旧差异'],
        ctaText: '立即体验',
        brandTone: '克制专业',
        forbiddenClaims: ['世界第一'],
        operatingPrinciples: ['事实优先'],
        brandAccent: '#4f46e5',
        brandDefaultTheme: 'dark_tech',
        brandFontStyle: 'tech_mono',
      },
    });

    const oldEv = await createEvidenceItem(dbHandle.db, {
      enterpriseId: entId,
      userId,
      code: 'EV-01',
      title: '旧定位证据',
      claimText: '旧会话空间描述',
      sourceType: 'document',
    });

    const dshSessionId = `dsh-req050-${suffix}`;
    const thread = await createTaskThread(dbHandle.db, {
      enterpriseId: entId,
      userId,
      dshSessionId,
      title: 'L1 基线升级线程',
      visibility: 'private',
    });

    const ownerActor = {
      enterpriseId: entId,
      userId,
      displayName: 'Founder REQ050',
      role: 'owner' as const,
      permissions: ['product:edit', 'campaign:create', 'campaign:review', 'budget:manage', 'analytics:view'] as const,
      roomId: null,
      roomKind: 'dm',
      roleKey: 'role_a04' as const,
      isGroupSession: true,
      dshSessionId,
    };
    const deps = { db: dbHandle.db, gateway, storage, chatEvents };

    // 1. Direct L1 mutation blocked with FORBIDDEN
    await assert.rejects(
      () =>
        executeCompanyMcpTool(
          deps,
          { ...ownerActor, permissions: [...ownerActor.permissions] },
          'company_update_product_profile',
          { tagline: '直接覆盖' },
        ),
      (err: unknown) =>
        err instanceof Error && (err as { code?: string }).code === 'FORBIDDEN',
    );

    // 2. Plan step 1: create proposal with L1 patch + first evidence op
    const createdProp = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_create_baseline_proposal',
      {
        title: 'L1 升级：会话空间 → 协作空间',
        rationale: '依据 2026-12-27 官网核查',
        l1Patch: {
          tagline: '人与 AI 的协作空间',
          valueProps: [
            { title: '多 Agent 组合协作', detail: '支持 2–8 个 Agent 协作', proofHint: 'EV-04' },
          ],
        },
        evidenceOps: [
          {
            op: 'create',
            code: 'EV-04',
            title: '多 Agent 协作四模式',
            claimText: '依据首页与下载页说明',
            sourceType: 'document',
            status: 'active',
          },
        ],
      },
    )) as { proposalId: string; contentSha256: string; status: string; diffPreview: { l1FieldDiffs: unknown[] } };
    assert.equal(createdProp.status, 'draft');
    assert.equal(createdProp.diffPreview.l1FieldDiffs.length, 2);

    // 3. Plan step 2: append pending_source, example_level, and revise old EV-01
    const appended = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_append_baseline_proposal_changes',
      {
        proposalId: createdProp.proposalId,
        evidenceOps: [
          {
            op: 'create',
            code: 'EV-06A',
            title: '应用广场（待补证）',
            claimText: '上架机制未公开',
            sourceType: 'document',
            status: 'pending_source',
          },
          {
            op: 'create',
            code: 'EV-06B',
            title: '六大场景室（示例）',
            claimText: '官网展示示例',
            sourceType: 'document',
            status: 'example_level',
          },
          {
            op: 'revise',
            itemId: oldEv.id,
            title: '协作空间定位（修订）',
            status: 'active',
          },
        ],
      },
    )) as { contentSha256: string; diffPreview: { evidenceOpSummaries: unknown[] } };
    assert.notEqual(appended.contentSha256, createdProp.contentSha256);
    assert.equal(appended.diffPreview.evidenceOpSummaries.length, 4);

    // 4. Gate guards: reject oversized (>4KB) payload, invalid actionType, stale sha256
    await assert.rejects(
      () =>
        executeCompanyMcpTool(
          deps,
          { ...ownerActor, permissions: [...ownerActor.permissions] },
          'company_request_human_confirmation',
          {
            actionType: 'campaign_approve',
            title: '超长测试',
            summary: '超长 payload 必须被拒',
            payload: { blob: 'x'.repeat(5000) },
          },
        ),
      (err: unknown) =>
        err instanceof Error && (err as { code?: string }).code === 'VALIDATION_ERROR' && /4096/.test(err.message),
    );

    await assert.rejects(
      () =>
        executeCompanyMcpTool(
          deps,
          { ...ownerActor, permissions: [...ownerActor.permissions] },
          'company_request_human_confirmation',
          {
            actionType: 'l1_positioning_update',
            title: '非法动作',
            summary: '应该被拒',
          },
        ),
      (err: unknown) =>
        err instanceof Error && (err as { code?: string }).code === 'VALIDATION_ERROR' && /baseline_change_apply/.test(err.message),
    );

    await assert.rejects(
      () =>
        executeCompanyMcpTool(
          deps,
          { ...ownerActor, permissions: [...ownerActor.permissions] },
          'company_request_human_confirmation',
          {
            actionType: 'baseline_change_apply',
            title: '过期摘要',
            summary: '旧 sha256 必须被拒',
            payload: {
              proposalId: createdProp.proposalId,
              expectedSha256: createdProp.contentSha256,
            },
          },
        ),
      (err: unknown) =>
        err instanceof Error && (err as { code?: string }).code === 'CONFLICT',
    );

    // 5. Valid Pass-by-Reference gate creation
    const gateRes = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_request_human_confirmation',
      {
        actionType: 'baseline_change_apply',
        title: '确认升级 L1 定位与 4 项证据',
        summary: '请核对 Diff 后点击确认原子生效',
        payload: {
          proposalId: createdProp.proposalId,
          expectedSha256: appended.contentSha256,
        },
      },
    )) as { gateId: string; status: string };
    assert.equal(gateRes.status, 'pending');

    // Verify thread artifacts endpoint enriches proposalPreview for UI Diff card
    const threadRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/threads/${thread.id}/artifacts`,
      headers: { cookie },
    });
    assert.equal(threadRes.statusCode, 200, threadRes.body);
    const pendingGate = threadRes.json().pendingConfirmations?.[0];
    assert.ok(pendingGate?.proposalPreview);
    assert.equal(pendingGate.proposalPreview.diffPreview.l1FieldDiffs.length, 2);
    assert.equal(pendingGate.proposalPreview.diffPreview.evidenceOpSummaries.length, 4);

    // 6. Confirm via HTTP API -> atomic transaction applies L1 + all 4 L2 ops while preserving visual pack
    const decideRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/threads/${thread.id}/confirmations/${gateRes.gateId}/decide`,
      headers: { cookie },
      payload: { decision: 'confirm', note: '已核对官网原文' },
    });
    assert.equal(decideRes.statusCode, 200, decideRes.body);
    assert.equal(decideRes.json().gate.result.l1Updated, true);
    assert.equal(decideRes.json().gate.result.evidenceOpCount, 4);

    const updatedProfile = await getProductProfile(dbHandle.db, entId);
    assert.equal(updatedProfile?.tagline, '人与 AI 的协作空间');
    assert.equal(updatedProfile?.brandTone, '克制专业', 'unchanged L1 field preserved');
    assert.equal(updatedProfile?.brandAccent, '#4f46e5', 'brand visual accent preserved');
    assert.equal(updatedProfile?.brandDefaultTheme, 'dark_tech', 'brand theme preserved');

    const allEv = await listEvidenceWithFiles(dbHandle.db, entId);
    const ev06a = allEv.find((e) => e.code === 'EV-06A');
    const ev06b = allEv.find((e) => e.code === 'EV-06B');
    const ev01 = allEv.find((e) => e.code === 'EV-01');
    assert.equal(ev06a?.status, 'pending_source');
    assert.equal(ev06b?.status, 'example_level');
    assert.equal(ev01?.title, '协作空间定位（修订）');

    // 7. Citation guard: pending_source & example_level MUST be blocked from campaign & L4 memory citations
    const [proj] = await dbHandle.db
      .select({ code: projects.code })
      .from(projects)
      .where(eq(projects.enterpriseId, entId))
      .limit(1);
    assert.ok(proj?.code, 'expected default project in created enterprise');

    await assert.rejects(
      () =>
        createCampaign(dbHandle.db, {
          enterpriseId: entId,
          userId,
          projectCode: proj.code,
          slug: `req050-block-${suffix}`,
          title: '违规引用待补证活动',
          channel: 'xiaohongshu',
          adapterMode: 'manual_export',
          targetAudience: '创作者',
          brief: '应用广场免费使用',
          citedEvidenceIds: [ev06a!.id],
          budgetUnits: 1,
        }),
      /待补证/,
    );

    await assert.rejects(
      () =>
        createExperienceMemory(dbHandle.db, {
          enterpriseId: entId,
          userId,
          roleKey: 'role_a04',
          category: 'marketing',
          title: '示例级证据记忆测试',
          lessonText: '六大场景室可用',
          linkedEvidenceIds: [ev06b!.id],
        }),
      /示例级/,
    );

    // company_search_evidence hides non-active by default, includes when includeNonActive=true
    const defaultSearch = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_search_evidence',
      {},
    )) as { items: Array<{ code: string }> };
    assert.equal(defaultSearch.items.some((i) => i.code === 'EV-06A'), false);
    const fullSearch = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_search_evidence',
      { includeNonActive: true },
    )) as { items: Array<{ code: string }> };
    assert.equal(fullSearch.items.some((i) => i.code === 'EV-06A'), true);
    assert.equal(fullSearch.items.some((i) => i.code === 'EV-06B'), true);

    // 8. Optimistic lock conflict rolls back entire transaction (including L2 evidence create)
    const prop2 = (await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_create_baseline_proposal',
      {
        title: '将被乐观锁阻断的提案',
        l1Patch: { ctaText: '新 CTA' },
        evidenceOps: [
          {
            op: 'create',
            code: 'EV-ROLLBACK',
            title: '不应落库的证据',
            claimText: '如果 L1 冲突必须回滚',
            sourceType: 'claim',
            status: 'active',
          },
        ],
      },
    )) as { proposalId: string; contentSha256: string };
    await executeCompanyMcpTool(
      deps,
      { ...ownerActor, permissions: [...ownerActor.permissions] },
      'company_request_human_confirmation',
      {
        actionType: 'baseline_change_apply',
        title: '冲突测试闸门',
        summary: '验证 L1 并发修改回滚',
        payload: { proposalId: prop2.proposalId, expectedSha256: prop2.contentSha256 },
      },
    );
    // Simulate external manual edit advancing updated_at
    await dbHandle.db
      .update(enterpriseProductProfiles)
      .set({ ctaText: '外部人工已改', updatedAt: new Date(Date.now() + 5000) })
      .where(eq(enterpriseProductProfiles.enterpriseId, entId));

    await assert.rejects(
      () =>
        applyBaselineProposalAtomic(dbHandle.db, {
          enterpriseId: entId,
          proposalId: prop2.proposalId,
          expectedSha256: prop2.contentSha256,
          userId,
        }),
      (err: unknown) =>
        err instanceof Error && (err as { code?: string }).code === 'CONFLICT' && /乐观锁/.test(err.message),
    );
    const afterRollbackEv = await listEvidenceWithFiles(dbHandle.db, entId);
    assert.equal(
      afterRollbackEv.some((e) => e.code === 'EV-ROLLBACK'),
      false,
      'L2 evidence op must roll back when L1 optimistic lock fails',
    );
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
