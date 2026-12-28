import {
  Check,
  ChevronDown,
  ChevronRight,
  Plus,
  RefreshCw,
  Share2,
  Upload,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  apiRequest,
  type ChannelContentItemRecord,
  type ChannelDashboardResponse,
  type CreatorChannelAccountRecord,
  type CreatorPlatform,
  type EnterpriseSummary,
  type PaginationMeta,
} from '../../../api/client';
import { CardGridSkeleton, RefreshingTableFrame } from '../../../components/AppLoading';
import { AppPagination, useClientPagination } from '../../../components/AppPagination';
import { AppSelect } from '../../../components/AppSelect';
import { ToolEmptyState, ToolToolbar } from '../../../components/ToolPageShell';
import { useToast } from '../../../components/ToastProvider';
import { hasPermission } from '../../../lib/permissions';
import { ChannelAccountDrawer, type AccountDrawerTab } from './ChannelAccountDrawer';
import {
  CHANNEL_SOURCE_LABELS,
  CREATOR_PLATFORM_CONFIG,
  PLATFORM_CONFIG_MAP,
  PlatformLogo,
  PlatformPill,
} from './PlatformLogos';
import { QuickConnectDrawer } from './QuickConnectDrawer';

export function CreatorChannelsPanel({
  enterprise,
  externalCreateTrigger = 0,
  onAccountCountChange,
}: {
  enterprise: EnterpriseSummary;
  externalCreateTrigger?: number;
  onAccountCountChange?: (count: number) => void;
}) {
  const { notify } = useToast();
  const canManage = hasPermission(enterprise, 'channels:manage');

  const [platformFilter, setPlatformFilter] = useState<CreatorPlatform | 'all'>('all');
  const [days, setDays] = useState<number>(30);
  const [accounts, setAccounts] = useState<CreatorChannelAccountRecord[]>([]);
  const [dashboard, setDashboard] = useState<ChannelDashboardResponse | null>(null);
  const [contentPage, setContentPage] = useState(1);
  const [contentPageSize, setContentPageSize] = useState(20);
  const [pagedContents, setPagedContents] = useState<ChannelContentItemRecord[]>([]);
  const [contentPagination, setContentPagination] = useState<PaginationMeta>({
    page: 1,
    pageSize: 20,
    total: 0,
    totalPages: 1,
  });
  const [contentsLoading, setContentsLoading] = useState(false);
  const [loading, setLoading] = useState(true);

  const [connectOpen, setConnectOpen] = useState(false);
  const [connectPlatform, setConnectPlatform] = useState<CreatorPlatform>('xiaohongshu');

  const [drawerAccount, setDrawerAccount] = useState<CreatorChannelAccountRecord | null>(null);
  const [drawerInitialTab, setDrawerInitialTab] = useState<AccountDrawerTab>('csv');
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [logsExpanded, setLogsExpanded] = useState(false);

  const seenTriggerRef = useRef(externalCreateTrigger);

  async function loadContents(
    nextPlatform = platformFilter,
    nextPage = contentPage,
    nextSize = contentPageSize,
  ) {
    setContentsLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(nextPage),
        pageSize: String(nextSize),
      });
      if (nextPlatform !== 'all') params.set('platform', nextPlatform);
      const res = await apiRequest<{
        contents: ChannelContentItemRecord[];
        pagination: PaginationMeta;
      }>(`/api/enterprises/${enterprise.id}/channels/contents?${params.toString()}`);
      setPagedContents(res.contents);
      setContentPagination(res.pagination);
    } finally {
      setContentsLoading(false);
    }
  }

  async function loadAll(
    nextPlatform = platformFilter,
    nextDays = days,
    nextPage = contentPage,
    nextSize = contentPageSize,
  ) {
    setLoading(true);
    try {
      const accParams = nextPlatform === 'all' ? '' : `?platform=${nextPlatform}`;
      const dashParams = new URLSearchParams({ days: String(nextDays) });
      if (nextPlatform !== 'all') dashParams.set('platform', nextPlatform);
      const [accRes, dashRes] = await Promise.all([
        apiRequest<{ accounts: CreatorChannelAccountRecord[] }>(
          `/api/enterprises/${enterprise.id}/channels/accounts${accParams}`,
        ),
        apiRequest<ChannelDashboardResponse>(
          `/api/enterprises/${enterprise.id}/channels/dashboard?${dashParams.toString()}`,
        ),
        loadContents(nextPlatform, nextPage, nextSize),
      ]);
      setAccounts(accRes.accounts);
      setDashboard(dashRes);

      if (nextPlatform === 'all') {
        onAccountCountChange?.(dashRes.totals.accountCount);
      }
      setDrawerAccount((current) => {
        if (!current) return null;
        return accRes.accounts.find((a) => a.id === current.id) ?? current;
      });
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载创作者渠道数据失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setContentPage(1);
    void loadAll(platformFilter, days, 1, contentPageSize);
  }, [enterprise.id, platformFilter, days]);

  useEffect(() => {
    void loadContents(platformFilter, contentPage, contentPageSize).catch(() => undefined);
  }, [contentPage, contentPageSize]);

  useEffect(() => {
    if (externalCreateTrigger !== seenTriggerRef.current) {
      seenTriggerRef.current = externalCreateTrigger;
      if (canManage) {
        setConnectPlatform(platformFilter === 'all' ? 'xiaohongshu' : platformFilter);
        setConnectOpen(true);
      }
    }
  }, [externalCreateTrigger, canManage, platformFilter]);

  function openQuickConnect(platform: CreatorPlatform) {
    setConnectPlatform(platform);
    setConnectOpen(true);
  }

  function openAccountDrawer(account: CreatorChannelAccountRecord, tab: AccountDrawerTab = 'csv') {
    setDrawerInitialTab(tab);
    setDrawerAccount(account);
  }

  async function handlePlatformCardClick(platform: CreatorPlatform, accountCount: number) {
    if (accountCount === 0 && canManage) {
      openQuickConnect(platform);
      return;
    }
    setPlatformFilter((prev) => (prev === platform ? 'all' : platform));
  }

  async function handleInlineSync(account: CreatorChannelAccountRecord) {
    setSyncingId(account.id);
    try {
      const res = await apiRequest<{ snapshotsUpserted: number; contentsUpserted: number }>(
        `/api/enterprises/${enterprise.id}/channels/accounts/${account.id}/sync`,
        { method: 'POST', body: '{}' },
      );
      notify(
        `同步完成：快照 ${res.snapshotsUpserted} 条，作品 ${res.contentsUpserted} 条`,
        'success',
      );
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '官方 API 同步失败', 'error');
      await loadAll();
    } finally {
      setSyncingId(null);
    }
  }

  const totals = dashboard?.totals;
  const platformSummaryMap = new Map(
    (dashboard?.platforms ?? []).map((p) => [p.platform, p]),
  );
  const totalConnectedAcrossAll =
    dashboard?.platforms.reduce((sum, p) => sum + p.accountCount, 0) ?? accounts.length;
  const contentItems = pagedContents;
  const syncRuns = dashboard?.syncRuns ?? [];
  const syncRunsPaging = useClientPagination(syncRuns, {
    initialPageSize: 10,
    resetKey: `${enterprise.id}:${platformFilter}`,
  });

  return (
    <div className="stack-lg">
      <div className="ch-platform-section">
        <ToolToolbar
          left={
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`ch-filter-chip ${platformFilter === 'all' ? 'active' : ''}`}
                onClick={() => setPlatformFilter('all')}
              >
                全部平台
              </button>
              {platformFilter !== 'all' ? (
                <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>
                  当前筛选：{PLATFORM_CONFIG_MAP[platformFilter].label}（再点卡片可返回全部）
                </span>
              ) : (
                <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>
                  点击未接入平台卡可 1 步接入，点击已接入平台卡按平台筛选
                </span>
              )}
            </div>
          }
          right={
            <AppSelect
              size="sm"
              aria-label="统计时间范围"
              value={String(days)}
              onChange={(v) => setDays(Number(v))}
              style={{ width: 'auto', minWidth: '6.5rem' }}
              options={[
                { value: '7', label: '近 7 天' },
                { value: '30', label: '近 30 天' },
                { value: '90', label: '近 90 天' },
              ]}
            />
          }
        />

        <div className="ch-platform-grid">
          {CREATOR_PLATFORM_CONFIG.map((cfg) => {
            const summary = platformSummaryMap.get(cfg.key);
            const accountCount = summary?.accountCount ?? 0;
            const isSelected = platformFilter === cfg.key;
            const isUnconnected = accountCount === 0;
            return (
              <button
                key={cfg.key}
                type="button"
                className={`ch-platform-card ${isSelected ? 'is-selected' : ''} ${isUnconnected ? 'is-unconnected' : ''}`}
                aria-pressed={isSelected}
                onClick={() => void handlePlatformCardClick(cfg.key, accountCount)}
              >
                <div className="ch-platform-card-top">
                  <div className="ch-platform-card-brand">
                    <PlatformLogo platform={cfg.key} size={30} />
                    <div className="ch-platform-card-titles">
                      <span className="ch-platform-name">{cfg.label}</span>
                      <span className="ch-platform-tag">{cfg.shortTag}</span>
                    </div>
                  </div>
                  {isSelected ? (
                    <span className="ch-card-badge is-active">
                      <Check size={11} /> 已筛
                    </span>
                  ) : accountCount > 0 ? (
                    <span className="ch-card-badge is-connected">{accountCount} 账号</span>
                  ) : canManage ? (
                    <span className="ch-card-badge is-add">
                      <Plus size={11} /> 接入
                    </span>
                  ) : null}
                </div>

                <div className="ch-platform-card-foot">
                  {accountCount > 0 ? (
                    <>
                      <span>粉丝 {(summary?.followers ?? 0).toLocaleString()}</span>
                      <span className="ch-dot">·</span>
                      <span>曝光 {(summary?.views ?? 0).toLocaleString()}</span>
                    </>
                  ) : (
                    <span>{canManage ? '点击快速接入' : '暂未接入'}</span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="metric-strip">
        <div className="metric-cell">
          <span className="metric-label">已接入账号</span>
          <span className="metric-value">{totals?.accountCount ?? 0}</span>
          <span className="metric-hint">
            {platformFilter === 'all' ? '覆盖 5 大创作者平台' : PLATFORM_CONFIG_MAP[platformFilter].label}
          </span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">最新总粉丝</span>
          <span className="metric-value">{(totals?.followers ?? 0).toLocaleString()}</span>
          <span className="metric-hint">按账号最新快照汇总</span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">累计曝光 / 阅读</span>
          <span className="metric-value">{(totals?.views ?? 0).toLocaleString()}</span>
          <span className="metric-hint">近 {days} 天统计窗口</span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">累计互动 / 导流点击</span>
          <span className="metric-value">{(totals?.interactions ?? 0).toLocaleString()}</span>
          <span className="metric-hint">导流点击 {(totals?.clicks ?? 0).toLocaleString()}</span>
        </div>
      </div>

      <div className="stack" style={{ gap: 10 }}>
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <h2 className="ch-section-title">
            已接入创作者账号 <span className="muted" style={{ fontWeight: 400 }}>({accounts.length})</span>
          </h2>
          {!canManage && (
            <span className="ui-badge badge-muted">只读视图（无渠道管理权限）</span>
          )}
        </div>

        {loading ? (
          <CardGridSkeleton count={3} columns={3} label="正在加载创作者账号…" />
        ) : accounts.length === 0 ? (
          <ToolEmptyState
            icon={<Share2 size={22} />}
            title={platformFilter === 'all' ? '尚未接入创作者账号' : `尚未接入${PLATFORM_CONFIG_MAP[platformFilter].label}账号`}
            description={
              canManage
                ? '点击上方任意平台卡片，填个账号名称即可开始记录；支持拖拽上传 CSV 表格、日常快捷录入与高级自动同步。'
                : '联系拥有「渠道账号与采集管理」权限的同事接入账号后，这里会自动展示汇总指标。'
            }
            action={
              canManage ? (
                <button
                  type="button"
                  className="ui-btn ui-btn-primary"
                  onClick={() => openQuickConnect(platformFilter === 'all' ? 'xiaohongshu' : platformFilter)}
                >
                  <Plus size={15} /> 接入创作者账号
                </button>
              ) : undefined
            }
          />
        ) : (
          <div className="tp-list">
            {accounts.map((acc) => {
              const meta = PLATFORM_CONFIG_MAP[acc.platform];
              return (
                <div
                  key={acc.id}
                  className="tp-row ch-account-row"
                  onClick={() => {
                    if (canManage) openAccountDrawer(acc, 'csv');
                  }}
                  style={{ cursor: canManage ? 'pointer' : 'default' }}
                >
                  <div className="ch-account-main">
                    <PlatformLogo platform={acc.platform} size={30} />
                    <div className="ch-account-info">
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        <strong className="ch-account-name">{acc.displayName}</strong>
                        <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>
                          {meta.label}
                          {acc.accountHandle ? ` · ${acc.accountHandle}` : ''}
                        </span>
                        {acc.ingestTrack === 'official_api' && (
                          <span className="ui-badge badge-active">API 直连</span>
                        )}
                        {acc.lastSyncStatus === 'failed' && (
                          <span className="ui-badge badge-danger">同步异常</span>
                        )}
                      </div>
                      <span className="muted ch-account-meta">
                        {acc.lastSyncAt
                          ? `最近更新 ${new Date(acc.lastSyncAt).toLocaleString('zh-CN', { hour12: false })}`
                          : '尚未录入数据，点击右侧上传表格或快捷录入'}
                        {acc.lastSyncError ? ` · ${acc.lastSyncError}` : ''}
                      </span>
                    </div>
                  </div>

                  {canManage && (
                    <div
                      className="ch-account-actions"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {acc.ingestTrack === 'official_api' && (
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-ghost"
                          disabled={syncingId === acc.id}
                          onClick={() => void handleInlineSync(acc)}
                        >
                          <RefreshCw size={13} /> {syncingId === acc.id ? '同步中…' : '立即同步'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm"
                        onClick={() => openAccountDrawer(acc, 'csv')}
                      >
                        <Upload size={13} /> 录入 / 同步
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {contentPagination.total > 0 || contentItems.length > 0 ? (
        <RefreshingTableFrame loading={contentsLoading}>
          <div className="ui-card stack" style={{ gap: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <h2 className="ch-section-title">
                采集作品表现 <span className="muted" style={{ fontWeight: 400 }}>({contentPagination.total})</span>
              </h2>
              <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>按曝光量倒序排列</span>
            </div>
            <div className="studio-table-wrap">
              <table className="studio-table">
                <thead>
                  <tr>
                    <th>平台</th>
                    <th>作品标题</th>
                    <th>账号</th>
                    <th>曝光</th>
                    <th>点赞</th>
                    <th>收藏</th>
                    <th>评论</th>
                    <th>分享</th>
                    <th>点击</th>
                    <th>来源</th>
                  </tr>
                </thead>
                <tbody>
                  {contentItems.map((item) => (
                    <tr key={item.id}>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <PlatformPill platform={item.platform} size={18} />
                      </td>
                      <td>
                        {item.contentUrl ? (
                          <a href={item.contentUrl} target="_blank" rel="noreferrer">
                            {item.title}
                          </a>
                        ) : (
                          item.title
                        )}
                      </td>
                      <td>{item.accountName}</td>
                      <td className="mono">{item.views.toLocaleString()}</td>
                      <td className="mono">{item.likes.toLocaleString()}</td>
                      <td className="mono">{item.bookmarks.toLocaleString()}</td>
                      <td className="mono">{item.comments.toLocaleString()}</td>
                      <td className="mono">{item.shares.toLocaleString()}</td>
                      <td className="mono">{item.clicks.toLocaleString()}</td>
                      <td>{CHANNEL_SOURCE_LABELS[item.source] ?? item.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <AppPagination
              page={contentPagination.page}
              pageSize={contentPagination.pageSize}
              total={contentPagination.total}
              disabled={contentsLoading}
              onPageChange={(nextPage) => setContentPage(nextPage)}
              onPageSizeChange={(nextSize) => {
                setContentPageSize(nextSize);
                setContentPage(1);
              }}
            />
          </div>
        </RefreshingTableFrame>
      ) : totalConnectedAcrossAll > 0 && accounts.length > 0 ? (
        <div className="ch-subtle-hint">
          <span>暂无作品明细。</span>
          {canManage && (
            <button
              type="button"
              className="ch-link-btn"
              onClick={() => openAccountDrawer(accounts[0]!, 'quick')}
            >
              立即快捷录入 1 篇作品
            </button>
          )}
        </div>
      ) : null}

      {(syncRuns.length > 0 || accounts.length > 0) && (
        <div className="stack" style={{ gap: 8 }}>
          <button
            type="button"
            className="doc-disclosure"
            onClick={() => setLogsExpanded((v) => !v)}
          >
            <span className="doc-disclosure-left">
              {logsExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              最近同步与导入记录 ({syncRuns.length})
            </span>
            <span className="muted" style={{ fontSize: 'var(--text-mini)', fontWeight: 400 }}>
              {logsExpanded ? '收起' : '展开查看'}
            </span>
          </button>

          {logsExpanded && (
            syncRuns.length === 0 ? (
              <div className="doc-disclosure-body">
                <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                  暂无同步或导入记录。
                </span>
              </div>
            ) : (
              <div className="ui-card" style={{ padding: 0, overflow: 'hidden' }}>
                <div className="studio-table-wrap">
                  <table className="studio-table">
                    <thead>
                      <tr>
                        <th>时间</th>
                        <th>平台</th>
                        <th>账号</th>
                        <th>方式</th>
                        <th>状态</th>
                        <th>快照</th>
                        <th>作品</th>
                        <th>备注</th>
                      </tr>
                    </thead>
                    <tbody>
                      {syncRunsPaging.pagedItems.map((run) => (
                        <tr key={run.id}>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            {new Date(run.createdAt).toLocaleString('zh-CN', { hour12: false })}
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <PlatformPill platform={run.platform} size={18} />
                          </td>
                          <td>{run.accountName}</td>
                          <td>{CHANNEL_SOURCE_LABELS[run.triggerSource] ?? run.triggerSource}</td>
                          <td>
                            <span className={`ui-badge ${run.status === 'success' ? 'badge-active' : 'badge-danger'}`}>
                              {run.status === 'success' ? '成功' : '失败'}
                            </span>
                          </td>
                          <td className="mono">{run.snapshotsUpserted}</td>
                          <td className="mono">{run.contentsUpserted}</td>
                          <td>{run.errorMessage ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div style={{ padding: '0 12px 10px' }}>
                  <AppPagination
                    page={syncRunsPaging.page}
                    pageSize={syncRunsPaging.pageSize}
                    total={syncRunsPaging.total}
                    onPageChange={syncRunsPaging.setPage}
                    onPageSizeChange={syncRunsPaging.setPageSize}
                  />
                </div>
              </div>
            )
          )}
        </div>
      )}

      <QuickConnectDrawer
        open={connectOpen}
        enterpriseId={enterprise.id}
        initialPlatform={connectPlatform}
        onClose={() => setConnectOpen(false)}
        onCreated={(created) => {
          setConnectOpen(false);
          setPlatformFilter('all');
          void loadAll('all', days).then(() => {
            openAccountDrawer(created, 'csv');
          });
        }}
      />

      <ChannelAccountDrawer
        account={drawerAccount}
        enterpriseId={enterprise.id}
        initialTab={drawerInitialTab}
        onClose={() => setDrawerAccount(null)}
        onChanged={async (updated) => {
          if (updated) setDrawerAccount(updated);
          await loadAll();
        }}
        onDeleted={async () => {
          setDrawerAccount(null);
          await loadAll();
        }}
      />
    </div>
  );
}
