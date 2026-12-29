import { createHash } from 'node:crypto';
import {
  DomainError,
  adminLoginSchema,
  loginSchema,
  registerSchema,
} from '@dofwd-company/contracts';
import { adminUsers, enterpriseInvitations, users, type AppDatabase } from '@dofwd-company/db';
import { appendAuditLog } from '@dofwd-company/governance';
import { and, eq, gt, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  ADMIN_COOKIE,
  USER_COOKIE,
  clearSessionCookie,
  resolveAdmin,
  resolveUser,
  setSessionCookie,
} from '../plugins/auth.js';
import { hashPassword, verifyPassword } from '../services/password.js';
import type { RedisService } from '../services/redis.js';
import { parseOrThrow } from '../utils/validate.js';

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: { db: AppDatabase; redis: RedisService; registrationMode?: 'open' | 'invite_only' },
): void {
  const registrationMode = deps.registrationMode ?? 'open';

  app.get('/api/auth/config', async (_request, reply) => {
    return reply.send({ registrationMode });
  });

  app.post('/api/auth/register', async (request, reply) => {
    const input = parseOrThrow(registerSchema, request.body, 'auth.register');

    if (registrationMode === 'invite_only') {
      const now = new Date();
      let invited = false;
      if (input.inviteToken) {
        const tokenHash = createHash('sha256').update(input.inviteToken).digest('hex');
        const [linkInvite] = await deps.db
          .select({ id: enterpriseInvitations.id })
          .from(enterpriseInvitations)
          .where(
            and(
              eq(enterpriseInvitations.tokenHash, tokenHash),
              eq(enterpriseInvitations.status, 'pending'),
              gt(enterpriseInvitations.expiresAt, now),
              sql`${enterpriseInvitations.usedCount} < ${enterpriseInvitations.maxUses}`,
            ),
          );
        if (linkInvite) invited = true;
      }
      if (!invited) {
        const [emailInvite] = await deps.db
          .select({ id: enterpriseInvitations.id })
          .from(enterpriseInvitations)
          .where(
            and(
              eq(enterpriseInvitations.kind, 'direct_email'),
              eq(enterpriseInvitations.targetEmail, input.email),
              eq(enterpriseInvitations.status, 'pending'),
              gt(enterpriseInvitations.expiresAt, now),
            ),
          );
        if (emailInvite) invited = true;
      }
      if (!invited) {
        throw new DomainError(
          'FORBIDDEN',
          '当前平台仅限公司内部使用，请通过管理员开号或受邀链接注册',
          { operation: 'auth.register' },
        );
      }
    }

    const [existing] = await deps.db.select({ id: users.id }).from(users).where(eq(users.email, input.email));
    if (existing) {
      throw new DomainError('CONFLICT', '该邮箱已注册，请直接登录', {
        operation: 'auth.register',
        field: 'email',
      });
    }

    const passwordHash = hashPassword(input.password);
    const [user] = await deps.db
      .insert(users)
      .values({ email: input.email, displayName: input.displayName, passwordHash })
      .returning({ id: users.id, email: users.email, displayName: users.displayName });

    if (!user) {
      throw new DomainError('PERMANENT_FAILURE', '创建账号失败', { operation: 'auth.register' });
    }

    await appendAuditLog(deps.db, {
      enterpriseId: null,
      scope: 'platform',
      actorType: 'user',
      actorId: user.id,
      action: 'user.registered',
      targetType: 'user',
      targetId: user.id,
      outcome: 'allowed',
    });

    const token = await deps.redis.createSession('user', user.id);
    setSessionCookie(reply, USER_COOKIE, token, request);
    return reply.code(201).send({ user });
  });

  app.post('/api/auth/login', async (request, reply) => {
    const input = parseOrThrow(loginSchema, request.body, 'auth.login');
    const [user] = await deps.db.select().from(users).where(eq(users.email, input.email));
    if (!user || user.status !== 'active' || !verifyPassword(input.password, user.passwordHash)) {
      throw new DomainError('UNAUTHORIZED', '邮箱或密码错误', { operation: 'auth.login' });
    }

    const token = await deps.redis.createSession('user', user.id);
    setSessionCookie(reply, USER_COOKIE, token, request);
    return reply.send({ user: { id: user.id, email: user.email, displayName: user.displayName } });
  });

  app.post('/api/auth/logout', async (request, reply) => {
    const token = request.cookies[USER_COOKIE];
    if (token) await deps.redis.deleteSession('user', token);
    clearSessionCookie(reply, USER_COOKIE, request);
    return reply.send({ ok: true });
  });

  app.get('/api/auth/me', async (request, reply) => {
    const user = await resolveUser(request, deps);
    if (!user) {
      throw new DomainError('UNAUTHORIZED', '未登录', { operation: 'auth.me' });
    }
    return reply.send({ user });
  });

  app.post('/api/admin/auth/login', async (request, reply) => {
    const input = parseOrThrow(adminLoginSchema, request.body, 'admin.login');
    const [admin] = await deps.db.select().from(adminUsers).where(eq(adminUsers.username, input.username));
    if (!admin || admin.status !== 'active' || !verifyPassword(input.password, admin.passwordHash)) {
      throw new DomainError('UNAUTHORIZED', '管理员账号或密码错误', { operation: 'admin.login' });
    }

    const token = await deps.redis.createSession('admin', admin.id);
    setSessionCookie(reply, ADMIN_COOKIE, token, request);
    return reply.send({
      admin: {
        id: admin.id,
        username: admin.username,
        displayName: admin.displayName,
        isOwner: admin.isOwner,
      },
    });
  });

  app.post('/api/admin/auth/logout', async (request, reply) => {
    const token = request.cookies[ADMIN_COOKIE];
    if (token) await deps.redis.deleteSession('admin', token);
    clearSessionCookie(reply, ADMIN_COOKIE, request);
    return reply.send({ ok: true });
  });

  app.get('/api/admin/auth/me', async (request, reply) => {
    const admin = await resolveAdmin(request, deps);
    if (!admin) {
      throw new DomainError('UNAUTHORIZED', '管理员未登录', { operation: 'admin.me' });
    }
    return reply.send({ admin });
  });
}
