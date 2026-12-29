import { Eye, EyeOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { apiRequest } from '../../api/client';
import { isSafeInternalRedirect } from '../../lib/permissions';

const LAST_EMAIL_KEY = 'dc-last-login-email';

export function LoginPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const rawRedirect = searchParams.get('redirect');
  const nextPath = isSafeInternalRedirect(rawRedirect) ? rawRedirect! : '/app';
  const [email, setEmail] = useState(() => localStorage.getItem(LAST_EMAIL_KEY) || '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    apiRequest('/api/auth/me')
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
    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail) {
      setError('请输入注册邮箱');
      return;
    }
    if (!trimmedEmail.includes('@')) {
      setError('企业工作台请使用注册邮箱登录；如需平台管理员登录请点击下方“管理员独立登录”');
      return;
    }
    if (!password) {
      setError('请输入密码');
      return;
    }
    setError('');
    setBusy(true);
    try {
      await apiRequest('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: trimmedEmail, password }),
      });
      localStorage.setItem(LAST_EMAIL_KEY, trimmedEmail);
      navigate(nextPath, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <form className="auth-card" noValidate onSubmit={handleSubmit}>
        <div className="row" style={{ gap: 12 }}>
          <span className="shell-brand-mark" style={{ width: 38, height: 38, borderRadius: 12, fontSize: 15 }}>DC</span>
          <div>
            <h1 style={{ margin: 0, fontSize: 'var(--text-title)', letterSpacing: '-0.02em' }}>登录 dofwd-company</h1>
            <p className="muted" style={{ margin: 0, fontSize: 'var(--text-caption)' }}>AI 公司经营与治理工作台</p>
          </div>
        </div>
        {error && <div className="alert-box alert-error">{error}</div>}
        <label className="ui-label">
          邮箱
          <input
            className="ui-input"
            type="email"
            autoComplete="email"
            placeholder="you@company.com"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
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
          {busy ? '登录中…' : '进入工作台'}
        </button>
        <div className="row" style={{ justifyContent: 'space-between', fontSize: 'var(--text-caption)' }}>
          <Link
            to={rawRedirect && isSafeInternalRedirect(rawRedirect) ? `/register?redirect=${encodeURIComponent(rawRedirect)}` : '/register'}
            style={{ color: 'var(--brand-primary)', textDecoration: 'none', fontWeight: 500 }}
          >
            没有账号？立即注册
          </Link>
          <Link to="/admin/login" className="muted" style={{ textDecoration: 'none' }}>
            管理员独立登录
          </Link>
        </div>
      </form>
    </div>
  );
}
