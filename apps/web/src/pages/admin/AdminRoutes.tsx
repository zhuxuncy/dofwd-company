import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router';
import { ApiError, apiRequest, subscribeAuthExpired, type AdminInfo } from '../../api/client';
import { AdminAdminsPage } from './AdminAdminsPage';
import { AdminAuditPage } from './AdminAuditPage';
import { AdminEnterprisesPage } from './AdminEnterprisesPage';
import { AdminModelsPage } from './AdminModelsPage';
import { AdminOverviewPage } from './AdminOverviewPage';
import { AdminShell } from './AdminShell';
import { AdminSystemPage } from './AdminSystemPage';
import { AdminUsagePage } from './AdminUsagePage';
import { AdminUsersPage } from './AdminUsersPage';

const TITLE_MAP: Record<string, string> = {
  '/admin': '总览',
  '/admin/enterprises': '企业管理',
  '/admin/users': '用户管理',
  '/admin/admins': '管理员与权限',
  '/admin/models': '模型网关',
  '/admin/usage': '用量与费用',
  '/admin/system': '系统运行',
  '/admin/audit': '全平台审计',
};

export function AdminRoutes() {
  const navigate = useNavigate();
  const { pathname, search, hash } = useLocation();
  const [admin, setAdmin] = useState<AdminInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const redirectingRef = useRef(false);
  const currentPathRef = useRef('/admin');
  currentPathRef.current = `${pathname}${search}${hash}`;

  const redirectToAdminLogin = useCallback(() => {
    if (redirectingRef.current) return;
    redirectingRef.current = true;
    navigate(`/admin/login?redirect=${encodeURIComponent(currentPathRef.current)}`, { replace: true });
  }, [navigate]);

  const verifySession = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    apiRequest<{ admin: AdminInfo }>('/api/admin/auth/me')
      .then((res) => setAdmin(res.admin))
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) {
          redirectToAdminLogin();
          return;
        }
        setLoadError(err instanceof Error ? err.message : '核验管理员会话失败，请稍后重试');
      })
      .finally(() => setLoading(false));
  }, [redirectToAdminLogin]);

  useEffect(() => {
    return subscribeAuthExpired('admin', () => {
      redirectToAdminLogin();
    });
  }, [redirectToAdminLogin]);

  useEffect(() => {
    verifySession();
  }, []);

  if (loading) {
    return (
      <div className="auth-page">
        <p className="muted">正在核验管理员会话…</p>
      </div>
    );
  }

  if (loadError && !admin) {
    return (
      <div className="auth-page">
        <div className="auth-card">
          <h1 style={{ margin: 0, fontSize: 'var(--text-title)', letterSpacing: '-0.02em' }}>
            暂时无法连接管理后台
          </h1>
          <div className="alert-box alert-error">{loadError}</div>
          <button type="button" className="ui-btn ui-btn-primary" onClick={verifySession}>
            重试
          </button>
          <div style={{ fontSize: 'var(--text-caption)' }}>
            <Link
              to={`/admin/login?redirect=${encodeURIComponent(currentPathRef.current)}`}
              className="muted"
              style={{ textDecoration: 'none' }}
            >
              返回管理员登录
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!admin) {
    return (
      <div className="auth-page">
        <p className="muted">正在跳转到管理员登录页…</p>
      </div>
    );
  }

  return (
    <AdminShell admin={admin} headerTitle={TITLE_MAP[pathname] ?? '平台管理后台'}>
      <Routes>
        <Route index element={<AdminOverviewPage />} />
        <Route path="enterprises" element={<AdminEnterprisesPage />} />
        <Route path="users" element={<AdminUsersPage />} />
        <Route path="admins" element={<AdminAdminsPage currentAdmin={admin} />} />
        <Route path="models" element={<AdminModelsPage />} />
        <Route path="usage" element={<AdminUsagePage />} />
        <Route path="system" element={<AdminSystemPage />} />
        <Route path="audit" element={<AdminAuditPage />} />
        <Route path="*" element={<Navigate to="/admin" replace />} />
      </Routes>
    </AdminShell>
  );
}
