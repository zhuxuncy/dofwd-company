import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  budgetReservations,
  campaigns,
  channelActions,
  createDb,
  enterprises,
  governanceDecisions,
  loadRuntimeConfig,
  projects,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { and, eq, inArray } from 'drizzle-orm';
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

test('REQ-074: governance policies lifecycle, C2 advisory ack, publish zero-leak gate, concurrent resolve race, revision invalidation & tenant isolation', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req074-test`,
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
    gatewayUrl: 'http://127.0.0.1:3202',
    registrationMode: 'open',
  });

  const suffix = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  async function createEnterpriseAndApprovedCampaign(
    cookie: string,
    slugSuffix: string,
    title: string,
  ) {
    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie },
      payload: {
        name: `REQ074 Co ${slugSuffix}`,
        slug: `req074-${slugSuffix}`,
        template: 'robot-marketing',
      },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    const enterpriseId = entRes.json().enterprise.id as string;
    createdEntIds.push(enterpriseId);

    const actRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${enterpriseId}/control/activate-recommended`,
      headers: { cookie },
      payload: {},
    });
    assert.equal(actRes.statusCode, 200, actRes.body);

    const [proj] = await dbHandle.db
      .select()
      .from(projects)
      .where(eq(projects.enterpriseId, enterpriseId))
      .limit(1);
    assert.ok(proj, 'expected default project');

    const [ownerRow] = await dbHandle.db
      .select()
      .from(users)
      .where(inArray(users.id, createdUserIds))
      .limit(1);
    assert.ok(ownerRow);

    const [camp] = await dbHandle.db
      .insert(campaigns)
      .values({
        enterpriseId,
        projectCode: proj.code,
        slug: `camp-${slugSuffix}`,
        title,
        channel: 'xiaohongshu',
        adapterMode: 'simulated',
        targetAudience: '个人开发者',
        brief: '多 AI 协作提效测试活动',
        copyHeadline: '别再做 AI 搬运工',
        copyBody: '同一个话题里完成分工与整理。',
        budgetUnits: 2,
        status: 'approved',
        revisionNo: 1,
        createdByUserId: ownerRow.id,
      })
      .returning();
    assert.ok(camp);
    return { enterpriseId, campaign: camp, projectCode: proj.code };
  }

  try {
    // Register User A & User B
    const regA = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `req074-a-${suffix}@example.com`,
        password: 'Password123!',
        displayName: 'Owner A',
      },
    });
    assert.equal(regA.statusCode, 201, regA.body);
    createdUserIds.push(regA.json().user.id as string);
    const cookieA = cookieHeader(regA, 'dc_user_sid');

    const regB = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `req074-b-${suffix}@example.com`,
        password: 'Password123!',
        displayName: 'Owner B',
      },
    });
    assert.equal(regB.statusCode, 201, regB.body);
    createdUserIds.push(regB.json().user.id as string);
    const cookieB = cookieHeader(regB, 'dc_user_sid');

    // Scenario 1: Legacy enterprise without any governance rules publishes unchanged.
    const legacy = await createEnterpriseAndApprovedCampaign(cookieA, `legacy-${suffix}`, '旧企业默认活动');
    const legacyPub = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${legacy.enterpriseId}/campaigns/${legacy.campaign.id}/publish`,
      headers: { cookie: cookieA },
      payload: {},
    });
    assert.equal(legacyPub.statusCode, 200, legacyPub.body);
    assert.equal(legacyPub.json().campaign.status, 'published');

    // Scenario 2: Policy draft / preview / C2 advisory ack / activate idempotency / stale revision
    const entResB = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: cookieB },
      payload: { name: `REQ074 Co B ${suffix}`, slug: `req074-b-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entResB.statusCode, 201, entResB.body);
    const entBId = entResB.json().enterprise.id as string;
    createdEntIds.push(entBId);

    const draftRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${legacy.enterpriseId}/policies/draft`,
      headers: { cookie: cookieA },
      payload: { text: '以后新品上市前开一次上市会，我要看定价、库存和风险。' },
    });
    assert.equal(draftRes.statusCode, 200, draftRes.body);
    assert.equal(draftRes.json().draft.afterMeeting, null);

    // Preview with null afterMeeting must be rejected (400/422)
    const badPreview = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${legacy.enterpriseId}/policies/preview`,
      headers: { cookie: cookieA },
      payload: draftRes.json().draft,
    });
    assert.ok(badPreview.statusCode === 400 || badPreview.statusCode === 422, badPreview.body);

    // Activate brand_launch + wait rule (R1)
    const brandPreview = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${legacy.enterpriseId}/policies/preview`,
      headers: { cookie: cookieA },
      payload: {
        ...draftRes.json().draft,
        title: '品牌首发必须批准',
        scope: 'brand_launch',
        afterMeeting: 'wait',
        approverRole: 'owner',
      },
    });
    assert.equal(brandPreview.statusCode, 200, brandPreview.body);
    assert.equal(brandPreview.json().hasHardConflict, false);

    const reqId1 = `act-brand-${suffix}`;
    const activateBrand = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${legacy.enterpriseId}/policies/activate`,
      headers: { cookie: cookieA },
      payload: {
        previewId: brandPreview.json().previewId,
        expectedRevision: 0,
        ackIds: [],
        requestId: reqId1,
      },
    });
    assert.equal(activateBrand.statusCode, 201, activateBrand.body);
    assert.equal(activateBrand.json().currentRevision, 1);

    // Idempotent replay returns same rule without creating a duplicate
    const activateReplay = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${legacy.enterpriseId}/policies/activate`,
      headers: { cookie: cookieA },
      payload: {
        previewId: brandPreview.json().previewId,
        expectedRevision: 0,
        ackIds: [],
        requestId: reqId1,
      },
    });
    assert.equal(activateReplay.statusCode, 200, activateReplay.body);
    assert.equal(activateReplay.json().idempotent, true);

    // C2: Preview all_new + auto rule must report advisory ackId for existing brand wait rule
    const autoPreview = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${legacy.enterpriseId}/policies/preview`,
      headers: { cookie: cookieA },
      payload: {
        ...draftRes.json().draft,
        title: '常规新品自动推进',
        scope: 'all_new',
        afterMeeting: 'auto',
        approverRole: null,
      },
    });
    assert.equal(autoPreview.statusCode, 200, autoPreview.body);
    const ackIds = autoPreview.json().requiredAckIds as string[];
    assert.ok(ackIds.length >= 1, 'expected advisory ackId for overlapping stricter brand rule');

    // Missing ackIds must fail
    const actNoAck = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${legacy.enterpriseId}/policies/activate`,
      headers: { cookie: cookieA },
      payload: {
        previewId: autoPreview.json().previewId,
        expectedRevision: 1,
        ackIds: [],
        requestId: `act-auto-noack-${suffix}`,
      },
    });
    assert.ok(actNoAck.statusCode === 400 || actNoAck.statusCode === 422, actNoAck.body);

    // Stale expectedRevision returns 409
    const actStaleRev = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${legacy.enterpriseId}/policies/activate`,
      headers: { cookie: cookieA },
      payload: {
        previewId: autoPreview.json().previewId,
        expectedRevision: 0,
        ackIds,
        requestId: `act-auto-stale-${suffix}`,
      },
    });
    assert.equal(actStaleRev.statusCode, 409, actStaleRev.body);

    // Providing ackIds succeeds and brand scenario still requires approval
    const actAutoOk = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${legacy.enterpriseId}/policies/activate`,
      headers: { cookie: cookieA },
      payload: {
        previewId: autoPreview.json().previewId,
        expectedRevision: 1,
        ackIds,
        requestId: `act-auto-ok-${suffix}`,
      },
    });
    assert.equal(actAutoOk.statusCode, 201, actAutoOk.body);
    assert.equal(actAutoOk.json().currentRevision, 2);

    // Scenario 3: New brand_launch campaign created AFTER policy activation -> hard gate + zero budget leak
    const [gatedCamp] = await dbHandle.db
      .insert(campaigns)
      .values({
        enterpriseId: legacy.enterpriseId,
        projectCode: legacy.projectCode,
        slug: `brand-launch-${suffix}`,
        title: '随行杯品牌首发',
        channel: 'xiaohongshu',
        adapterMode: 'simulated',
        targetAudience: '都市白领',
        brief: '新品上市测试',
        copyHeadline: '随行杯首发',
        copyBody: '首批限量 600 件。',
        budgetUnits: 3,
        status: 'approved',
        revisionNo: 1,
        createdByUserId: regA.json().user.id as string,
      })
      .returning();
    assert.ok(gatedCamp);

    // Classify as brand_launch & provide all materials + meeting summary
    const launchRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${legacy.enterpriseId}/launch-items`,
      headers: { cookie: cookieA },
      payload: {
        campaignId: gatedCamp.id,
        launchClass: 'brand_launch',
        materialsStatus: { price: true, inventory: true, risk: true },
        meetingSummary: '首周预计需求 1000 件，现货 600 件，建议限量首发。',
      },
    });
    assert.equal(launchRes.statusCode, 200, launchRes.body);

    // Attempt publish before approval -> must return 409 with persisted decisionId & ZERO budget reservation
    const blockedPub = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${legacy.enterpriseId}/campaigns/${gatedCamp.id}/publish`,
      headers: { cookie: cookieA },
      payload: {},
    });
    assert.equal(blockedPub.statusCode, 409, blockedPub.body);
    const decisionIdV1 = blockedPub.json().error.details.decisionId as string;
    assert.ok(decisionIdV1, 'expected persisted decisionId');

    const resBefore = await dbHandle.db
      .select()
      .from(budgetReservations)
      .where(
        and(
          eq(budgetReservations.enterpriseId, legacy.enterpriseId),
          eq(budgetReservations.taskKey, `campaign:${gatedCamp.id}:publish`),
        ),
      );
    const actionsBefore = await dbHandle.db
      .select()
      .from(channelActions)
      .where(eq(channelActions.campaignId, gatedCamp.id));
    assert.equal(resBefore.length, 0, 'blocked publish must reserve ZERO budget');
    assert.equal(actionsBefore.length, 0, 'blocked publish must create ZERO channel actions');

    // Verify decision exists in DB & tenant isolation blocks Enterprise B
    const crossRead = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${legacy.enterpriseId}/decisions`,
      headers: { cookie: cookieB },
    });
    assert.equal(crossRead.statusCode, 403);

    const crossResolve = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${legacy.enterpriseId}/decisions/${decisionIdV1}/resolve`,
      headers: { cookie: cookieB },
      payload: {
        decision: 'approved',
        expectedRevision: 1,
        requestId: `cross-res-${suffix}`,
      },
    });
    assert.equal(crossResolve.statusCode, 403);

    // Concurrent approve vs reject race -> exactly 1 succeeds (200), 1 conflicts (409)
    const [raceApprove, raceReject] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/enterprises/${legacy.enterpriseId}/decisions/${decisionIdV1}/resolve`,
        headers: { cookie: cookieA },
        payload: {
          decision: 'approved',
          expectedRevision: 1,
          requestId: `race-app-${suffix}`,
        },
      }),
      app.inject({
        method: 'POST',
        url: `/api/enterprises/${legacy.enterpriseId}/decisions/${decisionIdV1}/resolve`,
        headers: { cookie: cookieA },
        payload: {
          decision: 'rejected',
          expectedRevision: 1,
          requestId: `race-rej-${suffix}`,
        },
      }),
    ]);
    const codes = [raceApprove.statusCode, raceReject.statusCode].sort();
    assert.deepEqual(codes, [200, 409], `expected [200,409], got ${codes}`);

    // If reject won the race, ensure fresh V2 flow tests approval invalidation & publish cleanly
    await dbHandle.db
      .update(campaigns)
      .set({ revisionNo: 2, copyHeadline: '随行杯首发 V2' })
      .where(eq(campaigns.id, gatedCamp.id));

    // Old V1 approval (even if approved) MUST NOT unlock V2!
    const blockedV2 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${legacy.enterpriseId}/campaigns/${gatedCamp.id}/publish`,
      headers: { cookie: cookieA },
      payload: {},
    });
    assert.equal(blockedV2.statusCode, 409, blockedV2.body);
    const decisionIdV2 = blockedV2.json().error.details.decisionId as string;
    assert.ok(decisionIdV2 && decisionIdV2 !== decisionIdV1, 'expected new V2 decision');

    // Old V1 expectedRevision against V2 decision returns 409
    const wrongRev = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${legacy.enterpriseId}/decisions/${decisionIdV2}/resolve`,
      headers: { cookie: cookieA },
      payload: {
        decision: 'approved',
        expectedRevision: 1,
        requestId: `wrong-rev-${suffix}`,
      },
    });
    assert.equal(wrongRev.statusCode, 409);

    // Approve V2 properly
    const approveV2 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${legacy.enterpriseId}/decisions/${decisionIdV2}/resolve`,
      headers: { cookie: cookieA },
      payload: {
        decision: 'approved',
        expectedRevision: 2,
        requestId: `approve-v2-${suffix}`,
      },
    });
    assert.equal(approveV2.statusCode, 200, approveV2.body);

    // Publish V2 now succeeds and reserves budget once
    const pubV2 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${legacy.enterpriseId}/campaigns/${gatedCamp.id}/publish`,
      headers: { cookie: cookieA },
      payload: {},
    });
    assert.equal(pubV2.statusCode, 200, pubV2.body);
    assert.equal(pubV2.json().campaign.status, 'published');

    // Replay publish is idempotent
    const pubV2Replay = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${legacy.enterpriseId}/campaigns/${gatedCamp.id}/publish`,
      headers: { cookie: cookieA },
      payload: {},
    });
    assert.equal(pubV2Replay.statusCode, 200, pubV2Replay.body);
    assert.equal(pubV2Replay.json().idempotent, true);

    const resAfter = await dbHandle.db
      .select()
      .from(budgetReservations)
      .where(
        and(
          eq(budgetReservations.enterpriseId, legacy.enterpriseId),
          eq(budgetReservations.taskKey, `campaign:${gatedCamp.id}:publish`),
        ),
      );
    assert.equal(resAfter.length, 1, 'expected exactly one budget reservation after idempotent publish');

    // Verify old decision cannot still be mutated
    const [decV1Row] = await dbHandle.db
      .select()
      .from(governanceDecisions)
      .where(eq(governanceDecisions.id, decisionIdV1))
      .limit(1);
    assert.ok(decV1Row && decV1Row.status !== 'pending');
  } finally {
    await app.close();
    if (createdEntIds.length > 0) {
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await redis.close();
    await dbHandle.close();
  }
});
