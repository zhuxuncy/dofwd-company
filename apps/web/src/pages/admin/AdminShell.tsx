import {
  Activity,
  Building2,
  ChevronsUpDown,
  Cpu,
  FileClock,
  LayoutDashboard,
  LogOut,
  Menu,
  Palette,
  PanelLeft,
  ShieldCheck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useNavigate } from 'react-router';
import { apiRequest, type AdminInfo } from '../../api/client';

const THEMES = [
  { key: 'system', label: '跟随系统' },
  { key: 'light', label: '浅色' },
  { key: 'dark', label: '深色' },
] as const;

const ACCENTS = [
  { key: 'indigo', label: '靛紫', color: '#5340a8' },
  { key: 'blue', label: '海蓝', color: '#0071e3' },
  { key: 'emerald', label: '青碧', color: '#0f7b6b' },
  { key: 'amber', label: '琥珀', color: '#b45309' },
  { key: 'graphite', label: '石墨', color: '#52525b' },
] as const;

const NAV_ITEMS = [
  { to: '/admin', end: true, label: '总览', Icon: LayoutDashboard },
  { to: '/admin/enterprises', end: false, label: '企业管理', Icon: Building2 },
  { to: '/admin/users', end: false, label: '用户管理', Icon: Users },
  { to: '/admin/admins', end: false, label: '管理员与权限', Icon: ShieldCheck },
  { to: '/admin/models', end: false, label: '模型网关', Icon: Cpu },
  { to: '/admin/usage', end: false, label: '用量与费用', Icon: Wallet },
  { to: '/admin/system', end: false, label: '系统运行', Icon: Activity },
  { to: '/admin/audit', end: false, label: '全平台审计', Icon: FileClock },
] as const;

export function AdminShell({
  admin,
  headerTitle,
  children,
}: {
  admin: AdminInfo;
  headerTitle: string;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('dc-admin-sidebar-collapsed') === '1');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>(
    () => (localStorage.getItem('dc-admin-theme') as 'light' | 'dark' | 'system') || 'system',
  );
  const [accent, setAccent] = useState<string>(() => localStorage.getItem('dc-accent') || 'indigo');

  useEffect(() => {
    document.documentElement.dataset.personalTheme = theme;
    localStorage.setItem('dc-admin-theme', theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.personalAccent = accent;
    localStorage.setItem('dc-accent', accent);
  }, [accent]);

  useEffect(() => {
    localStorage.setItem('dc-admin-sidebar-collapsed', collapsed ? '1' : '0');
  }, [collapsed]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === '\\' || e.key.toLowerCase() === 'b')) {
        e.preventDefault();
        setCollapsed((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  async function logout() {
    await apiRequest('/api/admin/auth/logout', { method: 'POST' });
    navigate('/admin/login');
  }

  return (
    <div className={`app-shell ${collapsed ? 'sidebar-collapsed' : ''}`}>
      {mobileOpen && <div className="mobile-scrim" onClick={() => setMobileOpen(false)} />}

      <aside className={`shell-sidebar ${mobileOpen ? 'mobile-open' : ''}`} aria-label="管理后台导航">
        <div className="shell-brand-row">
          {collapsed ? (
            <div className="shell-brand-expand">
              <span className="shell-brand-expand-mark" aria-hidden="true">
                <span
                  className="shell-brand-mark"
                  style={{ background: 'var(--fg-primary)', color: 'var(--bg-surface)', boxShadow: 'none' }}
                >
                  AD
                </span>
              </span>
              <button
                type="button"
                className="shell-brand-expand-icon"
                title="展开侧栏 (⌘\ / ⌘B)"
                aria-label="展开侧栏"
                onClick={() => setCollapsed(false)}
              >
                <PanelLeft size={18} />
              </button>
            </div>
          ) : (
            <>
              <Link to="/admin" className="shell-brand-link" onClick={() => setMobileOpen(false)}>
                <span
                  className="shell-brand-mark"
                  style={{ background: 'var(--fg-primary)', color: 'var(--bg-surface)', boxShadow: 'none' }}
                >
                  AD
                </span>
                <span className="shell-brand-text">平台管理后台</span>
              </Link>
              <button
                type="button"
                className="ui-btn ui-btn-ghost ui-btn-icon"
                title="折叠侧栏 (⌘\ / ⌘B)"
                aria-label="折叠侧栏"
                onClick={() => setCollapsed(true)}
              >
                <PanelLeft size={17} />
              </button>
            </>
          )}
        </div>

        <nav className="shell-nav-scroll">
          {NAV_ITEMS.map(({ to, end, label, Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              title={label}
              className={({ isActive }) => `shell-nav-link ${isActive ? 'active' : ''}`}
              onClick={() => setMobileOpen(false)}
            >
              <Icon size={16} />
              <span className="shell-nav-label">{label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="shell-sidebar-footer">
          <button
            type="button"
            className="shell-user-pill"
            aria-label="打开管理员菜单"
            onClick={() => setSettingsOpen(true)}
          >
            <span
              className="shell-user-avatar"
              style={{ background: 'var(--fg-primary)', color: 'var(--bg-surface)' }}
            >
              {admin.displayName.slice(0, 1).toUpperCase()}
            </span>
            <span className="shell-user-meta" style={{ flex: 1, minWidth: 0 }}>
              <span
                style={{
                  display: 'block',
                  fontSize: 'var(--text-caption)',
                  fontWeight: 600,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {admin.displayName}
              </span>
              <span className="muted" style={{ display: 'block', fontSize: 11 }}>
                {admin.isOwner ? '平台负责人' : '普通管理员'}
              </span>
            </span>
            <ChevronsUpDown size={14} className="shell-user-meta muted" />
          </button>
        </div>
      </aside>

      <div className="shell-main">
        <header className="shell-bar">
          <div className="shell-bar-title">
            <button
              type="button"
              className="ui-btn ui-btn-ghost ui-btn-icon mobile-menu-btn"
              aria-label="打开导航"
              onClick={() => setMobileOpen(true)}
            >
              <Menu size={18} />
            </button>
            <span>{headerTitle}</span>
            <span className="ui-badge badge-muted">独立管理会话</span>
          </div>
          <div className="shell-bar-actions">
            <Link to="/app" className="ui-btn ui-btn-sm ui-btn-ghost">
              用户工作台
            </Link>
          </div>
        </header>

        <main className="shell-body">
          <div className="shell-container">{children}</div>
        </main>
      </div>

      {settingsOpen && (
        <div className="modal-backdrop" onClick={() => setSettingsOpen(false)} role="dialog" aria-modal="true" aria-label="管理员设置">
          <div className="modal-panel modal-sm" onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div className="row" style={{ gap: 8 }}>
                <Palette size={17} />
                <h2 style={{ margin: 0, fontSize: 'var(--text-reading)', fontWeight: 700 }}>管理端偏好与账号</h2>
              </div>
              <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" aria-label="关闭设置" onClick={() => setSettingsOpen(false)}>
                <X size={17} />
              </button>
            </div>

            <div className="ui-card-subtle row" style={{ justifyContent: 'space-between' }}>
              <div>
                <div style={{ fontWeight: 600 }}>{admin.displayName}</div>
                <div className="muted mono">{admin.username}</div>
              </div>
              <span className={`ui-badge ${admin.isOwner ? 'badge-brand' : 'badge-muted'}`}>
                {admin.isOwner ? '平台负责人' : '普通管理员'}
              </span>
            </div>

            <div className="stack" style={{ gap: 8 }}>
              <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 600 }}>界面外观</span>
              <div className="seg-tabs" style={{ alignSelf: 'flex-start' }}>
                {THEMES.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={`seg-tab ${theme === item.key ? 'active' : ''}`}
                    onClick={() => setTheme(item.key)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="stack" style={{ gap: 8 }}>
              <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 600 }}>强调色</span>
              <div className="row" style={{ gap: 8 }}>
                {ACCENTS.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className="ui-btn ui-btn-sm"
                    style={{ borderColor: accent === item.key ? item.color : undefined }}
                    onClick={() => setAccent(item.key)}
                  >
                    <span style={{ width: 10, height: 10, borderRadius: '50%', background: item.color }} />
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="row" style={{ justifyContent: 'space-between', paddingTop: 6, borderTop: '1px solid var(--border-subtle)' }}>
              <Link to="/app" className="ui-btn ui-btn-sm" onClick={() => setSettingsOpen(false)}>
                前往用户端
              </Link>
              <button type="button" className="ui-btn ui-btn-sm ui-btn-danger" onClick={() => void logout()}>
                <LogOut size={14} /> 退出管理端
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
