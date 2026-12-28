import { publicConversionSchema, publicCtaClickSchema } from '@dofwd-company/contracts';
import { enterprises, type AppDatabase } from '@dofwd-company/db';
import {
  getPublicCampaignCover,
  getPublicLandingPage,
  recordPublicConversion,
  recordPublicCtaClick,
} from '@dofwd-company/governance';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { StorageService } from '../services/s3.js';
import { parseOrThrow } from '../utils/validate.js';

export function registerPublicLandingRoutes(
  app: FastifyInstance,
  deps: { db: AppDatabase; storage: StorageService },
): void {
  app.get<{ Params: { enterpriseSlug: string } }>(
    '/api/public/p/:enterpriseSlug/logo',
    async (request, reply) => {
      const { enterpriseSlug } = request.params;
      const [ent] = await deps.db
        .select({
          status: enterprises.status,
          logoObjectKey: enterprises.logoObjectKey,
          logoMimeType: enterprises.logoMimeType,
        })
        .from(enterprises)
        .where(eq(enterprises.slug, enterpriseSlug));
      if (!ent || ent.status !== 'active' || !ent.logoObjectKey) {
        return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Logo 不存在' } });
      }
      const { buffer, contentType } = await deps.storage.getObjectBuffer(ent.logoObjectKey);
      return reply
        .header('content-type', ent.logoMimeType || contentType || 'image/png')
        .header('cache-control', 'public, max-age=300')
        .send(buffer);
    },
  );

  app.get<{ Params: { enterpriseSlug: string; campaignSlug: string } }>(
    '/api/public/p/:enterpriseSlug/:campaignSlug/cover',
    async (request, reply) => {
      const { enterpriseSlug, campaignSlug } = request.params;
      const cover = await getPublicCampaignCover(deps.db, enterpriseSlug, campaignSlug);
      const { buffer, contentType } = await deps.storage.getObjectBuffer(cover.objectKey);
      return reply
        .header('content-type', cover.mimeType || contentType || 'image/png')
        .header('cache-control', 'public, max-age=300')
        .send(buffer);
    },
  );

  app.get<{ Params: { enterpriseSlug: string; campaignSlug: string } }>(
    '/api/public/p/:enterpriseSlug/:campaignSlug',
    async (request, reply) => {
      const { enterpriseSlug, campaignSlug } = request.params;
      const data = await getPublicLandingPage(deps.db, enterpriseSlug, campaignSlug);
      return reply.send(data);
    },
  );

  app.post<{ Params: { enterpriseSlug: string; campaignSlug: string } }>(
    '/api/public/p/:enterpriseSlug/:campaignSlug/cta-click',
    async (request, reply) => {
      const { enterpriseSlug, campaignSlug } = request.params;
      const input = parseOrThrow(publicCtaClickSchema, request.body, 'public.cta_click');
      const result = await recordPublicCtaClick(deps.db, {
        enterpriseSlug,
        campaignSlug,
        ...input,
      });
      return reply.code(201).send(result);
    },
  );

  app.post<{ Params: { enterpriseSlug: string; campaignSlug: string } }>(
    '/api/public/p/:enterpriseSlug/:campaignSlug/conversions',
    async (request, reply) => {
      const { enterpriseSlug, campaignSlug } = request.params;
      const input = parseOrThrow(publicConversionSchema, request.body, 'public.conversion');
      const result = await recordPublicConversion(deps.db, {
        enterpriseSlug,
        campaignSlug,
        ...input,
      });
      return reply.code(result.deduplicated ? 200 : 201).send(result);
    },
  );
}
