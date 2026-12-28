import { useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router';
import { apiRequest, type AdminInfo } from '../../api/client';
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
  const { pathname } = useLocation();
  const [admin, setAdmin] = useState<AdminInfo | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest<{ admin: AdminInfo }>('/api/admin/auth/me')
      .then((res) => setAdmin(res.admin))
      .catch(() => navigate('/admin/login'))
      .finally(() => setLoading(false));
  }, []);

  if (loading || !admin) {
    return (
      <div className="auth-page">
        <p className="muted">正在核验管理员会话…</p>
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
