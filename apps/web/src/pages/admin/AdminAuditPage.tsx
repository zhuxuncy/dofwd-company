import { RefreshCw, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest, type AuditLogRecord, type PaginationMeta } from '../../api/client';
import { RefreshingTableFrame, TableSkeleton } from '../../components/AppLoading';
import { AppPagination } from '../../components/AppPagination';

export function AdminAuditPage() {
  const [logs, setLogs] = useState<AuditLogRecord[]>([]);
  const [scope, setScope] = useState<'all' | 'platform' | 'enterprise'>('all');
  const [outcome, setOutcome] = useState<'all' | 'allowed' | 'denied' | 'failed'>('all');
  const [action, setAction] = useState('');
  const [appliedAction, setAppliedAction] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    pageSize: 20,
    total: 0,
    totalPages: 1,
  });
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [error, setError] = useState('');

  async function load(nextPage = page, nextSize = pageSize, nextAction = appliedAction) {
    setLoading(true);
    const params = new URLSearchParams({
      page: String(nextPage),
      pageSize: String(nextSize),
    });
    if (scope !== 'all') params.set('scope', scope);
    if (outcome !== 'all') params.set('outcome', outcome);
    if (nextAction.trim()) params.set('action', nextAction.trim());
    try {
      const res = await apiRequest<{ logs: AuditLogRecord[]; pagination?: PaginationMeta }>(
        `/api/admin/audit?${params.toString()}`,
      );
      setLogs(res.logs);
      setPagination(
        res.pagination ?? {
          page: nextPage,
          pageSize: nextSize,
          total: res.logs.length,
          totalPages: 1,
        },
      );
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取审计日志失败');
    } finally {
      setLoading(false);
      setLoadedOnce(true);
    }
  }

  useEffect(() => {
    void load(page, pageSize, appliedAction);
  }, [scope, outcome, page, pageSize, appliedAction]);

  return (
    <div className="stack-lg">
      <div className="co-hero-row">
        <div>
          <h1 className="co-hero-title">全平台不可变审计</h1>
          <p className="co-hero-sub">统一检索平台级运维操作与各企业控制面变更、拒绝拦截记录。</p>
        </div>
        <button type="button" className="ui-btn ui-btn-sm" disabled={loading} onClick={() => void load()}>
          <RefreshCw size={14} className={loading ? 'app-spin' : undefined} /> 刷新
        </button>
      </div>

      {error && <div className="alert-box alert-error">{error}</div>}

      <div className="row" style={{ justifyContent: 'space-between', gap: 12 }}>
        <div className="row" style={{ gap: 10 }}>
          <div className="filter-pills">
            {(['all', 'platform', 'enterprise'] as const).map((k) => (
              <button
                key={k}
                type="button"
                className={`filter-pill ${scope === k ? 'active' : ''}`}
                onClick={() => {
                  setScope(k);
                  setPage(1);
                }}
              >
                {k === 'all' ? '全部范围' : k === 'platform' ? '平台级' : '企业级'}
              </button>
            ))}
          </div>
          <div className="filter-pills">
            {(['all', 'allowed', 'denied', 'failed'] as const).map((k) => (
              <button
                key={k}
                type="button"
                className={`filter-pill ${outcome === k ? 'active' : ''}`}
                onClick={() => {
                  setOutcome(k);
                  setPage(1);
                }}
              >
                {k === 'all' ? '全部结果' : k === 'allowed' ? '允许' : k === 'denied' ? '拒绝' : '失败'}
              </button>
            ))}
          </div>
        </div>

        <form
          className="row-nowrap"
          style={{ minWidth: 'min(16rem, 100%)', flex: '0 1 20rem' }}
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setAppliedAction(action.trim());
          }}
        >
          <Search size={15} className="muted" />
          <input
            className="ui-input"
            placeholder="按动作关键词筛选（回车）…"
            value={action}
            onChange={(e) => setAction(e.target.value)}
          />
        </form>
      </div>

      {!loadedOnce && loading ? (
        <TableSkeleton rows={6} cols={7} label="正在加载全平台审计日志…" />
      ) : (
        <RefreshingTableFrame loading={loading}>
          <div className="ui-card ui-table-wrap" style={{ padding: '6px 12px' }}>
            <table className="ui-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>范围</th>
                  <th>执行者类型</th>
                  <th>动作</th>
                  <th>对象</th>
                  <th>结果</th>
                  <th>说明</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((log) => (
                  <tr key={log.id}>
                    <td className="muted">{new Date(log.createdAt).toLocaleString('zh-CN')}</td>
                    <td><span className="ui-badge badge-muted">{log.scope === 'platform' ? '平台' : '企业'}</span></td>
                    <td className="mono">{log.actorType}</td>
                    <td className="mono">{log.action}</td>
                    <td className="mono">{log.targetType}</td>
                    <td>
                      <span className={`ui-badge ${log.outcome === 'allowed' ? 'badge-active' : 'badge-danger'}`}>
                        {log.outcome === 'allowed' ? '允许' : log.outcome}
                      </span>
                    </td>
                    <td className="muted">{log.reason ?? '—'}</td>
                  </tr>
                ))}
                {logs.length === 0 && (
                  <tr><td colSpan={7} className="muted" style={{ textAlign: 'center', padding: 22 }}>暂无匹配的审计记录</td></tr>
                )}
              </tbody>
            </table>
            <AppPagination
              page={pagination.page}
              pageSize={pagination.pageSize}
              total={pagination.total}
              disabled={loading}
              onPageChange={(nextPage) => setPage(nextPage)}
              onPageSizeChange={(nextSize) => {
                setPageSize(nextSize);
                setPage(1);
              }}
            />
          </div>
        </RefreshingTableFrame>
      )}
    </div>
  );
}
