import { DomainError } from '@dofwd-company/contracts';
import { campaigns, dshChatSessionBindings, type AppDatabase } from '@dofwd-company/db';
import {
  advanceCampaignCreationStage,
  adjustLedgerLateReceipt,
  applyBaselineProposalAtomic,
  applyCapabilityPolicyProposalAtomic,
  approveExperienceMemory,
  backfillCampaignPublishUrl,
  bulkDeleteTaskThreads,
  createTaskThread,
  deleteTaskThread,
  evaluateCampaignEditAuthority,
  evaluateHumanReviewAuthority,
  evaluateOperatingHubWatches,
  finalizeConfirmationGate,
  getBaselineProposalById,
  getConfirmationGateById,
  getTaskThreadById,
  listBaselineProposalsByIds,
  listCapabilityProposalsByIds,
  listTaskThreads,
  listThreadConfirmationGates,
  postOriginalLedgerEntry,
  publishCampaignAction,
  rejectBaselineProposal,
  rejectCapabilityPolicyProposal,
  revokeEvidenceItemWithCascade,
  revokeExperienceMemory,
  submitCampaignRevision,
  submitReviewVerdict,
  submitTicketQa,
  triggerEmergencyControl,
  updateTaskThread,
  upsertEnterpriseBudget,
  type TaskThreadVisibility,
} from '@dofwd-company/governance';
import { and, count, eq } from 'drizzle-orm';
import { enterpriseMemberships } from '@dofwd-company/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireEnterpriseMember } from '../plugins/auth.js';
import { buildReviewRequestPayload } from '../services/campaign-relay.js';
import type { ChatEventBus } from '../services/chat-events.js';
import type { CompanyEventEmitter } from '../services/company-event-emitter.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import { rewriteCampaignContent } from '../services/marketing-ai.js';
import type { RedisService } from '../services/redis.js';
import type { StorageService } from '../services/s3.js';
import { autoDraftCampaignCards, renderAndPersistVisualCards } from '../services/visual-assets-helper.js';
import { hydrateVideoProject } from '../video/project-service.js';
import { parseOrThrow } from '../utils/validate.js';

const uuidSchema = z.string().uuid('标识格式无效');

const createThreadSchema = z.object({
  dshSessionId: z.string().trim().min(1).max(200),
  title: z.string().trim().max(120).optional(),
  visibility: z.enum(['private', 'team']).optional(),
  linkedCampaignId: z.string().uuid().nullable().optional(),
  linkedVideoProjectId: z.string().uuid().nullable().optional(),
});

const patchThreadSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  visibility: z.enum(['private', 'team']).optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  linkedCampaignId: z.string().uuid().nullable().optional(),
  linkedVideoProjectId: z.string().uuid().nullable().optional(),
});

const campaignActionSchema = z.object({
  action: z.enum([
    'review_approve',
    'review_reject',
    'publish_landing_inline',
    'backfill_publish_url',
    'request_ai_revision',
    'confirm_copy',
    'confirm_storyboard',
    'enable_auto_run',
  ]),
  rationale: z.string().trim().max(1000).optional(),
  overrideGuardrails: z.boolean().optional(),
  overrideReason: z.string().trim().max(400).optional(),
  publishedUrl: z.string().trim().max(1000).optional(),
  markWithoutUrl: z.boolean().optional(),
  regenerateCards: z.boolean().optional(),
});

const gateDecisionSchema = z.object({
  decision: z.enum(['confirm', 'reject']),
  note: z.string().trim().max(1000).optional(),
  overrideGuardrails: z.boolean().optional(),
});

async function buildThreadArtifacts(
  deps: { db: AppDatabase },
  enterpriseId: string,
  thread: Awaited<ReturnType<typeof getTaskThreadById>>,
  actor: {
    enterpriseId: string;
    userId: string;
    role: 'owner' | 'admin' | 'member';
    permissions: import('@dofwd-company/contracts').EnterprisePermission[];
  },
) {
  let campaign: Record<string, unknown> | null = null;
  if (thread.linkedCampaignId) {
    try {
      const built = await buildReviewRequestPayload(deps.db, enterpriseId, thread.linkedCampaignId, {
        videoProjectId: thread.linkedVideoProjectId,
      });
      campaign = built.payload;
    } catch {
      campaign = null;
    }
  }

  let videoProject: unknown = null;
  const resolvedVideoId =
    thread.linkedVideoProjectId ||
    (typeof campaign?.videoProjectId === 'string' ? campaign.videoProjectId : null);
  if (resolvedVideoId) {
    try {
      videoProject = await hydrateVideoProject(deps.db, actor, resolvedVideoId);
    } catch {
      videoProject = null;
    }
  }

  const rawPendingConfirmations = await listThreadConfirmationGates(deps.db, {
    enterpriseId,
    threadId: thread.id,
    status: 'pending',
  });

  const proposalIds = rawPendingConfirmations
    .filter((g) => g.actionType === 'baseline_change_apply' && typeof g.payload.proposalId === 'string')
    .map((g) => String(g.payload.proposalId));
  const capProposalIds = rawPendingConfirmations
    .filter((g) => g.actionType === 'capability_policy_apply' && typeof g.payload.proposalId === 'string')
    .map((g) => String(g.payload.proposalId));
  const [proposalsMap, capProposalsMap] = await Promise.all([
    proposalIds.length > 0
      ? listBaselineProposalsByIds(deps.db, enterpriseId, proposalIds)
      : Promise.resolve(new Map()),
    capProposalIds.length > 0
      ? listCapabilityProposalsByIds(deps.db, enterpriseId, capProposalIds)
      : Promise.resolve(new Map()),
  ]);
  const pendingConfirmations = rawPendingConfirmations.map((g) => {
    if (g.actionType === 'baseline_change_apply' && typeof g.payload.proposalId === 'string') {
      const proposal = proposalsMap.get(String(g.payload.proposalId));
      if (!proposal) return g;
      return {
        ...g,
        proposalPreview: {
          proposalId: proposal.id,
          title: proposal.title,
          rationale: proposal.rationale,
          status: proposal.status,
          contentSha256: proposal.contentSha256,
          diffPreview: proposal.diffPreview,
        },
      };
    }
    if (g.actionType === 'capability_policy_apply' && typeof g.payload.proposalId === 'string') {
      const capProposal = capProposalsMap.get(String(g.payload.proposalId));
      if (!capProposal) return g;
      return {
        ...g,
        capabilityProposalPreview: {
          proposalId: capProposal.id,
          capabilityId: capProposal.capabilityId,
          baseVersion: capProposal.baseVersion,
          expectedRevision: capProposal.expectedRevision,
          title: capProposal.title,
          rationale: capProposal.rationale,
          status: capProposal.status,
          contentSha256: capProposal.contentSha256,
          diffPreview: capProposal.diffPreview,
        },
      };
    }
    return g;
  });

  return {
    thread,
    campaign,
    videoProject,
    pendingConfirmations,
  };
}

export function registerThreadRoutes(
  app: FastifyInstance,
  deps: {
    db: AppDatabase;
    redis: RedisService;
    gateway: ModelGatewayClient;
    storage: StorageService;
    chatEvents: ChatEventBus;
    companyEvents?: CompanyEventEmitter;
  },
): void {
  const authDeps = { db: deps.db, redis: deps.redis };

  app.get<{
    Params: { enterpriseId: string };
    Querystring: {
      visibility?: string;
      includeArchived?: string;
      q?: string;
      linkedCampaignId?: string;
    };
  }>('/api/enterprises/:enterpriseId/threads', async (request, reply) => {
    const enterpriseId = parseOrThrow(uuidSchema, request.params.enterpriseId, 'threads.list');
    const member = await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
    const visibility =
      request.query.visibility === 'private' || request.query.visibility === 'team'
        ? (request.query.visibility as TaskThreadVisibility)
        : undefined;
    const threads = await listTaskThreads(deps.db, {
      enterpriseId,
      viewerUserId: member.user.id,
      viewerRole: member.role,
      visibility,
      includeArchived: request.query.includeArchived === '1' || request.query.includeArchived === 'true',
      q: request.query.q,
      linkedCampaignId: request.query.linkedCampaignId,
    });
    return reply.send({ threads });
  });

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/threads',
    async (request, reply) => {
      const enterpriseId = parseOrThrow(uuidSchema, request.params.enterpriseId, 'threads.create');
      const member = await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
      const body = parseOrThrow(createThreadSchema, request.body, 'threads.create');

      const [existing] = await deps.db
        .select({ id: dshChatSessionBindings.id })
        .from(dshChatSessionBindings)
        .where(
          and(
            eq(dshChatSessionBindings.enterpriseId, enterpriseId),
            eq(dshChatSessionBindings.dshSessionId, body.dshSessionId),
          ),
        )
        .limit(1);
      if (existing) {
        const thread = await getTaskThreadById(deps.db, {
          enterpriseId,
          threadId: existing.id,
          viewerUserId: member.user.id,
          viewerRole: member.role,
        });
        return reply.code(200).send({ thread });
      }

      const thread = await createTaskThread(deps.db, {
        enterpriseId,
        userId: member.user.id,
        dshSessionId: body.dshSessionId,
        title: body.title,
        visibility: body.visibility,
        linkedCampaignId: body.linkedCampaignId ?? null,
        linkedVideoProjectId: body.linkedVideoProjectId ?? null,
      });
      return reply.code(201).send({ thread });
    },
  );

  app.get<{ Params: { enterpriseId: string; threadId: string } }>(
    '/api/enterprises/:enterpriseId/threads/:threadId',
    async (request, reply) => {
      const enterpriseId = parseOrThrow(uuidSchema, request.params.enterpriseId, 'threads.get');
      const threadId = parseOrThrow(uuidSchema, request.params.threadId, 'threads.get');
      const member = await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
      const thread = await getTaskThreadById(deps.db, {
        enterpriseId,
        threadId,
        viewerUserId: member.user.id,
        viewerRole: member.role,
      });
      return reply.send({ thread });
    },
  );

  app.patch<{ Params: { enterpriseId: string; threadId: string } }>(
    '/api/enterprises/:enterpriseId/threads/:threadId',
    async (request, reply) => {
      const enterpriseId = parseOrThrow(uuidSchema, request.params.enterpriseId, 'threads.update');
      const threadId = parseOrThrow(uuidSchema, request.params.threadId, 'threads.update');
      const member = await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
      const patch = parseOrThrow(patchThreadSchema, request.body, 'threads.update');
      const thread = await updateTaskThread(deps.db, {
        enterpriseId,
        threadId,
        actorUserId: member.user.id,
        actorRole: member.role,
        patch,
      });
      return reply.send({ thread });
    },
  );

  app.delete<{
    Params: { enterpriseId: string; threadId: string };
    Querystring: { archiveLinkedDrafts?: string };
  }>(
    '/api/enterprises/:enterpriseId/threads/:threadId',
    async (request, reply) => {
      const enterpriseId = parseOrThrow(uuidSchema, request.params.enterpriseId, 'threads.delete');
      const threadId = parseOrThrow(uuidSchema, request.params.threadId, 'threads.delete');
      const member = await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
      const archiveLinkedDrafts =
        request.query.archiveLinkedDrafts === '1' || request.query.archiveLinkedDrafts === 'true';
      const result = await deleteTaskThread(deps.db, {
        enterpriseId,
        threadId,
        actorUserId: member.user.id,
        actorRole: member.role,
        archiveLinkedDrafts,
      });
      return reply.send({
        deletedId: result.deletedId,
        archivedCampaignCount: result.archivedCampaignCount,
        deletedVideoDraftCount: result.deletedVideoDraftCount,
      });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/threads/bulk-delete',
    async (request, reply) => {
      const enterpriseId = parseOrThrow(uuidSchema, request.params.enterpriseId, 'threads.bulkDelete');
      const member = await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
      const body = parseOrThrow(
        z.object({
          scope: z.enum(['archived', 'active', 'all']),
          archiveLinkedDrafts: z.boolean().optional(),
        }),
        request.body,
        'threads.bulkDelete',
      );
      const result = await bulkDeleteTaskThreads(deps.db, {
        enterpriseId,
        actorUserId: member.user.id,
        actorRole: member.role,
        scope: body.scope,
        archiveLinkedDrafts: Boolean(body.archiveLinkedDrafts),
      });
      return reply.send(result);
    },
  );

  app.get<{ Params: { enterpriseId: string; threadId: string } }>(
    '/api/enterprises/:enterpriseId/threads/:threadId/artifacts',
    async (request, reply) => {
      const enterpriseId = parseOrThrow(uuidSchema, request.params.enterpriseId, 'threads.artifacts');
      const threadId = parseOrThrow(uuidSchema, request.params.threadId, 'threads.artifacts');
      const member = await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
      const thread = await getTaskThreadById(deps.db, {
        enterpriseId,
        threadId,
        viewerUserId: member.user.id,
        viewerRole: member.role,
      });
      const artifacts = await buildThreadArtifacts(deps, enterpriseId, thread, {
        enterpriseId,
        userId: member.user.id,
        role: member.role,
        permissions: member.permissions,
      });
      return reply.send(artifacts);
    },
  );

  app.post<{ Params: { enterpriseId: string; threadId: string } }>(
    '/api/enterprises/:enterpriseId/threads/:threadId/campaign-action',
    async (request, reply) => {
      const enterpriseId = parseOrThrow(uuidSchema, request.params.enterpriseId, 'threads.campaign_action');
      const threadId = parseOrThrow(uuidSchema, request.params.threadId, 'threads.campaign_action');
      const member = await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
      const input = parseOrThrow(campaignActionSchema, request.body, 'threads.campaign_action');
      const thread = await getTaskThreadById(deps.db, {
        enterpriseId,
        threadId,
        viewerUserId: member.user.id,
        viewerRole: member.role,
      });
      if (!thread.linkedCampaignId) {
        throw new DomainError('VALIDATION_ERROR', '当前任务线程尚未关联推广活动', {
          operation: 'threads.campaign_action',
        });
      }
      const campaignId = thread.linkedCampaignId;
      const [camp] = await deps.db
        .select()
        .from(campaigns)
        .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, enterpriseId)))
        .limit(1);
      if (!camp) {
        throw new DomainError('NOT_FOUND', '关联的推广活动不存在', {
          operation: 'threads.campaign_action',
        });
      }

      let decisionSummary = '';
      if (input.action === 'review_approve' || input.action === 'review_reject') {
        if (!member.permissions.includes('campaign:review') && member.role !== 'owner') {
          throw new DomainError('FORBIDDEN', '当前账号缺少「审稿与发布」权限', {
            operation: 'threads.campaign_action.review',
          });
        }
        const decision = input.action === 'review_approve' ? 'approved' : 'rejected';
        const rationale =
          input.rationale?.trim() || (decision === 'approved' ? '确认通过并解锁发布包' : '需要修改后再审校');
        const [memberCountRow] = await deps.db
          .select({ total: count() })
          .from(enterpriseMemberships)
          .where(eq(enterpriseMemberships.enterpriseId, enterpriseId));
        const authCheck = evaluateHumanReviewAuthority({
          callerUserId: member.user.id,
          callerRole: member.role,
          reviewerUserId: camp.reviewerUserId,
          createdByUserId: camp.createdByUserId,
          assigneeUserId: camp.assigneeUserId,
          decision,
          dualReviewEnabled: member.dualReviewEnabled,
          formalMemberCount: Number(memberCountRow?.total ?? 0),
        });
        if (!authCheck.ok) {
          throw new DomainError(authCheck.code, authCheck.message, {
            operation: 'threads.campaign_action.review',
          });
        }
        await submitReviewVerdict(deps.db, {
          enterpriseId,
          campaignId,
          userId: member.user.id,
          decision,
          rationale,
          overrideGuardrails: input.overrideGuardrails,
          overrideReason: input.overrideReason,
        });
        decisionSummary =
          decision === 'approved'
            ? `已由 ${member.user.displayName} 审校通过「${camp.title}」（发布包已解锁）`
            : `已由 ${member.user.displayName} 驳回「${camp.title}」：${rationale}`;
        await deps.chatEvents.publish(enterpriseId, 'task.updated', { campaignId, decision });
      } else if (input.action === 'publish_landing_inline') {
        if (!member.permissions.includes('campaign:review') && member.role !== 'owner') {
          throw new DomainError('FORBIDDEN', '当前账号缺少「审稿与发布」权限', {
            operation: 'threads.campaign_action.publish',
          });
        }
        await publishCampaignAction(deps.db, { enterpriseId, campaignId, userId: member.user.id });
        decisionSummary = `已由 ${member.user.displayName} 上线公开落地页「${camp.title}」`;
        await deps.chatEvents.publish(enterpriseId, 'task.updated', { campaignId, decision: 'published' });
      } else if (
        input.action === 'confirm_copy' ||
        input.action === 'confirm_storyboard' ||
        input.action === 'enable_auto_run'
      ) {
        const editCheck = evaluateCampaignEditAuthority({
          callerUserId: member.user.id,
          callerRole: member.role,
          createdByUserId: camp.createdByUserId,
          assigneeUserId: camp.assigneeUserId,
          reviewerUserId: camp.reviewerUserId,
        });
        if (!editCheck.ok) {
          throw new DomainError(editCheck.code, editCheck.message, {
            operation: 'threads.campaign_action.stage',
          });
        }
        await advanceCampaignCreationStage(deps.db, {
          enterpriseId,
          campaignId,
          userId: member.user.id,
          step: input.action,
        });
        decisionSummary =
          input.action === 'confirm_copy'
            ? `已确认「${camp.title}」文案，可以进入图片组企划（确定张数、整组叙事与每张含义/版式）`
            : input.action === 'confirm_storyboard'
              ? `已确认「${camp.title}」图片组企划，请按企划逐张出图并视觉自检`
              : `已为「${camp.title}」开启一条龙直通模式`;
        await deps.chatEvents.publish(enterpriseId, 'task.updated', {
          campaignId,
          reason: input.action,
        });
      } else if (input.action === 'backfill_publish_url') {
        if (
          !member.permissions.includes('campaign:review') &&
          !member.permissions.includes('channels:manage') &&
          member.role !== 'owner'
        ) {
          throw new DomainError('FORBIDDEN', '当前账号缺少外发回填权限', {
            operation: 'threads.campaign_action.backfill',
          });
        }
        if (input.markWithoutUrl) {
          await deps.db
            .update(campaigns)
            .set({ status: 'published', creationStage: 'published', publishedAt: new Date(), updatedAt: new Date() })
            .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, enterpriseId)));
        } else {
          const url = input.publishedUrl?.trim() ?? '';
          if (!url) {
            throw new DomainError('VALIDATION_ERROR', '请填写已发布作品链接，或选择仅标记已发布', {
              operation: 'threads.campaign_action.backfill',
              field: 'publishedUrl',
            });
          }
          await backfillCampaignPublishUrl(deps.db, {
            enterpriseId,
            campaignId,
            userId: member.user.id,
            publishedUrl: url,
            actualSpendUnits: 0,
          });
        }
        decisionSummary = input.markWithoutUrl
          ? `已标记「${camp.title}」为已发布（未填外链）`
          : `已回填「${camp.title}」发布链接：${input.publishedUrl ?? ''}`;
        await deps.chatEvents.publish(enterpriseId, 'task.updated', { campaignId, reason: 'backfilled' });
        void evaluateOperatingHubWatches(deps.db, { enterpriseId, trigger: 'publish_url' })
          .then(() => deps.chatEvents.publish(enterpriseId, 'operating_hub.updated', { reason: 'publish_url_backfilled' }))
          .catch(() => undefined);
      } else if (input.action === 'request_ai_revision') {
        const rationale = input.rationale?.trim();
        if (!rationale) {
          throw new DomainError('VALIDATION_ERROR', '请填写具体的修订意见', {
            operation: 'threads.campaign_action.revise',
            field: 'rationale',
          });
        }
        const editCheck = evaluateCampaignEditAuthority({
          callerUserId: member.user.id,
          callerRole: member.role,
          createdByUserId: camp.createdByUserId,
          assigneeUserId: camp.assigneeUserId,
          reviewerUserId: camp.reviewerUserId,
          isRejectionRevision: true,
        });
        if (!editCheck.ok) {
          throw new DomainError(editCheck.code, editCheck.message, {
            operation: 'threads.campaign_action.revise',
          });
        }
        const suggestion = await rewriteCampaignContent({
          db: deps.db,
          gateway: deps.gateway,
          storage: deps.storage,
          enterpriseId,
          userId: member.user.id,
          campaignId,
          instruction: rationale,
          stylePreset: 'custom',
        });
        await submitCampaignRevision(deps.db, {
          enterpriseId,
          campaignId,
          userId: member.user.id,
          headline: suggestion.headline,
          body: suggestion.body,
          summary: `任务线程修订：${rationale}`,
          appendTraceStep: suggestion.traceStep as unknown as Record<string, unknown> | undefined,
        });
        if (input.regenerateCards && camp.contentFormat !== 'short_video') {
          const draft = await autoDraftCampaignCards(deps.db, enterpriseId, {
            title: camp.title,
            brief: camp.brief,
            contentFormat: camp.contentFormat,
            maskedHeadline: suggestion.headline,
            maskedBody: suggestion.body,
            deliverablesJson: null,
          });
          await renderAndPersistVisualCards({
            db: deps.db,
            storage: deps.storage,
            enterpriseId,
            campaignId,
            campaignTitle: camp.title,
            userId: member.user.id,
            role: member.role,
            permissions: member.permissions,
            input: {
              theme: draft.theme,
              aspectRatio: camp.contentFormat === 'zhihu' || camp.contentFormat === 'wechat_article' ? '16:9' : '3:4',
              brandName: draft.brandName,
              fontStyle: 'modern_sans',
              setFirstAsCover: true,
              slides: draft.slides,
            },
          });
        }
        decisionSummary = `已完成「${camp.title}」新版修订：${suggestion.summary}`;
        await deps.chatEvents.publish(enterpriseId, 'task.updated', { campaignId, reason: 'review_revised' });
      }

      const refreshedThread = await getTaskThreadById(deps.db, {
        enterpriseId,
        threadId,
        viewerUserId: member.user.id,
        viewerRole: member.role,
      });
      const artifacts = await buildThreadArtifacts(deps, enterpriseId, refreshedThread, {
        enterpriseId,
        userId: member.user.id,
        role: member.role,
        permissions: member.permissions,
      });
      return reply.send({ ...artifacts, decisionSummary });
    },
  );

  app.get<{ Params: { enterpriseId: string; threadId: string } }>(
    '/api/enterprises/:enterpriseId/threads/:threadId/confirmations',
    async (request, reply) => {
      const enterpriseId = parseOrThrow(uuidSchema, request.params.enterpriseId, 'threads.confirmations.list');
      const threadId = parseOrThrow(uuidSchema, request.params.threadId, 'threads.confirmations.list');
      const member = await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
      await getTaskThreadById(deps.db, {
        enterpriseId,
        threadId,
        viewerUserId: member.user.id,
        viewerRole: member.role,
      });
      const confirmations = await listThreadConfirmationGates(deps.db, { enterpriseId, threadId });
      return reply.send({ confirmations });
    },
  );

  app.post<{ Params: { enterpriseId: string; threadId: string; gateId: string } }>(
    '/api/enterprises/:enterpriseId/threads/:threadId/confirmations/:gateId/decide',
    async (request, reply) => {
      const enterpriseId = parseOrThrow(uuidSchema, request.params.enterpriseId, 'threads.confirmations.decide');
      const threadId = parseOrThrow(uuidSchema, request.params.threadId, 'threads.confirmations.decide');
      const gateId = parseOrThrow(uuidSchema, request.params.gateId, 'threads.confirmations.decide');
      const member = await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
      const input = parseOrThrow(gateDecisionSchema, request.body, 'threads.confirmations.decide');

      const thread = await getTaskThreadById(deps.db, {
        enterpriseId,
        threadId,
        viewerUserId: member.user.id,
        viewerRole: member.role,
      });
      const gate = await getConfirmationGateById(deps.db, enterpriseId, gateId);
      if (gate.threadId && gate.threadId !== thread.id) {
        throw new DomainError('FORBIDDEN', '确认闸门不属于当前任务线程', {
          operation: 'threads.confirmations.decide',
        });
      }
      if (gate.status !== 'pending') {
        throw new DomainError('CONFLICT', `该确认闸门已处理（状态：${gate.status}），请勿重复提交`, {
          operation: 'threads.confirmations.decide',
        });
      }

      const payload = gate.payload;
      const note = input.note?.trim() || '';
      let decisionSummary = '';
      let result: Record<string, unknown> | null = null;

      if (input.decision === 'reject') {
        if (gate.actionType === 'baseline_change_apply' && typeof payload.proposalId === 'string') {
          await rejectBaselineProposal(deps.db, {
            enterpriseId,
            proposalId: String(payload.proposalId),
            userId: member.user.id,
            reason: note || gate.title,
          });
        } else if (
          gate.actionType === 'capability_policy_apply' &&
          typeof payload.proposalId === 'string'
        ) {
          await rejectCapabilityPolicyProposal(deps.db, {
            enterpriseId,
            proposalId: String(payload.proposalId),
            userId: member.user.id,
            reason: note || gate.title,
          });
        }
        decisionSummary = `已由 ${member.user.displayName} 拒绝「${gate.title}」${note ? `：${note}` : ''}`;
        const finalized = await finalizeConfirmationGate(deps.db, {
          enterpriseId,
          gateId,
          status: 'rejected',
          decidedByUserId: member.user.id,
          decisionNote: note || null,
          result: { rejected: true },
        });
        const artifacts = await buildThreadArtifacts(deps, enterpriseId, thread, {
          enterpriseId,
          userId: member.user.id,
          role: member.role,
          permissions: member.permissions,
        });
        return reply.send({ gate: finalized, ...artifacts, decisionSummary });
      }

      // Execute the L3 action under the authenticated human's identity and live RBAC.
      switch (gate.actionType) {
        case 'baseline_change_apply': {
          if (!member.permissions.includes('product:edit') && member.role !== 'owner') {
            throw new DomainError('FORBIDDEN', '当前账号缺少「产品与证据编辑（product:edit）」权限', {
              operation: 'threads.confirmations.baseline_change_apply',
            });
          }
          const applied = await applyBaselineProposalAtomic(deps.db, {
            enterpriseId,
            proposalId: String(payload.proposalId ?? ''),
            expectedSha256: String(payload.expectedSha256 ?? ''),
            userId: member.user.id,
            note: note || undefined,
          });
          result = {
            proposalId: applied.proposal.id,
            l1Updated: applied.l1Updated,
            evidenceOpCount: applied.evidenceResults.length,
            evidenceResults: applied.evidenceResults,
          };
          decisionSummary = `已由 ${member.user.displayName} 确认并原子生效基线变更提案「${applied.proposal.title}」（${applied.l1Updated ? '已更新 L1 产品档案' : '未改 L1'}，执行 ${applied.evidenceResults.length} 项 L2 证据操作）`;
          await deps.chatEvents.publish(enterpriseId, 'task.updated', {
            proposalId: applied.proposal.id,
            decision: 'baseline_applied',
          });
          await deps.companyEvents?.emitProductOrEvidenceChange({
            enterpriseId,
            action: 'proposal_applied',
            title: `基线提案已生效：${applied.proposal.title}`,
            summary: `${applied.l1Updated ? '已更新 L1 产品档案' : '未改 L1'}，执行 ${applied.evidenceResults.length} 项 L2 证据操作`,
            affectedCount: applied.evidenceResults.length,
          });
          break;
        }

        case 'capability_policy_apply': {
          if (
            !member.permissions.includes('members:manage') &&
            !member.permissions.includes('product:edit') &&
            member.role !== 'owner'
          ) {
            throw new DomainError('FORBIDDEN', '当前账号缺少「成员管理 / 工作方式调整」权限', {
              operation: 'threads.confirmations.capability_policy_apply',
            });
          }
          const applied = await applyCapabilityPolicyProposalAtomic(deps.db, {
            enterpriseId,
            proposalId: String(payload.proposalId ?? ''),
            expectedSha256: String(payload.expectedSha256 ?? ''),
            userId: member.user.id,
            note: note || undefined,
          });
          result = {
            proposalId: applied.proposal.id,
            capabilityId: applied.binding.capabilityId,
            appliedRevision: applied.appliedRevision,
            alreadyApplied: applied.alreadyApplied,
          };
          decisionSummary = applied.alreadyApplied
            ? `该工作方式调整此前已生效（${applied.binding.name} · R${applied.appliedRevision}）`
            : `已由 ${member.user.displayName} 确认生效「${applied.proposal.title}」（${applied.binding.name} v${applied.binding.baseVersion} · R${applied.appliedRevision}）`;
          await deps.chatEvents.publish(enterpriseId, 'task.updated', {
            capabilityId: applied.binding.capabilityId,
            proposalId: applied.proposal.id,
            decision: 'capability_policy_applied',
          });
          break;
        }

        case 'campaign_approve':
        case 'campaign_reject': {
          if (!member.permissions.includes('campaign:review') && member.role !== 'owner') {
            throw new DomainError('FORBIDDEN', '当前账号缺少「审稿与发布」权限', {
              operation: 'threads.confirmations.campaign_review',
            });
          }
          const campaignId = String(payload.campaignId ?? thread.linkedCampaignId ?? '');
          const [camp] = await deps.db
            .select()
            .from(campaigns)
            .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, enterpriseId)))
            .limit(1);
          if (!camp) {
            throw new DomainError('NOT_FOUND', '关联的推广活动不存在', {
              operation: 'threads.confirmations.campaign_review',
            });
          }
          const [memberCountRow] = await deps.db
            .select({ total: count() })
            .from(enterpriseMemberships)
            .where(eq(enterpriseMemberships.enterpriseId, enterpriseId));
          const verdict = gate.actionType === 'campaign_approve' ? 'approved' : 'rejected';
          const authCheck = evaluateHumanReviewAuthority({
            callerUserId: member.user.id,
            callerRole: member.role,
            reviewerUserId: camp.reviewerUserId,
            createdByUserId: camp.createdByUserId,
            assigneeUserId: camp.assigneeUserId,
            decision: verdict,
            dualReviewEnabled: member.dualReviewEnabled,
            formalMemberCount: Number(memberCountRow?.total ?? 0),
          });
          if (!authCheck.ok) {
            throw new DomainError(authCheck.code, authCheck.message, {
              operation: 'threads.confirmations.campaign_review',
            });
          }
          await submitReviewVerdict(deps.db, {
            enterpriseId,
            campaignId,
            userId: member.user.id,
            decision: verdict,
            rationale: note || gate.summary,
            overrideGuardrails: input.overrideGuardrails,
          });
          result = { campaignId, verdict };
          decisionSummary =
            verdict === 'approved'
              ? `已由 ${member.user.displayName} 确认批准「${camp.title}」`
              : `已由 ${member.user.displayName} 确认驳回「${camp.title}」`;
          await deps.chatEvents.publish(enterpriseId, 'task.updated', { campaignId, decision: verdict });
          break;
        }

        case 'campaign_publish': {
          if (!member.permissions.includes('campaign:review') && member.role !== 'owner') {
            throw new DomainError('FORBIDDEN', '当前账号缺少「审稿与发布」权限', {
              operation: 'threads.confirmations.campaign_publish',
            });
          }
          const campaignId = String(payload.campaignId ?? thread.linkedCampaignId ?? '');
          await publishCampaignAction(deps.db, { enterpriseId, campaignId, userId: member.user.id });
          result = { campaignId, published: true };
          decisionSummary = `已由 ${member.user.displayName} 确认发布推广活动`;
          await deps.chatEvents.publish(enterpriseId, 'task.updated', { campaignId, decision: 'published' });
          break;
        }

        case 'evidence_revoke': {
          if (!member.permissions.includes('product:edit') && member.role !== 'owner') {
            throw new DomainError('FORBIDDEN', '当前账号缺少「产品与知识编辑」权限，无法撤回证据', {
              operation: 'threads.confirmations.evidence_revoke',
            });
          }
          const itemId = String(payload.itemId ?? payload.evidenceItemId ?? '');
          const revoked = await revokeEvidenceItemWithCascade(deps.db, {
            enterpriseId,
            itemId,
            userId: member.user.id,
            reason: note || gate.summary || '经人工确认撤回证据',
          });
          await deps.redis.publishEvidenceRevoked({
            enterpriseId,
            evidenceItemId: revoked.item.id,
            code: revoked.item.code,
            affectedProjectCodes: revoked.affectedProjectCodes,
          });
          result = {
            itemId,
            status: 'revoked',
            affectedProjects: revoked.affectedProjectCodes,
            suspendedCampaignIds: revoked.suspendedCampaignIds,
            quarantinedMemoryIds: revoked.quarantinedMemoryIds,
          };
          decisionSummary = `已由 ${member.user.displayName} 确认撤回证据「${revoked.item.code}」（挂起 ${revoked.suspendedCampaignIds.length} 条活动、隔离 ${revoked.quarantinedMemoryIds.length} 条经验）`;
          break;
        }

        case 'memory_approve': {
          if (
            !member.permissions.includes('product:edit') &&
            member.role !== 'owner' &&
            member.role !== 'admin'
          ) {
            throw new DomainError('FORBIDDEN', '仅负责人、管理员或具备知识编辑权限的成员可激活 L4 记忆', {
              operation: 'threads.confirmations.memory_approve',
            });
          }
          const memoryId = String(payload.memoryId ?? '');
          const approved = await approveExperienceMemory(deps.db, {
            enterpriseId,
            memoryId,
            userId: member.user.id,
            note: note || '经任务线程 L3 确认闸门人工审核激活',
          });
          result = { memoryId, status: approved.status };
          decisionSummary = `已由 ${member.user.displayName} 确认激活 L4 经验记忆「${approved.title}」`;
          break;
        }

        case 'memory_revoke': {
          if (
            !member.permissions.includes('product:edit') &&
            member.role !== 'owner' &&
            member.role !== 'admin'
          ) {
            throw new DomainError('FORBIDDEN', '仅负责人、管理员或具备知识编辑权限的成员可撤回 L4 记忆', {
              operation: 'threads.confirmations.memory_revoke',
            });
          }
          const memoryId = String(payload.memoryId ?? '');
          const revoked = await revokeExperienceMemory(deps.db, {
            enterpriseId,
            memoryId,
            userId: member.user.id,
            reason: note || '经人工确认撤回记忆',
          });
          result = { memoryId, status: revoked.status };
          decisionSummary = `已由 ${member.user.displayName} 确认撤回 L4 经验记忆`;
          break;
        }

        case 'budget_update': {
          if (!member.permissions.includes('budget:manage') && member.role !== 'owner') {
            throw new DomainError('FORBIDDEN', '当前账号缺少「预算管理」权限', {
              operation: 'threads.confirmations.budget_update',
            });
          }
          const limitCny = Number(payload.monthlyLimitCny ?? 0);
          const limitUsd = Number(payload.monthlyLimitUsd ?? 0);
          const updated = await upsertEnterpriseBudget(deps.db, {
            enterpriseId,
            enterpriseApplyScope: 'all',
            monthlyCnyCapMicro: Number.isFinite(limitCny) && limitCny > 0 ? Math.round(limitCny * 1_000_000) : null,
            monthlyUsdCapMicro: Number.isFinite(limitUsd) && limitUsd > 0 ? Math.round(limitUsd * 1_000_000) : null,
            blockOnCap: payload.hardStop !== false,
            userId: member.user.id,
          });
          result = { budget: updated };
          decisionSummary = `已由 ${member.user.displayName} 确认更新公司月度预算`;
          break;
        }

        case 'emergency_stop': {
          if (!member.permissions.includes('governance:stop') && member.role !== 'owner') {
            throw new DomainError('FORBIDDEN', '当前账号缺少「紧急停派」权限', {
              operation: 'threads.confirmations.emergency_stop',
            });
          }
          await triggerEmergencyControl(deps.db, enterpriseId, member.user.id, {
            mode: 'stop',
            projectScope: typeof payload.projectCode === 'string' ? payload.projectCode : '*',
            reason: note || gate.summary || '经人工确认触发紧急停派',
          });
          result = { stopped: true };
          decisionSummary = `已由 ${member.user.displayName} 确认执行紧急停派`;
          break;
        }

        case 'secret_entry_modal': {
          result = { configuredViaSecureModal: true };
          decisionSummary = `已通过安全弹窗完成密钥配置（密钥已直写网关，未进入对话）`;
          break;
        }

        case 'ledger_post': {
          if (
            !member.permissions.includes('budget:manage') &&
            !member.permissions.includes('analytics:view') &&
            member.role !== 'owner'
          ) {
            throw new DomainError('FORBIDDEN', '当前账号无权执行正式独立核算过账', {
              operation: 'threads.confirmations.ledger_post',
            });
          }
          const posted = await postOriginalLedgerEntry(deps.db, {
            enterpriseId,
            userId: member.user.id,
            actionId: String(payload.actionId ?? ''),
            accountantActorId: typeof payload.accountantActorId === 'string' ? payload.accountantActorId : undefined,
            spendUnits: Number(payload.spendUnits ?? 0),
            evidenceNote: note || String(payload.evidenceNote ?? gate.summary ?? '经人工 L3 确认过账'),
          });
          result = { entryId: posted.id, netValueUnits: posted.netValueUnits };
          decisionSummary = `已由 ${member.user.displayName} 经 L3 确认完成独立核算过账`;
          break;
        }

        case 'ledger_adjust': {
          if (
            !member.permissions.includes('budget:manage') &&
            !member.permissions.includes('analytics:view') &&
            member.role !== 'owner'
          ) {
            throw new DomainError('FORBIDDEN', '当前账号无权执行迟到凭证调整入账', {
              operation: 'threads.confirmations.ledger_adjust',
            });
          }
          const adjusted = await adjustLedgerLateReceipt(deps.db, {
            enterpriseId,
            userId: member.user.id,
            entryId: String(payload.entryId ?? ''),
            accountantActorId: typeof payload.accountantActorId === 'string' ? payload.accountantActorId : undefined,
            deltaSpendUnits: Number(payload.deltaSpendUnits ?? 0),
            attributedConversions: payload.attributedConversions !== undefined ? Number(payload.attributedConversions) : undefined,
            receiptSource: typeof payload.receiptSource === 'string' ? payload.receiptSource : undefined,
            externalReceiptId: typeof payload.externalReceiptId === 'string' ? payload.externalReceiptId : undefined,
            revenueConfirmed: payload.revenueConfirmed === true,
            allowPostStopSettlement: payload.allowPostStopSettlement === true,
            reason: note || String(payload.reason ?? gate.summary ?? '经人工 L3 确认调整'),
          });
          result = { entryId: adjusted.id, deduplicated: adjusted.deduplicated };
          decisionSummary = adjusted.deduplicated
            ? `外部凭证已存在（幂等去重），未重复记账`
            : `已由 ${member.user.displayName} 经 L3 确认完成迟到凭证调整`;
          break;
        }

        case 'ticket_qa_signoff': {
          if (
            !member.permissions.includes('campaign:review') &&
            member.role !== 'owner' &&
            member.role !== 'admin'
          ) {
            throw new DomainError('FORBIDDEN', '当前账号无权签收独立质量验证结论', {
              operation: 'threads.confirmations.ticket_qa_signoff',
            });
          }
          const qaRes = await submitTicketQa(deps.db, {
            enterpriseId,
            userId: member.user.id,
            ticketId: String(payload.ticketId ?? ''),
            qaActorId: typeof payload.qaActorId === 'string' ? payload.qaActorId : undefined,
            passed: payload.passed === true,
            qaNote: note || String(payload.note ?? gate.summary ?? '经人工 L3 确认签收质检'),
          });
          result = { ticketId: qaRes.id, status: qaRes.status, qaPassed: qaRes.qaPassed };
          decisionSummary = `已由 ${member.user.displayName} 经 L3 确认提交独立质检结论（${qaRes.qaPassed ? '通过' : '未通过'}）`;
          break;
        }
      }

      const finalized = await finalizeConfirmationGate(deps.db, {
        enterpriseId,
        gateId,
        status: 'confirmed',
        decidedByUserId: member.user.id,
        decisionNote: note || null,
        result,
      });
      const artifacts = await buildThreadArtifacts(deps, enterpriseId, thread, {
        enterpriseId,
        userId: member.user.id,
        role: member.role,
        permissions: member.permissions,
      });
      return reply.send({ gate: finalized, ...artifacts, decisionSummary });
    },
  );

  app.get<{ Params: { enterpriseId: string; proposalId: string } }>(
    '/api/enterprises/:enterpriseId/baseline-proposals/:proposalId',
    async (request, reply) => {
      const enterpriseId = parseOrThrow(uuidSchema, request.params.enterpriseId, 'baseline_proposals.get');
      const proposalId = parseOrThrow(uuidSchema, request.params.proposalId, 'baseline_proposals.get');
      await requireEnterpriseMember(request, authDeps, enterpriseId, 'member');
      const proposal = await getBaselineProposalById(deps.db, enterpriseId, proposalId);
      return reply.send({ proposal });
    },
  );
}
