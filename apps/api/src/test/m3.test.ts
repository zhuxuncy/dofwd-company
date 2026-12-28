import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createDb, enterprises, loadRuntimeConfig, runMigrations, users } from '@dofwd-company/db';
import { verifyDutyAuthority } from '@dofwd-company/governance';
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

test('M3 integration: A01 revisit, A02 research dedup, A06 handover recusal, plugin hot-toggle & A08+T01+QA+retest, A12 custom duty, and memory revocation', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-m3-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });

  const suffix = randomUUID().slice(0, 8);
  const email = `m3-${suffix}@test.local`;
  let entId = '';

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
  });

  try {
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email, displayName: 'M3 测试负责人', password: 'UserPass123!' },
    });
    const cookie = cookieHeader(reg, 'dc_user_sid');

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie },
      payload: { name: '全九岗闭环企业', slug: `m3-ent-${suffix}`, template: 'robot-marketing' },
    });
    assert.equal(entRes.statusCode, 201, entRes.body);
    entId = entRes.json().enterprise.id as string;

    // Commit template drafts
    const snap = (await app.inject({ method: 'GET', url: `/api/enterprises/${entId}/control`, headers: { cookie } })).json();
    const draftIds = (snap.bindings as Array<{ id: string; status: string }>).filter((b) => b.status === 'draft').map((b) => b.id);
    const commit1 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/control/commit`,
      headers: { cookie },
      payload: { expectedRevision: snap.revision, bindingIds: draftIds },
    });
    assert.equal(commit1.statusCode, 200, commit1.body);
    let rev = commit1.json().revision as number;

    const actors = snap.actors as Array<{ id: string; subjectCode: string }>;
    const salesActor = actors.find((a) => a.subjectCode === 'ai-sales')!;
    const engineerActor = actors.find((a) => a.subjectCode === 'engineer-a')!;
    const qaActor = actors.find((a) => a.subjectCode === 'reviewer-b')!;

    // 1. A01 Portfolio reviews (round 1 -> round 2)
    const pv1 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/portfolio/reviews`,
      headers: { cookie },
      payload: { triggerCondition: '首轮基线复盘', revisitDelaySeconds: 120 },
    });
    assert.equal(pv1.statusCode, 201, pv1.body);
    assert.equal(pv1.json().review.roundNo, 1);

    const pv2 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/portfolio/reviews`,
      headers: { cookie },
      payload: { triggerCondition: '二轮追踪复盘', revisitDelaySeconds: 0 },
    });
    assert.equal(pv2.statusCode, 201);
    assert.equal(pv2.json().review.roundNo, 2);

    // 2. A02 Research report with URL dedup & canApproveSpec=false
    const resReport = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/research`,
      headers: { cookie },
      payload: {
        topic: '工业园区四足机器人需求',
        summary: '夜间巡检痛点明确，但采购周期偏长。',
        sources: [
          { url: 'https://Example.com/report/?utm_source=wx#s1', title: '报告 1' },
          { url: 'https://example.com/report', title: '报告 1 重复' },
          { url: 'https://example.com/survey', title: '调研 2' },
        ],
        counterEvidence: '部分老旧厂区地面坡度超过设备标定上限。',
        uncertaintyNote: '样本集中在华东制造园区，其他区域尚待验证。',
      },
    });
    assert.equal(resReport.statusCode, 201, resReport.body);
    assert.equal(resReport.json().report.rawSourceCount, 3);
    assert.equal(resReport.json().report.dedupedSourceCount, 2);
    assert.equal(resReport.json().report.canApproveSpec, false);

    // 3. A06 Handover recusal (self & same-principal alias blocked)
    const aliasSalesRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/control/actors`,
      headers: { cookie },
      payload: {
        kind: 'human',
        subjectCode: `sales-alias-${suffix}`,
        displayName: '商务同源马甲',
        principalKey: 'agent-sales',
        roles: ['A06'],
        capabilities: ['prospect'],
        rights: ['handover'],
      },
    });
    const salesAliasId = aliasSalesRes.json().actor.id as string;

    const hoRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/handovers`,
      headers: { cookie },
      payload: {
        projectCode: 'embodied-launch',
        customerName: '某电网变电站',
        stage: 'lead_intent',
        amountUnits: 50,
        evidenceSummary: '对方已确认下周技术对接。',
      },
    });
    assert.equal(hoRes.statusCode, 201, hoRes.body);
    const hoId = hoRes.json().handover.id as string;

    const selfAccept = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/handovers/${hoId}/decide`,
      headers: { cookie },
      payload: { recipientActorId: salesActor.id, decision: 'accepted', note: '自接测试' },
    });
    assert.equal(selfAccept.statusCode, 409);

    const aliasAccept = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/handovers/${hoId}/decide`,
      headers: { cookie },
      payload: { recipientActorId: salesAliasId, decision: 'accepted', note: '马甲代接测试' },
    });
    assert.equal(aliasAccept.statusCode, 409);

    const okAccept = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/handovers/${hoId}/decide`,
      headers: { cookie },
      payload: { recipientActorId: engineerActor.id, decision: 'accepted', note: '独立接收并安排对接' },
    });
    assert.equal(okAccept.statusCode, 200);
    assert.equal(okAccept.json().handover.status, 'accepted');

    // 4. Plugin hot-toggle + A08 -> T01 -> A09(quality) -> customer retest
    const tk1 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/tickets`,
      headers: { cookie },
      payload: {
        projectCode: 'inspection-leads',
        kind: 'defect',
        customerLabel: '客户 A（已脱敏）',
        sanitizedCase: '低温模式下充电桩对接偶发超时。',
      },
    });
    assert.equal(tk1.statusCode, 201, tk1.body);
    const tk1Id = tk1.json().ticket.id as string;

    // Plugin disabled by default -> dispatch rejected 409
    const dispatchOff = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/tickets/${tk1Id}/dispatch-repair`,
      headers: { cookie },
      payload: {},
    });
    assert.equal(dispatchOff.statusCode, 409);

    // Enable plugin + bind T01 technical duty
    const enablePlugin = await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/plugins/technical_repair`,
      headers: { cookie },
      payload: { enabled: true, reason: '上线缺陷维修闭环' },
    });
    assert.equal(enablePlugin.statusCode, 200);

    const nowIso = new Date(Date.now() - 60_000).toISOString();
    const futureIso = new Date(Date.now() + 86400_000 * 30).toISOString();
    const t01Draft = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/control/drafts`,
      headers: { cookie },
      payload: {
        actorId: engineerActor.id,
        roleCode: 'T01',
        dutyKey: 'technical',
        dutyVersion: 1,
        relation: 'lead',
        projectScope: '*',
        effectiveFrom: nowIso,
        effectiveUntil: futureIso,
      },
    });
    const commitT01 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/control/commit`,
      headers: { cookie },
      payload: { expectedRevision: rev, bindingIds: [t01Draft.json().binding.id] },
    });
    assert.equal(commitT01.statusCode, 200, commitT01.body);
    rev = commitT01.json().revision as number;

    const dispatchOn = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/tickets/${tk1Id}/dispatch-repair`,
      headers: { cookie },
      payload: {},
    });
    assert.equal(dispatchOn.statusCode, 200, dispatchOn.body);

    const submitFix = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/tickets/${tk1Id}/submit-repair`,
      headers: { cookie },
      payload: {
        repairEvidence: '补丁 #42 修复温控重试窗口',
        impactScope: '仅影响低温充电模块',
        rollbackPlan: '回退固件 v2.3.1',
      },
    });
    assert.equal(submitFix.statusCode, 200);
    assert.equal(submitFix.json().ticket.status, 'awaiting_qa');

    // Repair engineer CANNOT self-QA
    const selfQa = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/tickets/${tk1Id}/qa`,
      headers: { cookie },
      payload: { qaActorId: engineerActor.id, passed: true, qaNote: '自检测试' },
    });
    assert.equal(selfQa.statusCode, 409);
    assert.equal(selfQa.json().error.code, 'RECUSAL_CONFLICT');

    // Retest before QA MUST fail
    const earlyRetest = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/tickets/${tk1Id}/customer-retest`,
      headers: { cookie },
      payload: { confirmed: true, customerSignoffName: '客户王工', retestNote: '提前结案测试' },
    });
    assert.equal(earlyRetest.statusCode, 409);

    // Independent QA passes -> customer confirms -> closed
    const qaPass = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/tickets/${tk1Id}/qa`,
      headers: { cookie },
      payload: { qaActorId: qaActor.id, passed: true, qaNote: '冷库回归验证通过' },
    });
    assert.equal(qaPass.statusCode, 200, qaPass.body);

    const retestOk = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/tickets/${tk1Id}/customer-retest`,
      headers: { cookie },
      payload: { confirmed: true, customerSignoffName: '客户王工', retestNote: '现场确认恢复正常' },
    });
    assert.equal(retestOk.statusCode, 200);
    assert.equal(retestOk.json().ticket.status, 'closed');

    // Hot-disable plugin -> new defect dispatch blocked again
    await app.inject({
      method: 'PATCH',
      url: `/api/enterprises/${entId}/plugins/technical_repair`,
      headers: { cookie },
      payload: { enabled: false, reason: '热停用测试' },
    });
    const tk2 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/tickets`,
      headers: { cookie },
      payload: { projectCode: 'inspection-leads', kind: 'defect', customerLabel: '客户 B', sanitizedCase: '停用后新缺陷测试' },
    });
    const dispatchOffAgain = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/tickets/${tk2.json().ticket.id}/dispatch-repair`,
      headers: { cookie },
      payload: {},
    });
    assert.equal(dispatchOffAgain.statusCode, 409);

    // 5. Dynamic extension role A12 registered and authorized through existing access control plane
    const customDuty = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/duties/custom`,
      headers: { cookie },
      payload: {
        roleCode: 'A12',
        dutyKey: 'compliance',
        name: '行业合规审查',
        capability: 'compliance',
        requiredRight: 'compliance.check',
        independentKind: null,
        outputSpec: '合规审查意见书',
        acceptanceSpec: '按法规清单逐项核验',
      },
    });
    assert.equal(customDuty.statusCode, 201, customDuty.body);

    const a12Actor = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/control/actors`,
      headers: { cookie },
      payload: {
        kind: 'human',
        subjectCode: `a12-officer-${suffix}`,
        displayName: '合规专员',
        principalKey: 'human-compliance',
        roles: ['A12'],
        capabilities: ['compliance'],
        rights: ['compliance.check'],
      },
    });
    const a12Draft = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/control/drafts`,
      headers: { cookie },
      payload: {
        actorId: a12Actor.json().actor.id,
        roleCode: 'A12',
        dutyKey: 'compliance',
        dutyVersion: 1,
        relation: 'lead',
        projectScope: '*',
        effectiveFrom: nowIso,
        effectiveUntil: futureIso,
      },
    });
    const commitA12 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/control/commit`,
      headers: { cookie },
      payload: { expectedRevision: rev, bindingIds: [a12Draft.json().binding.id] },
    });
    assert.equal(commitA12.statusCode, 200, commitA12.body);

    const authA12 = await verifyDutyAuthority(dbHandle.db, entId, {
      projectCode: 'embodied-launch',
      dutyKey: 'compliance',
      relation: 'lead',
    });
    assert.equal(authA12.ok, true);

    // 6. Experience memory create -> revoke -> double revoke 409
    const mem = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/memories`,
      headers: { cookie },
      payload: { category: 'marketing', title: '低温工况须提前标明边界', lessonText: '对外宣传续航与防护时同步注明温度区间。' },
    });
    assert.equal(mem.statusCode, 201);
    const memId = mem.json().memory.id as string;

    const revMem = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/memories/${memId}/revoke`,
      headers: { cookie },
      payload: { reason: '已并入新版标准规范' },
    });
    assert.equal(revMem.statusCode, 200);
    assert.equal(revMem.json().memory.status, 'revoked');

    const dupRevMem = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/memories/${memId}/revoke`,
      headers: { cookie },
      payload: { reason: '重复撤回测试' },
    });
    assert.equal(dupRevMem.statusCode, 409);
  } finally {
    await app.close();
    if (entId) await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, [entId]));
    await dbHandle.db.delete(users).where(inArray(users.email, [email]));
    await redis.close();
    storage.destroy();
    await dbHandle.close();
  }
});
