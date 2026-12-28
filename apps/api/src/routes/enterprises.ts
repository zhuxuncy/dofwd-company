import { createHash, randomUUID } from 'node:crypto';
import {
  createEnterpriseSchema,
  deleteEnterpriseSchema,
  DomainError,
  resolveEffectivePermissions,
  updateEnterpriseSchema,
} from '@dofwd-company/contracts';
import {
  campaigns,
  controlStops,
  enterpriseMemberships,
  enterprises,
  projects,
  roleBindings,
  type AppDatabase,
} from '@dofwd-company/db';
import {
  activateRecommendedDrafts,
  appendAuditLog,
  applyAirumoPreset,
  deleteEnterpriseByOwner,
  ensureDefaultCompanyRooms,
  initializeEnterpriseWithTemplate,
  updateEnterpriseInfo,
} from '@dofwd-company/governance';
import { and, count, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { requireEnterpriseMember, requireEnterprisePermission, requireUser } from '../plugins/auth.js';
import type { RedisService } from '../services/redis.js';
import type { StorageService } from '../services/s3.js';
import { parseOrThrow } from '../utils/validate.js';

const MAX_LOGO_BYTES = 2 * 1024 * 1024;

function detectRasterLogo(buffer: Buffer): { mimeType: string; ext: string } {
  if (buffer.length === 0 || buffer.length > MAX_LOGO_BYTES) {
    throw new DomainError('VALIDATION_ERROR', 'Logo 图片大小需在 1B – 2MB 之间', {
      operation: 'enterprise.logo.upload',
    });
  }
  // Check actual file magic bytes so renamed SVG/HTML/script files can never be stored or served.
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
  throw new DomainError('VALIDATION_ERROR', '仅支持上传 PNG、JPG 或 WebP 格式的图片（最大 2MB）', {
    operation: 'enterprise.logo.upload',
  });
}

function buildLogoUrl(
  enterpriseId: string,
  logoObjectKey: string | null,
  logoUpdatedAt: Date | null,
): string | null {
  if (!logoObjectKey) return null;
  const version = logoUpdatedAt ? logoUpdatedAt.getTime() : 1;
  return `/api/enterprises/${enterpriseId}/logo?v=${version}`;
}

async function cleanupEnterpriseObjects(
  storage: StorageService,
  enterpriseId: string,
): Promise<void> {
  const prefix = `enterprises/${enterpriseId}/`;
  const attempted = new Set<string>();
  // Cap iterations so a stubborn storage failure never turns best-effort cleanup into an infinite loop.
  for (let round = 0; round < 50; round += 1) {
    const keys = await storage.listObjectKeys(prefix, 1000).catch(() => []);
    const pending = keys.filter((key) => !attempted.has(key));
    if (pending.length === 0) break;
    for (const key of pending) {
      attempted.add(key);
      await storage.deleteObject(key).catch(() => undefined);
    }
    if (keys.length < 1000) break;
  }
}

export function registerEnterpriseRoutes(
  app: FastifyInstance,
  deps: {
    db: AppDatabase;
    redis: RedisService;
    storage: StorageService;
    dshManager?: { stop(enterpriseId: string): Promise<void> };
  },
): void {
  app.get('/api/enterprises', async (request, reply) => {
    const user = await requireUser(request, deps);
    const rows = await deps.db
      .select({
        id: enterprises.id,
        slug: enterprises.slug,
        name: enterprises.name,
        template: enterprises.template,
        status: enterprises.status,
        role: enterpriseMemberships.role,
        permissionsJson: enterpriseMemberships.permissionsJson,
        dualReviewEnabled: enterprises.dualReviewEnabled,
        xhsOverseasModelGuardEnabled: enterprises.xhsOverseasModelGuardEnabled,
        defaultHandoffJson: enterprises.defaultHandoffJson,
        createdAt: enterprises.createdAt,
        logoObjectKey: enterprises.logoObjectKey,
        logoUpdatedAt: enterprises.logoUpdatedAt,
      })
      .from(enterpriseMemberships)
      .innerJoin(enterprises, eq(enterpriseMemberships.enterpriseId, enterprises.id))
      .where(eq(enterpriseMemberships.userId, user.id))
      .orderBy(desc(enterprises.createdAt));

    if (rows.length === 0) {
      return reply.send({ enterprises: [] });
    }

    const enterpriseIds = rows.map((row) => row.id);
    const [projectRows, campaignRows, leadRows, draftRows, stopRows, memberRows] = await Promise.all([
      deps.db
        .select({ enterpriseId: projects.enterpriseId, total: count() })
        .from(projects)
        .where(and(inArray(projects.enterpriseId, enterpriseIds), eq(projects.active, true)))
        .groupBy(projects.enterpriseId),
      deps.db
        .select({ enterpriseId: campaigns.enterpriseId, total: count() })
        .from(campaigns)
        .where(and(inArray(campaigns.enterpriseId, enterpriseIds), isNull(campaigns.archivedAt)))
        .groupBy(campaigns.enterpriseId),
      deps.db
        .select({ enterpriseId: roleBindings.enterpriseId, total: count() })
        .from(roleBindings)
        .where(
          and(
            inArray(roleBindings.enterpriseId, enterpriseIds),
            eq(roleBindings.status, 'active'),
            eq(roleBindings.relation, 'lead'),
          ),
        )
        .groupBy(roleBindings.enterpriseId),
      deps.db
        .select({ enterpriseId: roleBindings.enterpriseId, total: count() })
        .from(roleBindings)
        .where(and(inArray(roleBindings.enterpriseId, enterpriseIds), eq(roleBindings.status, 'draft')))
        .groupBy(roleBindings.enterpriseId),
      deps.db
        .select({ enterpriseId: controlStops.enterpriseId, total: count() })
        .from(controlStops)
        .where(and(inArray(controlStops.enterpriseId, enterpriseIds), eq(controlStops.active, true)))
        .groupBy(controlStops.enterpriseId),
      deps.db
        .select({ enterpriseId: enterpriseMemberships.enterpriseId, total: count() })
        .from(enterpriseMemberships)
        .where(inArray(enterpriseMemberships.enterpriseId, enterpriseIds))
        .groupBy(enterpriseMemberships.enterpriseId),
    ]);

    const toMap = (items: Array<{ enterpriseId: string; total: number | string }>) =>
      new Map(items.map((item) => [item.enterpriseId, Number(item.total)]));

    const projectMap = toMap(projectRows);
    const campaignMap = toMap(campaignRows);
    const leadMap = toMap(leadRows);
    const draftMap = toMap(draftRows);
    const stopMap = toMap(stopRows);
    const memberMap = toMap(memberRows);

    return reply.send({
      enterprises: rows.map(({ logoObjectKey, logoUpdatedAt, permissionsJson, defaultHandoffJson, ...row }) => ({
        ...row,
        defaultHandoff: defaultHandoffJson ?? null,
        permissions: resolveEffectivePermissions(row.role, permissionsJson),
        logoUrl: buildLogoUrl(row.id, logoObjectKey, logoUpdatedAt),
        stats: {
          projectCount: projectMap.get(row.id) ?? 0,
          campaignCount: campaignMap.get(row.id) ?? 0,
          activeLeadCount: leadMap.get(row.id) ?? 0,
          pendingDraftCount: draftMap.get(row.id) ?? 0,
          activeStopCount: stopMap.get(row.id) ?? 0,
          humanMemberCount: memberMap.get(row.id) ?? 1,
          aiStaffCount: 5,
        },
      })),
    });
  });

  app.post('/api/enterprises', async (request, reply) => {
    const user = await requireUser(request, deps);
    const input = parseOrThrow(createEnterpriseSchema, request.body, 'enterprise.create');
    const enterprise = await initializeEnterpriseWithTemplate(deps.db, {
      name: input.name,
      slug: input.slug,
      template: input.template,
      creatorUserId: user.id,
      creatorDisplayName: user.displayName,
    });
    if (input.autoActivateTeam) {
      await activateRecommendedDrafts(deps.db, enterprise.id, user.id, {
        summary: '创办时自动启用标准九岗团队',
        onCommitted: (payload) => deps.redis.publishControlChange(payload),
      });
    }
    if (input.productPreset === 'airumo') {
      await applyAirumoPreset(deps.db, enterprise.id, user.id);
    }
    await ensureDefaultCompanyRooms(deps.db, enterprise.id, user.id);
    return reply.code(201).send({ enterprise: { ...enterprise, logoUrl: null } });
  });

  app.patch<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const ctx = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      if (ctx.role !== 'owner' && !ctx.permissions.includes('members:manage')) {
        throw new DomainError('FORBIDDEN', '当前账号缺少「管理成员 / 企业设置」权限，请联系负责人调整', {
          operation: 'enterprise.update',
          field: 'members:manage',
        });
      }
      const input = parseOrThrow(updateEnterpriseSchema, request.body, 'enterprise.update');
      const enterprise = await updateEnterpriseInfo(deps.db, {
        enterpriseId,
        userId: ctx.user.id,
        name: input.name,
        description: input.description,
      });
      return reply.send({
        enterprise: {
          ...enterprise,
          defaultHandoff: enterprise.defaultHandoffJson ?? null,
          logoUrl: buildLogoUrl(enterprise.id, enterprise.logoObjectKey, enterprise.logoUpdatedAt),
        },
      });
    },
  );

  app.delete<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterpriseMember(request, deps, enterpriseId, 'owner');
      const input = parseOrThrow(deleteEnterpriseSchema, request.body, 'enterprise.delete');
      // Delete DB row first so wrong confirmName or failed checks never stop a live container or wipe S3.
      const result = await deleteEnterpriseByOwner(deps.db, {
        enterpriseId,
        userId: user.id,
        confirmName: input.confirmName,
      });
      if (deps.dshManager) {
        await deps.dshManager.stop(enterpriseId).catch(() => undefined);
      }
      await cleanupEnterpriseObjects(deps.storage, enterpriseId);
      return reply.send({ deletedId: result.deletedId });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/logo',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');

      if (!Buffer.isBuffer(request.body)) {
        throw new DomainError('VALIDATION_ERROR', '请使用 application/octet-stream 上传图片内容', {
          operation: 'enterprise.logo.upload',
        });
      }

      const { mimeType, ext } = detectRasterLogo(request.body);
      const [existing] = await deps.db
        .select({ logoObjectKey: enterprises.logoObjectKey })
        .from(enterprises)
        .where(eq(enterprises.id, enterpriseId));
      const oldObjectKey = existing?.logoObjectKey ?? null;

      const sha256 = createHash('sha256').update(request.body).digest('hex');
      const objectKey = `enterprises/${enterpriseId}/brand/logo-${randomUUID()}.${ext}`;
      const updatedAt = new Date();

      await deps.storage.putObject({
        key: objectKey,
        body: request.body,
        contentType: mimeType,
        sha256,
      });

      try {
        await deps.db.transaction(async (tx) => {
          await tx
            .update(enterprises)
            .set({ logoObjectKey: objectKey, logoMimeType: mimeType, logoUpdatedAt: updatedAt })
            .where(eq(enterprises.id, enterpriseId));
          await appendAuditLog(tx, {
            enterpriseId,
            scope: 'enterprise',
            actorType: 'user',
            actorId: user.id,
            action: 'enterprise.logo_updated',
            targetType: 'enterprise',
            targetId: enterpriseId,
            outcome: 'allowed',
            metadata: { mimeType, sizeBytes: request.body instanceof Buffer ? request.body.length : 0 },
          });
        });
      } catch (error) {
        await deps.storage.deleteObject(objectKey).catch(() => undefined);
        throw error;
      }

      if (oldObjectKey && oldObjectKey !== objectKey) {
        await deps.storage.deleteObject(oldObjectKey).catch(() => undefined);
      }

      return reply.send({ logoUrl: buildLogoUrl(enterpriseId, objectKey, updatedAt) });
    },
  );

  app.delete<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/logo',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'product:edit');

      const [existing] = await deps.db
        .select({ logoObjectKey: enterprises.logoObjectKey })
        .from(enterprises)
        .where(eq(enterprises.id, enterpriseId));
      const oldObjectKey = existing?.logoObjectKey ?? null;

      await deps.db.transaction(async (tx) => {
        await tx
          .update(enterprises)
          .set({ logoObjectKey: null, logoMimeType: null, logoUpdatedAt: null })
          .where(eq(enterprises.id, enterpriseId));
        await appendAuditLog(tx, {
          enterpriseId,
          scope: 'enterprise',
          actorType: 'user',
          actorId: user.id,
          action: 'enterprise.logo_reset',
          targetType: 'enterprise',
          targetId: enterpriseId,
          outcome: 'allowed',
        });
      });

      if (oldObjectKey) {
        await deps.storage.deleteObject(oldObjectKey).catch(() => undefined);
      }

      return reply.send({ logoUrl: null });
    },
  );

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/logo',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');

      const [row] = await deps.db
        .select({ logoObjectKey: enterprises.logoObjectKey, logoMimeType: enterprises.logoMimeType })
        .from(enterprises)
        .where(eq(enterprises.id, enterpriseId));
      if (!row?.logoObjectKey) {
        throw new DomainError('NOT_FOUND', '当前 AI 公司未设置自定义 Logo', {
          operation: 'enterprise.logo.read',
        });
      }

      const { buffer } = await deps.storage.getObjectBuffer(row.logoObjectKey);
      return reply
        .header('content-type', row.logoMimeType || 'image/png')
        .header('x-content-type-options', 'nosniff')
        .header('cache-control', 'private, max-age=3600')
        .send(buffer);
    },
  );
}
