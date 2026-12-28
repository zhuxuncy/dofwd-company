import { Plus, RefreshCw, Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest, type PaginationMeta } from '../../api/client';
import { RefreshingTableFrame, TableSkeleton } from '../../components/AppLoading';
import { AppPagination } from '../../components/AppPagination';
import { ConfirmModal } from '../../components/ConfirmModal';
import { useToast } from '../../components/ToastProvider';

interface AdminUserRow {
  id: string;
  email: string;
  displayName: string;
  status: 'active' | 'disabled';
  createdAt: string;
  enterpriseCount: number;
}

export function AdminUsersPage() {
  const { notify } = useToast();
  const [rows, setRows] = useState<AdminUserRow[]>([]);
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'disabled'>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    pageSize: 20,
    total: 0,
    totalPages: 1,
  });
  const [target, setTarget] = useState<{ id: string; name: string; nextStatus: 'active' | 'disabled' } | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [error, setError] = useState('');

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      await apiRequest('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          displayName: newName.trim(),
          email: newEmail.trim(),
          password: newPassword,
        }),
      });
      notify('内部账号已创建', 'success');
      setCreateOpen(false);
      setNewName('');
      setNewEmail('');
      setNewPassword('');
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : '创建内部账号失败', 'error');
    } finally {
      setCreating(false);
    }
  }

  async function load(nextPage = page, nextSize = pageSize, nextSearch = appliedSearch, nextStatus = statusFilter) {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(nextPage),
        pageSize: String(nextSize),
      });
      if (nextStatus !== 'all') params.set('status', nextStatus);
      if (nextSearch.trim()) params.set('q', nextSearch.trim());
      const res = await apiRequest<{ users: AdminUserRow[]; pagination?: PaginationMeta }>(
        `/api/admin/users?${params.toString()}`,
      );
      setRows(res.users);
      setPagination(
        res.pagination ?? {
          page: nextPage,
          pageSize: nextSize,
          total: res.users.length,
          totalPages: 1,
        },
      );
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取用户列表失败');
    } finally {
      setLoading(false);
      setLoadedOnce(true);
    }
  }

  useEffect(() => {
    void load(page, pageSize, appliedSearch, statusFilter);
  }, [page, pageSize, appliedSearch, statusFilter]);

  const visible = rows;

  return (
    <div className="stack-lg">
      <div className="co-hero-row">
        <div>
          <h1 className="co-hero-title">用户管理</h1>
          <p className="co-hero-sub">管理平台注册账号；禁用后该用户既有会话将立即失效并拒绝所有请求。</p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="ui-btn ui-btn-sm ui-btn-primary" onClick={() => setCreateOpen(true)}>
            <Plus size={14} /> 新建内部账号
          </button>
          <button type="button" className="ui-btn ui-btn-sm" disabled={loading} onClick={() => void load()}>
            <RefreshCw size={14} className={loading ? 'app-spin' : undefined} /> 刷新
          </button>
        </div>
      </div>

      {error && <div className="alert-box alert-error">{error}</div>}

      <div className="row" style={{ justifyContent: 'space-between', gap: 12 }}>
        <div className="filter-pills">
          {(['all', 'active', 'disabled'] as const).map((key) => (
            <button
              key={key}
              type="button"
              className={`filter-pill ${statusFilter === key ? 'active' : ''}`}
              onClick={() => {
                setStatusFilter(key);
                setPage(1);
              }}
            >
              {key === 'all' ? `全部 (${pagination.total})` : key === 'active' ? '正常' : '已禁用'}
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
            placeholder="搜索邮箱或名称（回车）…"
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
        <TableSkeleton rows={6} cols={6} label="正在加载用户列表…" />
      ) : (
        <RefreshingTableFrame loading={loading}>
          <div className="ui-card ui-table-wrap" style={{ padding: '6px 12px' }}>
            <table className="ui-table">
              <thead>
                <tr>
                  <th>显示名称</th>
                  <th>邮箱</th>
                  <th>所属企业</th>
                  <th>状态</th>
                  <th>注册时间</th>
                  <th style={{ textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((u) => (
                  <tr key={u.id}>
                    <td style={{ fontWeight: 600 }}>{u.displayName}</td>
                    <td className="mono">{u.email}</td>
                    <td>{u.enterpriseCount}</td>
                    <td>
                      <span className={`ui-badge ${u.status === 'active' ? 'badge-active' : 'badge-danger'}`}>
                        {u.status === 'active' ? '正常' : '已禁用'}
                      </span>
                    </td>
                    <td className="muted">{new Date(u.createdAt).toLocaleString('zh-CN')}</td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        className={`ui-btn ui-btn-sm ${u.status === 'active' ? 'ui-btn-danger' : 'ui-btn-primary'}`}
                        onClick={() =>
                          setTarget({
                            id: u.id,
                            name: u.displayName,
                            nextStatus: u.status === 'active' ? 'disabled' : 'active',
                          })
                        }
                      >
                        {u.status === 'active' ? '禁用账号' : '恢复账号'}
                      </button>
                    </td>
                  </tr>
                ))}
                {visible.length === 0 && (
                  <tr><td colSpan={6} className="muted" style={{ textAlign: 'center', padding: 22 }}>没有符合条件的用户</td></tr>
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

      {createOpen && (
        <div className="modal-backdrop" onClick={() => setCreateOpen(false)} role="dialog" aria-modal="true" aria-label="新建内部账号">
          <form className="modal-panel modal-sm" onSubmit={handleCreateUser} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h2 style={{ margin: 0, fontSize: 'var(--text-reading)' }}>新建内部账号</h2>
              <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" aria-label="关闭" onClick={() => setCreateOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <label className="ui-label">
              显示名称
              <input className="ui-input" required placeholder="例如：小李" value={newName} onChange={(e) => setNewName(e.target.value)} />
            </label>
            <label className="ui-label">
              邮箱
              <input className="ui-input" type="email" required placeholder="colleague@company.com" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} />
            </label>
            <label className="ui-label">
              初始密码（至少 8 位）
              <input className="ui-input" type="password" required minLength={8} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
            </label>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => setCreateOpen(false)}>取消</button>
              <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary" disabled={creating}>
                {creating ? '创建中…' : '确认创建'}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmModal
        open={Boolean(target)}
        title={target?.nextStatus === 'disabled' ? '禁用用户账号' : '恢复用户账号'}
        description={
          target?.nextStatus === 'disabled'
            ? `禁用「${target.name}」后，该用户的当前登录会话会立即失效（401）。`
            : `确定恢复「${target?.name ?? ''}」的登录权限吗？`
        }
        defaultReason={target?.nextStatus === 'disabled' ? '账号异常核查禁用' : '核查通过恢复'}
        confirmText={target?.nextStatus === 'disabled' ? '确认禁用' : '确认恢复'}
        danger={target?.nextStatus === 'disabled'}
        onClose={() => setTarget(null)}
        onConfirm={async (reason) => {
          if (!target) return;
          await apiRequest(`/api/admin/users/${target.id}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status: target.nextStatus, reason }),
          });
          notify(target.nextStatus === 'disabled' ? '用户已禁用' : '用户已恢复', 'success');
          await load();
        }}
      />
    </div>
  );
}
