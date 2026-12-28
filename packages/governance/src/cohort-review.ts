/**
 * 1 / 3 / 7-day Cohort Review calculation engine.
 * Inspired by CzzzzzzJ/mdldm-maitian ("麦田", MIT License)
 * and adapted for dofwd-company's multi-enterprise analytics & channel snapshots.
 */
import type {
  CohortComparisonMetrics,
  CohortDay,
  CohortSliceMetrics,
  CohortSliceResult,
} from '@dofwd-company/contracts';

const DAY_MS = 86_400_000;
const WINDOW_BEFORE_MS = 12 * 3_600_000;
const WINDOW_AFTER_MS = 24 * 3_600_000;

export interface RawContentSnapshotPoint {
  snapshotDate: string; // YYYY-MM-DD
  snapshotAt: Date;
  views: number;
  likes: number;
  bookmarks: number;
  comments: number;
  shares: number;
  clicks: number;
}

export interface RawFollowerSnapshotPoint {
  platform: string;
  accountId: string;
  snapshotDate: string; // YYYY-MM-DD
  followers: number;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function toMetrics(point: RawContentSnapshotPoint): CohortSliceMetrics {
  const interactions = point.likes + point.bookmarks + point.comments + point.shares;
  const engagementRate = point.views > 0 ? round2((interactions / point.views) * 100) : 0;
  return {
    views: point.views,
    likes: point.likes,
    bookmarks: point.bookmarks,
    comments: point.comments,
    shares: point.shares,
    clicks: point.clicks,
    interactions,
    engagementRate,
  };
}

function toUtcDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Computes a Day-N cohort slice for one published item.
 * - Returns `pending` if the item has not yet reached Day-N after publication.
 * - Prioritizes the closest snapshot inside [targetMs - 12h, targetMs + 24h].
 * - Falls back to a same-UTC-day snapshotDate match when exact timestamp is missing.
 * - Returns `missing` (null metrics) when no real snapshot exists — never fabricates data.
 */
export function computeCohortSlice(input: {
  publishedAt: Date;
  targetDay: CohortDay;
  now: Date;
  snapshots: RawContentSnapshotPoint[];
}): CohortSliceResult {
  const targetMs = input.publishedAt.getTime() + input.targetDay * DAY_MS;
  if (input.now.getTime() < targetMs) {
    return {
      day: input.targetDay,
      status: 'pending',
      snapshotAt: null,
      metrics: null,
    };
  }

  const windowMatches = input.snapshots
    .map((point) => ({
      point,
      diff: Math.abs(point.snapshotAt.getTime() - targetMs),
      offset: point.snapshotAt.getTime() - targetMs,
    }))
    .filter((item) => item.offset >= -WINDOW_BEFORE_MS && item.offset <= WINDOW_AFTER_MS)
    .sort((a, b) => a.diff - b.diff);

  if (windowMatches[0]) {
    return {
      day: input.targetDay,
      status: 'ready',
      snapshotAt: windowMatches[0].point.snapshotAt.toISOString(),
      metrics: toMetrics(windowMatches[0].point),
    };
  }

  const targetDateKey = toUtcDateKey(new Date(targetMs));
  const dateFallback = input.snapshots
    .filter((point) => point.snapshotDate === targetDateKey)
    .sort((a, b) => b.snapshotAt.getTime() - a.snapshotAt.getTime())[0];

  if (dateFallback) {
    return {
      day: input.targetDay,
      status: 'ready',
      snapshotAt: dateFallback.snapshotAt.toISOString(),
      metrics: toMetrics(dateFallback),
    };
  }

  return {
    day: input.targetDay,
    status: 'missing',
    snapshotAt: null,
    metrics: null,
  };
}

export function compareCohortMetrics(
  day: CohortDay,
  current: CohortSliceMetrics | null,
  previous: CohortSliceMetrics | null,
): CohortComparisonMetrics {
  const currentViews = current ? current.views : null;
  const previousViews = previous ? previous.views : null;
  const viewsMultiple =
    current !== null && previous !== null && previous.views > 0
      ? round2(current.views / previous.views)
      : null;

  const currentEngagementRate = current ? current.engagementRate : null;
  const previousEngagementRate = previous ? previous.engagementRate : null;
  const engagementRateDelta =
    current !== null && previous !== null
      ? round2(current.engagementRate - previous.engagementRate)
      : null;

  return {
    day,
    currentViews,
    previousViews,
    viewsMultiple,
    currentEngagementRate,
    previousEngagementRate,
    engagementRateDelta,
  };
}

/**
 * Computes net follower delta per platform inside [fromDate, toDate].
 * Returns `null` for a platform when no account on that platform has at least 2 snapshot dates.
 */
export function computePlatformFollowerDelta(
  snapshots: RawFollowerSnapshotPoint[],
  fromDate: string,
  toDate: string,
): Record<string, number | null> {
  const byPlatformAccount = new Map<string, RawFollowerSnapshotPoint[]>();
  for (const snap of snapshots) {
    if (snap.snapshotDate < fromDate || snap.snapshotDate > toDate) continue;
    const key = `${snap.platform}::${snap.accountId}`;
    const list = byPlatformAccount.get(key) ?? [];
    list.push(snap);
    byPlatformAccount.set(key, list);
  }

  const totals = new Map<string, { sum: number; hasValidAccount: boolean }>();
  for (const [key, list] of byPlatformAccount.entries()) {
    const platform = key.split('::')[0]!;
    if (!totals.has(platform)) totals.set(platform, { sum: 0, hasValidAccount: false });
    if (list.length < 2) continue;
    list.sort((a, b) => a.snapshotDate.localeCompare(b.snapshotDate));
    const first = list[0]!;
    const last = list[list.length - 1]!;
    const entry = totals.get(platform)!;
    entry.sum += last.followers - first.followers;
    entry.hasValidAccount = true;
  }

  const result: Record<string, number | null> = {};
  for (const [platform, entry] of totals.entries()) {
    result[platform] = entry.hasValidAccount ? entry.sum : null;
  }
  return result;
}
