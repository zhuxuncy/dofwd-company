import { Eye, EyeOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { apiRequest } from '../../api/client';
import { isSafeInternalRedirect } from '../../lib/permissions';

export function AdminLoginPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const rawRedirect = searchParams.get('redirect');
  const nextPath =
    rawRedirect && isSafeInternalRedirect(rawRedirect) && rawRedirect.startsWith('/admin')
      ? rawRedirect
      : '/admin';
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    apiRequest('/api/admin/auth/me')
      .then(() => {
        if (active) navigate(nextPath, { replace: true });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [navigate, nextPath]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmedUsername = username.trim();
    if (!trimmedUsername) {
      setError('请输入管理员账号');
      return;
    }
    if (!password) {
      setError('请输入密码');
      return;
    }
    setError('');
    setBusy(true);
    try {
      await apiRequest('/api/admin/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: trimmedUsername, password }),
      });
      navigate(nextPath, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '管理员登录失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <form className="auth-card" noValidate onSubmit={handleSubmit}>
        <div className="row" style={{ gap: 12 }}>
          <span className="shell-brand-mark" style={{ width: 38, height: 38, borderRadius: 12, fontSize: 14, background: 'var(--fg-primary)', color: 'var(--bg-surface)', boxShadow: 'none' }}>
            AD
          </span>
          <div>
            <h1 style={{ margin: 0, fontSize: 'var(--text-title)', letterSpacing: '-0.02em' }}>平台管理登录</h1>
            <p className="muted" style={{ margin: 0, fontSize: 'var(--text-caption)' }}>独立管理会话，与企业工作台完全隔离</p>
          </div>
        </div>
        {error && <div className="alert-box alert-error">{error}</div>}
        <label className="ui-label">
          管理员账号
          <input
            className="ui-input"
            autoComplete="username"
            value={username}
            onChange={(e) => {
              setUsername(e.target.value);
              if (error) setError('');
            }}
          />
        </label>
        <label className="ui-label">
          密码
          <div className="auth-password-wrap">
            <input
              className="ui-input"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError('');
              }}
            />
            <button
              type="button"
              className="auth-password-toggle"
              aria-label={showPassword ? '隐藏密码' : '显示密码'}
              onClick={() => setShowPassword((v) => !v)}
            >
              {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </label>
        <button className="ui-btn ui-btn-primary" type="submit" disabled={busy}>
          {busy ? '验证中…' : '登录管理控制台'}
        </button>
        <div style={{ fontSize: 'var(--text-caption)' }}>
          <Link to="/login" className="muted" style={{ textDecoration: 'none' }}>
            返回企业用户登录
          </Link>
        </div>
      </form>
    </div>
  );
}
