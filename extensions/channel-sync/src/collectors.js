/**
 * Read-only creator-platform data normalizers & page extraction steps.
 *
 * Extraction strategies adapted from CzzzzzzJ/mdldm-maitian (MIT License).
 * See LICENSE-THIRD-PARTY.md for full attribution and copyright notice.
 *
 * Safety invariants:
 * - Strictly read-only (never clicks publish, like, comment, follow, or DM).
 * - Never reads or transmits document.cookie or authentication tokens.
 * - Fails fast on login screens, schema drift, or missing metrics so historical
 *   data in dofwd-company is never overwritten with zeros.
 */

export function formatIsoDay(input = Date.now()) {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return null;
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseMetricCount(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : null;
  }
  const text = String(raw ?? '')
    .replace(/,/g, '')
    .replace(/\s+/g, '')
    .trim();
  if (!text) return null;
  const match = text.match(/^(\d+(?:\.\d+)?)(万|亿|k|m|w)?$/i);
  if (!match) return null;
  const unit = match[2]?.toLowerCase();
  const mult = unit === '万' || unit === 'w' ? 1e4 : unit === '亿' ? 1e8 : unit === 'k' ? 1e3 : unit === 'm' ? 1e6 : 1;
  return Math.round(Number(match[1]) * mult);
}

/**
 * Parses Xiaohongshu /api/galaxy/creator/data/fans/overall_new into daily snapshots
 * (up to 30 days backfill).
 */
export function normalizeXhsFanHistory(apiJson, todayDate = formatIsoDay()) {
  const thirty = apiJson?.data?.thirty;
  if (!thirty || typeof thirty !== 'object') {
    throw new Error('小红书粉丝趋势接口格式已变化，未写入数据');
  }
  const totalNow = parseMetricCount(thirty.fans_count);
  if (totalNow == null) {
    throw new Error('未读取到小红书总粉丝数');
  }
  const list = Array.isArray(thirty.fans_list) ? thirty.fans_list : [];
  const snapshots = [];
  const seen = new Set();
  for (const item of list) {
    const day = formatIsoDay(item?.date);
    const count = parseMetricCount(item?.count);
    if (!day || count == null || seen.has(day)) continue;
    seen.add(day);
    snapshots.push({
      snapshotDate: day,
      followers: count,
      views: 0,
      likes: 0,
      bookmarks: 0,
      comments: 0,
      shares: 0,
      clicks: 0,
    });
  }
  if (!seen.has(todayDate)) {
    snapshots.push({
      snapshotDate: todayDate,
      followers: totalNow,
      views: 0,
      likes: 0,
      bookmarks: 0,
      comments: 0,
      shares: 0,
      clicks: 0,
    });
  }
  return snapshots.sort((a, b) => a.snapshotDate.localeCompare(b.snapshotDate));
}

export function extractXhsReportedNoteCount(pageText) {
  const text = String(pageText ?? '');
  const match = text.match(/(?:全部|已发布)\s*(\d+)/);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function formatSyncSummary({
  snapshots = [],
  snapshotsUpserted,
  contents = [],
  contentsUpserted,
  deduplicated = false,
}) {
  const snapCount = snapshotsUpserted ?? snapshots.length;
  const contentCount = contentsUpserted ?? contents.length;
  const dedupSuffix = deduplicated ? '（已去重）' : '';
  if (Array.isArray(snapshots) && snapshots.length > 0) {
    const latest = snapshots[snapshots.length - 1];
    const followers = latest?.followers;
    if (typeof followers === 'number' && Number.isFinite(followers)) {
      return `粉丝 ${followers}（${snapCount} 天快照）· 作品 ${contentCount} 条${dedupSuffix}`;
    }
  }
  return `快照 ${snapCount} 天 · 作品 ${contentCount} 条${dedupSuffix}`;
}

/**
 * Parses Xiaohongshu creator note cards read purely from rendered DOM.
 */
export function normalizeXhsNotes(rawCards) {
  if (!Array.isArray(rawCards)) {
    throw new Error('小红书作品列表格式不正确');
  }
  const out = [];
  const seen = new Set();
  for (const card of rawCards) {
    const id = String(card?.id ?? '').trim();
    if (!id || !/^[\w-]+$/.test(id)) {
      throw new Error('小红书作品 ID 未读取到，已中止本次同步');
    }
    if (seen.has(id)) continue;
    seen.add(id);
    if (card.unpublished) continue;

    const stats = Array.isArray(card.stats) ? card.stats : [];
    const views = parseMetricCount(stats[0]);
    const title = String(card.title ?? '').trim();
    if (!title || stats.length < 5 || views == null) {
      throw new Error(`小红书作品指标读取不完整：${id}`);
    }
    const normalizedTime = String(card.time ?? '')
      .replace(/[–—]/g, '-')
      .replace(/\s+/g, ' ')
      .trim();
    const publishedAt =
      normalizedTime && /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}$/.test(normalizedTime)
        ? new Date(normalizedTime.replace(' ', 'T') + ':00+08:00').toISOString()
        : null;

    out.push({
      externalContentId: id,
      title,
      contentUrl: `https://www.xiaohongshu.com/explore/${id}`,
      publishedAt,
      views,
      comments: parseMetricCount(stats[1]) ?? 0,
      likes: parseMetricCount(stats[2]) ?? 0,
      bookmarks: parseMetricCount(stats[3]) ?? 0,
      shares: parseMetricCount(stats[4]) ?? 0,
      clicks: 0,
    });
  }
  return out;
}

/**
 * Parses Douyin video objects extracted from __reactFiber on creator content cards.
 */
export function normalizeDouyinVideos(rawVideos, nowMs = Date.now()) {
  if (!Array.isArray(rawVideos)) {
    throw new Error('抖音作品列表格式不正确');
  }
  const out = [];
  const seen = new Set();
  for (const video of rawVideos) {
    const id = String(video?.aweme_id ?? '').trim();
    if (!/^\d+$/.test(id)) {
      throw new Error('抖音作品数据格式已变化，已中止本次同步');
    }
    if (seen.has(id)) continue;
    seen.add(id);

    const pubSec = Number(video.publish_time || video.create_time || 0);
    if (video.status?.in_reviewing || (pubSec > 0 && pubSec * 1000 > nowMs)) {
      continue;
    }
    const stat = video.statistics;
    if (!stat || typeof stat !== 'object') {
      throw new Error(`抖音作品统计数据未读到：${id}`);
    }
    const views = parseMetricCount(stat.play_count);
    if (views == null) {
      throw new Error(`抖音作品播放量异常：${id}`);
    }
    out.push({
      externalContentId: id,
      title: String(video.item_title || video.desc || id).trim().slice(0, 240),
      contentUrl: `https://www.douyin.com/video/${id}`,
      publishedAt: pubSec > 0 ? new Date(pubSec * 1000).toISOString() : null,
      views,
      likes: parseMetricCount(stat.digg_count) ?? 0,
      comments: parseMetricCount(stat.comment_count) ?? 0,
      bookmarks: parseMetricCount(stat.collect_count) ?? 0,
      shares: parseMetricCount(stat.share_count) ?? 0,
      clicks: 0,
    });
  }
  return out;
}

/**
 * Parses Bilibili /x/web/index/stat + /x/web/data/v2/overview/stat/graph
 * and backfills daily follower totals (up to 90 days) backward from today.
 */
export function normalizeBilibiliFans(statJson, graphJson, todayDate = formatIsoDay()) {
  const totalNow = parseMetricCount(statJson?.data?.total_fans);
  if (totalNow == null) {
    throw new Error('B 站账号未登录或粉丝数格式异常');
  }
  const todayInc = Number(statJson?.data?.incr_fans ?? 0) || 0;
  const tendency = Array.isArray(graphJson?.data?.tendency) ? graphJson.data.tendency : [];

  const hist = tendency
    .map((item) => ({
      day: formatIsoDay(Number(item?.date_key) * 1000),
      net: Number(item?.total_inc ?? 0) || 0,
    }))
    .filter((item) => item.day && item.day < todayDate)
    .sort((a, b) => (a.day < b.day ? 1 : -1));

  const snapshots = [
    {
      snapshotDate: todayDate,
      followers: totalNow,
      views: 0,
      likes: 0,
      bookmarks: 0,
      comments: 0,
      shares: 0,
      clicks: 0,
    },
  ];
  let running = totalNow - todayInc;
  for (const row of hist) {
    snapshots.push({
      snapshotDate: row.day,
      followers: Math.max(0, running),
      views: 0,
      likes: 0,
      bookmarks: 0,
      comments: 0,
      shares: 0,
      clicks: 0,
    });
    running -= row.net;
  }
  return snapshots.sort((a, b) => a.snapshotDate.localeCompare(b.snapshotDate));
}

export function normalizeBilibiliArchives(apiJson) {
  if (apiJson?.code === -101) {
    throw new Error('B 站账号未登录，请先在当前浏览器登录创作中心');
  }
  if (apiJson?.code !== 0) {
    throw new Error(`B 站稿件接口返回错误（code=${String(apiJson?.code)}）`);
  }
  const rows = apiJson?.data?.arc_audits;
  if (!Array.isArray(rows)) {
    throw new Error('B 站稿件列表格式异常');
  }
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    const a = row?.Archive;
    const s = row?.stat;
    const bvid = String(a?.bvid ?? '').trim();
    if (!/^BV[0-9A-Za-z]{10}$/.test(bvid)) {
      throw new Error('B 站稿件 BV 号格式异常');
    }
    if (seen.has(bvid)) continue;
    seen.add(bvid);
    if (a.state != null && a.state < 0) continue;

    const views = parseMetricCount(s?.view);
    if (!a.title || views == null) {
      throw new Error(`B 站稿件指标异常：${bvid}`);
    }
    out.push({
      externalContentId: bvid,
      title: String(a.title).trim(),
      contentUrl: `https://www.bilibili.com/video/${bvid}/`,
      publishedAt: a.pubdate > 0 ? new Date(a.pubdate * 1000).toISOString() : null,
      views,
      likes: parseMetricCount(s?.like) ?? 0,
      comments: parseMetricCount(s?.reply) ?? 0,
      bookmarks: parseMetricCount(s?.favorite) ?? 0,
      shares: parseMetricCount(s?.share) ?? 0,
      clicks: 0,
    });
  }
  return out;
}

export function normalizeXFollowerText(text, todayDate = formatIsoDay()) {
  const cleaned = String(text ?? '').replace(/\n/g, ' ').trim();
  const match = cleaned.match(/([\d,.]+\s*[KM万]?)/i);
  const followers = parseMetricCount(match?.[1]);
  if (followers == null) {
    throw new Error('未在 X 主页读取到粉丝数，请确认 Handle 正确且已登录');
  }
  return [
    {
      snapshotDate: todayDate,
      followers,
      views: 0,
      likes: 0,
      bookmarks: 0,
      comments: 0,
      shares: 0,
      clicks: 0,
    },
  ];
}

export function normalizeWechatOaSummary(raw, todayDate = formatIsoDay()) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('微信公众号后台数据格式异常');
  }
  const followers = parseMetricCount(raw.followers);
  if (followers == null) {
    throw new Error('未在微信公众号后台读取到总用户数，请确认已扫码登录');
  }
  const contents = [];
  for (const item of Array.isArray(raw.articles) ? raw.articles : []) {
    const title = String(item?.title ?? '').trim();
    if (!title) continue;
    contents.push({
      externalContentId: String(item.id || `wx-${title.slice(0, 24)}`),
      title,
      contentUrl: item.url || null,
      publishedAt: item.publishedAt || null,
      views: parseMetricCount(item.views) ?? 0,
      likes: parseMetricCount(item.likes) ?? 0,
      bookmarks: 0,
      comments: parseMetricCount(item.comments) ?? 0,
      shares: parseMetricCount(item.shares) ?? 0,
      clicks: 0,
    });
  }
  return {
    snapshots: [
      {
        snapshotDate: todayDate,
        followers,
        views: 0,
        likes: 0,
        bookmarks: 0,
        comments: 0,
        shares: 0,
        clicks: 0,
      },
    ],
    contents,
  };
}

export const PLATFORM_HOME_HOSTS = {
  xiaohongshu: 'creator.xiaohongshu.com',
  douyin: 'creator.douyin.com',
  bilibili: 'member.bilibili.com',
  x: 'x.com',
  wechat_oa: 'mp.weixin.qq.com',
};
