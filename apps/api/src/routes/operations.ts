import {
  AI_ROLE_KEYS,
  approveMemorySchema,
  createHandoverSchema,
  createMemoryEpisodeSchema,
  createMemorySchema,
  createResearchReportSchema,
  createSupportTicketSchema,
  decideHandoverSchema,
  dispatchTicketRepairSchema,
  generateMemoryCandidatesSchema,
  MEMORY_EPISODE_SCOPES,
  MEMORY_TIER_LIMITS,
  MEMORY_TIERS,
  registerCustomDutySchema,
  revokeMemorySchema,
  runPortfolioReviewSchema,
  setMemoryTierSchema,
  submitCustomerRetestSchema,
  submitTicketQaSchema,
  submitTicketRepairSchema,
  togglePluginSchema,
  updateMemorySchema,
  type AiRoleKey,
  type MemoryCategory,
  type MemoryEpisodeScope,
  type MemoryStatus,
  type MemoryTier,
} from '@dofwd-company/contracts';
import type { AppDatabase } from '@dofwd-company/db';
import {
  approveExperienceMemory,
  archiveMemoryEpisode,
  createExperienceMemory,
  createHandover,
  createMatterHandover,
  createOperatingMandate,
  createOperatingMatter,
  createResearchReport,
  createSupportTicket,
  decideHandover,
  deleteInactiveMemory,
  dispatchTicketRepair,
  executeScheduledRevisitJob,
  listEnterprisePlugins,
  listExperienceMemories,
  listHandovers,
  listOperatingMandates,
  listOperatingMatters,
  listPortfolioReviews,
  listResearchReports,
  listSupportTickets,
  listVisibleEpisodes,
  pauseOrStopMandate,
  registerCustomDuty,
  respondMatterHandover,
  revokeExperienceMemory,
  runPortfolioReview,
  saveMemoryEpisode,
  setEnterprisePluginState,
  setExperienceMemoryTier,
  submitCustomerRetest,
  submitTicketQa,
  submitTicketRepair,
  summarizeExperienceMemoryCounts,
  triageS08Feedback,
  updateExperienceMemory,
} from '@dofwd-company/governance';
import { z } from 'zod';
import { portfolioRevisitJobs } from '@dofwd-company/db';
import { desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  requireEnterpriseAnyPermission,
  requireEnterpriseMember,
  requireEnterprisePermission,
} from '../plugins/auth.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import { generateMemoryCandidatesFromAnalytics } from '../services/marketing-ai.js';
import type { RedisService } from '../services/redis.js';
import { parseOrThrow } from '../utils/validate.js';

export function registerOperationsRoutes(
  app: FastifyInstance,
  deps: { db: AppDatabase; redis: RedisService; gateway: ModelGatewayClient },
): void {
  /* A01 Portfolio Reviews */
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/portfolio/reviews',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const reviews = await listPortfolioReviews(deps.db, enterpriseId);
      return reply.send({ reviews });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/portfolio/reviews',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const input = parseOrThrow(runPortfolioReviewSchema, request.body, 'portfolio.review');
      const result = await runPortfolioReview(deps.db, { enterpriseId, userId: user.id, ...input });

      if (result.revisitDelaySeconds > 0) {
        await deps.redis.schedulePortfolioRevisit({
          enterpriseId,
          reviewId: result.review.id,
          roundNo: result.review.roundNo,
          delayMs: result.revisitDelaySeconds * 1000,
        });
      }
      return reply.code(201).send(result);
    },
  );

  /* A02 Research Reports */
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/research',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const reports = await listResearchReports(deps.db, enterpriseId);
      return reply.send({ reports });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/research',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(createResearchReportSchema, request.body, 'research.create');
      const report = await createResearchReport(deps.db, { enterpriseId, userId: user.id, ...input });
      return reply.code(201).send({ report });
    },
  );

  /* A06 Business Handovers */
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/handovers',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const handovers = await listHandovers(deps.db, enterpriseId);
      return reply.send({ handovers });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/handovers',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(createHandoverSchema, request.body, 'handover.create');
      const handover = await createHandover(deps.db, { enterpriseId, userId: user.id, ...input });
      return reply.code(201).send({ handover });
    },
  );

  app.post<{ Params: { enterpriseId: string; handoverId: string } }>(
    '/api/enterprises/:enterpriseId/handovers/:handoverId/decide',
    async (request, reply) => {
      const { enterpriseId, handoverId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(decideHandoverSchema, request.body, 'handover.decide');
      const handover = await decideHandover(deps.db, {
        enterpriseId,
        handoverId,
        userId: user.id,
        ...input,
      });
      return reply.send({ handover });
    },
  );

  /* A08 + T01 + A09(quality) Support Tickets */
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/tickets',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const tickets = await listSupportTickets(deps.db, enterpriseId);
      return reply.send({ tickets });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/tickets',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(createSupportTicketSchema, request.body, 'ticket.create');
      const ticket = await createSupportTicket(deps.db, { enterpriseId, userId: user.id, ...input });
      return reply.code(201).send({ ticket });
    },
  );

  app.post<{ Params: { enterpriseId: string; ticketId: string } }>(
    '/api/enterprises/:enterpriseId/tickets/:ticketId/dispatch-repair',
    async (request, reply) => {
      const { enterpriseId, ticketId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const input = parseOrThrow(dispatchTicketRepairSchema, request.body ?? {}, 'ticket.dispatch');
      const ticket = await dispatchTicketRepair(deps.db, { enterpriseId, ticketId, userId: user.id, ...input });
      return reply.send({ ticket });
    },
  );

  app.post<{ Params: { enterpriseId: string; ticketId: string } }>(
    '/api/enterprises/:enterpriseId/tickets/:ticketId/submit-repair',
    async (request, reply) => {
      const { enterpriseId, ticketId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(submitTicketRepairSchema, request.body, 'ticket.repair');
      const ticket = await submitTicketRepair(deps.db, { enterpriseId, ticketId, userId: user.id, ...input });
      return reply.send({ ticket });
    },
  );

  app.post<{ Params: { enterpriseId: string; ticketId: string } }>(
    '/api/enterprises/:enterpriseId/tickets/:ticketId/qa',
    async (request, reply) => {
      const { enterpriseId, ticketId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(submitTicketQaSchema, request.body, 'ticket.qa');
      const ticket = await submitTicketQa(deps.db, { enterpriseId, ticketId, userId: user.id, ...input });
      return reply.send({ ticket });
    },
  );

  app.post<{ Params: { enterpriseId: string; ticketId: string } }>(
    '/api/enterprises/:enterpriseId/tickets/:ticketId/customer-retest',
    async (request, reply) => {
      const { enterpriseId, ticketId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(submitCustomerRetestSchema, request.body, 'ticket.retest');
      const ticket = await submitCustomerRetest(deps.db, { enterpriseId, ticketId, userId: user.id, ...input });
      return reply.send({ ticket });
    },
  );

  /* Experience Memory (L4) */
  app.get<{
    Params: { enterpriseId: string };
    Querystring: { status?: MemoryStatus; category?: MemoryCategory; roleKey?: string; tier?: string; q?: string };
  }>('/api/enterprises/:enterpriseId/memories', async (request, reply) => {
    const { enterpriseId } = request.params;
    await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const roleKey =
      request.query.roleKey && (AI_ROLE_KEYS as readonly string[]).includes(request.query.roleKey)
        ? (request.query.roleKey as AiRoleKey)
        : undefined;
    const tier =
      request.query.tier && (MEMORY_TIERS as readonly string[]).includes(request.query.tier)
        ? (request.query.tier as MemoryTier)
        : undefined;
    const [memories, counts] = await Promise.all([
      listExperienceMemories(deps.db, enterpriseId, {
        status: request.query.status,
        category: request.query.category,
        roleKey,
        tier,
        query: request.query.q,
      }),
      summarizeExperienceMemoryCounts(deps.db, enterpriseId),
    ]);
    return reply.send({ memories, counts, limits: MEMORY_TIER_LIMITS });
  });

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/memories',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(createMemorySchema, request.body, 'memory.create');
      const memory = await createExperienceMemory(deps.db, { enterpriseId, userId: user.id, ...input });
      return reply.code(201).send({ memory });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/memories/generate-candidates',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'analytics:view');
      const input = parseOrThrow(generateMemoryCandidatesSchema, request.body ?? {}, 'memory.generate_candidates');
      const result = await generateMemoryCandidatesFromAnalytics({
        db: deps.db,
        gateway: deps.gateway,
        enterpriseId,
        userId: user.id,
        maxCandidates: input.maxCandidates,
      });
      return reply.code(201).send(result);
    },
  );

  app.patch<{ Params: { enterpriseId: string; memoryId: string } }>(
    '/api/enterprises/:enterpriseId/memories/:memoryId',
    async (request, reply) => {
      const { enterpriseId, memoryId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
      const input = parseOrThrow(updateMemorySchema, request.body, 'memory.update');
      const memory = await updateExperienceMemory(deps.db, {
        enterpriseId,
        memoryId,
        userId: user.id,
        ...input,
      });
      return reply.send({ memory });
    },
  );

  app.post<{ Params: { enterpriseId: string; memoryId: string } }>(
    '/api/enterprises/:enterpriseId/memories/:memoryId/approve',
    async (request, reply) => {
      const { enterpriseId, memoryId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
      const input = parseOrThrow(approveMemorySchema, request.body ?? {}, 'memory.approve');
      const memory = await approveExperienceMemory(deps.db, {
        enterpriseId,
        memoryId,
        userId: user.id,
        ...input,
      });
      return reply.send({ memory });
    },
  );

  app.patch<{ Params: { enterpriseId: string; memoryId: string } }>(
    '/api/enterprises/:enterpriseId/memories/:memoryId/tier',
    async (request, reply) => {
      const { enterpriseId, memoryId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
      const input = parseOrThrow(setMemoryTierSchema, request.body, 'memory.tier');
      const result = await setExperienceMemoryTier(deps.db, {
        enterpriseId,
        memoryId,
        userId: user.id,
        tier: input.tier,
      });
      const counts = await summarizeExperienceMemoryCounts(deps.db, enterpriseId);
      return reply.send({ memory: result.memory, demotedIds: result.demotedIds, counts });
    },
  );

  app.post<{ Params: { enterpriseId: string; memoryId: string } }>(
    '/api/enterprises/:enterpriseId/memories/:memoryId/revoke',
    async (request, reply) => {
      const { enterpriseId, memoryId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
      const input = parseOrThrow(revokeMemorySchema, request.body, 'memory.revoke');
      const memory = await revokeExperienceMemory(deps.db, { enterpriseId, memoryId, userId: user.id, ...input });
      return reply.send({ memory });
    },
  );

  app.delete<{ Params: { enterpriseId: string; memoryId: string } }>(
    '/api/enterprises/:enterpriseId/memories/:memoryId',
    async (request, reply) => {
      const { enterpriseId, memoryId } = request.params;
      const { user } = await requireEnterpriseAnyPermission(request, deps, enterpriseId, [
        'product:edit',
        'campaign:review',
      ]);
      const result = await deleteInactiveMemory(deps.db, {
        enterpriseId,
        memoryId,
        userId: user.id,
      });
      return reply.send(result);
    },
  );

  /* Cross-topic Memory Episodes */
  app.get<{
    Params: { enterpriseId: string };
    Querystring: { scope?: string; roleKey?: string; q?: string; limit?: string };
  }>('/api/enterprises/:enterpriseId/memory-episodes', async (request, reply) => {
    const { enterpriseId } = request.params;
    const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const scope =
      request.query.scope && (MEMORY_EPISODE_SCOPES as readonly string[]).includes(request.query.scope)
        ? (request.query.scope as MemoryEpisodeScope)
        : undefined;
    const roleKey =
      request.query.roleKey && (AI_ROLE_KEYS as readonly string[]).includes(request.query.roleKey)
        ? (request.query.roleKey as AiRoleKey)
        : undefined;
    const limit = request.query.limit ? Number(request.query.limit) : 20;
    const data = await listVisibleEpisodes(deps.db, {
      enterpriseId,
      viewerUserId: user.id,
      scope,
      roleKey,
      query: request.query.q,
      limit: Number.isFinite(limit) ? limit : 20,
    });
    return reply.send(data);
  });

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/memory-episodes',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const input = parseOrThrow(createMemoryEpisodeSchema, request.body, 'episode.create');
      const episode = await saveMemoryEpisode(deps.db, {
        enterpriseId,
        userId: user.id,
        ...input,
      });
      return reply.code(201).send({ episode });
    },
  );

  app.delete<{ Params: { enterpriseId: string; episodeId: string } }>(
    '/api/enterprises/:enterpriseId/memory-episodes/:episodeId',
    async (request, reply) => {
      const { enterpriseId, episodeId } = request.params;
      const { user, role } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const episode = await archiveMemoryEpisode(deps.db, {
        enterpriseId,
        episodeId,
        actorUserId: user.id,
        actorRole: role,
      });
      return reply.send({ episode });
    },
  );

  /* Plugins & Dynamic Extensions (A12 / A13 / A14) */
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/plugins',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const plugins = await listEnterprisePlugins(deps.db, enterpriseId);
      return reply.send({ plugins });
    },
  );

  app.patch<{ Params: { enterpriseId: string; pluginKey: string } }>(
    '/api/enterprises/:enterpriseId/plugins/:pluginKey',
    async (request, reply) => {
      const { enterpriseId, pluginKey } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const input = parseOrThrow(togglePluginSchema, request.body, 'plugin.toggle');
      const plugin = await setEnterprisePluginState(deps.db, {
        enterpriseId,
        pluginKey,
        enabled: input.enabled,
        reason: input.reason,
        userId: user.id,
      });
      return reply.send({ plugin });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/duties/custom',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const input = parseOrThrow(registerCustomDutySchema, request.body, 'duty.custom_create');
      const duty = await registerCustomDuty(deps.db, { enterpriseId, userId: user.id, ...input });
      return reply.code(201).send({ duty });
    },
  );

  /* --- REQ-047 Autonomous Operating Overview, Mandates, Matters, Handovers & S08 --- */

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/operating/overview',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const [mandates, reviews, matters, revisitJobs] = await Promise.all([
        listOperatingMandates(deps.db, enterpriseId),
        listPortfolioReviews(deps.db, enterpriseId),
        listOperatingMatters(deps.db, enterpriseId),
        deps.db
          .select()
          .from(portfolioRevisitJobs)
          .where(eq(portfolioRevisitJobs.enterpriseId, enterpriseId))
          .orderBy(desc(portfolioRevisitJobs.dueAt))
          .limit(50),
      ]);
      return reply.send({ mandates, reviews, matters, revisitJobs });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/operating/mandates',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const schema = z.object({
        title: z.string().trim().min(2).max(120),
        objective: z.string().trim().min(2).max(500),
        projectCodes: z.array(z.string().trim().min(1)).min(1),
        metricMode: z.enum(['autonomous_trial_save', 'lead_conversion']).default('autonomous_trial_save'),
        budgetCapUnits: z.number().int().min(1).max(1_000_000),
        windowDurationSeconds: z.number().int().min(1).max(30 * 86_400).optional(),
        maxRounds: z.number().int().min(1).max(20).optional(),
        expiresInHours: z.number().int().min(1).max(24 * 365).default(24 * 30),
      });
      const input = parseOrThrow(schema, request.body, 'mandate.create');
      const created = await createOperatingMandate(deps.db, {
        enterpriseId,
        userId: user.id,
        title: input.title,
        objective: input.objective,
        projectCodes: input.projectCodes,
        metricMode: input.metricMode,
        budgetCapUnits: input.budgetCapUnits,
        windowDurationSeconds: input.windowDurationSeconds,
        maxRounds: input.maxRounds,
        expiresAt: new Date(Date.now() + input.expiresInHours * 3_600_000),
      });
      return reply.code(201).send(created);
    },
  );

  app.patch<{ Params: { enterpriseId: string; mandateId: string } }>(
    '/api/enterprises/:enterpriseId/operating/mandates/:mandateId/status',
    async (request, reply) => {
      const { enterpriseId, mandateId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const schema = z.object({
        status: z.enum(['paused', 'stopped', 'active']),
        reason: z.string().trim().min(1).max(300),
      });
      const input = parseOrThrow(schema, request.body, 'mandate.status');
      const mandate = await pauseOrStopMandate(deps.db, {
        enterpriseId,
        mandateId,
        userId: user.id,
        status: input.status,
        reason: input.reason,
      });
      return reply.send({ mandate });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/operating/matters',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const schema = z.object({
        mandateId: z.string().uuid().optional().nullable(),
        projectCode: z.string().trim().min(1),
        matterKind: z.enum([
          'cohort_anomaly',
          'evidence_inquiry',
          'claim_revision',
          'support_triage',
          'telemetry_missing',
          'defect_repair',
          'feature_request',
          'business_handover',
          'research_challenge',
        ]),
        problemStatement: z.string().trim().min(2).max(1000),
        ownerDutyKey: z.string().trim().min(1),
      });
      const input = parseOrThrow(schema, request.body, 'matter.create');
      const matter = await createOperatingMatter(deps.db, { enterpriseId, ...input });
      return reply.code(201).send({ matter });
    },
  );

  app.post<{ Params: { enterpriseId: string; matterId: string } }>(
    '/api/enterprises/:enterpriseId/operating/matters/:matterId/handovers',
    async (request, reply) => {
      const { enterpriseId, matterId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const schema = z.object({
        fromDutyKey: z.string().trim().min(1),
        fromActorId: z.string().uuid(),
        toDutyKey: z.string().trim().min(1),
        acceptanceCriteria: z.string().trim().min(2).max(500),
        payload: z.record(z.string(), z.unknown()).optional(),
      });
      const input = parseOrThrow(schema, request.body, 'handover.create');
      const handover = await createMatterHandover(deps.db, { enterpriseId, matterId, ...input });
      return reply.code(201).send({ handover });
    },
  );

  app.post<{ Params: { enterpriseId: string; handoverId: string } }>(
    '/api/enterprises/:enterpriseId/operating/handovers/:handoverId/respond',
    async (request, reply) => {
      const { enterpriseId, handoverId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const schema = z.object({
        actorId: z.string().uuid(),
        action: z.enum(['accept', 'reject', 'supplement', 'verify']),
        note: z.string().trim().max(500).default(''),
      });
      const input = parseOrThrow(schema, request.body, 'handover.respond');
      const handover = await respondMatterHandover(deps.db, {
        enterpriseId,
        handoverId,
        userId: user.id,
        ...input,
      });
      return reply.send({ handover });
    },
  );

  app.post<{ Params: { enterpriseId: string; jobId: string } }>(
    '/api/enterprises/:enterpriseId/operating/revisit-jobs/:jobId/run',
    async (request, reply) => {
      const { enterpriseId, jobId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const outcome = await executeScheduledRevisitJob(deps.db, {
        jobId,
        leaseOwner: `api-manual:${Date.now()}`,
      });
      return reply.send(outcome);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/operating/s08-triage',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const schema = z.object({
        mandateId: z.string().uuid().optional().nullable(),
        projectCode: z.string().trim().min(1),
        feedbackText: z.string().trim().min(2).max(500),
        evidenceBranch: z.enum(['telemetry_missing', 'product_defect', 'claim_mismatch', 'feature_request']),
        productSaveId: z.string().trim().optional(),
        customerLabel: z.string().trim().min(1).max(100),
        repairActorId: z.string().uuid().optional(),
      });
      const input = parseOrThrow(schema, request.body, 's08.triage');
      const result = await triageS08Feedback(deps.db, { enterpriseId, userId: user.id, ...input });
      return reply.code(201).send(result);
    },
  );
}
