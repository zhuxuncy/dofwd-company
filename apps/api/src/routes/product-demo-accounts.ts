import {
  createProductDemoAccountSchema,
  updateProductDemoAccountSchema,
} from '@dofwd-company/contracts';
import type { AppDatabase } from '@dofwd-company/db';
import {
  appendAuditLog,
  createProductDemoAccount,
  deleteProductDemoAccount,
  getProductDemoAccount,
  listProductDemoAccounts,
  updateProductDemoAccount,
} from '@dofwd-company/governance';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireEnterpriseMember, requireEnterprisePermission } from '../plugins/auth.js';
import { exploreProductWithAccount } from '../services/product-explorer.js';
import type { RedisService } from '../services/redis.js';
import { parseOrThrow } from '../utils/validate.js';

const uuidSchema = z.string().uuid('标识格式无效');

function allowLocalhostDemo(): boolean {
  return process.env.DOFWD_COMPANY_ALLOW_LOCALHOST_DEMO === '1';
}

export function registerProductDemoAccountRoutes(
  app: FastifyInstance,
  deps: { db: AppDatabase; redis: RedisService; sessionSecret: string },
): void {
  const { db, redis, sessionSecret } = deps;

  app.get('/api/enterprises/:enterpriseId/product-demo-accounts', async (request) => {
    const enterpriseId = parseOrThrow(
      uuidSchema,
      (request.params as { enterpriseId: string }).enterpriseId,
      'product_demo.list',
    );
    await requireEnterpriseMember(request, { db, redis }, enterpriseId, 'member');
    const accounts = await listProductDemoAccounts(db, enterpriseId);
    return { accounts };
  });

  app.post('/api/enterprises/:enterpriseId/product-demo-accounts', async (request, reply) => {
    const enterpriseId = parseOrThrow(
      uuidSchema,
      (request.params as { enterpriseId: string }).enterpriseId,
      'product_demo.create',
    );
    const member = await requireEnterprisePermission(
      request,
      { db, redis },
      enterpriseId,
      'product:edit',
    );
    const input = parseOrThrow(createProductDemoAccountSchema, request.body, 'product_demo.create');
    const account = await createProductDemoAccount(db, {
      enterpriseId,
      actorUserId: member.user.id,
      sessionSecret,
      input,
      allowLocalhost: allowLocalhostDemo(),
    });
    await appendAuditLog(db, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: member.user.id,
      action: 'product_demo_account.created',
      targetType: 'product_demo_account',
      targetId: account.id,
      outcome: 'allowed',
      metadata: { label: account.label, usernameHint: account.usernameHint, allowedHosts: account.allowedHosts },
    });
    return reply.code(201).send({ account });
  });

  app.patch('/api/enterprises/:enterpriseId/product-demo-accounts/:accountId', async (request) => {
    const params = request.params as { enterpriseId: string; accountId: string };
    const enterpriseId = parseOrThrow(uuidSchema, params.enterpriseId, 'product_demo.update');
    const accountId = parseOrThrow(uuidSchema, params.accountId, 'product_demo.update');
    const member = await requireEnterprisePermission(
      request,
      { db, redis },
      enterpriseId,
      'product:edit',
    );
    const input = parseOrThrow(updateProductDemoAccountSchema, request.body, 'product_demo.update');
    const account = await updateProductDemoAccount(db, {
      enterpriseId,
      accountId,
      sessionSecret,
      input,
      allowLocalhost: allowLocalhostDemo(),
    });
    await appendAuditLog(db, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: member.user.id,
      action: 'product_demo_account.updated',
      targetType: 'product_demo_account',
      targetId: account.id,
      outcome: 'allowed',
      metadata: { label: account.label, usernameHint: account.usernameHint, enabled: account.enabled },
    });
    return { account };
  });

  app.delete(
    '/api/enterprises/:enterpriseId/product-demo-accounts/:accountId',
    async (request, reply) => {
      const params = request.params as { enterpriseId: string; accountId: string };
      const enterpriseId = parseOrThrow(uuidSchema, params.enterpriseId, 'product_demo.delete');
      const accountId = parseOrThrow(uuidSchema, params.accountId, 'product_demo.delete');
      const member = await requireEnterprisePermission(
        request,
        { db, redis },
        enterpriseId,
        'product:edit',
      );
      await deleteProductDemoAccount(db, enterpriseId, accountId);
      await appendAuditLog(db, {
        enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: member.user.id,
        action: 'product_demo_account.deleted',
        targetType: 'product_demo_account',
        targetId: accountId,
        outcome: 'allowed',
        metadata: {},
      });
      return reply.code(204).send();
    },
  );

  app.post(
    '/api/enterprises/:enterpriseId/product-demo-accounts/:accountId/test-login',
    async (request) => {
      const params = request.params as { enterpriseId: string; accountId: string };
      const enterpriseId = parseOrThrow(uuidSchema, params.enterpriseId, 'product_demo.test_login');
      const accountId = parseOrThrow(uuidSchema, params.accountId, 'product_demo.test_login');
      await requireEnterprisePermission(request, { db, redis }, enterpriseId, 'product:edit');

      try {
        const result = await exploreProductWithAccount({
          db,
          enterpriseId,
          accountId,
          sessionSecret,
          maxTextChars: 1500,
          allowLocalhostForTest: allowLocalhostDemo(),
        });
        const account = await getProductDemoAccount(db, enterpriseId, accountId);
        return {
          ok: true,
          status: 'ok' as const,
          message: result.loginPerformed
            ? '自动登录成功并已加密保存登录态'
            : '已复用有效登录态连通目标页面',
          pageTitle: result.pageTitle,
          finalUrl: result.finalUrl,
          navigationItems: result.navigationItems.slice(0, 12),
          account,
        };
      } catch (err) {
        const account = await getProductDemoAccount(db, enterpriseId, accountId);
        return {
          ok: false,
          status: account.lastLoginStatus,
          message: err instanceof Error ? err.message : '测试登录失败，请检查账号或页面地址',
          account,
        };
      }
    },
  );
}
