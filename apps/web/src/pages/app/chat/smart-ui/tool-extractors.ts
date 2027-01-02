import {
  isSafeExternalHttpHref,
  isSafeImageMediaUrl,
  isSafeInternalAppHref,
  type SmartUiAction,
  type SmartUiBadgeTone,
  type SmartUiBlock,
  type SmartUiTrustTone,
  type ToolSmartUiBundle,
} from './types.ts';

export interface MinimalToolPart {
  type: string;
  name?: string;
  failed?: boolean;
  result?: ReadonlyArray<{ type: string; text?: string }> | null;
}

const PLATFORM_LABELS: Record<string, string> = {
  xiaohongshu: '小红书',
  douyin: '抖音',
  x: 'X',
  bilibili: '哔哩哔哩',
  wechat_oa: '微信公众号',
  wechat: '微信',
  zhihu: '知乎',
  juejin: '掘金',
  web: '官网',
};

const CAMPAIGN_STATUS_META: Record<string, { label: string; tone: SmartUiBadgeTone }> = {
  draft: { label: '草稿', tone: 'muted' },
  in_review: { label: '待审校', tone: 'warn' },
  pending_review: { label: '待审校', tone: 'warn' },
  revision_required: { label: '需修改', tone: 'warn' },
  rejected: { label: '需修改', tone: 'danger' },
  approved: { label: '待外发', tone: 'active' },
  exported: { label: '已导出待发', tone: 'active' },
  published: { label: '已发布', tone: 'active' },
  archived: { label: '已归档', tone: 'muted' },
};

const PROFILE_FIELD_LABELS: Record<string, string> = {
  tagline: '一句话定位',
  summary: '产品简介',
  valueProps: '核心卖点',
  useCases: '适用场景',
  differentiators: '差异化优势',
  ctaText: '行动引导语',
  forbiddenClaims: '禁用宣传红线',
  targetAudiences: '目标受众',
  brandTone: '品牌口吻',
  websiteUrl: '官网链接',
  downloadUrl: '下载链接',
};

const EVIDENCE_STATUS_BADGE: Record<string, { label: string; tone: SmartUiTrustTone }> = {
  active: { label: '已核实', tone: 'verified' },
  pending_source: { label: '待补证', tone: 'pending' },
  example_level: { label: '示例级', tone: 'example' },
  revoked: { label: '已撤回', tone: 'risk' },
};

const EVIDENCE_OP_LABEL: Record<string, string> = {
  create: '新增依据',
  revise: '修订依据',
  revoke: '撤回依据',
};

function labelPlatform(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const key = raw.trim().toLowerCase();
  return PLATFORM_LABELS[key] ?? raw.trim();
}

function formatNum(raw: unknown): string {
  const n = Number(raw ?? 0);
  if (!Number.isFinite(n)) return '0';
  const abs = Math.abs(n);
  if (abs >= 100_000_000) return `${(n / 100_000_000).toFixed(1).replace(/\.0$/, '')}亿`;
  if (abs >= 10_000) return `${(n / 10_000).toFixed(1).replace(/\.0$/, '')}万`;
  return Math.round(n).toLocaleString('zh-CN');
}

function toSafeNum(raw: unknown): number {
  const n = Number(raw ?? 0);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function formatPct(part: number, whole: number): string | undefined {
  if (whole <= 0 || part <= 0) return undefined;
  return `${Math.round((part / whole) * 1000) / 10}%`;
}

/**
 * Deterministic UTC+8 (Beijing Time) formatter independent of host OS timezone.
 * Converts ISO timestamps like `2026-12-28T01:48:00.000Z` -> `12-28 09:48`.
 */
export function formatBeijingTime(rawIso: unknown): string | null {
  if (typeof rawIso !== 'string' || !rawIso.trim()) return null;
  const parsed = Date.parse(rawIso);
  if (!Number.isFinite(parsed)) return null;
  const bj = new Date(parsed + 8 * 3600_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())} ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}`;
}

function formatMicroMoney(micro: number, currency: 'CNY' | 'USD'): string {
  const val = micro / 1_000_000;
  const symbol = currency === 'CNY' ? '¥' : '$';
  if (val > 0 && val < 0.01) return `${symbol}<0.01`;
  return `${symbol}${val.toFixed(2)}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseResultJson(part: MinimalToolPart): Record<string, unknown> | null {
  if (!part.result || part.result.length === 0) return null;
  const text = part.result
    .filter((p) => p.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text ?? '')
    .join('\n')
    .trim();
  if (!text) return null;
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return null;
  }
}

function buildChannelsBundle(
  parsed: Record<string, unknown>,
  enterpriseId?: string,
): ToolSmartUiBundle | null {
  const channels = asRecord(parsed.channels) ?? (parsed.totals && parsed.trends ? parsed : null);
  const marketing = asRecord(parsed.marketing);
  const productAnalytics = asRecord(parsed.productAnalytics);
  if (!channels && !marketing && !productAnalytics) return null;

  const paTotals = productAnalytics ? asRecord(productAnalytics.totals) : null;
  const mktSummary = marketing ? asRecord(marketing.summary) : null;
  const hasProductFunnel = Boolean(paTotals && toSafeNum(paTotals.visitors) > 0);
  const hasMktFunnel = Boolean(
    mktSummary && (toSafeNum(mktSummary.totalViews) > 0 || toSafeNum(mktSummary.totalCtaClicks) > 0),
  );
  const hasFunnelActivity = hasProductFunnel || hasMktFunnel;

  const primaryBlocks: SmartUiBlock[] = [];
  const detailBlocks: SmartUiBlock[] = [];
  let subtitle = '来自平台实时统计';
  let rankedCount = 0;

  if (channels) {
    const days = toSafeNum(channels.days) || 30;
    subtitle = `近 ${days} 天汇总`;
    const totals = asRecord(channels.totals) ?? {};
    const followers = toSafeNum(totals.followers);
    const views = toSafeNum(totals.views);
    const interactions = toSafeNum(totals.interactions);
    const clicks = toSafeNum(totals.clicks);
    const accountCount = toSafeNum(totals.accountCount);
    const contents = Array.isArray(channels.contents) ? channels.contents : [];
    const platforms = Array.isArray(channels.platforms) ? channels.platforms : [];
    const syncRuns = Array.isArray(channels.syncRuns) ? channels.syncRuns : [];
    const latestRun = asRecord(syncRuns[0]);
    const latestSyncBj = formatBeijingTime(latestRun?.createdAt);

    const hasChannelActivity =
      followers > 0 || views > 0 || interactions > 0 || clicks > 0 || contents.length > 0;

    if (!hasChannelActivity && !hasFunnelActivity) {
      const platformNames = [
        ...new Set(
          platforms
            .map((p) => labelPlatform(asRecord(p)?.platform))
            .filter((name) => name.length > 0),
        ),
      ];
      const platformPrefix = platformNames.length > 0 ? platformNames.join(' / ') : '渠道';
      const coldActions: SmartUiAction[] = [
        {
          kind: 'prompt',
          label: '起草第一篇小红书图文',
          prompt: '结合当前产品资料，帮我起草第一篇适合新号冷启动的小红书图文草稿。',
          tone: 'primary',
        },
        {
          kind: 'prompt',
          label: '看看新号冷启动打法',
          prompt: '我的小红书账号刚接入、目前 0 粉丝 0 笔记，给我一套简洁可执行的 7 天冷启动方案。',
        },
      ];
      if (enterpriseId) {
        coldActions.push({
          kind: 'navigate',
          label: '打开渠道账号检查',
          href: `/app/c/${enterpriseId}/campaigns?tab=channels`,
        });
      }
      const subParts = [`${accountCount} 个账号`];
      if (latestSyncBj) subParts.push(`最近同步 ${latestSyncBj}`);
      return {
        id: 'bundle-channels-analytics',
        badge: '冷启动',
        title: `${platformPrefix}账号已接通 · 暂无推广数据`,
        subtitle: subParts.join(' · '),
        compact: true,
        primaryBlocks: [
          {
            type: 'alert_list',
            items: [
              {
                label: '当前账号粉丝、曝光与公开笔记数均为 0',
                detail: '新号阶段可以先准备首批发布内容；若实际已有公开笔记，可前往渠道账号检查同步状态。',
                badge: '暂无数据',
                tone: 'muted',
              },
            ],
          },
        ],
        detailBlocks: [],
        actions: coldActions,
      };
    }

    primaryBlocks.push({
      type: 'kpi',
      items: [
        { label: '总粉丝', value: formatNum(followers), note: `${accountCount} 个账号`, tone: 'neutral' },
        { label: '总曝光 / 阅读', value: formatNum(views), tone: views > 0 ? 'positive' : 'neutral' },
        {
          label: '总互动',
          value: formatNum(interactions),
          note: views > 0 ? `互动率 ${formatPct(interactions, views) ?? '0%'}` : undefined,
          tone: interactions > 0 ? 'positive' : 'neutral',
        },
        { label: '导流点击', value: formatNum(clicks), tone: clicks > 0 ? 'positive' : 'neutral' },
      ],
    });

    const trends = Array.isArray(channels.trends) ? channels.trends : [];
    const trendPoints = trends
      .map((item) => asRecord(item))
      .filter((r): r is Record<string, unknown> => r !== null && typeof r.date === 'string');
    const hasTrendActivity = trendPoints.some(
      (p) => toSafeNum(p.views) > 0 || toSafeNum(p.interactions) > 0 || toSafeNum(p.followers) > 0,
    );
    if (trendPoints.length > 0 && hasTrendActivity) {
      primaryBlocks.push({
        type: 'trend',
        title: `近 ${days} 天数据趋势`,
        dates: trendPoints.map((p) => String(p.date)),
        series: [
          { key: 'views', label: '曝光', values: trendPoints.map((p) => toSafeNum(p.views)) },
          {
            key: 'interactions',
            label: '互动',
            color: '#0d9488',
            values: trendPoints.map((p) => toSafeNum(p.interactions)),
          },
          {
            key: 'followers',
            label: '粉丝',
            color: '#2563eb',
            values: trendPoints.map((p) => toSafeNum(p.followers)),
          },
        ],
      });
    }

    const platformRows = platforms
      .map((p) => asRecord(p))
      .filter((p): p is Record<string, unknown> => p !== null && typeof p.platform === 'string');
    if (platformRows.length >= 2) {
      detailBlocks.push({
        type: 'bar',
        title: '各平台曝光对比',
        items: platformRows
          .map((p) => ({
            label: labelPlatform(p.platform),
            value: toSafeNum(p.views),
            hint: `粉丝 ${formatNum(p.followers)} · 互动 ${formatNum(p.interactions)}`,
          }))
          .sort((a, b) => b.value - a.value),
      });
    }

    const ranked = contents
      .map((c) => asRecord(c))
      .filter((c): c is Record<string, unknown> => c !== null && typeof c.title === 'string')
      .sort((a, b) => toSafeNum(b.views) - toSafeNum(a.views))
      .slice(0, 12);
    rankedCount = ranked.length;
    if (ranked.length > 0) {
      detailBlocks.push({
        type: 'ranking',
        title: '表现最好的内容',
        subtitle: `共 ${contents.length} 条同步内容，按曝光降序`,
        defaultVisible: 5,
        items: ranked.map((c, idx) => {
          const url = typeof c.contentUrl === 'string' && isSafeExternalHttpHref(c.contentUrl)
            ? c.contentUrl
            : null;
          return {
            rank: idx + 1,
            title: String(c.title),
            platform: labelPlatform(c.platform),
            meta: typeof c.publishedAt === 'string' ? c.publishedAt.slice(0, 10) : undefined,
            url,
            stats: [
              { label: '曝光', value: formatNum(c.views) },
              { label: '点赞', value: formatNum(c.likes) },
              { label: '收藏', value: formatNum(c.bookmarks) },
              { label: '评论', value: formatNum(c.comments) },
            ],
          };
        }),
      });
    }
  }

  // Optional conversion funnel from marketing or product analytics
  if (hasProductFunnel && paTotals) {
    const visitors = toSafeNum(paTotals.visitors);
    const downloads = toSafeNum(paTotals.downloadClicks);
    const regs = toSafeNum(paTotals.newRegistrations);
    const activated = toSafeNum(paTotals.firstActivated);
    detailBlocks.push({
      type: 'funnel',
      title: '访问到激活转化漏斗',
      steps: [
        { label: '访问人数', value: visitors },
        { label: '下载点击', value: downloads, rateLabel: formatPct(downloads, visitors) },
        { label: '新注册', value: regs, rateLabel: formatPct(regs, downloads || visitors) },
        { label: '首次激活', value: activated, rateLabel: formatPct(activated, regs || visitors) },
      ],
    });
  } else if (hasMktFunnel && mktSummary) {
    const mv = toSafeNum(mktSummary.totalViews);
    const mi = toSafeNum(mktSummary.totalInteractions);
    const mc = toSafeNum(mktSummary.totalCtaClicks);
    const ml = toSafeNum(mktSummary.totalConversions);
    detailBlocks.push({
      type: 'funnel',
      title: '推广内容转化漏斗',
      steps: [
        { label: '曝光', value: mv },
        { label: '互动', value: mi, rateLabel: formatPct(mi, mv) },
        { label: '导流点击', value: mc, rateLabel: formatPct(mc, mv) },
        { label: '留资转化', value: ml, rateLabel: formatPct(ml, mc || mv) },
      ],
    });
  }

  if (primaryBlocks.length === 0 && detailBlocks.length === 0) return null;

  const actions: SmartUiAction[] = [];
  if (rankedCount > 0) {
    actions.push({
      kind: 'prompt',
      label: '复盘表现最好的 3 篇内容',
      prompt: '请根据上面的真实数据，帮我复盘表现最好的 3 篇内容，总结可复用的标题和选题规律。',
      tone: 'primary',
    });
  }
  actions.push({
    kind: 'prompt',
    label: '出下周 3 个选题',
    prompt: '根据最近渠道数据趋势，帮我规划下周 3 个适合小红书发布的选题方案。',
    ...(rankedCount === 0 ? { tone: 'primary' as const } : {}),
  });
  if (enterpriseId) {
    actions.push({
      kind: 'navigate',
      label: '打开效果与成本页',
      href: `/app/c/${enterpriseId}/campaigns?tab=insights`,
    });
  }

  return {
    id: 'bundle-channels-analytics',
    badge: '权威数据',
    title: '渠道与推广数据看板',
    subtitle,
    primaryBlocks,
    detailBlocks,
    actions,
  };
}

function buildProductAnalyticsBundle(
  parsed: Record<string, unknown>,
  enterpriseId?: string,
): ToolSmartUiBundle | null {
  const totals = asRecord(parsed.totals);
  if (!totals) return null;

  const days = toSafeNum(parsed.rangeDays) || 30;
  const visitors = toSafeNum(totals.visitors);
  const downloads = toSafeNum(totals.downloadClicks);
  const regs = toSafeNum(totals.newRegistrations);
  const activated = toSafeNum(totals.firstActivated);
  const latest = asRecord(parsed.latest);
  const dau = latest ? toSafeNum(latest.dau) : toSafeNum(totals.avgDau);
  const hasAnySource = Array.isArray(parsed.sources) && parsed.sources.length > 0;
  const hasAnyMetric = visitors > 0 || downloads > 0 || regs > 0 || activated > 0 || dau > 0;

  if (!hasAnySource && !hasAnyMetric) {
    return null;
  }

  if (hasAnySource && !hasAnyMetric) {
    return {
      id: 'bundle-product-analytics',
      badge: '待回流',
      title: '产品增长数据源已接入 · 暂无指标',
      subtitle: `近 ${days} 天暂无访客与转化回流`,
      compact: true,
      primaryBlocks: [
        {
          type: 'alert_list',
          items: [
            {
              label: '已接入数据源，等待首批真实数据同步后自动生成漏斗',
              badge: '等待数据',
              tone: 'muted',
            },
          ],
        },
      ],
      detailBlocks: [],
      actions: enterpriseId
        ? [
            {
              kind: 'navigate',
              label: '打开效果与成本页',
              href: `/app/c/${enterpriseId}/campaigns?tab=insights`,
            },
          ]
        : [],
    };
  }

  const primaryBlocks: SmartUiBlock[] = [
    {
      type: 'kpi',
      items: [
        { label: '访客数', value: formatNum(visitors), tone: 'neutral' },
        { label: '下载点击', value: formatNum(downloads), note: formatPct(downloads, visitors) },
        { label: '新注册', value: formatNum(regs), tone: regs > 0 ? 'positive' : 'neutral' },
        { label: '首次激活', value: formatNum(activated), note: formatPct(activated, regs), tone: activated > 0 ? 'positive' : 'neutral' },
        { label: '日活', value: formatNum(dau) },
      ],
    },
    {
      type: 'funnel',
      title: '用户转化漏斗',
      steps: [
        { label: '访问人数', value: visitors },
        { label: '下载点击', value: downloads, rateLabel: formatPct(downloads, visitors) },
        { label: '新注册', value: regs, rateLabel: formatPct(regs, downloads || visitors) },
        { label: '首次激活', value: activated, rateLabel: formatPct(activated, regs || visitors) },
      ],
    },
  ];

  const detailBlocks: SmartUiBlock[] = [];
  const trend = Array.isArray(parsed.trend) ? parsed.trend : [];
  const trendRows = trend
    .map((r) => asRecord(r))
    .filter((r): r is Record<string, unknown> => r !== null && typeof r.snapshotDate === 'string');
  if (trendRows.length > 0) {
    detailBlocks.push({
      type: 'trend',
      title: `近 ${days} 天增长趋势`,
      dates: trendRows.map((r) => String(r.snapshotDate)),
      series: [
        { key: 'visitors', label: '访客', values: trendRows.map((r) => toSafeNum(r.visitors)) },
        {
          key: 'newRegistrations',
          label: '新注册',
          color: '#0d9488',
          values: trendRows.map((r) => toSafeNum(r.newRegistrations)),
        },
        {
          key: 'dau',
          label: '日活',
          color: '#2563eb',
          values: trendRows.map((r) => toSafeNum(r.dau)),
        },
      ],
    });
  }

  const sources = Array.isArray(parsed.trafficSources) ? parsed.trafficSources : [];
  const sourceItems = sources
    .map((s) => asRecord(s))
    .filter((s): s is Record<string, unknown> => s !== null)
    .slice(0, 6)
    .map((s) => ({
      label: String(s.source ?? s.name ?? '未知来源'),
      value: toSafeNum(s.visitors ?? s.count ?? s.value),
    }))
    .filter((s) => s.value > 0);
  if (sourceItems.length > 0) {
    detailBlocks.push({
      type: 'bar',
      title: '主要流量来源',
      items: sourceItems,
    });
  }

  const actions: SmartUiAction[] = [
    {
      kind: 'prompt',
      label: '分析流失最大的转化环节',
      prompt: '根据上面的产品增长漏斗，帮我找出流失最严重的环节，并给出 3 条可落地的改进建议。',
      tone: 'primary',
    },
  ];
  if (enterpriseId) {
    actions.push({
      kind: 'navigate',
      label: '打开效果与成本页',
      href: `/app/c/${enterpriseId}/campaigns?tab=insights`,
    });
  }

  return {
    id: 'bundle-product-analytics',
    badge: '权威数据',
    title: '产品增长漏斗与趋势',
    subtitle: `近 ${days} 天汇总`,
    primaryBlocks,
    detailBlocks,
    actions,
  };
}

function buildUsageBudgetBundle(
  parsed: Record<string, unknown>,
  enterpriseId?: string,
): ToolSmartUiBundle | null {
  const usage = asRecord(parsed.usage);
  const budget = asRecord(parsed.budget);
  if (!usage && !budget) return null;

  const totals = usage ? asRecord(usage.totals) : null;
  const status = budget ? asRecord(budget.status) : null;
  const primaryBlocks: SmartUiBlock[] = [];

  if (status) {
    const progressItems: Array<{
      label: string;
      valueText: string;
      percent: number;
      tone?: 'active' | 'warn' | 'danger';
      hint?: string;
    }> = [];
    for (const [key, currency] of [
      ['cny', 'CNY'],
      ['usd', 'USD'],
    ] as const) {
      const cur = asRecord(status[key]);
      if (!cur) continue;
      const spentMicro = toSafeNum(cur.spentMicro);
      const capMicro = cur.capMicro !== null && cur.capMicro !== undefined ? toSafeNum(cur.capMicro) : 0;
      if (spentMicro <= 0 && capMicro <= 0) continue;
      const state = String(cur.state ?? 'ok');
      const percent = capMicro > 0 ? Math.min(100, Math.round((spentMicro / capMicro) * 100)) : 0;
      progressItems.push({
        label: currency === 'CNY' ? '本月人民币预算' : '本月美元预算',
        valueText:
          capMicro > 0
            ? `${formatMicroMoney(spentMicro, currency)} / ${formatMicroMoney(capMicro, currency)}`
            : `已用 ${formatMicroMoney(spentMicro, currency)}（未设上限）`,
        percent,
        tone: state === 'exceeded' ? 'danger' : state === 'warn' ? 'warn' : 'active',
        hint: state === 'exceeded' ? '已达上限' : state === 'warn' ? '接近预警线' : '使用健康',
      });
    }
    if (progressItems.length > 0) {
      primaryBlocks.push({
        type: 'progress_list',
        title: `本月预算消耗（${String(status.periodKey ?? '当月')}）`,
        items: progressItems,
      });
    }
  }

  if (totals) {
    const reqs = toSafeNum(totals.requestCount);
    const tokens = toSafeNum(totals.inputTokens) + toSafeNum(totals.outputTokens);
    const cnyTotal = toSafeNum(totals.platformCnyMicro) + toSafeNum(totals.enterpriseCnyMicro) + toSafeNum(totals.personalCnyMicro);
    const usdTotal = toSafeNum(totals.platformUsdMicro) + toSafeNum(totals.enterpriseUsdMicro) + toSafeNum(totals.personalUsdMicro);
    const images = toSafeNum(totals.imageCount);
    primaryBlocks.push({
      type: 'kpi',
      items: [
        { label: '模型调用', value: `${formatNum(reqs)} 次` },
        { label: '总 Token', value: formatNum(tokens) },
        { label: '累计费用 (CNY)', value: formatMicroMoney(cnyTotal, 'CNY') },
        ...(usdTotal > 0 ? [{ label: '累计费用 (USD)', value: formatMicroMoney(usdTotal, 'USD') }] : []),
        { label: '生成图片', value: `${formatNum(images)} 张` },
      ],
    });
  }

  if (primaryBlocks.length === 0) return null;

  const actions: SmartUiAction[] = [
    {
      kind: 'prompt',
      label: '看看费用主要花在哪',
      prompt: '帮我分析当前模型费用主要花在哪些环节或模型上，有没有更省钱的配置建议。',
    },
  ];
  if (enterpriseId) {
    actions.push({
      kind: 'navigate',
      label: '前往团队治理',
      href: `/app/c/${enterpriseId}/governance`,
    });
  }

  return {
    id: 'bundle-usage-budget',
    badge: '权威数据',
    title: '预算与模型消耗简报',
    subtitle: '费用按实时计费口径统计',
    primaryBlocks,
    detailBlocks: [],
    actions,
  };
}

function buildInboxBundle(
  parsed: Record<string, unknown>,
  enterpriseId?: string,
): ToolSmartUiBundle | null {
  const counts = asRecord(parsed.counts);
  const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
  if (!counts && rawItems.length === 0) return null;

  const pendingConfirm = toSafeNum(counts?.pendingConfirm);
  const pendingReview = toSafeNum(counts?.pendingReview);
  const pendingPublish = toSafeNum(counts?.pendingPublish);
  const assignedTask = toSafeNum(counts?.assignedTask);
  const totalPending = toSafeNum(counts?.totalPending) || pendingConfirm + pendingReview + pendingPublish + assignedTask;

  if (totalPending === 0 && rawItems.length === 0) {
    return {
      id: 'bundle-inbox',
      badge: '已清空',
      title: '当前没有待你处理的事项',
      subtitle: '暂无待确认、待审校或待外发任务',
      compact: true,
      primaryBlocks: [],
      detailBlocks: [],
      actions: [],
    };
  }

  const primaryBlocks: SmartUiBlock[] = [
    {
      type: 'kpi',
      items: [
        { label: '待确认', value: String(pendingConfirm), tone: pendingConfirm > 0 ? 'warn' : 'neutral' },
        { label: '待我审校', value: String(pendingReview), tone: pendingReview > 0 ? 'warn' : 'neutral' },
        { label: '待外发回填', value: String(pendingPublish), tone: pendingPublish > 0 ? 'positive' : 'neutral' },
        { label: '待办派单', value: String(assignedTask), tone: 'neutral' },
      ],
    },
  ];

  const categoryMeta: Record<string, { label: string; tone: SmartUiBadgeTone }> = {
    pending_confirm: { label: '待确认', tone: 'warn' },
    pending_review: { label: '待审校', tone: 'warn' },
    pending_publish: { label: '待外发', tone: 'active' },
    assigned_task: { label: '派单', tone: 'muted' },
  };

  const formattedItems = rawItems
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => item !== null && typeof item.title === 'string')
    .map((item) => {
      const cat = categoryMeta[String(item.category ?? '')] ?? { label: '待办', tone: 'muted' as const };
      return {
        label: String(item.title),
        detail: typeof item.subtitle === 'string' ? item.subtitle : undefined,
        badge: cat.label,
        tone: cat.tone,
      };
    });

  if (formattedItems.length > 0) {
    primaryBlocks.push({
      type: 'alert_list',
      title: '优先待办',
      items: formattedItems.slice(0, 4),
    });
  }

  const detailBlocks: SmartUiBlock[] =
    formattedItems.length > 4
      ? [{ type: 'alert_list', title: '其余待办', items: formattedItems.slice(4, 16) }]
      : [];

  const actions: SmartUiAction[] = enterpriseId
    ? [
        {
          kind: 'navigate',
          label: '前往 AI 公司',
          href: `/app/c/${enterpriseId}/operating`,
          tone: 'primary',
        },
      ]
    : [];

  return {
    id: 'bundle-inbox',
    badge: '权威数据',
    title: '待我拍板与待办清单',
    subtitle: `共 ${toSafeNum(counts?.totalPending) || formattedItems.length} 项待处理`,
    primaryBlocks,
    detailBlocks,
    actions,
  };
}

function buildCampaignCard(
  camp: Record<string, unknown>,
  enterpriseId?: string,
): SmartUiBlock {
  const statusInfo = CAMPAIGN_STATUS_META[String(camp.status ?? 'draft')] ?? {
    label: String(camp.status ?? '草稿'),
    tone: 'muted' as const,
  };
  const assets = Array.isArray(camp.assets) ? camp.assets : [];
  const firstImage = assets
    .map((a) => asRecord(a))
    .find((a) => a && typeof a.url === 'string' && isSafeImageMediaUrl(a.url));
  const rawCover =
    typeof camp.coverUrl === 'string' && isSafeImageMediaUrl(camp.coverUrl)
      ? camp.coverUrl
      : typeof firstImage?.url === 'string'
        ? firstImage.url
        : null;

  const bodyText =
    typeof camp.bodyMarkdown === 'string'
      ? camp.bodyMarkdown.replace(/\s+/g, ' ').trim().slice(0, 140)
      : typeof camp.summary === 'string'
        ? camp.summary.trim().slice(0, 140)
        : undefined;

  const checks: Array<{ label: string; tone: 'active' | 'warn' | 'danger' }> = [];
  const guardrails = asRecord(camp.guardrailReport) ?? asRecord(camp.guardrails);
  if (guardrails) {
    const blocked = Number(guardrails.blockCount ?? guardrails.errorCount ?? 0);
    const warned = Number(guardrails.warnCount ?? guardrails.warningCount ?? 0);
    if (blocked > 0) checks.push({ label: `${blocked} 项红线需修改`, tone: 'danger' });
    else if (warned > 0) checks.push({ label: `${warned} 项提醒`, tone: 'warn' });
    else checks.push({ label: '合规检查通过', tone: 'active' });
  }

  const actions: SmartUiAction[] = [
    { kind: 'open_workbench', label: '在右侧工作台查看', tab: 'deliverable', tone: 'primary' },
    {
      kind: 'prompt',
      label: '提修改意见',
      prompt: `请帮我优化推广内容「${String(camp.title ?? '')}」，让标题更吸引人、开头更有钩子。`,
    },
  ];
  if (enterpriseId) {
    actions.push({
      kind: 'navigate',
      label: '打开推广发布页',
      href: `/app/c/${enterpriseId}/campaigns?tab=publish`,
    });
  }

  return {
    type: 'preview_card',
    title: String(camp.title ?? '未命名推广内容'),
    platform: labelPlatform(camp.channel ?? camp.contentFormat),
    statusLabel: statusInfo.label,
    statusTone: statusInfo.tone,
    coverUrl: rawCover,
    summary: bodyText,
    checks,
    actions,
  };
}

function buildCampaignsBundle(
  parsed: Record<string, unknown>,
  enterpriseId?: string,
): ToolSmartUiBundle | null {
  const listRaw = Array.isArray(parsed.campaigns)
    ? parsed.campaigns
    : asRecord(parsed.campaign)
      ? [parsed.campaign]
      : null;
  if (!listRaw || listRaw.length === 0) return null;

  const cards = listRaw
    .map((c) => asRecord(c))
    .filter((c): c is Record<string, unknown> => c !== null)
    .map((c) => buildCampaignCard(c, enterpriseId));

  if (cards.length === 0) return null;

  return {
    id: 'bundle-campaigns',
    badge: '权威数据',
    title: cards.length === 1 ? '内容与选题预览' : `推广内容列表（${cards.length} 项）`,
    primaryBlocks: cards.slice(0, 2),
    detailBlocks: cards.slice(2, 8),
    actions: [],
  };
}

function buildBaselineProposalBundle(
  parsed: Record<string, unknown>,
): ToolSmartUiBundle | null {
  const proposal = asRecord(parsed.proposal);
  if (!proposal) return null;
  const diff = asRecord(proposal.diffPreview);
  if (!diff) return null;

  const l1Diffs = Array.isArray(diff.l1FieldDiffs) ? diff.l1FieldDiffs : [];
  const evOps = Array.isArray(diff.evidenceOpSummaries) ? diff.evidenceOpSummaries : [];

  const rows: Array<{
    label: string;
    before: string;
    after: string;
    badge?: string;
    badgeTone?: SmartUiTrustTone;
  }> = [];

  for (const raw of l1Diffs) {
    const r = asRecord(raw);
    if (!r) continue;
    const fieldKey = String(r.field ?? '');
    rows.push({
      label: PROFILE_FIELD_LABELS[fieldKey] ?? String(r.label ?? fieldKey),
      before: String(r.before ?? '（空）'),
      after: String(r.after ?? '（空）'),
      badge: '待你确认',
      badgeTone: 'pending',
    });
  }

  for (const raw of evOps) {
    const op = asRecord(raw);
    if (!op) continue;
    const statusMeta = EVIDENCE_STATUS_BADGE[String(op.status ?? '')] ?? {
      label: '待确认',
      tone: 'pending' as const,
    };
    rows.push({
      label: `${EVIDENCE_OP_LABEL[String(op.op ?? '')] ?? '更新依据'} · ${String(op.title ?? op.code ?? '事实依据')}`,
      before: op.op === 'create' ? '无' : String(op.reason ?? '原记录'),
      after: op.op === 'revoke' ? '撤回停用' : statusMeta.label,
      badge: statusMeta.label,
      badgeTone: statusMeta.tone,
    });
  }

  if (rows.length === 0) return null;

  return {
    id: 'bundle-baseline-proposal',
    badge: '对比预览',
    title: String(proposal.title ?? '产品资料修改方案'),
    subtitle: `共 ${rows.length} 项改动 · 需你确认后才会生效`,
    primaryBlocks: [
      {
        type: 'compare',
        leftLabel: '修改前',
        rightLabel: '修改后',
        rows: rows.slice(0, 6),
      },
    ],
    detailBlocks:
      rows.length > 6
        ? [{ type: 'compare', leftLabel: '修改前', rightLabel: '修改后', rows: rows.slice(6) }]
        : [],
    actions: [],
  };
}

/**
 * Deterministic Track-1 extractor: converts completed authoritative MCP tool outputs
 * inside an assistant turn into zero-hallucination Smart UI bundles.
 * Deduplicates by logical bundle ID, keeping the latest successful call per category.
 */
export function extractToolSmartUiBundles(
  parts: readonly MinimalToolPart[],
  enterpriseId?: string,
): ToolSmartUiBundle[] {
  const bundlesById = new Map<string, ToolSmartUiBundle>();

  for (const part of parts) {
    if (part.type !== 'tool' || part.failed || !part.name) continue;
    const parsed = parseResultJson(part);
    if (!parsed) continue;

    let bundle: ToolSmartUiBundle | null = null;
    if (part.name === 'company_get_analytics' || part.name === 'company_get_channels') {
      bundle = buildChannelsBundle(parsed, enterpriseId);
    } else if (part.name === 'company_get_product_analytics') {
      bundle = buildProductAnalyticsBundle(parsed, enterpriseId);
    } else if (part.name === 'company_get_usage_and_budget') {
      bundle = buildUsageBudgetBundle(parsed, enterpriseId);
    } else if (part.name === 'company_get_inbox') {
      bundle = buildInboxBundle(parsed, enterpriseId);
    } else if (
      part.name === 'company_list_campaigns' ||
      part.name === 'company_get_campaign_detail' ||
      part.name === 'company_create_campaign_draft' ||
      part.name === 'company_submit_campaign_deliverable'
    ) {
      bundle = buildCampaignsBundle(parsed, enterpriseId);
    } else if (part.name === 'company_get_baseline_proposal') {
      bundle = buildBaselineProposalBundle(parsed);
    }

    if (bundle) {
      bundlesById.set(bundle.id, bundle);
    }
  }

  return [...bundlesById.values()];
}

function sanitizeAction(raw: unknown): SmartUiAction | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const label = typeof obj.label === 'string' ? obj.label.trim().slice(0, 40) : '';
  if (!label) return null;
  const tone = obj.tone === 'primary' ? 'primary' : 'default';
  const kind = typeof obj.kind === 'string' ? obj.kind : 'prompt';

  if (kind === 'prompt') {
    const prompt = typeof obj.prompt === 'string' ? obj.prompt.trim() : '';
    return prompt ? { kind: 'prompt', label, prompt, tone } : null;
  }
  if (kind === 'navigate') {
    const href = typeof obj.href === 'string' ? obj.href.trim() : '';
    return isSafeInternalAppHref(href) ? { kind: 'navigate', label, href, tone } : null;
  }
  if (kind === 'open_workbench') {
    const tab = obj.tab === 'video' || obj.tab === 'file' ? obj.tab : 'deliverable';
    return { kind: 'open_workbench', label, tab, tone };
  }
  return null;
}

/**
 * Defensive Track-2 parser for declarative Smart UI fenced code blocks emitted by the AI.
 * Returns `null` on invalid JSON or unsafe/empty payloads so Markdown falls back to a normal code block.
 */
export function parseDeclarativeFenceBlock(lang: string, code: string): SmartUiBlock | null {
  const normalized = lang.toLowerCase();
  let parsed: unknown;
  try {
    parsed = JSON.parse(code);
  } catch {
    return null;
  }
  const obj = asRecord(parsed);
  if (!obj) return null;

  const title = typeof obj.title === 'string' ? obj.title.trim() : undefined;

  if (normalized === 'kpi' || normalized === 'metrics') {
    if (!Array.isArray(obj.items)) return null;
    const items = obj.items
      .map((it) => asRecord(it))
      .filter((it): it is Record<string, unknown> => it !== null && typeof it.label === 'string' && it.value !== undefined)
      .map((it) => ({
        label: String(it.label),
        value: String(it.value),
        note: typeof it.note === 'string' ? it.note : undefined,
        tone: (['positive', 'warn', 'danger', 'neutral'].includes(String(it.tone))
          ? String(it.tone)
          : 'neutral') as 'positive' | 'warn' | 'danger' | 'neutral',
      }));
    return items.length > 0 ? { type: 'kpi', title, items } : null;
  }

  if (normalized === 'chart' || normalized === 'chart-json') {
    if (!Array.isArray(obj.items)) return null;
    const items = obj.items
      .map((it) => asRecord(it))
      .filter((it): it is Record<string, unknown> => it !== null && typeof it.label === 'string')
      .map((it) => ({
        label: String(it.label),
        value: toSafeNum(it.value),
        hint: typeof it.hint === 'string' ? it.hint : undefined,
      }));
    return items.length > 0
      ? {
          type: 'bar',
          title,
          unit: typeof obj.unit === 'string' ? obj.unit : undefined,
          items,
        }
      : null;
  }

  if (normalized === 'trend') {
    if (!Array.isArray(obj.dates) || !Array.isArray(obj.series)) return null;
    const dates = obj.dates.map((d) => String(d));
    const series = obj.series
      .map((s, idx) => {
        const sr = asRecord(s);
        if (!sr || !Array.isArray(sr.values)) return null;
        return {
          key: typeof sr.key === 'string' ? sr.key : `s${idx}`,
          label: typeof sr.label === 'string' ? sr.label : `序列 ${idx + 1}`,
          color: typeof sr.color === 'string' ? sr.color : undefined,
          unit: typeof sr.unit === 'string' ? sr.unit : undefined,
          values: sr.values.map((v) => toSafeNum(v)),
        };
      })
      .filter((s): s is NonNullable<typeof s> => s !== null && s.values.length > 0);
    return dates.length > 0 && series.length > 0 ? { type: 'trend', title, dates, series } : null;
  }

  if (normalized === 'funnel') {
    if (!Array.isArray(obj.steps)) return null;
    const steps = obj.steps
      .map((s) => asRecord(s))
      .filter((s): s is Record<string, unknown> => s !== null && typeof s.label === 'string')
      .map((s) => ({
        label: String(s.label),
        value: toSafeNum(s.value),
        rateLabel: typeof s.rateLabel === 'string' ? s.rateLabel : undefined,
      }));
    return steps.length > 0 ? { type: 'funnel', title, steps } : null;
  }

  if (normalized === 'ranking') {
    if (!Array.isArray(obj.items)) return null;
    const items = obj.items
      .map((it, idx) => {
        const r = asRecord(it);
        if (!r || typeof r.title !== 'string') return null;
        const url = typeof r.url === 'string' && isSafeExternalHttpHref(r.url) ? r.url : null;
        const coverUrl =
          typeof r.coverUrl === 'string' && isSafeImageMediaUrl(r.coverUrl) ? r.coverUrl : null;
        const stats = Array.isArray(r.stats)
          ? r.stats
              .map((st) => asRecord(st))
              .filter((st): st is Record<string, unknown> => st !== null && typeof st.label === 'string')
              .map((st) => ({ label: String(st.label), value: String(st.value ?? '') }))
          : [];
        return {
          rank: Number.isFinite(Number(r.rank)) ? Number(r.rank) : idx + 1,
          title: String(r.title),
          platform: typeof r.platform === 'string' ? labelPlatform(r.platform) : undefined,
          meta: typeof r.meta === 'string' ? r.meta : undefined,
          url,
          coverUrl,
          stats,
        };
      })
      .filter((it): it is NonNullable<typeof it> => it !== null);
    return items.length > 0
      ? {
          type: 'ranking',
          title,
          subtitle: typeof obj.subtitle === 'string' ? obj.subtitle : undefined,
          defaultVisible: Number.isFinite(Number(obj.defaultVisible)) ? Number(obj.defaultVisible) : 5,
          items,
        }
      : null;
  }

  if (normalized === 'preview-card') {
    if (typeof obj.title !== 'string' || !obj.title.trim()) return null;
    const coverUrl =
      typeof obj.coverUrl === 'string' && isSafeImageMediaUrl(obj.coverUrl) ? obj.coverUrl : null;
    const tags = Array.isArray(obj.tags)
      ? obj.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).slice(0, 6)
      : undefined;
    const actions = Array.isArray(obj.actions)
      ? obj.actions.map(sanitizeAction).filter((a): a is SmartUiAction => a !== null).slice(0, 4)
      : undefined;
    const statusTone = (['active', 'warn', 'danger', 'muted'].includes(String(obj.statusTone))
      ? String(obj.statusTone)
      : 'muted') as SmartUiBadgeTone;
    return {
      type: 'preview_card',
      title: obj.title.trim(),
      platform: typeof obj.platform === 'string' ? labelPlatform(obj.platform) : undefined,
      statusLabel: typeof obj.statusLabel === 'string' ? obj.statusLabel : undefined,
      statusTone,
      coverUrl,
      summary: typeof obj.summary === 'string' ? obj.summary : undefined,
      tags,
      actions,
    };
  }

  if (normalized === 'compare') {
    if (!Array.isArray(obj.rows)) return null;
    const rows = obj.rows
      .map((r) => asRecord(r))
      .filter((r): r is Record<string, unknown> => r !== null && typeof r.label === 'string')
      .map((r) => ({
        label: String(r.label),
        before: String(r.before ?? ''),
        after: String(r.after ?? ''),
        badge: typeof r.badge === 'string' ? r.badge : undefined,
        badgeTone: (['verified', 'pending', 'example', 'risk'].includes(String(r.badgeTone))
          ? String(r.badgeTone)
          : undefined) as SmartUiTrustTone | undefined,
      }));
    return rows.length > 0
      ? {
          type: 'compare',
          title,
          leftLabel: typeof obj.leftLabel === 'string' ? obj.leftLabel : '改前',
          rightLabel: typeof obj.rightLabel === 'string' ? obj.rightLabel : '改后',
          rows,
        }
      : null;
  }

  if (normalized === 'actions') {
    if (!Array.isArray(obj.items)) return null;
    const items = obj.items
      .map(sanitizeAction)
      .filter((a): a is SmartUiAction => a !== null)
      .slice(0, 6);
    return items.length > 0 ? { type: 'actions', title, items } : null;
  }

  return null;
}
