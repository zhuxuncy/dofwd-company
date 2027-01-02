import {
  buildCycleDecisionSnapshotInTx,
  listOperatingBacklogItems,
} from './operating-backlog-service.js';
import {
  DomainError,
  MAX_CONSECUTIVE_NODE_REVISIONS,
  MAX_NODES_PER_CYCLE,
  MAX_QA_REJECTION_ROUNDS,
  OPERATING_PLAYBOOK_EXAMPLES,
  QA_PASS_SCORE_THRESHOLD,
  type ApplyAnnotationReplanInput,
  type CreateOperatingAnnotationInput,
  type CreateOperatingGoalInput,
  type DecideOperatingNodeGateInput,
  type MembershipRole,
  type OperatingAnnotationRecord,
  type OperatingBriefingKind,
  type OperatingBriefingSeverity,
  type OperatingCompanyBriefingRecord,
  type OperatingCyclePhase,
  type OperatingCycleRecord,
  type OperatingGoalActiveCycleDigest,
  type OperatingGoalContextPayload,
  type OperatingGoalDetail,
  type OperatingGoalNextActionState,
  type OperatingGoalSummary,
  type OperatingGlobalBriefingItem,
  type OperatingHubChannelAccountDigest,
  type OperatingHubDashboard,
  type OperatingHubPlatformDigest,
  type OperatingHydratedArtifact,
  type OperatingLiveWorkforceItem,
  type OperatingNodeKind,
  type OperatingNodeRecord,
  type OperatingNodeReviewRecord,
  type OperatingPendingBossDecision,
  type OperatingPlanRevisionRecord,
  type OperatingTokenUsageSummary,
  type OperatingWatchCondition,
  type PromoteAnnotationToMemoryInput,
  type ProposeCyclePlanInput,
  type ProposedOperatingNodeInput,
  type PutOperatingNodeIntoWatchInput,
  type SubmitOperatingNodeQaReviewInput,
  type UpdateOperatingGoalInput,
  type UpdateOperatingNodeResultInput,
} from '@dofwd-company/contracts';
import {
  auditLogs,
  campaignAssets,
  campaigns,
  channelContentItems,
  channelMetricSnapshots,
  controlStops,
  creatorChannelAccounts,
  dshChatSessionBindings,
  dshConfirmationGates,
  knowledgeDocs,
  memberWorkspaceFiles,
  memberWorkspaceItems,
  modelRequests,
  operatingAnnotations,
  operatingCompanyBriefings,
  operatingCycles,
  operatingGoals,
  operatingNodeReviews,
  operatingNodes,
  operatingPlanRevisions,
  productAnalyticsDailySnapshots,
  productAnalyticsSources,
  projects,
  researchReports,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, sql } from 'drizzle-orm';
import { createExperienceMemory } from './assembly-memory-service.js';
import { recordCompanyFeedbackEvent } from './company-event-service.js';
import { getControlSnapshot, summarizeDutyCoverageHealth } from './control-service.js';
import { getProductProfile } from './product-profile-service.js';

const CHANNEL_STALE_MS = 3 * 24 * 60 * 60 * 1000;
const MICRO_PER_UNIT = 1_000_000;

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function latestIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return new Date(a).getTime() >= new Date(b).getTime() ? a : b;
}

function isStaleTimestamp(iso: string | null, nowMs: number): boolean {
  if (!iso) return true;
  return nowMs - new Date(iso).getTime() > CHANNEL_STALE_MS;
}

function formatMonthStartAndKey(now: Date): { monthStart: Date; monthKey: string } {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const monthStart = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0));
  const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
  return { monthStart, monthKey };
}

function formatDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function roundCost(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function mapCycle(row: typeof operatingCycles.$inferSelect): OperatingCycleRecord {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    goalId: row.goalId,
    cycleNo: row.cycleNo,
    stage: row.stage,
    planVersion: row.planVersion,
    summary: row.summary,
    metricsSnapshotJson: row.metricsSnapshotJson ?? {},
    decisionSnapshotJson: row.decisionSnapshotJson ?? null,
    nextReviewAt: toIso(row.nextReviewAt),
    status: row.status,
    phase: row.phase ?? (row.status === 'completed' ? 'completed' : 'producing'),
    publishedAt: toIso(row.publishedAt),
    parentCycleId: row.parentCycleId ?? null,
    startedAt: row.startedAt.toISOString(),
    endedAt: toIso(row.endedAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapNode(
  row: typeof operatingNodes.$inferSelect,
  threadIdBySession?: Map<string, string>,
): OperatingNodeRecord {
  const inputCtx = row.inputContextJson ?? {};
  const ctxThreadId = typeof inputCtx.threadId === 'string' ? inputCtx.threadId : null;
  const resolvedThreadId =
    (row.dshSessionId ? threadIdBySession?.get(row.dshSessionId) : undefined) ?? ctxThreadId;
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    goalId: row.goalId,
    cycleId: row.cycleId,
    nodeKey: row.nodeKey,
    nodeKind: row.nodeKind,
    title: row.title,
    description: row.description,
    dependsOnJson: row.dependsOnJson ?? [],
    sortOrder: row.sortOrder,
    ownerRoleKey: row.ownerRoleKey,
    status: row.status,
    inputContextJson: inputCtx,
    outputSummary: row.outputSummary,
    outputMetricsJson: row.outputMetricsJson ?? {},
    artifactRefsJson: row.artifactRefsJson ?? [],
    dshSessionId: row.dshSessionId,
    dshThreadId: resolvedThreadId ?? null,
    watchConditionJson: row.watchConditionJson ?? {},
    nextCheckAt: toIso(row.nextCheckAt),
    qaStatus: row.qaStatus ?? 'none',
    qaScore: row.qaScore ?? null,
    qaRounds: row.qaRounds ?? 0,
    gmApprovedAt: toIso(row.gmApprovedAt),
    costRmb: row.costRmb,
    tokenUsageJson: row.tokenUsageJson ?? {},
    durationMs: row.durationMs,
    revisionNo: row.revisionNo,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapNodeReview(row: typeof operatingNodeReviews.$inferSelect): OperatingNodeReviewRecord {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    goalId: row.goalId,
    cycleId: row.cycleId,
    nodeId: row.nodeId,
    roundNo: row.roundNo,
    reviewerRoleKey: row.reviewerRoleKey,
    verdict: row.verdict,
    score: row.score ?? null,
    findingsJson: row.findingsJson ?? [],
    revisionInstructions: row.revisionInstructions,
    summary: row.summary,
    dshSessionId: row.dshSessionId ?? null,
    costRmb: row.costRmb,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapCompanyBriefing(row: typeof operatingCompanyBriefings.$inferSelect): OperatingCompanyBriefingRecord {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    goalId: row.goalId,
    cycleId: row.cycleId ?? null,
    nodeId: row.nodeId ?? null,
    kind: row.kind,
    authorRoleKey: row.authorRoleKey,
    severity: row.severity,
    title: row.title,
    summary: row.summary,
    highlightsJson: row.highlightsJson ?? [],
    actionRequired: row.actionRequired,
    dedupeKey: row.dedupeKey ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapAnnotation(row: typeof operatingAnnotations.$inferSelect): OperatingAnnotationRecord {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    goalId: row.goalId,
    cycleId: row.cycleId,
    nodeId: row.nodeId,
    stance: row.stance,
    content: row.content,
    promoteAsPrinciple: row.promoteAsPrinciple,
    status: row.status,
    aiResponseJson: row.aiResponseJson ?? null,
    appliedRevisionId: row.appliedRevisionId,
    authorUserId: row.authorUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapRevision(row: typeof operatingPlanRevisions.$inferSelect): OperatingPlanRevisionRecord {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    goalId: row.goalId,
    cycleId: row.cycleId,
    fromVersion: row.fromVersion,
    toVersion: row.toVersion,
    triggerKind: row.triggerKind,
    triggerAnnotationId: row.triggerAnnotationId,
    reason: row.reason,
    diffJson: row.diffJson ?? {},
    createdByActorId: row.createdByActorId,
    createdAt: row.createdAt.toISOString(),
  };
}

function normalizeStringList(items: string[] | undefined): string[] {
  if (!items) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

async function assertEnterpriseScopeRefs(
  db: AppDatabase,
  enterpriseId: string,
  projectCodes: string[],
  channelAccountIds: string[],
): Promise<void> {
  if (projectCodes.length > 0) {
    const foundProjects = await db
      .select({ code: projects.code })
      .from(projects)
      .where(and(eq(projects.enterpriseId, enterpriseId), inArray(projects.code, projectCodes)));
    const foundSet = new Set(foundProjects.map((p) => p.code));
    const missing = projectCodes.filter((code) => !foundSet.has(code));
    if (missing.length > 0) {
      throw new DomainError('VALIDATION_ERROR', `存在不属于当前企业的项目编码：${missing.join(', ')}`, {
        operation: 'operating_hub.validate_refs',
      });
    }
  }

  if (channelAccountIds.length > 0) {
    const foundAccounts = await db
      .select({ id: creatorChannelAccounts.id })
      .from(creatorChannelAccounts)
      .where(
        and(
          eq(creatorChannelAccounts.enterpriseId, enterpriseId),
          inArray(creatorChannelAccounts.id, channelAccountIds),
        ),
      );
    const foundSet = new Set(foundAccounts.map((a) => a.id));
    const missing = channelAccountIds.filter((id) => !foundSet.has(id));
    if (missing.length > 0) {
      throw new DomainError('VALIDATION_ERROR', `存在不属于当前企业的渠道账号：${missing.join(', ')}`, {
        operation: 'operating_hub.validate_refs',
      });
    }
  }
}

export async function getOperatingHubDashboard(
  db: AppDatabase,
  enterpriseId: string,
  now = new Date(),
): Promise<OperatingHubDashboard> {
  const nowMs = now.getTime();
  const thirtyDaysAgo = new Date(nowMs - 30 * 24 * 60 * 60 * 1000);
  const thirtyDaysAgoDate = formatDateOnly(thirtyDaysAgo);
  const { monthStart, monthKey } = formatMonthStartAndKey(now);

  const [
    channelAccounts,
    contentItemStats,
    campaignRows,
    analyticsSources,
    analyticsSnapshots,
    monthModelAggRows,
    activeGoalAggRows,
    awaitingNodeRows,
    openAnnotationRows,
    pendingGateRows,
    controlSnapshot,
  ] = await Promise.all([
    db
      .select({
        id: creatorChannelAccounts.id,
        platform: creatorChannelAccounts.platform,
        displayName: creatorChannelAccounts.displayName,
        accountHandle: creatorChannelAccounts.accountHandle,
        lastSyncAt: creatorChannelAccounts.lastSyncAt,
      })
      .from(creatorChannelAccounts)
      .where(and(eq(creatorChannelAccounts.enterpriseId, enterpriseId), eq(creatorChannelAccounts.status, 'active')))
      .orderBy(asc(creatorChannelAccounts.platform), asc(creatorChannelAccounts.displayName)),
    db
      .select({
        accountId: channelContentItems.accountId,
        itemCount: sql<number>`count(*)::int`,
        views: sql<number>`coalesce(sum(${channelContentItems.views}), 0)::int`,
        likes: sql<number>`coalesce(sum(${channelContentItems.likes}), 0)::int`,
        bookmarks: sql<number>`coalesce(sum(${channelContentItems.bookmarks}), 0)::int`,
        comments: sql<number>`coalesce(sum(${channelContentItems.comments}), 0)::int`,
        shares: sql<number>`coalesce(sum(${channelContentItems.shares}), 0)::int`,
      })
      .from(channelContentItems)
      .where(eq(channelContentItems.enterpriseId, enterpriseId))
      .groupBy(channelContentItems.accountId),
    db
      .select({
        channel: campaigns.channel,
        status: campaigns.status,
        createdAt: campaigns.createdAt,
      })
      .from(campaigns)
      .where(and(eq(campaigns.enterpriseId, enterpriseId), isNull(campaigns.archivedAt))),
    db
      .select({
        id: productAnalyticsSources.id,
        lastSyncAt: productAnalyticsSources.lastSyncAt,
      })
      .from(productAnalyticsSources)
      .where(and(eq(productAnalyticsSources.enterpriseId, enterpriseId), eq(productAnalyticsSources.status, 'active'))),
    db
      .select({
        snapshotDate: productAnalyticsDailySnapshots.snapshotDate,
        visitors: productAnalyticsDailySnapshots.visitors,
        downloadClicks: productAnalyticsDailySnapshots.downloadClicks,
        newRegistrations: productAnalyticsDailySnapshots.newRegistrations,
        firstActivated: productAnalyticsDailySnapshots.firstActivated,
        dau: productAnalyticsDailySnapshots.dau,
        activationRate7d: productAnalyticsDailySnapshots.activationRate7d,
      })
      .from(productAnalyticsDailySnapshots)
      .where(
        and(
          eq(productAnalyticsDailySnapshots.enterpriseId, enterpriseId),
          gte(productAnalyticsDailySnapshots.snapshotDate, thirtyDaysAgoDate),
        ),
      )
      .orderBy(desc(productAnalyticsDailySnapshots.snapshotDate)),
    db
      .select({
        costMicroCny: sql<string>`coalesce(sum(${modelRequests.costMicroCny}), 0)::text`,
        costMicroUsd: sql<string>`coalesce(sum(${modelRequests.costMicroUsd}), 0)::text`,
        requestCount: sql<number>`count(*)::int`,
        totalTokens: sql<string>`coalesce(sum(${modelRequests.inputTokens} + ${modelRequests.outputTokens}), 0)::text`,
      })
      .from(modelRequests)
      .where(and(eq(modelRequests.enterpriseId, enterpriseId), gte(modelRequests.createdAt, monthStart))),
    db
      .select({
        goalCount: sql<number>`count(*)::int`,
        budgetCapRmb: sql<number>`coalesce(sum(${operatingGoals.budgetCapRmb}), 0)::double precision`,
        spentRmb: sql<number>`coalesce(sum(${operatingGoals.spentRmb}), 0)::double precision`,
      })
      .from(operatingGoals)
      .where(and(eq(operatingGoals.enterpriseId, enterpriseId), eq(operatingGoals.status, 'active'))),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(operatingNodes)
      .where(and(eq(operatingNodes.enterpriseId, enterpriseId), eq(operatingNodes.status, 'awaiting_human'))),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(operatingAnnotations)
      .where(and(eq(operatingAnnotations.enterpriseId, enterpriseId), eq(operatingAnnotations.status, 'open'))),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(dshConfirmationGates)
      .where(and(eq(dshConfirmationGates.enterpriseId, enterpriseId), eq(dshConfirmationGates.status, 'pending'))),
    getControlSnapshot(db, enterpriseId, now),
  ]);

  // Fetch the latest metric snapshot per active channel account in one query.
  const latestMetricByAccount = new Map<
    string,
    {
      followers: number;
      views: number;
      engagements: number;
      updatedAt: string | null;
    }
  >();
  if (channelAccounts.length > 0) {
    const accountIds = channelAccounts.map((a) => a.id);
    const snapshotRows = await db
      .select({
        accountId: channelMetricSnapshots.accountId,
        snapshotDate: channelMetricSnapshots.snapshotDate,
        followers: channelMetricSnapshots.followers,
        views: channelMetricSnapshots.views,
        likes: channelMetricSnapshots.likes,
        bookmarks: channelMetricSnapshots.bookmarks,
        comments: channelMetricSnapshots.comments,
        shares: channelMetricSnapshots.shares,
        updatedAt: channelMetricSnapshots.updatedAt,
      })
      .from(channelMetricSnapshots)
      .where(
        and(
          eq(channelMetricSnapshots.enterpriseId, enterpriseId),
          inArray(channelMetricSnapshots.accountId, accountIds),
        ),
      )
      .orderBy(desc(channelMetricSnapshots.snapshotDate), desc(channelMetricSnapshots.updatedAt));

    for (const snap of snapshotRows) {
      if (latestMetricByAccount.has(snap.accountId)) continue;
      latestMetricByAccount.set(snap.accountId, {
        followers: snap.followers,
        views: snap.views,
        engagements: snap.likes + snap.bookmarks + snap.comments + snap.shares,
        updatedAt: toIso(snap.updatedAt),
      });
    }
  }

  const contentStatByAccount = new Map(contentItemStats.map((row) => [row.accountId, row]));
  const platformMap = new Map<string, OperatingHubPlatformDigest>();
  let totalFollowers = 0;
  let totalViews = 0;
  let totalEngagements = 0;
  let syncedContentCount = 0;
  let channelsLastSyncAt: string | null = null;

  const accountDigests: OperatingHubChannelAccountDigest[] = channelAccounts.map((acc) => {
    const metric = latestMetricByAccount.get(acc.id);
    const contentAgg = contentStatByAccount.get(acc.id);
    const itemViews = Number(contentAgg?.views ?? 0);
    const itemEngagements =
      Number(contentAgg?.likes ?? 0) +
      Number(contentAgg?.bookmarks ?? 0) +
      Number(contentAgg?.comments ?? 0) +
      Number(contentAgg?.shares ?? 0);
    const followers = Number(metric?.followers ?? 0);
    const views = Math.max(Number(metric?.views ?? 0), itemViews);
    const engagements = Math.max(Number(metric?.engagements ?? 0), itemEngagements);
    const itemCount = Number(contentAgg?.itemCount ?? 0);
    const lastSyncAt = latestIso(toIso(acc.lastSyncAt), metric?.updatedAt ?? null);

    totalFollowers += followers;
    totalViews += views;
    totalEngagements += engagements;
    syncedContentCount += itemCount;
    channelsLastSyncAt = latestIso(channelsLastSyncAt, lastSyncAt);

    const existingPlat = platformMap.get(acc.platform) ?? {
      platform: acc.platform,
      accountCount: 0,
      followers: 0,
      views: 0,
      engagements: 0,
      syncedContentCount: 0,
      lastSyncAt: null,
    };
    existingPlat.accountCount += 1;
    existingPlat.followers += followers;
    existingPlat.views += views;
    existingPlat.engagements += engagements;
    existingPlat.syncedContentCount += itemCount;
    existingPlat.lastSyncAt = latestIso(existingPlat.lastSyncAt, lastSyncAt);
    platformMap.set(acc.platform, existingPlat);

    return {
      id: acc.id,
      platform: acc.platform,
      displayName: acc.displayName,
      accountHandle: acc.accountHandle,
      followers,
      views,
      engagements,
      syncedContentCount: itemCount,
      lastSyncAt,
      stale: isStaleTimestamp(lastSyncAt, nowMs),
    };
  });

  // Aggregate non-archived campaigns
  let draftCount = 0;
  let inReviewCount = 0;
  let approvedCount = 0;
  let publishedCount = 0;
  let recent30dCount = 0;
  const byChannelMap = new Map<string, { channel: string; count: number; published: number }>();

  for (const camp of campaignRows) {
    if (camp.status === 'draft') draftCount += 1;
    else if (camp.status === 'in_review') inReviewCount += 1;
    else if (camp.status === 'approved') approvedCount += 1;
    else if (camp.status === 'published') publishedCount += 1;

    if (camp.createdAt.getTime() >= thirtyDaysAgo.getTime()) {
      recent30dCount += 1;
    }

    const entry = byChannelMap.get(camp.channel) ?? { channel: camp.channel, count: 0, published: 0 };
    entry.count += 1;
    if (camp.status === 'published') entry.published += 1;
    byChannelMap.set(camp.channel, entry);
  }

  // Honest product funnel state: never fabricate 0% rates when no source or snapshot exists.
  let productLastSyncAt: string | null = null;
  for (const src of analyticsSources) {
    productLastSyncAt = latestIso(productLastSyncAt, toIso(src.lastSyncAt));
  }
  const funnelConnected = analyticsSources.length > 0 && analyticsSnapshots.length > 0;
  const productFunnelSummary = funnelConnected
    ? (() => {
        let visitors = 0;
        let downloadClicks = 0;
        let newRegistrations = 0;
        let firstActivated = 0;
        const distinctDates = new Set<string>();
        let latestDau: number | null = null;
        let latestActivationRate7d: number | null = null;

        for (const row of analyticsSnapshots) {
          distinctDates.add(row.snapshotDate);
          visitors += row.visitors ?? 0;
          downloadClicks += row.downloadClicks ?? 0;
          newRegistrations += row.newRegistrations ?? 0;
          firstActivated += row.firstActivated ?? 0;
          if (latestDau === null && row.dau !== null) latestDau = row.dau;
          if (latestActivationRate7d === null && row.activationRate7d !== null) {
            latestActivationRate7d = row.activationRate7d;
          }
        }

        return {
          visitors,
          downloadClicks,
          newRegistrations,
          firstActivated,
          latestDau,
          latestActivationRate7d,
          snapshotDays: distinctDates.size,
        };
      })()
    : null;

  const monthModelAgg = monthModelAggRows[0];
  const activeGoalAgg = activeGoalAggRows[0];

  const awaitingHumanNodes = awaitingNodeRows[0]?.count ?? 0;
  const openAnnotations = openAnnotationRows[0]?.count ?? 0;
  const pendingConfirmationGates = pendingGateRows[0]?.count ?? 0;
  const pendingPublishCampaigns = inReviewCount + approvedCount;

  const governanceHealth = summarizeDutyCoverageHealth(
    controlSnapshot.dutyCoverage,
    controlSnapshot.stops,
  );

  // REQ-070: Batch aggregate live workforce, pending boss decisions, recent briefings, and channel freshness alert.
  const [dashGoals, dashCycles, dashNodes, dashBriefings] = await Promise.all([
    db
      .select({ id: operatingGoals.id, title: operatingGoals.title, status: operatingGoals.status, channelAccountIdsJson: operatingGoals.channelAccountIdsJson })
      .from(operatingGoals)
      .where(and(eq(operatingGoals.enterpriseId, enterpriseId), eq(operatingGoals.status, 'active'))),
    db
      .select({
        id: operatingCycles.id,
        goalId: operatingCycles.goalId,
        cycleNo: operatingCycles.cycleNo,
        status: operatingCycles.status,
        phase: operatingCycles.phase,
      })
      .from(operatingCycles)
      .where(and(eq(operatingCycles.enterpriseId, enterpriseId), eq(operatingCycles.status, 'active'))),
    db
      .select({
        id: operatingNodes.id,
        goalId: operatingNodes.goalId,
        cycleId: operatingNodes.cycleId,
        title: operatingNodes.title,
        nodeKind: operatingNodes.nodeKind,
        ownerRoleKey: operatingNodes.ownerRoleKey,
        status: operatingNodes.status,
        qaStatus: operatingNodes.qaStatus,
        nextCheckAt: operatingNodes.nextCheckAt,
        updatedAt: operatingNodes.updatedAt,
      })
      .from(operatingNodes)
      .where(
        and(
          eq(operatingNodes.enterpriseId, enterpriseId),
          inArray(operatingNodes.status, ['running', 'watching', 'awaiting_human']),
        ),
      )
      .orderBy(desc(operatingNodes.updatedAt)),
    db
      .select()
      .from(operatingCompanyBriefings)
      .where(eq(operatingCompanyBriefings.enterpriseId, enterpriseId))
      .orderBy(desc(operatingCompanyBriefings.createdAt))
      .limit(15),
  ]);

  const goalTitleMap = new Map(dashGoals.map((g) => [g.id, g.title]));
  const cycleNoMap = new Map(dashCycles.map((c) => [c.id, c.cycleNo]));

  const runningItems: OperatingLiveWorkforceItem[] = [];
  const pendingBossDecisions: OperatingPendingBossDecision[] = [];
  let watchingNodeCount = 0;
  let earliestNextCheckMs: number | null = null;
  const observingGoalIds = new Set<string>();

  for (const c of dashCycles) {
    if (c.phase === 'observing') observingGoalIds.add(c.goalId);
  }

  for (const n of dashNodes) {
    const goalTitle = goalTitleMap.get(n.goalId);
    if (!goalTitle) continue;
    const cycleNo = cycleNoMap.get(n.cycleId) ?? 1;
    if (n.status === 'running') {
      runningItems.push({
        goalId: n.goalId,
        goalTitle,
        cycleId: n.cycleId,
        cycleNo,
        nodeId: n.id,
        nodeTitle: n.title,
        ownerRoleKey: n.ownerRoleKey,
        status: n.status,
        qaStatus: n.qaStatus ?? 'none',
      });
    } else if (n.status === 'watching') {
      watchingNodeCount += 1;
      observingGoalIds.add(n.goalId);
      if (n.nextCheckAt) {
        const ms = n.nextCheckAt.getTime();
        if (earliestNextCheckMs === null || ms < earliestNextCheckMs) {
          earliestNextCheckMs = ms;
        }
      }
    } else if (n.status === 'awaiting_human') {
      pendingBossDecisions.push({
        goalId: n.goalId,
        goalTitle,
        cycleId: n.cycleId,
        cycleNo,
        nodeId: n.id,
        nodeTitle: n.title,
        nodeKind: n.nodeKind,
        qaStatus: n.qaStatus ?? 'none',
        updatedAt: n.updatedAt.toISOString(),
      });
    }
  }

  const producingCycleCount = dashCycles.filter((c) => c.phase === 'producing').length;
  const observingCycleCount = dashCycles.filter((c) => c.phase === 'observing').length;

  const recentBriefings: OperatingGlobalBriefingItem[] = dashBriefings.map((b) => ({
    ...mapCompanyBriefing(b),
    goalTitle: goalTitleMap.get(b.goalId) ?? '已归档/历史目标',
  }));

  const STALE_24H_MS = 24 * 60 * 60 * 1000;
  let channelFreshnessAlert: OperatingHubDashboard['channelFreshnessAlert'] = null;
  if (observingGoalIds.size > 0 && accountDigests.length > 0) {
    const watchedAccountIds = new Set<string>();
    for (const g of dashGoals) {
      if (!observingGoalIds.has(g.id)) continue;
      for (const accId of g.channelAccountIdsJson ?? []) {
        watchedAccountIds.add(accId);
      }
    }
    const candidateAccounts =
      watchedAccountIds.size > 0
        ? accountDigests.filter((a) => watchedAccountIds.has(a.id))
        : accountDigests;
    const staleAccounts = candidateAccounts
      .map((a) => {
        const hoursSinceSync = a.lastSyncAt
          ? Math.max(0, Math.round((nowMs - new Date(a.lastSyncAt).getTime()) / (60 * 60 * 1000)))
          : null;
        return {
          id: a.id,
          platform: a.platform,
          displayName: a.displayName,
          lastSyncAt: a.lastSyncAt,
          hoursSinceSync,
          isStale24h: !a.lastSyncAt || nowMs - new Date(a.lastSyncAt).getTime() >= STALE_24H_MS,
        };
      })
      .filter((a) => a.isStale24h);

    if (staleAccounts.length > 0) {
      let oldestSyncAt: string | null = null;
      for (const a of staleAccounts) {
        if (!a.lastSyncAt) {
          oldestSyncAt = null;
          break;
        }
        if (!oldestSyncAt || new Date(a.lastSyncAt).getTime() < new Date(oldestSyncAt).getTime()) {
          oldestSyncAt = a.lastSyncAt;
        }
      }
      channelFreshnessAlert = {
        staleAccountCount: staleAccounts.length,
        observingGoalCount: observingGoalIds.size,
        oldestSyncAt,
        accounts: staleAccounts.map(({ isStale24h: _ignored, ...rest }) => rest),
      };
    }
  }

  return {
    generatedAt: now.toISOString(),
    channels: {
      accountCount: accountDigests.length,
      totalFollowers,
      totalViews,
      totalEngagements,
      syncedContentCount,
      lastSyncAt: channelsLastSyncAt,
      stale: accountDigests.length > 0 && isStaleTimestamp(channelsLastSyncAt, nowMs),
      accounts: accountDigests,
      platforms: Array.from(platformMap.values()).sort((a, b) => b.views - a.views),
    },
    content: {
      total: campaignRows.length,
      draft: draftCount,
      inReview: inReviewCount,
      approved: approvedCount,
      published: publishedCount,
      recent30d: recent30dCount,
      byChannel: Array.from(byChannelMap.values()).sort((a, b) => b.count - a.count),
    },
    productFunnel: {
      connected: funnelConnected,
      sourceCount: analyticsSources.length,
      lastSyncAt: productLastSyncAt,
      summary: productFunnelSummary,
    },
    modelSpend: {
      monthKey,
      monthCostCny: roundCost(Number(monthModelAgg?.costMicroCny ?? 0) / MICRO_PER_UNIT),
      monthCostUsd: roundCost(Number(monthModelAgg?.costMicroUsd ?? 0) / MICRO_PER_UNIT),
      monthRequestCount: monthModelAgg?.requestCount ?? 0,
      monthTotalTokens: Number(monthModelAgg?.totalTokens ?? 0),
      activeGoalCount: activeGoalAgg?.goalCount ?? 0,
      activeBudgetCapRmb: Number(activeGoalAgg?.budgetCapRmb ?? 0),
      activeSpentRmb: Number(activeGoalAgg?.spentRmb ?? 0),
    },
    todos: {
      awaitingHumanNodes,
      openAnnotations,
      pendingConfirmationGates,
      pendingPublishCampaigns,
      total: awaitingHumanNodes + openAnnotations + pendingConfirmationGates + pendingPublishCampaigns,
    },
    governanceHealth,
    liveWorkforce: {
      runningItems,
      watchingNodeCount,
      producingCycleCount,
      observingCycleCount,
      nextPatrolAt: earliestNextCheckMs ? new Date(earliestNextCheckMs).toISOString() : null,
    },
    pendingBossDecisions,
    recentBriefings,
    channelFreshnessAlert,
  };
}

export async function listOperatingGoals(
  db: AppDatabase,
  enterpriseId: string,
  opts?: { status?: string; includeArchived?: boolean },
): Promise<OperatingGoalSummary[]> {
  const conditions = [eq(operatingGoals.enterpriseId, enterpriseId)];
  if (opts?.status) {
    conditions.push(eq(operatingGoals.status, opts.status as typeof operatingGoals.$inferSelect.status));
  } else if (!opts?.includeArchived) {
    conditions.push(ne(operatingGoals.status, 'archived'));
  }

  const goals = await db
    .select()
    .from(operatingGoals)
    .where(and(...conditions))
    .orderBy(desc(operatingGoals.updatedAt), desc(operatingGoals.createdAt));

  if (goals.length === 0) return [];
  const goalIds = goals.map((g) => g.id);

  // Batch aggregate latest cycle, nodes, and open annotations to avoid N+1 queries.
  const [cycleRows, allGoalNodes, annotationAggRows] = await Promise.all([
    db
      .select()
      .from(operatingCycles)
      .where(and(eq(operatingCycles.enterpriseId, enterpriseId), inArray(operatingCycles.goalId, goalIds)))
      .orderBy(desc(operatingCycles.cycleNo)),
    db
      .select({
        id: operatingNodes.id,
        goalId: operatingNodes.goalId,
        cycleId: operatingNodes.cycleId,
        title: operatingNodes.title,
        status: operatingNodes.status,
        sortOrder: operatingNodes.sortOrder,
        watchConditionJson: operatingNodes.watchConditionJson,
        tokenUsageJson: operatingNodes.tokenUsageJson,
      })
      .from(operatingNodes)
      .where(and(eq(operatingNodes.enterpriseId, enterpriseId), inArray(operatingNodes.goalId, goalIds)))
      .orderBy(asc(operatingNodes.sortOrder)),
    db
      .select({
        goalId: operatingAnnotations.goalId,
        openCount: sql<number>`count(*)::int`,
      })
      .from(operatingAnnotations)
      .where(
        and(
          eq(operatingAnnotations.enterpriseId, enterpriseId),
          inArray(operatingAnnotations.goalId, goalIds),
          eq(operatingAnnotations.status, 'open'),
        ),
      )
      .groupBy(operatingAnnotations.goalId),
  ]);

  const cyclesByGoal = new Map<string, Array<typeof operatingCycles.$inferSelect>>();
  for (const cycle of cycleRows) {
    const arr = cyclesByGoal.get(cycle.goalId) ?? [];
    arr.push(cycle);
    cyclesByGoal.set(cycle.goalId, arr);
  }

  const nodesByCycle = new Map<string, typeof allGoalNodes>();
  const nodesByGoal = new Map<string, typeof allGoalNodes>();
  for (const node of allGoalNodes) {
    const arr = nodesByCycle.get(node.cycleId) ?? [];
    arr.push(node);
    nodesByCycle.set(node.cycleId, arr);
    const gArr = nodesByGoal.get(node.goalId) ?? [];
    gArr.push(node);
    nodesByGoal.set(node.goalId, gArr);
  }

  const openAnnotationByGoal = new Map(annotationAggRows.map((row) => [row.goalId, row.openCount]));
  const nowMs = Date.now();

  return goals.map((goal) => {
    const goalCycles = cyclesByGoal.get(goal.id) ?? [];
    const latestCycle = goalCycles[0] ?? null;
    const cycleNodes = latestCycle ? nodesByCycle.get(latestCycle.id) ?? [] : [];
    const total = cycleNodes.length;
    const completed = cycleNodes.filter((n) => n.status === 'completed' || n.status === 'skipped').length;
    const awaitingNode = cycleNodes.find((n) => n.status === 'awaiting_human');
    const runningNode = cycleNodes.find((n) => n.status === 'running');
    const failedNode = cycleNodes.find((n) => n.status === 'failed');
    const revisionNode = cycleNodes.find((n) => n.status === 'needs_revision');
    const pendingNode = cycleNodes.find((n) => n.status === 'pending');
    const awaitingHuman = cycleNodes.filter((n) => n.status === 'awaiting_human').length;

    const activeCycles: OperatingGoalActiveCycleDigest[] = goalCycles
      .filter((c) => c.status === 'active')
      .map((c) => {
        const cNodes = nodesByCycle.get(c.id) ?? [];
        const watchNode = cNodes.find((n) => n.status === 'watching');
        const cond = watchNode?.watchConditionJson;
        const obsDays = cond?.observationDays ?? (goal.reviewIntervalDays > 0 ? goal.reviewIntervalDays : 7);
        const pubMs = c.publishedAt
          ? c.publishedAt.getTime()
          : cond?.publishedAt
            ? new Date(cond.publishedAt).getTime()
            : null;
        const elapsedDays =
          pubMs && !Number.isNaN(pubMs) ? Math.max(0, Math.floor((nowMs - pubMs) / (24 * 60 * 60 * 1000))) : null;
        const watchProgressText =
          c.phase === 'observing' || watchNode
            ? cond?.type === 'await_publish_url'
              ? '等发布链接'
              : elapsedDays !== null
                ? `观察 T+${elapsedDays}/${obsDays}`
                : '观察数据中'
            : null;
        return {
          id: c.id,
          cycleNo: c.cycleNo,
          stage: c.stage,
          status: c.status,
          phase: c.phase ?? 'producing',
          planVersion: c.planVersion,
          parentCycleId: c.parentCycleId ?? null,
          publishedAt: toIso(c.publishedAt),
          nextReviewAt: toIso(c.nextReviewAt),
          completedNodes: cNodes.filter((n) => n.status === 'completed' || n.status === 'skipped').length,
          totalNodes: cNodes.length,
          runningNodes: cNodes.filter((n) => n.status === 'running').length,
          awaitingNodes: cNodes.filter((n) => n.status === 'awaiting_human').length,
          watchingNodes: cNodes.filter((n) => n.status === 'watching').length,
          observationDays: watchNode ? obsDays : null,
          elapsedDays,
          watchProgressText,
        };
      });

    const tokenUsage: OperatingTokenUsageSummary = {
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      unpricedRequests: 0,
    };
    for (const n of nodesByGoal.get(goal.id) ?? []) {
      const u = n.tokenUsageJson ?? {};
      tokenUsage.requests += Number(u.requests ?? 0);
      tokenUsage.inputTokens += Number(u.inputTokens ?? 0);
      tokenUsage.outputTokens += Number(u.outputTokens ?? 0);
      tokenUsage.unpricedRequests += Number(u.unpricedRequests ?? 0);
    }

    let nextActionState: OperatingGoalNextActionState = 'idle';
    let actionHeadline = '待启动首轮自主运转';
    let activeNodeId: string | null = null;

    if (goal.status === 'paused') {
      nextActionState = 'paused';
      actionHeadline =
        goal.spentRmb >= goal.budgetCapRmb
          ? '已达预算上限，自动暂停'
          : awaitingNode
            ? `已暂停（卡点：${awaitingNode.title}）`
            : '目标已暂停';
      activeNodeId = awaitingNode?.id ?? failedNode?.id ?? runningNode?.id ?? null;
    } else if (goal.status === 'completed' || goal.status === 'archived') {
      nextActionState = 'completed';
      actionHeadline = goal.status === 'completed' ? '目标已完成' : '已归档';
    } else if (awaitingNode) {
      nextActionState = 'awaiting_human';
      actionHeadline = `待你拍板：${awaitingNode.title}`;
      activeNodeId = awaitingNode.id;
    } else if (runningNode) {
      nextActionState = 'running';
      actionHeadline = `AI 运转中：${runningNode.title}`;
      activeNodeId = runningNode.id;
    } else if (cycleNodes.some((n) => n.status === 'watching')) {
      const watchNode = cycleNodes.find((n) => n.status === 'watching')!;
      const cond = watchNode.watchConditionJson;
      nextActionState = 'running';
      if (cond?.type === 'await_publish_url') {
        actionHeadline = '观察巡检中：等待发布并回填真实链接';
      } else if (cond?.type === 'await_observation_window') {
        actionHeadline = `观察巡检中：等待 ${cond.observationDays ?? 7} 天数据观察窗`;
      } else {
        const rawReason = (cond?.waitingReason || watchNode.title).trim();
        actionHeadline = `观察巡检中：${rawReason.length > 36 ? `${rawReason.slice(0, 36)}…` : rawReason}`;
      }
      activeNodeId = watchNode.id;
    } else if (latestCycle && latestCycle.stage === 'plan' && total === 0) {
      nextActionState = 'running';
      actionHeadline = `总控正在规划第 ${latestCycle.cycleNo} 轮节点…`;
    } else if (failedNode) {
      nextActionState = 'awaiting_human';
      actionHeadline = `执行失败待处理：${failedNode.title}`;
      activeNodeId = failedNode.id;
    } else if (revisionNode) {
      nextActionState = 'idle';
      actionHeadline = `待按批注重跑：${revisionNode.title}`;
      activeNodeId = revisionNode.id;
    } else if (total > 0 && completed === total && latestCycle) {
      nextActionState = 'completed';
      actionHeadline = `第 ${latestCycle.cycleNo} 轮已全部完成`;
      activeNodeId = cycleNodes[cycleNodes.length - 1]?.id ?? null;
    } else if (pendingNode) {
      nextActionState = 'idle';
      actionHeadline = `待推进：${pendingNode.title}`;
      activeNodeId = pendingNode.id;
    }

    return {
      id: goal.id,
      enterpriseId: goal.enterpriseId,
      title: goal.title,
      objective: goal.objective,
      kpisJson: goal.kpisJson ?? [],
      projectCodesJson: goal.projectCodesJson ?? [],
      channelAccountIdsJson: goal.channelAccountIdsJson ?? [],
      budgetCapRmb: goal.budgetCapRmb,
      spentRmb: goal.spentRmb,
      reviewIntervalDays: goal.reviewIntervalDays,
      rollingIntervalDays: goal.rollingIntervalDays ?? 3,
      maxConcurrentCycles: goal.maxConcurrentCycles ?? 2,
      controlMode: goal.controlMode,
      principlesJson: goal.principlesJson ?? [],
      status: goal.status,
      createdByUserId: goal.createdByUserId,
      createdAt: goal.createdAt.toISOString(),
      updatedAt: goal.updatedAt.toISOString(),
      latestCycle: latestCycle
        ? {
            id: latestCycle.id,
            cycleNo: latestCycle.cycleNo,
            stage: latestCycle.stage,
            planVersion: latestCycle.planVersion,
            status: latestCycle.status,
            phase: latestCycle.phase ?? 'producing',
            publishedAt: toIso(latestCycle.publishedAt),
            nextReviewAt: toIso(latestCycle.nextReviewAt),
          }
        : null,
      activeCycles,
      tokenUsage,
      nodeCounts: { total, completed, awaitingHuman },
      openAnnotationCount: openAnnotationByGoal.get(goal.id) ?? 0,
      nextActionState,
      actionHeadline,
      activeNodeId,
    };
  });
}

export async function getOperatingGoalDetail(
  db: AppDatabase,
  enterpriseId: string,
  goalId: string,
): Promise<OperatingGoalDetail> {
  const [goal] = await db
    .select()
    .from(operatingGoals)
    .where(and(eq(operatingGoals.id, goalId), eq(operatingGoals.enterpriseId, enterpriseId)));
  if (!goal) {
    throw new DomainError('NOT_FOUND', '未找到对应的经营目标', {
      operation: 'operating_hub.goal.get',
    });
  }

  const [cycles, nodes, annotations, revisions, reviews, briefings] = await Promise.all([
    db
      .select()
      .from(operatingCycles)
      .where(and(eq(operatingCycles.enterpriseId, enterpriseId), eq(operatingCycles.goalId, goalId)))
      .orderBy(desc(operatingCycles.cycleNo)),
    db
      .select()
      .from(operatingNodes)
      .where(and(eq(operatingNodes.enterpriseId, enterpriseId), eq(operatingNodes.goalId, goalId)))
      .orderBy(asc(operatingNodes.sortOrder), asc(operatingNodes.createdAt)),
    db
      .select()
      .from(operatingAnnotations)
      .where(and(eq(operatingAnnotations.enterpriseId, enterpriseId), eq(operatingAnnotations.goalId, goalId)))
      .orderBy(desc(operatingAnnotations.createdAt)),
    db
      .select()
      .from(operatingPlanRevisions)
      .where(and(eq(operatingPlanRevisions.enterpriseId, enterpriseId), eq(operatingPlanRevisions.goalId, goalId)))
      .orderBy(desc(operatingPlanRevisions.toVersion), desc(operatingPlanRevisions.createdAt)),
    db
      .select()
      .from(operatingNodeReviews)
      .where(and(eq(operatingNodeReviews.enterpriseId, enterpriseId), eq(operatingNodeReviews.goalId, goalId)))
      .orderBy(desc(operatingNodeReviews.createdAt)),
    db
      .select()
      .from(operatingCompanyBriefings)
      .where(and(eq(operatingCompanyBriefings.enterpriseId, enterpriseId), eq(operatingCompanyBriefings.goalId, goalId)))
      .orderBy(desc(operatingCompanyBriefings.createdAt))
      .limit(100),
  ]);

  const sessionIds = Array.from(
    new Set(nodes.map((n) => n.dshSessionId).filter((s): s is string => Boolean(s))),
  );
  const threadIdBySession = new Map<string, string>();
  if (sessionIds.length > 0) {
    const bindingRows = await db
      .select({ id: dshChatSessionBindings.id, dshSessionId: dshChatSessionBindings.dshSessionId })
      .from(dshChatSessionBindings)
      .where(
        and(
          eq(dshChatSessionBindings.enterpriseId, enterpriseId),
          inArray(dshChatSessionBindings.dshSessionId, sessionIds),
        ),
      );
    for (const row of bindingRows) {
      threadIdBySession.set(row.dshSessionId, row.id);
    }
  }

  const tokenUsage: OperatingTokenUsageSummary = {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    unpricedRequests: 0,
  };
  for (const n of nodes) {
    const u = n.tokenUsageJson ?? {};
    tokenUsage.requests += Number(u.requests ?? 0);
    tokenUsage.inputTokens += Number(u.inputTokens ?? 0);
    tokenUsage.outputTokens += Number(u.outputTokens ?? 0);
    tokenUsage.unpricedRequests += Number(u.unpricedRequests ?? 0);
  }

  return {
    id: goal.id,
    enterpriseId: goal.enterpriseId,
    title: goal.title,
    objective: goal.objective,
    kpisJson: goal.kpisJson ?? [],
    projectCodesJson: goal.projectCodesJson ?? [],
    channelAccountIdsJson: goal.channelAccountIdsJson ?? [],
    budgetCapRmb: goal.budgetCapRmb,
    spentRmb: goal.spentRmb,
    reviewIntervalDays: goal.reviewIntervalDays,
    rollingIntervalDays: goal.rollingIntervalDays ?? 3,
    maxConcurrentCycles: goal.maxConcurrentCycles ?? 2,
    controlMode: goal.controlMode,
    principlesJson: goal.principlesJson ?? [],
    status: goal.status,
    createdByUserId: goal.createdByUserId,
    createdAt: goal.createdAt.toISOString(),
    updatedAt: goal.updatedAt.toISOString(),
    tokenUsage,
    cycles: cycles.map(mapCycle),
    nodes: nodes.map((n) => mapNode(n, threadIdBySession)),
    annotations: annotations.map(mapAnnotation),
    revisions: revisions.map(mapRevision),
    reviews: reviews.map(mapNodeReview),
    briefings: briefings.map(mapCompanyBriefing),
  };
}

export async function createOperatingGoal(
  db: AppDatabase,
  enterpriseId: string,
  userId: string,
  input: CreateOperatingGoalInput,
): Promise<OperatingGoalDetail> {
  const projectCodes = normalizeStringList(input.projectCodes);
  const channelAccountIds = normalizeStringList(input.channelAccountIds);
  const principles = normalizeStringList(input.principles);

  await assertEnterpriseScopeRefs(db, enterpriseId, projectCodes, channelAccountIds);

  const [created] = await db
    .insert(operatingGoals)
    .values({
      enterpriseId,
      title: input.title,
      objective: input.objective,
      kpisJson: input.kpis ?? [],
      projectCodesJson: projectCodes,
      channelAccountIdsJson: channelAccountIds,
      budgetCapRmb: input.budgetCapRmb,
      spentRmb: 0,
      reviewIntervalDays: input.reviewIntervalDays,
      rollingIntervalDays: input.rollingIntervalDays ?? 3,
      maxConcurrentCycles: input.maxConcurrentCycles ?? 2,
      controlMode: input.controlMode,
      principlesJson: principles,
      status: 'active',
      createdByUserId: userId,
    })
    .returning();

  if (!created) {
    throw new DomainError('PERMANENT_FAILURE', '创建经营目标失败', {
      operation: 'operating_hub.goal.create',
    });
  }

  await db.insert(auditLogs).values({
    enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: userId,
    action: 'operating_hub.goal.create',
    targetType: 'operating_goal',
    targetId: created.id,
    outcome: 'allowed',
    metadataJson: {
      title: created.title,
      controlMode: created.controlMode,
      budgetCapRmb: created.budgetCapRmb,
      reviewIntervalDays: created.reviewIntervalDays,
    },
  });

  return getOperatingGoalDetail(db, enterpriseId, created.id);
}

export async function updateOperatingGoal(
  db: AppDatabase,
  enterpriseId: string,
  goalId: string,
  userId: string,
  patch: UpdateOperatingGoalInput,
): Promise<OperatingGoalDetail> {
  const [existing] = await db
    .select()
    .from(operatingGoals)
    .where(and(eq(operatingGoals.id, goalId), eq(operatingGoals.enterpriseId, enterpriseId)));
  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应的经营目标', {
      operation: 'operating_hub.goal.update',
    });
  }

  const nextProjectCodes = patch.projectCodes !== undefined ? normalizeStringList(patch.projectCodes) : undefined;
  const nextChannelIds =
    patch.channelAccountIds !== undefined ? normalizeStringList(patch.channelAccountIds) : undefined;

  if (nextProjectCodes || nextChannelIds) {
    await assertEnterpriseScopeRefs(
      db,
      enterpriseId,
      nextProjectCodes ?? [],
      nextChannelIds ?? [],
    );
  }

  const updateSet: Partial<typeof operatingGoals.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (patch.title !== undefined) updateSet.title = patch.title;
  if (patch.objective !== undefined) updateSet.objective = patch.objective;
  if (patch.kpis !== undefined) updateSet.kpisJson = patch.kpis;
  if (nextProjectCodes !== undefined) updateSet.projectCodesJson = nextProjectCodes;
  if (nextChannelIds !== undefined) updateSet.channelAccountIdsJson = nextChannelIds;
  if (patch.budgetCapRmb !== undefined) updateSet.budgetCapRmb = patch.budgetCapRmb;
  if (patch.reviewIntervalDays !== undefined) updateSet.reviewIntervalDays = patch.reviewIntervalDays;
  if (patch.rollingIntervalDays !== undefined) updateSet.rollingIntervalDays = patch.rollingIntervalDays;
  if (patch.maxConcurrentCycles !== undefined) updateSet.maxConcurrentCycles = patch.maxConcurrentCycles;
  if (patch.controlMode !== undefined) updateSet.controlMode = patch.controlMode;
  if (patch.principles !== undefined) updateSet.principlesJson = normalizeStringList(patch.principles);
  if (patch.status !== undefined) updateSet.status = patch.status;

  await db
    .update(operatingGoals)
    .set(updateSet)
    .where(and(eq(operatingGoals.id, goalId), eq(operatingGoals.enterpriseId, enterpriseId)));

  await db.insert(auditLogs).values({
    enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: userId,
    action: 'operating_hub.goal.update',
    targetType: 'operating_goal',
    targetId: goalId,
    outcome: 'allowed',
    metadataJson: {
      changedFields: Object.keys(patch),
      status: patch.status ?? existing.status,
    },
  });

  return getOperatingGoalDetail(db, enterpriseId, goalId);
}

/**
 * Permanently deletes a non-active operating goal with no running nodes,
 * cleaning up hidden operating_hub DSH session bindings in the same transaction.
 */
export async function deleteOperatingGoal(
  db: AppDatabase,
  enterpriseId: string,
  goalId: string,
  userId: string,
): Promise<{ deletedGoalId: string; cleanedSessionBindings: number }> {
  const cleanedSessionBindings = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(operatingGoals)
      .where(and(eq(operatingGoals.id, goalId), eq(operatingGoals.enterpriseId, enterpriseId)));
    if (!existing) {
      throw new DomainError('NOT_FOUND', '未找到对应的经营目标', {
        operation: 'operating_hub.goal.delete',
      });
    }
    if (existing.status === 'active') {
      throw new DomainError('CONFLICT', '进行中的目标请先暂停或归档后再彻底删除', {
        operation: 'operating_hub.goal.delete',
      });
    }

    const [nodes, cycles, reviewRows] = await Promise.all([
      tx
        .select({
          status: operatingNodes.status,
          dshSessionId: operatingNodes.dshSessionId,
          inputContextJson: operatingNodes.inputContextJson,
        })
        .from(operatingNodes)
        .where(and(eq(operatingNodes.goalId, goalId), eq(operatingNodes.enterpriseId, enterpriseId))),
      tx
        .select({ metricsSnapshotJson: operatingCycles.metricsSnapshotJson })
        .from(operatingCycles)
        .where(and(eq(operatingCycles.goalId, goalId), eq(operatingCycles.enterpriseId, enterpriseId))),
      tx
        .select({ dshSessionId: operatingNodeReviews.dshSessionId })
        .from(operatingNodeReviews)
        .where(and(eq(operatingNodeReviews.goalId, goalId), eq(operatingNodeReviews.enterpriseId, enterpriseId))),
    ]);

    if (nodes.some((n) => n.status === 'running')) {
      throw new DomainError('CONFLICT', '存在正在执行的节点，请先中止重置后再删除', {
        operation: 'operating_hub.goal.delete',
      });
    }

    const sessionIdSet = new Set<string>();
    for (const r of reviewRows) {
      if (r.dshSessionId) sessionIdSet.add(r.dshSessionId);
    }
    for (const node of nodes) {
      if (node.dshSessionId) sessionIdSet.add(node.dshSessionId);
      const prevIds = (node.inputContextJson as Record<string, unknown> | null)?.previousDshSessionIds;
      if (Array.isArray(prevIds)) {
        for (const sid of prevIds) {
          if (typeof sid === 'string' && sid.trim()) sessionIdSet.add(sid);
        }
      }
    }
    for (const cycle of cycles) {
      const snap = cycle.metricsSnapshotJson as Record<string, unknown> | null;
      const planningSession = snap?.planningSession as Record<string, unknown> | null | undefined;
      const nestedSid = planningSession?.dshSessionId;
      if (typeof nestedSid === 'string' && nestedSid.trim()) {
        sessionIdSet.add(nestedSid);
      }
      const legacySid = snap?.planningDshSessionId;
      if (typeof legacySid === 'string' && legacySid.trim()) {
        sessionIdSet.add(legacySid);
      }
      const prevPlanSids = snap?.previousPlanningSessionIds;
      if (Array.isArray(prevPlanSids)) {
        for (const sid of prevPlanSids) {
          if (typeof sid === 'string' && sid.trim()) sessionIdSet.add(sid);
        }
      }
    }
    const sessionIds = [...sessionIdSet];

    let cleaned = 0;
    if (sessionIds.length > 0) {
      const removedBindings = await tx
        .delete(dshChatSessionBindings)
        .where(
          and(
            eq(dshChatSessionBindings.enterpriseId, enterpriseId),
            eq(dshChatSessionBindings.roomKind, 'operating_hub'),
            inArray(dshChatSessionBindings.dshSessionId, sessionIds),
          ),
        )
        .returning({ id: dshChatSessionBindings.id });
      cleaned = removedBindings.length;
    }

    await tx
      .delete(operatingGoals)
      .where(and(eq(operatingGoals.id, goalId), eq(operatingGoals.enterpriseId, enterpriseId)));

    await tx.insert(auditLogs).values({
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: userId,
      action: 'operating_hub.goal.delete',
      targetType: 'operating_goal',
      targetId: goalId,
      outcome: 'allowed',
      metadataJson: {
        title: existing.title,
        previousStatus: existing.status,
        cleanedSessionBindings: cleaned,
      },
    });

    return cleaned;
  });

  return { deletedGoalId: goalId, cleanedSessionBindings };
}

/**
 * Safely aborts or resets a stuck/failed/awaiting node back to pending so it can be re-run.
 */
export async function resetOperatingNode(
  db: AppDatabase,
  enterpriseId: string,
  nodeId: string,
  userId: string,
  reason?: string,
): Promise<OperatingNodeRecord> {
  const [existing] = await db
    .select()
    .from(operatingNodes)
    .where(and(eq(operatingNodes.id, nodeId), eq(operatingNodes.enterpriseId, enterpriseId)));
  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应的经营节点', {
      operation: 'operating_hub.node.reset',
    });
  }
  if (
    existing.status !== 'running' &&
    existing.status !== 'watching' &&
    existing.status !== 'failed' &&
    existing.status !== 'needs_revision' &&
    existing.status !== 'awaiting_human'
  ) {
    throw new DomainError('CONFLICT', '已完成或已跳过的节点不支持直接重置', {
      operation: 'operating_hub.node.reset',
    });
  }

  const cleanReason = reason?.trim() || '人工中止并重置';
  const nextMetrics = {
    ...(existing.outputMetricsJson ?? {}),
    lastResetAt: new Date().toISOString(),
    lastResetReason: cleanReason,
  };

  const [updated] = await db.transaction(async (tx) => {
    if (existing.dshSessionId) {
      await tx
        .delete(dshChatSessionBindings)
        .where(
          and(
            eq(dshChatSessionBindings.enterpriseId, enterpriseId),
            eq(dshChatSessionBindings.roomKind, 'operating_hub'),
            eq(dshChatSessionBindings.dshSessionId, existing.dshSessionId),
          ),
        );
    }

    const rows = await tx
      .update(operatingNodes)
      .set({
        status: 'pending',
        dshSessionId: null,
        outputMetricsJson: nextMetrics,
        updatedAt: new Date(),
      })
      .where(and(eq(operatingNodes.id, nodeId), eq(operatingNodes.enterpriseId, enterpriseId)))
      .returning();

    await tx.insert(auditLogs).values({
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: userId,
      action: 'operating_hub.node.reset',
      targetType: 'operating_node',
      targetId: nodeId,
      outcome: 'allowed',
      reason: cleanReason,
      metadataJson: {
        previousStatus: existing.status,
        nodeKey: existing.nodeKey,
        clearedDshSessionId: Boolean(existing.dshSessionId),
      },
    });

    return rows;
  });

  return mapNode(updated!);
}

/* --- REQ-065 Phase 2: Pure DAG Validation, Hard Guards, Cycle Planning & Node Execution --- */

export function validateNodePlanGraph(nodes: readonly ProposedOperatingNodeInput[]): void {
  if (nodes.length < 1 || nodes.length > MAX_NODES_PER_CYCLE) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `单轮节点数量须在 1 到 ${MAX_NODES_PER_CYCLE} 个之间（当前 ${nodes.length} 个）`,
      { operation: 'operating_hub.plan.validate' },
    );
  }

  const keySet = new Set<string>();
  const adjacency = new Map<string, string[]>();
  for (const node of nodes) {
    if (keySet.has(node.nodeKey)) {
      throw new DomainError('VALIDATION_ERROR', `节点 nodeKey 重复：${node.nodeKey}`, {
        operation: 'operating_hub.plan.validate',
      });
    }
    keySet.add(node.nodeKey);
  }

  for (const node of nodes) {
    const deps = node.dependsOn ?? [];
    for (const dep of deps) {
      if (dep === node.nodeKey) {
        throw new DomainError('VALIDATION_ERROR', `节点 ${node.nodeKey} 不能依赖自身`, {
          operation: 'operating_hub.plan.validate',
        });
      }
      if (!keySet.has(dep)) {
        throw new DomainError('VALIDATION_ERROR', `节点 ${node.nodeKey} 依赖了不存在的节点：${dep}`, {
          operation: 'operating_hub.plan.validate',
        });
      }
    }
    adjacency.set(node.nodeKey, [...deps]);
  }

  // DFS cycle detection (0=unvisited, 1=visiting, 2=done)
  const color = new Map<string, number>();
  const visit = (key: string) => {
    const state = color.get(key) ?? 0;
    if (state === 1) {
      throw new DomainError('VALIDATION_ERROR', `节点依赖存在循环，涉及节点：${key}`, {
        operation: 'operating_hub.plan.validate',
      });
    }
    if (state === 2) return;
    color.set(key, 1);
    for (const dep of adjacency.get(key) ?? []) {
      visit(dep);
    }
    color.set(key, 2);
  };
  for (const key of keySet) {
    visit(key);
  }
}

export function assertNodeDependenciesSatisfied(
  cycleNodes: ReadonlyArray<{ nodeKey: string; title: string; status: string }>,
  targetNode: { nodeKey: string; dependsOnJson: string[] },
): void {
  const deps = targetNode.dependsOnJson ?? [];
  if (deps.length === 0) return;
  const byKey = new Map(cycleNodes.map((n) => [n.nodeKey, n]));
  const blocking: string[] = [];
  for (const depKey of deps) {
    const dep = byKey.get(depKey);
    if (!dep || (dep.status !== 'completed' && dep.status !== 'skipped')) {
      blocking.push(dep ? `${dep.title}（当前：${dep.status}）` : depKey);
    }
  }
  if (blocking.length > 0) {
    throw new DomainError(
      'CONFLICT',
      `前置依赖尚未完成或待人工确认，暂不能执行此节点：${blocking.join('、')}`,
      { operation: 'operating_hub.node.dependencies' },
    );
  }
}

export async function assertOperatingHubGuards(
  db: AppDatabase,
  enterpriseId: string,
  goal: typeof operatingGoals.$inferSelect,
  actorId = 'system',
): Promise<void> {
  const activeStops = await db
    .select({
      projectScope: controlStops.projectScope,
      mode: controlStops.mode,
      reason: controlStops.reason,
    })
    .from(controlStops)
    .where(and(eq(controlStops.enterpriseId, enterpriseId), eq(controlStops.active, true)));

  const projectCodes = goal.projectCodesJson ?? [];
  const hitStop = activeStops.find(
    (s) => s.projectScope === '*' || projectCodes.includes(s.projectScope),
  );
  if (hitStop) {
    throw new DomainError(
      'FORBIDDEN',
      `当前存在生效中的紧急停派 / 接管（范围：${hitStop.projectScope}，原因：${hitStop.reason}），已阻断自主推进`,
      { operation: 'operating_hub.guard.stop' },
    );
  }

  if (goal.status !== 'active') {
    throw new DomainError(
      'CONFLICT',
      `经营目标当前处于「${goal.status}」状态，请先恢复为进行中再继续执行`,
      { operation: 'operating_hub.guard.status' },
    );
  }

  if (goal.spentRmb >= goal.budgetCapRmb) {
    await db
      .update(operatingGoals)
      .set({ status: 'paused', updatedAt: new Date() })
      .where(and(eq(operatingGoals.id, goal.id), eq(operatingGoals.enterpriseId, enterpriseId)));
    await db.insert(auditLogs).values({
      enterpriseId,
      scope: 'enterprise',
      actorType: 'system',
      actorId,
      action: 'operating_hub.budget_fuse_tripped',
      targetType: 'operating_goal',
      targetId: goal.id,
      outcome: 'denied',
      reason: `预算已耗尽（${goal.spentRmb}/${goal.budgetCapRmb} RMB），自动熔断暂停`,
      metadataJson: { spentRmb: goal.spentRmb, budgetCapRmb: goal.budgetCapRmb },
    });
    throw new DomainError(
      'QUOTA_EXCEEDED',
      `该经营目标预算已达上限（¥${goal.spentRmb.toFixed(2)} / ¥${goal.budgetCapRmb.toFixed(2)}），已自动熔断暂停`,
      { operation: 'operating_hub.guard.budget' },
    );
  }
}

export interface RollingCycleTriggerResult {
  shouldStart: boolean;
  sourceCycleId?: string;
  elapsedDays?: number;
  reason?: string;
}

/**
 * Pure REQ-070 decision helper: decides whether an observing goal should automatically
 * spin up the next rolling parallel cycle without piling up un-published drafts.
 */
export function evaluateRollingCycleTrigger(input: {
  goalStatus: string;
  rollingIntervalDays: number;
  maxConcurrentCycles: number;
  budgetRemainingRmb: number;
  activeCycles: Array<{
    id: string;
    cycleNo: number;
    phase: OperatingCyclePhase;
    publishedAt: Date | string | null;
  }>;
  now: Date;
}): RollingCycleTriggerResult {
  if (input.goalStatus !== 'active') {
    return { shouldStart: false, reason: '目标未处于进行中状态' };
  }
  if (input.rollingIntervalDays <= 0) {
    return { shouldStart: false, reason: '已关闭自动滚动排期' };
  }
  if (input.budgetRemainingRmb <= 0) {
    return { shouldStart: false, reason: '预算已耗尽' };
  }
  if (input.activeCycles.length >= input.maxConcurrentCycles) {
    return { shouldStart: false, reason: `已达最大并发活跃轮次上限（${input.maxConcurrentCycles} 轮）` };
  }
  if (input.activeCycles.some((c) => c.phase === 'producing')) {
    return { shouldStart: false, reason: '当前仍有未发布完成的生产轮次' };
  }

  const observing = input.activeCycles
    .filter((c) => c.phase === 'observing' && c.publishedAt)
    .sort((a, b) => b.cycleNo - a.cycleNo)[0];
  if (!observing || !observing.publishedAt) {
    return { shouldStart: false, reason: '暂无已发布进入观察期的轮次' };
  }

  const pubDate =
    observing.publishedAt instanceof Date ? observing.publishedAt : new Date(observing.publishedAt);
  if (Number.isNaN(pubDate.getTime())) {
    return { shouldStart: false, reason: '观察起始时间无效' };
  }

  const elapsedMs = input.now.getTime() - pubDate.getTime();
  const elapsedDays = elapsedMs / (24 * 60 * 60 * 1000);
  if (elapsedDays < input.rollingIntervalDays) {
    return {
      shouldStart: false,
      elapsedDays: Math.max(0, Math.floor(elapsedDays)),
      reason: `距上一轮发布未满 ${input.rollingIntervalDays} 天`,
    };
  }

  return {
    shouldStart: true,
    sourceCycleId: observing.id,
    elapsedDays: Math.floor(elapsedDays),
  };
}

export async function startOperatingCycle(
  db: AppDatabase,
  enterpriseId: string,
  goalId: string,
  userId: string,
  opts?: { forceNew?: boolean; parentCycleId?: string | null; rolling?: boolean },
): Promise<{ goal: typeof operatingGoals.$inferSelect; cycle: OperatingCycleRecord; created: boolean }> {
  const [goal] = await db
    .select()
    .from(operatingGoals)
    .where(and(eq(operatingGoals.id, goalId), eq(operatingGoals.enterpriseId, enterpriseId)));
  if (!goal) {
    throw new DomainError('NOT_FOUND', '未找到对应的经营目标', { operation: 'operating_hub.cycle.start' });
  }
  await assertOperatingHubGuards(db, enterpriseId, goal, userId);

  const existingCycles = await db
    .select()
    .from(operatingCycles)
    .where(and(eq(operatingCycles.enterpriseId, enterpriseId), eq(operatingCycles.goalId, goalId)))
    .orderBy(desc(operatingCycles.cycleNo));

  const activeCycles = existingCycles.filter((c) => c.status === 'active');
  const activeCycle = activeCycles[0];

  if (opts?.rolling) {
    const maxConcurrent = goal.maxConcurrentCycles ?? 2;
    if (activeCycles.length >= maxConcurrent) {
      throw new DomainError(
        'CONFLICT',
        `当前活跃轮次已达并发上限（${activeCycles.length}/${maxConcurrent}），请等待已有轮次结项后再开启新批`,
        { operation: 'operating_hub.cycle.rolling' },
      );
    }
    if (activeCycles.some((c) => c.phase === 'producing')) {
      throw new DomainError(
        'CONFLICT',
        '当前已有正在生产中尚未外发的轮次，请先完成本批发布后再开启下一批',
        { operation: 'operating_hub.cycle.rolling' },
      );
    }
  } else if (activeCycle && !opts?.forceNew) {
    return { goal, cycle: mapCycle(activeCycle), created: false };
  }

  const inferredParentId =
    opts?.parentCycleId ??
    activeCycles.find((c) => c.phase === 'observing')?.id ??
    existingCycles[0]?.id ??
    null;
  const nextCycleNo = (existingCycles[0]?.cycleNo ?? 0) + 1;
  const now = new Date();
  const nextReviewAt =
    goal.reviewIntervalDays > 0
      ? new Date(now.getTime() + goal.reviewIntervalDays * 24 * 60 * 60 * 1000)
      : null;

  const [created] = await db
    .insert(operatingCycles)
    .values({
      enterpriseId,
      goalId,
      cycleNo: nextCycleNo,
      stage: 'plan',
      planVersion: 1,
      summary: '',
      metricsSnapshotJson: {},
      nextReviewAt,
      status: 'active',
      phase: 'producing',
      parentCycleId: inferredParentId,
      startedAt: now,
    })
    .returning();
  if (!created) {
    throw new DomainError('PERMANENT_FAILURE', '创建经营轮次失败', { operation: 'operating_hub.cycle.start' });
  }

  await db.insert(auditLogs).values({
    enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: userId,
    action: opts?.rolling ? 'operating_hub.cycle.rolling_start' : 'operating_hub.cycle.start',
    targetType: 'operating_cycle',
    targetId: created.id,
    outcome: 'allowed',
    metadataJson: { goalId, cycleNo: nextCycleNo, parentCycleId: inferredParentId },
  });

  return { goal, cycle: mapCycle(created), created: true };
}

export async function updateCycleMetricsSnapshot(
  db: AppDatabase,
  enterpriseId: string,
  cycleId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const [cycle] = await db
    .select()
    .from(operatingCycles)
    .where(and(eq(operatingCycles.id, cycleId), eq(operatingCycles.enterpriseId, enterpriseId)));
  if (!cycle) return;
  await db
    .update(operatingCycles)
    .set({
      metricsSnapshotJson: { ...(cycle.metricsSnapshotJson ?? {}), ...patch },
      updatedAt: new Date(),
    })
    .where(and(eq(operatingCycles.id, cycleId), eq(operatingCycles.enterpriseId, enterpriseId)));
}

export async function getOperatingGoalContext(
  db: AppDatabase,
  enterpriseId: string,
  goalId: string,
): Promise<OperatingGoalContextPayload> {
  const detail = await getOperatingGoalDetail(db, enterpriseId, goalId);
  const latestCycle = detail.cycles[0] ?? null;
  const cycleNodes = latestCycle ? detail.nodes.filter((n) => n.cycleId === latestCycle.id) : [];
  const openAnnotations = detail.annotations.filter((a) => a.status === 'open');

  const [dashboard, productProfile, contentRows, campaignRows] = await Promise.all([
    getOperatingHubDashboard(db, enterpriseId),
    getProductProfile(db, enterpriseId).catch(() => null),
    db
      .select({
        id: channelContentItems.id,
        accountId: channelContentItems.accountId,
        platform: channelContentItems.platform,
        title: channelContentItems.title,
        views: channelContentItems.views,
        likes: channelContentItems.likes,
        bookmarks: channelContentItems.bookmarks,
        comments: channelContentItems.comments,
        publishedAt: channelContentItems.publishedAt,
        contentUrl: channelContentItems.contentUrl,
      })
      .from(channelContentItems)
      .where(
        detail.channelAccountIdsJson.length > 0
          ? and(
              eq(channelContentItems.enterpriseId, enterpriseId),
              inArray(channelContentItems.accountId, detail.channelAccountIdsJson),
            )
          : eq(channelContentItems.enterpriseId, enterpriseId),
      )
      .orderBy(desc(channelContentItems.views), desc(channelContentItems.updatedAt))
      .limit(12),
    db
      .select({
        id: campaigns.id,
        title: campaigns.title,
        channel: campaigns.channel,
        status: campaigns.status,
        publishedUrl: campaigns.publishedUrl,
        updatedAt: campaigns.updatedAt,
      })
      .from(campaigns)
      .where(
        detail.projectCodesJson.length > 0
          ? and(
              eq(campaigns.enterpriseId, enterpriseId),
              isNull(campaigns.archivedAt),
              inArray(campaigns.projectCode, detail.projectCodesJson),
            )
          : and(eq(campaigns.enterpriseId, enterpriseId), isNull(campaigns.archivedAt)),
      )
      .orderBy(desc(campaigns.updatedAt))
      .limit(15),
  ]);

  const scopedAccounts =
    detail.channelAccountIdsJson.length > 0
      ? dashboard.channels.accounts.filter((a) => detail.channelAccountIdsJson.includes(a.id))
      : dashboard.channels.accounts;

  const recentCyclesDigest = detail.cycles
    .filter((c) => c.id !== latestCycle?.id || c.phase === 'observing')
    .slice(0, 2)
    .map((c) => {
      const cNodes = detail.nodes.filter((n) => n.cycleId === c.id);
      const publishedTopics = cNodes
        .filter((n) => n.nodeKind === 'content_creation' && n.outputSummary)
        .map((n) => n.title);
      for (const n of cNodes) {
        for (const ref of n.artifactRefsJson ?? []) {
          if (ref.kind === 'campaign' && typeof ref.title === 'string' && ref.title.trim()) {
            publishedTopics.push(ref.title.trim());
          }
        }
      }
      return {
        cycleId: c.id,
        cycleNo: c.cycleNo,
        phase: c.phase,
        publishedAt: c.publishedAt,
        summary: c.summary,
        publishedTopics: Array.from(new Set(publishedTopics)).slice(0, 8),
      };
    });

  return {
    goal: {
      id: detail.id,
      title: detail.title,
      objective: detail.objective,
      kpis: detail.kpisJson,
      projectCodes: detail.projectCodesJson,
      channelAccountIds: detail.channelAccountIdsJson,
      budgetCapRmb: detail.budgetCapRmb,
      spentRmb: detail.spentRmb,
      remainingBudgetRmb: Math.max(0, roundCost(detail.budgetCapRmb - detail.spentRmb)),
      reviewIntervalDays: detail.reviewIntervalDays,
      rollingIntervalDays: detail.rollingIntervalDays,
      maxConcurrentCycles: detail.maxConcurrentCycles,
      controlMode: detail.controlMode,
      principles: detail.principlesJson,
      status: detail.status,
    },
    latestCycle,
    cycleNodes,
    openAnnotations,
    recentCyclesDigest,
    productProfileSummary: productProfile
      ? {
          productName: productProfile.productName,
          tagline: productProfile.tagline,
          summary: productProfile.summary,
          targetAudiences: productProfile.targetAudiences,
          valueProps: productProfile.valueProps,
          forbiddenClaims: productProfile.forbiddenClaims,
        }
      : null,
    channelsSummary: {
      ...dashboard.channels,
      accounts: scopedAccounts,
    },
    topSyncedContents: contentRows.map((c) => ({
      id: c.id,
      platform: c.platform,
      title: c.title,
      views: c.views,
      likes: c.likes,
      bookmarks: c.bookmarks,
      comments: c.comments,
      publishedAt: toIso(c.publishedAt),
      contentUrl: c.contentUrl,
    })),
    recentCampaigns: campaignRows.map((c) => ({
      id: c.id,
      title: c.title,
      channel: c.channel,
      status: c.status,
      publishedUrl: c.publishedUrl,
      updatedAt: c.updatedAt.toISOString(),
    })),
    productFunnel: dashboard.productFunnel,
    queuedBacklogItems: await listOperatingBacklogItems(db, enterpriseId, goalId, 'queued').then(
      (items) => items.slice(0, 12),
    ),
    playbookExamples: OPERATING_PLAYBOOK_EXAMPLES,
  };
}

export async function proposeCyclePlan(
  db: AppDatabase,
  enterpriseId: string,
  actorId: string,
  input: ProposeCyclePlanInput,
): Promise<{ cycle: OperatingCycleRecord; nodes: OperatingNodeRecord[]; revision: OperatingPlanRevisionRecord }> {
  validateNodePlanGraph(input.nodes);

  const [goal] = await db
    .select()
    .from(operatingGoals)
    .where(and(eq(operatingGoals.id, input.goalId), eq(operatingGoals.enterpriseId, enterpriseId)));
  if (!goal) {
    throw new DomainError('NOT_FOUND', '未找到对应的经营目标', { operation: 'operating_hub.plan.propose' });
  }
  await assertOperatingHubGuards(db, enterpriseId, goal, actorId);

  const result = await db.transaction(async (tx) => {
    const lockedRows = input.cycleId
      ? await tx.execute(
          sql`SELECT id, plan_version, cycle_no FROM operating_cycles WHERE id = ${input.cycleId} AND goal_id = ${input.goalId} AND enterprise_id = ${enterpriseId} FOR UPDATE`,
        )
      : await tx.execute(
          sql`SELECT id, plan_version, cycle_no FROM operating_cycles WHERE goal_id = ${input.goalId} AND enterprise_id = ${enterpriseId} AND status = 'active' ORDER BY cycle_no DESC LIMIT 1 FOR UPDATE`,
        );

    const cycleRow = lockedRows.rows[0] as
      | { id: string; plan_version: number; cycle_no: number }
      | undefined;
    if (!cycleRow) {
      throw new DomainError('NOT_FOUND', '当前目标尚无活跃经营轮次，请先启动本轮规划', {
        operation: 'operating_hub.plan.propose',
      });
    }

    const currentVersion = Number(cycleRow.plan_version);
    if (currentVersion !== input.expectedPlanVersion) {
      throw new DomainError(
        'CONFLICT',
        `计划版本冲突：期望 v${input.expectedPlanVersion}，当前已为 v${currentVersion}，请重新读取最新上下文后再提交`,
        { operation: 'operating_hub.plan.propose' },
      );
    }

    const existingNodes = await tx
      .select()
      .from(operatingNodes)
      .where(and(eq(operatingNodes.cycleId, cycleRow.id), eq(operatingNodes.enterpriseId, enterpriseId)));
    const existingByKey = new Map(existingNodes.map((n) => [n.nodeKey, n]));

    const added: string[] = [];
    const updated: string[] = [];
    const nextNodes: Array<typeof operatingNodes.$inferSelect> = [];

    for (let idx = 0; idx < input.nodes.length; idx += 1) {
      const spec = input.nodes[idx]!;
      const prev = existingByKey.get(spec.nodeKey);
      if (!prev) {
        const [ins] = await tx
          .insert(operatingNodes)
          .values({
            enterpriseId,
            goalId: input.goalId,
            cycleId: cycleRow.id,
            nodeKey: spec.nodeKey,
            nodeKind: spec.nodeKind,
            title: spec.title,
            description: spec.description ?? '',
            dependsOnJson: spec.dependsOn ?? [],
            sortOrder: idx,
            ownerRoleKey: spec.ownerRoleKey ?? 'coordinator',
            status: 'pending',
            inputContextJson: spec.inputContext ?? {},
          })
          .returning();
        if (ins) nextNodes.push(ins);
        added.push(spec.nodeKey);
      } else if (prev.status === 'completed' || prev.status === 'running') {
        // Preserve already running or completed nodes; only refresh sort order safely.
        const [kept] = await tx
          .update(operatingNodes)
          .set({ sortOrder: idx, updatedAt: new Date() })
          .where(eq(operatingNodes.id, prev.id))
          .returning();
        if (kept) nextNodes.push(kept);
      } else {
        const [upd] = await tx
          .update(operatingNodes)
          .set({
            nodeKind: spec.nodeKind,
            title: spec.title,
            description: spec.description ?? '',
            dependsOnJson: spec.dependsOn ?? [],
            sortOrder: idx,
            ownerRoleKey: spec.ownerRoleKey ?? 'coordinator',
            inputContextJson: { ...(prev.inputContextJson ?? {}), ...(spec.inputContext ?? {}) },
            revisionNo: prev.revisionNo + 1,
            updatedAt: new Date(),
          })
          .where(eq(operatingNodes.id, prev.id))
          .returning();
        if (upd) nextNodes.push(upd);
        updated.push(spec.nodeKey);
      }
    }

    const incomingKeys = new Set(input.nodes.map((n) => n.nodeKey));
    const skipped: string[] = [];
    for (const prev of existingNodes) {
      if (!incomingKeys.has(prev.nodeKey) && prev.status !== 'completed' && prev.status !== 'skipped') {
        await tx
          .update(operatingNodes)
          .set({ status: 'skipped', updatedAt: new Date() })
          .where(eq(operatingNodes.id, prev.id));
        skipped.push(prev.nodeKey);
      }
    }

    const toVersion = currentVersion + 1;
    const decisionSnapshot = await buildCycleDecisionSnapshotInTx(tx, {
      enterpriseId,
      goal: {
        id: goal.id,
        controlMode: goal.controlMode,
        budgetCapRmb: Number(goal.budgetCapRmb ?? 0),
        spentRmb: Number(goal.spentRmb ?? 0),
      },
    });
    const [updatedCycle] = await tx
      .update(operatingCycles)
      .set({
        planVersion: toVersion,
        stage: 'execute',
        summary: input.summary,
        decisionSnapshotJson: decisionSnapshot,
        updatedAt: new Date(),
      })
      .where(eq(operatingCycles.id, cycleRow.id))
      .returning();

    const [revision] = await tx
      .insert(operatingPlanRevisions)
      .values({
        enterpriseId,
        goalId: input.goalId,
        cycleId: cycleRow.id,
        fromVersion: currentVersion,
        toVersion,
        triggerKind: existingNodes.length === 0 ? 'initial_plan' : 'review',
        reason: input.reason ?? '总控更新本轮节点计划',
        diffJson: { added, updated, skipped },
        createdByActorId: actorId,
      })
      .returning();

    return { cycle: updatedCycle!, nodes: nextNodes, revision: revision! };
  });

  await db.insert(auditLogs).values({
    enterpriseId,
    scope: 'enterprise',
    actorType: 'system',
    actorId,
    action: 'operating_hub.plan.propose',
    targetType: 'operating_cycle',
    targetId: result.cycle.id,
    outcome: 'allowed',
    metadataJson: {
      goalId: input.goalId,
      fromVersion: result.revision.fromVersion,
      toVersion: result.revision.toVersion,
      nodeCount: result.nodes.length,
    },
  });

  return {
    cycle: mapCycle(result.cycle),
    nodes: result.nodes.map((n) => mapNode(n)),
    revision: mapRevision(result.revision),
  };
}

export async function markOperatingNodeRunning(
  db: AppDatabase,
  enterpriseId: string,
  nodeId: string,
  dshSessionId: string | null,
  threadId?: string | null,
): Promise<{
  goal: typeof operatingGoals.$inferSelect;
  cycle: typeof operatingCycles.$inferSelect;
  node: OperatingNodeRecord;
  awaitingHuman: boolean;
}> {
  const [node] = await db
    .select()
    .from(operatingNodes)
    .where(and(eq(operatingNodes.id, nodeId), eq(operatingNodes.enterpriseId, enterpriseId)));
  if (!node) {
    throw new DomainError('NOT_FOUND', '未找到对应的经营节点', { operation: 'operating_hub.node.run' });
  }

  const [goal] = await db
    .select()
    .from(operatingGoals)
    .where(and(eq(operatingGoals.id, node.goalId), eq(operatingGoals.enterpriseId, enterpriseId)));
  const [cycle] = await db
    .select()
    .from(operatingCycles)
    .where(and(eq(operatingCycles.id, node.cycleId), eq(operatingCycles.enterpriseId, enterpriseId)));
  if (!goal || !cycle) {
    throw new DomainError('NOT_FOUND', '关联经营目标或轮次不存在', { operation: 'operating_hub.node.run' });
  }

  await assertOperatingHubGuards(db, enterpriseId, goal, 'node-runner');

  if (node.status === 'running') {
    throw new DomainError('CONFLICT', '该节点正在执行中，请勿重复启动', {
      operation: 'operating_hub.node.run',
    });
  }
  if (node.status === 'completed' || node.status === 'skipped') {
    throw new DomainError('CONFLICT', '该节点已完成或已跳过，如需调整请走修订重跑', {
      operation: 'operating_hub.node.run',
    });
  }
  if (node.status === 'watching') {
    throw new DomainError('CONFLICT', '该节点处于持续观察态，等待巡检触发或人工重置后再运行', {
      operation: 'operating_hub.node.run',
    });
  }

  const siblingNodes = await db
    .select({ nodeKey: operatingNodes.nodeKey, title: operatingNodes.title, status: operatingNodes.status })
    .from(operatingNodes)
    .where(and(eq(operatingNodes.cycleId, cycle.id), eq(operatingNodes.enterpriseId, enterpriseId)));
  assertNodeDependenciesSatisfied(siblingNodes, node);

  // Hard L3 safety boundary: publish_gate nodes never dispatch AI for external publishing.
  if (node.nodeKind === 'publish_gate') {
    const [gated] = await db
      .update(operatingNodes)
      .set({
        status: 'awaiting_human',
        outputSummary: node.outputSummary || '已进入 L3 人工确认闸门，请核对成品后人工发布或确认放行。',
        updatedAt: new Date(),
      })
      .where(eq(operatingNodes.id, node.id))
      .returning();
    return { goal, cycle, node: mapNode(gated!), awaitingHuman: true };
  }

  const nextInputCtx: Record<string, unknown> = {
    ...(node.inputContextJson ?? {}),
    startedAtMs: Date.now(),
    ...(threadId ? { threadId } : {}),
  };
  if (node.dshSessionId && dshSessionId && node.dshSessionId !== dshSessionId) {
    const existingPrev = Array.isArray(nextInputCtx.previousDshSessionIds)
      ? nextInputCtx.previousDshSessionIds.filter((v): v is string => typeof v === 'string')
      : [];
    nextInputCtx.previousDshSessionIds = [...new Set([...existingPrev, node.dshSessionId])];
  }

  const [running] = await db
    .update(operatingNodes)
    .set({
      status: 'running',
      dshSessionId: dshSessionId ?? node.dshSessionId,
      inputContextJson: nextInputCtx,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(operatingNodes.id, node.id),
        inArray(operatingNodes.status, ['pending', 'needs_revision', 'awaiting_human', 'failed']),
      ),
    )
    .returning();
  if (!running) {
    throw new DomainError('CONFLICT', '该节点状态已变更，已取消重复启动', {
      operation: 'operating_hub.node.run',
    });
  }

  const map = threadId && dshSessionId ? new Map([[dshSessionId, threadId]]) : undefined;
  return { goal, cycle, node: mapNode(running!, map), awaitingHuman: false };
}

export async function updateOperatingNodeResult(
  db: AppDatabase,
  enterpriseId: string,
  actorId: string,
  input: UpdateOperatingNodeResultInput,
  opts?: { callerIsAi?: boolean },
): Promise<{
  node: OperatingNodeRecord;
  gateEnforced: boolean;
  budgetFuseTripped: boolean;
  goalSpentRmb: number;
}> {
  const [existing] = await db
    .select()
    .from(operatingNodes)
    .where(and(eq(operatingNodes.id, input.nodeId), eq(operatingNodes.enterpriseId, enterpriseId)));
  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应的经营节点', {
      operation: 'operating_hub.node.update',
    });
  }
  const [goal] = await db
    .select()
    .from(operatingGoals)
    .where(and(eq(operatingGoals.id, existing.goalId), eq(operatingGoals.enterpriseId, enterpriseId)));
  if (!goal) {
    throw new DomainError('NOT_FOUND', '关联经营目标不存在', { operation: 'operating_hub.node.update' });
  }

  let effectiveStatus = input.status;
  let gateEnforced = false;

  if (opts?.callerIsAi && input.status === 'completed') {
    if (existing.nodeKind === 'publish_gate') {
      effectiveStatus = 'awaiting_human';
      gateEnforced = true;
    } else if (existing.nodeKind === 'strategy' && goal.controlMode === 'checkpoint') {
      effectiveStatus = 'awaiting_human';
      gateEnforced = true;
    }
  }

  const startedAtMs = Number((existing.inputContextJson ?? {}).startedAtMs ?? 0);
  const computedDuration =
    input.durationMs !== undefined
      ? input.durationMs
      : startedAtMs > 0
        ? Math.max(0, Date.now() - startedAtMs)
        : existing.durationMs;

  const updateSet: Partial<typeof operatingNodes.$inferInsert> = {
    status: effectiveStatus,
    durationMs: computedDuration,
    updatedAt: new Date(),
  };
  if (input.outputSummary !== undefined) updateSet.outputSummary = input.outputSummary;
  if (input.outputMetrics !== undefined) updateSet.outputMetricsJson = input.outputMetrics;
  if (input.artifactRefs !== undefined) {
    updateSet.artifactRefsJson = input.artifactRefs as unknown as Array<Record<string, unknown>>;
  }
  if (input.inputContext !== undefined) {
    updateSet.inputContextJson = { ...(existing.inputContextJson ?? {}), ...input.inputContext };
  }
  if (input.costRmb !== undefined && input.costRmb > 0) {
    updateSet.costRmb = roundCost(input.costRmb);
  } else if (startedAtMs > 0) {
    // Auto-attribute real model_requests spend AND transparent token/unpriced usage counts in this node's window.
    const [usageRow, concurrentRunning] = await Promise.all([
      db
        .select({
          costMicroCny: sql<string>`coalesce(sum(${modelRequests.costMicroCny}), 0)::text`,
          reqCount: sql<number>`count(*)::int`,
          inputTokens: sql<string>`coalesce(sum(${modelRequests.inputTokens}), 0)::text`,
          outputTokens: sql<string>`coalesce(sum(${modelRequests.outputTokens}), 0)::text`,
          unpricedCount: sql<number>`count(*) filter (where ${modelRequests.pricingSource} = 'unpriced')::int`,
        })
        .from(modelRequests)
        .where(
          and(
            eq(modelRequests.enterpriseId, enterpriseId),
            gte(modelRequests.createdAt, new Date(startedAtMs)),
          ),
        ),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(operatingNodes)
        .where(
          and(
            eq(operatingNodes.cycleId, existing.cycleId),
            eq(operatingNodes.status, 'running'),
          ),
        ),
    ]);
    const row = usageRow[0];
    const reqCount = row?.reqCount ?? 0;
    const divisor = Math.max(1, concurrentRunning[0]?.count ?? 1);
    if (reqCount > 0) {
      updateSet.tokenUsageJson = {
        requests: Math.max(1, Math.round(reqCount / divisor)),
        inputTokens: Math.round(Number(row?.inputTokens ?? 0) / divisor),
        outputTokens: Math.round(Number(row?.outputTokens ?? 0) / divisor),
        unpricedRequests: Math.round((row?.unpricedCount ?? 0) / divisor),
      };
    }
    if (existing.costRmb === 0) {
      const attributed = roundCost(Number(row?.costMicroCny ?? 0) / MICRO_PER_UNIT / divisor);
      if (attributed > 0) {
        updateSet.costRmb = attributed;
      } else if (input.costRmb !== undefined) {
        updateSet.costRmb = roundCost(input.costRmb);
      }
    }
  } else if (input.costRmb !== undefined) {
    updateSet.costRmb = roundCost(input.costRmb);
  }
  if (input.dshSessionId !== undefined) {
    updateSet.dshSessionId = input.dshSessionId;
    if (existing.dshSessionId && input.dshSessionId && existing.dshSessionId !== input.dshSessionId) {
      const mergedCtx: Record<string, unknown> = {
        ...(updateSet.inputContextJson ?? existing.inputContextJson ?? {}),
      };
      const existingPrev = Array.isArray(mergedCtx.previousDshSessionIds)
        ? mergedCtx.previousDshSessionIds.filter((v): v is string => typeof v === 'string')
        : [];
      mergedCtx.previousDshSessionIds = [...new Set([...existingPrev, existing.dshSessionId])];
      updateSet.inputContextJson = mergedCtx;
    }
  }

  const { updatedNode, goalSpentRmb, budgetFuseTripped } = await db.transaction(async (tx) => {
    const [upd] = await tx
      .update(operatingNodes)
      .set(updateSet)
      .where(and(eq(operatingNodes.id, existing.id), eq(operatingNodes.enterpriseId, enterpriseId)))
      .returning();

    const [nodeSpendRows, reviewSpendRows] = await Promise.all([
      tx
        .select({ totalSpent: sql<number>`coalesce(sum(${operatingNodes.costRmb}), 0)::double precision` })
        .from(operatingNodes)
        .where(and(eq(operatingNodes.enterpriseId, enterpriseId), eq(operatingNodes.goalId, goal.id))),
      tx
        .select({ totalSpent: sql<number>`coalesce(sum(${operatingNodeReviews.costRmb}), 0)::double precision` })
        .from(operatingNodeReviews)
        .where(and(eq(operatingNodeReviews.enterpriseId, enterpriseId), eq(operatingNodeReviews.goalId, goal.id))),
    ]);
    const nextSpent = roundCost(
      Number(nodeSpendRows[0]?.totalSpent ?? 0) + Number(reviewSpendRows[0]?.totalSpent ?? 0),
    );
    const tripped = nextSpent >= goal.budgetCapRmb && goal.status === 'active';

    await tx
      .update(operatingGoals)
      .set({
        spentRmb: nextSpent,
        ...(tripped ? { status: 'paused' as const } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(operatingGoals.id, goal.id), eq(operatingGoals.enterpriseId, enterpriseId)));

    // Advance cycle stage automatically when all planned nodes reach terminal states.
    const cycleNodes = await tx
      .select({ status: operatingNodes.status, nodeKind: operatingNodes.nodeKind })
      .from(operatingNodes)
      .where(and(eq(operatingNodes.cycleId, existing.cycleId), eq(operatingNodes.enterpriseId, enterpriseId)));
    if (
      cycleNodes.length > 0 &&
      cycleNodes.every((n) => n.status === 'completed' || n.status === 'skipped')
    ) {
      const hasReviewDone = cycleNodes.some((n) => n.nodeKind === 'data_review' && n.status === 'completed');
      await tx
        .update(operatingCycles)
        .set({ stage: hasReviewDone ? 'adjust' : 'review', updatedAt: new Date() })
        .where(eq(operatingCycles.id, existing.cycleId));
    }

    return { updatedNode: upd!, goalSpentRmb: nextSpent, budgetFuseTripped: tripped };
  });

  if (budgetFuseTripped) {
    await db.insert(auditLogs).values({
      enterpriseId,
      scope: 'enterprise',
      actorType: 'system',
      actorId,
      action: 'operating_hub.budget_fuse_tripped',
      targetType: 'operating_goal',
      targetId: goal.id,
      outcome: 'denied',
      reason: `累计花费已达预算上限（¥${goalSpentRmb.toFixed(2)} / ¥${goal.budgetCapRmb.toFixed(2)}），自动暂停`,
      metadataJson: { nodeId: existing.id, goalSpentRmb, budgetCapRmb: goal.budgetCapRmb },
    });
  }

  return {
    node: mapNode(updatedNode),
    gateEnforced,
    budgetFuseTripped,
    goalSpentRmb,
  };
}

export async function decideOperatingNodeGate(
  db: AppDatabase,
  enterpriseId: string,
  nodeId: string,
  userId: string,
  input: DecideOperatingNodeGateInput,
): Promise<OperatingNodeRecord> {
  const [existing] = await db
    .select()
    .from(operatingNodes)
    .where(and(eq(operatingNodes.id, nodeId), eq(operatingNodes.enterpriseId, enterpriseId)));
  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应的经营节点', { operation: 'operating_hub.node.gate' });
  }
  if (existing.status !== 'awaiting_human') {
    throw new DomainError('CONFLICT', '该节点当前未处于待人工确认状态', {
      operation: 'operating_hub.node.gate',
    });
  }

  const nextStatus = input.action === 'approve' ? 'completed' : 'skipped';
  const nextMetrics = {
    ...(existing.outputMetricsJson ?? {}),
    humanDecision: {
      action: input.action,
      note: input.note ?? '',
      decidedByUserId: userId,
      decidedAt: new Date().toISOString(),
    },
  };

  const [updated] = await db
    .update(operatingNodes)
    .set({
      status: nextStatus,
      outputMetricsJson: nextMetrics,
      updatedAt: new Date(),
    })
    .where(and(eq(operatingNodes.id, nodeId), eq(operatingNodes.enterpriseId, enterpriseId)))
    .returning();

  // Check if cycle should advance stage after gate resolution.
  const cycleNodes = await db
    .select({ status: operatingNodes.status, nodeKind: operatingNodes.nodeKind })
    .from(operatingNodes)
    .where(and(eq(operatingNodes.cycleId, existing.cycleId), eq(operatingNodes.enterpriseId, enterpriseId)));
  if (
    cycleNodes.length > 0 &&
    cycleNodes.every((n) => n.status === 'completed' || n.status === 'skipped')
  ) {
    const hasReviewDone = cycleNodes.some((n) => n.nodeKind === 'data_review' && n.status === 'completed');
    await db
      .update(operatingCycles)
      .set({ stage: hasReviewDone ? 'adjust' : 'review', updatedAt: new Date() })
      .where(eq(operatingCycles.id, existing.cycleId));
  }

  await db.insert(auditLogs).values({
    enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: userId,
    action: 'operating_hub.node.gate',
    targetType: 'operating_node',
    targetId: nodeId,
    outcome: 'allowed',
    reason: input.note || null,
    metadataJson: { action: input.action, nextStatus, nodeKind: existing.nodeKind },
  });

  return mapNode(updated!);
}

export async function applyAnnotationReplan(
  db: AppDatabase,
  enterpriseId: string,
  actorId: string,
  input: ApplyAnnotationReplanInput,
): Promise<{
  cycle: OperatingCycleRecord;
  nodes: OperatingNodeRecord[];
  revision: OperatingPlanRevisionRecord;
  annotation: OperatingAnnotationRecord;
}> {
  if (input.nodes) {
    validateNodePlanGraph(input.nodes);
  }

  const [goal] = await db
    .select()
    .from(operatingGoals)
    .where(and(eq(operatingGoals.id, input.goalId), eq(operatingGoals.enterpriseId, enterpriseId)));
  if (!goal) {
    throw new DomainError('NOT_FOUND', '未找到对应的经营目标', { operation: 'operating_hub.replan' });
  }
  await assertOperatingHubGuards(db, enterpriseId, goal, actorId);

  // Check consecutive node revision limit OUTSIDE the transaction so any fuse trip persists!
  const [preAnnotation] = await db
    .select()
    .from(operatingAnnotations)
    .where(
      and(
        eq(operatingAnnotations.id, input.annotationId),
        eq(operatingAnnotations.goalId, input.goalId),
        eq(operatingAnnotations.enterpriseId, enterpriseId),
      ),
    );
  if (!preAnnotation) {
    throw new DomainError('NOT_FOUND', '未找到对应的真人批注', { operation: 'operating_hub.replan' });
  }

  const preNodes = await db
    .select()
    .from(operatingNodes)
    .where(and(eq(operatingNodes.cycleId, input.cycleId), eq(operatingNodes.enterpriseId, enterpriseId)));
  const markRevCheckSet = new Set(input.markRevisionNodeKeys ?? []);
  const exceededNode = preNodes.find((n) => {
    const targeted = markRevCheckSet.has(n.nodeKey) || (preAnnotation.nodeId && n.id === preAnnotation.nodeId);
    if (!targeted) return false;
    return !isNodeWithinRevisionLimit(n, MAX_CONSECUTIVE_NODE_REVISIONS);
  });
  if (exceededNode) {
    await tripRevisionLimitFuse(db, enterpriseId, goal.id, exceededNode.id, actorId, exceededNode.title);
    throw new DomainError(
      'CONFLICT',
      `节点「${exceededNode.title}」连续纠偏已达上限（${MAX_CONSECUTIVE_NODE_REVISIONS} 次），已自动暂停等待真人接管`,
      { operation: 'operating_hub.replan.limit' },
    );
  }

  const result = await db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, plan_version FROM operating_cycles WHERE id = ${input.cycleId} AND goal_id = ${input.goalId} AND enterprise_id = ${enterpriseId} FOR UPDATE`,
    );
    const cycleRow = locked.rows[0] as { id: string; plan_version: number } | undefined;
    if (!cycleRow) {
      throw new DomainError('NOT_FOUND', '未找到对应的经营轮次', { operation: 'operating_hub.replan' });
    }
    const currentVersion = Number(cycleRow.plan_version);
    if (currentVersion !== input.expectedPlanVersion) {
      throw new DomainError(
        'CONFLICT',
        `路线版本冲突：期望 v${input.expectedPlanVersion}，当前已为 v${currentVersion}`,
        { operation: 'operating_hub.replan' },
      );
    }

    const [annotation] = await tx
      .select()
      .from(operatingAnnotations)
      .where(
        and(
          eq(operatingAnnotations.id, input.annotationId),
          eq(operatingAnnotations.goalId, input.goalId),
          eq(operatingAnnotations.enterpriseId, enterpriseId),
        ),
      );
    if (!annotation) {
      throw new DomainError('NOT_FOUND', '未找到对应的真人批注', { operation: 'operating_hub.replan' });
    }

    const existingNodes = await tx
      .select()
      .from(operatingNodes)
      .where(and(eq(operatingNodes.cycleId, cycleRow.id), eq(operatingNodes.enterpriseId, enterpriseId)));
    const existingByKey = new Map(existingNodes.map((n) => [n.nodeKey, n]));
    const markRevSet = new Set(input.markRevisionNodeKeys ?? []);

    const added: string[] = [];
    const modified: string[] = [];
    const skipped: string[] = [];
    const markedRevision: string[] = [];
    const nextNodes: Array<typeof operatingNodes.$inferSelect> = [];

    if (input.nodes) {
      const incomingKeys = new Set(input.nodes.map((n) => n.nodeKey));
      for (let idx = 0; idx < input.nodes.length; idx += 1) {
        const spec = input.nodes[idx]!;
        const prev = existingByKey.get(spec.nodeKey);
        if (!prev) {
          const [ins] = await tx
            .insert(operatingNodes)
            .values({
              enterpriseId,
              goalId: input.goalId,
              cycleId: cycleRow.id,
              nodeKey: spec.nodeKey,
              nodeKind: spec.nodeKind,
              title: spec.title,
              description: spec.description ?? '',
              dependsOnJson: spec.dependsOn ?? [],
              sortOrder: idx,
              ownerRoleKey: spec.ownerRoleKey ?? 'coordinator',
              status: 'pending',
              inputContextJson: spec.inputContext ?? {},
            })
            .returning();
          if (ins) nextNodes.push(ins);
          added.push(spec.nodeKey);
        } else {
          const shouldRevise = markRevSet.has(spec.nodeKey);
          const [upd] = await tx
            .update(operatingNodes)
            .set({
              nodeKind: spec.nodeKind,
              title: spec.title,
              description: spec.description ?? '',
              dependsOnJson: spec.dependsOn ?? [],
              sortOrder: idx,
              ownerRoleKey: spec.ownerRoleKey ?? prev.ownerRoleKey,
              status: shouldRevise ? 'needs_revision' : prev.status,
              revisionNo: shouldRevise ? prev.revisionNo + 1 : prev.revisionNo,
              updatedAt: new Date(),
            })
            .where(eq(operatingNodes.id, prev.id))
            .returning();
          if (upd) nextNodes.push(upd);
          if (shouldRevise) markedRevision.push(spec.nodeKey);
          else modified.push(spec.nodeKey);
        }
      }
      for (const prev of existingNodes) {
        if (!incomingKeys.has(prev.nodeKey) && prev.status !== 'completed' && prev.status !== 'skipped') {
          await tx
            .update(operatingNodes)
            .set({ status: 'skipped', updatedAt: new Date() })
            .where(eq(operatingNodes.id, prev.id));
          skipped.push(prev.nodeKey);
        }
      }
    } else {
      for (const prev of existingNodes) {
        if (markRevSet.has(prev.nodeKey)) {
          const [upd] = await tx
            .update(operatingNodes)
            .set({ status: 'needs_revision', revisionNo: prev.revisionNo + 1, updatedAt: new Date() })
            .where(eq(operatingNodes.id, prev.id))
            .returning();
          if (upd) nextNodes.push(upd);
          markedRevision.push(prev.nodeKey);
        } else {
          nextNodes.push(prev);
        }
      }
    }

    const toVersion = currentVersion + 1;
    const [updatedCycle] = await tx
      .update(operatingCycles)
      .set({ planVersion: toVersion, stage: 'adjust', updatedAt: new Date() })
      .where(eq(operatingCycles.id, cycleRow.id))
      .returning();

    const [revision] = await tx
      .insert(operatingPlanRevisions)
      .values({
        enterpriseId,
        goalId: input.goalId,
        cycleId: cycleRow.id,
        fromVersion: currentVersion,
        toVersion,
        triggerKind: 'annotation',
        triggerAnnotationId: annotation.id,
        reason: input.reason,
        diffJson: { added, modified, skipped, markedRevision },
        createdByActorId: actorId,
      })
      .returning();

    const [updatedAnnotation] = await tx
      .update(operatingAnnotations)
      .set({
        status: 'applied',
        aiResponseJson: input.aiResponse,
        appliedRevisionId: revision!.id,
        updatedAt: new Date(),
      })
      .where(eq(operatingAnnotations.id, annotation.id))
      .returning();

    return {
      cycle: updatedCycle!,
      nodes: nextNodes,
      revision: revision!,
      annotation: updatedAnnotation!,
    };
  });

  await db.insert(auditLogs).values({
    enterpriseId,
    scope: 'enterprise',
    actorType: 'system',
    actorId,
    action: 'operating_hub.annotation.replan',
    targetType: 'operating_annotation',
    targetId: input.annotationId,
    outcome: 'allowed',
    reason: input.reason,
    metadataJson: {
      goalId: input.goalId,
      cycleId: input.cycleId,
      fromVersion: result.revision.fromVersion,
      toVersion: result.revision.toVersion,
      diff: result.revision.diffJson,
    },
  });

  return {
    cycle: mapCycle(result.cycle),
    nodes: result.nodes.map((n) => mapNode(n)),
    revision: mapRevision(result.revision),
    annotation: mapAnnotation(result.annotation),
  };
}

/* --- REQ-065 Phase 3: Human Annotations, Revision Fuse, Memory Promotion & Worker Cycle Recovery --- */

export function isNodeWithinRevisionLimit(
  node: { revisionNo: number },
  maxConsecutiveRevisions = MAX_CONSECUTIVE_NODE_REVISIONS,
): boolean {
  // Initial revisionNo is 1; after 3 annotation revisions it reaches 4, so the 4th attempt trips the fuse.
  return node.revisionNo < 1 + maxConsecutiveRevisions;
}

export function assertNodeRevisionLimit(
  node: { title: string; revisionNo: number },
  maxConsecutiveRevisions = MAX_CONSECUTIVE_NODE_REVISIONS,
): void {
  if (!isNodeWithinRevisionLimit(node, maxConsecutiveRevisions)) {
    throw new DomainError(
      'CONFLICT',
      `节点「${node.title}」连续纠偏已达上限（${maxConsecutiveRevisions} 次），已暂停等待真人接管`,
      { operation: 'operating_hub.replan.limit' },
    );
  }
}

async function tripRevisionLimitFuse(
  db: AppDatabase,
  enterpriseId: string,
  goalId: string,
  nodeId: string,
  actorId: string,
  nodeTitle: string,
): Promise<void> {
  const now = new Date();
  await db
    .update(operatingGoals)
    .set({ status: 'paused', updatedAt: now })
    .where(and(eq(operatingGoals.id, goalId), eq(operatingGoals.enterpriseId, enterpriseId)));
  await db
    .update(operatingNodes)
    .set({ status: 'awaiting_human', updatedAt: now })
    .where(and(eq(operatingNodes.id, nodeId), eq(operatingNodes.enterpriseId, enterpriseId)));
  await db.insert(auditLogs).values({
    enterpriseId,
    scope: 'enterprise',
    actorType: 'system',
    actorId,
    action: 'operating_hub.revision_limit_tripped',
    targetType: 'operating_node',
    targetId: nodeId,
    outcome: 'denied',
    reason: `节点「${nodeTitle}」连续纠偏已达上限（${MAX_CONSECUTIVE_NODE_REVISIONS} 次），自动暂停待真人接管`,
    metadataJson: { goalId, nodeId, limit: MAX_CONSECUTIVE_NODE_REVISIONS },
  });
}

export async function createOperatingAnnotation(
  db: AppDatabase,
  enterpriseId: string,
  userId: string,
  userRole: MembershipRole,
  input: CreateOperatingAnnotationInput,
): Promise<{
  annotation: OperatingAnnotationRecord;
  principleAdded: boolean;
  revisionLimitTripped: boolean;
}> {
  const isManager = userRole === 'owner' || userRole === 'admin';
  if (!isManager && (input.stance !== 'note' || input.promoteAsPrinciple)) {
    throw new DomainError(
      'FORBIDDEN',
      '普通成员仅可发表备注提醒；要求纠偏、认可放行、暂停或沉淀长期原则须管理员权限',
      { operation: 'operating_hub.annotation.create' },
    );
  }

  const [goal] = await db
    .select()
    .from(operatingGoals)
    .where(and(eq(operatingGoals.id, input.goalId), eq(operatingGoals.enterpriseId, enterpriseId)));
  if (!goal) {
    throw new DomainError('NOT_FOUND', '未找到对应的经营目标', {
      operation: 'operating_hub.annotation.create',
    });
  }

  let resolvedCycleId: string | null = input.cycleId ?? null;
  let targetNode: typeof operatingNodes.$inferSelect | null = null;
  if (input.nodeId) {
    const [node] = await db
      .select()
      .from(operatingNodes)
      .where(
        and(
          eq(operatingNodes.id, input.nodeId),
          eq(operatingNodes.goalId, input.goalId),
          eq(operatingNodes.enterpriseId, enterpriseId),
        ),
      );
    if (!node) {
      throw new DomainError('NOT_FOUND', '批注关联的节点不存在或不属于该目标', {
        operation: 'operating_hub.annotation.create',
      });
    }
    targetNode = node;
    if (!resolvedCycleId) resolvedCycleId = node.cycleId;
  }

  if (resolvedCycleId) {
    const [cycle] = await db
      .select({ id: operatingCycles.id })
      .from(operatingCycles)
      .where(
        and(
          eq(operatingCycles.id, resolvedCycleId),
          eq(operatingCycles.goalId, input.goalId),
          eq(operatingCycles.enterpriseId, enterpriseId),
        ),
      );
    if (!cycle) {
      throw new DomainError('NOT_FOUND', '批注关联的经营轮次不存在或不属于该目标', {
        operation: 'operating_hub.annotation.create',
      });
    }
  }

  const revisionLimitTripped =
    input.stance === 'correct' &&
    targetNode !== null &&
    !isNodeWithinRevisionLimit(targetNode, MAX_CONSECUTIVE_NODE_REVISIONS);

  const initialStatus =
    input.stance === 'correct' ? 'open' : 'applied';

  const { created, principleAdded } = await db.transaction(async (tx) => {
    const [ins] = await tx
      .insert(operatingAnnotations)
      .values({
        enterpriseId,
        goalId: input.goalId,
        cycleId: resolvedCycleId,
        nodeId: input.nodeId ?? null,
        stance: input.stance,
        content: input.content,
        promoteAsPrinciple: input.promoteAsPrinciple,
        status: initialStatus,
        authorUserId: userId,
      })
      .returning();

    let added = false;
    if (input.promoteAsPrinciple) {
      const principleText = input.content.trim().slice(0, 300);
      const current = goal.principlesJson ?? [];
      if (principleText && !current.includes(principleText) && current.length < 20) {
        await tx
          .update(operatingGoals)
          .set({ principlesJson: [...current, principleText], updatedAt: new Date() })
          .where(eq(operatingGoals.id, goal.id));
        added = true;
      }
    }

    if (input.stance === 'approve' && targetNode && targetNode.status === 'awaiting_human') {
      await tx
        .update(operatingNodes)
        .set({
          status: 'completed',
          outputMetricsJson: {
            ...(targetNode.outputMetricsJson ?? {}),
            humanDecision: {
              action: 'approve',
              note: input.content,
              decidedByUserId: userId,
              decidedAt: new Date().toISOString(),
            },
          },
          updatedAt: new Date(),
        })
        .where(eq(operatingNodes.id, targetNode.id));
    }

    if (input.stance === 'pause') {
      await tx
        .update(operatingGoals)
        .set({ status: 'paused', updatedAt: new Date() })
        .where(eq(operatingGoals.id, goal.id));
      if (targetNode && (targetNode.status === 'running' || targetNode.status === 'pending')) {
        await tx
          .update(operatingNodes)
          .set({ status: 'awaiting_human', updatedAt: new Date() })
          .where(eq(operatingNodes.id, targetNode.id));
      }
    }

    return { created: ins!, principleAdded: added };
  });

  if (revisionLimitTripped && targetNode) {
    await tripRevisionLimitFuse(db, enterpriseId, goal.id, targetNode.id, userId, targetNode.title);
  }

  await db.insert(auditLogs).values({
    enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: userId,
    action: 'operating_hub.annotation.create',
    targetType: 'operating_annotation',
    targetId: created.id,
    outcome: 'allowed',
    metadataJson: {
      goalId: input.goalId,
      nodeId: input.nodeId ?? null,
      stance: input.stance,
      promoteAsPrinciple: input.promoteAsPrinciple,
      principleAdded,
      revisionLimitTripped,
    },
  });

  return {
    annotation: mapAnnotation(created),
    principleAdded,
    revisionLimitTripped,
  };
}

export async function acknowledgeOperatingAnnotation(
  db: AppDatabase,
  enterpriseId: string,
  annotationId: string,
  meta?: Record<string, unknown>,
): Promise<OperatingAnnotationRecord> {
  const [existing] = await db
    .select()
    .from(operatingAnnotations)
    .where(and(eq(operatingAnnotations.id, annotationId), eq(operatingAnnotations.enterpriseId, enterpriseId)));
  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应的批注', {
      operation: 'operating_hub.annotation.ack',
    });
  }
  const [updated] = await db
    .update(operatingAnnotations)
    .set({
      status: existing.status === 'applied' ? 'applied' : 'acknowledged',
      aiResponseJson: meta
        ? { ...(existing.aiResponseJson ?? {}), ...meta }
        : existing.aiResponseJson,
      updatedAt: new Date(),
    })
    .where(eq(operatingAnnotations.id, annotationId))
    .returning();
  return mapAnnotation(updated!);
}

export async function promoteAnnotationToExperienceMemory(
  db: AppDatabase,
  enterpriseId: string,
  annotationId: string,
  userId: string,
  input: PromoteAnnotationToMemoryInput,
) {
  const [annotation] = await db
    .select()
    .from(operatingAnnotations)
    .where(and(eq(operatingAnnotations.id, annotationId), eq(operatingAnnotations.enterpriseId, enterpriseId)));
  if (!annotation) {
    throw new DomainError('NOT_FOUND', '未找到对应的批注', {
      operation: 'operating_hub.annotation.promote_memory',
    });
  }
  const [goal] = await db
    .select()
    .from(operatingGoals)
    .where(and(eq(operatingGoals.id, annotation.goalId), eq(operatingGoals.enterpriseId, enterpriseId)));
  if (!goal) {
    throw new DomainError('NOT_FOUND', '关联经营目标不存在', {
      operation: 'operating_hub.annotation.promote_memory',
    });
  }

  const title = input.title?.trim() || `${goal.title.slice(0, 24)} · 经营纠偏原则`;
  const memory = await createExperienceMemory(db, {
    enterpriseId,
    userId,
    category: input.category,
    projectCode: goal.projectCodesJson[0] ?? null,
    title: title.slice(0, 120),
    lessonText: annotation.content,
    sourceRef: `operating_hub:annotation:${annotation.id}`,
    applicableScope: input.applicableScope || `经营目标「${goal.title}」及同类场景`,
    counterExample: input.counterExample || '',
    originKind: 'manual',
  });

  await db.insert(auditLogs).values({
    enterpriseId,
    scope: 'enterprise',
    actorType: 'user',
    actorId: userId,
    action: 'operating_hub.annotation.promote_memory',
    targetType: 'operating_annotation',
    targetId: annotation.id,
    outcome: 'allowed',
    metadataJson: { memoryId: memory.id, category: input.category },
  });

  return { memory, annotation: mapAnnotation(annotation) };
}

/**
 * Idempotent periodic sweep executed by the background Worker.
 * Safe under restarts and concurrent workers via `FOR UPDATE SKIP LOCKED`.
 * - Completed cycle due for review -> closes old cycle and opens cycleNo + 1.
 * - Incomplete cycle due for review -> defers nextReviewAt without creating duplicates.
 * - Emergency stops or exhausted budgets pause/skip cleanly without spending more.
 */
export async function recoverDueOperatingHubCycles(
  db: AppDatabase,
  leaseOwner: string,
  now = new Date(),
): Promise<Array<{ goalId: string; cycleId: string; action: 'advanced' | 'deferred' | 'skipped_stop' | 'budget_paused'; nextCycleId?: string }>> {
  const candidates = await db
    .select({
      cycleId: operatingCycles.id,
      enterpriseId: operatingCycles.enterpriseId,
      goalId: operatingCycles.goalId,
    })
    .from(operatingCycles)
    .innerJoin(operatingGoals, eq(operatingCycles.goalId, operatingGoals.id))
    .where(
      and(
        eq(operatingGoals.status, 'active'),
        sql`${operatingGoals.reviewIntervalDays} > 0`,
        eq(operatingCycles.status, 'active'),
        lte(operatingCycles.nextReviewAt, now),
      ),
    )
    .orderBy(asc(operatingCycles.nextReviewAt))
    .limit(50);

  const results: Array<{
    goalId: string;
    cycleId: string;
    action: 'advanced' | 'deferred' | 'skipped_stop' | 'budget_paused';
    nextCycleId?: string;
  }> = [];

  for (const cand of candidates) {
    const outcome = await db.transaction(async (tx) => {
      const locked = await tx.execute(
        sql`SELECT * FROM operating_cycles WHERE id = ${cand.cycleId} FOR UPDATE SKIP LOCKED`,
      );
      const cycleRow = locked.rows[0] as
        | {
            id: string;
            enterprise_id: string;
            goal_id: string;
            cycle_no: number;
            status: string;
            next_review_at: Date | string | null;
            metrics_snapshot_json: Record<string, unknown> | null;
          }
        | undefined;
      if (!cycleRow || cycleRow.status !== 'active' || !cycleRow.next_review_at) return null;
      if (new Date(cycleRow.next_review_at).getTime() > now.getTime()) return null;

      const [goal] = await tx
        .select()
        .from(operatingGoals)
        .where(and(eq(operatingGoals.id, cycleRow.goal_id), eq(operatingGoals.enterpriseId, cycleRow.enterprise_id)));
      if (!goal || goal.status !== 'active' || goal.reviewIntervalDays <= 0) return null;

      const activeStops = await tx
        .select({ projectScope: controlStops.projectScope })
        .from(controlStops)
        .where(and(eq(controlStops.enterpriseId, goal.enterpriseId), eq(controlStops.active, true)));
      const hitStop = activeStops.some(
        (s) => s.projectScope === '*' || (goal.projectCodesJson ?? []).includes(s.projectScope),
      );
      if (hitStop) {
        return { goalId: goal.id, cycleId: cycleRow.id, action: 'skipped_stop' as const };
      }

      if (goal.spentRmb >= goal.budgetCapRmb) {
        await tx
          .update(operatingGoals)
          .set({ status: 'paused', updatedAt: now })
          .where(eq(operatingGoals.id, goal.id));
        return { goalId: goal.id, cycleId: cycleRow.id, action: 'budget_paused' as const };
      }

      const nodes = await tx
        .select({ status: operatingNodes.status })
        .from(operatingNodes)
        .where(eq(operatingNodes.cycleId, cycleRow.id));
      const nextReviewAt = new Date(now.getTime() + goal.reviewIntervalDays * 24 * 60 * 60 * 1000);
      const allTerminal =
        nodes.length > 0 && nodes.every((n) => n.status === 'completed' || n.status === 'skipped');

      if (!allTerminal) {
        await tx
          .update(operatingCycles)
          .set({
            nextReviewAt,
            metricsSnapshotJson: {
              ...(cycleRow.metrics_snapshot_json ?? {}),
              lastReviewDueAt: now.toISOString(),
              lastDeferredBy: leaseOwner,
            },
            updatedAt: now,
          })
          .where(eq(operatingCycles.id, cycleRow.id));
        return { goalId: goal.id, cycleId: cycleRow.id, action: 'deferred' as const };
      }

      await tx
        .update(operatingCycles)
        .set({ status: 'completed', endedAt: now, updatedAt: now })
        .where(eq(operatingCycles.id, cycleRow.id));

      const nextCycleNo = Number(cycleRow.cycle_no) + 1;
      const [nextCycle] = await tx
        .insert(operatingCycles)
        .values({
          enterpriseId: goal.enterpriseId,
          goalId: goal.id,
          cycleNo: nextCycleNo,
          stage: 'plan',
          planVersion: 1,
          summary: '',
          metricsSnapshotJson: {
            scheduledByWorker: leaseOwner,
            previousCycleId: cycleRow.id,
          },
          nextReviewAt,
          status: 'active',
          startedAt: now,
        })
        .returning();

      await tx.insert(auditLogs).values({
        enterpriseId: goal.enterpriseId,
        scope: 'enterprise',
        actorType: 'system',
        actorId: leaseOwner,
        action: 'operating_hub.cycle.auto_advanced',
        targetType: 'operating_cycle',
        targetId: nextCycle!.id,
        outcome: 'allowed',
        metadataJson: { goalId: goal.id, previousCycleNo: Number(cycleRow.cycle_no), nextCycleNo },
      });

      return {
        goalId: goal.id,
        cycleId: cycleRow.id,
        action: 'advanced' as const,
        nextCycleId: nextCycle!.id,
      };
    });

    if (outcome) results.push(outcome);
  }

  return results;
}

export async function hydrateOperatingNodeArtifacts(
  db: AppDatabase,
  enterpriseId: string,
  nodeId: string,
): Promise<OperatingHydratedArtifact[]> {
  const [node] = await db
    .select()
    .from(operatingNodes)
    .where(and(eq(operatingNodes.id, nodeId), eq(operatingNodes.enterpriseId, enterpriseId)));
  if (!node) return [];

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const isUuid = (val: unknown): val is string => typeof val === 'string' && UUID_RE.test(val.trim());

  const refs = Array.isArray(node.artifactRefsJson) ? node.artifactRefsJson : [];
  const campaignIds = Array.from(
    new Set(
      refs
        .filter((r) => r?.kind === 'campaign' && isUuid(r.id))
        .map((r) => String(r.id).trim()),
    ),
  );
  const docLikeKinds = new Set([
    'workspace_item',
    'knowledge_doc',
    'research_report',
    'report',
    'doc',
    'document',
    'file',
    'markdown',
    'note',
  ]);
  const docRefIds = Array.from(
    new Set(
      refs
        .filter((r) => docLikeKinds.has(String(r?.kind ?? '')) && isUuid(r.id))
        .map((r) => String(r.id).trim()),
    ),
  );
  const hasAnyDocRef = refs.some((r) => r?.kind !== 'campaign' && docLikeKinds.has(String(r?.kind ?? '')));

  // Fallback for content_creation nodes: attach non-archived campaigns created during this node's window.
  let fallbackCampaigns: Array<typeof campaigns.$inferSelect> = [];
  const startedAtMs = Number((node.inputContextJson ?? {}).startedAtMs ?? 0);
  const windowStart = startedAtMs > 0 ? new Date(startedAtMs - 60_000) : new Date(node.createdAt.getTime() - 60_000);
  const windowEnd =
    node.status === 'running'
      ? new Date(Date.now() + 60_000)
      : new Date(node.updatedAt.getTime() + 120_000);

  if (campaignIds.length === 0 && node.nodeKind === 'content_creation' && startedAtMs > 0) {
    fallbackCampaigns = await db
      .select()
      .from(campaigns)
      .where(
        and(
          eq(campaigns.enterpriseId, enterpriseId),
          isNull(campaigns.archivedAt),
          gte(campaigns.createdAt, new Date(startedAtMs)),
          lte(campaigns.createdAt, new Date(node.updatedAt.getTime() + 60_000)),
        ),
      )
      .orderBy(desc(campaigns.createdAt))
      .limit(5);
  }

  const allCampaignIds = Array.from(
    new Set([...campaignIds, ...fallbackCampaigns.map((c) => c.id)]),
  );

  const campaignMap = new Map<string, typeof campaigns.$inferSelect>();
  const assetsByCampaign = new Map<string, Array<typeof campaignAssets.$inferSelect>>();
  const wsItemMap = new Map<string, typeof memberWorkspaceItems.$inferSelect>();
  const wsFilesByItem = new Map<string, Array<typeof memberWorkspaceFiles.$inferSelect>>();
  const knowledgeDocMap = new Map<string, typeof knowledgeDocs.$inferSelect>();
  const researchReportMap = new Map<string, typeof researchReports.$inferSelect>();

  const queryPromises: Array<Promise<void>> = [];

  if (allCampaignIds.length > 0) {
    queryPromises.push(
      Promise.all([
        db
          .select()
          .from(campaigns)
          .where(and(eq(campaigns.enterpriseId, enterpriseId), inArray(campaigns.id, allCampaignIds))),
        db
          .select()
          .from(campaignAssets)
          .where(
            and(
              eq(campaignAssets.enterpriseId, enterpriseId),
              inArray(campaignAssets.campaignId, allCampaignIds),
            ),
          )
          .orderBy(desc(campaignAssets.isCover), asc(campaignAssets.createdAt)),
      ]).then(([campRows, assetRows]) => {
        for (const c of campRows) campaignMap.set(c.id, c);
        for (const a of assetRows) {
          const list = assetsByCampaign.get(a.campaignId) ?? [];
          list.push(a);
          assetsByCampaign.set(a.campaignId, list);
        }
      }),
    );
  }

  if (docRefIds.length > 0 || hasAnyDocRef) {
    queryPromises.push(
      Promise.all([
        db
          .select()
          .from(memberWorkspaceItems)
          .where(
            docRefIds.length > 0
              ? and(
                  eq(memberWorkspaceItems.enterpriseId, enterpriseId),
                  inArray(memberWorkspaceItems.id, docRefIds),
                )
              : and(
                  eq(memberWorkspaceItems.enterpriseId, enterpriseId),
                  gte(memberWorkspaceItems.updatedAt, windowStart),
                  lte(memberWorkspaceItems.updatedAt, windowEnd),
                ),
          )
          .orderBy(desc(memberWorkspaceItems.updatedAt))
          .limit(30),
        db
          .select()
          .from(knowledgeDocs)
          .where(
            docRefIds.length > 0
              ? and(eq(knowledgeDocs.enterpriseId, enterpriseId), inArray(knowledgeDocs.id, docRefIds))
              : and(
                  eq(knowledgeDocs.enterpriseId, enterpriseId),
                  gte(knowledgeDocs.updatedAt, windowStart),
                  lte(knowledgeDocs.updatedAt, windowEnd),
                ),
          )
          .orderBy(desc(knowledgeDocs.updatedAt))
          .limit(20),
        db
          .select()
          .from(researchReports)
          .where(
            docRefIds.length > 0
              ? and(eq(researchReports.enterpriseId, enterpriseId), inArray(researchReports.id, docRefIds))
              : and(
                  eq(researchReports.enterpriseId, enterpriseId),
                  gte(researchReports.createdAt, windowStart),
                  lte(researchReports.createdAt, windowEnd),
                ),
          )
          .orderBy(desc(researchReports.createdAt))
          .limit(20),
      ]).then(async ([wsRows, kdRows, rrRows]) => {
        for (const item of wsRows) wsItemMap.set(item.id, item);
        for (const doc of kdRows) knowledgeDocMap.set(doc.id, doc);
        for (const rep of rrRows) researchReportMap.set(rep.id, rep);

        // If refs included non-UUID titles/paths, also pull recent enterprise workspace items for safe title matching.
        if (hasAnyDocRef && wsItemMap.size === 0 && knowledgeDocMap.size === 0 && researchReportMap.size === 0) {
          const [recentWs, recentRr] = await Promise.all([
            db
              .select()
              .from(memberWorkspaceItems)
              .where(eq(memberWorkspaceItems.enterpriseId, enterpriseId))
              .orderBy(desc(memberWorkspaceItems.updatedAt))
              .limit(30),
            db
              .select()
              .from(researchReports)
              .where(eq(researchReports.enterpriseId, enterpriseId))
              .orderBy(desc(researchReports.createdAt))
              .limit(20),
          ]);
          for (const item of recentWs) wsItemMap.set(item.id, item);
          for (const rep of recentRr) researchReportMap.set(rep.id, rep);
        }

        const wsIds = Array.from(wsItemMap.keys());
        if (wsIds.length > 0) {
          const fileRows = await db
            .select()
            .from(memberWorkspaceFiles)
            .where(
              and(
                eq(memberWorkspaceFiles.enterpriseId, enterpriseId),
                inArray(memberWorkspaceFiles.itemId, wsIds),
              ),
            )
            .orderBy(asc(memberWorkspaceFiles.createdAt));
          for (const f of fileRows) {
            const list = wsFilesByItem.get(f.itemId) ?? [];
            list.push(f);
            wsFilesByItem.set(f.itemId, list);
          }
        }
      }),
    );
  }

  await Promise.all(queryPromises);

  const normalizeTitle = (s: string) =>
    s
      .toLowerCase()
      .replace(/[（()）【[\]】·•《》「」"'`_\-\s：:，,。./]+/g, '')
      .trim();

  const formatResearchMarkdown = (rep: typeof researchReports.$inferSelect): string => {
    const sections = [`## 调研摘要\n\n${rep.summary || '（无摘要）'}`];
    if (rep.counterEvidence?.trim()) {
      sections.push(`## 关键反证与局限\n\n${rep.counterEvidence}`);
    }
    if (rep.uncertaintyNote?.trim()) {
      sections.push(`## 不确定性说明\n\n${rep.uncertaintyNote}`);
    }
    if (Array.isArray(rep.sourcesJson) && rep.sourcesJson.length > 0) {
      const sourceLines = rep.sourcesJson.map(
        (s, idx) =>
          `${idx + 1}. ${s.title || s.url}${s.publisher ? `（${s.publisher}）` : ''} — ${s.url}`,
      );
      sections.push(`## 参考来源（去重后 ${rep.dedupedSourceCount} / 原始 ${rep.rawSourceCount}）\n\n${sourceLines.join('\n')}`);
    }
    return sections.join('\n\n');
  };

  const toDocumentPayload = (
    sourceKind: 'workspace_item' | 'knowledge_doc' | 'research_report',
    id: string,
  ): NonNullable<OperatingHydratedArtifact['document']> | null => {
    if (sourceKind === 'workspace_item' && wsItemMap.has(id)) {
      const item = wsItemMap.get(id)!;
      const files = (wsFilesByItem.get(id) ?? []).map((f) => ({
        id: f.id,
        filename: f.filename,
        mimeType: f.mimeType,
        sizeBytes: f.sizeBytes,
        downloadUrl: `/api/enterprises/${enterpriseId}/workspaces/items/${item.id}/files/${f.id}/download`,
      }));
      return {
        id: item.id,
        sourceKind: 'workspace_item',
        title: item.title,
        summary: item.summary,
        content: item.content,
        category: item.itemType,
        updatedAt: item.updatedAt.toISOString(),
        files,
      };
    }
    if (sourceKind === 'knowledge_doc' && knowledgeDocMap.has(id)) {
      const doc = knowledgeDocMap.get(id)!;
      return {
        id: doc.id,
        sourceKind: 'knowledge_doc',
        title: doc.title,
        summary: doc.summary,
        content: doc.content,
        category: doc.category,
        updatedAt: doc.updatedAt.toISOString(),
      };
    }
    if (sourceKind === 'research_report' && researchReportMap.has(id)) {
      const rep = researchReportMap.get(id)!;
      return {
        id: rep.id,
        sourceKind: 'research_report',
        title: rep.topic,
        summary: rep.summary.slice(0, 220),
        content: formatResearchMarkdown(rep),
        category: 'research_report',
        updatedAt: rep.createdAt.toISOString(),
      };
    }
    return null;
  };

  const findMatchingDocument = (
    refKind: string,
    refId: string,
    refTitle: string,
  ): NonNullable<OperatingHydratedArtifact['document']> | null => {
    if (isUuid(refId)) {
      const trimmedId = refId.trim();
      if (refKind === 'workspace_item') return toDocumentPayload('workspace_item', trimmedId);
      if (refKind === 'knowledge_doc') return toDocumentPayload('knowledge_doc', trimmedId);
      if (refKind === 'research_report' || refKind === 'report') {
        return toDocumentPayload('research_report', trimmedId);
      }
      return (
        toDocumentPayload('workspace_item', trimmedId) ??
        toDocumentPayload('research_report', trimmedId) ??
        toDocumentPayload('knowledge_doc', trimmedId)
      );
    }

    // Safe title matching inside this enterprise when AI wrote a non-UUID label/path
    const normRef = normalizeTitle(refTitle || refId);
    if (!normRef) return null;
    const probe = normRef.slice(0, 12);

    for (const item of wsItemMap.values()) {
      const normTitle = normalizeTitle(item.title);
      if (normTitle && (normTitle.includes(probe) || normRef.includes(normTitle.slice(0, 10)))) {
        return toDocumentPayload('workspace_item', item.id);
      }
    }
    for (const rep of researchReportMap.values()) {
      const normTitle = normalizeTitle(rep.topic);
      if (normTitle && (normTitle.includes(probe) || normRef.includes(normTitle.slice(0, 10)))) {
        return toDocumentPayload('research_report', rep.id);
      }
    }
    for (const doc of knowledgeDocMap.values()) {
      const normTitle = normalizeTitle(doc.title);
      if (normTitle && (normTitle.includes(probe) || normRef.includes(normTitle.slice(0, 10)))) {
        return toDocumentPayload('knowledge_doc', doc.id);
      }
    }
    return null;
  };

  const hydrated: OperatingHydratedArtifact[] = [];
  const seenCampaigns = new Set<string>();

  for (const ref of refs) {
    const kind = String(ref?.kind ?? 'url');
    const id = String(ref?.id ?? '');
    const title = String(ref?.title ?? id ?? '关联产物');
    const url = typeof ref?.url === 'string' && ref.url.trim() ? ref.url.trim() : null;

    if (kind === 'campaign' && campaignMap.has(id)) {
      const c = campaignMap.get(id)!;
      seenCampaigns.add(c.id);
      const assets = (assetsByCampaign.get(c.id) ?? []).map((a) => ({
        id: a.id,
        title: a.prompt.slice(0, 48) || (a.isCover ? '封面图' : '配图'),
        isCover: a.isCover,
        fileUrl: `/api/enterprises/${enterpriseId}/campaigns/${c.id}/assets/${a.id}/file`,
      }));
      hydrated.push({
        kind: 'campaign',
        id: c.id,
        title: title || c.title,
        url: url ?? c.publishedUrl,
        campaign: {
          id: c.id,
          title: c.title,
          channel: c.channel,
          status: c.status,
          copyHeadline: c.copyHeadline,
          copyBody: c.copyBody,
          publishedUrl: c.publishedUrl,
          assets,
        },
        document: null,
      });
    } else {
      const document = docLikeKinds.has(kind) ? findMatchingDocument(kind, id, title) : null;
      hydrated.push({ kind, id, title, url, campaign: null, document });
    }
  }

  for (const c of fallbackCampaigns) {
    if (seenCampaigns.has(c.id)) continue;
    const assets = (assetsByCampaign.get(c.id) ?? []).map((a) => ({
      id: a.id,
      title: a.prompt.slice(0, 48) || (a.isCover ? '封面图' : '配图'),
      isCover: a.isCover,
      fileUrl: `/api/enterprises/${enterpriseId}/campaigns/${c.id}/assets/${a.id}/file`,
    }));
    hydrated.push({
      kind: 'campaign',
      id: c.id,
      title: c.title,
      url: c.publishedUrl,
      campaign: {
        id: c.id,
        title: c.title,
        channel: c.channel,
        status: c.status,
        copyHeadline: c.copyHeadline,
        copyBody: c.copyBody,
        publishedUrl: c.publishedUrl,
        assets,
      },
    });
  }

  return hydrated;
}

/* --- REQ-069: Autonomous Living Company Engine (Two-Tier QA/GM Approval, Watching, Briefings & Auto-Continuation) --- */

const INTERNAL_QA_NODE_KINDS = new Set<OperatingNodeKind>([
  'strategy',
  'content_creation',
  'data_review',
]);

export function shouldRequireInternalQa(nodeKind: OperatingNodeKind): boolean {
  return INTERNAL_QA_NODE_KINDS.has(nodeKind);
}

export interface QaDecisionOutcome {
  verdict: 'approved' | 'rejected' | 'escalated';
  nextQaStatus: 'approved' | 'rejected' | 'escalated';
  nextNodeStatus: 'completed' | 'needs_revision' | 'awaiting_human';
  nextQaRounds: number;
  escalateToBoss: boolean;
}

export function evaluateQaDecision(input: {
  score: number;
  hasRedlineViolation: boolean;
  currentQaRounds: number;
  nodeKind: OperatingNodeKind;
  controlMode: 'checkpoint' | 'async_auto' | 'step_approval';
}): QaDecisionOutcome {
  const passed = !input.hasRedlineViolation && input.score >= QA_PASS_SCORE_THRESHOLD;
  if (passed) {
    const needsBossCheckpoint =
      input.controlMode === 'step_approval' ||
      (input.nodeKind === 'strategy' && input.controlMode === 'checkpoint');
    return {
      verdict: 'approved',
      nextQaStatus: 'approved',
      nextNodeStatus: needsBossCheckpoint ? 'awaiting_human' : 'completed',
      nextQaRounds: input.currentQaRounds,
      escalateToBoss: needsBossCheckpoint,
    };
  }

  const nextRounds = input.currentQaRounds + 1;
  if (nextRounds < MAX_QA_REJECTION_ROUNDS) {
    return {
      verdict: 'rejected',
      nextQaStatus: 'rejected',
      nextNodeStatus: 'needs_revision',
      nextQaRounds: nextRounds,
      escalateToBoss: false,
    };
  }

  return {
    verdict: 'escalated',
    nextQaStatus: 'escalated',
    nextNodeStatus: 'awaiting_human',
    nextQaRounds: nextRounds,
    escalateToBoss: true,
  };
}

export interface WatchTransitionSignal {
  allPublished: boolean;
  earliestPublishedAt: Date | null;
  hasChannelSyncAfterPublish: boolean;
  reviewIntervalDays: number;
}

export interface WatchTransitionOutcome {
  action: 'noop' | 'remind_publish' | 'switch_to_observation' | 'pulse_t1' | 'pulse_t3' | 'unlock_review';
  nextCheckAt?: Date;
  milestoneKey?: string;
  dayKey?: string;
}

function toDayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function evaluateWatchWindowTransition(
  watch: OperatingWatchCondition,
  enteredWatchAt: Date,
  now: Date,
  signals: WatchTransitionSignal,
): WatchTransitionOutcome {
  const watchType = watch.type ?? 'await_publish_url';
  const sentMilestones = new Set(watch.milestonesSent ?? []);
  const sentReminderDays = new Set(watch.reminderSentDays ?? []);
  const dayKey = toDayKey(now);

  if (watchType === 'await_publish_url') {
    if (signals.allPublished) {
      return {
        action: 'switch_to_observation',
        nextCheckAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      };
    }
    const waitingHours = (now.getTime() - enteredWatchAt.getTime()) / (60 * 60 * 1000);
    if (waitingHours >= 24 && !sentReminderDays.has(dayKey)) {
      return {
        action: 'remind_publish',
        dayKey,
        nextCheckAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      };
    }
    return { action: 'noop' };
  }

  const anchorMs = watch.publishedAt
    ? new Date(watch.publishedAt).getTime()
    : signals.earliestPublishedAt
      ? signals.earliestPublishedAt.getTime()
      : enteredWatchAt.getTime();
  const elapsedDays = Math.max(0, (now.getTime() - anchorMs) / (24 * 60 * 60 * 1000));
  const targetDays = Math.max(
    1,
    watch.observationDays ?? (signals.reviewIntervalDays > 0 ? signals.reviewIntervalDays : 7),
  );

  if (elapsedDays >= targetDays) {
    return { action: 'unlock_review', milestoneKey: 't7' };
  }
  if (elapsedDays >= 3 && !sentMilestones.has('t3')) {
    return {
      action: 'pulse_t3',
      milestoneKey: 't3',
      nextCheckAt: new Date(anchorMs + targetDays * 24 * 60 * 60 * 1000),
    };
  }
  if (elapsedDays >= 1 && !sentMilestones.has('t1')) {
    return {
      action: 'pulse_t1',
      milestoneKey: 't1',
      nextCheckAt: new Date(anchorMs + 3 * 24 * 60 * 60 * 1000),
    };
  }
  return { action: 'noop' };
}

export async function createOperatingCompanyBriefing(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    goalId: string;
    cycleId?: string | null;
    nodeId?: string | null;
    kind: OperatingBriefingKind;
    authorRoleKey?: string;
    severity?: OperatingBriefingSeverity;
    title: string;
    summary: string;
    highlights?: string[];
    actionRequired?: boolean;
    dedupeKey?: string | null;
    notifyBoss?: boolean;
  },
): Promise<OperatingCompanyBriefingRecord | null> {
  const inserted = await db
    .insert(operatingCompanyBriefings)
    .values({
      enterpriseId: input.enterpriseId,
      goalId: input.goalId,
      cycleId: input.cycleId ?? null,
      nodeId: input.nodeId ?? null,
      kind: input.kind,
      authorRoleKey: input.authorRoleKey ?? 'role_a01',
      severity: input.severity ?? 'info',
      title: input.title.slice(0, 140),
      summary: input.summary.slice(0, 2000),
      highlightsJson: (input.highlights ?? []).slice(0, 10),
      actionRequired: input.actionRequired ?? false,
      dedupeKey: input.dedupeKey ?? null,
    })
    .onConflictDoNothing()
    .returning();

  const row = inserted[0];
  if (!row) return null;

  if (input.notifyBoss) {
    const mood =
      input.severity === 'danger'
        ? 'alert'
        : input.severity === 'warn'
          ? 'thinking'
          : input.severity === 'success'
            ? 'celebrate'
            : 'work';
    const category =
      input.kind === 'anomaly_alert' && input.title.includes('预算')
        ? 'budget_alert'
        : input.kind === 'watch_reminder'
          ? 'inbox_todo'
          : input.kind === 'milestone_pulse'
            ? 'channel_metrics'
            : 'task_lifecycle';
    const eventSeverity =
      input.severity === 'danger'
        ? 'critical'
        : input.severity === 'warn'
          ? 'important'
          : 'info';
    await recordCompanyFeedbackEvent(db, {
      enterpriseId: input.enterpriseId,
      category,
      eventCode: `operating_hub.${input.kind}`,
      severity: eventSeverity,
      mood,
      title: input.title,
      summary: input.summary,
      targetHref: `/app/c/${input.enterpriseId}/operating/${input.goalId}`,
      dedupeKey: input.dedupeKey ? `ohub:${input.dedupeKey}` : null,
      metrics: { goalId: input.goalId, nodeId: input.nodeId ?? null, kind: input.kind },
    }).catch(() => undefined);
  }

  return mapCompanyBriefing(row);
}

export async function markOperatingNodeQaPending(
  db: AppDatabase,
  enterpriseId: string,
  nodeId: string,
  summary?: string,
): Promise<OperatingNodeRecord> {
  const updateSet: Partial<typeof operatingNodes.$inferInsert> = {
    qaStatus: 'pending',
    status: 'running',
    updatedAt: new Date(),
  };
  if (summary !== undefined) {
    updateSet.outputSummary = summary;
  }
  const [updated] = await db
    .update(operatingNodes)
    .set(updateSet)
    .where(and(eq(operatingNodes.id, nodeId), eq(operatingNodes.enterpriseId, enterpriseId)))
    .returning();
  if (!updated) {
    throw new DomainError('NOT_FOUND', '未找到对应的经营节点', {
      operation: 'operating_hub.qa.mark_pending',
    });
  }
  return mapNode(updated);
}

export async function submitOperatingNodeQaReview(
  db: AppDatabase,
  enterpriseId: string,
  actorId: string,
  input: SubmitOperatingNodeQaReviewInput,
): Promise<{
  node: OperatingNodeRecord;
  review: OperatingNodeReviewRecord;
  outcome: QaDecisionOutcome;
  budgetFuseTripped: boolean;
}> {
  const [existing] = await db
    .select()
    .from(operatingNodes)
    .where(and(eq(operatingNodes.id, input.nodeId), eq(operatingNodes.enterpriseId, enterpriseId)));
  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应的经营节点', {
      operation: 'operating_hub.qa.submit',
    });
  }
  const [goal] = await db
    .select()
    .from(operatingGoals)
    .where(and(eq(operatingGoals.id, existing.goalId), eq(operatingGoals.enterpriseId, enterpriseId)));
  if (!goal) {
    throw new DomainError('NOT_FOUND', '未找到对应的经营目标', {
      operation: 'operating_hub.qa.submit',
    });
  }

  const outcome = evaluateQaDecision({
    score: input.score,
    hasRedlineViolation: Boolean(input.hasRedlineViolation),
    currentQaRounds: existing.qaRounds ?? 0,
    nodeKind: existing.nodeKind,
    controlMode: goal.controlMode,
  });

  const reviewCost = roundCost(input.costRmb ?? 0);
  const now = new Date();
  const roundNo = (existing.qaRounds ?? 0) + 1;

  const { updatedNode, createdReview, budgetFuseTripped } = await db.transaction(async (tx) => {
    const [rev] = await tx
      .insert(operatingNodeReviews)
      .values({
        enterpriseId,
        goalId: existing.goalId,
        cycleId: existing.cycleId,
        nodeId: existing.id,
        roundNo,
        reviewerRoleKey: 'role_a09',
        verdict: outcome.verdict,
        score: input.score,
        findingsJson: input.findings ?? [],
        revisionInstructions: input.revisionInstructions ?? '',
        summary: input.summary,
        dshSessionId: input.dshSessionId ?? null,
        costRmb: reviewCost,
      })
      .returning();

    const nextInputCtx: Record<string, unknown> = { ...(existing.inputContextJson ?? {}) };
    if (outcome.verdict === 'rejected') {
      nextInputCtx.qaRevisionFeedback = {
        roundNo,
        score: input.score,
        findings: input.findings ?? [],
        revisionInstructions: input.revisionInstructions || input.summary,
        reviewedAt: now.toISOString(),
      };
    } else if (outcome.verdict === 'approved') {
      delete nextInputCtx.qaRevisionFeedback;
    }

    const [upd] = await tx
      .update(operatingNodes)
      .set({
        status: outcome.nextNodeStatus,
        qaStatus: outcome.nextQaStatus,
        qaScore: input.score,
        qaRounds: outcome.nextQaRounds,
        gmApprovedAt: outcome.verdict === 'approved' ? now : existing.gmApprovedAt,
        inputContextJson: nextInputCtx,
        updatedAt: now,
      })
      .where(and(eq(operatingNodes.id, existing.id), eq(operatingNodes.enterpriseId, enterpriseId)))
      .returning();

    const [nodeSpendRows, reviewSpendRows] = await Promise.all([
      tx
        .select({ totalSpent: sql<number>`coalesce(sum(${operatingNodes.costRmb}), 0)::double precision` })
        .from(operatingNodes)
        .where(and(eq(operatingNodes.enterpriseId, enterpriseId), eq(operatingNodes.goalId, goal.id))),
      tx
        .select({ totalSpent: sql<number>`coalesce(sum(${operatingNodeReviews.costRmb}), 0)::double precision` })
        .from(operatingNodeReviews)
        .where(and(eq(operatingNodeReviews.enterpriseId, enterpriseId), eq(operatingNodeReviews.goalId, goal.id))),
    ]);
    const nextSpent = roundCost(
      Number(nodeSpendRows[0]?.totalSpent ?? 0) + Number(reviewSpendRows[0]?.totalSpent ?? 0),
    );
    const tripped = nextSpent >= goal.budgetCapRmb && goal.status === 'active';

    await tx
      .update(operatingGoals)
      .set({
        spentRmb: nextSpent,
        ...(tripped ? { status: 'paused' as const } : {}),
        updatedAt: now,
      })
      .where(and(eq(operatingGoals.id, goal.id), eq(operatingGoals.enterpriseId, enterpriseId)));

    // Advance cycle stage when all nodes reach terminal states after QA approval.
    if (outcome.nextNodeStatus === 'completed') {
      const cycleNodes = await tx
        .select({ status: operatingNodes.status, nodeKind: operatingNodes.nodeKind })
        .from(operatingNodes)
        .where(and(eq(operatingNodes.cycleId, existing.cycleId), eq(operatingNodes.enterpriseId, enterpriseId)));
      if (
        cycleNodes.length > 0 &&
        cycleNodes.every((n) => n.status === 'completed' || n.status === 'skipped')
      ) {
        const hasReviewDone = cycleNodes.some((n) => n.nodeKind === 'data_review' && n.status === 'completed');
        await tx
          .update(operatingCycles)
          .set({ stage: hasReviewDone ? 'adjust' : 'review', updatedAt: now })
          .where(eq(operatingCycles.id, existing.cycleId));
      }
    }

    return { updatedNode: upd!, createdReview: rev!, budgetFuseTripped: tripped };
  });

  if (outcome.verdict === 'approved') {
    await createOperatingCompanyBriefing(db, {
      enterpriseId,
      goalId: goal.id,
      cycleId: existing.cycleId,
      nodeId: existing.id,
      kind: 'gm_summary',
      authorRoleKey: 'role_a01',
      severity: outcome.nextNodeStatus === 'awaiting_human' ? 'warn' : 'success',
      title:
        outcome.nextNodeStatus === 'awaiting_human'
          ? `A09 审查通过（${input.score}分）· 待老板拍板：${existing.title}`
          : `A09 审查通过（${input.score}分）· 已放行：${existing.title}`,
      summary: input.gmSummary || input.summary,
      highlights: input.findings ?? [],
      actionRequired: outcome.nextNodeStatus === 'awaiting_human',
      notifyBoss: outcome.nextNodeStatus === 'awaiting_human',
    });
  } else if (outcome.verdict === 'rejected') {
    await createOperatingCompanyBriefing(db, {
      enterpriseId,
      goalId: goal.id,
      cycleId: existing.cycleId,
      nodeId: existing.id,
      kind: 'qa_review',
      authorRoleKey: 'role_a09',
      severity: 'warn',
      title: `A09 打回重做（${roundNo}/${MAX_QA_REJECTION_ROUNDS} · ${input.score}分）：${existing.title}`,
      summary: input.revisionInstructions || input.summary,
      highlights: input.findings ?? [],
      actionRequired: false,
      notifyBoss: false,
    });
  } else {
    await createOperatingCompanyBriefing(db, {
      enterpriseId,
      goalId: goal.id,
      cycleId: existing.cycleId,
      nodeId: existing.id,
      kind: 'anomaly_alert',
      authorRoleKey: 'role_a09',
      severity: 'danger',
      title: `连续 ${MAX_QA_REJECTION_ROUNDS} 次审查未通过 · 升级老板仲裁：${existing.title}`,
      summary: input.revisionInstructions || input.summary,
      highlights: input.findings ?? [],
      actionRequired: true,
      notifyBoss: true,
    });
  }

  if (budgetFuseTripped) {
    await createOperatingCompanyBriefing(db, {
      enterpriseId,
      goalId: goal.id,
      cycleId: existing.cycleId,
      nodeId: existing.id,
      kind: 'anomaly_alert',
      authorRoleKey: 'role_a03',
      severity: 'danger',
      title: `预算触顶自动熔断：${goal.title}`,
      summary: `内部审查与执行累计花销已达预算上限 ¥${goal.budgetCapRmb.toFixed(2)}，已自动暂停推进。`,
      actionRequired: true,
      notifyBoss: true,
      dedupeKey: `budget-fuse:${goal.id}:${Math.round(goal.budgetCapRmb)}`,
    });
  }

  await db.insert(auditLogs).values({
    enterpriseId,
    scope: 'enterprise',
    actorType: 'system',
    actorId,
    action: 'operating_hub.qa.submit',
    targetType: 'operating_node',
    targetId: existing.id,
    outcome: outcome.verdict === 'approved' ? 'allowed' : 'denied',
    metadataJson: {
      score: input.score,
      hasRedlineViolation: Boolean(input.hasRedlineViolation),
      verdict: outcome.verdict,
      qaRounds: outcome.nextQaRounds,
    },
  });

  return {
    node: mapNode(updatedNode),
    review: mapNodeReview(createdReview),
    outcome,
    budgetFuseTripped,
  };
}

export async function putOperatingNodeIntoWatch(
  db: AppDatabase,
  enterpriseId: string,
  actorId: string,
  input: PutOperatingNodeIntoWatchInput,
): Promise<OperatingNodeRecord> {
  const [existing] = await db
    .select()
    .from(operatingNodes)
    .where(and(eq(operatingNodes.id, input.nodeId), eq(operatingNodes.enterpriseId, enterpriseId)));
  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应的经营节点', {
      operation: 'operating_hub.node.watch',
    });
  }

  const now = new Date();
  const nextCheckAt = new Date(now.getTime() + (input.nextCheckHours ?? 24) * 60 * 60 * 1000);
  const watchCondition: OperatingWatchCondition = {
    type: input.watchType,
    campaignIds: input.campaignIds ?? [],
    publishedAt: null,
    observationDays: input.observationDays ?? 7,
    milestonesSent: [],
    reminderSentDays: [],
    waitingReason: input.waitingReason,
  };

  // Preserve overwritten session ID so goal deletion cleans every hidden binding.
  const nextInputCtx = { ...((existing.inputContextJson ?? {}) as Record<string, unknown>) };
  if (existing.dshSessionId && input.dshSessionId && existing.dshSessionId !== input.dshSessionId) {
    const existingPrev = Array.isArray(nextInputCtx.previousDshSessionIds)
      ? nextInputCtx.previousDshSessionIds.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : [];
    nextInputCtx.previousDshSessionIds = [...new Set([...existingPrev, existing.dshSessionId])];
  }

  const [updated] = await db
    .update(operatingNodes)
    .set({
      status: 'watching',
      watchConditionJson: watchCondition,
      nextCheckAt,
      inputContextJson: nextInputCtx,
      ...(input.outputSummary !== undefined ? { outputSummary: input.outputSummary } : {}),
      ...(input.outputMetrics !== undefined ? { outputMetricsJson: input.outputMetrics } : {}),
      ...(input.artifactRefs !== undefined
        ? { artifactRefsJson: input.artifactRefs as unknown as Array<Record<string, unknown>> }
        : {}),
      ...(input.dshSessionId !== undefined ? { dshSessionId: input.dshSessionId } : {}),
      updatedAt: now,
    })
    .where(and(eq(operatingNodes.id, existing.id), eq(operatingNodes.enterpriseId, enterpriseId)))
    .returning();

  await createOperatingCompanyBriefing(db, {
    enterpriseId,
    goalId: existing.goalId,
    cycleId: existing.cycleId,
    nodeId: existing.id,
    kind: 'watch_reminder',
    authorRoleKey: existing.ownerRoleKey,
    severity: 'info',
    title: `进入持续观察：${existing.title}`,
    summary: input.waitingReason,
    actionRequired: input.watchType === 'await_publish_url',
    notifyBoss: false,
  });

  await db.insert(auditLogs).values({
    enterpriseId,
    scope: 'enterprise',
    actorType: 'system',
    actorId,
    action: 'operating_hub.node.watch',
    targetType: 'operating_node',
    targetId: existing.id,
    outcome: 'allowed',
    metadataJson: {
      watchType: input.watchType,
      observationDays: watchCondition.observationDays,
      nextCheckAt: nextCheckAt.toISOString(),
    },
  });

  return mapNode(updated!);
}

export interface OperatingWatchWakeupAction {
  enterpriseId: string;
  goalId: string;
  cycleId: string;
  sourceCycleId?: string;
  nodeId?: string;
  action: 'advance' | 'start_next_cycle' | 'start_rolling_cycle';
  reason: string;
}

export async function evaluateOperatingHubWatches(
  db: AppDatabase,
  opts: {
    enterpriseId?: string;
    goalId?: string;
    trigger?: 'publish_url' | 'channel_sync' | 'timer';
    now?: Date;
  } = {},
): Promise<{
  checkedWatchingNodes: number;
  wakeups: OperatingWatchWakeupAction[];
  briefingsCreated: number;
}> {
  const now = opts.now ?? new Date();
  const wakeups: OperatingWatchWakeupAction[] = [];
  let briefingsCreated = 0;

  const watchConds = [eq(operatingNodes.status, 'watching')];
  if (opts.enterpriseId) watchConds.push(eq(operatingNodes.enterpriseId, opts.enterpriseId));
  if (opts.goalId) watchConds.push(eq(operatingNodes.goalId, opts.goalId));

  const watchingNodes = await db
    .select()
    .from(operatingNodes)
    .where(and(...watchConds));

  for (const node of watchingNodes) {
    const [goal] = await db
      .select()
      .from(operatingGoals)
      .where(and(eq(operatingGoals.id, node.goalId), eq(operatingGoals.enterpriseId, node.enterpriseId)));
    if (!goal || goal.status !== 'active') continue;

    const watch = node.watchConditionJson ?? {};
    let campaignIds = watch.campaignIds ?? [];
    if (campaignIds.length === 0) {
      const siblingNodes = await db
        .select({ artifactRefsJson: operatingNodes.artifactRefsJson })
        .from(operatingNodes)
        .where(and(eq(operatingNodes.cycleId, node.cycleId), eq(operatingNodes.enterpriseId, node.enterpriseId)));
      const inferred = new Set<string>();
      for (const sn of siblingNodes) {
        for (const ref of sn.artifactRefsJson ?? []) {
          if (ref.kind === 'campaign' && typeof ref.id === 'string' && ref.id) {
            inferred.add(ref.id);
          }
        }
      }
      campaignIds = [...inferred];
    }

    const campRows =
      campaignIds.length > 0
        ? await db
            .select({
              id: campaigns.id,
              publishedUrl: campaigns.publishedUrl,
              updatedAt: campaigns.updatedAt,
            })
            .from(campaigns)
            .where(and(eq(campaigns.enterpriseId, node.enterpriseId), inArray(campaigns.id, campaignIds)))
        : [];

    const publishedRows = campRows.filter((c) => Boolean(c.publishedUrl && c.publishedUrl.trim()));
    const allPublished =
      campRows.length > 0 ? publishedRows.length === campRows.length : false;
    const earliestPublishedAt =
      publishedRows.length > 0
        ? new Date(Math.min(...publishedRows.map((r) => r.updatedAt.getTime())))
        : null;

    const [latestSnap] = await db
      .select({ updatedAt: channelMetricSnapshots.updatedAt, views: channelMetricSnapshots.views, followers: channelMetricSnapshots.followers })
      .from(channelMetricSnapshots)
      .where(eq(channelMetricSnapshots.enterpriseId, node.enterpriseId))
      .orderBy(desc(channelMetricSnapshots.updatedAt))
      .limit(1);

    const hasChannelSyncAfterPublish = Boolean(
      latestSnap && earliestPublishedAt && latestSnap.updatedAt.getTime() >= earliestPublishedAt.getTime(),
    );

    const enteredWatchAt = node.updatedAt;
    const decision = evaluateWatchWindowTransition(watch, enteredWatchAt, now, {
      allPublished,
      earliestPublishedAt,
      hasChannelSyncAfterPublish,
      reviewIntervalDays: goal.reviewIntervalDays,
    });

    if (decision.action === 'switch_to_observation') {
      const obsDays = watch.observationDays ?? (goal.reviewIntervalDays > 0 ? goal.reviewIntervalDays : 7);
      const publishedAtDate = earliestPublishedAt ?? now;
      const publishedAtIso = publishedAtDate.toISOString();
      await db
        .update(operatingNodes)
        .set({
          watchConditionJson: {
            ...watch,
            type: 'await_observation_window',
            campaignIds,
            publishedAt: publishedAtIso,
            observationDays: obsDays,
            waitingReason: `已收到真实发布链接，观察窗口 ${obsDays} 天（T+1 / T+3 / T+${obsDays} 自动巡检）`,
          },
          nextCheckAt: decision.nextCheckAt ?? null,
          updatedAt: now,
        })
        .where(eq(operatingNodes.id, node.id));
      // Mark parent cycle as 'observing' so rolling parallel scheduling starts counting from real publish time.
      await db
        .update(operatingCycles)
        .set({
          phase: 'observing',
          publishedAt: publishedAtDate,
          updatedAt: now,
        })
        .where(and(eq(operatingCycles.id, node.cycleId), eq(operatingCycles.enterpriseId, node.enterpriseId)));
      // Clear prior publish-URL reminders so the briefing badge drops to zero once links are backfilled.
      await db
        .update(operatingCompanyBriefings)
        .set({ actionRequired: false })
        .where(
          and(
            eq(operatingCompanyBriefings.enterpriseId, node.enterpriseId),
            eq(operatingCompanyBriefings.nodeId, node.id),
            eq(operatingCompanyBriefings.kind, 'watch_reminder'),
            eq(operatingCompanyBriefings.actionRequired, true),
          ),
        );
      const b = await createOperatingCompanyBriefing(db, {
        enterpriseId: node.enterpriseId,
        goalId: goal.id,
        cycleId: node.cycleId,
        nodeId: node.id,
        kind: 'milestone_pulse',
        authorRoleKey: 'role_a05',
        severity: 'success',
        title: `已收到发布链接 · 启动 ${obsDays} 天数据观察`,
        summary: `已检测到本轮全部 ${publishedRows.length} 篇稿件回填真实链接，系统将在 T+1 / T+3 / T+${obsDays} 自动巡检数据并解锁正式复盘。`,
        dedupeKey: `obs-start:${node.id}`,
        notifyBoss: true,
      });
      if (b) briefingsCreated += 1;
    } else if (decision.action === 'remind_publish' && decision.dayKey) {
      const reminderDays = [...new Set([...(watch.reminderSentDays ?? []), decision.dayKey])];
      await db
        .update(operatingNodes)
        .set({
          watchConditionJson: { ...watch, reminderSentDays: reminderDays },
          nextCheckAt: decision.nextCheckAt ?? null,
        })
        .where(eq(operatingNodes.id, node.id));
      const b = await createOperatingCompanyBriefing(db, {
        enterpriseId: node.enterpriseId,
        goalId: goal.id,
        cycleId: node.cycleId,
        nodeId: node.id,
        kind: 'watch_reminder',
        authorRoleKey: 'role_a01',
        severity: 'warn',
        title: `超 24 小时待发布提醒：${node.title}`,
        summary: `本轮稿件已通过内部审批但尚未全部回填真实发布链接（已回填 ${publishedRows.length}/${campRows.length || 0}）。发布并回填链接后，AI 公司将立即启动数据观察。`,
        actionRequired: true,
        dedupeKey: `remind-pub:${node.id}:${decision.dayKey}`,
        notifyBoss: true,
      });
      if (b) briefingsCreated += 1;
    } else if (decision.action === 'pulse_t1' || decision.action === 'pulse_t3') {
      const isT1 = decision.action === 'pulse_t1';
      const milestone = decision.milestoneKey ?? (isT1 ? 't1' : 't3');
      const sent = [...new Set([...(watch.milestonesSent ?? []), milestone])];
      await db
        .update(operatingNodes)
        .set({
          watchConditionJson: { ...watch, milestonesSent: sent },
          nextCheckAt: decision.nextCheckAt ?? null,
        })
        .where(eq(operatingNodes.id, node.id));
      const hoursSinceSnap = latestSnap
        ? Math.round((now.getTime() - latestSnap.updatedAt.getTime()) / (60 * 60 * 1000))
        : null;
      const freshnessNote =
        !latestSnap || !hasChannelSyncAfterPublish || (hoursSinceSnap !== null && hoursSinceSnap >= 24)
          ? ` ⚠ 渠道数据新鲜度提示：最近同步于 ${latestSnap ? latestSnap.updatedAt.toLocaleString('zh-CN') : '暂无快照'}，尚未拿到新笔记最新表现，请用浏览器插件同步一次。`
          : '';
      const b = await createOperatingCompanyBriefing(db, {
        enterpriseId: node.enterpriseId,
        goalId: goal.id,
        cycleId: node.cycleId,
        nodeId: node.id,
        kind: isT1 ? 'milestone_pulse' : 'anomaly_alert',
        authorRoleKey: 'role_a05',
        severity: isT1 ? 'info' : 'warn',
        title: isT1 ? `T+1 首日数据速报：${goal.title}` : `T+3 中期观察诊断：${goal.title}`,
        summary: latestSnap
          ? `当前最新渠道快照：粉丝 ${latestSnap.followers} · 曝光/阅读 ${latestSnap.views}。${isT1 ? '继续观察至 T+3 诊断中期趋势。' : '建议核查最新插件同步数据，观察期满后将自动触发正式复盘。'}${freshnessNote}`
          : '暂未检测到新的渠道同步快照，请在浏览器插件同步一次最新作品数据以便 AI 精准诊断。',
        dedupeKey: `pulse:${node.id}:${milestone}`,
        notifyBoss: true,
      });
      if (b) briefingsCreated += 1;
    } else if (decision.action === 'unlock_review') {
      await db
        .update(operatingNodes)
        .set({
          status: 'pending',
          nextCheckAt: null,
          watchConditionJson: {
            ...watch,
            milestonesSent: [...new Set([...(watch.milestonesSent ?? []), 't7'])],
          },
          updatedAt: now,
        })
        .where(eq(operatingNodes.id, node.id));
      wakeups.push({
        enterpriseId: node.enterpriseId,
        goalId: goal.id,
        cycleId: node.cycleId,
        nodeId: node.id,
        action: 'advance',
        reason: '观察窗口已满，解锁正式数据复盘',
      });
    }
  }

  // Check active goals ready for automatic next-cycle continuation
  const goalConds = [eq(operatingGoals.status, 'active')];
  if (opts.enterpriseId) goalConds.push(eq(operatingGoals.enterpriseId, opts.enterpriseId));
  if (opts.goalId) goalConds.push(eq(operatingGoals.id, opts.goalId));

  const activeGoals = await db
    .select()
    .from(operatingGoals)
    .where(and(...goalConds));

  for (const goal of activeGoals) {
    if (goal.budgetCapRmb - goal.spentRmb < 2) continue;
    const goalCycles = await db
      .select()
      .from(operatingCycles)
      .where(and(eq(operatingCycles.enterpriseId, goal.enterpriseId), eq(operatingCycles.goalId, goal.id)))
      .orderBy(desc(operatingCycles.cycleNo));
    const latest = goalCycles[0];
    if (latest && latest.stage === 'adjust') {
      const latestNodes = await db
        .select({ status: operatingNodes.status, nodeKind: operatingNodes.nodeKind, qaStatus: operatingNodes.qaStatus })
        .from(operatingNodes)
        .where(and(eq(operatingNodes.cycleId, latest.id), eq(operatingNodes.enterpriseId, goal.enterpriseId)));
      const allDone =
        latestNodes.length > 0 &&
        latestNodes.every((n) => n.status === 'completed' || n.status === 'skipped');
      const hasCompletedReview = latestNodes.some(
        (n) => n.nodeKind === 'data_review' && n.status === 'completed' && n.qaStatus !== 'pending',
      );
      if (allDone && hasCompletedReview && !latest.endedAt) {
        wakeups.push({
          enterpriseId: goal.enterpriseId,
          goalId: goal.id,
          cycleId: latest.id,
          action: 'start_next_cycle',
          reason: `第 ${latest.cycleNo} 轮正式复盘已通过审批，自动启动第 ${latest.cycleNo + 1} 轮`,
        });
        continue;
      }
    }

    // REQ-070: Check whether an observing goal should automatically start a rolling parallel cycle.
    // Skip when formal review just unlocked in this same tick so T+7 review -> next cycle runs without racing.
    if (wakeups.some((w) => w.goalId === goal.id && w.action === 'advance')) {
      continue;
    }
    const activeGoalCycles = goalCycles
      .filter((c) => c.status === 'active')
      .map((c) => ({
        id: c.id,
        cycleNo: c.cycleNo,
        phase: c.phase ?? 'producing',
        publishedAt: c.publishedAt,
      }));
    const rollingDecision = evaluateRollingCycleTrigger({
      goalStatus: goal.status,
      rollingIntervalDays: goal.rollingIntervalDays ?? 3,
      maxConcurrentCycles: goal.maxConcurrentCycles ?? 2,
      budgetRemainingRmb: goal.budgetCapRmb - goal.spentRmb,
      activeCycles: activeGoalCycles,
      now,
    });
    if (rollingDecision.shouldStart && rollingDecision.sourceCycleId) {
      wakeups.push({
        enterpriseId: goal.enterpriseId,
        goalId: goal.id,
        cycleId: rollingDecision.sourceCycleId,
        sourceCycleId: rollingDecision.sourceCycleId,
        action: 'start_rolling_cycle',
        reason: `上一轮发布已满 ${rollingDecision.elapsedDays ?? goal.rollingIntervalDays} 天，滚动启动下一批调研与策略`,
      });
    }
  }

  return {
    checkedWatchingNodes: watchingNodes.length,
    wakeups,
    briefingsCreated,
  };
}
