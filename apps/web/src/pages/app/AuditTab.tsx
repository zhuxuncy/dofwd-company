import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  apiRequest,
  type AuditLogRecord,
  type EnterpriseSummary,
  type PaginationMeta,
} from '../../api/client';
import { RefreshingTableFrame, TableSkeleton } from '../../components/AppLoading';
import { AppPagination } from '../../components/AppPagination';
import { ToolToolbar } from '../../components/ToolPageShell';

export function AuditTab({ enterprise }: { enterprise: EnterpriseSummary }) {
  const [logs, setLogs] = useState<AuditLogRecord[]>([]);
  const [outcomeFilter, setOutcomeFilter] = useState<'all' | 'allowed' | 'denied'>('all');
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

  async function load(nextPage = page, nextSize = pageSize) {
    setLoading(true);
    try {
      const res = await apiRequest<{ logs: AuditLogRecord[]; pagination?: PaginationMeta }>(
        `/api/enterprises/${enterprise.id}/audit?page=${nextPage}&pageSize=${nextSize}`,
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
      setError(err instanceof Error ? err.message : '读取审计失败');
    } finally {
      setLoading(false);
      setLoadedOnce(true);
    }
  }

  useEffect(() => {
    setPage(1);
    void load(1, pageSize);
  }, [enterprise.id]);

  useEffect(() => {
    void load(page, pageSize);
  }, [page, pageSize]);

  const counts = {
    all: logs.length,
    allowed: logs.filter((l) => l.outcome === 'allowed').length,
    denied: logs.filter((l) => l.outcome !== 'allowed').length,
  };
  const visible =
    outcomeFilter === 'all'
      ? logs
      : outcomeFilter === 'allowed'
        ? logs.filter((l) => l.outcome === 'allowed')
        : logs.filter((l) => l.outcome !== 'allowed');

  return (
    <div className="stack">
      <ToolToolbar
        left={
          <div className="ch-filter-row" role="tablist" aria-label="审计结果筛选">
            {([
              { key: 'all', label: '全部', count: counts.all },
              { key: 'allowed', label: '已允许', count: counts.allowed },
              { key: 'denied', label: '已拒绝', count: counts.denied },
            ] as const).map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={outcomeFilter === item.key}
                className={`ch-filter-chip ${outcomeFilter === item.key ? 'active' : ''}`}
                onClick={() => setOutcomeFilter(item.key)}
              >
                <span>{item.label}</span>
                <span className="ch-filter-count">{item.count}</span>
              </button>
            ))}
          </div>
        }
        right={
          <button type="button" className="ui-btn ui-btn-sm" disabled={loading} onClick={() => void load()}>
            <RefreshCw size={14} className={loading ? 'app-spin' : undefined} /> 刷新
          </button>
        }
      />

      {error && <div className="alert-box alert-error">{error}</div>}

      {!loadedOnce && loading ? (
        <TableSkeleton rows={6} cols={5} label="正在加载审计日志…" />
      ) : (
        <RefreshingTableFrame loading={loading}>
          <div className="ui-card ui-table-wrap" style={{ padding: '6px 12px' }}>
            <table className="ui-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>动作</th>
                  <th>对象</th>
                  <th>结果</th>
                  <th>原因 / 备注</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((log) => (
                  <tr key={log.id}>
                    <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                      {new Date(log.createdAt).toLocaleString('zh-CN')}
                    </td>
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
                {visible.length === 0 && (
                  <tr>
                    <td colSpan={5} className="muted" style={{ textAlign: 'center', padding: 20 }}>
                      暂无匹配审计记录
                    </td>
                  </tr>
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
