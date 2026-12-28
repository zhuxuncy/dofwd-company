import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { apiRequest } from '../../api/client';

export function AdminLoginPage() {
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await apiRequest('/api/admin/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      navigate('/admin');
    } catch (err) {
      setError(err instanceof Error ? err.message : '管理员登录失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <form className="auth-card" onSubmit={handleSubmit}>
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
          <input className="ui-input" required value={username} onChange={(e) => setUsername(e.target.value)} />
        </label>
        <label className="ui-label">
          密码
          <input className="ui-input" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} />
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
