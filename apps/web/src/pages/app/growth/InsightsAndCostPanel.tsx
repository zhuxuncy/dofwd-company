import {
  BarChart3,
  BookOpenCheck,
  ChevronDown,
  ChevronRight,
  Settings2,
  Undo2,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  apiRequest,
  type ControlSnapshot,
  type EnterpriseSummary,
  type LedgerEntryRecord,
  type MarketingAnalyticsResponse,
  type ReviewInsightsResponse,
  type UsageSummaryResponse,
} from '../../../api/client';
import { DashboardSkeleton, InlineLoader, TableSkeleton } from '../../../components/AppLoading';
import { AppPagination, useClientPagination } from '../../../components/AppPagination';
import { AppSelect } from '../../../components/AppSelect';
import {
  ConversionFunnelChart,
  HorizontalBarChart,
  StackedShareBar,
} from '../../../components/charts/MiniCharts';
import { ConfirmModal } from '../../../components/ConfirmModal';
import { ToolToolbar } from '../../../components/ToolPageShell';
import { useToast } from '../../../components/ToastProvider';
import {
  BudgetBar,
  formatMicro,
  formatTokens,
  microToInput,
  parseYuanToMicro,
  PRICING_SOURCE_LABELS,
  REQUEST_KIND_LABELS,
  SCOPE_LABELS,
  USAGE_RANGE_OPTIONS,
} from '../../../components/usage/UsageFormatting';
import { hasPermission } from '../../../lib/permissions';
import type { InsightsSubView } from './growthHubState';
import { CohortReviewSection } from './CohortReviewSection';
import { ProductAnalyticsPanel } from './ProductAnalyticsPanel';

const FORMAT_LABELS: Record<string, string> = {
  xiaohongshu: '小红书图文',
  xiaohongshu_graphic_text: '小红书图文',
  zhihu: '知乎回答',
  wechat_article: '公众号长文',
  short_post: '短帖',
  short_video: '短视频脚本',
  landing_page: '专属落地页',
  wechat: '微信',
  social: '社交短帖',
  video: '视频',
  landing: '落地页',
};

const CAMPAIGN_STATUS_LABELS: Record<string, string> = {
  draft: '草稿',
  running: '生成中',
  in_review: '待审核',
  revision_required: '待修订',
  approved: '已过审',
  exported: '已导出',
  published: '已发布',
  suspended_evidence_revoked: '证据撤回已挂起',
  failed: '失败',
};

export function InsightsAndCostPanel({
  enterprise,
  snapshot,
  subView,
  onSubViewChange,
  usageRange,
  onUsageRangeChange,
  externalInsightTrigger = 0,
  externalExtractTrigger = 0,
  externalProductCreateTrigger = 0,
  externalProductDocsTrigger = 0,
  onOpenPublishTab,
  onBusyChange,
}: {
  enterprise: EnterpriseSummary;
  snapshot: ControlSnapshot;
  subView: InsightsSubView;
  onSubViewChange: (next: InsightsSubView) => void;
  usageRange: '7d' | '30d' | 'month' | 'all';
  onUsageRangeChange: (next: '7d' | '30d' | 'month' | 'all') => void;
  externalInsightTrigger?: number;
  externalExtractTrigger?: number;
  externalProductCreateTrigger?: number;
  externalProductDocsTrigger?: number;
  onOpenPublishTab: () => void;
  onBusyChange?: (busy: { insightBusy: boolean; extractBusy: boolean }) => void;
}) {
  const { notify } = useToast();
  const navigate = useNavigate();
  const canManageBudget = hasPermission(enterprise, 'budget:manage');

  // Marketing analytics state
  const [data, setData] = useState<MarketingAnalyticsResponse | null>(null);
  const [insights, setInsights] = useState<ReviewInsightsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [insightBusy, setInsightBusy] = useState(false);
  const [extractBusy, setExtractBusy] = useState(false);

  // Cost & usage state
  const [usage, setUsage] = useState<UsageSummaryResponse | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [budgetModal, setBudgetModal] = useState<{
    applyScope: 'all' | 'platform_only';
    cnyWarn: string;
    cnyCap: string;
    usdWarn: string;
    usdCap: string;
    blockOnCap: boolean;
  } | null>(null);

  // Low-frequency A03 independent ledger state (loaded lazily when expanded)
  const [ledgerExpanded, setLedgerExpanded] = useState(false);
  const [ledger, setLedger] = useState<LedgerEntryRecord[]>([]);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerLoaded, setLedgerLoaded] = useState(false);
  const [reverseTarget, setReverseTarget] = useState<LedgerEntryRecord | null>(null);

  const byFormatPaging = useClientPagination(data?.byFormat ?? [], { initialPageSize: 10, resetKey: enterprise.id });
  const leadsPaging = useClientPagination(data?.recentLeads ?? [], { initialPageSize: 10, resetKey: enterprise.id });
  const byCampaignPaging = useClientPagination(usage?.byCampaign ?? [], {
    initialPageSize: 10,
    resetKey: `${enterprise.id}:${usageRange}`,
  });
  const byKindPaging = useClientPagination(usage?.byKind ?? [], {
    initialPageSize: 10,
    resetKey: `${enterprise.id}:${usageRange}`,
  });
  const recentReqPaging = useClientPagination(usage?.recentRequests ?? [], {
    initialPageSize: 10,
    resetKey: `${enterprise.id}:${usageRange}`,
  });
  const ledgerPaging = useClientPagination(ledger, { initialPageSize: 10, resetKey: enterprise.id });

  const seenInsightRef = useRef(externalInsightTrigger);
  const seenExtractRef = useRef(externalExtractTrigger);

  useEffect(() => {
    onBusyChange?.({ insightBusy, extractBusy });
  }, [insightBusy, extractBusy, onBusyChange]);

  async function loadAnalytics() {
    setLoading(true);
    try {
      const res = await apiRequest<MarketingAnalyticsResponse>(
        `/api/enterprises/${enterprise.id}/marketing/analytics`,
      );
      setData(res);
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载推广效果复盘失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  async function loadUsage(nextRange = usageRange) {
    setUsageLoading(true);
    try {
      const res = await apiRequest<UsageSummaryResponse>(
        `/api/enterprises/${enterprise.id}/usage/summary?range=${nextRange}`,
      );
      setUsage(res);
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载模型用量与成本失败', 'error');
    } finally {
      setUsageLoading(false);
    }
  }

  async function loadLedger() {
    setLedgerLoading(true);
    try {
      const res = await apiRequest<{ entries: LedgerEntryRecord[] }>(
        `/api/enterprises/${enterprise.id}/ledger`,
      );
      setLedger(res.entries);
      setLedgerLoaded(true);
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载财务核算账本失败', 'error');
    } finally {
      setLedgerLoading(false);
    }
  }

  useEffect(() => {
    void loadAnalytics();
    setLedgerLoaded(false);
    setLedger([]);
  }, [enterprise.id]);

  useEffect(() => {
    if (subView === 'cost') {
      void loadUsage(usageRange);
    }
  }, [subView, usageRange, enterprise.id]);

  useEffect(() => {
    if (ledgerExpanded && !ledgerLoaded) {
      void loadLedger();
    }
  }, [ledgerExpanded, ledgerLoaded]);

  async function handleGenerateInsights() {
    setInsightBusy(true);
    try {
      const res = await apiRequest<ReviewInsightsResponse>(
        `/api/enterprises/${enterprise.id}/marketing/review-insights`,
        { method: 'POST', body: '{}' },
      );
      setInsights(res);
      notify('已生成 AI 复盘与下周行动建议', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '生成复盘建议失败', 'error');
    } finally {
      setInsightBusy(false);
    }
  }

  async function handleExtractMemoryCandidates() {
    setExtractBusy(true);
    try {
      const res = await apiRequest<{ candidates: Array<{ id: string; title: string }> }>(
        `/api/enterprises/${enterprise.id}/memories/generate-candidates`,
        { method: 'POST', body: JSON.stringify({ maxCandidates: 3 }) },
      );
      notify(`已提炼 ${res.candidates.length} 条经验候选（待人工审核），正在前往经验记忆`, 'success');
      navigate(`/app/c/${enterprise.id}/product#doc-chapter-memory`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '提炼经验候选失败', 'error');
    } finally {
      setExtractBusy(false);
    }
  }

  useEffect(() => {
    if (externalInsightTrigger !== seenInsightRef.current) {
      seenInsightRef.current = externalInsightTrigger;
      void handleGenerateInsights();
    }
  }, [externalInsightTrigger]);

  useEffect(() => {
    if (externalExtractTrigger !== seenExtractRef.current) {
      seenExtractRef.current = externalExtractTrigger;
      void handleExtractMemoryCandidates();
    }
  }, [externalExtractTrigger]);

  function openBudgetEditor() {
    const b = usage?.budgetStatus;
    setBudgetModal({
      applyScope: b?.applyScope ?? 'all',
      cnyWarn: microToInput(b?.cny.warnMicro),
      cnyCap: microToInput(b?.cny.capMicro),
      usdWarn: microToInput(b?.usd.warnMicro),
      usdCap: microToInput(b?.usd.capMicro),
      blockOnCap: b?.blockOnCap ?? true,
    });
  }

  async function handleSaveBudget(e: React.FormEvent) {
    e.preventDefault();
    if (!budgetModal) return;
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/usage/budget`, {
        method: 'PUT',
        body: JSON.stringify({
          enterpriseApplyScope: budgetModal.applyScope,
          monthlyCnyWarnMicro: parseYuanToMicro(budgetModal.cnyWarn),
          monthlyCnyCapMicro: parseYuanToMicro(budgetModal.cnyCap),
          monthlyUsdWarnMicro: parseYuanToMicro(budgetModal.usdWarn),
          monthlyUsdCapMicro: parseYuanToMicro(budgetModal.usdCap),
          blockOnCap: budgetModal.blockOnCap,
        }),
      });
      notify('AI 公司月度预算已保存', 'success');
      setBudgetModal(null);
      await loadUsage(usageRange);
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存预算失败', 'error');
    }
  }

  async function handleReverse(reason: string) {
    if (!reverseTarget) return;
    await apiRequest(`/api/enterprises/${enterprise.id}/ledger/entries/${reverseTarget.id}/reverse`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    notify('已登记冲正分录（原记录不可变保留）', 'success');
    await loadLedger();
  }

  const s = data?.summary;
  const ut = usage?.totals;
  const actorsById = new Map(snapshot.actors.map((a) => [a.id, a]));

  return (
    <div className="stack-lg">
      <ToolToolbar
        left={
          <div className="seg-tabs" role="tablist" aria-label="效果与成本子视图">
            <button
              type="button"
              role="tab"
              aria-selected={subView === 'marketing'}
              className={`seg-tab ${subView === 'marketing' ? 'active' : ''}`}
              onClick={() => onSubViewChange('marketing')}
            >
              推广效果复盘
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subView === 'product'}
              className={`seg-tab ${subView === 'product' ? 'active' : ''}`}
              onClick={() => onSubViewChange('product')}
            >
              产品运营数据
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subView === 'cost'}
              className={`seg-tab ${subView === 'cost' ? 'active' : ''}`}
              onClick={() => onSubViewChange('cost')}
            >
              模型用量与成本
            </button>
          </div>
        }
        right={
          subView === 'cost' ? (
            <>
              <div className="seg-tabs">
                {USAGE_RANGE_OPTIONS.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    className={`seg-tab ${usageRange === opt.key ? 'active' : ''}`}
                    onClick={() => onUsageRangeChange(opt.key)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {canManageBudget && (
                <button type="button" className="ui-btn ui-btn-sm" onClick={openBudgetEditor}>
                  <Settings2 size={14} /> 月度预算
                </button>
              )}
            </>
          ) : null
        }
      />

      {subView === 'product' ? (
        <ProductAnalyticsPanel
          enterprise={enterprise}
          externalCreateTrigger={externalProductCreateTrigger}
          externalDocsTrigger={externalProductDocsTrigger}
        />
      ) : subView === 'marketing' ? (
        <div className="stack-lg">
          <div className="tp-stat-bar">
            <div className="tp-stat-group">
              <span className="tp-stat-item">
                累计曝光 <strong>{s?.totalViews ?? 0}</strong>
              </span>
              <span className="tp-stat-item">
                累计互动 <strong>{s?.totalInteractions ?? 0}</strong>
              </span>
              <span className="tp-stat-item">
                官网导流点击 <strong>{s?.totalCtaClicks ?? 0}</strong>
              </span>
              <span className="tp-stat-item">
                留资线索 <strong>{s?.totalConversions ?? 0}</strong>
              </span>
              <span className="tp-stat-item">
                点击→留资转化 <strong>{s?.clickToLeadRate ?? 0}%</strong>
              </span>
            </div>
          </div>

          <div className="grid-2" style={{ gap: 14 }}>
            <div className="ui-card">
              <ConversionFunnelChart
                title="推广转化漏斗"
                steps={[
                  { label: '累计曝光', value: s?.totalViews ?? 0, color: '#5340a8' },
                  {
                    label: '累计互动',
                    value: s?.totalInteractions ?? 0,
                    rateLabel:
                      (s?.totalViews ?? 0) > 0
                        ? `${Math.round(((s?.totalInteractions ?? 0) / (s?.totalViews ?? 1)) * 100)}%`
                        : undefined,
                    color: '#2563eb',
                  },
                  {
                    label: '导流点击',
                    value: s?.totalCtaClicks ?? 0,
                    rateLabel:
                      (s?.totalViews ?? 0) > 0
                        ? `${Math.round(((s?.totalCtaClicks ?? 0) / (s?.totalViews ?? 1)) * 100)}%`
                        : undefined,
                    color: '#0d9488',
                  },
                  {
                    label: '留资线索',
                    value: s?.totalConversions ?? 0,
                    rateLabel: `${s?.clickToLeadRate ?? 0}%`,
                    color: '#059669',
                  },
                ]}
              />
            </div>
            <div className="ui-card">
              <HorizontalBarChart
                title="各渠道 / 内容格式曝光对比"
                unit="曝光"
                items={(data?.byFormat ?? []).map((row) => ({
                  label: FORMAT_LABELS[row.format] ?? row.format,
                  value: row.views,
                  hint: `· ${row.ctaClicks} 点击`,
                }))}
                emptyText="暂无格式对比数据，在「推广发布」完成发布并同步指标后自动绘制"
              />
            </div>
          </div>

          <CohortReviewSection enterprise={enterprise} />

          {insights && (
            <div className="ui-card stack" style={{ gap: 12 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <strong style={{ fontSize: 'var(--text-section)' }}>AI 复盘结论与下周动作</strong>
                <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>
                  {new Date(insights.generatedAt).toLocaleString()}
                </span>
              </div>
              <p className="secondary" style={{ margin: 0, lineHeight: 1.6 }}>{insights.summary}</p>
              <div className="grid-2" style={{ gap: 12 }}>
                <div className="ui-card-subtle stack" style={{ gap: 6 }}>
                  <strong style={{ fontSize: 'var(--text-support)' }}>亮点表现</strong>
                  {insights.topWins.map((w, i) => (
                    <span key={i} className="secondary" style={{ fontSize: 'var(--text-caption)' }}>
                      • {w}
                    </span>
                  ))}
                  {insights.bottlenecks.length > 0 && (
                    <>
                      <strong style={{ fontSize: 'var(--text-support)', marginTop: 6 }}>当前卡点</strong>
                      {insights.bottlenecks.map((b, i) => (
                        <span key={i} className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                          • {b}
                        </span>
                      ))}
                    </>
                  )}
                </div>
                <div className="ui-card-subtle stack" style={{ gap: 6 }}>
                  <strong style={{ fontSize: 'var(--text-support)' }}>下周可执行动作</strong>
                  {insights.nextActions.map((a, i) => (
                    <span key={i} className="secondary" style={{ fontSize: 'var(--text-caption)' }}>
                      {i + 1}. {a}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          )}

          <div className="ui-card stack" style={{ gap: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div className="row" style={{ gap: 8 }}>
                <BarChart3 size={17} style={{ color: 'var(--brand-primary)' }} />
                <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>渠道与内容格式表现</h2>
              </div>
              {(!data || data.byFormat.length === 0) && (
                <button type="button" className="ui-btn ui-btn-sm" onClick={onOpenPublishTab}>
                  前往「推广发布」
                </button>
              )}
            </div>
            {loading ? (
              <TableSkeleton rows={4} cols={7} compact label="正在汇总数据…" />
            ) : !data || data.byFormat.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>
                暂无推广活动数据，先去「推广发布」创建并发布内容吧。
              </p>
            ) : (
              <div className="studio-table-wrap">
                <table className="studio-table">
                  <thead>
                    <tr>
                      <th>格式 / 渠道</th>
                      <th>内容数</th>
                      <th>已发布</th>
                      <th>曝光</th>
                      <th>互动</th>
                      <th>导流点击</th>
                      <th>留资线索</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byFormatPaging.pagedItems.map((row) => (
                      <tr key={row.format}>
                        <td>
                          <strong>{FORMAT_LABELS[row.format] ?? row.format}</strong>
                        </td>
                        <td>{row.campaignCount}</td>
                        <td>{row.publishedCount}</td>
                        <td>{row.views}</td>
                        <td>{row.interactions}</td>
                        <td>{row.ctaClicks}</td>
                        <td>{row.conversions}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <AppPagination
                  page={byFormatPaging.page}
                  pageSize={byFormatPaging.pageSize}
                  total={byFormatPaging.total}
                  onPageChange={byFormatPaging.setPage}
                  onPageSizeChange={byFormatPaging.setPageSize}
                />
              </div>
            )}
          </div>

          <div className="ui-card stack" style={{ gap: 12 }}>
            <div className="row" style={{ gap: 8 }}>
              <Users size={17} style={{ color: 'var(--brand-primary)' }} />
              <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>最近留资线索</h2>
            </div>
            {!data || data.recentLeads.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>还没有访客在公开落地页提交试用申请。</p>
            ) : (
              <div className="studio-table-wrap">
                <table className="studio-table">
                  <thead>
                    <tr>
                      <th>联系人</th>
                      <th>邮箱</th>
                      <th>团队</th>
                      <th>关联落地页</th>
                      <th>来源归因</th>
                      <th>时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {leadsPaging.pagedItems.map((lead) => (
                      <tr key={lead.id}>
                        <td>
                          <strong>{lead.contactName}</strong>
                        </td>
                        <td className="mono">{lead.contactEmail}</td>
                        <td>{lead.organization || '-'}</td>
                        <td>{lead.campaignTitle}</td>
                        <td className="muted">
                          {[lead.utmSource, lead.utmMedium, lead.utmCampaign]
                            .filter(Boolean)
                            .join(' / ') || '直接访问'}
                        </td>
                        <td className="muted">{new Date(lead.createdAt).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <AppPagination
                  page={leadsPaging.page}
                  pageSize={leadsPaging.pageSize}
                  total={leadsPaging.total}
                  onPageChange={leadsPaging.setPage}
                  onPageSizeChange={leadsPaging.setPageSize}
                />
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="stack-lg">
          <div className="tp-stat-bar">
            <div className="tp-stat-group">
              <span className="tp-stat-item">
                平台消耗 <strong className="mono">{formatMicro(ut?.platformCnyMicro ?? 0, 'CNY')}</strong>
              </span>
              <span className="tp-stat-item">
                美元分列 <strong className="mono">{formatMicro(ut?.platformUsdMicro ?? 0, 'USD')}</strong>
              </span>
              <span className="tp-stat-item">
                调用次数 <strong>{ut?.requestCount ?? 0}</strong>
              </span>
              <span className="tp-stat-item">
                生图 <strong>{ut?.imageCount ?? 0} 张</strong>
              </span>
              <span className="tp-stat-item">
                失败 <strong>{ut?.failedCount ?? 0}</strong>
              </span>
            </div>
            <span className="muted mono" style={{ fontSize: 12 }}>
              Token {formatTokens((ut?.inputTokens ?? 0) + (ut?.outputTokens ?? 0))} · 缓存{' '}
              {formatTokens(ut?.cacheReadTokens ?? 0)}
            </span>
          </div>

          {usage?.budgetStatus && (
            <div className="ui-card stack" style={{ gap: 12 }}>
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <strong style={{ fontSize: 'var(--text-section)' }}>
                  本公司本月预算（{usage.budgetStatus.periodKey}）
                </strong>
                <span className="ui-badge badge-muted">
                  范围：{usage.budgetStatus.applyScope === 'platform_only' ? '仅平台模型' : '全部模型'}
                </span>
              </div>
              <div className="grid-2" style={{ gap: 14 }}>
                <BudgetBar label="人民币（CNY）月度预算" progress={usage.budgetStatus.cny} />
                <BudgetBar label="美元（USD）月度预算" progress={usage.budgetStatus.usd} />
              </div>
            </div>
          )}

          {usageLoading ? (
            <DashboardSkeleton kpis={4} showChart={false} rows={4} label="正在核算本公司模型成本…" />
          ) : usage ? (
            <>
              <div className="grid-2" style={{ gap: 14 }}>
                <div className="ui-card">
                  <StackedShareBar
                    title="调用来源分布（次）"
                    segments={[
                      { label: '模型调用', value: ut?.requestCount ?? 0, color: '#5340a8' },
                      { label: '图片生成', value: ut?.imageCount ?? 0, color: '#db2777' },
                      { label: '调用失败', value: ut?.failedCount ?? 0, color: '#dc2626' },
                    ]}
                  />
                </div>
                <div className="ui-card">
                  <HorizontalBarChart
                    title="按活动调用量对比"
                    unit="次"
                    items={(usage.byCampaign ?? []).slice(0, 6).map((row) => ({
                      label: row.title,
                      value: row.requestCount,
                      hint: `· ${formatTokens(row.inputTokens + row.outputTokens)} tok`,
                    }))}
                    emptyText="暂无活动级调用记录"
                  />
                </div>
              </div>

              <div className="ui-card stack" style={{ gap: 12 }}>
                <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>按推广活动成本核算</h2>
                {usage.byCampaign.length === 0 ? (
                  <p className="muted" style={{ margin: 0 }}>
                    暂无绑定到具体推广活动的计费记录。在「推广发布」执行 AI 生成或配图后将自动归属到对应活动。
                  </p>
                ) : (
                  <div className="studio-table-wrap">
                    <table className="studio-table">
                      <thead>
                        <tr>
                          <th>推广活动</th>
                          <th>状态</th>
                          <th>调用 / Token</th>
                          <th>生图</th>
                          <th>人民币 ¥</th>
                          <th>美元 $</th>
                          <th>留资线索</th>
                        </tr>
                      </thead>
                      <tbody>
                        {byCampaignPaging.pagedItems.map((row) => (
                          <tr key={row.campaignId}>
                            <td>
                              <strong>{row.title}</strong>
                              <div className="muted mono" style={{ fontSize: 11 }}>
                                {row.projectCode} · {row.channel}
                              </div>
                            </td>
                            <td>{CAMPAIGN_STATUS_LABELS[row.status] ?? row.status}</td>
                            <td className="mono">
                              {row.requestCount} 次 / {formatTokens(row.inputTokens + row.outputTokens)}
                            </td>
                            <td className="mono">{row.imageCount} 张</td>
                            <td className="mono">{formatMicro(row.cnyMicro, 'CNY')}</td>
                            <td className="mono">{formatMicro(row.usdMicro, 'USD')}</td>
                            <td>
                              <strong>{row.leadsCount}</strong>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <AppPagination
                      page={byCampaignPaging.page}
                      pageSize={byCampaignPaging.pageSize}
                      total={byCampaignPaging.total}
                      onPageChange={byCampaignPaging.setPage}
                      onPageSizeChange={byCampaignPaging.setPageSize}
                    />
                  </div>
                )}
              </div>

              <div className="ui-card stack" style={{ gap: 12 }}>
                <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>按能力类型分布</h2>
                {usage.byKind.length === 0 ? (
                  <p className="muted" style={{ margin: 0 }}>暂无调用记录。</p>
                ) : (
                  <div className="studio-table-wrap">
                    <table className="studio-table">
                      <thead>
                        <tr>
                          <th>能力类型</th>
                          <th>次数</th>
                          <th>Token</th>
                          <th>生图</th>
                          <th>人民币 ¥</th>
                          <th>美元 $</th>
                        </tr>
                      </thead>
                      <tbody>
                        {byKindPaging.pagedItems.map((row) => (
                          <tr key={row.requestKind}>
                            <td>
                              <strong>{REQUEST_KIND_LABELS[row.requestKind] ?? row.requestKind}</strong>
                            </td>
                            <td>{row.requestCount}</td>
                            <td className="mono">{formatTokens(row.inputTokens + row.outputTokens)}</td>
                            <td className="mono">{row.imageCount} 张</td>
                            <td className="mono">{formatMicro(row.cnyMicro, 'CNY')}</td>
                            <td className="mono">{formatMicro(row.usdMicro, 'USD')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <AppPagination
                      page={byKindPaging.page}
                      pageSize={byKindPaging.pageSize}
                      total={byKindPaging.total}
                      onPageChange={byKindPaging.setPage}
                      onPageSizeChange={byKindPaging.setPageSize}
                    />
                  </div>
                )}
              </div>

              <div className="ui-card stack" style={{ gap: 12 }}>
                <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>近期 AI 调用明细</h2>
                  <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                    共 {usage.recentRequests.length} 条记录
                  </span>
                </div>
                {usage.recentRequests.length === 0 ? (
                  <p className="muted" style={{ margin: 0 }}>
                    暂无近期 AI 调用明细。在「推广发布」或「效果复盘」触发 AI 生成后将自动记录。
                  </p>
                ) : (
                  <div className="studio-table-wrap">
                    <table className="studio-table">
                      <thead>
                        <tr>
                          <th>时间</th>
                          <th>模型 / 来源</th>
                          <th>能力与用途</th>
                          <th>用量</th>
                          <th>费用</th>
                          <th>耗时</th>
                          <th>状态</th>
                        </tr>
                      </thead>
                      <tbody>
                        {recentReqPaging.pagedItems.map((row) => {
                          const statusBadge =
                            row.status === 'succeeded'
                              ? { cls: 'badge-active', label: '成功' }
                              : row.status === 'failed'
                                ? { cls: 'badge-danger', label: '失败' }
                                : { cls: 'badge-draft', label: '未知' };
                          const costLabel =
                            row.billingCurrency === 'USD'
                              ? formatMicro(row.costMicroUsd, 'USD')
                              : row.billingCurrency === 'CNY'
                                ? formatMicro(row.costMicroCny, 'CNY')
                                : '未定价';
                          const usageLabel =
                            row.imageCount > 0
                              ? `${row.imageCount} 张图`
                              : `${formatTokens(row.inputTokens + row.outputTokens)}`;
                          return (
                            <tr key={row.id}>
                              <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                                {new Date(row.createdAt).toLocaleString('zh-CN')}
                              </td>
                              <td>
                                <strong className="mono">{row.model}</strong>
                                <div className="muted" style={{ fontSize: 11 }}>
                                  {SCOPE_LABELS[row.providerScope] ?? row.providerScope} · {row.vendor}
                                </div>
                              </td>
                              <td>
                                <span>{REQUEST_KIND_LABELS[row.requestKind] ?? row.requestKind}</span>
                                <div className="muted mono" style={{ fontSize: 11 }}>
                                  {row.purpose}
                                </div>
                              </td>
                              <td className="mono">{usageLabel}</td>
                              <td>
                                <span className="mono">{costLabel}</span>
                                <div className="muted" style={{ fontSize: 11 }}>
                                  {PRICING_SOURCE_LABELS[row.pricingSource] ?? row.pricingSource}
                                </div>
                              </td>
                              <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                                {row.latencyMs} ms
                              </td>
                              <td>
                                <span className={`ui-badge ${statusBadge.cls}`}>{statusBadge.label}</span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    <AppPagination
                      page={recentReqPaging.page}
                      pageSize={recentReqPaging.pageSize}
                      total={recentReqPaging.total}
                      onPageChange={recentReqPaging.setPage}
                      onPageSizeChange={recentReqPaging.setPageSize}
                    />
                  </div>
                )}
              </div>
            </>
          ) : null}

          {/* Low-frequency A03 independent accounting ledger */}
          <div className="stack" style={{ gap: 8 }}>
            <button
              type="button"
              className="doc-disclosure"
              aria-expanded={ledgerExpanded}
              onClick={() => setLedgerExpanded((v) => !v)}
            >
              <span className="doc-disclosure-left">
                {ledgerExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                <BookOpenCheck size={14} />
                <span>财务核算账本（A03 独立分录{ledgerLoaded ? ` · ${ledger.length}` : ''}）</span>
              </span>
              <span className="muted" style={{ fontSize: 'var(--text-mini)', fontWeight: 400 }}>
                {ledgerExpanded ? '收起' : '展开查看'}
              </span>
            </button>
            {ledgerExpanded && (
              <div className="doc-disclosure-body">
                {ledgerLoading ? (
                  <InlineLoader label="正在加载独立核算账本…" />
                ) : ledger.length === 0 ? (
                  <p className="muted" style={{ margin: 0 }}>
                    暂无核算分录。推广内容发布后可在「推广发布」抽屉底部的高级区登记入账。
                  </p>
                ) : (
                  <div className="studio-table-wrap">
                    <table className="studio-table">
                      <thead>
                        <tr>
                          <th>类型</th>
                          <th>项目</th>
                          <th>核算人</th>
                          <th>消耗</th>
                          <th>转化</th>
                          <th>净值</th>
                          <th>说明</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {ledgerPaging.pagedItems.map((entry) => (
                          <tr key={entry.id}>
                            <td>
                              <span
                                className={`ui-badge ${
                                  entry.entryKind === 'original'
                                    ? 'badge-active'
                                    : entry.entryKind === 'reversal'
                                      ? 'badge-danger'
                                      : 'badge-draft'
                                }`}
                              >
                                {entry.entryKind}
                              </span>
                            </td>
                            <td className="mono">{entry.projectCode}</td>
                            <td>
                              {actorsById.get(entry.accountantActorId)?.displayName ??
                                entry.accountantActorId.slice(0, 6)}
                            </td>
                            <td>{entry.spendUnits}</td>
                            <td>{entry.attributedConversions}</td>
                            <td>{entry.netValueUnits}</td>
                            <td className="muted">{entry.evidenceNote}</td>
                            <td>
                              {entry.entryKind === 'original' && (
                                <button
                                  type="button"
                                  className="ui-btn ui-btn-sm ui-btn-ghost"
                                  onClick={() => setReverseTarget(entry)}
                                >
                                  <Undo2 size={13} /> 冲正
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <AppPagination
                      page={ledgerPaging.page}
                      pageSize={ledgerPaging.pageSize}
                      total={ledgerPaging.total}
                      onPageChange={ledgerPaging.setPage}
                      onPageSizeChange={ledgerPaging.setPageSize}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {budgetModal && (
        <div
          className="modal-backdrop"
          onClick={() => setBudgetModal(null)}
          role="dialog"
          aria-modal="true"
          aria-label="设置公司月度预算"
        >
          <form
            className="modal-panel modal-sm"
            onSubmit={handleSaveBudget}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h2 style={{ margin: 0, fontSize: 'var(--text-reading)' }}>
                设置 {enterprise.name} 月度预算
              </h2>
              <button
                type="button"
                className="ui-btn ui-btn-ghost ui-btn-icon"
                aria-label="关闭"
                onClick={() => setBudgetModal(null)}
              >
                <X size={16} />
              </button>
            </div>
            <label className="ui-label">
              预算统计与拦截范围
              <AppSelect
                value={budgetModal.applyScope}
                onChange={(v) =>
                  setBudgetModal({ ...budgetModal, applyScope: v as 'all' | 'platform_only' })
                }
                options={[
                  { value: 'all', label: '本公司全部模型（含平台与个人自带）' },
                  { value: 'platform_only', label: '仅限制本公司消耗的平台模型' },
                ]}
              />
            </label>
            <div className="grid-2" style={{ gap: 10 }}>
              <label className="ui-label">
                人民币月预警线（¥）
                <input
                  className="ui-input mono"
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="留空不限"
                  value={budgetModal.cnyWarn}
                  onChange={(e) => setBudgetModal({ ...budgetModal, cnyWarn: e.target.value })}
                />
              </label>
              <label className="ui-label">
                人民币月硬上限（¥）
                <input
                  className="ui-input mono"
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="留空不限"
                  value={budgetModal.cnyCap}
                  onChange={(e) => setBudgetModal({ ...budgetModal, cnyCap: e.target.value })}
                />
              </label>
              <label className="ui-label">
                美元月预警线（$）
                <input
                  className="ui-input mono"
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="留空不限"
                  value={budgetModal.usdWarn}
                  onChange={(e) => setBudgetModal({ ...budgetModal, usdWarn: e.target.value })}
                />
              </label>
              <label className="ui-label">
                美元月硬上限（$）
                <input
                  className="ui-input mono"
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="留空不限"
                  value={budgetModal.usdCap}
                  onChange={(e) => setBudgetModal({ ...budgetModal, usdCap: e.target.value })}
                />
              </label>
            </div>
            <label className="row" style={{ gap: 8, fontSize: 'var(--text-caption)' }}>
              <input
                type="checkbox"
                checked={budgetModal.blockOnCap}
                onChange={(e) => setBudgetModal({ ...budgetModal, blockOnCap: e.target.checked })}
              />
              达到硬上限时拦截新调用（返回 429），取消勾选则仅作提醒
            </label>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost"
                onClick={() => setBudgetModal(null)}
              >
                取消
              </button>
              <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary">
                保存预算
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmModal
        open={Boolean(reverseTarget)}
        title="发起不可变冲正分录"
        description="原分录将永久保留，系统会新增一条等额反向的 reversal 分录进行冲抵。"
        confirmText="确认冲正"
        danger
        onClose={() => setReverseTarget(null)}
        onConfirm={handleReverse}
      />
    </div>
  );
}
