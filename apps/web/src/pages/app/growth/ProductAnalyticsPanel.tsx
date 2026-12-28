import {
  Activity,
  ChevronDown,
  ChevronRight,
  Database,
  Plus,
  Settings2,
  Upload,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  apiRequest,
  type EnterpriseSummary,
  type ProductAnalyticsDashboardResponse,
} from '../../../api/client';
import { DashboardSkeleton } from '../../../components/AppLoading';
import { AppPagination, useClientPagination } from '../../../components/AppPagination';
import { AppSelect } from '../../../components/AppSelect';
import {
  ConversionFunnelChart,
  HorizontalBarChart,
} from '../../../components/charts/MiniCharts';
import { ToolEmptyState, ToolToolbar } from '../../../components/ToolPageShell';
import { useToast } from '../../../components/ToastProvider';
import { hasPermission } from '../../../lib/permissions';
import { ProductAnalyticsSourceDrawer } from './ProductAnalyticsSourceDrawer';

function fmtNum(v: number | null | undefined): string {
  if (v === null || v === undefined) return '—';
  return v.toLocaleString('zh-CN');
}

function fmtPct(v: number | null | undefined): string {
  if (v === null || v === undefined) return '—';
  return `${Number(v.toFixed(1))}%`;
}

const INGEST_SOURCE_LABELS: Record<string, string> = {
  webhook: 'Webhook 推送',
  json_import: 'JSON 导入',
  manual: '快捷录入',
};

export function ProductAnalyticsPanel({
  enterprise,
  externalCreateTrigger = 0,
  externalDocsTrigger = 0,
}: {
  enterprise: EnterpriseSummary;
  externalCreateTrigger?: number;
  externalDocsTrigger?: number;
}) {
  const { notify } = useToast();
  const canManage = hasPermission(enterprise, 'channels:manage');

  const [days, setDays] = useState<7 | 30 | 90>(30);
  const [sourceId, setSourceId] = useState<string>('');
  const [data, setData] = useState<ProductAnalyticsDashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [runsExpanded, setRunsExpanded] = useState(false);
  const utmPaging = useClientPagination(data?.utmCampaigns ?? [], {
    initialPageSize: 10,
    resetKey: `${enterprise.id}:${days}:${sourceId}`,
  });
  const trendRowsReversed = data ? [...data.trend].reverse() : [];
  const trendPaging = useClientPagination(trendRowsReversed, {
    initialPageSize: 10,
    resetKey: `${enterprise.id}:${days}:${sourceId}`,
  });
  const runsPaging = useClientPagination(data?.recentRuns ?? [], {
    initialPageSize: 10,
    resetKey: `${enterprise.id}:${days}:${sourceId}`,
  });

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerMode, setDrawerMode] = useState<'create' | 'manage' | 'import'>('create');

  const seenCreateRef = useRef(externalCreateTrigger);
  const seenDocsRef = useRef(externalDocsTrigger);

  async function loadDashboard(nextDays = days, nextSourceId = sourceId) {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ days: String(nextDays) });
      if (nextSourceId) qs.set('sourceId', nextSourceId);
      const res = await apiRequest<ProductAnalyticsDashboardResponse>(
        `/api/enterprises/${enterprise.id}/product-analytics/dashboard?${qs.toString()}`,
      );
      setData(res);
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载产品运营数据失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadDashboard(days, sourceId);
  }, [enterprise.id, days, sourceId]);

  useEffect(() => {
    if (externalCreateTrigger !== seenCreateRef.current) {
      seenCreateRef.current = externalCreateTrigger;
      setDrawerMode('create');
      setDrawerOpen(true);
    }
  }, [externalCreateTrigger]);

  useEffect(() => {
    if (externalDocsTrigger !== seenDocsRef.current) {
      seenDocsRef.current = externalDocsTrigger;
      setDrawerMode(data && data.sources.length > 0 ? 'manage' : 'create');
      setDrawerOpen(true);
    }
  }, [externalDocsTrigger, data]);

  const sources = data?.sources ?? [];
  const t = data?.totals;
  const l = data?.latest;
  const customEntries = Object.entries(data?.customMetrics ?? {});

  const funnelSteps = [
    { label: '官网会话', value: t?.sessions ?? 0, color: '#5340a8' },
    {
      label: '下载页浏览',
      value: t?.downloadViews ?? 0,
      rateLabel: (t?.sessions ?? 0) > 0 ? `${Math.round(((t?.downloadViews ?? 0) / (t?.sessions ?? 1)) * 100)}%` : undefined,
      color: '#4f46e5',
    },
    {
      label: '下载点击',
      value: t?.downloadClicks ?? 0,
      rateLabel: (t?.downloadViews ?? 0) > 0 ? `${Math.round(((t?.downloadClicks ?? 0) / (t?.downloadViews ?? 1)) * 100)}%` : undefined,
      color: '#2563eb',
    },
    { label: '新增注册', value: t?.newRegistrations ?? 0, color: '#0d9488' },
    {
      label: '首次激活',
      value: t?.firstActivated ?? 0,
      rateLabel: (t?.newRegistrations ?? 0) > 0 ? `${Math.round(((t?.firstActivated ?? 0) / (t?.newRegistrations ?? 1)) * 100)}%` : undefined,
      color: '#059669',
    },
  ].filter((step) => step.value > 0);

  return (
    <div className="stack-lg">
      {sources.length > 0 && (
        <ToolToolbar
          left={
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <div style={{ minWidth: 160 }}>
                <AppSelect
                  value={sourceId}
                  onChange={setSourceId}
                  options={[
                    { value: '', label: `全部数据源 (${sources.length})` },
                    ...sources.map((s) => ({
                      value: s.id,
                      label: s.name,
                    })),
                  ]}
                />
              </div>
              <div style={{ minWidth: 108 }}>
                <AppSelect
                  value={String(days)}
                  onChange={(v) => setDays(Number(v) as 7 | 30 | 90)}
                  options={[
                    { value: '7', label: '近 7 天' },
                    { value: '30', label: '近 30 天' },
                    { value: '90', label: '近 90 天' },
                  ]}
                />
              </div>
            </div>
          }
          right={
            canManage ? (
              <>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm"
                  onClick={() => {
                    setDrawerMode('import');
                    setDrawerOpen(true);
                  }}
                >
                  <Upload size={13} /> 录入数据
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm"
                  onClick={() => {
                    setDrawerMode('manage');
                    setDrawerOpen(true);
                  }}
                >
                  <Settings2 size={13} /> 对接管理
                </button>
              </>
            ) : null
          }
        />
      )}

      {loading && !data ? (
        <DashboardSkeleton kpis={4} showChart rows={5} label="正在加载产品运营数据…" />
      ) : sources.length === 0 ? (
        <ToolEmptyState
          icon={<Database size={26} />}
          title="尚未接入产品运营数据源"
          description="接入官网与产品后台（自研后台 Webhook / PostHog / Umami 等）后，系统与 AI 员工将直接读取访客、下载点击、新增注册、7 日激活率、日活（DAU）与自定义指标，打通完整增长闭环。"
          action={
            canManage ? (
              <button
                type="button"
                className="ui-btn ui-btn-primary ui-btn-sm"
                onClick={() => {
                  setDrawerMode('create');
                  setDrawerOpen(true);
                }}
              >
                <Plus size={14} /> 接入产品数据源
              </button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="tp-stat-bar">
            <div className="tp-stat-group">
              <span className="tp-stat-item">
                官网访客 <strong>{fmtNum(t?.visitors)}</strong>
              </span>
              <span className="tp-stat-item">
                下载点击 <strong>{fmtNum(t?.downloadClicks)}</strong>
              </span>
              <span className="tp-stat-item">
                新增注册 <strong>{fmtNum(t?.newRegistrations)}</strong>
              </span>
              <span className="tp-stat-item">
                7 日激活率 <strong>{fmtPct(l?.activationRate7d)}</strong>
              </span>
              <span className="tp-stat-item">
                日活 DAU <strong>{fmtNum(l?.dau)}</strong>
              </span>
              <span className="tp-stat-item">
                周活 WAU <strong>{fmtNum(l?.wau)}</strong>
              </span>
              <span className="tp-stat-item">
                累计用户 <strong>{fmtNum(l?.totalUsers)}</strong>
              </span>
            </div>
            {l?.snapshotDate && (
              <span className="muted" style={{ fontSize: 12 }}>
                最新快照：{l.snapshotDate}
              </span>
            )}
          </div>

          <div className="grid-2" style={{ gap: 14 }}>
            <div className="ui-card">
              {funnelSteps.length > 0 ? (
                <ConversionFunnelChart title="官网 → 产品全链路漏斗" steps={funnelSteps} />
              ) : (
                <div className="stack" style={{ gap: 6 }}>
                  <strong style={{ fontSize: 'var(--text-section)' }}>官网 → 产品全链路漏斗</strong>
                  <p className="muted" style={{ margin: 0, fontSize: 'var(--text-caption)' }}>
                    尚未上报漏斗指标。推送或录入会话、下载点击、注册与激活后自动绘制。
                  </p>
                </div>
              )}
            </div>
            <div className="ui-card">
              <HorizontalBarChart
                title="访问来源 Top 排行"
                unit="会话"
                items={(data?.trafficSources ?? []).slice(0, 8).map((row) => ({
                  label: row.source,
                  value: row.sessions,
                  hint: row.visitors ? `· ${row.visitors} 访客` : undefined,
                }))}
                emptyText="暂无来源明细，推送 trafficSources 数组后自动展示"
              />
            </div>
          </div>

          {customEntries.length > 0 && (
            <div className="ui-card stack" style={{ gap: 12 }}>
              <div className="row" style={{ gap: 8 }}>
                <Activity size={16} style={{ color: 'var(--brand-primary)' }} />
                <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>自定义业务指标</h2>
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(min(200px, 100%), 1fr))',
                  gap: 10,
                }}
              >
                {customEntries.map(([key, val]) => (
                  <div key={key} className="ui-card-subtle stack" style={{ gap: 4, minWidth: 0 }}>
                    <span className="muted mono" style={{ fontSize: 11.5, overflowWrap: 'anywhere' }}>{key}</span>
                    <strong style={{ fontSize: 20 }}>{val.toLocaleString('zh-CN')}</strong>
                  </div>
                ))}
              </div>
            </div>
          )}

          {(data?.utmCampaigns.length ?? 0) > 0 && (
            <div className="ui-card stack" style={{ gap: 12 }}>
              <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>UTM 推广活动归因</h2>
              <div className="studio-table-wrap">
                <table className="studio-table">
                  <thead>
                    <tr>
                      <th>活动 (utm_campaign)</th>
                      <th>来源 / 媒介</th>
                      <th>会话</th>
                      <th>点击</th>
                      <th>转化</th>
                    </tr>
                  </thead>
                  <tbody>
                    {utmPaging.pagedItems.map((uc, idx) => (
                      <tr key={`${uc.campaign}-${idx}`}>
                        <td><strong className="mono">{uc.campaign}</strong></td>
                        <td className="muted">{[uc.source, uc.medium].filter(Boolean).join(' / ') || '—'}</td>
                        <td>{uc.sessions}</td>
                        <td>{uc.clicks ?? 0}</td>
                        <td>{uc.conversions ?? 0}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <AppPagination
                  page={utmPaging.page}
                  pageSize={utmPaging.pageSize}
                  total={utmPaging.total}
                  onPageChange={utmPaging.setPage}
                  onPageSizeChange={utmPaging.setPageSize}
                />
              </div>
            </div>
          )}

          {(data?.trend.length ?? 0) > 0 && (
            <div className="ui-card stack" style={{ gap: 12 }}>
              <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>
                每日趋势明细（近 {days} 天）
              </h2>
              <div className="studio-table-wrap">
                <table className="studio-table">
                  <thead>
                    <tr>
                      <th>日期</th>
                      <th>访客</th>
                      <th>下载点击</th>
                      <th>新增注册</th>
                      <th>首次激活</th>
                      <th>DAU</th>
                      <th>7日激活率</th>
                      <th>数据来源</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trendPaging.pagedItems.map((row) => (
                      <tr key={row.id}>
                        <td className="mono">{row.snapshotDate}</td>
                        <td>{fmtNum(row.visitors)}</td>
                        <td>{fmtNum(row.downloadClicks)}</td>
                        <td>{fmtNum(row.newRegistrations)}</td>
                        <td>{fmtNum(row.firstActivated)}</td>
                        <td>{fmtNum(row.dau)}</td>
                        <td>{fmtPct(row.activationRate7d)}</td>
                        <td className="muted">{INGEST_SOURCE_LABELS[row.ingestSource] ?? row.ingestSource}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <AppPagination
                  page={trendPaging.page}
                  pageSize={trendPaging.pageSize}
                  total={trendPaging.total}
                  onPageChange={trendPaging.setPage}
                  onPageSizeChange={trendPaging.setPageSize}
                />
              </div>
            </div>
          )}

          <div className="stack" style={{ gap: 8 }}>
            <button
              type="button"
              className="doc-disclosure"
              aria-expanded={runsExpanded}
              onClick={() => setRunsExpanded((v) => !v)}
            >
              <span className="doc-disclosure-left">
                {runsExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                <span>最近同步与导入记录 ({data?.recentRuns.length ?? 0})</span>
              </span>
              <span className="muted" style={{ fontSize: 'var(--text-mini)', fontWeight: 400 }}>
                {runsExpanded ? '收起' : '展开查看'}
              </span>
            </button>
            {runsExpanded && (
              <div className="doc-disclosure-body">
                {(data?.recentRuns.length ?? 0) === 0 ? (
                  <p className="muted" style={{ margin: 0 }}>暂无同步记录。</p>
                ) : (
                  <div className="studio-table-wrap">
                    <table className="studio-table">
                      <thead>
                        <tr>
                          <th>时间</th>
                          <th>数据源</th>
                          <th>方式</th>
                          <th>状态</th>
                          <th>写入天数</th>
                        </tr>
                      </thead>
                      <tbody>
                        {runsPaging.pagedItems.map((run) => (
                          <tr key={run.id}>
                            <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                              {new Date(run.createdAt).toLocaleString('zh-CN')}
                            </td>
                            <td>{run.sourceName}</td>
                            <td className="muted">{INGEST_SOURCE_LABELS[run.triggerSource] ?? run.triggerSource}</td>
                            <td>
                              <span className={`ui-badge ${run.status === 'success' ? 'badge-active' : 'badge-danger'}`}>
                                {run.status === 'success' ? '成功' : '失败'}
                              </span>
                            </td>
                            <td>{run.snapshotsUpserted}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <AppPagination
                      page={runsPaging.page}
                      pageSize={runsPaging.pageSize}
                      total={runsPaging.total}
                      onPageChange={runsPaging.setPage}
                      onPageSizeChange={runsPaging.setPageSize}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}

      <ProductAnalyticsSourceDrawer
        open={drawerOpen}
        enterprise={enterprise}
        sources={sources}
        initialMode={drawerMode}
        initialSourceId={sourceId || null}
        onClose={() => setDrawerOpen(false)}
        onChanged={async (preferredId) => {
          if (preferredId && sourceId && sourceId !== preferredId) {
            setSourceId(preferredId);
            await loadDashboard(days, preferredId);
          } else {
            await loadDashboard(days, sourceId);
          }
        }}
      />
    </div>
  );
}
