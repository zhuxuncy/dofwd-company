import { isDomainError } from '@dofwd-company/contracts';
import type { DbHandle } from '@dofwd-company/db';
import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { CompanyDshManager } from './dsh/manager.js';
import { attachDshUpgradeHandler } from './dsh/proxy.js';
import { registerAdminRoutes, type AdminRuntimeMeta } from './routes/admin.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerCampaignRoutes } from './routes/campaigns.js';
import { registerChannelRoutes } from './routes/channels.js';
import { registerChatRoutes } from './routes/chat.js';
import { registerControlRoutes } from './routes/control.js';
import { registerDshRoutes } from './routes/dsh.js';
import { registerEnterpriseRoutes } from './routes/enterprises.js';
import { registerEvidenceRoutes } from './routes/evidence.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerKnowledgeRoutes } from './routes/knowledge.js';
import { registerMarketingStudioRoutes } from './routes/marketing-studio.js';
import { registerMemberRoutes } from './routes/members.js';
import { registerAdminModelRoutes, registerModelRoutes } from './routes/models.js';
import { registerOperatingHubRoutes } from './routes/operating-hub.js';
import {
  advanceOperatingCycleAutoPilot,
  launchCyclePlanning,
  publishOperatingHubEvent,
} from './services/operating-hub-runner.js';
import { createOperatingCompanyBriefing } from '@dofwd-company/governance';
import { operatingCycles, operatingGoals } from '@dofwd-company/db';
import { and, eq } from 'drizzle-orm';
import { registerOperationsRoutes } from './routes/operations.js';
import { registerProductAnalyticsRoutes } from './routes/product-analytics.js';
import { registerProductDemoAccountRoutes } from './routes/product-demo-accounts.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerPublicLandingRoutes } from './routes/public-landing.js';
import { registerCapabilityRoutes } from './routes/capabilities.js';
import { registerDecisionRoutes } from './routes/decisions.js';
import { registerInterventionRoutes } from './routes/interventions.js';
import { registerPolicyRoutes } from './routes/policies.js';
import { registerSkillRoutes } from './routes/skills.js';
import { registerThreadRoutes } from './routes/threads.js';
import { registerUsageRoutes } from './routes/usage.js';
import { registerVideoStudioRoutes } from './routes/video-studio.js';
import { registerWebSearchRoutes } from './routes/web-search.js';
import { registerWorkspaceRoutes } from './routes/workspaces.js';
import type { VideoStudioClient } from './video/studio-client.js';
import type { ChannelOfficialSyncAdapter } from './services/channel-sync.js';
import { ChatEventBus } from './services/chat-events.js';
import { closeSharedChromiumBrowser } from './services/chromium-runtime.js';
import { CompanyEventEmitter } from './services/company-event-emitter.js';
import { ModelGatewayClient } from './services/gateway-client.js';
import type { RedisService } from './services/redis.js';
import type { StorageService } from './services/s3.js';

export interface AppDeps {
  dbHandle: DbHandle;
  redis: RedisService;
  storage: StorageService;
  sessionSecret: string;
  gatewayUrl?: string;
  runtimeMeta?: AdminRuntimeMeta;
  registrationMode?: 'open' | 'invite_only';
  channelSyncAdapter?: ChannelOfficialSyncAdapter;
  dshManager?: CompanyDshManager;
  videoStudio?: VideoStudioClient;
}

export async function buildApp(deps: AppDeps) {
  const app = Fastify({ logger: false });
  await app.register(cookie, { secret: deps.sessionSecret });

  // Raw binary upload parser for enterprise evidence & skill files (capped slightly above 10MB domain limit).
  app.addContentTypeParser(
    'application/octet-stream',
    { parseAs: 'buffer', bodyLimit: 11 * 1024 * 1024 },
    (_request, body, done) => done(null, body),
  );
  app.addContentTypeParser(
    ['application/zip', 'application/x-zip-compressed'],
    { parseAs: 'buffer', bodyLimit: 3 * 1024 * 1024 },
    (_request, body, done) => done(null, body),
  );
  // Raw binary upload parser for media assets (capped at 15MB).
  app.addContentTypeParser(
    ['video/webm', 'video/mp4', 'image/png', 'image/jpeg', 'image/webp', 'image/gif'],
    { parseAs: 'buffer', bodyLimit: 15 * 1024 * 1024 },
    (_request, body, done) => done(null, body),
  );

  app.setErrorHandler((error, _request, reply) => {
    if (isDomainError(error)) {
      return reply.code(error.httpStatus).send(error.toResponseBody());
    }
    const fastifyError = error as { statusCode?: number; message?: string };
    const status = fastifyError.statusCode && fastifyError.statusCode >= 400 ? fastifyError.statusCode : 500;
    if (status >= 500) {
      console.error('[api 500]', error);
    }
    return reply.code(status).send({
      error: {
        code: status >= 500 ? 'PERMANENT_FAILURE' : 'VALIDATION_ERROR',
        message: status >= 500 ? '服务内部错误，请稍后重试' : fastifyError.message || '请求错误',
        operation: 'http',
      },
    });
  });

  const runtimeMeta = deps.runtimeMeta ?? { apiPort: 3200, gatewayPort: 3202, s3Bucket: deps.storage.bucket };
  const gateway = new ModelGatewayClient({
    baseUrl: deps.gatewayUrl ?? `http://127.0.0.1:${runtimeMeta.gatewayPort}`,
    sessionSecret: deps.sessionSecret,
  });
  const chatEvents = new ChatEventBus(deps.redis);
  const companyEvents = new CompanyEventEmitter({ db: deps.dbHandle.db, chatEvents });
  const ownsDshManager = !deps.dshManager;
  const dshManager =
    deps.dshManager ??
    new CompanyDshManager({
      db: deps.dbHandle.db,
      storage: deps.storage,
      gatewayProxyUrl:
        process.env.DOFWD_COMPANY_DSH_GATEWAY_URL ||
        `http://host.docker.internal:${runtimeMeta.gatewayPort}/v1`,
      mcpUrl:
        process.env.DOFWD_COMPANY_DSH_MCP_URL ||
        `http://host.docker.internal:${runtimeMeta.apiPort}/api/dsh/mcp`,
      publicUrl: `http://127.0.0.1:${runtimeMeta.apiPort}/`,
    });
  app.addHook('onClose', async () => {
    await chatEvents.close();
    await closeSharedChromiumBrowser();
    if (ownsDshManager) {
      await dshManager.close();
    }
  });

  registerHealthRoutes(app, deps);
  registerAuthRoutes(app, { db: deps.dbHandle.db, redis: deps.redis, registrationMode: deps.registrationMode });
  registerEnterpriseRoutes(app, {
    db: deps.dbHandle.db,
    redis: deps.redis,
    storage: deps.storage,
    dshManager,
  });
  registerMemberRoutes(app, { db: deps.dbHandle.db, redis: deps.redis });
  registerWorkspaceRoutes(app, {
    db: deps.dbHandle.db,
    redis: deps.redis,
    storage: deps.storage,
    chatEvents,
    gateway,
  });
  registerSkillRoutes(app, {
    db: deps.dbHandle.db,
    redis: deps.redis,
    storage: deps.storage,
    dsh: dshManager,
  });
  registerCapabilityRoutes(app, {
    db: deps.dbHandle.db,
    redis: deps.redis,
    chatEvents,
  });
  registerPolicyRoutes(app, {
    db: deps.dbHandle.db,
    redis: deps.redis,
    chatEvents,
  });
  registerDecisionRoutes(app, {
    db: deps.dbHandle.db,
    redis: deps.redis,
    chatEvents,
  });
  registerInterventionRoutes(app, {
    db: deps.dbHandle.db,
    redis: deps.redis,
    chatEvents,
    dsh: dshManager,
    gateway,
  });
  registerControlRoutes(app, { db: deps.dbHandle.db, redis: deps.redis, companyEvents });
  registerEvidenceRoutes(app, { db: deps.dbHandle.db, redis: deps.redis, storage: deps.storage, companyEvents });
  registerKnowledgeRoutes(app, { db: deps.dbHandle.db, redis: deps.redis });
  registerProjectRoutes(app, { db: deps.dbHandle.db, redis: deps.redis });
  registerModelRoutes(app, { db: deps.dbHandle.db, redis: deps.redis, gateway, dsh: dshManager });
  registerAdminModelRoutes(app, { db: deps.dbHandle.db, redis: deps.redis, gateway });
  registerWebSearchRoutes(app, {
    db: deps.dbHandle.db,
    redis: deps.redis,
    sessionSecret: deps.sessionSecret,
    gateway,
  });
  registerUsageRoutes(app, { db: deps.dbHandle.db, redis: deps.redis, gateway, companyEvents });
  registerCampaignRoutes(app, { db: deps.dbHandle.db, redis: deps.redis, gateway, storage: deps.storage, companyEvents });
  registerVideoStudioRoutes(app, {
    db: deps.dbHandle.db,
    redis: deps.redis,
    gateway,
    storage: deps.storage,
    chatEvents,
    videoStudio: deps.videoStudio,
  });
  registerChatRoutes(app, {
    db: deps.dbHandle.db,
    redis: deps.redis,
    gateway,
    storage: deps.storage,
    chatEvents,
    companyEvents,
  });
  registerDshRoutes(app, {
    db: deps.dbHandle.db,
    redis: deps.redis,
    dsh: dshManager,
    gateway,
    storage: deps.storage,
    chatEvents,
    sessionSecret: deps.sessionSecret,
  });
  registerThreadRoutes(app, {
    db: deps.dbHandle.db,
    redis: deps.redis,
    gateway,
    storage: deps.storage,
    chatEvents,
    companyEvents,
  });
  attachDshUpgradeHandler(app.server, {
    db: deps.dbHandle.db,
    redis: deps.redis,
    dsh: dshManager,
  });
  registerChannelRoutes(app, {
    db: deps.dbHandle.db,
    redis: deps.redis,
    sessionSecret: deps.sessionSecret,
    channelSyncAdapter: deps.channelSyncAdapter,
    companyEvents,
  });
  registerProductAnalyticsRoutes(app, {
    db: deps.dbHandle.db,
    redis: deps.redis,
    sessionSecret: deps.sessionSecret,
    companyEvents,
  });
  registerProductDemoAccountRoutes(app, {
    db: deps.dbHandle.db,
    redis: deps.redis,
    sessionSecret: deps.sessionSecret,
  });
  registerMarketingStudioRoutes(app, {
    db: deps.dbHandle.db,
    redis: deps.redis,
    gateway,
    storage: deps.storage,
    chatEvents,
    companyEvents,
  });
  registerOperatingHubRoutes(app, { db: deps.dbHandle.db, redis: deps.redis, dsh: dshManager, chatEvents });

  // REQ-069: Subscribe to Worker 15-min patrol wakeup events via Redis Pub/Sub.
  const ohubWakeupSub = deps.redis.client.duplicate();
  const ohubWakeupChannel = `${deps.redis.prefix}:operating-hub:wakeup`;
  ohubWakeupSub.on('message', (_channel, rawMessage) => {
    void (async () => {
      try {
        const w = JSON.parse(rawMessage) as {
          enterpriseId?: string;
          goalId?: string;
          cycleId?: string;
          nodeId?: string;
          action?: 'advance' | 'start_next_cycle';
        };
        if (!w.enterpriseId || !w.goalId || !w.cycleId || !w.action) return;
        const [goal] = await deps.dbHandle.db
          .select({ createdByUserId: operatingGoals.createdByUserId })
          .from(operatingGoals)
          .where(and(eq(operatingGoals.id, w.goalId), eq(operatingGoals.enterpriseId, w.enterpriseId)));
        const actorUserId = goal?.createdByUserId;
        if (!actorUserId) return;

        if (w.action === 'advance') {
          await advanceOperatingCycleAutoPilot(
            { db: deps.dbHandle.db, dsh: dshManager },
            { enterpriseId: w.enterpriseId, goalId: w.goalId, cycleId: w.cycleId, userId: actorUserId },
          );
        } else if (w.action === 'start_next_cycle') {
          await deps.dbHandle.db
            .update(operatingCycles)
            .set({ status: 'completed', endedAt: new Date(), updatedAt: new Date() })
            .where(eq(operatingCycles.id, w.cycleId));
          const started = await launchCyclePlanning(
            { db: deps.dbHandle.db, dsh: dshManager },
            { enterpriseId: w.enterpriseId, goalId: w.goalId, userId: actorUserId, forceNew: true, dispatchAi: true },
          );
          await createOperatingCompanyBriefing(deps.dbHandle.db, {
            enterpriseId: w.enterpriseId,
            goalId: w.goalId,
            cycleId: started.cycle.id,
            kind: 'cycle_auto_started',
            authorRoleKey: 'role_a01',
            severity: 'info',
            title: `已自动启动第 ${started.cycle.cycleNo} 轮自主经营`,
            summary: `上一轮正式复盘已完成且预算充足，总控正在依据最新真实数据编排第 ${started.cycle.cycleNo} 轮方案。`,
            dedupeKey: `auto-cycle:${started.cycle.id}`,
            notifyBoss: true,
          });
        }
        publishOperatingHubEvent(chatEvents, w.enterpriseId, {
          goalId: w.goalId,
          cycleId: w.cycleId,
          nodeId: w.nodeId ?? null,
          reason: `worker_${w.action}`,
        });
      } catch {
        // Keep wakeup listener resilient
      }
    })();
  });
  void ohubWakeupSub.subscribe(ohubWakeupChannel).catch(() => undefined);
  app.addHook('onClose', async () => {
    await ohubWakeupSub.quit().catch(() => undefined);
  });
  registerOperationsRoutes(app, { db: deps.dbHandle.db, redis: deps.redis, gateway });
  registerPublicLandingRoutes(app, { db: deps.dbHandle.db, storage: deps.storage });
  registerAdminRoutes(app, {
    db: deps.dbHandle.db,
    dbHandle: deps.dbHandle,
    redis: deps.redis,
    storage: deps.storage,
    runtimeMeta,
  });

  return app;
}
