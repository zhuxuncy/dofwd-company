import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  adjustLedgerEntrySchema,
  backfillCampaignSchema,
  buildPaginationMeta,
  createCampaignSchema,
  DomainError,
  generateCampaignImageSchema,
  generateCampaignSchema,
  postLedgerEntrySchema,
  publishCampaignSchema,
  renderVisualCardsSchema,
  reverseLedgerEntrySchema,
  rewriteCampaignSchema,
  submitCampaignRevisionSchema,
  submitReviewVerdictSchema,
  updateCampaignAssignmentSchema,
  updateCampaignMetricsSchema,
  updateCampaignSchema,
} from '@dofwd-company/contracts';
import { campaigns, campaignAssets, enterpriseMemberships, type AppDatabase } from '@dofwd-company/db';
import {
  adjustLedgerLateReceipt,
  backfillCampaignPublishUrl,
  backfillManualAction,
  createCampaign,
  createCampaignAsset,
  deleteCampaignAsset,
  deleteOrArchiveCampaign,
  duplicateCampaign,
  enqueueOrGetTask,
  evaluateCampaignGuardrails,
  evaluateHumanReviewAuthority,
  evaluateOperatingHubWatches,
  getCampaignAssetForEnterprise,
  listEnterpriseCampaigns,
  listEnterpriseLedger,
  listEnterpriseTasks,
  postOriginalLedgerEntry,
  publishCampaignAction,
  reverseLedgerEntry,
  setCampaignCoverAsset,
  submitCampaignRevision,
  submitReviewVerdict,
  unarchiveCampaign,
  unpublishCampaignLanding,
  updateCampaignAssignment,
  updateCampaignBasicInfo,
  updateCampaignMetrics,
  type CampaignListScope,
} from '@dofwd-company/governance';
import { and, count, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  requireEnterpriseAnyPermission,
  requireEnterpriseMember,
  requireEnterprisePermission,
} from '../plugins/auth.js';
import type { CompanyEventEmitter } from '../services/company-event-emitter.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import { rewriteCampaignContent } from '../services/marketing-ai.js';
import { runMarketingTaskPipeline } from '../services/marketing-runner.js';
import type { RedisService } from '../services/redis.js';
import { fetchSafePublicImage, SAFE_IMAGE_MAX_BYTES } from '../services/safe-image-fetch.js';
import type { StorageService } from '../services/s3.js';
import {
  autoDraftCampaignCards,
  detectRasterMime,
  generateCampaignImageBatch,
  parseMultipartFormData,
  renderAndPersistVisualCards,
} from '../services/visual-assets-helper.js';
import { buildStoreZip, type ZipEntryInput } from '../services/zip-pack.js';
import { parseOrThrow } from '../utils/validate.js';

const extendedGenerateCampaignImageSchema = generateCampaignImageSchema.extend({
  referenceBrandAssetId: z.string().uuid().optional().nullable(),
  referenceImageUrl: z
    .string()
    .trim()
    .url('请填写有效的公开 HTTPS 图片链接')
    .max(1000)
    .optional()
    .nullable(),
  referenceChatRoomId: z.string().uuid().optional().nullable(),
  referenceChatFileId: z.string().uuid().optional().nullable(),
});

function detectRasterExt(buffer: Buffer): { mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; ext: string } {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: 'png' };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', ext: 'webp' };
  }
  throw new DomainError('VALIDATION_ERROR', '生成的图片格式无效（仅支持 PNG/JPG/WebP）', {
    operation: 'campaign.image.generate',
  });
}

export function registerCampaignRoutes(
  app: FastifyInstance,
  deps: {
    db: AppDatabase;
    redis: RedisService;
    gateway: ModelGatewayClient;
    storage: StorageService;
    companyEvents?: CompanyEventEmitter;
  },
): void {
  app.get<{
    Params: { enterpriseId: string };
    Querystring: {
      scope?: string;
      includeArchived?: string;
      page?: string;
      pageSize?: string;
      status?: string;
      q?: string;
    };
  }>(
    '/api/enterprises/:enterpriseId/campaigns',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const rawScope = request.query.scope;
      const scope: CampaignListScope =
        rawScope === 'assigned_to_me' ||
        rawScope === 'review_by_me' ||
        rawScope === 'assigned_by_me' ||
        rawScope === 'needs_reassign'
          ? rawScope
          : 'all';
      const includeArchived =
        request.query.includeArchived === '1' || request.query.includeArchived === 'true';

      const usePaging = request.query.page !== undefined || request.query.pageSize !== undefined;
      const rawStatus = typeof request.query.status === 'string' ? request.query.status.trim() : '';
      const rawQ = typeof request.query.q === 'string' ? request.query.q.trim().toLowerCase() : '';

      const [items, allUnfiltered] = await Promise.all([
        listEnterpriseCampaigns(deps.db, enterpriseId, {
          scope,
          viewerUserId: user.id,
          includeArchived,
        }),
        usePaging
          ? listEnterpriseCampaigns(deps.db, enterpriseId, {
              scope: 'all',
              viewerUserId: user.id,
              includeArchived,
            })
          : Promise.resolve(null),
      ]);

      const filtered = items.filter((item) => {
        if (rawStatus && rawStatus !== 'all' && item.status !== rawStatus) return false;
        if (rawQ) {
          const hay = [
            item.title,
            item.channel,
            item.targetAudience,
            item.brief,
            item.maskedHeadline ?? '',
            item.contentFormat ?? '',
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(rawQ)) return false;
        }
        return true;
      });

      const pageNum = Math.max(1, Number.parseInt(String(request.query.page ?? '1'), 10) || 1);
      const sizeNum = usePaging
        ? Math.min(100, Math.max(1, Number.parseInt(String(request.query.pageSize ?? '20'), 10) || 20))
        : Math.max(1, filtered.length);
      const pagination = buildPaginationMeta(usePaging ? pageNum : 1, sizeNum, filtered.length);
      const paged = usePaging
        ? filtered.slice(
            (pagination.page - 1) * pagination.pageSize,
            pagination.page * pagination.pageSize,
          )
        : filtered;

      let scopeCounts: Record<string, number> | undefined;
      if (allUnfiltered) {
        scopeCounts = {
          all: allUnfiltered.length,
          assigned_to_me: allUnfiltered.filter((c) => c.assigneeUserId === user.id).length,
          review_by_me: allUnfiltered.filter(
            (c) =>
              c.reviewerUserId === user.id &&
              (c.status === 'in_review' || c.status === 'revision_required'),
          ).length,
          assigned_by_me: allUnfiltered.filter(
            (c) => c.createdByUserId === user.id && c.assigneeUserId !== user.id,
          ).length,
        };
      }

      return reply.send({
        campaigns: paged,
        pagination,
        ...(scopeCounts ? { scopeCounts } : {}),
      });
    },
  );

  app.patch<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:create');
      const input = parseOrThrow(updateCampaignSchema, request.body ?? {}, 'campaign.update');
      const campaign = await updateCampaignBasicInfo(deps.db, {
        enterpriseId,
        campaignId,
        userId: user.id,
        patch: input,
      });
      return reply.send({ campaign });
    },
  );

  app.delete<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:create');
      const result = await deleteOrArchiveCampaign(deps.db, {
        enterpriseId,
        campaignId,
        userId: user.id,
      });
      for (const objectKey of result.deletedAssetKeys) {
        await deps.storage.deleteObject(objectKey).catch(() => undefined);
      }
      return reply.send({ mode: result.mode, campaignId: result.campaignId });
    },
  );

  app.post<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/unarchive',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:create');
      const campaign = await unarchiveCampaign(deps.db, {
        enterpriseId,
        campaignId,
        userId: user.id,
      });
      return reply.send({ campaign });
    },
  );

  app.post<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/unpublish',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:review');
      const campaign = await unpublishCampaignLanding(deps.db, {
        enterpriseId,
        campaignId,
        userId: user.id,
      });
      return reply.send({ campaign });
    },
  );

  app.post<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/duplicate',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:create');
      const campaign = await duplicateCampaign(deps.db, {
        enterpriseId,
        campaignId,
        userId: user.id,
      });
      return reply.code(201).send({ campaign });
    },
  );

  app.patch<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/assignment',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      const { user } = await requireEnterpriseAnyPermission(request, deps, enterpriseId, [
        'campaign:create',
        'members:manage',
      ]);
      const input = parseOrThrow(updateCampaignAssignmentSchema, request.body ?? {}, 'campaign.assignment.update');
      const campaign = await updateCampaignAssignment(deps.db, {
        enterpriseId,
        campaignId,
        actorUserId: user.id,
        assigneeUserId: input.assigneeUserId,
        reviewerUserId: input.reviewerUserId,
      });
      return reply.send({ campaign });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:create');
      const input = parseOrThrow(createCampaignSchema, request.body, 'campaign.create');
      const campaign = await createCampaign(deps.db, {
        enterpriseId,
        userId: user.id,
        ...input,
      });
      return reply.code(201).send({ campaign });
    },
  );

  app.post<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/generate',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:create');
      const input = parseOrThrow(generateCampaignSchema, request.body ?? {}, 'campaign.generate');

      const [camp] = await deps.db
        .select()
        .from(campaigns)
        .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, enterpriseId)));
      if (!camp) {
        throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.generate' });
      }
      if (camp.status === 'suspended_evidence_revoked') {
        throw new DomainError('CONFLICT', '活动引用了已撤回证据，请先修订移除撤回证据', {
          operation: 'campaign.generate',
        });
      }

      const { task } = await enqueueOrGetTask(deps.db, {
        enterpriseId,
        campaignId: camp.id,
        projectCode: camp.projectCode,
        taskType: 'marketing_pipeline',
        dedupKey: `campaign:${camp.id}:pipeline:v${camp.revisionNo}`,
        userId: user.id,
      });

      if (input.asyncQueue) {
        await deps.redis.enqueueMarketingTask({
          enterpriseId,
          taskId: task.id,
          providerId: input.providerId,
        });
        return reply.code(202).send({ task, queued: true });
      }

      const result = await runMarketingTaskPipeline({
        db: deps.db,
        gateway: deps.gateway,
        storage: deps.storage,
        enterpriseId,
        taskId: task.id,
        leaseOwner: `api:${process.pid}`,
        providerId: input.providerId,
        userId: user.id,
        selectedSkillKeys: input.selectedSkillKeys,
      });
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/rewrite',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:create');
      const input = parseOrThrow(rewriteCampaignSchema, request.body, 'campaign.rewrite');
      const suggestion = await rewriteCampaignContent({
        db: deps.db,
        gateway: deps.gateway,
        storage: deps.storage,
        enterpriseId,
        userId: user.id,
        campaignId,
        instruction: input.instruction,
        stylePreset: input.stylePreset,
        selectedSkillKeys: input.selectedSkillKeys,
      });
      if (input.applyImmediately) {
        const campaign = await submitCampaignRevision(deps.db, {
          enterpriseId,
          campaignId,
          userId: user.id,
          headline: suggestion.headline,
          body: suggestion.body,
          summary: suggestion.summary,
          appendTraceStep: suggestion.traceStep as unknown as Record<string, unknown> | undefined,
        });
        return reply.send({ suggestion, campaign });
      }
      return reply.send({ suggestion });
    },
  );

  app.post<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/metrics',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:create');
      const input = parseOrThrow(updateCampaignMetricsSchema, request.body, 'campaign.metrics');
      const campaign = await updateCampaignMetrics(deps.db, {
        enterpriseId,
        campaignId,
        userId: user.id,
        ...input,
      });
      return reply.send({ campaign });
    },
  );

  app.post<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/images',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:create');
      const input = parseOrThrow(
        extendedGenerateCampaignImageSchema,
        request.body,
        'campaign.image.generate',
      );

      const [camp] = await deps.db
        .select({ id: campaigns.id, status: campaigns.status, projectCode: campaigns.projectCode })
        .from(campaigns)
        .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, enterpriseId)));
      if (!camp) {
        throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.image.generate' });
      }
      if (camp.status === 'suspended_evidence_revoked') {
        throw new DomainError('CONFLICT', '活动引用了已撤回证据，暂停生成配图', {
          operation: 'campaign.image.generate',
        });
      }

      const fetchedRef = input.referenceImageUrl
        ? await fetchSafePublicImage(input.referenceImageUrl)
        : null;
      const referenceChatFile =
        input.referenceChatRoomId && input.referenceChatFileId
          ? { roomId: input.referenceChatRoomId, fileId: input.referenceChatFileId }
          : null;

      const assets = await generateCampaignImageBatch({
        db: deps.db,
        storage: deps.storage,
        gateway: deps.gateway,
        enterpriseId,
        campaignId: camp.id,
        projectCode: camp.projectCode,
        userId: user.id,
        purpose: 'campaign.cover_image',
        prompt: input.prompt,
        aspectRatio: input.aspectRatio,
        providerId: input.providerId,
        stylePresetId: input.stylePresetId,
        referenceAssetId: input.referenceAssetId,
        referenceWorkspaceFileId: input.referenceWorkspaceFileId,
        referenceBrandAssetId: input.referenceBrandAssetId,
        referenceChatFile,
        referenceImageOverride: fetchedRef
          ? { buffer: fetchedRef.buffer, mimeType: fetchedRef.mimeType }
          : null,
        count: input.count ?? 1,
        setAsCover: input.setAsCover,
      });
      return reply.code(201).send({ asset: assets[0], assets });
    },
  );

  // Scoped plugin enables multipart/form-data upload for studio reference images.
  app.register(async (scoped) => {
    scoped.addContentTypeParser(
      'multipart/form-data',
      { parseAs: 'buffer', bodyLimit: SAFE_IMAGE_MAX_BYTES + 1024 * 1024 },
      (_request, body, done) => done(null, body),
    );

    scoped.post<{ Params: { enterpriseId: string; campaignId: string } }>(
      '/api/enterprises/:enterpriseId/campaigns/:campaignId/images/upload-reference',
      async (request, reply) => {
        const { enterpriseId, campaignId } = request.params;
        const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:create');

        const [camp] = await deps.db
          .select({ id: campaigns.id, status: campaigns.status })
          .from(campaigns)
          .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, enterpriseId)));
        if (!camp) {
          throw new DomainError('NOT_FOUND', '推广活动不存在', {
            operation: 'campaign.image.upload_reference',
          });
        }
        if (camp.status === 'suspended_evidence_revoked') {
          throw new DomainError('CONFLICT', '活动引用了已撤回证据，暂停上传参考图', {
            operation: 'campaign.image.upload_reference',
          });
        }

        const contentType = String(request.headers['content-type'] ?? '').toLowerCase();
        let buffer: Buffer;
        let rawFilename = 'reference.png';

        if (contentType.includes('multipart/form-data')) {
          if (!Buffer.isBuffer(request.body)) {
            throw new DomainError('VALIDATION_ERROR', '请上传有效的 multipart/form-data 图片文件', {
              operation: 'campaign.image.upload_reference',
            });
          }
          const form = parseMultipartFormData(
            request.headers['content-type'],
            request.body,
            SAFE_IMAGE_MAX_BYTES,
          );
          const file = form.files.find((f) => f.fieldName === 'file') ?? form.files[0];
          if (!file || file.buffer.length === 0) {
            throw new DomainError('VALIDATION_ERROR', '请选择要上传的 PNG / JPG / WebP 参考图', {
              operation: 'campaign.image.upload_reference',
              field: 'file',
            });
          }
          buffer = file.buffer;
          rawFilename = file.filename || rawFilename;
        } else if (contentType.includes('application/octet-stream')) {
          if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
            throw new DomainError('VALIDATION_ERROR', '请上传有效的 PNG / JPG / WebP 参考图', {
              operation: 'campaign.image.upload_reference',
            });
          }
          if (request.body.length > SAFE_IMAGE_MAX_BYTES) {
            throw new DomainError('VALIDATION_ERROR', '参考图体积超过 12MB 上限', {
              operation: 'campaign.image.upload_reference',
            });
          }
          buffer = request.body;
          const headerName = Array.isArray(request.headers['x-file-name'])
            ? request.headers['x-file-name'][0]
            : request.headers['x-file-name'];
          if (headerName) {
            try {
              rawFilename = decodeURIComponent(headerName);
            } catch {
              rawFilename = headerName;
            }
          }
        } else {
          throw new DomainError(
            'VALIDATION_ERROR',
            '请使用 multipart/form-data 或 application/octet-stream 上传参考图',
            { operation: 'campaign.image.upload_reference' },
          );
        }

        const { mimeType, ext } = detectRasterMime(buffer);
        const safeName =
          path.posix
            .basename(rawFilename.replace(/\\/g, '/'))
            .replace(/\.[a-z0-9]{1,8}$/i, '')
            .replace(/[^a-zA-Z0-9_\u4e00-\u9fa5.-]+/g, '-')
            .slice(0, 64) || 'reference';
        const sha256 = createHash('sha256').update(buffer).digest('hex');
        const objectKey = `enterprises/${enterpriseId}/campaigns/${camp.id}/assets/${randomUUID()}.${ext}`;

        await deps.storage.putObject({
          key: objectKey,
          body: buffer,
          contentType: mimeType,
          sha256,
        });
        try {
          const asset = await createCampaignAsset(deps.db, {
            enterpriseId,
            campaignId: camp.id,
            providerId: null,
            model: 'upload:reference',
            prompt: `参考图 · ${safeName}`.slice(0, 500),
            aspectRatio: '3:4',
            objectKey,
            mimeType,
            sizeBytes: buffer.length,
            sha256,
            isCover: false,
            kind: 'reference',
            userId: user.id,
          });
          return reply.code(201).send({ asset });
        } catch (err) {
          await deps.storage.deleteObject(objectKey).catch(() => undefined);
          throw err;
        }
      },
    );
  });

  app.post<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/cards/auto-draft',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:create');
      const [camp] = await deps.db
        .select({
          id: campaigns.id,
          title: campaigns.title,
          brief: campaigns.brief,
          contentFormat: campaigns.contentFormat,
          maskedHeadline: campaigns.copyHeadline,
          maskedBody: campaigns.copyBody,
          deliverablesJson: campaigns.deliverablesJson,
        })
        .from(campaigns)
        .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, enterpriseId)));
      if (!camp) {
        throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.cards.auto_draft' });
      }
      const draft = await autoDraftCampaignCards(deps.db, enterpriseId, {
        ...camp,
        deliverablesJson: camp.deliverablesJson as {
          altTitles?: string[];
          coverText?: string;
          callToAction?: string;
          cta?: string;
        } | null,
      });
      return reply.send(draft);
    },
  );

  app.post<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/cards/render',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      const { user, role, permissions } = await requireEnterprisePermission(
        request,
        deps,
        enterpriseId,
        'campaign:create',
      );
      const input = parseOrThrow(renderVisualCardsSchema, request.body, 'campaign.cards.render');
      const [camp] = await deps.db
        .select({ id: campaigns.id, title: campaigns.title, status: campaigns.status })
        .from(campaigns)
        .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, enterpriseId)));
      if (!camp) {
        throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'campaign.cards.render' });
      }
      if (camp.status === 'suspended_evidence_revoked') {
        throw new DomainError('CONFLICT', '活动引用了已撤回证据，暂停生成卡片', {
          operation: 'campaign.cards.render',
        });
      }
      const slides = await renderAndPersistVisualCards({
        db: deps.db,
        storage: deps.storage,
        enterpriseId,
        campaignId: camp.id,
        campaignTitle: camp.title,
        userId: user.id,
        role,
        permissions,
        input,
      });
      return reply.code(201).send({ slides });
    },
  );

  const handleGetCampaignAsset = async (
    request: FastifyRequest<{ Params: { enterpriseId: string; campaignId: string; assetId: string }; Querystring: { download?: string } }>,
    reply: FastifyReply,
  ) => {
    const { enterpriseId, campaignId, assetId } = request.params;
    await requireEnterpriseMember(request, deps, enterpriseId, 'member');
    const asset = await getCampaignAssetForEnterprise(deps.db, enterpriseId, campaignId, assetId);
    const { buffer, contentType } = await deps.storage.getObjectBuffer(asset.objectKey);
    const mime = asset.mimeType || contentType || 'application/octet-stream';
    const ext =
      mime === 'image/jpeg'
        ? 'jpg'
        : mime === 'image/webp'
          ? 'webp'
          : mime === 'video/mp4'
            ? 'mp4'
            : mime.includes('subrip') || mime === 'text/plain'
              ? 'srt'
              : 'png';
    const baseName =
      asset.kind === 'video_final'
        ? `video-${asset.id.slice(0, 8)}`
        : asset.kind === 'video_subtitle'
          ? `subtitle-${asset.id.slice(0, 8)}`
          : asset.kind === 'card_slide'
            ? `card-${asset.id.slice(0, 8)}`
            : `cover-${asset.id.slice(0, 8)}`;
    reply.header('content-type', mime);
    reply.header('cache-control', 'private, max-age=300');
    reply.header('accept-ranges', 'bytes');
    if (request.query.download === '1') {
      reply.header('content-disposition', `attachment; filename="${baseName}.${ext}"`);
    }
    const rangeHeader = request.headers.range;
    if (typeof rangeHeader === 'string' && mime.startsWith('video/')) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (match) {
        const total = buffer.length;
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
        if (Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end && end < total) {
          reply.header('content-range', `bytes ${start}-${end}/${total}`);
          reply.header('content-length', String(end - start + 1));
          return reply.code(206).send(buffer.subarray(start, end + 1));
        }
      }
    }
    reply.header('content-length', String(buffer.length));
    return reply.send(buffer);
  };

  app.get<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/publish-pack.zip',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const [camp] = await deps.db
        .select()
        .from(campaigns)
        .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, enterpriseId)));
      if (!camp) {
        throw new DomainError('NOT_FOUND', '推广活动不存在', {
          operation: 'campaign.publish_pack.zip',
        });
      }

      const assets = await deps.db
        .select()
        .from(campaignAssets)
        .where(
          and(
            eq(campaignAssets.enterpriseId, enterpriseId),
            eq(campaignAssets.campaignId, campaignId),
          ),
        );

      // Sort covers & card slides first, then video/subtitles, excluding raw reference uploads.
      const exportable = assets
        .filter((a) => a.kind !== 'reference')
        .sort((a, b) => {
          const rank = (kind: string, isCover: boolean) => {
            if (kind === 'video_final') return 1;
            if (kind === 'video_subtitle') return 2;
            if (isCover) return 0;
            if (kind === 'card_slide') return 3;
            return 4;
          };
          const diff = rank(a.kind, a.isCover) - rank(b.kind, b.isCover);
          if (diff !== 0) return diff;
          return a.createdAt.getTime() - b.createdAt.getTime();
        });

      const deliverables = (camp.deliverablesJson ?? {}) as {
        tags?: string[];
        hashtags?: string[];
        altTitles?: string[];
        callToAction?: string;
        cta?: string;
        utmUrl?: string;
        utmSource?: string;
        utmMedium?: string;
        utmCampaign?: string;
      };
      const tags = Array.isArray(deliverables.tags)
        ? deliverables.tags
        : Array.isArray(deliverables.hashtags)
          ? deliverables.hashtags
          : [];
      const tagLine = tags
        .map((t) => (String(t).startsWith('#') ? String(t) : `#${String(t)}`))
        .join(' ');
      const utmParts = [
        deliverables.utmSource ? `utm_source=${encodeURIComponent(deliverables.utmSource)}` : '',
        deliverables.utmMedium ? `utm_medium=${encodeURIComponent(deliverables.utmMedium)}` : '',
        deliverables.utmCampaign ? `utm_campaign=${encodeURIComponent(deliverables.utmCampaign)}` : '',
      ].filter(Boolean);
      const baseTarget = camp.destinationUrl || camp.publishedUrl || '';
      const utmLink =
        deliverables.utmUrl ||
        (baseTarget && utmParts.length > 0
          ? `${baseTarget}${baseTarget.includes('?') ? '&' : '?'}${utmParts.join('&')}`
          : baseTarget);

      const copyLines = [
        `标题：${camp.copyHeadline || camp.title}`,
        camp.channel ? `渠道：${camp.channel}` : '',
        camp.contentFormat ? `形态：${camp.contentFormat}` : '',
        '',
        '【正文】',
        camp.copyBody || camp.brief || '',
        tagLine ? `\n【标签】\n${tagLine}` : '',
        deliverables.callToAction || deliverables.cta
          ? `\n【行动引导 CTA】\n${deliverables.callToAction || deliverables.cta}`
          : '',
        utmLink ? `\n【推广链接 / UTM】\n${utmLink}` : '',
      ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''));

      const entries: ZipEntryInput[] = [
        {
          name: '发布文案.txt',
          data: Buffer.from(`${copyLines.join('\n').trim()}\n`, 'utf8'),
          modifiedAt: camp.updatedAt,
        },
      ];

      let imageIndex = 0;
      for (const asset of exportable) {
        const { buffer } = await deps.storage.getObjectBuffer(asset.objectKey);
        const mime = asset.mimeType || 'image/png';
        let entryName: string;
        if (asset.kind === 'video_final' || mime.startsWith('video/')) {
          entryName = 'video.mp4';
        } else if (asset.kind === 'video_subtitle' || mime.includes('subrip') || mime === 'text/plain') {
          entryName = 'subtitle.srt';
        } else {
          imageIndex += 1;
          const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';
          const prefix = String(imageIndex).padStart(2, '0');
          const label = asset.kind === 'card_slide' ? 'card' : asset.isCover ? 'cover' : 'image';
          entryName = `${prefix}-${label}.${ext}`;
        }
        entries.push({
          name: entryName,
          data: buffer,
          modifiedAt: asset.createdAt,
        });
      }

      const zipBuffer = buildStoreZip(entries);
      const rawSlug = camp.title
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32);
      const asciiSlug = camp.id.slice(0, 8);
      const encodedName = encodeURIComponent(`publish-pack-${rawSlug || asciiSlug}.zip`);

      return reply
        .header('content-type', 'application/zip')
        .header(
          'content-disposition',
          `attachment; filename="publish-pack-${asciiSlug}.zip"; filename*=UTF-8''${encodedName}`,
        )
        .header('cache-control', 'private, no-store')
        .header('x-content-type-options', 'nosniff')
        .header('content-length', String(zipBuffer.length))
        .send(zipBuffer);
    },
  );

  app.get<{ Params: { enterpriseId: string; campaignId: string; assetId: string }; Querystring: { download?: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/assets/:assetId',
    handleGetCampaignAsset,
  );
  // Alias kept for backward compatibility with existing chat messages whose tool outputs recorded `/file`.
  app.get<{ Params: { enterpriseId: string; campaignId: string; assetId: string }; Querystring: { download?: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/assets/:assetId/file',
    handleGetCampaignAsset,
  );

  app.post<{ Params: { enterpriseId: string; campaignId: string; assetId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/assets/:assetId/cover',
    async (request, reply) => {
      const { enterpriseId, campaignId, assetId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:create');
      const asset = await setCampaignCoverAsset(deps.db, enterpriseId, campaignId, assetId, user.id);
      return reply.send({ asset });
    },
  );

  app.delete<{ Params: { enterpriseId: string; campaignId: string; assetId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/assets/:assetId',
    async (request, reply) => {
      const { enterpriseId, campaignId, assetId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:create');
      const deleted = await deleteCampaignAsset(deps.db, enterpriseId, campaignId, assetId, user.id);
      await deps.storage.deleteObject(deleted.objectKey).catch(() => undefined);
      return reply.send({ deletedId: deleted.deletedId });
    },
  );

  app.post<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/revisions',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:create');
      const input = parseOrThrow(submitCampaignRevisionSchema, request.body, 'campaign.revision');
      const campaign = await submitCampaignRevision(deps.db, {
        enterpriseId,
        campaignId,
        userId: user.id,
        ...input,
      });
      return reply.send({ campaign });
    },
  );

  app.get<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/guardrails',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const guardrails = await evaluateCampaignGuardrails(deps.db, enterpriseId, campaignId);
      return reply.send({
        guardrails,
        config: {
          xhsOverseasModelGuardEnabled: guardrails.xhsOverseasModelGuardEnabled,
        },
      });
    },
  );

  app.post<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/reviews',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      const { user, role, dualReviewEnabled } = await requireEnterprisePermission(
        request,
        deps,
        enterpriseId,
        'campaign:review',
      );
      const input = parseOrThrow(submitReviewVerdictSchema, request.body, 'campaign.review');
      const [[memberCountRow], [camp]] = await Promise.all([
        deps.db
          .select({ total: count() })
          .from(enterpriseMemberships)
          .where(eq(enterpriseMemberships.enterpriseId, enterpriseId)),
        deps.db
          .select({
            createdByUserId: campaigns.createdByUserId,
            assigneeUserId: campaigns.assigneeUserId,
            reviewerUserId: campaigns.reviewerUserId,
          })
          .from(campaigns)
          .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, enterpriseId))),
      ]);
      if (camp) {
        const authCheck = evaluateHumanReviewAuthority({
          callerUserId: user.id,
          callerRole: role,
          reviewerUserId: camp.reviewerUserId,
          createdByUserId: camp.createdByUserId,
          assigneeUserId: camp.assigneeUserId,
          decision: input.decision,
          dualReviewEnabled,
          formalMemberCount: Number(memberCountRow?.total ?? 0),
        });
        if (!authCheck.ok) {
          throw new DomainError(authCheck.code, authCheck.message, {
            operation: 'campaign.review.authority',
          });
        }
      }
      const result = await submitReviewVerdict(deps.db, {
        enterpriseId,
        campaignId,
        userId: user.id,
        ...input,
      });
      const approved = input.decision === 'approved';
      await deps.companyEvents?.emitInboxOrApprovalEvent({
        enterpriseId,
        eventCode: approved ? 'campaign.approved' : input.decision === 'rejected' ? 'campaign.rejected' : 'campaign.advisory',
        severity: approved ? 'info' : input.decision === 'rejected' ? 'important' : 'info',
        mood: approved ? 'celebrate' : input.decision === 'rejected' ? 'alert' : 'thinking',
        title: approved ? '推广活动已通过审校' : input.decision === 'rejected' ? '推广活动审校退回修订' : '审校已给出意见',
        summary: input.rationale?.slice(0, 120) || '请点击前往推广与渠道查看详情。',
        targetHref: `/app/c/${enterpriseId}/campaigns`,
      });
      return reply.code(201).send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/publish',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:review');
      const input = parseOrThrow(publishCampaignSchema, request.body ?? {}, 'campaign.publish');
      const result = await publishCampaignAction(deps.db, {
        enterpriseId,
        campaignId,
        userId: user.id,
        ...input,
      });
      await deps.companyEvents?.emitInboxOrApprovalEvent({
        enterpriseId,
        eventCode: 'campaign.published',
        severity: 'important',
        mood: 'celebrate',
        title: '推广活动已外发',
        summary: '推广内容已进入外发/落地页阶段，点击查看效果追踪。',
        targetHref: `/app/c/${enterpriseId}/campaigns`,
      });
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/backfill',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:create');
      const input = parseOrThrow(backfillCampaignSchema, request.body, 'campaign.backfill');
      const result = await backfillManualAction(deps.db, {
        enterpriseId,
        campaignId,
        userId: user.id,
        ...input,
      });
      return reply.send(result);
    },
  );

  // REQ-069: General publish-URL backfill for any non-archived campaign status (draft/in_review/approved/published).
  app.post<{ Params: { enterpriseId: string; campaignId: string } }>(
    '/api/enterprises/:enterpriseId/campaigns/:campaignId/publish-url',
    async (request, reply) => {
      const { enterpriseId, campaignId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:create');
      const publishUrlSchema = z.object({
        publishedUrl: z.string().trim().min(1, '请填写已发布作品链接'),
        externalPostId: z.string().trim().max(120).optional(),
        actualSpendUnits: z.number().int().min(0).max(1_000_000).optional(),
        notes: z.string().trim().max(500).optional(),
      });
      const input = parseOrThrow(publishUrlSchema, request.body, 'campaign.publish_url');
      const result = await backfillCampaignPublishUrl(deps.db, {
        enterpriseId,
        campaignId,
        userId: user.id,
        ...input,
      });
      await evaluateOperatingHubWatches(deps.db, {
        enterpriseId,
        trigger: 'publish_url',
      }).catch(() => undefined);
      return reply.send(result);
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/tasks',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const tasks = await listEnterpriseTasks(deps.db, enterpriseId);
      return reply.send({ tasks });
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/ledger',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const entries = await listEnterpriseLedger(deps.db, enterpriseId);
      return reply.send({ entries });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/ledger/entries',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const input = parseOrThrow(postLedgerEntrySchema, request.body, 'ledger.post');
      const entry = await postOriginalLedgerEntry(deps.db, {
        enterpriseId,
        userId: user.id,
        ...input,
      });
      return reply.code(201).send({ entry });
    },
  );

  app.post<{ Params: { enterpriseId: string; entryId: string } }>(
    '/api/enterprises/:enterpriseId/ledger/entries/:entryId/reverse',
    async (request, reply) => {
      const { enterpriseId, entryId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const input = parseOrThrow(reverseLedgerEntrySchema, request.body, 'ledger.reverse');
      const entry = await reverseLedgerEntry(deps.db, {
        enterpriseId,
        userId: user.id,
        entryId,
        ...input,
      });
      return reply.code(201).send({ entry });
    },
  );

  app.post<{ Params: { enterpriseId: string; entryId: string } }>(
    '/api/enterprises/:enterpriseId/ledger/entries/:entryId/adjust',
    async (request, reply) => {
      const { enterpriseId, entryId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'admin');
      const input = parseOrThrow(adjustLedgerEntrySchema, request.body, 'ledger.adjust');
      const entry = await adjustLedgerLateReceipt(deps.db, {
        enterpriseId,
        userId: user.id,
        entryId,
        ...input,
      });
      return reply.code(201).send({ entry });
    },
  );
}
