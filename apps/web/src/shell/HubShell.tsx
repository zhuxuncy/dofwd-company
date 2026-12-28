import { ArrowLeft, Search } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { apiRequest, type EnterpriseSummary, type UserInfo } from '../api/client';
import { PlatformLogo } from '../components/BrandMarks';
import { CommandPalette } from './CommandPalette';
import { SettingsModal, type SettingsTab } from './SettingsModal';

export function HubShell({
  user,
  enterprises,
  backTo,
  backLabel = '返回全部 AI 公司',
  children,
}: {
  user: UserInfo;
  enterprises: EnterpriseSummary[];
  backTo?: string;
  backLabel?: string;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('appearance');

  function openSettings(tab: SettingsTab = 'appearance') {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>(
    () => (localStorage.getItem('dc-theme') as 'light' | 'dark' | 'system') || 'system',
  );
  const [accent, setAccent] = useState<string>(() => localStorage.getItem('dc-accent') || 'indigo');

  useEffect(() => {
    document.documentElement.dataset.personalTheme = theme;
    localStorage.setItem('dc-theme', theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.personalAccent = accent;
    localStorage.setItem('dc-accent', accent);
  }, [accent]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  async function logout() {
    await apiRequest('/api/auth/logout', { method: 'POST' });
    navigate('/login');
  }

  return (
    <div className="hub-shell">
      <header className="hub-bar">
        <div className="row-nowrap" style={{ gap: 12, minWidth: 0 }}>
          {backTo ? (
            <Link to={backTo} className="ui-btn ui-btn-ghost ui-btn-sm">
              <ArrowLeft size={15} /> {backLabel}
            </Link>
          ) : (
            <Link to="/app" className="shell-brand-link">
              <PlatformLogo size={28} />
              <span className="shell-brand-text">dofwd-company</span>
            </Link>
          )}
        </div>

        <div className="hub-bar-actions">
          <button
            type="button"
            className="shell-search-pill hub-search-pill"
            title="快速跳转… (⌘K)"
            aria-label="快速跳转"
            onClick={() => setPaletteOpen(true)}
          >
            <Search size={14} />
            <span className="grow">快速跳转…</span>
            <span className="kbd">⌘K</span>
          </button>

          <button
            type="button"
            className="hub-user-btn"
            onClick={() => openSettings('appearance')}
            aria-label="打开偏好设置与账号菜单"
          >
            <span className="shell-user-avatar">{user.displayName.slice(0, 1).toUpperCase()}</span>
            <span className="hub-user-name">{user.displayName}</span>
          </button>
        </div>
      </header>

      <main className="hub-body">
        <div className="hub-container">{children}</div>
      </main>

      <CommandPalette
        open={paletteOpen}
        enterprises={enterprises}
        activeEnterprise={null}
        onOpenSettings={() => openSettings('appearance')}
        onOpenEmergency={() => undefined}
        onClose={() => setPaletteOpen(false)}
      />

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        user={user}
        theme={theme}
        accent={accent}
        onChangeTheme={setTheme}
        onChangeAccent={setAccent}
        onLogout={logout}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}
