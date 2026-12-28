import {
  dismissPricingAlertSchema,
  DomainError,
  generateSettlementSchema,
  repriceApplySchema,
  repricePreviewSchema,
  triggerPricingCheckSchema,
  updateEnterpriseBudgetSchema,
  updatePricingWatchSourceSchema,
  updateSpendBudgetSchema,
  upsertReconciliationSchema,
  upsertReferencePriceSchema,
} from '@dofwd-company/contracts';
import type { AppDatabase } from '@dofwd-company/db';
import {
  applyPriceChangeAndReprice,
  deleteReferencePrice,
  dismissPricingAlert,
  exportUsageCsv,
  generateOrRecalculateSettlement,
  getAdminBudgets,
  getEnterpriseBudget,
  getUsageSummary,
  listBalanceOverview,
  listPricingWatchState,
  listReferencePrices,
  listSettlements,
  lockSettlement,
  previewRepriceWindow,
  runDuePricingWatches,
  updatePricingWatchSource,
  upsertAdminBudget,
  upsertEnterpriseBudget,
  upsertReferencePrice,
  upsertSettlementReconciliation,
  type UsageRangeKey,
} from '@dofwd-company/governance';
import type { FastifyInstance } from 'fastify';
import { requireAdmin, requireEnterpriseMember, requireEnterprisePermission, requireUser } from '../plugins/auth.js';
import type { CompanyEventEmitter } from '../services/company-event-emitter.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import type { RedisService } from '../services/redis.js';
import { parseOrThrow } from '../utils/validate.js';

function parseRange(raw?: string): UsageRangeKey {
  if (raw === '7d' || raw === '30d' || raw === 'month' || raw === 'all') return raw;
  return '30d';
}

function parseScope(raw?: string): 'all' | 'platform' | 'personal' | 'enterprise' {
  if (raw === 'platform' || raw === 'personal' || raw === 'enterprise') return raw;
  return 'all';
}

export function registerUsageRoutes(
  app: FastifyInstance,
  deps: { db: AppDatabase; redis: RedisService; gateway: ModelGatewayClient; companyEvents?: CompanyEventEmitter },
): void {
  const { db } = deps;

  /* --- Platform Admin Usage, Pricing, Budgets, Settlements & Balances --- */

  app.get<{
    Querystring: {
      range?: string;
      scope?: string;
      vendor?: string;
      enterpriseId?: string;
      userId?: string;
    };
  }>('/api/admin/usage/summary', async (request, reply) => {
    await requireAdmin(request, deps);
    const q = request.query;
    const summary = await getUsageSummary(db, {
      range: parseRange(q.range),
      scope: parseScope(q.scope),
      vendor: q.vendor,
      enterpriseId: q.enterpriseId || undefined,
      userId: q.userId || undefined,
      includeByUser: true,
    });
    return reply.send(summary);
  });

  app.get<{
    Querystring: {
      range?: string;
      scope?: string;
      vendor?: string;
      enterpriseId?: string;
      userId?: string;
    };
  }>('/api/admin/usage/export.csv', async (request, reply) => {
    await requireAdmin(request, deps);
    const q = request.query;
    const csv = await exportUsageCsv(db, {
      range: parseRange(q.range),
      scope: parseScope(q.scope),
      vendor: q.vendor,
      enterpriseId: q.enterpriseId || undefined,
      userId: q.userId || undefined,
    });
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header('content-disposition', 'attachment; filename="platform-model-usage.csv"');
    return reply.send(csv);
  });

  app.get('/api/admin/usage/reference-prices', async (request, reply) => {
    await requireAdmin(request, deps);
    const items = await listReferencePrices(db);
    return reply.send({ items });
  });

  app.post('/api/admin/usage/reference-prices', async (request, reply) => {
    const admin = await requireAdmin(request, deps);
    const input = parseOrThrow(upsertReferencePriceSchema, request.body, 'admin.usage.reference_price');
    const item = await upsertReferencePrice(db, {
      ...input,
      adminId: admin.id,
    });
    return reply.send({ item });
  });

  app.delete<{ Params: { id: string } }>(
    '/api/admin/usage/reference-prices/:id',
    async (request, reply) => {
      const admin = await requireAdmin(request, deps);
      const result = await deleteReferencePrice(db, request.params.id, admin.id);
      return reply.send(result);
    },
  );

  app.get('/api/admin/usage/budgets', async (request, reply) => {
    await requireAdmin(request, deps);
    const data = await getAdminBudgets(db);
    return reply.send(data);
  });

  app.put('/api/admin/usage/budgets', async (request, reply) => {
    const admin = await requireAdmin(request, deps);
    const input = parseOrThrow(updateSpendBudgetSchema, request.body, 'admin.usage.budget');
    const budget = await upsertAdminBudget(db, {
      ...input,
      adminId: admin.id,
    });
    return reply.send({ budget });
  });

  app.get('/api/admin/usage/settlements', async (request, reply) => {
    await requireAdmin(request, deps);
    const items = await listSettlements(db);
    return reply.send({ items });
  });

  app.post('/api/admin/usage/settlements/generate', async (request, reply) => {
    const admin = await requireAdmin(request, deps);
    const input = parseOrThrow(generateSettlementSchema, request.body, 'admin.usage.settlement.generate');
    const settlement = await generateOrRecalculateSettlement(db, {
      periodKey: input.periodKey,
      actorId: admin.id,
      actorType: 'admin',
    });
    return reply.send({ settlement });
  });

  app.put<{ Params: { periodKey: string } }>(
    '/api/admin/usage/settlements/:periodKey/reconciliations',
    async (request, reply) => {
      const admin = await requireAdmin(request, deps);
      const input = parseOrThrow(upsertReconciliationSchema, request.body, 'admin.usage.settlement.reconcile');
      const settlement = await upsertSettlementReconciliation(db, {
        periodKey: request.params.periodKey,
        ...input,
        adminId: admin.id,
      });
      return reply.send({ settlement });
    },
  );

  app.post<{ Params: { periodKey: string } }>(
    '/api/admin/usage/settlements/:periodKey/lock',
    async (request, reply) => {
      const admin = await requireAdmin(request, deps);
      const settlement = await lockSettlement(db, request.params.periodKey, admin.id);
      return reply.send({ settlement });
    },
  );

  app.get('/api/admin/usage/balances', async (request, reply) => {
    await requireAdmin(request, deps);
    const items = await listBalanceOverview(db);
    return reply.send({ items });
  });

  app.post<{ Params: { providerId: string } }>(
    '/api/admin/usage/balances/:providerId/sync',
    async (request, reply) => {
      const admin = await requireAdmin(request, deps);
      const result = await deps.gateway.syncProviderBalance(request.params.providerId, admin.id);
      return reply.send(result);
    },
  );

  /* --- REQ-018: Official Pricing Watch & Effective-Time Repricing --- */

  app.get('/api/admin/usage/pricing-watch', async (request, reply) => {
    await requireAdmin(request, deps);
    const state = await listPricingWatchState(db);
    return reply.send(state);
  });

  app.patch<{ Params: { id: string } }>(
    '/api/admin/usage/pricing-watch/sources/:id',
    async (request, reply) => {
      const admin = await requireAdmin(request, deps);
      const input = parseOrThrow(updatePricingWatchSourceSchema, request.body, 'admin.usage.pricing_watch.update');
      const source = await updatePricingWatchSource(db, {
        id: request.params.id,
        ...input,
        adminId: admin.id,
      });
      return reply.send({ source });
    },
  );

  app.post('/api/admin/usage/pricing-watch/check', async (request, reply) => {
    await requireAdmin(request, deps);
    const input = parseOrThrow(triggerPricingCheckSchema, request.body ?? {}, 'admin.usage.pricing_watch.check');
    const result = await runDuePricingWatches(db, {
      forceAll: !input.sourceId,
      sourceId: input.sourceId,
    });
    return reply.send(result);
  });

  app.post<{ Params: { id: string } }>(
    '/api/admin/usage/pricing-watch/alerts/:id/dismiss',
    async (request, reply) => {
      const admin = await requireAdmin(request, deps);
      const input = parseOrThrow(dismissPricingAlertSchema, request.body ?? {}, 'admin.usage.pricing_watch.dismiss');
      const alert = await dismissPricingAlert(db, {
        alertId: request.params.id,
        note: input.note,
        adminId: admin.id,
      });
      return reply.send({ alert });
    },
  );

  app.post('/api/admin/usage/reprice/preview', async (request, reply) => {
    await requireAdmin(request, deps);
    const input = parseOrThrow(repricePreviewSchema, request.body, 'admin.usage.reprice.preview');
    const preview = await previewRepriceWindow(db, {
      ...input,
      effectiveFrom: new Date(input.effectiveFrom),
      effectiveUntil: input.effectiveUntil ? new Date(input.effectiveUntil) : null,
    });
    return reply.send(preview);
  });

  app.post('/api/admin/usage/reprice/apply', async (request, reply) => {
    const admin = await requireAdmin(request, deps);
    const input = parseOrThrow(repriceApplySchema, request.body, 'admin.usage.reprice.apply');
    const result = await applyPriceChangeAndReprice(db, {
      ...input,
      effectiveFrom: new Date(input.effectiveFrom),
      effectiveUntil: input.effectiveUntil ? new Date(input.effectiveUntil) : null,
      adminId: admin.id,
    });
    return reply.send(result);
  });

  /* --- Personal Account Usage (Strictly Isolated to Current User) --- */

  app.get<{
    Querystring: { range?: string; scope?: string; enterpriseId?: string };
  }>('/api/personal/usage/summary', async (request, reply) => {
    const user = await requireUser(request, deps);
    const q = request.query;
    const summary = await getUsageSummary(db, {
      range: parseRange(q.range),
      scope: parseScope(q.scope),
      userId: user.id,
      enterpriseId: q.enterpriseId || undefined,
      budgetMode: 'personal',
      budgetTargetId: user.id,
    });
    return reply.send(summary);
  });

  app.get<{
    Querystring: { range?: string; scope?: string; enterpriseId?: string };
  }>('/api/personal/usage/export.csv', async (request, reply) => {
    const user = await requireUser(request, deps);
    const q = request.query;
    const csv = await exportUsageCsv(db, {
      range: parseRange(q.range),
      scope: parseScope(q.scope),
      userId: user.id,
      enterpriseId: q.enterpriseId || undefined,
    });
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header('content-disposition', 'attachment; filename="my-model-usage.csv"');
    return reply.send(csv);
  });

  /* --- Enterprise Usage, Campaign Cost Attribution & Budget --- */

  app.get<{
    Params: { enterpriseId: string };
    Querystring: { range?: string; scope?: string };
  }>('/api/enterprises/:enterpriseId/usage/summary', async (request, reply) => {
    const { enterpriseId } = request.params;
    await requireEnterprisePermission(request, deps, enterpriseId, 'analytics:view');
    const q = request.query;
    const summary = await getUsageSummary(db, {
      range: parseRange(q.range),
      scope: parseScope(q.scope),
      enterpriseId,
      includeByCampaign: true,
      budgetMode: 'enterprise',
      budgetTargetId: enterpriseId,
    });
    return reply.send(summary);
  });

  app.get<{
    Params: { enterpriseId: string };
    Querystring: { range?: string; scope?: string };
  }>('/api/enterprises/:enterpriseId/usage/export.csv', async (request, reply) => {
    const { enterpriseId } = request.params;
    await requireEnterprisePermission(request, deps, enterpriseId, 'analytics:view');
    const q = request.query;
    const csv = await exportUsageCsv(db, {
      range: parseRange(q.range),
      scope: parseScope(q.scope),
      enterpriseId,
    });
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="enterprise-${enterpriseId.slice(0, 8)}-usage.csv"`);
    return reply.send(csv);
  });

  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/usage/budget',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const data = await getEnterpriseBudget(db, enterpriseId);
      return reply.send(data);
    },
  );

  app.put<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/usage/budget',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'budget:manage');
      if (!enterpriseId) {
        throw new DomainError('VALIDATION_ERROR', '缺少企业标识', { operation: 'enterprise.usage.budget' });
      }
      const input = parseOrThrow(updateEnterpriseBudgetSchema, request.body, 'enterprise.usage.budget');
      const data = await upsertEnterpriseBudget(db, {
        enterpriseId,
        ...input,
        userId: user.id,
      });
      await deps.companyEvents?.emit({
        enterpriseId,
        category: 'budget_alert',
        eventCode: 'budget.updated',
        severity: 'info',
        mood: 'work',
        title: '公司月度预算已更新',
        summary: '新的预算上限与预警阈值已生效',
        targetHref: `/app/c/${enterpriseId}/models`,
      });
      await deps.companyEvents?.emitBudgetAlertIfCrossed(enterpriseId);
      return reply.send(data);
    },
  );
}
