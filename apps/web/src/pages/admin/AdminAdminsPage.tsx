import { Plus, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest, type AdminInfo } from '../../api/client';
import { RefreshingTableFrame, TableSkeleton } from '../../components/AppLoading';
import { AppPagination, useClientPagination } from '../../components/AppPagination';
import { ConfirmModal } from '../../components/ConfirmModal';
import { useToast } from '../../components/ToastProvider';

interface AdminRow {
  id: string;
  username: string;
  displayName: string;
  isOwner: boolean;
  status: 'active' | 'disabled';
  createdAt: string;
}

export function AdminAdminsPage({ currentAdmin }: { currentAdmin: AdminInfo }) {
  const { notify } = useToast();
  const [rows, setRows] = useState<AdminRow[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [target, setTarget] = useState<{ id: string; username: string; nextStatus: 'active' | 'disabled' } | null>(null);
  const [form, setForm] = useState({ username: '', displayName: '', password: '', isOwner: false });
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [error, setError] = useState('');
  const paging = useClientPagination(rows, { initialPageSize: 10 });

  async function load() {
    setLoading(true);
    try {
      const res = await apiRequest<{ admins: AdminRow[] }>('/api/admin/admins');
      setRows(res.admins);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取管理员列表失败');
    } finally {
      setLoading(false);
      setLoadedOnce(true);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function submitCreate(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiRequest('/api/admin/admins', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      setCreateOpen(false);
      setForm({ username: '', displayName: '', password: '', isOwner: false });
      notify('已新增管理员账号', 'success');
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : '新增管理员失败', 'error');
    }
  }

  return (
    <div className="stack-lg">
      <div className="co-hero-row">
        <div>
          <h1 className="co-hero-title">管理员与权限</h1>
          <p className="co-hero-sub">
            独立于企业用户体系的管理账号。仅「平台负责人」可新增或启停管理员，且禁止禁用当前登录本人。
          </p>
        </div>
        <div className="row">
          <button type="button" className="ui-btn ui-btn-sm" disabled={loading} onClick={() => void load()}>
            <RefreshCw size={14} className={loading ? 'app-spin' : undefined} /> 刷新
          </button>
          {currentAdmin.isOwner && (
            <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" onClick={() => setCreateOpen(true)}>
              <Plus size={14} /> 新增管理员
            </button>
          )}
        </div>
      </div>

      {error && <div className="alert-box alert-error">{error}</div>}

      {!loadedOnce && loading ? (
        <TableSkeleton rows={4} cols={6} label="正在加载管理员列表…" />
      ) : (
        <RefreshingTableFrame loading={loading}>
          <div className="ui-card ui-table-wrap" style={{ padding: '6px 12px' }}>
            <table className="ui-table">
              <thead>
                <tr>
                  <th>账号</th>
                  <th>显示名称</th>
                  <th>角色</th>
                  <th>状态</th>
                  <th>创建时间</th>
                  <th style={{ textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {paging.pagedItems.map((a) => {
                  const isSelf = a.id === currentAdmin.id;
                  return (
                    <tr key={a.id}>
                      <td className="mono" style={{ fontWeight: 600 }}>
                        {a.username} {isSelf && <span className="ui-badge badge-muted">本人</span>}
                      </td>
                      <td>{a.displayName}</td>
                      <td>
                        <span className={`ui-badge ${a.isOwner ? 'badge-brand' : 'badge-muted'}`}>
                          {a.isOwner ? '平台负责人' : '普通管理员'}
                        </span>
                      </td>
                      <td>
                        <span className={`ui-badge ${a.status === 'active' ? 'badge-active' : 'badge-danger'}`}>
                          {a.status === 'active' ? '启用' : '已禁用'}
                        </span>
                      </td>
                      <td className="muted">{new Date(a.createdAt).toLocaleString('zh-CN')}</td>
                      <td style={{ textAlign: 'right' }}>
                        {currentAdmin.isOwner && !isSelf ? (
                          <button
                            type="button"
                            className={`ui-btn ui-btn-sm ${a.status === 'active' ? 'ui-btn-danger' : 'ui-btn-primary'}`}
                            onClick={() =>
                              setTarget({
                                id: a.id,
                                username: a.username,
                                nextStatus: a.status === 'active' ? 'disabled' : 'active',
                              })
                            }
                          >
                            {a.status === 'active' ? '禁用' : '恢复'}
                          </button>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <AppPagination
              page={paging.page}
              pageSize={paging.pageSize}
              total={paging.total}
              disabled={loading}
              onPageChange={paging.setPage}
              onPageSizeChange={paging.setPageSize}
            />
          </div>
        </RefreshingTableFrame>
      )}

      {createOpen && (
        <div className="modal-backdrop" onClick={() => setCreateOpen(false)} role="dialog" aria-modal="true">
          <form className="modal-panel modal-sm" onSubmit={submitCreate} onClick={(e) => e.stopPropagation()}>
            <h2 style={{ margin: 0, fontSize: 'var(--text-title)' }}>新增平台管理员</h2>
            <label className="ui-label">
              管理员用户名
              <input
                className="ui-input mono"
                required
                placeholder="ops-admin"
                value={form.username}
                onChange={(e) => setForm({ ...form, username: e.target.value })}
              />
            </label>
            <label className="ui-label">
              显示名称
              <input
                className="ui-input"
                required
                placeholder="运维管理员"
                value={form.displayName}
                onChange={(e) => setForm({ ...form, displayName: e.target.value })}
              />
            </label>
            <label className="ui-label">
              初始密码（至少 8 位）
              <input
                className="ui-input"
                type="password"
                required
                minLength={8}
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
              />
            </label>
            <label className="row" style={{ gap: 8, cursor: 'pointer', fontSize: 'var(--text-support)' }}>
              <input
                type="checkbox"
                checked={form.isOwner}
                onChange={(e) => setForm({ ...form, isOwner: e.target.checked })}
              />
              <span>授予「平台负责人」权限（可管理其他管理员账号）</span>
            </label>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="ui-btn ui-btn-sm" onClick={() => setCreateOpen(false)}>取消</button>
              <button type="submit" className="ui-btn ui-btn-primary ui-btn-sm">确认创建</button>
            </div>
          </form>
        </div>
      )}

      <ConfirmModal
        open={Boolean(target)}
        title={target?.nextStatus === 'disabled' ? '禁用管理员账号' : '恢复管理员账号'}
        description={`确定将管理员「${target?.username ?? ''}」置为${target?.nextStatus === 'disabled' ? '禁用' : '启用'}状态吗？`}
        defaultReason={target?.nextStatus === 'disabled' ? '权限回收禁用' : '重新启用管理员'}
        confirmText={target?.nextStatus === 'disabled' ? '确认禁用' : '确认恢复'}
        danger={target?.nextStatus === 'disabled'}
        onClose={() => setTarget(null)}
        onConfirm={async (reason) => {
          if (!target) return;
          await apiRequest(`/api/admin/admins/${target.id}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status: target.nextStatus, reason }),
          });
          notify('管理员状态已更新', 'success');
          await load();
        }}
      />
    </div>
  );
}
