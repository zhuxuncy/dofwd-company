import { RefreshCw, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  apiRequest,
  type DutyCoverageItem,
  type PaginationMeta,
  type ProjectRecord,
  type StopRecord,
} from '../../api/client';
import { RefreshingTableFrame, TableSkeleton } from '../../components/AppLoading';
import { AppPagination } from '../../components/AppPagination';
import { ConfirmModal } from '../../components/ConfirmModal';
import { DetailDrawer } from '../../components/DetailDrawer';
import { useToast } from '../../components/ToastProvider';
import { TEMPLATE_INFO } from '../../lib/roleCatalog';

interface AdminEnterpriseRow {
  id: string;
  name: string;
  slug: string;
  template: string;
  status: 'active' | 'suspended';
  createdAt: string;
  memberCount: number;
  projectCount: number;
  controlRevision: number;
  activeLeadCount: number;
  activeStopCount: number;
}

interface AdminEnterpriseDetail {
  enterprise: { id: string; name: string; slug: string; template: string; status: 'active' | 'suspended'; createdAt: string };
  members: Array<{ userId: string; email: string; displayName: string; role: string; userStatus: string }>;
  controlRevision: number;
  projects: ProjectRecord[];
  activeStops: StopRecord[];
  dutyCoverage: DutyCoverageItem[];
  actorCount: number;
}

export function AdminEnterprisesPage() {
  const { notify } = useToast();
  const [rows, setRows] = useState<AdminEnterpriseRow[]>([]);
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'suspended'>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    pageSize: 20,
    total: 0,
    totalPages: 1,
  });
  const [detail, setDetail] = useState<AdminEnterpriseDetail | null>(null);
  const [toggleTarget, setToggleTarget] = useState<{ id: string; name: string; nextStatus: 'active' | 'suspended' } | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [error, setError] = useState('');

  async function load(nextPage = page, nextSize = pageSize, nextSearch = appliedSearch, nextStatus = statusFilter) {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(nextPage),
        pageSize: String(nextSize),
      });
      if (nextStatus !== 'all') params.set('status', nextStatus);
      if (nextSearch.trim()) params.set('q', nextSearch.trim());
      const res = await apiRequest<{ enterprises: AdminEnterpriseRow[]; pagination?: PaginationMeta }>(
        `/api/admin/enterprises?${params.toString()}`,
      );
      setRows(res.enterprises);
      setPagination(
        res.pagination ?? {
          page: nextPage,
          pageSize: nextSize,
          total: res.enterprises.length,
          totalPages: 1,
        },
      );
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取企业列表失败');
    } finally {
      setLoading(false);
      setLoadedOnce(true);
    }
  }

  useEffect(() => {
    void load(page, pageSize, appliedSearch, statusFilter);
  }, [page, pageSize, appliedSearch, statusFilter]);

  async function openDetail(id: string) {
    try {
      const res = await apiRequest<AdminEnterpriseDetail>(`/api/admin/enterprises/${id}`);
      setDetail(res);
    } catch (err) {
      notify(err instanceof Error ? err.message : '读取企业详情失败', 'error');
    }
  }

  const visible = rows;

  return (
    <div className="stack-lg">
      <div className="co-hero-row">
        <div>
          <h1 className="co-hero-title">企业管理</h1>
          <p className="co-hero-sub">查看全平台企业控制版本、主责覆盖与停派情况；暂停企业后成员访问立即被拦截。</p>
        </div>
        <button type="button" className="ui-btn ui-btn-sm" disabled={loading} onClick={() => void load()}>
          <RefreshCw size={14} className={loading ? 'app-spin' : undefined} /> 刷新
        </button>
      </div>

      {error && <div className="alert-box alert-error">{error}</div>}

      <div className="row" style={{ justifyContent: 'space-between', gap: 12 }}>
        <div className="filter-pills">
          {(['all', 'active', 'suspended'] as const).map((key) => (
            <button
              key={key}
              type="button"
              className={`filter-pill ${statusFilter === key ? 'active' : ''}`}
              onClick={() => {
                setStatusFilter(key);
                setPage(1);
              }}
            >
              {key === 'all' ? `全部 (${pagination.total})` : key === 'active' ? '正常运行' : '已暂停'}
            </button>
          ))}
        </div>

        <form
          className="row-nowrap"
          style={{ minWidth: 'min(16rem, 100%)', flex: '0 1 20rem' }}
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setAppliedSearch(search.trim());
          }}
        >
          <Search size={15} className="muted" />
          <input
            className="ui-input"
            placeholder="搜索企业名称或标识（回车）…"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              if (!e.target.value.trim() && appliedSearch) {
                setPage(1);
                setAppliedSearch('');
              }
            }}
          />
        </form>
      </div>

      {!loadedOnce && loading ? (
        <TableSkeleton rows={6} cols={8} label="正在加载企业列表…" />
      ) : (
        <RefreshingTableFrame loading={loading}>
          <div className="ui-card ui-table-wrap" style={{ padding: '6px 12px' }}>
            <table className="ui-table">
              <thead>
                <tr>
                  <th>企业名称</th>
                  <th>模板</th>
                  <th>成员 / 项目</th>
                  <th>控制版本</th>
                  <th>生效主责</th>
                  <th>活跃停派</th>
                  <th>状态</th>
                  <th style={{ textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((ent) => {
                  const info = TEMPLATE_INFO[ent.template];
                  return (
                    <tr key={ent.id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{ent.name}</div>
                        <div className="muted mono">{ent.slug}</div>
                      </td>
                      <td><span className="ui-badge badge-muted">{info?.title ?? ent.template}</span></td>
                      <td>{ent.memberCount} 人 / {ent.projectCount} 项</td>
                      <td className="mono">Rev #{ent.controlRevision}</td>
                      <td>{ent.activeLeadCount}</td>
                      <td>
                        {ent.activeStopCount > 0 ? (
                          <span className="ui-badge badge-danger">{ent.activeStopCount} 条</span>
                        ) : (
                          <span className="muted">0</span>
                        )}
                      </td>
                      <td>
                        <span className={`ui-badge ${ent.status === 'active' ? 'badge-active' : 'badge-danger'}`}>
                          {ent.status === 'active' ? '正常' : '已暂停'}
                        </span>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                          <button type="button" className="ui-btn ui-btn-sm" onClick={() => void openDetail(ent.id)}>
                            详情
                          </button>
                          <button
                            type="button"
                            className={`ui-btn ui-btn-sm ${ent.status === 'active' ? 'ui-btn-danger' : 'ui-btn-primary'}`}
                            onClick={() =>
                              setToggleTarget({
                                id: ent.id,
                                name: ent.name,
                                nextStatus: ent.status === 'active' ? 'suspended' : 'active',
                              })
                            }
                          >
                            {ent.status === 'active' ? '暂停' : '恢复'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {visible.length === 0 && (
                  <tr><td colSpan={8} className="muted" style={{ textAlign: 'center', padding: 22 }}>没有符合条件的企业</td></tr>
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

      <DetailDrawer
        open={Boolean(detail)}
        title={detail?.enterprise.name ?? ''}
        subtitle={detail ? `${detail.enterprise.slug} · Rev #${detail.controlRevision} · 主体 ${detail.actorCount}` : ''}
        onClose={() => setDetail(null)}
      >
        {detail && (
          <>
            <div className="ui-card-subtle stack" style={{ gap: 8 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <strong>企业成员（{detail.members.length}）</strong>
                <span className={`ui-badge ${detail.enterprise.status === 'active' ? 'badge-active' : 'badge-danger'}`}>
                  {detail.enterprise.status === 'active' ? '正常运行' : '已暂停'}
                </span>
              </div>
              {detail.members.map((m) => (
                <div key={m.userId} className="row" style={{ justifyContent: 'space-between', fontSize: 'var(--text-caption)' }}>
                  <span>
                    <strong>{m.displayName}</strong> <span className="muted">({m.email})</span>
                  </span>
                  <span className="ui-badge badge-muted">{m.role}</span>
                </div>
              ))}
            </div>

            {detail.activeStops.length > 0 && (
              <div className="alert-box alert-error stack" style={{ gap: 4 }}>
                <strong>生效中的紧急控制限制（{detail.activeStops.length}）</strong>
                {detail.activeStops.map((s) => (
                  <div key={s.id}>• {s.mode === 'takeover' ? '人工接管' : '停派'}（{s.projectScope}）：{s.reason}</div>
                ))}
              </div>
            )}

            <div className="stack" style={{ gap: 8 }}>
              <strong style={{ fontSize: 'var(--text-support)' }}>推广项目（{detail.projects.length}）</strong>
              {detail.projects.map((p) => (
                <div key={p.id} className="ui-card-subtle row" style={{ justifyContent: 'space-between' }}>
                  <span>{p.name}</span>
                  <span className="mono muted">{p.code}</span>
                </div>
              ))}
              {detail.projects.length === 0 && <span className="muted">暂无项目</span>}
            </div>
          </>
        )}
      </DetailDrawer>

      <ConfirmModal
        open={Boolean(toggleTarget)}
        title={toggleTarget?.nextStatus === 'suspended' ? '暂停企业空间' : '恢复企业空间'}
        description={
          toggleTarget?.nextStatus === 'suspended'
            ? `暂停「${toggleTarget.name}」后，所有成员将立即无法访问该企业接口（返回 403），恢复后可继续使用。`
            : `确定恢复「${toggleTarget?.name ?? ''}」的正常访问吗？`
        }
        defaultReason={toggleTarget?.nextStatus === 'suspended' ? '平台运维核查暂缓' : '核查通过恢复'}
        confirmText={toggleTarget?.nextStatus === 'suspended' ? '确认暂停' : '确认恢复'}
        danger={toggleTarget?.nextStatus === 'suspended'}
        onClose={() => setToggleTarget(null)}
        onConfirm={async (reason) => {
          if (!toggleTarget) return;
          await apiRequest(`/api/admin/enterprises/${toggleTarget.id}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status: toggleTarget.nextStatus, reason }),
          });
          notify(toggleTarget.nextStatus === 'suspended' ? '企业已暂停' : '企业已恢复', 'success');
          await load();
          if (detail?.enterprise.id === toggleTarget.id) {
            await openDetail(toggleTarget.id);
          }
        }}
      />
    </div>
  );
}
