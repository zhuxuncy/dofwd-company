import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { apiRequest } from '../../api/client';
import { isSafeInternalRedirect } from '../../lib/permissions';

export function LoginPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const rawRedirect = searchParams.get('redirect');
  const nextPath = isSafeInternalRedirect(rawRedirect) ? rawRedirect! : '/app';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await apiRequest('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      navigate(nextPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <form className="auth-card" onSubmit={handleSubmit}>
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
          <input className="ui-input" type="email" required placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="ui-label">
          密码
          <input className="ui-input" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} />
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
