import {
  DomainError,
  adminAuditQuerySchema,
  adminCreateAdminSchema,
  adminCreateUserSchema,
  adminListQuerySchema,
  adminUpdateAdminStatusSchema,
  adminUpdateEnterpriseStatusSchema,
  adminUpdateUserStatusSchema,
  buildPaginationMeta,
} from '@dofwd-company/contracts';
import {
  adminUsers,
  auditLogs,
  controlStops,
  enterpriseControlState,
  enterpriseMemberships,
  enterprises,
  projects,
  roleBindings,
  users,
  type AppDatabase,
  type DbHandle,
} from '@dofwd-company/db';
import { appendAuditLog, getControlSnapshot } from '@dofwd-company/governance';
import { and, count, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { requireAdmin } from '../plugins/auth.js';
import { hashPassword } from '../services/password.js';
import type { RedisService } from '../services/redis.js';
import type { StorageService } from '../services/s3.js';
import { parseOrThrow } from '../utils/validate.js';
import { probeModelGateway, runHealthCheck } from './health.js';

export interface AdminRuntimeMeta {
  apiPort: number;
  gatewayPort: number;
  s3Bucket: string;
}

export function registerAdminRoutes(
  app: FastifyInstance,
  deps: {
    db: AppDatabase;
    dbHandle: DbHandle;
    redis: RedisService;
    storage: StorageService;
    runtimeMeta: AdminRuntimeMeta;
  },
): void {
  const { db } = deps;

  app.get('/api/admin/overview', async (request, reply) => {
    await requireAdmin(request, deps);
    const [
      baseHealth,
      modelGateway,
      enterpriseStats,
      userStats,
      adminStats,
      stopStats,
      auditTotalRow,
      recentEnterprises,
      recentAudits,
    ] = await Promise.all([
      runHealthCheck(deps),
      probeModelGateway(deps.runtimeMeta.gatewayPort),
      db
        .select({
          total: count(),
          active: sql<number>`count(*) filter (where ${enterprises.status} = 'active')::int`,
          suspended: sql<number>`count(*) filter (where ${enterprises.status} = 'suspended')::int`,
        })
        .from(enterprises),
      db
        .select({
          total: count(),
          active: sql<number>`count(*) filter (where ${users.status} = 'active')::int`,
          disabled: sql<number>`count(*) filter (where ${users.status} = 'disabled')::int`,
        })
        .from(users),
      db
        .select({
          total: count(),
          active: sql<number>`count(*) filter (where ${adminUsers.status} = 'active')::int`,
        })
        .from(adminUsers),
      db
        .select({
          active: sql<number>`count(*) filter (where ${controlStops.active} = true)::int`,
        })
        .from(controlStops),
      db.select({ total: count() }).from(auditLogs),
      db
        .select({
          id: enterprises.id,
          name: enterprises.name,
          slug: enterprises.slug,
          template: enterprises.template,
          status: enterprises.status,
          createdAt: enterprises.createdAt,
        })
        .from(enterprises)
        .orderBy(desc(enterprises.createdAt))
        .limit(6),
      db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(10),
    ]);

    return reply.send({
      health: {
        ...baseHealth,
        components: { ...baseHealth.components, modelGateway },
      },
      stats: {
        enterprises: enterpriseStats[0] ?? { total: 0, active: 0, suspended: 0 },
        users: userStats[0] ?? { total: 0, active: 0, disabled: 0 },
        admins: adminStats[0] ?? { total: 0, active: 0 },
        activeStops: stopStats[0]?.active ?? 0,
        auditTotal: Number(auditTotalRow[0]?.total ?? 0),
      },
      recentEnterprises,
      recentAudits,
    });
  });

  app.get('/api/admin/enterprises', async (request, reply) => {
    await requireAdmin(request, deps);
    const query = parseOrThrow(adminListQuerySchema, request.query, 'admin.enterprises');
    const usePaging = query.page !== undefined || query.pageSize !== undefined;
    const conditions = [];
    if (query.status === 'active' || query.status === 'suspended') {
      conditions.push(eq(enterprises.status, query.status));
    }
    if (query.q && query.q.trim()) {
      const pattern = `%${query.q.trim()}%`;
      conditions.push(or(ilike(enterprises.name, pattern), ilike(enterprises.slug, pattern)));
    }
    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const [totalRow] = await db.select({ total: count() }).from(enterprises).where(whereClause);
    const total = Number(totalRow?.total ?? 0);
    const pageSize = usePaging ? (query.pageSize ?? 20) : Math.max(1, total);
    const pagination = buildPaginationMeta(usePaging ? (query.page ?? 1) : 1, pageSize, total);

    const baseQuery = db
      .select()
      .from(enterprises)
      .where(whereClause)
      .orderBy(desc(enterprises.createdAt));
    const entRows = usePaging
      ? await baseQuery.limit(pagination.pageSize).offset((pagination.page - 1) * pagination.pageSize)
      : await baseQuery;

    const pageIds = entRows.map((e) => e.id);
    // Batch-aggregate child counts only for the current page to avoid N+1 and full scans.
    const [memberCounts, projectCounts, controlStates, leadCounts, stopCounts] =
      pageIds.length === 0
        ? [[], [], [], [], []]
        : await Promise.all([
            db
              .select({ enterpriseId: enterpriseMemberships.enterpriseId, total: count() })
              .from(enterpriseMemberships)
              .where(inArray(enterpriseMemberships.enterpriseId, pageIds))
              .groupBy(enterpriseMemberships.enterpriseId),
            db
              .select({ enterpriseId: projects.enterpriseId, total: count() })
              .from(projects)
              .where(inArray(projects.enterpriseId, pageIds))
              .groupBy(projects.enterpriseId),
            db
              .select()
              .from(enterpriseControlState)
              .where(inArray(enterpriseControlState.enterpriseId, pageIds)),
            db
              .select({
                enterpriseId: roleBindings.enterpriseId,
                total: sql<number>`count(*) filter (where ${roleBindings.status} = 'active' and ${roleBindings.relation} = 'lead')::int`,
              })
              .from(roleBindings)
              .where(inArray(roleBindings.enterpriseId, pageIds))
              .groupBy(roleBindings.enterpriseId),
            db
              .select({
                enterpriseId: controlStops.enterpriseId,
                total: sql<number>`count(*) filter (where ${controlStops.active} = true)::int`,
              })
              .from(controlStops)
              .where(inArray(controlStops.enterpriseId, pageIds))
              .groupBy(controlStops.enterpriseId),
          ]);

    const membersMap = new Map(memberCounts.map((r) => [r.enterpriseId, Number(r.total)]));
    const projectsMap = new Map(projectCounts.map((r) => [r.enterpriseId, Number(r.total)]));
    const revMap = new Map(controlStates.map((r) => [r.enterpriseId, r.revision]));
    const leadsMap = new Map(leadCounts.map((r) => [r.enterpriseId, Number(r.total)]));
    const stopsMap = new Map(stopCounts.map((r) => [r.enterpriseId, Number(r.total)]));

    return reply.send({
      enterprises: entRows.map((ent) => ({
        id: ent.id,
        name: ent.name,
        slug: ent.slug,
        template: ent.template,
        status: ent.status,
        createdAt: ent.createdAt,
        memberCount: membersMap.get(ent.id) ?? 0,
        projectCount: projectsMap.get(ent.id) ?? 0,
        controlRevision: revMap.get(ent.id) ?? 0,
        activeLeadCount: leadsMap.get(ent.id) ?? 0,
        activeStopCount: stopsMap.get(ent.id) ?? 0,
      })),
      pagination,
    });
  });

  app.get<{ Params: { enterpriseId: string } }>('/api/admin/enterprises/:enterpriseId', async (request, reply) => {
    await requireAdmin(request, deps);
    const { enterpriseId } = request.params;
    const [enterprise] = await db.select().from(enterprises).where(eq(enterprises.id, enterpriseId));
    if (!enterprise) {
      throw new DomainError('NOT_FOUND', '企业不存在', { operation: 'admin.enterprise.detail' });
    }
    const [memberRows, snapshot] = await Promise.all([
      db
        .select({
          userId: users.id,
          email: users.email,
          displayName: users.displayName,
          role: enterpriseMemberships.role,
          userStatus: users.status,
        })
        .from(enterpriseMemberships)
        .innerJoin(users, eq(enterpriseMemberships.userId, users.id))
        .where(eq(enterpriseMemberships.enterpriseId, enterpriseId)),
      getControlSnapshot(db, enterpriseId),
    ]);

    return reply.send({
      enterprise,
      members: memberRows,
      controlRevision: snapshot.revision,
      projects: snapshot.projects,
      activeStops: snapshot.stops.filter((s) => s.active),
      dutyCoverage: snapshot.dutyCoverage,
      actorCount: snapshot.actors.length,
    });
  });

  app.patch<{ Params: { enterpriseId: string } }>(
    '/api/admin/enterprises/:enterpriseId/status',
    async (request, reply) => {
      const admin = await requireAdmin(request, deps);
      const { enterpriseId } = request.params;
      const input = parseOrThrow(adminUpdateEnterpriseStatusSchema, request.body, 'admin.enterprise.status');

      const [existing] = await db.select().from(enterprises).where(eq(enterprises.id, enterpriseId));
      if (!existing) {
        throw new DomainError('NOT_FOUND', '企业不存在', { operation: 'admin.enterprise.status' });
      }

      const [updated] = await db.transaction(async (tx) => {
        const rows = await tx
          .update(enterprises)
          .set({ status: input.status })
          .where(eq(enterprises.id, enterpriseId))
          .returning();
        await appendAuditLog(tx, {
          enterpriseId,
          scope: 'platform',
          actorType: 'admin',
          actorId: admin.id,
          action: input.status === 'suspended' ? 'enterprise.suspended' : 'enterprise.resumed',
          targetType: 'enterprise',
          targetId: enterpriseId,
          outcome: 'allowed',
          reason: input.reason,
          metadata: { previousStatus: existing.status, nextStatus: input.status },
        });
        return rows;
      });

      return reply.send({ enterprise: updated });
    },
  );

  app.get('/api/admin/users', async (request, reply) => {
    await requireAdmin(request, deps);
    const query = parseOrThrow(adminListQuerySchema, request.query, 'admin.users');
    const usePaging = query.page !== undefined || query.pageSize !== undefined;
    const conditions = [];
    if (query.status === 'active' || query.status === 'disabled') {
      conditions.push(eq(users.status, query.status));
    }
    if (query.q && query.q.trim()) {
      const pattern = `%${query.q.trim()}%`;
      conditions.push(or(ilike(users.email, pattern), ilike(users.displayName, pattern)));
    }
    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const [totalRow] = await db.select({ total: count() }).from(users).where(whereClause);
    const total = Number(totalRow?.total ?? 0);
    const pageSize = usePaging ? (query.pageSize ?? 20) : Math.max(1, total);
    const pagination = buildPaginationMeta(usePaging ? (query.page ?? 1) : 1, pageSize, total);

    const baseQuery = db
      .select({
        id: users.id,
        email: users.email,
        displayName: users.displayName,
        status: users.status,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(whereClause)
      .orderBy(desc(users.createdAt));
    const userRows = usePaging
      ? await baseQuery.limit(pagination.pageSize).offset((pagination.page - 1) * pagination.pageSize)
      : await baseQuery;

    const pageUserIds = userRows.map((u) => u.id);
    const membershipCounts =
      pageUserIds.length === 0
        ? []
        : await db
            .select({ userId: enterpriseMemberships.userId, total: count() })
            .from(enterpriseMemberships)
            .where(inArray(enterpriseMemberships.userId, pageUserIds))
            .groupBy(enterpriseMemberships.userId);
    const countsMap = new Map(membershipCounts.map((r) => [r.userId, Number(r.total)]));
    return reply.send({
      users: userRows.map((u) => ({
        ...u,
        enterpriseCount: countsMap.get(u.id) ?? 0,
      })),
      pagination,
    });
  });

  app.post('/api/admin/users', async (request, reply) => {
    const admin = await requireAdmin(request, deps);
    const input = parseOrThrow(adminCreateUserSchema, request.body, 'admin.user.create');
    const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, input.email));
    if (existing) {
      throw new DomainError('CONFLICT', '该邮箱已存在', {
        operation: 'admin.user.create',
        field: 'email',
      });
    }
    const passwordHash = hashPassword(input.password);
    const [created] = await db
      .insert(users)
      .values({ email: input.email, displayName: input.displayName, passwordHash, status: 'active' })
      .returning({
        id: users.id,
        email: users.email,
        displayName: users.displayName,
        status: users.status,
        createdAt: users.createdAt,
      });
    if (!created) {
      throw new DomainError('PERMANENT_FAILURE', '创建内部账号失败', { operation: 'admin.user.create' });
    }
    await appendAuditLog(db, {
      enterpriseId: null,
      scope: 'platform',
      actorType: 'admin',
      actorId: admin.id,
      action: 'admin.user_created',
      targetType: 'user',
      targetId: created.id,
      outcome: 'allowed',
      metadata: { email: created.email, displayName: created.displayName },
    });
    return reply.code(201).send({ user: { ...created, enterpriseCount: 0 } });
  });

  app.patch<{ Params: { userId: string } }>('/api/admin/users/:userId/status', async (request, reply) => {
    const admin = await requireAdmin(request, deps);
    const { userId } = request.params;
    const input = parseOrThrow(adminUpdateUserStatusSchema, request.body, 'admin.user.status');

    const [existing] = await db
      .select({ id: users.id, status: users.status, email: users.email })
      .from(users)
      .where(eq(users.id, userId));
    if (!existing) {
      throw new DomainError('NOT_FOUND', '用户不存在', { operation: 'admin.user.status' });
    }

    const [updated] = await db.transaction(async (tx) => {
      const rows = await tx
        .update(users)
        .set({ status: input.status })
        .where(eq(users.id, userId))
        .returning({
          id: users.id,
          email: users.email,
          displayName: users.displayName,
          status: users.status,
          createdAt: users.createdAt,
        });
      await appendAuditLog(tx, {
        enterpriseId: null,
        scope: 'platform',
        actorType: 'admin',
        actorId: admin.id,
        action: input.status === 'disabled' ? 'user.disabled' : 'user.enabled',
        targetType: 'user',
        targetId: userId,
        outcome: 'allowed',
        reason: input.reason,
        metadata: { previousStatus: existing.status, nextStatus: input.status },
      });
      return rows;
    });

    return reply.send({ user: updated });
  });

  app.get('/api/admin/admins', async (request, reply) => {
    await requireAdmin(request, deps);
    const rows = await db
      .select({
        id: adminUsers.id,
        username: adminUsers.username,
        displayName: adminUsers.displayName,
        isOwner: adminUsers.isOwner,
        status: adminUsers.status,
        createdAt: adminUsers.createdAt,
      })
      .from(adminUsers)
      .orderBy(desc(adminUsers.isOwner), desc(adminUsers.createdAt));
    return reply.send({ admins: rows });
  });

  app.post('/api/admin/admins', async (request, reply) => {
    const admin = await requireAdmin(request, deps);
    if (!admin.isOwner) {
      throw new DomainError('FORBIDDEN', '仅平台负责人可以新增管理员账号', { operation: 'admin.create' });
    }
    const input = parseOrThrow(adminCreateAdminSchema, request.body, 'admin.create');
    const [existing] = await db
      .select({ id: adminUsers.id })
      .from(adminUsers)
      .where(eq(adminUsers.username, input.username));
    if (existing) {
      throw new DomainError('CONFLICT', '该管理员账号已存在', { operation: 'admin.create', field: 'username' });
    }

    const [created] = await db.transaction(async (tx) => {
      const rows = await tx
        .insert(adminUsers)
        .values({
          username: input.username,
          displayName: input.displayName,
          passwordHash: hashPassword(input.password),
          isOwner: input.isOwner,
        })
        .returning({
          id: adminUsers.id,
          username: adminUsers.username,
          displayName: adminUsers.displayName,
          isOwner: adminUsers.isOwner,
          status: adminUsers.status,
          createdAt: adminUsers.createdAt,
        });
      await appendAuditLog(tx, {
        enterpriseId: null,
        scope: 'platform',
        actorType: 'admin',
        actorId: admin.id,
        action: 'admin.created',
        targetType: 'admin_user',
        targetId: rows[0]?.id ?? null,
        outcome: 'allowed',
        metadata: { username: input.username, isOwner: input.isOwner },
      });
      return rows;
    });

    return reply.code(201).send({ admin: created });
  });

  app.patch<{ Params: { adminId: string } }>('/api/admin/admins/:adminId/status', async (request, reply) => {
    const admin = await requireAdmin(request, deps);
    if (!admin.isOwner) {
      throw new DomainError('FORBIDDEN', '仅平台负责人可以启停管理员账号', { operation: 'admin.status' });
    }
    const { adminId } = request.params;
    const input = parseOrThrow(adminUpdateAdminStatusSchema, request.body, 'admin.status');
    if (adminId === admin.id && input.status === 'disabled') {
      throw new DomainError('CONFLICT', '不能禁用当前登录的负责人本人账号', { operation: 'admin.status' });
    }

    const [existing] = await db
      .select({ id: adminUsers.id, status: adminUsers.status, username: adminUsers.username })
      .from(adminUsers)
      .where(eq(adminUsers.id, adminId));
    if (!existing) {
      throw new DomainError('NOT_FOUND', '管理员账号不存在', { operation: 'admin.status' });
    }

    const [updated] = await db.transaction(async (tx) => {
      const rows = await tx
        .update(adminUsers)
        .set({ status: input.status })
        .where(eq(adminUsers.id, adminId))
        .returning({
          id: adminUsers.id,
          username: adminUsers.username,
          displayName: adminUsers.displayName,
          isOwner: adminUsers.isOwner,
          status: adminUsers.status,
          createdAt: adminUsers.createdAt,
        });
      await appendAuditLog(tx, {
        enterpriseId: null,
        scope: 'platform',
        actorType: 'admin',
        actorId: admin.id,
        action: input.status === 'disabled' ? 'admin.disabled' : 'admin.enabled',
        targetType: 'admin_user',
        targetId: adminId,
        outcome: 'allowed',
        reason: input.reason,
        metadata: { previousStatus: existing.status, nextStatus: input.status },
      });
      return rows;
    });

    return reply.send({ admin: updated });
  });

  app.get('/api/admin/system', async (request, reply) => {
    await requireAdmin(request, deps);
    const [baseHealth, modelGateway] = await Promise.all([
      runHealthCheck(deps),
      probeModelGateway(deps.runtimeMeta.gatewayPort),
    ]);
    return reply.send({
      health: {
        ...baseHealth,
        components: { ...baseHealth.components, modelGateway },
      },
      runtime: {
        nodeVersion: process.version,
        apiPort: deps.runtimeMeta.apiPort,
        gatewayPort: deps.runtimeMeta.gatewayPort,
        storageBucket: deps.runtimeMeta.s3Bucket,
        uptimeSeconds: Math.floor(process.uptime()),
      },
    });
  });

  app.get('/api/admin/audit', async (request, reply) => {
    await requireAdmin(request, deps);
    const query = parseOrThrow(adminAuditQuerySchema, request.query, 'admin.audit');
    const conditions = [];
    if (query.scope) conditions.push(eq(auditLogs.scope, query.scope));
    if (query.outcome) conditions.push(eq(auditLogs.outcome, query.outcome));
    if (query.action) conditions.push(ilike(auditLogs.action, `%${query.action}%`));
    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const effectivePageSize = query.pageSize ?? query.limit;
    const [totalRow] = await db.select({ total: count() }).from(auditLogs).where(whereClause);
    const total = Number(totalRow?.total ?? 0);
    const pagination = buildPaginationMeta(query.page, effectivePageSize, total);
    const rows = await db
      .select()
      .from(auditLogs)
      .where(whereClause)
      .orderBy(desc(auditLogs.createdAt))
      .limit(pagination.pageSize)
      .offset((pagination.page - 1) * pagination.pageSize);
    return reply.send({ logs: rows, pagination });
  });
}
