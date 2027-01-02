import {
  getOfficialRuntimeSkillAssets,
  runRoleAgentTurn,
  type GatewayInferFn,
} from '@dofwd-company/agent-runtime';
import type { ExecutionTraceStep } from '@dofwd-company/contracts';
import { createDb, deriveGatewayInternalToken, loadRuntimeConfig } from '@dofwd-company/db';
import {
  claimTaskLease,
  commitFencedCampaignPipelineOutputs,
  ensurePreviousMonthSettlement,
  evaluateOperatingHubWatches,
  executeScheduledRevisitJob,
  failTaskLease,
  quarantineMemoriesByRevokedEvidence,
  recoverDueOperatingHubCycles,
  recoverDueRevisitJobs,
  resolveEffectiveSkillsForRole,
  resolveRuntimeKnowledgeForRole,
  resolveRuntimeMemoriesForRole,
  runDuePricingWatches,
  saveTaskStepResult,
  suspendCampaignsByRevokedEvidence,
  verifyEffectiveDutyAuthority,
} from '@dofwd-company/governance';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';

const config = loadRuntimeConfig();
const dbHandle = createDb(config.databaseUrl);
const internalToken = deriveGatewayInternalToken(config.sessionSecret);
const gatewayBaseUrl = `http://127.0.0.1:${config.gatewayPort}`;

const connectionOptions = {
  host: config.redisHost,
  port: config.redisPort,
  password: config.redisPassword,
  maxRetriesPerRequest: null,
};

const subscriber = new Redis({
  host: config.redisHost,
  port: config.redisPort,
  password: config.redisPassword,
});

const publisher = new Redis({
  host: config.redisHost,
  port: config.redisPort,
  password: config.redisPassword,
});

const controlQueue = new Queue('control-events', {
  prefix: config.redisPrefix,
  connection: connectionOptions,
});

const marketingQueue = new Queue<{ enterpriseId: string; taskId: string; providerId?: string }>(
  'marketing-tasks',
  {
    prefix: config.redisPrefix,
    connection: connectionOptions,
  },
);

const revisitQueue = new Queue<{ enterpriseId: string; reviewId: string; roundNo: number }>(
  'portfolio-revisit',
  {
    prefix: config.redisPrefix,
    connection: connectionOptions,
  },
);

const callGatewayInfer: GatewayInferFn = async (payload) => {
  const res = await fetch(`${gatewayBaseUrl}/internal/infer`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-gateway-token': internalToken,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(45_000),
  });
  const text = await res.text();
  const body = text
    ? (JSON.parse(text) as {
        request?: {
          id: string;
          requestId: string;
          model: string;
          status: 'in_flight' | 'succeeded' | 'failed' | 'unknown';
          inputTokens: number;
          outputTokens: number;
          cacheReadTokens?: number;
          cacheWriteTokens?: number;
          responseText: string | null;
          errorMessage: string | null;
          finishReason: string | null;
        };
        idempotent?: boolean;
        error?: { message?: string };
      })
    : {};
  if (!res.ok || !body.request) {
    throw new Error(body.error?.message ?? `模型网关返回 HTTP ${res.status}`);
  }
  return { request: body.request, idempotent: Boolean(body.idempotent) };
};

async function processMarketingJob(job: { enterpriseId: string; taskId: string; providerId?: string }) {
  const leaseOwner = `worker:${process.pid}`;
  const leased = await claimTaskLease(dbHandle.db, {
    enterpriseId: job.enterpriseId,
    taskId: job.taskId,
    leaseOwner,
  });

  try {
    const campRes = await dbHandle.pool.query(
      'SELECT id, project_code, title, channel, adapter_mode, target_audience, brief, cited_evidence_ids, cited_evidence_codes, selected_skill_keys, created_by_user_id FROM campaigns WHERE id = $1 AND enterprise_id = $2',
      [leased.campaignId, job.enterpriseId],
    );
    const camp = campRes.rows[0] as
      | {
          id: string;
          project_code: string;
          title: string;
          channel: string;
          adapter_mode: string;
          target_audience: string;
          brief: string;
          cited_evidence_ids: string[];
          cited_evidence_codes: string[];
          selected_skill_keys: string[] | null;
          created_by_user_id: string | null;
        }
      | undefined;
    if (!camp) throw new Error('推广活动不存在');

    const steps = {
      ...(leased.stepStateJson as Record<
        string,
        {
          actorId: string;
          leadActorId?: string;
          actorName: string;
          text: string;
          headline?: string;
          body?: string;
          requestId: string;
          traceStep?: ExecutionTraceStep;
        } | undefined
      >),
    };

    let pos = steps.position;
    if (!pos) {
      const auth = await verifyEffectiveDutyAuthority(dbHandle.db, job.enterpriseId, {
        projectCode: camp.project_code,
        dutyKey: 'position',
      });
      if (!auth.ok) throw new Error(auth.message);
      const [skills, knowledgeDocs, memories] = await Promise.all([
        resolveEffectiveSkillsForRole(
          dbHandle.db,
          job.enterpriseId,
          'role_a07',
          camp.selected_skill_keys,
        ),
        resolveRuntimeKnowledgeForRole(dbHandle.db, job.enterpriseId, 'role_a07', camp.title),
        resolveRuntimeMemoriesForRole(dbHandle.db, job.enterpriseId, 'role_a07'),
      ]);
      const requestId = `mkt:${leased.id}:pos`;
      const turn = await runRoleAgentTurn({
        stepKey: 'position',
        roleKey: 'role_a07',
        skills,
        skillAssets: getOfficialRuntimeSkillAssets(skills.filter((s) => s.source === 'platform').map((s) => s.skillKey)),
        knowledgeDocs,
        memories,
        evidenceCodes: camp.cited_evidence_codes ?? [],
        taskPrompt: `定位：${camp.title}，受众：${camp.target_audience}，简报：${camp.brief}`,
        gatewayInfer: callGatewayInfer,
        enterpriseId: job.enterpriseId,
        userId: camp.created_by_user_id ?? undefined,
        providerId: job.providerId,
        requestKind: 'reasoning',
        projectCode: camp.project_code,
        campaignId: camp.id,
        requestId,
        purpose: 'campaign.position',
      });
      pos = { actorId: auth.executor.id, leadActorId: auth.lead.id, actorName: auth.executor.displayName, text: turn.text, requestId, traceStep: turn.traceStep };
      await saveTaskStepResult(dbHandle.db, {
        enterpriseId: job.enterpriseId,
        taskId: leased.id,
        leaseOwner,
        generation: leased.generation,
        stepKey: 'position',
        stepValue: pos as unknown as Record<string, unknown>,
      });
    }

    let copy = steps.copy;
    if (!copy) {
      const auth = await verifyEffectiveDutyAuthority(dbHandle.db, job.enterpriseId, {
        projectCode: camp.project_code,
        dutyKey: 'copy',
      });
      if (!auth.ok) throw new Error(auth.message);
      const [skills, knowledgeDocs, memories] = await Promise.all([
        resolveEffectiveSkillsForRole(
          dbHandle.db,
          job.enterpriseId,
          'role_a04',
          camp.selected_skill_keys,
        ),
        resolveRuntimeKnowledgeForRole(dbHandle.db, job.enterpriseId, 'role_a04', `${camp.title} ${camp.channel}`),
        resolveRuntimeMemoriesForRole(dbHandle.db, job.enterpriseId, 'role_a04'),
      ]);
      const requestId = `mkt:${leased.id}:copy`;
      const turn = await runRoleAgentTurn({
        stepKey: 'copy',
        roleKey: 'role_a04',
        skills,
        skillAssets: getOfficialRuntimeSkillAssets(skills.filter((s) => s.source === 'platform').map((s) => s.skillKey)),
        knowledgeDocs,
        memories,
        evidenceCodes: camp.cited_evidence_codes ?? [],
        taskPrompt: `文案：基于定位 ${pos.text}`,
        gatewayInfer: callGatewayInfer,
        enterpriseId: job.enterpriseId,
        userId: camp.created_by_user_id ?? undefined,
        providerId: job.providerId,
        requestKind: 'chat',
        projectCode: camp.project_code,
        campaignId: camp.id,
        requestId,
        purpose: 'campaign.copy',
      });
      copy = {
        actorId: auth.executor.id,
        leadActorId: auth.lead.id,
        actorName: auth.executor.displayName,
        text: turn.text,
        headline: `${camp.title} · ${camp.channel} 推广稿`,
        body: `${turn.text}\n\n${camp.brief}`,
        requestId,
        traceStep: turn.traceStep,
      };
      await saveTaskStepResult(dbHandle.db, {
        enterpriseId: job.enterpriseId,
        taskId: leased.id,
        leaseOwner,
        generation: leased.generation,
        stepKey: 'copy',
        stepValue: copy as unknown as Record<string, unknown>,
      });
    }

    let growth = steps.growth;
    if (!growth) {
      const auth = await verifyEffectiveDutyAuthority(dbHandle.db, job.enterpriseId, {
        projectCode: camp.project_code,
        dutyKey: 'growth',
      });
      if (!auth.ok) throw new Error(auth.message);
      const [skills, knowledgeDocs, memories] = await Promise.all([
        resolveEffectiveSkillsForRole(
          dbHandle.db,
          job.enterpriseId,
          'role_a05',
          camp.selected_skill_keys,
        ),
        resolveRuntimeKnowledgeForRole(dbHandle.db, job.enterpriseId, 'role_a05', camp.channel),
        resolveRuntimeMemoriesForRole(dbHandle.db, job.enterpriseId, 'role_a05'),
      ]);
      const requestId = `mkt:${leased.id}:growth`;
      const turn = await runRoleAgentTurn({
        stepKey: 'growth',
        roleKey: 'role_a05',
        skills,
        skillAssets: getOfficialRuntimeSkillAssets(skills.filter((s) => s.source === 'platform').map((s) => s.skillKey)),
        knowledgeDocs,
        memories,
        evidenceCodes: camp.cited_evidence_codes ?? [],
        taskPrompt: `渠道分析：${camp.channel} (${camp.adapter_mode})\n待审成稿标题：${copy.headline ?? camp.title}\n待审成稿正文：\n${(copy.body ?? copy.text).slice(0, 4000)}`,
        gatewayInfer: callGatewayInfer,
        enterpriseId: job.enterpriseId,
        userId: camp.created_by_user_id ?? undefined,
        providerId: job.providerId,
        requestKind: 'chat',
        projectCode: camp.project_code,
        campaignId: camp.id,
        requestId,
        purpose: 'campaign.growth',
      });
      growth = { actorId: auth.executor.id, leadActorId: auth.lead.id, actorName: auth.executor.displayName, text: turn.text, requestId, traceStep: turn.traceStep };
      await saveTaskStepResult(dbHandle.db, {
        enterpriseId: job.enterpriseId,
        taskId: leased.id,
        leaseOwner,
        generation: leased.generation,
        stepKey: 'growth',
        stepValue: growth as unknown as Record<string, unknown>,
      });
    }

    const traceSteps = [pos.traceStep, copy.traceStep, growth.traceStep].filter(
      (s): s is ExecutionTraceStep => Boolean(s),
    );
    const allAuthorActorIds = [
      ...new Set(
        [pos.actorId, pos.leadActorId, copy.actorId, copy.leadActorId, growth.actorId, growth.leadActorId].filter(
          (id): id is string => Boolean(id),
        ),
      ),
    ];
    await commitFencedCampaignPipelineOutputs(dbHandle.db, {
      enterpriseId: job.enterpriseId,
      taskId: leased.id,
      leaseOwner,
      generation: leased.generation,
      campaignId: camp.id,
      positioningJson: { summary: pos.text, actorName: pos.actorName, requestId: pos.requestId },
      executionTraceJson: { steps: traceSteps, updatedAt: new Date().toISOString() },
      copyHeadline: copy.headline ?? camp.title,
      copyBody: copy.body ?? copy.text,
      growthNotes: growth.text,
      authorActorIds: allAuthorActorIds,
    });
    return { ok: true, taskId: leased.id };
  } catch (error) {
    await failTaskLease(dbHandle.db, {
      enterpriseId: job.enterpriseId,
      taskId: leased.id,
      leaseOwner,
      generation: leased.generation,
      errorMessage: error instanceof Error ? error.message : String(error),
    }).catch(() => undefined);
    throw error;
  }
}

const controlWorker = new Worker(
  'control-events',
  async (job) => {
    return { acknowledged: true, name: job.name, at: new Date().toISOString() };
  },
  { prefix: config.redisPrefix, connection: connectionOptions },
);

const marketingWorker = new Worker(
  'marketing-tasks',
  async (job) => processMarketingJob(job.data),
  { prefix: config.redisPrefix, connection: connectionOptions },
);

const revisitWorker = new Worker(
  'portfolio-revisit',
  async (job) => {
    const jobId = typeof job.data.jobId === 'string' ? job.data.jobId : null;
    if (jobId) {
      const outcome = await executeScheduledRevisitJob(dbHandle.db, {
        jobId,
        leaseOwner: `worker-${process.pid}`,
      });
      console.log(`[worker] A01 持久化经营重评完成：job=${jobId} status=${outcome.status}`);
      return outcome;
    }
    const swept = await recoverDueRevisitJobs(dbHandle.db, `worker-${process.pid}`);
    console.log(`[worker] A01 经营重评补扫完成：count=${swept.length}`);
    return { status: 'swept', count: swept.length, at: new Date().toISOString() };
  },
  { prefix: config.redisPrefix, connection: connectionOptions },
);

// REQ-047: Periodic DB recovery sweep so Redis flushes or Worker restarts never drop a revisit.
const revisitSweepTimer = setInterval(() => {
  void recoverDueRevisitJobs(dbHandle.db, `worker-${process.pid}`).catch((err) =>
    console.error('[worker] 经营重评周期补扫失败：', err),
  );
}, 15_000);
revisitSweepTimer.unref();
void recoverDueRevisitJobs(dbHandle.db, `worker-${process.pid}`).catch((err) =>
  console.error('[worker] 经营重评启动补扫失败：', err),
);

// REQ-065 Phase 3: Independent idempotent cycle sweep for the new whitebox operating hub.
const operatingHubSweepTimer = setInterval(() => {
  void recoverDueOperatingHubCycles(dbHandle.db, `worker-${process.pid}`).catch((err) =>
    console.error('[worker] 白盒经营中枢周期补扫失败：', err),
  );
}, 30_000);
operatingHubSweepTimer.unref();
void recoverDueOperatingHubCycles(dbHandle.db, `worker-${process.pid}`).catch((err) =>
  console.error('[worker] 白盒经营中枢启动补扫失败：', err),
);

await dbHandle.pool.query('SELECT 1');
await subscriber.subscribe(
  `${config.redisPrefix}:control:changed`,
  `${config.redisPrefix}:evidence:revoked`,
  `${config.redisPrefix}:marketing:enqueue`,
  `${config.redisPrefix}:portfolio:revisit`,
);

subscriber.on('message', (channel, message) => {
  try {
    if (channel === `${config.redisPrefix}:evidence:revoked`) {
      const parsed = JSON.parse(message) as {
        enterpriseId?: string;
        evidenceItemId?: string;
        code?: string;
        affectedProjectCodes?: string[];
      };
      if (parsed.enterpriseId && parsed.evidenceItemId && parsed.code) {
        void Promise.all([
          suspendCampaignsByRevokedEvidence(
            dbHandle.db,
            parsed.enterpriseId,
            parsed.evidenceItemId,
            parsed.code,
          ),
          quarantineMemoriesByRevokedEvidence(
            dbHandle.db,
            parsed.enterpriseId,
            parsed.evidenceItemId,
            parsed.code,
          ),
        ]).catch((err) => console.error('[worker] 撤证挂起与经验隔离兜底失败：', err));
      }
      console.log(
        `[worker] 证据撤回事件：enterprise=${parsed.enterpriseId} code=${parsed.code} projects=${(parsed.affectedProjectCodes ?? []).join(',')}`,
      );
      return;
    }
    if (channel === `${config.redisPrefix}:marketing:enqueue`) {
      const parsed = JSON.parse(message) as { enterpriseId?: string; taskId?: string; providerId?: string };
      if (parsed.enterpriseId && parsed.taskId) {
        void marketingQueue.add('run-pipeline', {
          enterpriseId: parsed.enterpriseId,
          taskId: parsed.taskId,
          providerId: parsed.providerId,
        });
      }
      return;
    }
    if (channel === `${config.redisPrefix}:portfolio:revisit`) {
      const parsed = JSON.parse(message) as {
        enterpriseId?: string;
        reviewId?: string;
        roundNo?: number;
        delayMs?: number;
      };
      if (parsed.enterpriseId && parsed.reviewId && parsed.roundNo) {
        void revisitQueue.add(
          'revisit',
          { enterpriseId: parsed.enterpriseId, reviewId: parsed.reviewId, roundNo: parsed.roundNo },
          { delay: Math.max(0, Number(parsed.delayMs ?? 0)) },
        );
      }
      return;
    }
    const parsed = JSON.parse(message) as { enterpriseId?: string; revision?: number; actionType?: string };
    console.log(`[worker] 控制变更通知：enterprise=${parsed.enterpriseId} rev=${parsed.revision} action=${parsed.actionType}`);
  } catch {
    console.warn('[worker] 忽略无法解析的订阅消息');
  }
});

console.log(`dofwd-company Worker 已就绪（BullMQ prefix=${config.redisPrefix}）`);

// Periodically ensure last calendar month's draft settlement exists and check due pricing pages.
const runAutoSettlementCheck = () => {
  void ensurePreviousMonthSettlement(dbHandle.db)
    .then((created) => {
      if (created) {
        console.log(`[worker] 已自动生成上月结算单草稿：${created.periodKey}`);
      }
    })
    .catch((err) => console.error('[worker] 自动生成月度结算单失败：', err));

  void runDuePricingWatches(dbHandle.db)
    .then((res) => {
      if (res.checkedCount > 0) {
        console.log(`[worker] 官方定价巡检完成：检查 ${res.checkedCount} 个源，发现变动 ${res.changedCount} 个`);
      }
    })
    .catch((err) => console.error('[worker] 官方定价巡检失败：', err));
};
const initialSettlementTimer = setTimeout(runAutoSettlementCheck, 10_000);
const settlementInterval = setInterval(runAutoSettlementCheck, 3_600_000);

// REQ-069: Patrol watching operating-hub nodes & auto-continuation goals every 15 minutes.
const runOperatingHubPatrol = () => {
  void evaluateOperatingHubWatches(dbHandle.db, { trigger: 'timer' })
    .then(async (res) => {
      if (res.briefingsCreated > 0 || res.wakeups.length > 0) {
        console.log(
          `[worker] 经营中枢巡检：检查 ${res.checkedWatchingNodes} 个观察节点，新增汇报 ${res.briefingsCreated} 条，待唤醒 ${res.wakeups.length} 项`,
        );
      }
      for (const w of res.wakeups) {
        await publisher.publish(
          `${config.redisPrefix}:operating-hub:wakeup`,
          JSON.stringify(w),
        ).catch(() => undefined);
      }
    })
    .catch((err) => console.error('[worker] 经营中枢定时巡检失败：', err));
};
const initialPatrolTimer = setTimeout(runOperatingHubPatrol, 30_000);
const patrolInterval = setInterval(runOperatingHubPatrol, 15 * 60_000);

async function shutdown() {
  clearTimeout(initialSettlementTimer);
  clearInterval(settlementInterval);
  clearTimeout(initialPatrolTimer);
  clearInterval(patrolInterval);
  await revisitWorker.close();
  await marketingWorker.close();
  await controlWorker.close();
  await revisitQueue.close();
  await marketingQueue.close();
  await controlQueue.close();
  await subscriber.quit();
  await publisher.quit();
  await dbHandle.close();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
