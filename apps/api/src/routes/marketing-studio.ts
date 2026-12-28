import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  applyProductPresetSchema,
  brandAssetUrlIngestSchema,
  DomainError,
  extractProductProfileDraftSchema,
  generateMarketingIdeasSchema,
  postWeeklyReportCardSchema,
  updateBrandScreenshotSchema,
  upsertProductProfileSchema,
  type BrandAssetKind,
} from '@dofwd-company/contracts';
import { evidenceFiles, type AppDatabase } from '@dofwd-company/db';
import {
  applyAirumoPreset,
  deleteBrandVisualAsset,
  getBrandVisualAssetForEnterprise,
  getCohortReminderStatus,
  getCohortReviewReport,
  getMarketingAnalytics,
  getProductProfile,
  postWeeklyCohortReportCard,
  resolveDownloadableEvidenceFile,
  saveBrandLogoAsset,
  saveBrandScreenshotAsset,
  updateBrandScreenshotAsset,
  upsertProductProfile,
} from '@dofwd-company/governance';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  requireEnterpriseAnyPermission,
  requireEnterpriseMember,
  requireEnterprisePermission,
} from '../plugins/auth.js';
import type { ChatEventBus } from '../services/chat-events.js';
import type { CompanyEventEmitter } from '../services/company-event-emitter.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import type { RedisService } from '../services/redis.js';
import type { StorageService } from '../services/s3.js';
import {
  extractProductProfileDraft,
  generateMarketingIdeas,
  generateMarketingReviewInsights,
} from '../services/marketing-ai.js';
import { fetchSafePublicImage, SAFE_IMAGE_MAX_BYTES } from '../services/safe-image-fetch.js';
import { detectRasterMime, parseMultipartFormData } from '../services/visual-assets-helper.js';
import { parseOrThrow } from '../utils/validate.js';

function parseBrandKind(raw: string | undefined): BrandAssetKind {
  if (raw === 'logo' || raw === 'logo_dark' || raw === 'screenshot') {
    return raw;
  }
  throw new DomainError('VALIDATION_ERROR', 'kind 仅支持 logo、logo_dark 或 screenshot', {
    operation: 'product_profile.brand_asset.upload',
    field: 'kind',
  });
}

function parseSceneTagsField(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((v) => String(v).trim()).filter(Boolean).slice(0, 8);
      }
    } catch {
      // Fall back to comma splitting below
    }
  }
  return trimmed
    .split(/[,，、;；]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8);
}

function sanitizeAssetFilename(raw: string, ext: string): string {
  const base = path.posix.basename(raw.replace(/\\/g, '/')).replace(/\.[a-z0-9]{1,8}$/i, '');
  const cleaned = base.replace(/[^a-zA-Z0-9_\u4e00-\u9fa5.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  return `${cleaned || 'brand-asset'}.${ext}`;
}

function decodeHeaderValue(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return '';
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function registerMarketingStudioRoutes(
  app: FastifyInstance,
  deps: {
    db: AppDatabase;
    redis: RedisService;
    gateway: ModelGatewayClient;
    storage?: StorageService;
    chatEvents?: ChatEventBus;
    companyEvents?: CompanyEventEmitter;
  },
): void {
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/product-profile',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const profile = await getProductProfile(deps.db, enterpriseId);
      return reply.send({ profile });
    },
  );

  app.put<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/product-profile',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
      const input = parseOrThrow(upsertProductProfileSchema, request.body, 'product_profile.upsert');
      const profile = await upsertProductProfile(deps.db, {
        enterpriseId,
        userId: user.id,
        profile: input,
      });
      await deps.companyEvents?.emitProductOrEvidenceChange({
        enterpriseId,
        action: 'profile_updated',
        title: '产品档案已更新',
        summary: profile.productName || 'L1 产品定位资料已保存',
      });
      return reply.send({ profile });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/product-profile/preset',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
      parseOrThrow(applyProductPresetSchema, request.body, 'product_profile.preset');
      const result = await applyAirumoPreset(deps.db, enterpriseId, user.id);
      return reply.send(result);
    },
  );

  // Scoped plugin enables multipart/form-data parsing without modifying global server plugins.
  app.register(async (scoped) => {
    scoped.addContentTypeParser(
      'multipart/form-data',
      { parseAs: 'buffer', bodyLimit: SAFE_IMAGE_MAX_BYTES + 1024 * 1024 },
      (_request, body, done) => done(null, body),
    );

    scoped.post<{ Params: { enterpriseId: string } }>(
      '/api/enterprises/:enterpriseId/product-profile/brand-assets',
      async (request, reply) => {
        const { enterpriseId } = request.params;
        const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
        if (!deps.storage) {
          throw new DomainError('RETRYABLE_INFRA_ERROR', '对象存储未就绪，暂无法保存品牌资产', {
            operation: 'product_profile.brand_asset.upload',
          });
        }

        const contentType = String(request.headers['content-type'] ?? '').toLowerCase();
        let kind: BrandAssetKind;
        let buffer: Buffer;
        let mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
        let ext: string;
        let filename: string;
        let title = '';
        let caption = '';
        let sceneTags: string[] = [];
        let sourceUrl: string | undefined;
        let sourceEvidenceId: string | undefined;

        if (contentType.includes('multipart/form-data')) {
          if (!Buffer.isBuffer(request.body)) {
            throw new DomainError('VALIDATION_ERROR', '请上传有效的 multipart/form-data 图片文件', {
              operation: 'product_profile.brand_asset.upload',
            });
          }
          const form = parseMultipartFormData(
            request.headers['content-type'],
            request.body,
            SAFE_IMAGE_MAX_BYTES,
          );
          kind = parseBrandKind(form.fields.kind);
          const file = form.files.find((f) => f.fieldName === 'file') ?? form.files[0];
          if (!file || file.buffer.length === 0) {
            throw new DomainError('VALIDATION_ERROR', '请选择要上传的 PNG / JPG / WebP 图片', {
              operation: 'product_profile.brand_asset.upload',
              field: 'file',
            });
          }
          const detected = detectRasterMime(file.buffer);
          buffer = file.buffer;
          mimeType = detected.mimeType;
          ext = detected.ext;
          filename = sanitizeAssetFilename(file.filename, ext);
          title = (form.fields.title ?? '').trim().slice(0, 80);
          caption = (form.fields.caption ?? '').trim().slice(0, 240);
          sceneTags = parseSceneTagsField(form.fields.sceneTags);
        } else if (contentType.includes('application/octet-stream')) {
          if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
            throw new DomainError('VALIDATION_ERROR', '请上传有效的 PNG / JPG / WebP 图片', {
              operation: 'product_profile.brand_asset.upload',
            });
          }
          if (request.body.length > SAFE_IMAGE_MAX_BYTES) {
            throw new DomainError('VALIDATION_ERROR', '上传图片体积超过 12MB 上限', {
              operation: 'product_profile.brand_asset.upload',
            });
          }
          kind = parseBrandKind(decodeHeaderValue(request.headers['x-brand-kind']));
          const detected = detectRasterMime(request.body);
          buffer = request.body;
          mimeType = detected.mimeType;
          ext = detected.ext;
          filename = sanitizeAssetFilename(
            decodeHeaderValue(request.headers['x-file-name']) || 'brand-asset',
            ext,
          );
          title = decodeHeaderValue(request.headers['x-brand-title']).trim().slice(0, 80);
          caption = decodeHeaderValue(request.headers['x-brand-caption']).trim().slice(0, 240);
          sceneTags = parseSceneTagsField(decodeHeaderValue(request.headers['x-brand-scene-tags']));
        } else {
          const input = parseOrThrow(
            brandAssetUrlIngestSchema,
            request.body,
            'product_profile.brand_asset.ingest',
          );
          kind = input.kind;
          title = (input.title ?? '').trim();
          caption = (input.caption ?? '').trim();
          sceneTags = input.sceneTags ?? [];

          if (input.imageUrl) {
            const fetched = await fetchSafePublicImage(input.imageUrl);
            buffer = fetched.buffer;
            mimeType = fetched.mimeType;
            ext = fetched.ext;
            filename = sanitizeAssetFilename(fetched.filename, ext);
            sourceUrl = fetched.finalUrl;
          } else if (input.evidenceFileId) {
            const evFile = await resolveDownloadableEvidenceFile(
              deps.db,
              enterpriseId,
              input.evidenceFileId,
            );
            const [evRow] = await deps.db
              .select({ evidenceItemId: evidenceFiles.evidenceItemId })
              .from(evidenceFiles)
              .where(
                and(
                  eq(evidenceFiles.id, evFile.id),
                  eq(evidenceFiles.enterpriseId, enterpriseId),
                ),
              );
            const { buffer: evBytes } = await deps.storage.getObjectBuffer(evFile.objectKey);
            if (evBytes.length === 0 || evBytes.length > SAFE_IMAGE_MAX_BYTES) {
              throw new DomainError('VALIDATION_ERROR', '引用证据图片体积须在 12MB 以内', {
                operation: 'product_profile.brand_asset.evidence',
              });
            }
            const detected = detectRasterMime(evBytes);
            buffer = evBytes;
            mimeType = detected.mimeType;
            ext = detected.ext;
            filename = sanitizeAssetFilename(evFile.filename, ext);
            sourceEvidenceId = evRow?.evidenceItemId ?? evFile.id;
            if (!title) {
              title = evFile.filename.replace(/\.[a-z0-9]{1,8}$/i, '').slice(0, 80);
            }
          } else {
            throw new DomainError('VALIDATION_ERROR', '请提供 imageUrl 或 evidenceFileId', {
              operation: 'product_profile.brand_asset.ingest',
            });
          }
        }

        const assetId = randomUUID();
        const sha256 = createHash('sha256').update(buffer).digest('hex');
        const brandPrefix = `enterprises/${enterpriseId}/brand-assets/`;
        const objectKey = `${brandPrefix}${assetId}.${ext}`;
        await deps.storage.putObject({
          key: objectKey,
          body: buffer,
          contentType: mimeType,
          sha256,
        });

        try {
          if (kind === 'logo' || kind === 'logo_dark') {
            const saved = await saveBrandLogoAsset(deps.db, {
              enterpriseId,
              userId: user.id,
              variant: kind,
              asset: {
                id: assetId,
                objectKey,
                filename,
                mimeType,
                sizeBytes: buffer.length,
                ...(sourceUrl ? { sourceUrl } : {}),
              },
            });
            if (saved.replacedObjectKey && saved.replacedObjectKey.startsWith(brandPrefix)) {
              await deps.storage.deleteObject(saved.replacedObjectKey).catch(() => undefined);
            }
            return reply.code(201).send({ asset: saved.asset, profile: saved.profile });
          }

          const saved = await saveBrandScreenshotAsset(deps.db, {
            enterpriseId,
            userId: user.id,
            asset: {
              id: assetId,
              title: title || filename.replace(/\.[a-z0-9]{1,8}$/i, '').slice(0, 80) || '产品截图',
              caption,
              sceneTags,
              objectKey,
              filename,
              mimeType,
              sizeBytes: buffer.length,
              ...(sourceUrl ? { sourceUrl } : {}),
              ...(sourceEvidenceId ? { sourceEvidenceId } : {}),
            },
          });
          return reply.code(201).send({ asset: saved.asset, profile: saved.profile });
        } catch (err) {
          await deps.storage.deleteObject(objectKey).catch(() => undefined);
          throw err;
        }
      },
    );
  });

  app.get<{ Params: { enterpriseId: string; assetId: string } }>(
    '/api/enterprises/:enterpriseId/product-profile/brand-assets/:assetId',
    async (request, reply) => {
      const { enterpriseId, assetId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      if (!deps.storage) {
        throw new DomainError('RETRYABLE_INFRA_ERROR', '对象存储未就绪', {
          operation: 'product_profile.brand_asset.get',
        });
      }
      const asset = await getBrandVisualAssetForEnterprise(deps.db, enterpriseId, assetId);
      const { buffer } = await deps.storage.getObjectBuffer(asset.objectKey);
      return reply
        .header('content-type', asset.mimeType)
        .header('cache-control', 'private, max-age=300')
        .header('x-content-type-options', 'nosniff')
        .header('content-length', String(buffer.length))
        .send(buffer);
    },
  );

  app.patch<{ Params: { enterpriseId: string; assetId: string } }>(
    '/api/enterprises/:enterpriseId/product-profile/brand-assets/:assetId',
    async (request, reply) => {
      const { enterpriseId, assetId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
      const input = parseOrThrow(
        updateBrandScreenshotSchema,
        request.body,
        'product_profile.brand_asset.update',
      );
      const result = await updateBrandScreenshotAsset(deps.db, {
        enterpriseId,
        userId: user.id,
        assetId,
        title: input.title,
        caption: input.caption,
        sceneTags: input.sceneTags,
      });
      return reply.send(result);
    },
  );

  app.delete<{ Params: { enterpriseId: string; assetId: string } }>(
    '/api/enterprises/:enterpriseId/product-profile/brand-assets/:assetId',
    async (request, reply) => {
      const { enterpriseId, assetId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
      const { deleted, profile } = await deleteBrandVisualAsset(deps.db, {
        enterpriseId,
        userId: user.id,
        assetId,
      });
      const brandPrefix = `enterprises/${enterpriseId}/brand-assets/`;
      if (deps.storage && deleted.objectKey.startsWith(brandPrefix)) {
        await deps.storage.deleteObject(deleted.objectKey).catch(() => undefined);
      }
      return reply.send({ deletedId: deleted.id, profile });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/product-profile/extract-draft',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');
      const input = parseOrThrow(
        extractProductProfileDraftSchema,
        request.body,
        'product_profile.extract_draft',
      );
      const result = await extractProductProfileDraft(
        { db: deps.db, gateway: deps.gateway },
        {
          enterpriseId,
          userId: user.id,
          sourceMode: input.sourceMode,
          sourceText: input.sourceText,
          sourceUrl: input.sourceUrl,
        },
      );
      return reply.send(result);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/marketing/ideas',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'campaign:create');
      const input = parseOrThrow(generateMarketingIdeasSchema, request.body ?? {}, 'marketing.ideas');
      const result = await generateMarketingIdeas({
        db: deps.db,
        gateway: deps.gateway,
        storage: deps.storage,
        enterpriseId,
        userId: user.id,
        count: input.count,
        focusGoal: input.focusGoal,
        channels: input.channels,
        selectedSkillKeys: input.selectedSkillKeys,
      });
      return reply.send(result);
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/marketing/analytics',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterprisePermission(request, deps, enterpriseId, 'analytics:view');
      const analytics = await getMarketingAnalytics(deps.db, enterpriseId);
      return reply.send(analytics);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/marketing/review-insights',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'analytics:view');
      const insights = await generateMarketingReviewInsights({
        db: deps.db,
        gateway: deps.gateway,
        storage: deps.storage,
        enterpriseId,
        userId: user.id,
      });
      return reply.send(insights);
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/analytics/cohort-review',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterprisePermission(request, deps, enterpriseId, 'analytics:view');
      const report = await getCohortReviewReport(deps.db, enterpriseId);
      return reply.send(report);
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/analytics/cohort-reminder',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseAnyPermission(request, deps, enterpriseId, [
        'analytics:view',
        'channels:view',
      ]);
      const reminder = await getCohortReminderStatus(deps.db, enterpriseId);
      return reply.send(reminder);
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/analytics/weekly-report-card',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'analytics:view');
      const input = parseOrThrow(
        postWeeklyReportCardSchema,
        request.body ?? {},
        'analytics.weekly_report_card',
      );
      const result = await postWeeklyCohortReportCard(deps.db, {
        enterpriseId,
        userId: user.id,
        focusDay: input.focusDay,
        note: input.note,
      });
      await deps.chatEvents?.publish(enterpriseId, 'message.created', {
        roomId: result.roomId,
        message: result.message,
      });
      await deps.companyEvents?.emit({
        enterpriseId,
        category: 'channel_metrics',
        eventCode: 'channel.weekly_cohort_report',
        severity: 'important',
        mood: 'celebrate',
        title: '周度同龄复盘已生成',
        summary: input.note || '已整理最新一周渠道同龄对比复盘报告',
        targetHref: `/app/c/${enterpriseId}/analytics`,
      });
      return reply.code(201).send(result);
    },
  );
}
