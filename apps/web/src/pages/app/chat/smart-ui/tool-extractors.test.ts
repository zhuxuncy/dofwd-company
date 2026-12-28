import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSandboxedHtmlDoc,
  extractWidgetTitle,
  SANDBOX_WIDGET_CSP,
} from './sandbox-doc.ts';
import {
  extractToolSmartUiBundles,
  formatBeijingTime,
  parseDeclarativeFenceBlock,
} from './tool-extractors.ts';
import {
  isSafeExternalHttpHref,
  isSafeImageMediaUrl,
  isSafeInternalAppHref,
} from './types.ts';

function toolPart(name: string, payload: unknown, failed = false) {
  return {
    type: 'tool',
    name,
    failed,
    result: [{ type: 'text', text: JSON.stringify(payload) }],
  };
}

test('security allowlists reject unsafe routes and URLs', () => {
  assert.equal(isSafeInternalAppHref('/app/c/ent-1/campaigns?tab=insights'), true);
  assert.equal(isSafeInternalAppHref('//evil.com/app/x'), false);
  assert.equal(isSafeInternalAppHref('https://evil.com/app/x'), false);
  assert.equal(isSafeInternalAppHref('javascript:alert(1)'), false);
  assert.equal(isSafeInternalAppHref('/admin/users'), false);

  assert.equal(isSafeExternalHttpHref('https://www.xiaohongshu.com/explore/abc'), true);
  assert.equal(isSafeExternalHttpHref('http://192.168.0.104:5190/test'), true);
  assert.equal(isSafeExternalHttpHref('javascript:alert(1)'), false);
  assert.equal(isSafeExternalHttpHref('data:text/html,<script>1</script>'), false);

  assert.equal(isSafeImageMediaUrl('/api/assets/123'), true);
  assert.equal(isSafeImageMediaUrl('https://cdn.example.com/a.png'), true);
  assert.equal(isSafeImageMediaUrl('javascript:alert(1)'), false);
});

test('extractToolSmartUiBundles builds zero-hallucination bundles for all 6 tool families', () => {
  const parts = [
    toolPart('company_get_analytics', {
      channels: {
        days: 30,
        totals: { followers: 1200, views: 54000, interactions: 3200, clicks: 410, accountCount: 2 },
        trends: [
          { date: '2026-12-26', views: 12000, interactions: 800, followers: 1180 },
          { date: '2026-12-27', views: 15000, interactions: 1050, followers: 1200 },
        ],
        platforms: [
          { platform: 'xiaohongshu', followers: 1000, views: 48000, interactions: 2900 },
          { platform: 'douyin', followers: 200, views: 6000, interactions: 300 },
        ],
        contents: [
          {
            title: '低曝光笔记',
            platform: 'xiaohongshu',
            views: 300,
            likes: 10,
            bookmarks: 5,
            comments: 2,
            contentUrl: 'javascript:alert(1)',
          },
          {
            title: '高曝光爆款笔记',
            platform: 'xiaohongshu',
            views: 12000,
            likes: 420,
            bookmarks: 310,
            comments: 45,
            contentUrl: 'https://www.xiaohongshu.com/explore/123',
            publishedAt: '2026-12-27T08:00:00Z',
          },
        ],
      },
      marketing: {
        summary: { totalViews: 54000, totalInteractions: 3200, totalCtaClicks: 410, totalConversions: 28 },
      },
    }),
    toolPart('company_get_product_analytics', {
      rangeDays: 30,
      totals: { visitors: 2000, downloadClicks: 300, newRegistrations: 90, firstActivated: 45 },
      latest: { dau: 120 },
      trend: [{ snapshotDate: '2026-12-27', visitors: 200, newRegistrations: 12, dau: 120 }],
      trafficSources: [{ source: '小红书', visitors: 800 }],
    }),
    toolPart('company_get_usage_and_budget', {
      usage: {
        totals: {
          requestCount: 150,
          inputTokens: 120000,
          outputTokens: 30000,
          platformCnyMicro: 15_500_000,
          enterpriseCnyMicro: 0,
          personalCnyMicro: 0,
          platformUsdMicro: 0,
          enterpriseUsdMicro: 0,
          personalUsdMicro: 0,
          imageCount: 6,
        },
      },
      budget: {
        status: {
          periodKey: '2026-12',
          cny: { spentMicro: 15_500_000, capMicro: 50_000_000, state: 'ok' },
          usd: { spentMicro: 0, capMicro: null, state: 'ok' },
        },
      },
    }),
    toolPart('company_get_inbox', {
      counts: { pendingConfirm: 2, pendingReview: 1, pendingPublish: 0, assignedTask: 1, totalPending: 4 },
      items: [
        { category: 'pending_confirm', title: '确认新版简介', subtitle: '等待老板拍板' },
      ],
    }),
    toolPart('company_list_campaigns', {
      campaigns: [
        {
          title: '效率神器合集',
          channel: 'xiaohongshu',
          status: 'in_review',
          bodyMarkdown: '一篇干货笔记正文预览。',
          guardrailReport: { blockCount: 0, warnCount: 1 },
        },
      ],
    }),
    toolPart('company_get_baseline_proposal', {
      proposal: {
        title: '产品定位升级方案',
        diffPreview: {
          l1FieldDiffs: [{ field: 'tagline', label: 'tagline', before: '会话空间', after: '协作空间' }],
          evidenceOpSummaries: [
            { op: 'create', code: 'EV-01', title: '首页 FAQ 定位', status: 'active' },
          ],
        },
      },
    }),
    // Failed tool call must be ignored
    toolPart('company_get_channels', { days: 7, totals: { views: 999999 } }, true),
  ];

  const bundles = extractToolSmartUiBundles(parts, 'ent-01');
  assert.equal(bundles.length, 6);

  const channels = bundles.find((b) => b.id === 'bundle-channels-analytics')!;
  assert.equal(channels.primaryBlocks[0]?.type, 'kpi');
  assert.equal(channels.primaryBlocks[1]?.type, 'trend');
  const ranking = channels.detailBlocks.find((b) => b.type === 'ranking');
  assert.ok(ranking && ranking.type === 'ranking');
  assert.equal(ranking.items[0]?.title, '高曝光爆款笔记');
  assert.equal(ranking.items[0]?.url, 'https://www.xiaohongshu.com/explore/123');
  assert.equal(ranking.items[1]?.url, null); // javascript: stripped
  assert.ok(channels.actions.some((a) => a.kind === 'navigate' && a.href === '/app/c/ent-01/campaigns?tab=insights'));

  const product = bundles.find((b) => b.id === 'bundle-product-analytics')!;
  assert.equal(product.primaryBlocks[1]?.type, 'funnel');

  const budget = bundles.find((b) => b.id === 'bundle-usage-budget')!;
  assert.equal(budget.primaryBlocks[0]?.type, 'progress_list');

  const inbox = bundles.find((b) => b.id === 'bundle-inbox')!;
  assert.equal(inbox.subtitle, '共 4 项待处理');

  const campaigns = bundles.find((b) => b.id === 'bundle-campaigns')!;
  assert.equal(campaigns.primaryBlocks[0]?.type, 'preview_card');
  if (campaigns.primaryBlocks[0]?.type === 'preview_card') {
    assert.equal(campaigns.primaryBlocks[0].platform, '小红书');
    assert.equal(campaigns.primaryBlocks[0].statusLabel, '待审校');
  }

  const proposal = bundles.find((b) => b.id === 'bundle-baseline-proposal')!;
  assert.equal(proposal.primaryBlocks[0]?.type, 'compare');
  if (proposal.primaryBlocks[0]?.type === 'compare') {
    assert.equal(proposal.primaryBlocks[0].rows[0]?.label, '一句话定位');
  }
});

test('parseDeclarativeFenceBlock validates valid JSON and gracefully rejects invalid/unsafe payloads', () => {
  assert.equal(parseDeclarativeFenceBlock('kpi', '{bad json'), null);

  const actions = parseDeclarativeFenceBlock(
    'actions',
    JSON.stringify({
      items: [
        { kind: 'prompt', label: '继续分析', prompt: '继续分析原因', tone: 'primary' },
        { kind: 'navigate', label: '危险跳转', href: 'javascript:alert(1)' },
        { kind: 'navigate', label: '看看板', href: '/app/c/ent-1/campaigns?tab=insights' },
      ],
    }),
  );
  assert.ok(actions && actions.type === 'actions');
  assert.equal(actions.items.length, 2);

  const trend = parseDeclarativeFenceBlock(
    'trend',
    JSON.stringify({
      title: '曝光趋势',
      dates: ['12-26', '12-27'],
      series: [{ key: 'v', label: '曝光', values: [100, -5] }],
    }),
  );
  assert.ok(trend && trend.type === 'trend');
  assert.deepEqual(trend.series[0]?.values, [100, 0]);
});

test('buildSandboxedHtmlDoc strictly injects offline CSP and extracts titles', () => {
  const html = '<!-- title: 互动率计算器 --><div>hello</div>';
  assert.equal(extractWidgetTitle(html), '互动率计算器');
  const wrapped = buildSandboxedHtmlDoc(html, 'sw-1');
  assert.ok(wrapped.includes(SANDBOX_WIDGET_CSP));
  assert.ok(wrapped.includes("default-src 'none'"));
  assert.ok(wrapped.includes('dofwd-smart-widget-height'));
  assert.ok(wrapped.includes('"sw-1"'));

  const fullDoc = '<!doctype html><html><head><title>看板</title></head><body><h1>Hi</h1></body></html>';
  assert.equal(extractWidgetTitle(fullDoc), '看板');
  const wrappedFull = buildSandboxedHtmlDoc(fullDoc, 'sw-2');
  assert.ok(wrappedFull.includes(SANDBOX_WIDGET_CSP));
});

test('state-aware Smart UI compacts all-zero channels, suppresses unconnected analytics, and formats Beijing time', () => {
  assert.equal(formatBeijingTime('2026-12-28T01:48:00.000Z'), '12-28 09:48');
  assert.equal(formatBeijingTime('invalid-date'), null);

  const coldStartBundles = extractToolSmartUiBundles(
    [
      toolPart('company_get_analytics', {
        channels: {
          days: 30,
          totals: { followers: 0, views: 0, interactions: 0, clicks: 0, accountCount: 1 },
          platforms: [{ platform: 'xiaohongshu', followers: 0, views: 0, interactions: 0 }],
          trends: [{ date: '2026-12-28', views: 0, interactions: 0, followers: 0 }],
          contents: [],
          syncRuns: [{ createdAt: '2026-12-28T01:48:00.000Z' }],
        },
        productAnalytics: {
          totals: { visitors: 0, downloadClicks: 0, newRegistrations: 0, firstActivated: 0 },
        },
      }),
      // Unconnected all-zero product analytics MUST be suppressed completely
      toolPart('company_get_product_analytics', {
        rangeDays: 30,
        totals: { visitors: 0, downloadClicks: 0, newRegistrations: 0, firstActivated: 0 },
        sources: [],
      }),
    ],
    'ent-01',
  );
  assert.equal(coldStartBundles.length, 1);
  const ch = coldStartBundles[0]!;
  assert.equal(ch.compact, true);
  assert.equal(ch.badge, '冷启动');
  assert.ok(ch.subtitle?.includes('12-28 09:48'));
  assert.ok(!ch.primaryBlocks.some((b) => b.type === 'trend'));
  assert.ok(!ch.actions.some((a) => a.label.includes('复盘表现最好的')));
  assert.ok(ch.actions.some((a) => a.label === '起草第一篇小红书图文'));

  // Connected source with zero metrics shows compact waiting card
  const waitingBundles = extractToolSmartUiBundles(
    [
      toolPart('company_get_product_analytics', {
        rangeDays: 30,
        totals: { visitors: 0, downloadClicks: 0, newRegistrations: 0, firstActivated: 0 },
        sources: [{ id: 's1', name: '官网统计' }],
      }),
    ],
    'ent-01',
  );
  assert.equal(waitingBundles.length, 1);
  assert.equal(waitingBundles[0]?.compact, true);
  assert.equal(waitingBundles[0]?.badge, '待回流');

  // Empty inbox collapses to compact cleared card
  const emptyInbox = extractToolSmartUiBundles([
    toolPart('company_get_inbox', {
      counts: { pendingConfirm: 0, pendingReview: 0, pendingPublish: 0, assignedTask: 0, totalPending: 0 },
      items: [],
    }),
  ]);
  assert.equal(emptyInbox.length, 1);
  assert.equal(emptyInbox[0]?.compact, true);
  assert.equal(emptyInbox[0]?.badge, '已清空');
});
