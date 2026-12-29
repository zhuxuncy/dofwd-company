import { Eye, EyeOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { apiRequest } from '../../api/client';
import { isSafeInternalRedirect } from '../../lib/permissions';

function extractInviteToken(redirectPath: string | null): string | undefined {
  if (!redirectPath) return undefined;
  const match = redirectPath.match(/^\/invite\/([^/?#]+)/);
  return match?.[1];
}

export function RegisterPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const rawRedirect = searchParams.get('redirect');
  const nextPath = isSafeInternalRedirect(rawRedirect) ? rawRedirect! : '/app';
  const inviteToken = extractInviteToken(rawRedirect);

  const [registrationMode, setRegistrationMode] = useState<'open' | 'invite_only'>('open');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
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

  useEffect(() => {
    apiRequest<{ registrationMode: 'open' | 'invite_only' }>('/api/auth/config')
      .then((res) => setRegistrationMode(res.registrationMode))
      .catch(() => setRegistrationMode('open'));
  }, []);

  const blockedInviteOnly = registrationMode === 'invite_only' && !inviteToken;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmedName = displayName.trim();
    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedName) {
      setError('请填写显示名称');
      return;
    }
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('请输入有效邮箱');
      return;
    }
    if (password.length < 8) {
      setError('密码至少需要 8 位');
      return;
    }
    setError('');
    setBusy(true);
    try {
      await apiRequest('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ displayName: trimmedName, email: trimmedEmail, password, inviteToken }),
      });
      navigate(nextPath, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '注册失败');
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
            <h1 style={{ margin: 0, fontSize: 'var(--text-title)', letterSpacing: '-0.02em' }}>创建账号</h1>
            <p className="muted" style={{ margin: 0, fontSize: 'var(--text-caption)' }}>
              {registrationMode === 'invite_only' ? '当前为公司内部使用模式（需管理员开号或受邀加入）' : '注册后即可创建 AI 营销推广公司'}
            </p>
          </div>
        </div>
        {blockedInviteOnly && (
          <div className="alert-box">
            平台当前已开启公司内部运行模式，未开放自由注册。请联系管理员在后台创建账号，或打开同事发送的专属邀请链接注册。
          </div>
        )}
        {error && <div className="alert-box alert-error">{error}</div>}
        <label className="ui-label">
          显示名称
          <input
            className="ui-input"
            placeholder="例如：张明"
            value={displayName}
            onChange={(e) => {
              setDisplayName(e.target.value);
              if (error) setError('');
            }}
          />
        </label>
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
          密码（至少 8 位）
          <div className="auth-password-wrap">
            <input
              className="ui-input"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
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
        <button className="ui-btn ui-btn-primary" type="submit" disabled={busy || blockedInviteOnly}>
          {busy ? '注册中…' : inviteToken ? '接受邀请并注册' : '注册并进入'}
        </button>
        <div style={{ fontSize: 'var(--text-caption)' }}>
          <Link
            to={rawRedirect && isSafeInternalRedirect(rawRedirect) ? `/login?redirect=${encodeURIComponent(rawRedirect)}` : '/login'}
            style={{ color: 'var(--brand-primary)', textDecoration: 'none', fontWeight: 500 }}
          >
            已有账号？返回登录
          </Link>
        </div>
      </form>
    </div>
  );
}
