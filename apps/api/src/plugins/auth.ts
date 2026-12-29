import {
  DomainError,
  PERMISSION_LABEL_MAP,
  resolveEffectivePermissions,
  type EnterprisePermission,
  type MembershipRole,
} from '@dofwd-company/contracts';
import { adminUsers, enterpriseMemberships, enterprises, users, type AppDatabase } from '@dofwd-company/db';
import { and, eq } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { RedisService } from '../services/redis.js';

export const USER_COOKIE = 'dc_user_sid';
export const ADMIN_COOKIE = 'dc_admin_sid';

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
}

export interface AuthAdmin {
  id: string;
  username: string;
  displayName: string;
  isOwner: boolean;
}

export function shouldUseSecureCookie(
  request?: FastifyRequest,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const override = env.DOFWD_COMPANY_COOKIE_SECURE?.trim().toLowerCase();
  if (override === 'true') return true;
  if (override === 'false') return false;
  if ((env.NODE_ENV ?? '') !== 'production') return false;
  if (!request) return true;

  const forwardedRaw = request.headers['x-forwarded-proto'];
  const forwardedFirst = (Array.isArray(forwardedRaw) ? forwardedRaw[0] : forwardedRaw)
    ?.split(',')[0]
    ?.trim()
    .toLowerCase();
  if (forwardedFirst === 'https') return true;
  if (forwardedFirst === 'http') return false;

  return request.protocol === 'https';
}

export function setSessionCookie(
  reply: FastifyReply,
  name: string,
  token: string,
  request?: FastifyRequest,
): void {
  reply.setCookie(name, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: shouldUseSecureCookie(request),
    maxAge: 7 * 24 * 3600,
  });
}

export function clearSessionCookie(
  reply: FastifyReply,
  name: string,
  request?: FastifyRequest,
): void {
  reply.clearCookie(name, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: shouldUseSecureCookie(request),
  });
}

export async function resolveUser(
  request: FastifyRequest,
  deps: { db: AppDatabase; redis: RedisService },
): Promise<AuthUser | null> {
  const token = request.cookies[USER_COOKIE];
  if (!token) return null;
  const session = await deps.redis.getSession('user', token);
  if (!session) return null;
  const [user] = await deps.db
    .select({ id: users.id, email: users.email, displayName: users.displayName, status: users.status })
    .from(users)
    .where(eq(users.id, session.principalId));
  if (!user || user.status !== 'active') return null;
  return { id: user.id, email: user.email, displayName: user.displayName };
}

export async function requireUser(
  request: FastifyRequest,
  deps: { db: AppDatabase; redis: RedisService },
): Promise<AuthUser> {
  const user = await resolveUser(request, deps);
  if (!user) {
    throw new DomainError('UNAUTHORIZED', '请先登录用户工作台', { operation: 'auth.user' });
  }
  return user;
}

export async function resolveAdmin(
  request: FastifyRequest,
  deps: { db: AppDatabase; redis: RedisService },
): Promise<AuthAdmin | null> {
  const token = request.cookies[ADMIN_COOKIE];
  if (!token) return null;
  const session = await deps.redis.getSession('admin', token);
  if (!session) return null;
  const [admin] = await deps.db
    .select({
      id: adminUsers.id,
      username: adminUsers.username,
      displayName: adminUsers.displayName,
      isOwner: adminUsers.isOwner,
      status: adminUsers.status,
    })
    .from(adminUsers)
    .where(eq(adminUsers.id, session.principalId));
  if (!admin || admin.status !== 'active') return null;
  return {
    id: admin.id,
    username: admin.username,
    displayName: admin.displayName,
    isOwner: admin.isOwner,
  };
}

export async function requireAdmin(
  request: FastifyRequest,
  deps: { db: AppDatabase; redis: RedisService },
): Promise<AuthAdmin> {
  const admin = await resolveAdmin(request, deps);
  if (!admin) {
    throw new DomainError('UNAUTHORIZED', '请先完成管理员独立登录', { operation: 'auth.admin' });
  }
  return admin;
}

const ROLE_RANK: Record<MembershipRole, number> = {
  member: 1,
  admin: 2,
  owner: 3,
};

export async function requireEnterpriseMember(
  request: FastifyRequest,
  deps: { db: AppDatabase; redis: RedisService },
  enterpriseId: string,
  minRole: MembershipRole = 'member',
): Promise<{
  user: AuthUser;
  role: MembershipRole;
  permissions: EnterprisePermission[];
  dualReviewEnabled: boolean;
}> {
  const user = await requireUser(request, deps);
  const [membership] = await deps.db
    .select({
      role: enterpriseMemberships.role,
      permissionsJson: enterpriseMemberships.permissionsJson,
      enterpriseStatus: enterprises.status,
      dualReviewEnabled: enterprises.dualReviewEnabled,
    })
    .from(enterpriseMemberships)
    .innerJoin(enterprises, eq(enterpriseMemberships.enterpriseId, enterprises.id))
    .where(and(eq(enterpriseMemberships.enterpriseId, enterpriseId), eq(enterpriseMemberships.userId, user.id)));

  if (!membership) {
    throw new DomainError('FORBIDDEN', '无权访问该企业空间', {
      operation: 'enterprise.access',
      field: 'enterpriseId',
    });
  }
  if (membership.enterpriseStatus !== 'active') {
    throw new DomainError('FORBIDDEN', '该企业已被平台暂停', {
      operation: 'enterprise.access',
      field: 'status',
    });
  }
  const role = membership.role as MembershipRole;
  if (ROLE_RANK[role] < ROLE_RANK[minRole]) {
    throw new DomainError('FORBIDDEN', '当前企业角色权限不足', {
      operation: 'enterprise.access',
      field: 'role',
    });
  }
  return {
    user,
    role,
    permissions: resolveEffectivePermissions(role, membership.permissionsJson),
    dualReviewEnabled: membership.dualReviewEnabled,
  };
}

export async function requireEnterprisePermission(
  request: FastifyRequest,
  deps: { db: AppDatabase; redis: RedisService },
  enterpriseId: string,
  permission: EnterprisePermission,
): Promise<{
  user: AuthUser;
  role: MembershipRole;
  permissions: EnterprisePermission[];
  dualReviewEnabled: boolean;
}> {
  const ctx = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
  if (!ctx.permissions.includes(permission)) {
    throw new DomainError(
      'FORBIDDEN',
      `当前账号缺少「${PERMISSION_LABEL_MAP[permission] ?? permission}」权限，请联系负责人调整`,
      { operation: 'enterprise.permission', field: permission },
    );
  }
  return ctx;
}

export async function requireEnterpriseAnyPermission(
  request: FastifyRequest,
  deps: { db: AppDatabase; redis: RedisService },
  enterpriseId: string,
  requiredAny: readonly EnterprisePermission[],
): Promise<{
  user: AuthUser;
  role: MembershipRole;
  permissions: EnterprisePermission[];
  dualReviewEnabled: boolean;
}> {
  const ctx = await requireEnterpriseMember(request, deps, enterpriseId, 'member');
  if (!requiredAny.some((perm) => ctx.permissions.includes(perm))) {
    const labels = requiredAny.map((p) => PERMISSION_LABEL_MAP[p] ?? p).join(' 或 ');
    throw new DomainError(
      'FORBIDDEN',
      `当前账号缺少「${labels}」权限，请联系负责人调整`,
      { operation: 'enterprise.permission' },
    );
  }
  return ctx;
}
