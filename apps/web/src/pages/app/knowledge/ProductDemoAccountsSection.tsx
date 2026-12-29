import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  Pencil,
  Play,
  Plus,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  apiRequest,
  type ProductDemoAccountView,
  type ProductDemoLoginStatus,
} from '../../../api/client';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { useToast } from '../../../components/ToastProvider';

function statusBadgeMeta(status: ProductDemoLoginStatus): { label: string; className: string } {
  switch (status) {
    case 'ok':
      return { label: '已连通', className: 'ui-badge badge-success' };
    case 'needs_human_verification':
      return { label: '需人工验证', className: 'ui-badge badge-warning' };
    case 'auth_failed':
      return { label: '登录失败', className: 'ui-badge badge-danger' };
    case 'error':
      return { label: '异常', className: 'ui-badge badge-danger' };
    default:
      return { label: '未测试', className: 'ui-badge badge-muted' };
  }
}

export function ProductDemoAccountsSection({
  enterpriseId,
  canEdit,
}: {
  enterpriseId?: string;
  canEdit: boolean;
}) {
  const { notify } = useToast();
  const [accounts, setAccounts] = useState<ProductDemoAccountView[]>([]);
  const [loading, setLoading] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ProductDemoAccountView | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProductDemoAccountView | null>(null);

  const [label, setLabel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [loginUrl, setLoginUrl] = useState('');
  const [extraHosts, setExtraHosts] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const loadAccounts = useCallback(async () => {
    if (!enterpriseId) return;
    setLoading(true);
    try {
      const res = await apiRequest<{ accounts: ProductDemoAccountView[] }>(
        `/api/enterprises/${enterpriseId}/product-demo-accounts`,
      );
      setAccounts(res.accounts);
    } catch (err) {
      notify(err instanceof Error ? err.message : '读取产品体验账号失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [enterpriseId, notify]);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  function openCreate() {
    setEditing(null);
    setLabel('');
    setBaseUrl('');
    setLoginUrl('');
    setExtraHosts('');
    setUsername('');
    setPassword('');
    setShowPassword(false);
    setFormOpen(true);
  }

  function openEdit(acc: ProductDemoAccountView) {
    setEditing(acc);
    setLabel(acc.label);
    setBaseUrl(acc.baseUrl);
    setLoginUrl(acc.loginUrl ?? '');
    const primaryHost = (() => {
      try {
        return new URL(acc.baseUrl).hostname.toLowerCase();
      } catch {
        return '';
      }
    })();
    setExtraHosts(acc.allowedHosts.filter((h) => h !== primaryHost).join(', '));
    setUsername('');
    setPassword('');
    setShowPassword(false);
    setFormOpen(true);
  }

  async function handleSave() {
    if (!enterpriseId) return;
    if (!label.trim() || !baseUrl.trim()) {
      notify('请填写账号备注与产品入口地址', 'error');
      return;
    }
    if (!editing && (!username.trim() || !password)) {
      notify('新增体验账号时需填写账号与密码', 'error');
      return;
    }

    const extraAllowedHosts = extraHosts
      .split(/[,，\s]+/)
      .map((h) => h.trim())
      .filter(Boolean);

    setSaving(true);
    try {
      if (editing) {
        const res = await apiRequest<{ account: ProductDemoAccountView }>(
          `/api/enterprises/${enterpriseId}/product-demo-accounts/${editing.id}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              label: label.trim(),
              baseUrl: baseUrl.trim(),
              loginUrl: loginUrl.trim() || null,
              extraAllowedHosts,
              ...(username.trim() ? { username: username.trim() } : {}),
              ...(password ? { password } : {}),
            }),
          },
        );
        setAccounts((prev) => prev.map((a) => (a.id === res.account.id ? res.account : a)));
        notify('已更新产品体验账号', 'success');
      } else {
        const res = await apiRequest<{ account: ProductDemoAccountView }>(
          `/api/enterprises/${enterpriseId}/product-demo-accounts`,
          {
            method: 'POST',
            body: JSON.stringify({
              label: label.trim(),
              baseUrl: baseUrl.trim(),
              loginUrl: loginUrl.trim() || null,
              extraAllowedHosts,
              username: username.trim(),
              password,
            }),
          },
        );
        setAccounts((prev) => [res.account, ...prev]);
        notify('已加密保存产品体验账号', 'success');
      }
      setFormOpen(false);
      setEditing(null);
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存产品体验账号失败', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleTestLogin(acc: ProductDemoAccountView) {
    if (!enterpriseId) return;
    setTestingId(acc.id);
    try {
      const res = await apiRequest<{
        ok: boolean;
        status: ProductDemoLoginStatus;
        message: string;
        account: ProductDemoAccountView;
      }>(`/api/enterprises/${enterpriseId}/product-demo-accounts/${acc.id}/test-login`, {
        method: 'POST',
        body: '{}',
      });
      setAccounts((prev) => prev.map((a) => (a.id === res.account.id ? res.account : a)));
      notify(res.message, res.ok ? 'success' : 'error');
    } catch (err) {
      notify(err instanceof Error ? err.message : '测试登录失败', 'error');
    } finally {
      setTestingId(null);
    }
  }

  async function handleDeleteConfirmed() {
    if (!enterpriseId || !deleteTarget) return;
    try {
      await apiRequest(
        `/api/enterprises/${enterpriseId}/product-demo-accounts/${deleteTarget.id}`,
        { method: 'DELETE' },
      );
      setAccounts((prev) => prev.filter((a) => a.id !== deleteTarget.id));
      notify('已删除产品体验账号', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '删除失败', 'error');
    } finally {
      setDeleteTarget(null);
    }
  }

  return (
    <section id="doc-sec-demo-accounts" className="doc-card-section">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 12 }}>
        <div>
          <h3 className="doc-section-title" style={{ marginBottom: 4 }}>产品体验账号</h3>
          <p className="muted" style={{ fontSize: 12.5, margin: 0, lineHeight: 1.5 }}>
            供平台托管浏览器自动登录体验 Web 产品（如达人广场），产出真实功能调研与原创配图。账号、密码与登录态全部 AES-256-GCM 加密存库，明文绝不进入对话或大模型。
          </p>
        </div>
        {canEdit && enterpriseId && (
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-primary"
            onClick={openCreate}
            style={{ flex: 'none' }}
          >
            <Plus size={14} /> 新增体验账号
          </button>
        )}
      </div>

      {formOpen && (
        <div
          className="card"
          style={{
            padding: 16,
            marginBottom: 14,
            border: '1px solid var(--border-strong, var(--wc-border))',
            background: 'var(--bg-subtle, var(--wc-surface))',
            borderRadius: 12,
          }}
        >
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
            <strong style={{ fontSize: 13.5, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <KeyRound size={14} />
              {editing ? `编辑体验账号：${editing.label}` : '新增产品体验账号'}
            </strong>
            <button
              type="button"
              className="ui-btn ui-btn-xs ui-btn-ghost"
              onClick={() => setFormOpen(false)}
              aria-label="关闭表单"
            >
              <X size={14} />
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span className="muted">账号备注</span>
              <input
                className="ui-input"
                placeholder="例如：AIRumo Web 体验号"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span className="muted">产品入口地址（HTTPS）</span>
              <input
                className="ui-input"
                placeholder="https://airumo.cn/app/"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span className="muted">登录页地址（可选）</span>
              <input
                className="ui-input"
                placeholder="默认与入口相同"
                value={loginUrl}
                onChange={(e) => setLoginUrl(e.target.value)}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span className="muted">额外允许域名（可选，逗号分隔）</span>
              <input
                className="ui-input"
                placeholder="例如：auth.airumo.cn"
                value={extraHosts}
                onChange={(e) => setExtraHosts(e.target.value)}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span className="muted">{editing ? `账号 / 邮箱（当前 ${editing.usernameHint}，留空保留）` : '账号 / 邮箱'}</span>
              <input
                className="ui-input"
                autoComplete="off"
                placeholder={editing ? '留空则保留原账号' : '请输入专用体验号邮箱'}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span className="muted">{editing ? '登录密码（留空保留原密码）' : '登录密码'}</span>
              <div className="auth-password-wrap">
                <input
                  className="ui-input"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder={editing ? '留空则保留原密码' : '仅加密存库，不回显'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="auth-password-toggle"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                >
                  {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </label>
          </div>

          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginTop: 12, gap: 8 }}>
            <span className="muted" style={{ fontSize: 11.5, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <ShieldCheck size={13} /> 建议使用专用低权限体验账号，如遇人机验证系统会暂停并提示人工处理。
            </span>
            <div className="row" style={{ gap: 8 }}>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost"
                disabled={saving}
                onClick={() => setFormOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-primary"
                disabled={saving}
                onClick={() => void handleSave()}
              >
                {saving && <Loader2 size={13} className="spin" />}
                {editing ? '保存修改' : '加密保存'}
              </button>
            </div>
          </div>
        </div>
      )}

      {loading && accounts.length === 0 ? (
        <div className="muted" style={{ fontSize: 12.5, padding: '8px 0' }}>
          正在读取体验账号…
        </div>
      ) : accounts.length === 0 ? (
        <div
          style={{
            padding: '16px 14px',
            borderRadius: 10,
            border: '1px dashed var(--border, var(--wc-border))',
            fontSize: 12.5,
            color: 'var(--text-muted, var(--wc-fg-3))',
          }}
        >
          暂未配置产品体验账号。添加后，AI 员工可自动登录产品页面浏览真实功能，再原创设计小红书图文。
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {accounts.map((acc) => {
            const badge = statusBadgeMeta(acc.lastLoginStatus);
            const isTesting = testingId === acc.id;
            return (
              <div
                key={acc.id}
                style={{
                  padding: '12px 14px',
                  borderRadius: 12,
                  border: '1px solid var(--border, var(--wc-border))',
                  background: 'var(--bg-surface, var(--wc-bg))',
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                }}
              >
                <div style={{ minWidth: 200, flex: 1 }}>
                  <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 13.5 }}>{acc.label}</strong>
                    <span className={badge.className}>
                      {acc.lastLoginStatus === 'ok' && <CheckCircle2 size={11} style={{ marginRight: 3 }} />}
                      {acc.lastLoginStatus === 'needs_human_verification' && (
                        <AlertTriangle size={11} style={{ marginRight: 3 }} />
                      )}
                      {badge.label}
                    </span>
                    {acc.hasSavedSession && (
                      <span className="ui-badge badge-muted">已存登录态</span>
                    )}
                  </div>
                  <div className="muted" style={{ fontSize: 12, marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <Globe size={12} /> {acc.baseUrl}
                    </span>
                    <span>账号：{acc.usernameHint}</span>
                    {acc.allowedHosts.length > 0 && (
                      <span>白名单：{acc.allowedHosts.join(', ')}</span>
                    )}
                  </div>
                  {acc.lastLoginMessage && (
                    <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
                      最近结果：{acc.lastLoginMessage}
                    </div>
                  )}
                </div>

                {canEdit && (
                  <div className="row" style={{ gap: 6, flex: 'none' }}>
                    <button
                      type="button"
                      className="ui-btn ui-btn-xs ui-btn-ghost"
                      disabled={isTesting}
                      onClick={() => void handleTestLogin(acc)}
                    >
                      {isTesting ? <Loader2 size={12} className="spin" /> : <Play size={12} />}
                      测试登录
                    </button>
                    <button
                      type="button"
                      className="ui-btn ui-btn-xs ui-btn-ghost"
                      onClick={() => openEdit(acc)}
                    >
                      <Pencil size={12} /> 编辑
                    </button>
                    <button
                      type="button"
                      className="ui-btn ui-btn-xs ui-btn-ghost"
                      style={{ color: 'var(--danger, #dc2626)' }}
                      onClick={() => setDeleteTarget(acc)}
                      aria-label={`删除 ${acc.label}`}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除产品体验账号"
        description={
          deleteTarget
            ? `确定删除「${deleteTarget.label}」吗？加密保存的账号密码与登录态将被永久清除。`
            : ''
        }
        confirmLabel="确认删除"
        danger
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleDeleteConfirmed()}
      />
    </section>
  );
}
