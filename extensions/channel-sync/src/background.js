import {
  extractXhsReportedNoteCount,
  formatIsoDay,
  formatSyncSummary,
  normalizeBilibiliArchives,
  normalizeBilibiliFans,
  normalizeDouyinVideos,
  normalizeWechatOaSummary,
  normalizeXFollowerText,
  normalizeXhsFanHistory,
  normalizeXhsNotes,
  PLATFORM_HOME_HOSTS,
} from './collectors.js';
import {
  buildSyncPayload,
  parsePairingConfig,
  pingBinding,
  pushSyncData,
} from './protocol.js';

const STORAGE_KEYS = {
  bindings: 'dofwd_channel_bindings',
  autoSyncHours: 'dofwd_auto_sync_hours',
};
const ALARM_NAME = 'dofwd-channel-auto-sync';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function loadState() {
  const data = await chrome.storage.local.get([STORAGE_KEYS.bindings, STORAGE_KEYS.autoSyncHours]);
  return {
    bindings: Array.isArray(data[STORAGE_KEYS.bindings]) ? data[STORAGE_KEYS.bindings] : [],
    autoSyncHours: Number(data[STORAGE_KEYS.autoSyncHours] || 0),
  };
}

async function saveBindings(bindings) {
  await chrome.storage.local.set({ [STORAGE_KEYS.bindings]: bindings });
}

async function configureAlarm(hours) {
  await chrome.alarms.clear(ALARM_NAME);
  if (hours > 0) {
    chrome.alarms.create(ALARM_NAME, { periodInMinutes: Math.max(60, hours * 60) });
  }
}

async function waitForTabReady(tabId, timeoutMs = 20_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab?.status === 'complete') return;
    } catch {
      throw new Error('临时采集标签页已意外关闭');
    }
    await sleep(400);
  }
}

async function withBackgroundTab(url, waitMs, fn) {
  const tab = await chrome.tabs.create({ url, active: false });
  try {
    await waitForTabReady(tab.id);
    if (waitMs > 0) await sleep(waitMs);
    return await fn(tab.id);
  } finally {
    await chrome.tabs.remove(tab.id).catch(() => undefined);
  }
}

async function execInTab(tabId, func, args = [], world = 'ISOLATED') {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func,
    args,
    world,
  });
  return results?.[0]?.result;
}

async function withXhsNoteManagerTab(fn) {
  const existing = await chrome.tabs
    .query({ url: 'https://creator.xiaohongshu.com/new/note-manager*' })
    .catch(() => []);
  const reusable = existing.find((t) => typeof t?.id === 'number');
  if (reusable) {
    await waitForTabReady(reusable.id);
    return fn(reusable.id);
  }
  return withBackgroundTab('https://creator.xiaohongshu.com/new/note-manager?source=official', 0, fn);
}

async function collectXhsData() {
  const fansRaw = await withBackgroundTab('https://creator.xiaohongshu.com/statistics/fans-data', 3500, async (tabId) =>
    execInTab(tabId, async () => {
      if (/\/login(?:[/?#]|$)/.test(location.href)) return { error: '小红书未登录，请先在 Chrome 登录创作者后台' };
      const res = await fetch('/api/galaxy/creator/data/fans/overall_new', { credentials: 'include' });
      if (!res.ok) return { error: `粉丝趋势接口返回 HTTP ${res.status}` };
      return { body: await res.json() };
    }),
  );
  if (fansRaw?.error) throw new Error(fansRaw.error);
  const snapshots = normalizeXhsFanHistory(fansRaw?.body);

  // Conservative DOM-only read on note-manager (reuses already-open tab to avoid background throttling).
  const notesRaw = await withXhsNoteManagerTab(async (tabId) => {
    const cards = [];
    const seen = new Set();
    let reportedTotal = null;

    // Wait actively (up to 18s) until cards render, login screen shows, or confirmed empty state appears.
    const started = Date.now();
    while (Date.now() - started < 18_000) {
      const probe = await execInTab(tabId, () => {
        const text = document.body.innerText || '';
        const nodeCount = document.querySelectorAll('.note-card').length;
        const isLogin =
          /\/login(?:[/?#]|$)/.test(location.href) ||
          (nodeCount === 0 && /扫码登录|手机号登录|验证码登录/.test(text));
        const countMatch = text.match(/(?:全部|已发布)\s*(\d+)/);
        const total = countMatch ? Number(countMatch[1]) : null;
        const empty = /暂无笔记|还没有发布|暂无内容/.test(text);
        return { nodeCount, isLogin, total, empty };
      });
      if (probe?.isLogin) throw new Error('小红书未登录，请先在 Chrome 登录创作者后台');
      if (typeof probe?.total === 'number') reportedTotal = probe.total;
      if (probe?.nodeCount > 0) break;
      if (probe?.empty && (probe.total === 0 || probe.total == null)) break;
      await sleep(600);
    }

    for (let page = 0; page < 10; page += 1) {
      const snap = await execInTab(tabId, () => {
        const text = document.body.innerText || '';
        const nodes = [...document.querySelectorAll('.note-card')];
        if (/\/login(?:[/?#]|$)/.test(location.href) || (!nodes.length && /扫码登录|手机号登录|验证码登录/.test(text))) {
          return { error: '小红书未登录，请先在 Chrome 登录创作者后台' };
        }
        const items = nodes.map((c) => {
          let id = '';
          try {
            id = JSON.parse(c.getAttribute('data-impression') || '{}').noteTarget.value.noteId || '';
          } catch {
            id = '';
          }
          if (!id) {
            const link = c.querySelector('a[href*="/explore/"], a[href*="/note/"]');
            const m = link?.getAttribute('href')?.match(/\/(?:explore|note)\/([\w-]+)/);
            if (m) id = m[1];
          }
          const cardText = c.innerText || '';
          const normalizedCardText = cardText.replace(/[–—]/g, '-');

          let title = (c.querySelector('.note-card__title')?.innerText || '').trim();
          if (!title) {
            title = (c.querySelector('[class*="title"]')?.innerText || '').trim();
          }
          if (!title) {
            const lines = normalizedCardText
              .split('\n')
              .map((l) => l.trim())
              .filter(
                (l) =>
                  l &&
                  !/^\d{4}-\d{2}-\d{2}/.test(l) &&
                  !/^[\d,.]+[万亿kmw]?$/i.test(l) &&
                  !/^(?:仅互关好友可见|仅自己可见|审核中|未通过|定时发布|已发布|置顶)$/.test(l),
              );
            title = lines[0] || '';
          }

          let stats = [...c.querySelectorAll('.note-card__stat')].map((e) => e.innerText.trim());
          if (stats.length < 5) {
            stats = [...c.querySelectorAll('[class*="stat"]')].map((e) => e.innerText.trim()).filter(Boolean);
          }
          if (stats.length < 5) {
            const metricNums = [...c.querySelectorAll('span, div')]
              .filter((el) => el.children.length === 0)
              .map((el) => el.textContent.trim())
              .filter((v) => /^\d+(?:\.\d+)?[万亿kmw]?$/i.test(v));
            if (metricNums.length >= 5) stats = metricNums.slice(-5);
          }

          return {
            id,
            title,
            unpublished: /审核中|审核未通过|定时发布|笔记未通过|未发布|草稿|已删除/.test(normalizedCardText),
            time: (normalizedCardText.match(/\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/) || [])[0] || '',
            stats,
          };
        });
        const nextBtn = [...document.querySelectorAll('button,[role="button"],a')].find((e) => {
          const r = e.getBoundingClientRect();
          const label = e.getAttribute('aria-label') || e.getAttribute('title') || e.innerText || '';
          return r.width > 0 && r.height > 0 && (/下一页|next page/i.test(label) || /btn-next|pagination-next|next-page/.test(String(e.className)));
        });
        const ended =
          !nextBtn ||
          nextBtn.disabled ||
          nextBtn.getAttribute('aria-disabled') === 'true' ||
          /disabled/.test(String(nextBtn.className));
        if (!ended) nextBtn.click();
        return { items, ended, empty: /暂无笔记|还没有发布|暂无内容/.test(text), pageText: text.slice(0, 600) };
      });
      if (snap?.error) throw new Error(snap.error);
      const countFromPage = extractXhsReportedNoteCount(snap?.pageText);
      if (typeof countFromPage === 'number') reportedTotal = countFromPage;
      let added = 0;
      for (const item of snap?.items ?? []) {
        if (item.id && !seen.has(item.id)) {
          seen.add(item.id);
          cards.push(item);
          added += 1;
        }
      }
      if (snap?.ended || snap?.empty || (page > 0 && added === 0)) break;
      await sleep(1200);
    }

    if (cards.length === 0 && typeof reportedTotal === 'number' && reportedTotal > 0) {
      throw new Error(
        `小红书后台显示有 ${reportedTotal} 条笔记，但未读取到卡片（可能页面加载较慢或结构变化），请保持笔记管理页打开后重试`,
      );
    }
    return cards;
  });

  const contents = normalizeXhsNotes(notesRaw);
  return { snapshots, contents };
}

async function collectDouyinData() {
  const fanRaw = await withBackgroundTab('https://creator.douyin.com/creator-micro/home', 3500, async (tabId) =>
    execInTab(tabId, async () => {
      if (/login|sso/.test(location.href)) return { error: '抖音未登录，请先在 Chrome 登录创作者中心' };
      const res = await fetch('/web/api/media/user/info/', { credentials: 'include' });
      if (!res.ok) return { error: `抖音用户信息接口返回 HTTP ${res.status}` };
      const json = await res.json();
      return { followers: json?.user?.follower_count ?? null };
    }),
  );
  if (fanRaw?.error) throw new Error(fanRaw.error);
  const followers = Number(fanRaw?.followers);
  if (!Number.isFinite(followers) || followers < 0) {
    throw new Error('未读取到抖音粉丝数，请确认已登录创作者中心');
  }
  const snapshots = [
    {
      snapshotDate: formatIsoDay(),
      followers: Math.round(followers),
      views: 0,
      likes: 0,
      bookmarks: 0,
      comments: 0,
      shares: 0,
      clicks: 0,
    },
  ];

  // Read __reactFiber strictly from MAIN world (read-only object traversal).
  const videosRaw = await withBackgroundTab('https://creator.douyin.com/creator-micro/content/manage', 4500, async (tabId) =>
    execInTab(
      tabId,
      () => {
        const cards = [...document.querySelectorAll('[class*=video-card-]')];
        const text = document.body.innerText || '';
        if (!cards.length && /扫码登录|登录后查看|请先登录/.test(text)) {
          return { error: '抖音未登录，请先在 Chrome 登录创作者中心' };
        }
        const videos = [];
        for (const card of cards) {
          const key = Object.keys(card).find((k) => k.startsWith('__reactFiber'));
          let fiber = key ? card[key] : null;
          let found = null;
          for (let i = 0; i < 25 && fiber; i += 1, fiber = fiber.return) {
            if (!fiber.memoizedProps) continue;
            found = Object.values(fiber.memoizedProps).find(
              (v) => v && typeof v === 'object' && v.aweme_id && v.desc !== undefined,
            );
            if (found) break;
          }
          if (found) {
            videos.push({
              aweme_id: String(found.aweme_id),
              item_title: found.item_title,
              desc: found.desc,
              publish_time: found.publish_time,
              create_time: found.create_time,
              status: found.status ? { in_reviewing: Boolean(found.status.in_reviewing) } : null,
              statistics: found.statistics
                ? {
                    play_count: found.statistics.play_count,
                    digg_count: found.statistics.digg_count,
                    comment_count: found.statistics.comment_count,
                    collect_count: found.statistics.collect_count,
                    share_count: found.statistics.share_count,
                  }
                : null,
            });
          }
        }
        return { videos };
      },
      [],
      'MAIN',
    ),
  );
  if (videosRaw?.error) throw new Error(videosRaw.error);
  const contents = normalizeDouyinVideos(videosRaw?.videos ?? []);
  return { snapshots, contents };
}

async function collectBilibiliData() {
  const result = await withBackgroundTab('https://member.bilibili.com/platform/home', 3000, async (tabId) =>
    execInTab(tabId, async () => {
      const [statRes, graphRes, arcRes] = await Promise.all([
        fetch('/x/web/index/stat', { credentials: 'include' }).then((r) => r.json()),
        fetch('/x/web/data/v2/overview/stat/graph?period=2&s_locale=zh_CN&type=fan', { credentials: 'include' }).then((r) => r.json()),
        fetch('/x/web/archives?status=pubed&pn=1&ps=50&coop=1', { credentials: 'include' }).then((r) => r.json()),
      ]);
      return { statRes, graphRes, arcRes };
    }),
  );
  const snapshots = normalizeBilibiliFans(result?.statRes, result?.graphRes);
  const contents = normalizeBilibiliArchives(result?.arcRes);
  return { snapshots, contents };
}

async function collectXData(binding) {
  const handle = String(binding.accountHandle ?? '').replace(/^@/, '').trim();
  if (!handle) {
    throw new Error('请先在 dofwd-company 账号基础信息中填写 X @Handle');
  }
  const text = await withBackgroundTab(`https://x.com/${encodeURIComponent(handle)}`, 4500, async (tabId) =>
    execInTab(tabId, () => {
      const el = document.querySelector('a[href$="/verified_followers"],a[href$="/followers"]');
      return el ? el.innerText : '';
    }),
  );
  return { snapshots: normalizeXFollowerText(text), contents: [] };
}

async function collectWechatOaData() {
  const raw = await withBackgroundTab('https://mp.weixin.qq.com/', 3500, async (tabId) =>
    execInTab(tabId, () => {
      const text = document.body.innerText || '';
      if (/扫码登录|使用账号登录/.test(text) && !/总用户数/.test(text)) {
        return { error: '微信公众号后台未登录，请先在 Chrome 扫码登录 mp.weixin.qq.com' };
      }
      const fanMatch = text.match(/总用户数[\s\S]{0,40}?([\d,]+)/);
      return {
        followers: fanMatch ? fanMatch[1] : null,
        articles: [],
      };
    }),
  );
  if (raw?.error) throw new Error(raw.error);
  return normalizeWechatOaSummary(raw);
}

async function collectForPlatform(binding) {
  switch (binding.platform) {
    case 'xiaohongshu':
      return collectXhsData();
    case 'douyin':
      return collectDouyinData();
    case 'bilibili':
      return collectBilibiliData();
    case 'x':
      return collectXData(binding);
    case 'wechat_oa':
      return collectWechatOaData();
    default:
      throw new Error(`暂不支持该平台：${binding.platform}`);
  }
}

async function syncBindingAccount(bindingId) {
  const { bindings } = await loadState();
  const idx = bindings.findIndex((b) => b.id === bindingId);
  if (idx === -1) throw new Error('未找到对应的绑定账号');
  const binding = bindings[idx];

  try {
    const { snapshots, contents } = await collectForPlatform(binding);
    const submissionId = `ext-${binding.accountId.slice(0, 8)}-${Date.now()}`;
    const payload = buildSyncPayload({
      platform: binding.platform,
      pageHost: PLATFORM_HOME_HOSTS[binding.platform],
      snapshots,
      contents,
      submissionId,
    });
    const receipt = await pushSyncData(binding, payload);
    const summary = formatSyncSummary({
      snapshots,
      snapshotsUpserted: receipt.snapshotsUpserted,
      contents,
      contentsUpserted: receipt.contentsUpserted,
      deduplicated: receipt.deduplicated,
    });
    bindings[idx] = {
      ...binding,
      lastSyncAt: new Date().toISOString(),
      lastSyncStatus: 'success',
      lastSyncSummary: summary,
      lastSyncError: null,
    };
    await saveBindings(bindings);
    return { ok: true, binding: bindings[idx], receipt };
  } catch (error) {
    const msg = error instanceof Error ? error.message : '同步失败';
    bindings[idx] = {
      ...binding,
      lastSyncAt: new Date().toISOString(),
      lastSyncStatus: 'failed',
      lastSyncError: msg,
    };
    await saveBindings(bindings);
    throw error;
  }
}

async function syncAllBindings() {
  const { bindings } = await loadState();
  for (const b of bindings) {
    try {
      await syncBindingAccount(b.id);
    } catch {
      // Individual failure is recorded on the binding row; continue syncing remaining accounts.
    }
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    void syncAllBindings();
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    switch (message?.type) {
      case 'GET_STATE': {
        return { ok: true, ...(await loadState()) };
      }
      case 'BIND_ACCOUNT': {
        const parsed = parsePairingConfig(message.rawConfig);
        const ping = await pingBinding(parsed);
        const { bindings } = await loadState();
        const record = {
          ...parsed,
          accountName: ping.account.displayName || parsed.accountName,
          accountHandle: ping.account.accountHandle || null,
          enterpriseName: ping.enterprise?.name || null,
          lastSyncAt: null,
          lastSyncStatus: null,
          lastSyncSummary: null,
          lastSyncError: null,
        };
        const next = [...bindings.filter((b) => b.id !== record.id), record];
        await saveBindings(next);
        return { ok: true, binding: record, ping };
      }
      case 'PING_ACCOUNT': {
        const { bindings } = await loadState();
        const binding = bindings.find((b) => b.id === message.bindingId);
        if (!binding) throw new Error('绑定账号不存在');
        const ping = await pingBinding(binding);
        return { ok: true, ping };
      }
      case 'SYNC_ACCOUNT': {
        return await syncBindingAccount(message.bindingId);
      }
      case 'REMOVE_ACCOUNT': {
        const { bindings } = await loadState();
        const next = bindings.filter((b) => b.id !== message.bindingId);
        await saveBindings(next);
        return { ok: true, bindings: next };
      }
      case 'SET_AUTO_SYNC': {
        const hours = [0, 6, 12, 24].includes(Number(message.hours)) ? Number(message.hours) : 0;
        await chrome.storage.local.set({ [STORAGE_KEYS.autoSyncHours]: hours });
        await configureAlarm(hours);
        return { ok: true, autoSyncHours: hours };
      }
      default:
        throw new Error('未知操作指令');
    }
  })()
    .then((res) => sendResponse(res))
    .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  return true;
});
