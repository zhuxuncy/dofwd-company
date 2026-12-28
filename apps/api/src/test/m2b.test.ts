import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  createDb,
  deriveGatewayInternalToken,
  enterprises,
  loadRuntimeConfig,
  modelRequests,
  runMigrations,
  users,
} from '@dofwd-company/db';
import {
  claimTaskLease,
  completeTaskLease,
  enqueueOrGetTask,
  failTaskLease,
} from '@dofwd-company/governance';
import { inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `expected cookie ${name} to be set`);
  return String(matched).split(';')[0]!;
}

test('M2-B integration: multi-role pipeline, A09 recusal/veto/revision, 3 channel adapters, public landing dedup, revocation cascade, A03 ledger, and task lease caps', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-m2b-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });

  const internalToken = deriveGatewayInternalToken(config.sessionSecret);
  const gatewayModuleUrl = pathToFileURL(
    resolve(config.repoRoot, 'apps/model-gateway/dist/server.js'),
  ).href;
  const { buildGatewayServer } = (await import(gatewayModuleUrl)) as {
    buildGatewayServer: (opts: {
      db: typeof dbHandle.db;
      masterKeyHex: string;
      internalToken: string;
    }) => Server;
  };
  const gatewayServer = buildGatewayServer({
    db: dbHandle.db,
    masterKeyHex: config.gatewayMasterKey,
    internalToken,
  });
  await new Promise<void>((resolveListen) => gatewayServer.listen(0, '127.0.0.1', resolveListen));
  const gatewayPort = (gatewayServer.address() as AddressInfo).port;
  const gatewayUrl = `http://127.0.0.1:${gatewayPort}`;

  const suffix = randomUUID().slice(0, 8);
  const email = `m2b-${suffix}@test.local`;
  const createdEnterpriseIds: string[] = [];

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl,
  });

  try {
    // 1. Register user & create robot-marketing enterprise + activate all template draft bindings
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email, displayName: '营销测试负责人', password: 'UserPass123!' },
    });
    assert.equal(reg.statusCode, 201, reg.body);
    const cookie = cookieHeader(reg, 'dc_user_sid');
    const userId = reg.json().user.id as string;

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie },
      payload: { name: '机器人营销闭环企业', slug: `m2b-ent-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    const entId = entRes.json().enterprise.id as string;
    const entSlug = entRes.json().enterprise.slug as string;
    createdEnterpriseIds.push(entId);

    // Fetch control snapshot and commit all template drafts
    const snapRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/control`,
      headers: { cookie },
    });
    assert.equal(snapRes.statusCode, 200);
    const snap = snapRes.json();
    const draftIds = (snap.bindings as Array<{ id: string; status: string }>)
      .filter((b) => b.status === 'draft')
      .map((b) => b.id);
    const commitRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/control/commit`,
      headers: { cookie },
      payload: { expectedRevision: snap.revision, bindingIds: draftIds, summary: '激活九岗测试' },
    });
    assert.equal(commitRes.statusCode, 200, commitRes.body);

    const actors = snap.actors as Array<{ id: string; subjectCode: string; kind: string }>;
    const writerActor = actors.find((a) => a.subjectCode === 'ai-writer-a')!;
    const reviewerAActor = actors.find((a) => a.subjectCode === 'reviewer-a')!;
    const reviewerBActor = actors.find((a) => a.subjectCode === 'reviewer-b')!;

    // Add reviewer-b as a valid secondary reviewer binding & create an alias of writerActor
    const aliasRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/control/actors`,
      headers: { cookie },
      payload: {
        kind: 'human',
        subjectCode: `writer-alias-${suffix}`,
        displayName: '创作同源马甲',
        principalKey: 'agent-content',
        roles: ['A09'],
        capabilities: ['audit'],
        rights: ['review'],
      },
    });
    assert.equal(aliasRes.statusCode, 201, aliasRes.body);
    const writerAliasId = aliasRes.json().actor.id as string;

    const nowIso = new Date(Date.now() - 60_000).toISOString();
    const futureIso = new Date(Date.now() + 86400_000 * 30).toISOString();
    const extraDraft1 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/control/drafts`,
      headers: { cookie },
      payload: {
        actorId: writerAliasId,
        roleCode: 'A09',
        dutyKey: 'review',
        dutyVersion: 1,
        relation: 'review',
        projectScope: '*',
        effectiveFrom: nowIso,
        effectiveUntil: futureIso,
      },
    });
    assert.equal(extraDraft1.statusCode, 201, extraDraft1.body);
    const extraDraft2 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/control/drafts`,
      headers: { cookie },
      payload: {
        actorId: reviewerBActor.id,
        roleCode: 'A09',
        dutyKey: 'review',
        dutyVersion: 1,
        relation: 'review',
        projectScope: '*',
        effectiveFrom: nowIso,
        effectiveUntil: futureIso,
      },
    });
    assert.equal(extraDraft2.statusCode, 201, extraDraft2.body);

    const commitExtra = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/control/commit`,
      headers: { cookie },
      payload: {
        expectedRevision: commitRes.json().revision,
        bindingIds: [extraDraft1.json().binding.id, extraDraft2.json().binding.id],
      },
    });
    assert.equal(commitExtra.statusCode, 200, commitExtra.body);

    // 2. Add synthetic mock model provider & create active evidence
    const mockRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/models/providers`,
      headers: { cookie },
      payload: {
        providerKind: 'synthetic_mock',
        name: 'M2B 模拟模型',
        defaultModel: 'mock-m2b-v1',
        enabled: true,
        isDefault: true,
      },
    });
    assert.equal(mockRes.statusCode, 201, mockRes.body);

    const evRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/evidence`,
      headers: { cookie },
      payload: {
        code: 'EV-M2B-01',
        title: '防水防尘 IP67 认证',
        claimText: '机器人整机通过 IP67 工业级防护测试，支持雨雪室外巡检。',
        sourceType: 'claim',
        projectCode: null,
      },
    });
    assert.equal(evRes.statusCode, 201, evRes.body);
    const evId = evRes.json().item.id as string;

    // 3. Create public_landing campaign & run A07 -> A04 -> A05 pipeline
    const campRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie },
      payload: {
        projectCode: 'embodied-launch',
        slug: `landing-${suffix}`,
        title: '工业巡检机器人公开试用页',
        channel: 'landing',
        adapterMode: 'public_landing',
        targetAudience: '工业园区设备运维负责人',
        brief: '突出雨雪天全天候无人巡检与 IP67 防护能力，引导留下邮箱预约演示。',
        citedEvidenceIds: [evId],
        budgetUnits: 2,
      },
    });
    assert.equal(campRes.statusCode, 201, campRes.body);
    const landingCampId = campRes.json().campaign.id as string;

    const genRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${landingCampId}/generate`,
      headers: { cookie },
      payload: { asyncQueue: false },
    });
    assert.equal(genRes.statusCode, 200, genRes.body);
    assert.equal(genRes.json().campaign.status, 'in_review');
    assert.equal(genRes.json().task.generation, 1);
    assert.equal(genRes.json().task.attemptCount, 1);
    assert.ok(genRes.json().task.stepStateJson.position);
    assert.ok(genRes.json().task.stepStateJson.copy);
    assert.ok(genRes.json().task.stepStateJson.growth);

    // 4. A09 Governance negative matrix
    // 4a. Same-principal alias recusal MUST fail with 409
    const recusalRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${landingCampId}/reviews`,
      headers: { cookie },
      payload: { reviewerActorId: writerAliasId, decision: 'approved', rationale: '同源尝试批准' },
    });
    assert.equal(recusalRes.statusCode, 409, recusalRes.body);
    assert.equal(recusalRes.json().error.code, 'RECUSAL_CONFLICT');

    // 4b. AI agent CANNOT approve, CAN submit advisory_only without changing status
    const aiApprove = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${landingCampId}/reviews`,
      headers: { cookie },
      payload: { reviewerActorId: writerActor.id, decision: 'approved', rationale: 'AI 越权批准' },
    });
    assert.equal(aiApprove.statusCode, 403);

    const aiAdvisory = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${landingCampId}/reviews`,
      headers: { cookie },
      payload: { reviewerActorId: writerActor.id, decision: 'advisory_only', rationale: 'AI 建议补充防护工况说明' },
    });
    assert.equal(aiAdvisory.statusCode, 201, aiAdvisory.body);
    assert.equal(aiAdvisory.json().status, 'in_review');

    // 4c. Reviewer A rejects -> vetoActive=true; Reviewer B tries to approve WITHOUT revision -> 409
    const rejectRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${landingCampId}/reviews`,
      headers: { cookie },
      payload: { reviewerActorId: reviewerAActor.id, decision: 'rejected', rationale: '请补充适用环境边界' },
    });
    assert.equal(rejectRes.statusCode, 201);
    assert.equal(rejectRes.json().vetoActive, true);

    const bypassVeto = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${landingCampId}/reviews`,
      headers: { cookie },
      payload: { reviewerActorId: reviewerBActor.id, decision: 'approved', rationale: '换人试图直接绕过否决' },
    });
    assert.equal(bypassVeto.statusCode, 409);

    // 4d. Short revision rejected; substantive revision accepted; Reviewer B approves
    const shortRev = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${landingCampId}/revisions`,
      headers: { cookie },
      payload: { headline: '短标题', body: '已改' },
    });
    assert.equal(shortRev.statusCode, 400);

    const goodRev = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${landingCampId}/revisions`,
      headers: { cookie },
      payload: {
        headline: '工业巡检机器人 IP67 全天候试用计划',
        body: '本设备通过 IP67 工业防护测试（证据 EV-M2B-01），适用于雨雪室外园区巡检，现开放预约现场实测演示。',
      },
    });
    assert.equal(goodRev.statusCode, 200, goodRev.body);
    assert.equal(goodRev.json().campaign.revisionNo, 2);
    assert.equal(goodRev.json().campaign.vetoActive, true);

    const approveRev2 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${landingCampId}/reviews`,
      headers: { cookie },
      payload: { reviewerActorId: reviewerBActor.id, decision: 'approved', rationale: '边界说明清晰，核验通过' },
    });
    assert.equal(approveRev2.statusCode, 201, approveRev2.body);
    assert.equal(approveRev2.json().status, 'approved');
    assert.equal(approveRev2.json().vetoActive, false);

    // 5. Publish public_landing + test anonymous GET & consent-gated deduplicated conversion
    const pubLanding = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${landingCampId}/publish`,
      headers: { cookie },
      payload: {},
    });
    assert.equal(pubLanding.statusCode, 200, pubLanding.body);
    const landingActionId = pubLanding.json().action.id as string;
    assert.equal(pubLanding.json().campaign.status, 'published');

    const anonGet = await app.inject({ method: 'GET', url: `/api/public/p/${entSlug}/landing-${suffix}` });
    assert.equal(anonGet.statusCode, 200, anonGet.body);
    assert.equal(anonGet.json().evidence[0].code, 'EV-M2B-01');

    const noConsent = await app.inject({
      method: 'POST',
      url: `/api/public/p/${entSlug}/landing-${suffix}/conversions`,
      payload: {
        visitorKey: 'vis-1',
        contactName: '张工',
        contactEmail: 'zhang@factory.local',
        consentAccepted: false,
      },
    });
    assert.equal(noConsent.statusCode, 400);

    const conv1 = await app.inject({
      method: 'POST',
      url: `/api/public/p/${entSlug}/landing-${suffix}/conversions`,
      payload: {
        visitorKey: 'vis-1',
        contactName: '张工',
        contactEmail: 'zhang@factory.local',
        consentAccepted: true,
        utmSource: 'zhihu',
        utmMedium: 'article',
      },
    });
    assert.equal(conv1.statusCode, 201, conv1.body);
    assert.equal(conv1.json().deduplicated, false);

    const convDup = await app.inject({
      method: 'POST',
      url: `/api/public/p/${entSlug}/landing-${suffix}/conversions`,
      payload: {
        visitorKey: 'vis-1',
        contactName: '张工',
        contactEmail: 'zhang@factory.local',
        consentAccepted: true,
      },
    });
    assert.equal(convDup.statusCode, 200);
    assert.equal(convDup.json().deduplicated, true);

    // 6. A03 Ledger: self-post rejected, independent post settles budget, dup rejected, reversal & adjustment work
    const selfLedger = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/ledger/entries`,
      headers: { cookie },
      payload: {
        actionId: landingActionId,
        accountantActorId: writerActor.id,
        spendUnits: 2,
        evidenceNote: '越权自记',
      },
    });
    assert.equal(selfLedger.statusCode, 409);

    const postOrig = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/ledger/entries`,
      headers: { cookie },
      payload: { actionId: landingActionId, spendUnits: 2, evidenceNote: '核验正式投放与转化' },
    });
    assert.equal(postOrig.statusCode, 201, postOrig.body);
    const origEntryId = postOrig.json().entry.id as string;
    assert.equal(postOrig.json().entry.attributedConversions, 1);

    const dupOrig = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/ledger/entries`,
      headers: { cookie },
      payload: { actionId: landingActionId, spendUnits: 2, evidenceNote: '重复入账' },
    });
    assert.equal(dupOrig.statusCode, 409);

    const revEntry = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/ledger/entries/${origEntryId}/reverse`,
      headers: { cookie },
      payload: { reason: '演示冲正流程' },
    });
    assert.equal(revEntry.statusCode, 201, revEntry.body);
    assert.equal(revEntry.json().entry.spendUnits, -2);

    const dupRev = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/ledger/entries/${origEntryId}/reverse`,
      headers: { cookie },
      payload: { reason: '重复冲正' },
    });
    assert.equal(dupRev.statusCode, 409);

    const adjEntry = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/ledger/entries/${origEntryId}/adjust`,
      headers: { cookie },
      payload: { deltaSpendUnits: 1, attributedConversions: 2, reason: '延迟回执补充核算' },
    });
    assert.equal(adjEntry.statusCode, 201, adjEntry.body);

    // 7. Manual export + backfill & simulated adapter
    const manualRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie },
      payload: {
        projectCode: 'inspection-leads',
        slug: `manual-${suffix}`,
        title: '公众号人工导出稿',
        channel: 'wechat',
        adapterMode: 'manual_export',
        targetAudience: '运维经理',
        brief: '导出微信排版并回填真实文章链接。',
        citedEvidenceIds: [],
        budgetUnits: 1,
      },
    });
    const manualId = manualRes.json().campaign.id as string;
    await app.inject({ method: 'POST', url: `/api/enterprises/${entId}/campaigns/${manualId}/generate`, headers: { cookie }, payload: {} });
    await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${manualId}/reviews`,
      headers: { cookie },
      payload: { reviewerActorId: reviewerAActor.id, decision: 'approved', rationale: '同意导出' },
    });
    const exportRes = await app.inject({ method: 'POST', url: `/api/enterprises/${entId}/campaigns/${manualId}/publish`, headers: { cookie }, payload: {} });
    assert.equal(exportRes.json().campaign.status, 'exported');
    const backfillRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${manualId}/backfill`,
      headers: { cookie },
      payload: { publishedUrl: 'https://mp.weixin.qq.com/s/example-post', externalPostId: 'wx-123', actualSpendUnits: 1 },
    });
    assert.equal(backfillRes.statusCode, 200, backfillRes.body);
    assert.equal(backfillRes.json().campaign.status, 'published');

    // 8. Cross-project revocation cascade suspends landing campaign and closes public page
    const revokeEv = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/evidence/${evId}/revoke`,
      headers: { cookie },
      payload: { reason: '发现旧参数需撤回并挂起活动' },
    });
    assert.equal(revokeEv.statusCode, 200, revokeEv.body);
    assert.ok(revokeEv.json().suspendedCampaignIds.includes(landingCampId));

    const anonAfterRevoke = await app.inject({ method: 'GET', url: `/api/public/p/${entSlug}/landing-${suffix}` });
    assert.equal(anonAfterRevoke.statusCode, 404);

    // 9. Task lease stale generation rejection & 3-attempt dead_letter cap
    const { task: leaseTask } = await enqueueOrGetTask(dbHandle.db, {
      enterpriseId: entId,
      campaignId: landingCampId,
      projectCode: 'embodied-launch',
      taskType: 'marketing_pipeline',
      dedupKey: `lease-drill-${suffix}`,
      userId,
      maxAttempts: 3,
    });
    const c1 = await claimTaskLease(dbHandle.db, { enterpriseId: entId, taskId: leaseTask.id, leaseOwner: 'w1' });
    await failTaskLease(dbHandle.db, { enterpriseId: entId, taskId: leaseTask.id, leaseOwner: 'w1', generation: c1.generation, errorMessage: 'err1' });
    const c2 = await claimTaskLease(dbHandle.db, { enterpriseId: entId, taskId: leaseTask.id, leaseOwner: 'w2' });
    // Stale generation from w1 MUST fail with 409
    await assert.rejects(() =>
      completeTaskLease(dbHandle.db, { enterpriseId: entId, taskId: leaseTask.id, leaseOwner: 'w1', generation: c1.generation }),
    );
    await failTaskLease(dbHandle.db, { enterpriseId: entId, taskId: leaseTask.id, leaseOwner: 'w2', generation: c2.generation, errorMessage: 'err2' });
    const c3 = await claimTaskLease(dbHandle.db, { enterpriseId: entId, taskId: leaseTask.id, leaseOwner: 'w3' });
    const dead = await failTaskLease(dbHandle.db, { enterpriseId: entId, taskId: leaseTask.id, leaseOwner: 'w3', generation: c3.generation, errorMessage: 'err3' });
    assert.equal(dead.status, 'dead_letter');
    await assert.rejects(() =>
      claimTaskLease(dbHandle.db, { enterpriseId: entId, taskId: leaseTask.id, leaseOwner: 'w4' }),
    );
  } finally {
    await app.close();
    await new Promise<void>((resolveClose) => gatewayServer.close(() => resolveClose()));
    if (createdEnterpriseIds.length > 0) {
      await dbHandle.db.delete(modelRequests).where(inArray(modelRequests.enterpriseId, createdEnterpriseIds));
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEnterpriseIds));
    }
    await dbHandle.db.delete(users).where(inArray(users.email, [email]));
    await redis.close();
    storage.destroy();
    await dbHandle.close();
  }
});
