import {
  AlertTriangle,
  Copy,
  Link2,
  Mail,
  Save,
  Send,
  ShieldCheck,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  apiRequest,
  type EnterpriseMemberRecord,
  type EnterpriseMembersResponse,
  type EnterprisePermission,
  type EnterpriseSummary,
} from '../../api/client';
import { TableSkeleton } from '../../components/AppLoading';
import { AppPagination, useClientPagination } from '../../components/AppPagination';
import { AppSelect } from '../../components/AppSelect';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ConfirmModal } from '../../components/ConfirmModal';
import { useToast } from '../../components/ToastProvider';
import {
  ALL_PERMISSIONS,
  hasPermission,
  PERMISSION_CATALOG,
  PERMISSION_LABELS,
  PERMISSION_PRESETS,
} from '../../lib/permissions';

const INVITE_STATUS_LABELS: Record<string, { label: string; cls: string }> = {
  pending: { label: '待加入', cls: 'badge-brand' },
  accepted: { label: '已加入', cls: 'badge-active' },
  declined: { label: '已拒绝', cls: 'badge-muted' },
  revoked: { label: '已撤销', cls: 'badge-danger' },
  expired: { label: '已过期', cls: 'badge-muted' },
};

export function MembersTab({
  enterprise,
  currentUserId,
  externalInviteTrigger = 0,
  hideInlineInviteButton = false,
  onEnterpriseRefresh,
}: {
  enterprise: EnterpriseSummary;
  currentUserId?: string;
  externalInviteTrigger?: number;
  hideInlineInviteButton?: boolean;
  onEnterpriseRefresh: () => Promise<void>;
}) {
  const { notify } = useToast();
  const navigate = useNavigate();
  const [data, setData] = useState<EnterpriseMembersResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const seenInviteTriggerRef = useRef(externalInviteTrigger);
  const [companyNameDraft, setCompanyNameDraft] = useState(enterprise.name);
  const [companySaving, setCompanySaving] = useState(false);
  const [deleteCompanyOpen, setDeleteCompanyOpen] = useState(false);

  useEffect(() => {
    setCompanyNameDraft(enterprise.name);
  }, [enterprise.id, enterprise.name]);

  const canManage = hasPermission(enterprise, 'members:manage');
  const isOwner = enterprise.role === 'owner';
  const myPermissions: EnterprisePermission[] = isOwner
    ? [...ALL_PERMISSIONS]
    : (enterprise.permissions ?? []);

  // Invite modal state
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteMode, setInviteMode] = useState<'direct_email' | 'share_link'>('direct_email');
  const [inviteEmail, setInviteEmail] = useState('');
  const [presetLabel, setPresetLabel] = useState('运营成员');
  const [invitePerms, setInvitePerms] = useState<EnterprisePermission[]>([
    'product:edit',
    'campaign:create',
    'analytics:view',
  ]);
  const [expiresInDays, setExpiresInDays] = useState(7);
  const [maxUses, setMaxUses] = useState(1);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [generatedUrl, setGeneratedUrl] = useState('');

  // Edit member permissions modal
  const [editMember, setEditMember] = useState<EnterpriseMemberRecord | null>(null);
  const [editPerms, setEditPerms] = useState<EnterprisePermission[]>([]);

  // Remove / transfer confirm state
  const [removeTarget, setRemoveTarget] = useState<EnterpriseMemberRecord | null>(null);
  const [transferTarget, setTransferTarget] = useState<EnterpriseMemberRecord | null>(null);

  // REQ-043 Phase 3: Default role handoff settings (shown ONLY when >=2 formal members)
  const [handoffReviewerId, setHandoffReviewerId] = useState('');
  const [handoffPublishers, setHandoffPublishers] = useState<Record<string, string>>({});
  const [handoffSaving, setHandoffSaving] = useState(false);

  const memberPaging = useClientPagination(data?.members ?? [], {
    initialPageSize: 10,
    resetKey: enterprise.id,
  });
  const invitePaging = useClientPagination(data?.invitations ?? [], {
    initialPageSize: 10,
    resetKey: enterprise.id,
  });

  async function loadMembers() {
    setLoading(true);
    try {
      const res = await apiRequest<EnterpriseMembersResponse>(
        `/api/enterprises/${enterprise.id}/members`,
      );
      setData(res);
      setHandoffReviewerId(res.defaultHandoff?.defaultReviewerUserId ?? '');
      setHandoffPublishers({ ...(res.defaultHandoff?.defaultPublisherByPlatform ?? {}) });
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载成员列表失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadMembers();
  }, [enterprise.id]);

  function togglePerm(
    list: EnterprisePermission[],
    perm: EnterprisePermission,
    setter: (next: EnterprisePermission[]) => void,
  ) {
    if (!isOwner && !myPermissions.includes(perm)) return;
    setter(list.includes(perm) ? list.filter((p) => p !== perm) : [...list, perm]);
  }

  function applyPreset(
    preset: (typeof PERMISSION_PRESETS)[number],
    setter: (next: EnterprisePermission[]) => void,
    labelSetter?: (label: string) => void,
  ) {
    const allowed = isOwner
      ? [...preset.permissions]
      : preset.permissions.filter((p) => myPermissions.includes(p));
    setter(allowed);
    labelSetter?.(preset.label);
  }

  async function handleToggleDualReview() {
    if (!data || !canManage) return;
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/settings/dual-review`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !data.dualReviewEnabled }),
      });
      notify(
        !data.dualReviewEnabled ? '已开启多人双人复核（发起人不能自审通过）' : '已关闭双人复核',
        'success',
      );
      await loadMembers();
      await onEnterpriseRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新双人复核失败', 'error');
    }
  }

  async function handleToggleXhsOverseasGuard() {
    if (!data || !canManage) return;
    const next = !data.xhsOverseasModelGuardEnabled;
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/settings/guardrails`, {
        method: 'PATCH',
        body: JSON.stringify({ xhsOverseasModelGuardEnabled: next }),
      });
      notify(
        next ? '已开启小红书海外模型名提醒' : '已关闭小红书海外模型名提醒（默认）',
        'success',
      );
      await loadMembers();
      await onEnterpriseRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新风控提醒配置失败', 'error');
    }
  }

  async function handleCreateInvite(e: React.FormEvent) {
    e.preventDefault();
    setInviteBusy(true);
    setGeneratedUrl('');
    try {
      const res = await apiRequest<{ invitePath: string | null }>(
        `/api/enterprises/${enterprise.id}/invitations`,
        {
          method: 'POST',
          body: JSON.stringify({
            kind: inviteMode,
            targetEmail: inviteMode === 'direct_email' ? inviteEmail.trim() : undefined,
            presetLabel,
            permissions: invitePerms,
            expiresInDays,
            maxUses: inviteMode === 'share_link' ? maxUses : 1,
          }),
        },
      );
      if (inviteMode === 'share_link' && res.invitePath) {
        const fullUrl = `${window.location.origin}${res.invitePath}`;
        setGeneratedUrl(fullUrl);
        notify('已生成专属邀请链接，请复制发送给同事', 'success');
      } else {
        notify('已发送站内邀请，对方登录后可在「全部 AI 公司」顶部一键加入', 'success');
        setInviteEmail('');
        setInviteOpen(false);
      }
      await loadMembers();
    } catch (err) {
      notify(err instanceof Error ? err.message : '创建邀请失败', 'error');
    } finally {
      setInviteBusy(false);
    }
  }

  async function handleCopyLink() {
    if (!generatedUrl) return;
    try {
      await navigator.clipboard.writeText(generatedUrl);
      notify('邀请链接已复制', 'success');
    } catch {
      notify('请手动选中并复制链接', 'info');
    }
  }

  async function handleRevokeInvite(inviteId: string) {
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/invitations/${inviteId}`, {
        method: 'DELETE',
      });
      notify('邀请已撤销', 'success');
      await loadMembers();
    } catch (err) {
      notify(err instanceof Error ? err.message : '撤销失败', 'error');
    }
  }

  async function handleSaveEditPerms(e: React.FormEvent) {
    e.preventDefault();
    if (!editMember) return;
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/members/${editMember.userId}/permissions`, {
        method: 'PATCH',
        body: JSON.stringify({ permissions: editPerms }),
      });
      notify(`已更新 ${editMember.displayName} 的权限`, 'success');
      setEditMember(null);
      await loadMembers();
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新权限失败', 'error');
    }
  }

  async function handleConfirmRemove() {
    if (!removeTarget) return;
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/members/${removeTarget.userId}`, {
        method: 'DELETE',
      });
      notify(
        removeTarget.userId === currentUserId ? '你已退出该 AI 公司' : `已移出 ${removeTarget.displayName}`,
        'success',
      );
      setRemoveTarget(null);
      await loadMembers();
      await onEnterpriseRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : '操作失败', 'error');
    }
  }

  async function handleConfirmTransfer() {
    if (!transferTarget) return;
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/members/transfer-owner`, {
        method: 'POST',
        body: JSON.stringify({ targetUserId: transferTarget.userId }),
      });
      notify(`已将负责人转让给 ${transferTarget.displayName}`, 'success');
      setTransferTarget(null);
      await loadMembers();
      await onEnterpriseRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : '转让失败', 'error');
    }
  }

  async function handleSaveHandoff() {
    if (!canManage) return;
    setHandoffSaving(true);
    try {
      const cleanedPublishers: Record<string, string> = {};
      for (const [k, v] of Object.entries(handoffPublishers)) {
        if (v) cleanedPublishers[k] = v;
      }
      await apiRequest(`/api/enterprises/${enterprise.id}/settings/handoff`, {
        method: 'PATCH',
        body: JSON.stringify({
          defaultReviewerUserId: handoffReviewerId || undefined,
          defaultPublisherByPlatform: cleanedPublishers,
        }),
      });
      notify('已保存默认岗位接棒设置', 'success');
      await loadMembers();
      await onEnterpriseRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存默认岗位接棒失败', 'error');
    } finally {
      setHandoffSaving(false);
    }
  }

  async function handleRenameCompany(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = companyNameDraft.trim();
    if (!trimmed) {
      notify('公司名称不能为空', 'error');
      return;
    }
    setCompanySaving(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: trimmed }),
      });
      notify('公司名称已更新', 'success');
      await onEnterpriseRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新公司名称失败', 'error');
    } finally {
      setCompanySaving(false);
    }
  }

  async function handleDeleteCompany() {
    await apiRequest(`/api/enterprises/${enterprise.id}`, {
      method: 'DELETE',
      body: JSON.stringify({ confirmName: enterprise.name }),
    });
    notify(`已彻底删除公司「${enterprise.name}」`, 'success');
    navigate('/app');
  }

  const memberCount = data?.members.length ?? 0;
  const reviewerCandidates = (data?.members ?? []).filter(
    (m) => m.role === 'owner' || m.permissions.includes('campaign:review'),
  );
  const publisherCandidates = (data?.members ?? []).filter(
    (m) =>
      m.role === 'owner' ||
      m.permissions.includes('channels:manage') ||
      m.permissions.includes('campaign:review'),
  );
  const pendingInvitesCount = (data?.invitations ?? []).filter((inv) => inv.status === 'pending').length;

  useEffect(() => {
    if (externalInviteTrigger !== seenInviteTriggerRef.current) {
      seenInviteTriggerRef.current = externalInviteTrigger;
      if (canManage) {
        setGeneratedUrl('');
        setInviteOpen(true);
      }
    }
  }, [externalInviteTrigger, canManage]);

  return (
    <div className="stack-lg">
      <div className="tp-stat-bar">
        <div className="tp-stat-group">
          <span className="tp-stat-item">
            正式成员 <strong>{memberCount}</strong>
          </span>
          <span className="tp-stat-item">
            待加入邀请 <strong>{pendingInvitesCount}</strong>
          </span>
          <span className="tp-stat-item">
            双人复核 <strong>{memberCount < 2 ? '单人免卡死' : data?.dualReviewEnabled ? '已开启' : '未开启'}</strong>
          </span>
        </div>
        <span className="muted" style={{ fontSize: 12 }}>
          权限矩阵：{ALL_PERMISSIONS.length} 项细粒度权限，跨公司完全隔离
        </span>
      </div>

      <div className="ui-card row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div className="row" style={{ gap: 10 }}>
          <ShieldCheck size={18} style={{ color: 'var(--brand-primary)', flex: 'none' }} />
          <div>
            <strong style={{ fontSize: 'var(--text-reading)' }}>多人双人复核（防自己审自己）</strong>
            <div className="muted" style={{ fontSize: 'var(--text-caption)', marginTop: 2 }}>
              当前共 {memberCount} 位真人成员。
              {memberCount < 2
                ? '单人阶段允许负责人自行拍板发布，不会卡死流程；邀请第 2 位成员后自动生效防自审保护。'
                : data?.dualReviewEnabled
                  ? '已生效：推广活动发起人不能自己审核通过，须由其他有「审稿与发布」权限的成员拍板。'
                  : '当前未开启，有审稿权限的成员可直接审核通过自己的稿件。'}
            </div>
          </div>
        </div>
        {canManage && (
          <button
            type="button"
            className={`ui-btn ui-btn-sm ${data?.dualReviewEnabled ? 'ui-btn-primary' : ''}`}
            onClick={() => void handleToggleDualReview()}
          >
            {data?.dualReviewEnabled ? '已开启 · 点击关闭' : '开启双人复核'}
          </button>
        )}
      </div>

      <div className="ui-card row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div className="row" style={{ gap: 10 }}>
          <ShieldCheck size={18} style={{ color: 'var(--brand-primary)', flex: 'none' }} />
          <div>
            <strong style={{ fontSize: 'var(--text-reading)' }}>小红书海外模型名提醒（默认关闭）</strong>
            <div className="muted" style={{ fontSize: 'var(--text-caption)', marginTop: 2 }}>
              开启后，发布前红线体检会在小红书标题/正文出现 Claude、GPT、Gemini、OpenAI 等海外模型品牌词时给出风险提醒。
            </div>
          </div>
        </div>
        {canManage && (
          <button
            type="button"
            className={`ui-btn ui-btn-sm ${data?.xhsOverseasModelGuardEnabled ? 'ui-btn-primary' : ''}`}
            onClick={() => void handleToggleXhsOverseasGuard()}
          >
            {data?.xhsOverseasModelGuardEnabled ? '已开启 · 点击关闭' : '开启提醒'}
          </button>
        )}
      </div>

      {/* REQ-043 Phase 3: Default role handoff settings (hidden cleanly for 1-person company) */}
      {memberCount >= 2 && (
        <div className="ui-card stack" style={{ gap: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <div className="row" style={{ gap: 10 }}>
              <Send size={17} style={{ color: 'var(--brand-primary)', flex: 'none' }} />
              <div>
                <strong style={{ fontSize: 'var(--text-reading)' }}>默认岗位接棒</strong>
                <div className="muted" style={{ fontSize: 'var(--text-caption)', marginTop: 2 }}>
                  AI 交成品卡时自动 @默认审校人进入「待我审校」；审校通过后自动 @各平台默认外发人进入「待我外发与回填」。
                </div>
              </div>
            </div>
            {canManage && (
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-primary"
                disabled={handoffSaving}
                onClick={() => void handleSaveHandoff()}
              >
                <Save size={13} /> {handoffSaving ? '保存中…' : '保存接棒设置'}
              </button>
            )}
          </div>

          <div className="wc-handoff-grid">
            <label className="ui-label">
              默认审校人
              <AppSelect
                disabled={!canManage}
                value={handoffReviewerId}
                onChange={setHandoffReviewerId}
                options={[
                  { value: '', label: '未预设（由发起人或负责人审校）' },
                  ...reviewerCandidates.map((m) => ({ value: m.userId, label: m.displayName })),
                ]}
              />
            </label>
            {[
              { key: 'xiaohongshu', label: '小红书默认外发人' },
              { key: 'zhihu', label: '知乎默认外发人' },
              { key: 'wechat', label: '公众号默认外发人' },
              { key: 'video', label: '短视频默认外发人' },
            ].map((platform) => (
              <label key={platform.key} className="ui-label">
                {platform.label}
                <AppSelect
                  disabled={!canManage}
                  value={handoffPublishers[platform.key] ?? ''}
                  onChange={(val) =>
                    setHandoffPublishers((prev) => ({ ...prev, [platform.key]: val }))
                  }
                  options={[
                    { value: '', label: '未预设（回到主责人）' },
                    ...publisherCandidates.map((m) => ({ value: m.userId, label: m.displayName })),
                  ]}
                />
              </label>
            ))}
          </div>
        </div>
      )}

      <div className="ui-card stack" style={{ gap: 14 }}>
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>正式成员（{memberCount}）</h2>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 'var(--text-caption)' }}>
              每家 AI 公司的成员与权限完全独立隔离，负责人始终拥有全部 {ALL_PERMISSIONS.length} 项权限。
            </p>
          </div>
          {canManage && !hideInlineInviteButton && (
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-primary"
              onClick={() => {
                setGeneratedUrl('');
                setInviteOpen(true);
              }}
            >
              <UserPlus size={14} /> 邀请成员
            </button>
          )}
        </div>

        {loading ? (
          <TableSkeleton rows={5} cols={5} compact label="正在加载成员列表…" />
        ) : (
          <div className="studio-table-wrap">
            <table className="studio-table">
              <thead>
                <tr>
                  <th>成员</th>
                  <th>身份</th>
                  <th>功能权限</th>
                  <th>加入时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {memberPaging.pagedItems.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <strong>{m.displayName}</strong>
                      <div className="muted mono" style={{ fontSize: 11 }}>{m.email}</div>
                    </td>
                    <td>
                      <span className={`ui-badge ${m.role === 'owner' ? 'badge-brand' : 'badge-muted'}`}>
                        {m.role === 'owner' ? '负责人' : m.role === 'admin' ? '管理员' : '成员'}
                      </span>
                    </td>
                    <td>
                      <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                        {m.role === 'owner' ? (
                          <span className="ui-badge badge-active">全部 {ALL_PERMISSIONS.length} 项权限</span>
                        ) : m.permissions.length === 0 ? (
                          <span className="muted" style={{ fontSize: 12 }}>仅查看概览</span>
                        ) : (
                          m.permissions.map((perm) => (
                            <span key={perm} className="ui-badge badge-muted">
                              {PERMISSION_LABELS[perm] ?? perm}
                            </span>
                          ))
                        )}
                      </div>
                    </td>
                    <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                      {new Date(m.createdAt).toLocaleDateString()}
                    </td>
                    <td>
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        {m.role !== 'owner' && canManage && (
                          <>
                            <button
                              type="button"
                              className="ui-btn ui-btn-sm"
                              onClick={() => {
                                setEditMember(m);
                                setEditPerms([...m.permissions]);
                              }}
                            >
                              调整权限
                            </button>
                            {isOwner && (
                              <button
                                type="button"
                                className="ui-btn ui-btn-sm ui-btn-ghost"
                                onClick={() => setTransferTarget(m)}
                              >
                                设为负责人
                              </button>
                            )}
                            <button
                              type="button"
                              className="ui-btn ui-btn-sm ui-btn-ghost"
                              style={{ color: 'var(--status-danger)' }}
                              onClick={() => setRemoveTarget(m)}
                            >
                              移出
                            </button>
                          </>
                        )}
                        {m.role !== 'owner' && !canManage && m.userId === currentUserId && (
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-ghost"
                            onClick={() => setRemoveTarget(m)}
                          >
                            退出公司
                          </button>
                        )}
                        {m.role === 'owner' && <span className="muted" style={{ fontSize: 12 }}>不可移除</span>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <AppPagination
              page={memberPaging.page}
              pageSize={memberPaging.pageSize}
              total={memberPaging.total}
              onPageChange={memberPaging.setPage}
              onPageSizeChange={memberPaging.setPageSize}
            />
          </div>
        )}
      </div>

      {(data?.invitations ?? []).length > 0 && (
        <div className="ui-card stack" style={{ gap: 12 }}>
          <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>邀请与专属链接记录</h2>
          <div className="studio-table-wrap">
            <table className="studio-table">
              <thead>
                <tr>
                  <th>方式 / 目标</th>
                  <th>预设角色</th>
                  <th>使用进度</th>
                  <th>状态</th>
                  <th>有效期至</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {invitePaging.pagedItems.map((inv) => {
                  const meta = INVITE_STATUS_LABELS[inv.status] ?? { label: inv.status, cls: 'badge-muted' };
                  return (
                    <tr key={inv.id}>
                      <td>
                        <div className="row" style={{ gap: 6 }}>
                          {inv.kind === 'direct_email' ? <Mail size={13} /> : <Link2 size={13} />}
                          <span>
                            {inv.kind === 'direct_email' ? inv.targetEmail : '专属邀请链接'}
                          </span>
                        </div>
                      </td>
                      <td>{inv.presetLabel || '自定义'}</td>
                      <td className="mono">{inv.usedCount} / {inv.maxUses}</td>
                      <td><span className={`ui-badge ${meta.cls}`}>{meta.label}</span></td>
                      <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                        {new Date(inv.expiresAt).toLocaleString()}
                      </td>
                      <td>
                        {inv.status === 'pending' && canManage ? (
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-ghost"
                            onClick={() => void handleRevokeInvite(inv.id)}
                          >
                            <Trash2 size={13} /> 撤销
                          </button>
                        ) : (
                          <span className="muted" style={{ fontSize: 12 }}>-</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <AppPagination
              page={invitePaging.page}
              pageSize={invitePaging.pageSize}
              total={invitePaging.total}
              onPageChange={invitePaging.setPage}
              onPageSizeChange={invitePaging.setPageSize}
            />
          </div>
        </div>
      )}

      {/* Dual-mode invite modal */}
      {inviteOpen && (
        <div className="modal-backdrop" onClick={() => setInviteOpen(false)} role="dialog" aria-modal="true" aria-label="邀请成员">
          <form className="modal-panel" onSubmit={handleCreateInvite} onClick={(e) => e.stopPropagation()} style={{ maxWidth: 680 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h2 style={{ margin: 0, fontSize: 'var(--text-reading)' }}>邀请同事加入 {enterprise.name}</h2>
              <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" aria-label="关闭" onClick={() => setInviteOpen(false)}>
                <X size={16} />
              </button>
            </div>

            <div className="seg-tabs" style={{ alignSelf: 'flex-start' }}>
              <button
                type="button"
                className={`seg-tab ${inviteMode === 'direct_email' ? 'active' : ''}`}
                onClick={() => {
                  setInviteMode('direct_email');
                  setGeneratedUrl('');
                }}
              >
                站内邮箱邀请
              </button>
              <button
                type="button"
                className={`seg-tab ${inviteMode === 'share_link' ? 'active' : ''}`}
                onClick={() => {
                  setInviteMode('share_link');
                  setGeneratedUrl('');
                }}
              >
                生成邀请链接
              </button>
            </div>

            {inviteMode === 'direct_email' ? (
              <label className="ui-label">
                已注册同事邮箱
                <input
                  type="email"
                  className="ui-input"
                  required
                  placeholder="colleague@company.com"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                />
              </label>
            ) : (
              <div className="models-form-grid" style={{ gap: 10 }}>
                <label className="ui-label">
                  有效期（天）
                  <AppSelect
                    value={String(expiresInDays)}
                    onChange={(v) => setExpiresInDays(Number(v))}
                    options={[
                      { value: '1', label: '1 天' },
                      { value: '7', label: '7 天（推荐）' },
                      { value: '30', label: '30 天' },
                    ]}
                  />
                </label>
                <label className="ui-label">
                  最大使用人数
                  <input
                    type="number"
                    min={1}
                    max={100}
                    className="ui-input mono"
                    value={maxUses}
                    onChange={(e) => setMaxUses(Math.max(1, Number(e.target.value) || 1))}
                  />
                </label>
              </div>
            )}

            <div className="stack" style={{ gap: 8 }}>
              <span className="secondary" style={{ fontSize: 'var(--text-caption)', fontWeight: 600 }}>快捷角色模板</span>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                {PERMISSION_PRESETS.map((preset) => (
                  <button
                    key={preset.key}
                    type="button"
                    className={`ui-btn ui-btn-sm ${presetLabel === preset.label ? 'ui-btn-primary' : ''}`}
                    onClick={() => applyPreset(preset, setInvitePerms, setPresetLabel)}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="stack" style={{ gap: 8 }}>
              <span className="secondary" style={{ fontSize: 'var(--text-caption)', fontWeight: 600 }}>
                细粒度功能权限勾选（仅可授予自己拥有的权限）
              </span>
              <div className="models-form-grid" style={{ gap: 8 }}>
                {PERMISSION_CATALOG.map((item) => {
                  const allowed = isOwner || myPermissions.includes(item.key);
                  const checked = invitePerms.includes(item.key);
                  return (
                    <label
                      key={item.key}
                      className="ui-card-subtle row"
                      style={{
                        gap: 8,
                        flexWrap: 'nowrap',
                        opacity: allowed ? 1 : 0.5,
                        alignItems: 'flex-start',
                        cursor: allowed ? 'pointer' : 'not-allowed',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!allowed}
                        style={{ flex: 'none', width: 'auto', marginTop: 2 }}
                        onChange={() => {
                          setPresetLabel('自定义权限');
                          togglePerm(invitePerms, item.key, setInvitePerms);
                        }}
                      />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 'var(--text-caption)', fontWeight: 600 }}>{item.label}</div>
                        <div className="muted" style={{ fontSize: 11 }}>{item.desc}</div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            {generatedUrl && (
              <div className="ui-card-subtle stack" style={{ gap: 8 }}>
                <span style={{ fontSize: 'var(--text-caption)', fontWeight: 600 }}>
                  专属链接已生成（出于安全原因仅显示这一次，请立即复制发送）：
                </span>
                <div className="row" style={{ gap: 8 }}>
                  <input className="ui-input mono" readOnly value={generatedUrl} />
                  <button type="button" className="ui-btn ui-btn-sm ui-btn-primary" onClick={() => void handleCopyLink()}>
                    <Copy size={13} /> 复制
                  </button>
                </div>
              </div>
            )}

            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => setInviteOpen(false)}>关闭</button>
              <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary" disabled={inviteBusy}>
                {inviteBusy ? '处理中…' : inviteMode === 'direct_email' ? '发送站内邀请' : '生成邀请链接'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit member permissions modal */}
      {editMember && (
        <div className="modal-backdrop" onClick={() => setEditMember(null)} role="dialog" aria-modal="true" aria-label="调整成员权限">
          <form className="modal-panel" onSubmit={handleSaveEditPerms} onClick={(e) => e.stopPropagation()} style={{ maxWidth: 640 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h2 style={{ margin: 0, fontSize: 'var(--text-reading)' }}>调整权限 · {editMember.displayName}</h2>
              <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" aria-label="关闭" onClick={() => setEditMember(null)}>
                <X size={16} />
              </button>
            </div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {PERMISSION_PRESETS.map((preset) => (
                <button
                  key={preset.key}
                  type="button"
                  className="ui-btn ui-btn-sm"
                  onClick={() => applyPreset(preset, setEditPerms)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="models-form-grid" style={{ gap: 8 }}>
              {PERMISSION_CATALOG.map((item) => {
                const allowed = isOwner || myPermissions.includes(item.key);
                return (
                  <label
                    key={item.key}
                    className="ui-card-subtle row"
                    style={{
                      gap: 8,
                      flexWrap: 'nowrap',
                      opacity: allowed ? 1 : 0.5,
                      alignItems: 'flex-start',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={editPerms.includes(item.key)}
                      disabled={!allowed}
                      style={{ flex: 'none', width: 'auto', marginTop: 2 }}
                      onChange={() => togglePerm(editPerms, item.key, setEditPerms)}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 'var(--text-caption)', fontWeight: 600 }}>{item.label}</div>
                      <div className="muted" style={{ fontSize: 11 }}>{item.desc}</div>
                    </div>
                  </label>
                );
              })}
            </div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => setEditMember(null)}>取消</button>
              <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary">保存权限</button>
            </div>
          </form>
        </div>
      )}

      <ConfirmModal
        open={Boolean(removeTarget)}
        title={removeTarget?.userId === currentUserId ? '确认退出该公司？' : `移出成员「${removeTarget?.displayName ?? ''}」？`}
        description="移出后该账号将无法继续访问本公司的产品档案、推广稿与数据复盘，历史审计记录完整保留。"
        confirmText="确认"
        defaultReason={removeTarget?.userId === currentUserId ? '成员主动退出' : '负责人移出成员'}
        danger
        onClose={() => setRemoveTarget(null)}
        onConfirm={async () => {
          await handleConfirmRemove();
        }}
      />

      <ConfirmModal
        open={Boolean(transferTarget)}
        title={`转让负责人给「${transferTarget?.displayName ?? ''}」？`}
        description={`转让后对方将成为唯一负责人，你的身份将调整为拥有全部 ${ALL_PERMISSIONS.length} 项权限的管理员。`}
        confirmText="确认转让"
        defaultReason="负责人主动交接"
        onClose={() => setTransferTarget(null)}
        onConfirm={async () => {
          await handleConfirmTransfer();
        }}
      />

      {(canManage || isOwner) && (
        <div className="ui-card stack" style={{ gap: 14 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>公司基础设置与安全操作</h2>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 'var(--text-caption)' }}>
              管理员与负责人可修改公司展示名称；仅负责人可执行彻底删除操作。
            </p>
          </div>

          <form className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }} onSubmit={(e) => void handleRenameCompany(e)}>
            <label className="ui-label" style={{ flex: '1 1 260px', minWidth: 0 }}>
              AI 公司名称
              <input
                className="ui-input"
                required
                maxLength={80}
                value={companyNameDraft}
                onChange={(e) => setCompanyNameDraft(e.target.value)}
              />
            </label>
            <button
              type="submit"
              className="ui-btn ui-btn-sm ui-btn-primary"
              disabled={companySaving || !companyNameDraft.trim() || companyNameDraft.trim() === enterprise.name}
            >
              <Save size={13} /> {companySaving ? '保存中…' : '保存名称'}
            </button>
          </form>

          {isOwner && (
            <div
              className="ui-card-subtle row"
              style={{
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 12,
                borderColor: 'color-mix(in srgb, var(--status-danger) 35%, transparent)',
              }}
            >
              <div className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
                <AlertTriangle size={16} style={{ color: 'var(--status-danger)', flex: 'none', marginTop: 2 }} />
                <div>
                  <strong style={{ fontSize: 'var(--text-support)', color: 'var(--status-danger)' }}>
                    彻底删除 AI 公司
                  </strong>
                  <div className="muted" style={{ fontSize: 'var(--text-caption)', marginTop: 2 }}>
                    将同时停止关联运行容器、清理私有存储文件并永久移除该公司的全部数据，操作不可撤销。
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-danger"
                onClick={() => setDeleteCompanyOpen(true)}
              >
                <Trash2 size={13} /> 删除公司
              </button>
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={deleteCompanyOpen}
        title={`彻底删除公司「${enterprise.name}」`}
        description="此操作不可恢复！将销毁本公司的成员权限、聊天记录、推广活动、L1/L2/L4 知识资产及私有文件。"
        confirmLabel="我已了解风险，确认删除"
        danger
        requireTypedText={enterprise.name}
        requireTypedLabel={`请输入完整公司名称「${enterprise.name}」以解锁删除`}
        onClose={() => setDeleteCompanyOpen(false)}
        onConfirm={handleDeleteCompany}
      />
    </div>
  );
}
