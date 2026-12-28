import {
  COHORT_DAYS,
  DomainError,
  type CohortDay,
  type CohortPlatformShareItem,
  type CohortReminderStatus,
  type CohortReviewItem,
  type CohortReviewReport,
  type CohortSliceResult,
} from '@dofwd-company/contracts';
import {
  campaignConversions,
  campaignCtaClicks,
  campaigns,
  channelContentItems,
  channelContentSnapshots,
  channelMetricSnapshots,
  chatMessages,
  chatRooms,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, gte, isNotNull, isNull, sql } from 'drizzle-orm';
import { ensureDefaultCompanyRooms } from './chat-service.js';
import {
  compareCohortMetrics,
  computeCohortSlice,
  computePlatformFollowerDelta,
  type RawContentSnapshotPoint,
} from './cohort-review.js';
import { appendAuditLog } from './control-service.js';

function utcDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000);
}

function emptySlices(): Record<CohortDay, CohortSliceResult> {
  return {
    1: { day: 1, status: 'missing', snapshotAt: null, metrics: null },
    3: { day: 3, status: 'missing', snapshotAt: null, metrics: null },
    7: { day: 7, status: 'missing', snapshotAt: null, metrics: null },
  };
}

export async function getCohortReviewReport(
  db: AppDatabase,
  enterpriseId: string,
  options?: { now?: Date },
): Promise<CohortReviewReport> {
  const now = options?.now ?? new Date();
  const fromDate7d = utcDateKey(addDays(now, -7));
  const toDate = utcDateKey(now);

  const [publishedCampaigns, contentRows, contentSnapRows, accountSnapRows, clickRows, convRows] =
    await Promise.all([
      db
        .select({
          id: campaigns.id,
          slug: campaigns.slug,
          title: campaigns.title,
          channel: campaigns.channel,
          contentFormat: campaigns.contentFormat,
          publishedAt: campaigns.publishedAt,
          metricsJson: campaigns.metricsJson,
        })
        .from(campaigns)
        .where(
          and(
            eq(campaigns.enterpriseId, enterpriseId),
            isNotNull(campaigns.publishedAt),
            isNull(campaigns.archivedAt),
          ),
        )
        .orderBy(desc(campaigns.publishedAt)),
      db
        .select()
        .from(channelContentItems)
        .where(eq(channelContentItems.enterpriseId, enterpriseId))
        .orderBy(desc(channelContentItems.publishedAt), desc(channelContentItems.updatedAt)),
      db
        .select()
        .from(channelContentSnapshots)
        .where(eq(channelContentSnapshots.enterpriseId, enterpriseId)),
      db
        .select({
          platform: channelMetricSnapshots.platform,
          accountId: channelMetricSnapshots.accountId,
          snapshotDate: channelMetricSnapshots.snapshotDate,
          followers: channelMetricSnapshots.followers,
        })
        .from(channelMetricSnapshots)
        .where(
          and(
            eq(channelMetricSnapshots.enterpriseId, enterpriseId),
            gte(channelMetricSnapshots.snapshotDate, utcDateKey(addDays(now, -14))),
          ),
        ),
      db
        .select({
          campaignId: campaignCtaClicks.campaignId,
          total: sql<number>`count(*)::int`,
        })
        .from(campaignCtaClicks)
        .where(eq(campaignCtaClicks.enterpriseId, enterpriseId))
        .groupBy(campaignCtaClicks.campaignId),
      db
        .select({
          campaignId: campaignConversions.campaignId,
          total: sql<number>`count(*)::int`,
        })
        .from(campaignConversions)
        .where(eq(campaignConversions.enterpriseId, enterpriseId))
        .groupBy(campaignConversions.campaignId),
    ]);

  const clicksByCampaign = new Map(clickRows.map((r) => [r.campaignId, Number(r.total)]));
  const convsByCampaign = new Map(convRows.map((r) => [r.campaignId, Number(r.total)]));

  const snapsByContentId = new Map<string, RawContentSnapshotPoint[]>();
  for (const row of contentSnapRows) {
    const arr = snapsByContentId.get(row.contentItemId) ?? [];
    arr.push({
      snapshotDate: row.snapshotDate,
      snapshotAt: row.snapshotAt,
      views: row.views,
      likes: row.likes,
      bookmarks: row.bookmarks,
      comments: row.comments,
      shares: row.shares,
      clicks: row.clicks,
    });
    snapsByContentId.set(row.contentItemId, arr);
  }

  const contentsByCampaign = new Map<string, (typeof contentRows)[number][]>();
  const standaloneContents: (typeof contentRows)[number][] = [];
  for (const item of contentRows) {
    if (item.linkedCampaignId) {
      const arr = contentsByCampaign.get(item.linkedCampaignId) ?? [];
      arr.push(item);
      contentsByCampaign.set(item.linkedCampaignId, arr);
    } else if (item.publishedAt) {
      standaloneContents.push(item);
    }
  }

  const rawItems: Array<{
    id: string;
    sourceKind: 'campaign' | 'content';
    title: string;
    platform: string;
    slug: string | null;
    publishedAt: Date;
    slices: Record<CohortDay, CohortSliceResult>;
    ctaClicks: number;
    conversions: number;
  }> = [];

  for (const camp of publishedCampaigns) {
    if (!camp.publishedAt) continue;
    const linked = contentsByCampaign.get(camp.id) ?? [];
    const combinedSnaps: RawContentSnapshotPoint[] = linked.flatMap(
      (c) => snapsByContentId.get(c.id) ?? [],
    );
    const slices = emptySlices();
    for (const day of COHORT_DAYS) {
      slices[day] = computeCohortSlice({
        publishedAt: camp.publishedAt,
        targetDay: day,
        now,
        snapshots: combinedSnaps,
      });
    }
    rawItems.push({
      id: camp.id,
      sourceKind: 'campaign',
      title: camp.title,
      platform: camp.channel || camp.contentFormat || 'other',
      slug: camp.slug,
      publishedAt: camp.publishedAt,
      slices,
      ctaClicks: clicksByCampaign.get(camp.id) ?? 0,
      conversions: convsByCampaign.get(camp.id) ?? 0,
    });
  }

  for (const item of standaloneContents) {
    if (!item.publishedAt) continue;
    const itemSnaps = snapsByContentId.get(item.id) ?? [];
    const slices = emptySlices();
    for (const day of COHORT_DAYS) {
      slices[day] = computeCohortSlice({
        publishedAt: item.publishedAt,
        targetDay: day,
        now,
        snapshots: itemSnaps,
      });
    }
    rawItems.push({
      id: item.id,
      sourceKind: 'content',
      title: item.title,
      platform: item.platform,
      slug: null,
      publishedAt: item.publishedAt,
      slices,
      ctaClicks: item.clicks,
      conversions: 0,
    });
  }

  rawItems.sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime());

  const items: CohortReviewItem[] = rawItems.map((item, idx) => {
    const prev = rawItems[idx + 1] ?? null;
    return {
      id: item.id,
      sourceKind: item.sourceKind,
      title: item.title,
      platform: item.platform,
      slug: item.slug,
      publishedAt: item.publishedAt.toISOString(),
      slices: item.slices,
      ctaClicks: item.ctaClicks,
      conversions: item.conversions,
      vsPrevDay1Multiple: prev
        ? compareCohortMetrics(1, item.slices[1].metrics, prev.slices[1].metrics).viewsMultiple
        : null,
      vsPrevDay3Multiple: prev
        ? compareCohortMetrics(3, item.slices[3].metrics, prev.slices[3].metrics).viewsMultiple
        : null,
      vsPrevDay7Multiple: prev
        ? compareCohortMetrics(7, item.slices[7].metrics, prev.slices[7].metrics).viewsMultiple
        : null,
    };
  });

  const latest = rawItems[0] ?? null;
  const previous = rawItems[1] ?? null;

  const latestComparison = {
    1: compareCohortMetrics(1, latest?.slices[1].metrics ?? null, previous?.slices[1].metrics ?? null),
    3: compareCohortMetrics(3, latest?.slices[3].metrics ?? null, previous?.slices[3].metrics ?? null),
    7: compareCohortMetrics(7, latest?.slices[7].metrics ?? null, previous?.slices[7].metrics ?? null),
  };

  // Platform share & 7d follower delta
  const followerDeltaMap = computePlatformFollowerDelta(accountSnapRows, fromDate7d, toDate);
  const platformAgg = new Map<string, { views: number; interactions: number }>();
  let totalViews = 0;
  let totalInteractions = 0;

  for (const item of contentRows) {
    const interactions = item.likes + item.bookmarks + item.comments + item.shares;
    const entry = platformAgg.get(item.platform) ?? { views: 0, interactions: 0 };
    entry.views += item.views;
    entry.interactions += interactions;
    platformAgg.set(item.platform, entry);
    totalViews += item.views;
    totalInteractions += interactions;
  }

  for (const plat of Object.keys(followerDeltaMap)) {
    if (!platformAgg.has(plat)) {
      platformAgg.set(plat, { views: 0, interactions: 0 });
    }
  }

  const platformShare: CohortPlatformShareItem[] = [...platformAgg.entries()]
    .map(([platform, agg]) => ({
      platform,
      views: agg.views,
      sharePct: totalViews > 0 ? Math.round((agg.views / totalViews) * 1000) / 10 : 0,
      interactions: agg.interactions,
      followerDelta7d: followerDeltaMap[platform] ?? null,
    }))
    .sort((a, b) => b.views - a.views);

  const totalCtaClicks = clickRows.reduce((sum, r) => sum + Number(r.total), 0);
  const totalConversions = convRows.reduce((sum, r) => sum + Number(r.total), 0);

  return {
    generatedAt: now.toISOString(),
    hasBaseline: Boolean(previous),
    latestItemTitle: latest?.title ?? null,
    previousItemTitle: previous?.title ?? null,
    latestComparison,
    platformShare,
    utmFunnel: {
      views: totalViews,
      interactions: totalInteractions,
      ctaClicks: totalCtaClicks,
      conversions: totalConversions,
    },
    items: items.slice(0, 30),
  };
}

export async function postWeeklyCohortReportCard(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    focusDay?: CohortDay;
    note?: string;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  const focusDay: CohortDay = input.focusDay ?? 7;

  await ensureDefaultCompanyRooms(db, input.enterpriseId, input.userId);
  const [reviewRoom] = await db
    .select({ id: chatRooms.id, title: chatRooms.title })
    .from(chatRooms)
    .where(and(eq(chatRooms.enterpriseId, input.enterpriseId), eq(chatRooms.slug, 'analytics-review')))
    .limit(1);

  if (!reviewRoom) {
    throw new DomainError('NOT_FOUND', '未找到「# 渠道数据与复盘」频道', {
      operation: 'analytics.weekly_report_card',
    });
  }

  const report = await getCohortReviewReport(db, input.enterpriseId, { now });
  const cmp = report.latestComparison[focusDay];
  const multipleText =
    cmp.viewsMultiple !== null ? `较上期同龄 ${cmp.viewsMultiple}×` : '暂无上期同龄基准';
  const summaryText = report.latestItemTitle
    ? `本周同龄复盘（第 ${focusDay} 天）：最新「${report.latestItemTitle}」${cmp.currentViews !== null ? `曝光 ${cmp.currentViews}` : '暂无当日快照'}（${multipleText}）。漏斗：曝光 ${report.utmFunnel.views} → 互动 ${report.utmFunnel.interactions} → 导流 ${report.utmFunnel.ctaClicks} → 留资 ${report.utmFunnel.conversions}。`
    : '当前暂无已发布内容快照，同步作品数据后即可生成 1 / 3 / 7 天同龄对比。';

  const cardPayload = {
    generatedAt: report.generatedAt,
    focusDay,
    summaryText,
    hasBaseline: report.hasBaseline,
    latestItemTitle: report.latestItemTitle,
    previousItemTitle: report.previousItemTitle,
    latestComparison: report.latestComparison,
    platformShare: report.platformShare.slice(0, 6),
    utmFunnel: report.utmFunnel,
    topCohorts: report.items.slice(0, 5),
    note: input.note?.trim() || null,
  };

  const inserted = await db.transaction(async (tx) => {
    const [msg] = await tx
      .insert(chatMessages)
      .values({
        enterpriseId: input.enterpriseId,
        roomId: reviewRoom.id,
        senderType: 'ai_role',
        senderUserId: null,
        senderRoleKey: 'role_a03',
        content: summaryText,
        mentionsJson: [],
        cardType: 'cohort_weekly_report',
        cardPayloadJson: cardPayload,
      })
      .returning();

    await tx
      .update(chatRooms)
      .set({ lastMessageAt: now })
      .where(eq(chatRooms.id, reviewRoom.id));

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'analytics.weekly_report_posted',
      targetType: 'chat_message',
      targetId: msg!.id,
      outcome: 'allowed',
      metadata: {
        roomId: reviewRoom.id,
        focusDay,
        hasBaseline: report.hasBaseline,
        cohortCount: report.items.length,
      },
    });

    return msg!;
  });

  return {
    roomId: reviewRoom.id,
    roomTitle: reviewRoom.title,
    message: {
      id: inserted.id,
      enterpriseId: inserted.enterpriseId,
      roomId: inserted.roomId,
      senderType: 'ai_role' as const,
      senderUserId: null,
      senderRoleKey: 'role_a03' as const,
      senderName: '数据复盘参谋',
      content: inserted.content,
      mentions: [],
      cardType: 'cohort_weekly_report' as const,
      cardPayload,
      linkedCampaignId: null,
      replyToMessageId: null,
      createdAt: inserted.createdAt.toISOString(),
    },
  };
}

/**
 * Pure DB check powering the lightweight cycle-due reminder banner in `# 渠道数据与复盘`.
 * Makes zero LLM calls so periodic reminders never silently burn tokens.
 */
export async function getCohortReminderStatus(
  db: AppDatabase,
  enterpriseId: string,
  options?: { now?: Date },
): Promise<CohortReminderStatus> {
  const now = options?.now ?? new Date();
  const sevenDaysAgo = addDays(now, -7);

  const [[lastReport], publishedCampaigns, publishedContents] = await Promise.all([
    db
      .select({ createdAt: chatMessages.createdAt })
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.enterpriseId, enterpriseId),
          eq(chatMessages.cardType, 'cohort_weekly_report'),
        ),
      )
      .orderBy(desc(chatMessages.createdAt))
      .limit(1),
    db
      .select({ id: campaigns.id, publishedAt: campaigns.publishedAt })
      .from(campaigns)
      .where(
        and(
          eq(campaigns.enterpriseId, enterpriseId),
          isNotNull(campaigns.publishedAt),
          isNull(campaigns.archivedAt),
        ),
      ),
    db
      .select({
        id: channelContentItems.id,
        linkedCampaignId: channelContentItems.linkedCampaignId,
        publishedAt: channelContentItems.publishedAt,
      })
      .from(channelContentItems)
      .where(
        and(
          eq(channelContentItems.enterpriseId, enterpriseId),
          isNotNull(channelContentItems.publishedAt),
        ),
      ),
  ]);

  const lastWeeklyReportAt = lastReport?.createdAt ?? null;
  const syncSince =
    lastWeeklyReportAt && lastWeeklyReportAt.getTime() > sevenDaysAgo.getTime()
      ? lastWeeklyReportAt
      : sevenDaysAgo;

  const [newSnapCountRow] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(channelContentSnapshots)
    .where(
      and(
        eq(channelContentSnapshots.enterpriseId, enterpriseId),
        gte(channelContentSnapshots.updatedAt, syncSince),
      ),
    );

  const baselineMs = lastWeeklyReportAt ? lastWeeklyReportAt.getTime() : 0;
  const publishedDates: Date[] = [
    ...publishedCampaigns
      .map((c) => c.publishedAt)
      .filter((d): d is Date => Boolean(d)),
    ...publishedContents
      .filter((c) => !c.linkedCampaignId)
      .map((c) => c.publishedAt)
      .filter((d): d is Date => Boolean(d)),
  ];

  let day3Count = 0;
  let day7Count = 0;
  const nowMs = now.getTime();
  for (const publishedAt of publishedDates) {
    const pubMs = publishedAt.getTime();
    const ageDays = (nowMs - pubMs) / 86_400_000;
    const day7DueMs = pubMs + 7 * 86_400_000;
    const day3DueMs = pubMs + 3 * 86_400_000;
    if (ageDays >= 7 && day7DueMs > baselineMs) {
      day7Count += 1;
    } else if (ageDays >= 3 && day3DueMs > baselineMs) {
      day3Count += 1;
    }
  }

  return {
    readyCount: day3Count + day7Count,
    day3Count,
    day7Count,
    newlySyncedCount: Number(newSnapCountRow?.total ?? 0),
    lastWeeklyReportAt: lastWeeklyReportAt ? lastWeeklyReportAt.toISOString() : null,
  };
}
