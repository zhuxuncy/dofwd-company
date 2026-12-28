import { Building2, CheckCircle2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { apiRequest, type PublicInvitationPreview, type UserInfo } from '../../api/client';
import { useToast } from '../../components/ToastProvider';
import { PERMISSION_LABELS } from '../../lib/permissions';

export function InviteAcceptPage() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { notify } = useToast();

  const [preview, setPreview] = useState<PublicInvitationPreview | null>(null);
  const [user, setUser] = useState<UserInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    if (!token) {
      setError('邀请链接缺少有效标识');
      setLoading(false);
      return;
    }
    Promise.all([
      apiRequest<PublicInvitationPreview>(`/api/public/invitations/${encodeURIComponent(token)}`),
      apiRequest<{ user: UserInfo }>('/api/auth/me').catch(() => null),
    ])
      .then(([prev, me]) => {
        setPreview(prev);
        setUser(me?.user ?? null);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : '邀请链接无效或已过期');
      })
      .finally(() => setLoading(false));
  }, [token]);

  async function handleJoin() {
    if (!token) return;
    setJoining(true);
    try {
      const res = await apiRequest<{ enterpriseId: string; alreadyMember: boolean }>(
        `/api/invitations/${encodeURIComponent(token)}/accept`,
        { method: 'POST', body: '{}' },
      );
      notify(res.alreadyMember ? '你已是该公司成员，正在进入工作台' : '已成功加入公司！', 'success');
      navigate(`/app/c/${res.enterpriseId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加入失败，请稍后重试');
    } finally {
      setJoining(false);
    }
  }

  const returnPath = token ? encodeURIComponent(`/invite/${token}`) : '';

  return (
    <div className="auth-page">
      <div className="auth-card" style={{ maxWidth: 460 }}>
        {loading ? (
          <p className="muted" style={{ margin: 0 }}>正在核验邀请链接…</p>
        ) : error && !preview ? (
          <div className="stack" style={{ gap: 12 }}>
            <h1 style={{ margin: 0, fontSize: 'var(--text-title)' }}>无法打开邀请</h1>
            <div className="alert-box alert-error">{error}</div>
            <Link to="/app" className="ui-btn ui-btn-primary">返回工作台</Link>
          </div>
        ) : preview ? (
          <div className="stack" style={{ gap: 14 }}>
            <div className="row" style={{ gap: 12 }}>
              <span
                className="shell-brand-mark"
                style={{ width: 42, height: 42, borderRadius: 12, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
              >
                <Building2 size={20} />
              </span>
              <div>
                <h1 style={{ margin: 0, fontSize: 'var(--text-title)', letterSpacing: '-0.02em' }}>
                  邀请加入「{preview.enterpriseName}」
                </h1>
                <p className="muted" style={{ margin: '2px 0 0', fontSize: 'var(--text-caption)' }}>
                  预设身份：{preview.presetLabel || '团队成员'} · 有效期至 {new Date(preview.expiresAt).toLocaleString()}
                </p>
              </div>
            </div>

            {error && <div className="alert-box alert-error">{error}</div>}

            <div className="ui-card-subtle stack" style={{ gap: 8 }}>
              <span className="secondary" style={{ fontSize: 'var(--text-caption)', fontWeight: 600 }}>
                加入后将获得以下权限：
              </span>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                {preview.permissions.length === 0 ? (
                  <span className="muted" style={{ fontSize: 12 }}>仅查看公司概览</span>
                ) : (
                  preview.permissions.map((perm) => (
                    <span key={perm} className="ui-badge badge-brand">
                      {PERMISSION_LABELS[perm] ?? perm}
                    </span>
                  ))
                )}
              </div>
            </div>

            {!preview.available ? (
              <div className="alert-box alert-error">
                {preview.status === 'revoked'
                  ? '该邀请链接已被管理员撤销。'
                  : preview.status === 'expired'
                    ? '该邀请链接已过期，请联系公司负责人重新生成。'
                    : '该邀请链接使用次数已达上限。'}
              </div>
            ) : user ? (
              <div className="stack" style={{ gap: 10 }}>
                <div className="row" style={{ gap: 6, fontSize: 'var(--text-caption)', color: 'var(--fg-secondary)' }}>
                  <CheckCircle2 size={14} style={{ color: 'var(--brand-primary)' }} />
                  <span>当前已登录：{user.displayName}（{user.email}）</span>
                </div>
                <button type="button" className="ui-btn ui-btn-primary" disabled={joining} onClick={() => void handleJoin()}>
                  {joining ? '加入中…' : '接受邀请并进入公司'}
                </button>
              </div>
            ) : (
              <div className="stack" style={{ gap: 8 }}>
                <Link to={`/register?redirect=${returnPath}`} className="ui-btn ui-btn-primary" style={{ textAlign: 'center', textDecoration: 'none' }}>
                  注册新账号并加入
                </Link>
                <Link to={`/login?redirect=${returnPath}`} className="ui-btn" style={{ textAlign: 'center', textDecoration: 'none' }}>
                  已有账号，登录加入
                </Link>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
