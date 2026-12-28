import { randomBytes } from 'node:crypto';
import {
  DomainError,
  type CreateProductAnalyticsSourceInput,
  type ProductAnalyticsDailyInput,
  type ProductAnalyticsDailyRecord,
  type ProductAnalyticsDashboardResponse,
  type ProductAnalyticsIngestSource,
  type ProductAnalyticsProvider,
  type ProductAnalyticsSourceCreatedResponse,
  type ProductAnalyticsSourceRecord,
  type ProductAnalyticsSourceStatus,
  type ProductAnalyticsSyncRunRecord,
  type TopPageBreakdown,
  type TrafficSourceBreakdown,
  type UpdateProductAnalyticsSourceInput,
  type UtmCampaignBreakdown,
} from '@dofwd-company/contracts';
import {
  auditLogs,
  enterprises,
  productAnalyticsDailySnapshots,
  productAnalyticsSources,
  productAnalyticsSyncRuns,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import {
  decryptChannelSecret,
  encryptChannelSecret,
  hashWebhookToken,
  maskChannelSecretHint,
  verifyWebhookSignature,
  verifyWebhookToken,
} from './channel-crypto.js';

function mapSource(
  row: typeof productAnalyticsSources.$inferSelect,
): ProductAnalyticsSourceRecord {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    name: row.name,
    providerType: row.providerType as ProductAnalyticsProvider,
    siteUrl: row.siteUrl ?? null,
    timezone: row.timezone,
    status: row.status as ProductAnalyticsSourceStatus,
    webhookTokenHint: row.webhookTokenHint ?? null,
    lastSyncAt: row.lastSyncAt ? row.lastSyncAt.toISOString() : null,
    lastSyncStatus: (row.lastSyncStatus as 'success' | 'failed' | null) ?? null,
    lastSyncError: row.lastSyncError ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapDaily(
  row: typeof productAnalyticsDailySnapshots.$inferSelect,
): ProductAnalyticsDailyRecord {
  return {
    id: row.id,
    sourceId: row.sourceId,
    snapshotDate: row.snapshotDate,
    visitors: row.visitors ?? null,
    pageviews: row.pageviews ?? null,
    sessions: row.sessions ?? null,
    downloadViews: row.downloadViews ?? null,
    downloadClicks: row.downloadClicks ?? null,
    contactSubmits: row.contactSubmits ?? null,
    bounceRate: row.bounceRate ?? null,
    totalUsers: row.totalUsers ?? null,
    newRegistrations: row.newRegistrations ?? null,
    firstActivated: row.firstActivated ?? null,
    activationRate7d: row.activationRate7d ?? null,
    dau: row.dau ?? null,
    wau: row.wau ?? null,
    mau: row.mau ?? null,
    retentionD1: row.retentionD1 ?? null,
    retentionD7: row.retentionD7 ?? null,
    retentionD30: row.retentionD30 ?? null,
    trafficSources: Array.isArray(row.trafficSourcesJson)
      ? (row.trafficSourcesJson as TrafficSourceBreakdown[])
      : [],
    utmCampaigns: Array.isArray(row.utmCampaignsJson)
      ? (row.utmCampaignsJson as UtmCampaignBreakdown[])
      : [],
    topPages: Array.isArray(row.topPagesJson)
      ? (row.topPagesJson as TopPageBreakdown[])
      : [],
    customMetrics:
      row.customMetricsJson && typeof row.customMetricsJson === 'object' && !Array.isArray(row.customMetricsJson)
        ? (row.customMetricsJson as Record<string, number>)
        : {},
    ingestSource: row.ingestSource as ProductAnalyticsIngestSource,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function headerFirst(val: string | string[] | undefined): string | null {
  if (!val) return null;
  return Array.isArray(val) ? (val[0] ?? null) : val;
}

function generateWebhookCredentials(sessionSecret: string) {
  const webhookToken = `pa_${randomBytes(24).toString('base64url')}`;
  const webhookSecret = `pas_${randomBytes(32).toString('hex')}`;
  return {
    webhookToken,
    webhookSecret,
    webhookSecretEncrypted: encryptChannelSecret(webhookSecret, sessionSecret),
    webhookTokenHash: hashWebhookToken(webhookToken),
    webhookTokenHint: maskChannelSecretHint(webhookToken),
  };
}

function nullableSum(values: Array<number | null>): number | null {
  let seen = false;
  let total = 0;
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      seen = true;
      total += v;
    }
  }
  return seen ? total : null;
}

function latestNonNull<T>(rowsDesc: ProductAnalyticsDailyRecord[], pick: (r: ProductAnalyticsDailyRecord) => T | null): T | null {
  for (const r of rowsDesc) {
    const val = pick(r);
    if (val !== null && val !== undefined) return val;
  }
  return null;
}

/**
 * Pure dashboard aggregator exported for unit testing.
 * Additive traffic/growth counters sum across the selected window while
 * point-in-time metrics (DAU/WAU/MAU/totalUsers/rates) pick the latest non-null value.
 */
export function aggregateProductAnalyticsRows(
  rowsAsc: ProductAnalyticsDailyRecord[],
  rangeDays: 7 | 30 | 90,
): Omit<ProductAnalyticsDashboardResponse, 'sources' | 'recentRuns'> {
  const rowsDesc = [...rowsAsc].sort((a, b) => b.snapshotDate.localeCompare(a.snapshotDate));

  const trafficMap = new Map<string, TrafficSourceBreakdown>();
  const utmMap = new Map<string, UtmCampaignBreakdown>();
  const pageMap = new Map<string, TopPageBreakdown>();
  const customMetrics: Record<string, number> = {};

  // Walk ascending so latest snapshot wins for customMetrics keys while keeping earlier keys.
  for (const r of rowsAsc) {
    for (const [k, v] of Object.entries(r.customMetrics)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        customMetrics[k] = v;
      }
    }
    for (const ts of r.trafficSources) {
      const existing = trafficMap.get(ts.source) ?? { source: ts.source, sessions: 0, visitors: 0, conversions: 0 };
      existing.sessions += ts.sessions ?? 0;
      existing.visitors = (existing.visitors ?? 0) + (ts.visitors ?? 0);
      existing.conversions = (existing.conversions ?? 0) + (ts.conversions ?? 0);
      trafficMap.set(ts.source, existing);
    }
    for (const uc of r.utmCampaigns) {
      const key = `${uc.campaign}::${uc.source ?? ''}::${uc.medium ?? ''}`;
      const existing = utmMap.get(key) ?? {
        campaign: uc.campaign,
        source: uc.source,
        medium: uc.medium,
        sessions: 0,
        clicks: 0,
        conversions: 0,
      };
      existing.sessions += uc.sessions ?? 0;
      existing.clicks = (existing.clicks ?? 0) + (uc.clicks ?? 0);
      existing.conversions = (existing.conversions ?? 0) + (uc.conversions ?? 0);
      utmMap.set(key, existing);
    }
    for (const pg of r.topPages) {
      const existing = pageMap.get(pg.path) ?? { path: pg.path, pageviews: 0, visitors: 0 };
      existing.pageviews += pg.pageviews ?? 0;
      existing.visitors = (existing.visitors ?? 0) + (pg.visitors ?? 0);
      pageMap.set(pg.path, existing);
    }
  }

  return {
    rangeDays,
    totals: {
      visitors: nullableSum(rowsAsc.map((r) => r.visitors)),
      pageviews: nullableSum(rowsAsc.map((r) => r.pageviews)),
      sessions: nullableSum(rowsAsc.map((r) => r.sessions)),
      downloadViews: nullableSum(rowsAsc.map((r) => r.downloadViews)),
      downloadClicks: nullableSum(rowsAsc.map((r) => r.downloadClicks)),
      contactSubmits: nullableSum(rowsAsc.map((r) => r.contactSubmits)),
      newRegistrations: nullableSum(rowsAsc.map((r) => r.newRegistrations)),
      firstActivated: nullableSum(rowsAsc.map((r) => r.firstActivated)),
    },
    latest: {
      snapshotDate: rowsDesc[0]?.snapshotDate ?? null,
      totalUsers: latestNonNull(rowsDesc, (r) => r.totalUsers),
      dau: latestNonNull(rowsDesc, (r) => r.dau),
      wau: latestNonNull(rowsDesc, (r) => r.wau),
      mau: latestNonNull(rowsDesc, (r) => r.mau),
      activationRate7d: latestNonNull(rowsDesc, (r) => r.activationRate7d),
      retentionD1: latestNonNull(rowsDesc, (r) => r.retentionD1),
      retentionD7: latestNonNull(rowsDesc, (r) => r.retentionD7),
      retentionD30: latestNonNull(rowsDesc, (r) => r.retentionD30),
      bounceRate: latestNonNull(rowsDesc, (r) => r.bounceRate),
    },
    customMetrics,
    trafficSources: [...trafficMap.values()].sort((a, b) => b.sessions - a.sessions).slice(0, 15),
    utmCampaigns: [...utmMap.values()].sort((a, b) => b.sessions - a.sessions).slice(0, 20),
    topPages: [...pageMap.values()].sort((a, b) => b.pageviews - a.pageviews).slice(0, 15),
    trend: rowsAsc,
  };
}

export async function listProductAnalyticsSources(
  db: AppDatabase,
  enterpriseId: string,
): Promise<ProductAnalyticsSourceRecord[]> {
  const rows = await db
    .select()
    .from(productAnalyticsSources)
    .where(eq(productAnalyticsSources.enterpriseId, enterpriseId))
    .orderBy(desc(productAnalyticsSources.createdAt));
  return rows.map(mapSource);
}

export async function createProductAnalyticsSource(
  db: AppDatabase,
  input: CreateProductAnalyticsSourceInput & { enterpriseId: string; userId: string },
  sessionSecret: string,
): Promise<ProductAnalyticsSourceCreatedResponse> {
  const creds = generateWebhookCredentials(sessionSecret);
  const [created] = await db
    .insert(productAnalyticsSources)
    .values({
      enterpriseId: input.enterpriseId,
      name: input.name,
      providerType: input.providerType,
      siteUrl: input.siteUrl ? input.siteUrl : null,
      timezone: input.timezone,
      status: 'active',
      webhookSecretEncrypted: creds.webhookSecretEncrypted,
      webhookTokenHash: creds.webhookTokenHash,
      webhookTokenHint: creds.webhookTokenHint,
      createdByUserId: input.userId,
    })
    .returning();

  await db.insert(auditLogs).values({
    enterpriseId: input.enterpriseId,
    scope: 'user',
    actorType: 'user',
    actorId: input.userId,
    action: 'product_analytics.source.create',
    targetType: 'product_analytics_source',
    targetId: created!.id,
    outcome: 'allowed',
    metadataJson: { name: created!.name, providerType: created!.providerType },
  });

  return {
    source: mapSource(created!),
    webhookToken: creds.webhookToken,
    webhookSecret: creds.webhookSecret,
  };
}

export async function updateProductAnalyticsSource(
  db: AppDatabase,
  enterpriseId: string,
  sourceId: string,
  userId: string,
  patch: UpdateProductAnalyticsSourceInput,
): Promise<ProductAnalyticsSourceRecord> {
  const [existing] = await db
    .select()
    .from(productAnalyticsSources)
    .where(
      and(
        eq(productAnalyticsSources.id, sourceId),
        eq(productAnalyticsSources.enterpriseId, enterpriseId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应的产品数据源', {
      operation: 'product_analytics.source.update',
    });
  }

  const [updated] = await db
    .update(productAnalyticsSources)
    .set({
      name: patch.name ?? existing.name,
      providerType: patch.providerType ?? existing.providerType,
      siteUrl: patch.siteUrl === undefined ? existing.siteUrl : patch.siteUrl || null,
      timezone: patch.timezone ?? existing.timezone,
      status: patch.status ?? existing.status,
      updatedAt: new Date(),
    })
    .where(eq(productAnalyticsSources.id, sourceId))
    .returning();

  await db.insert(auditLogs).values({
    enterpriseId,
    scope: 'user',
    actorType: 'user',
    actorId: userId,
    action: 'product_analytics.source.update',
    targetType: 'product_analytics_source',
    targetId: sourceId,
    outcome: 'allowed',
    metadataJson: { status: updated!.status, name: updated!.name },
  });

  return mapSource(updated!);
}

export async function deleteProductAnalyticsSource(
  db: AppDatabase,
  enterpriseId: string,
  sourceId: string,
  userId: string,
): Promise<{ deleted: true; id: string }> {
  const [deleted] = await db
    .delete(productAnalyticsSources)
    .where(
      and(
        eq(productAnalyticsSources.id, sourceId),
        eq(productAnalyticsSources.enterpriseId, enterpriseId),
      ),
    )
    .returning();

  if (!deleted) {
    throw new DomainError('NOT_FOUND', '未找到对应的产品数据源', {
      operation: 'product_analytics.source.delete',
    });
  }

  await db.insert(auditLogs).values({
    enterpriseId,
    scope: 'user',
    actorType: 'user',
    actorId: userId,
    action: 'product_analytics.source.delete',
    targetType: 'product_analytics_source',
    targetId: sourceId,
    outcome: 'allowed',
    metadataJson: { name: deleted.name },
  });

  return { deleted: true, id: deleted.id };
}

export async function rotateProductAnalyticsWebhookSecret(
  db: AppDatabase,
  enterpriseId: string,
  sourceId: string,
  userId: string,
  sessionSecret: string,
): Promise<ProductAnalyticsSourceCreatedResponse> {
  const [existing] = await db
    .select()
    .from(productAnalyticsSources)
    .where(
      and(
        eq(productAnalyticsSources.id, sourceId),
        eq(productAnalyticsSources.enterpriseId, enterpriseId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应的产品数据源', {
      operation: 'product_analytics.source.rotate',
    });
  }

  const creds = generateWebhookCredentials(sessionSecret);
  const [updated] = await db
    .update(productAnalyticsSources)
    .set({
      webhookSecretEncrypted: creds.webhookSecretEncrypted,
      webhookTokenHash: creds.webhookTokenHash,
      webhookTokenHint: creds.webhookTokenHint,
      updatedAt: new Date(),
    })
    .where(eq(productAnalyticsSources.id, sourceId))
    .returning();

  await db.insert(auditLogs).values({
    enterpriseId,
    scope: 'user',
    actorType: 'user',
    actorId: userId,
    action: 'product_analytics.source.rotate_webhook',
    targetType: 'product_analytics_source',
    targetId: sourceId,
    outcome: 'allowed',
  });

  return {
    source: mapSource(updated!),
    webhookToken: creds.webhookToken,
    webhookSecret: creds.webhookSecret,
  };
}

export async function verifyAndLoadProductAnalyticsWebhookSource(
  db: AppDatabase,
  sourceId: string,
  rawBody: Buffer,
  headers: {
    signature?: string | string[];
    token?: string | string[];
  },
  sessionSecret: string,
): Promise<{
  sourceId: string;
  enterpriseId: string;
  enterpriseName: string;
  name: string;
  providerType: ProductAnalyticsProvider;
  status: ProductAnalyticsSourceStatus;
  lastSyncAt: string | null;
}> {
  if (!/^[0-9a-f-]{36}$/i.test(sourceId)) {
    throw new DomainError('VALIDATION_ERROR', '数据源 ID 格式无效', {
      operation: 'product_analytics.webhook',
    });
  }

  const [row] = await db
    .select({
      source: productAnalyticsSources,
      enterpriseName: enterprises.name,
    })
    .from(productAnalyticsSources)
    .innerJoin(enterprises, eq(enterprises.id, productAnalyticsSources.enterpriseId))
    .where(eq(productAnalyticsSources.id, sourceId))
    .limit(1);

  if (!row) {
    throw new DomainError('UNAUTHORIZED', '产品数据源不存在或凭证无效', {
      operation: 'product_analytics.webhook',
    });
  }

  const src = row.source;
  if (src.status !== 'active') {
    throw new DomainError('FORBIDDEN', '该产品数据源已暂停接收数据', {
      operation: 'product_analytics.webhook',
    });
  }

  const sig = headerFirst(headers.signature);
  const token = headerFirst(headers.token);
  let verified = false;

  if (sig) {
    const secret = decryptChannelSecret(src.webhookSecretEncrypted, sessionSecret);
    verified = verifyWebhookSignature(rawBody, secret, sig);
  } else if (token) {
    verified = verifyWebhookToken(token, src.webhookTokenHash);
  }

  if (!verified) {
    throw new DomainError('UNAUTHORIZED', 'Webhook 签名或 Token 验证失败', {
      operation: 'product_analytics.webhook',
    });
  }

  return {
    sourceId: src.id,
    enterpriseId: src.enterpriseId,
    enterpriseName: row.enterpriseName,
    name: src.name,
    providerType: src.providerType as ProductAnalyticsProvider,
    status: src.status as ProductAnalyticsSourceStatus,
    lastSyncAt: src.lastSyncAt ? src.lastSyncAt.toISOString() : null,
  };
}

export async function assertProductAnalyticsSourceExists(
  db: AppDatabase,
  enterpriseId: string,
  sourceId: string,
): Promise<ProductAnalyticsSourceRecord> {
  const [src] = await db
    .select()
    .from(productAnalyticsSources)
    .where(
      and(
        eq(productAnalyticsSources.id, sourceId),
        eq(productAnalyticsSources.enterpriseId, enterpriseId),
      ),
    )
    .limit(1);

  if (!src) {
    throw new DomainError('NOT_FOUND', '未找到对应的产品数据源', {
      operation: 'product_analytics.source.get',
    });
  }
  return mapSource(src);
}

/**
 * Upserts daily product analytics snapshots in a single transaction.
 * Scalar fields use COALESCE so partial pushes (e.g., website metrics vs. growth metrics
 * arriving from separate jobs on the same date) merge cleanly without clobbering existing values.
 */
export async function ingestProductAnalyticsSnapshots(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    sourceId: string;
    ingestSource: ProductAnalyticsIngestSource;
    triggeredByUserId: string | null;
    snapshots: ProductAnalyticsDailyInput[];
  },
): Promise<{ snapshotsUpserted: number; runId: string }> {
  const now = new Date();
  return db.transaction(async (tx) => {
    for (const snap of input.snapshots) {
      const trafficSources = snap.trafficSources ?? [];
      const utmCampaigns = snap.utmCampaigns ?? [];
      const topPages = snap.topPages ?? [];
      const customMetrics = snap.customMetrics ?? {};

      await tx
        .insert(productAnalyticsDailySnapshots)
        .values({
          enterpriseId: input.enterpriseId,
          sourceId: input.sourceId,
          snapshotDate: snap.snapshotDate,
          visitors: snap.visitors ?? null,
          pageviews: snap.pageviews ?? null,
          sessions: snap.sessions ?? null,
          downloadViews: snap.downloadViews ?? null,
          downloadClicks: snap.downloadClicks ?? null,
          contactSubmits: snap.contactSubmits ?? null,
          bounceRate: snap.bounceRate ?? null,
          totalUsers: snap.totalUsers ?? null,
          newRegistrations: snap.newRegistrations ?? null,
          firstActivated: snap.firstActivated ?? null,
          activationRate7d: snap.activationRate7d ?? null,
          dau: snap.dau ?? null,
          wau: snap.wau ?? null,
          mau: snap.mau ?? null,
          retentionD1: snap.retentionD1 ?? null,
          retentionD7: snap.retentionD7 ?? null,
          retentionD30: snap.retentionD30 ?? null,
          trafficSourcesJson: trafficSources,
          utmCampaignsJson: utmCampaigns,
          topPagesJson: topPages,
          customMetricsJson: customMetrics,
          ingestSource: input.ingestSource,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            productAnalyticsDailySnapshots.enterpriseId,
            productAnalyticsDailySnapshots.sourceId,
            productAnalyticsDailySnapshots.snapshotDate,
          ],
          set: {
            visitors: sql`COALESCE(EXCLUDED.visitors, ${productAnalyticsDailySnapshots.visitors})`,
            pageviews: sql`COALESCE(EXCLUDED.pageviews, ${productAnalyticsDailySnapshots.pageviews})`,
            sessions: sql`COALESCE(EXCLUDED.sessions, ${productAnalyticsDailySnapshots.sessions})`,
            downloadViews: sql`COALESCE(EXCLUDED.download_views, ${productAnalyticsDailySnapshots.downloadViews})`,
            downloadClicks: sql`COALESCE(EXCLUDED.download_clicks, ${productAnalyticsDailySnapshots.downloadClicks})`,
            contactSubmits: sql`COALESCE(EXCLUDED.contact_submits, ${productAnalyticsDailySnapshots.contactSubmits})`,
            bounceRate: sql`COALESCE(EXCLUDED.bounce_rate, ${productAnalyticsDailySnapshots.bounceRate})`,
            totalUsers: sql`COALESCE(EXCLUDED.total_users, ${productAnalyticsDailySnapshots.totalUsers})`,
            newRegistrations: sql`COALESCE(EXCLUDED.new_registrations, ${productAnalyticsDailySnapshots.newRegistrations})`,
            firstActivated: sql`COALESCE(EXCLUDED.first_activated, ${productAnalyticsDailySnapshots.firstActivated})`,
            activationRate7d: sql`COALESCE(EXCLUDED.activation_rate_7d, ${productAnalyticsDailySnapshots.activationRate7d})`,
            dau: sql`COALESCE(EXCLUDED.dau, ${productAnalyticsDailySnapshots.dau})`,
            wau: sql`COALESCE(EXCLUDED.wau, ${productAnalyticsDailySnapshots.wau})`,
            mau: sql`COALESCE(EXCLUDED.mau, ${productAnalyticsDailySnapshots.mau})`,
            retentionD1: sql`COALESCE(EXCLUDED.retention_d1, ${productAnalyticsDailySnapshots.retentionD1})`,
            retentionD7: sql`COALESCE(EXCLUDED.retention_d7, ${productAnalyticsDailySnapshots.retentionD7})`,
            retentionD30: sql`COALESCE(EXCLUDED.retention_d30, ${productAnalyticsDailySnapshots.retentionD30})`,
            trafficSourcesJson: sql`CASE WHEN jsonb_array_length(EXCLUDED.traffic_sources_json) > 0 THEN EXCLUDED.traffic_sources_json ELSE ${productAnalyticsDailySnapshots.trafficSourcesJson} END`,
            utmCampaignsJson: sql`CASE WHEN jsonb_array_length(EXCLUDED.utm_campaigns_json) > 0 THEN EXCLUDED.utm_campaigns_json ELSE ${productAnalyticsDailySnapshots.utmCampaignsJson} END`,
            topPagesJson: sql`CASE WHEN jsonb_array_length(EXCLUDED.top_pages_json) > 0 THEN EXCLUDED.top_pages_json ELSE ${productAnalyticsDailySnapshots.topPagesJson} END`,
            customMetricsJson: sql`${productAnalyticsDailySnapshots.customMetricsJson} || EXCLUDED.custom_metrics_json`,
            ingestSource: input.ingestSource,
            updatedAt: now,
          },
        });
    }

    await tx
      .update(productAnalyticsSources)
      .set({
        lastSyncAt: now,
        lastSyncStatus: 'success',
        lastSyncError: null,
        updatedAt: now,
      })
      .where(eq(productAnalyticsSources.id, input.sourceId));

    const [run] = await tx
      .insert(productAnalyticsSyncRuns)
      .values({
        enterpriseId: input.enterpriseId,
        sourceId: input.sourceId,
        triggerSource: input.ingestSource,
        status: 'success',
        snapshotsUpserted: input.snapshots.length,
        triggeredByUserId: input.triggeredByUserId,
      })
      .returning();

    return { snapshotsUpserted: input.snapshots.length, runId: run!.id };
  });
}

export async function getProductAnalyticsDashboard(
  db: AppDatabase,
  enterpriseId: string,
  query: { days: 7 | 30 | 90; sourceId?: string },
): Promise<ProductAnalyticsDashboardResponse> {
  const fromDate = new Date(Date.now() - (query.days - 1) * 86_400_000).toISOString().slice(0, 10);
  const sources = await listProductAnalyticsSources(db, enterpriseId);
  const sourceNameById = new Map(sources.map((s) => [s.id, s.name]));

  const conditions = [
    eq(productAnalyticsDailySnapshots.enterpriseId, enterpriseId),
    gte(productAnalyticsDailySnapshots.snapshotDate, fromDate),
  ];
  if (query.sourceId) {
    conditions.push(eq(productAnalyticsDailySnapshots.sourceId, query.sourceId));
  }

  const snapRows = await db
    .select()
    .from(productAnalyticsDailySnapshots)
    .where(and(...conditions))
    .orderBy(productAnalyticsDailySnapshots.snapshotDate);

  const runConditions = [eq(productAnalyticsSyncRuns.enterpriseId, enterpriseId)];
  if (query.sourceId) {
    runConditions.push(eq(productAnalyticsSyncRuns.sourceId, query.sourceId));
  }

  const runRows = await db
    .select()
    .from(productAnalyticsSyncRuns)
    .where(and(...runConditions))
    .orderBy(desc(productAnalyticsSyncRuns.createdAt))
    .limit(20);

  const aggregated = aggregateProductAnalyticsRows(snapRows.map(mapDaily), query.days);
  const recentRuns: ProductAnalyticsSyncRunRecord[] = runRows.map((r) => ({
    id: r.id,
    sourceId: r.sourceId,
    sourceName: sourceNameById.get(r.sourceId) ?? '未知数据源',
    triggerSource: r.triggerSource as ProductAnalyticsIngestSource,
    status: r.status as 'success' | 'failed',
    snapshotsUpserted: r.snapshotsUpserted,
    errorMessage: r.errorMessage ?? null,
    createdAt: r.createdAt.toISOString(),
  }));

  return { ...aggregated, sources, recentRuns };
}
