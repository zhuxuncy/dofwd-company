import {
  Archive,
  Bot,
  Keyboard,
  Lock,
  LogOut,
  MessageSquare,
  Palette,
  RotateCcw,
  Shield,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { PetSettingsPanel } from '@dofwd-company/pet-engine';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { EnterprisePetAdapter } from '../components/pet/EnterprisePetAdapter';
import { Link } from 'react-router';
import {
  apiRequest,
  type EnterpriseSummary,
  type TaskThreadSummary,
  type UserInfo,
} from '../api/client';
import { InlineLoader } from '../components/AppLoading';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useToast } from '../components/ToastProvider';

export type SettingsTab = 'appearance' | 'pet' | 'history' | 'account' | 'shortcuts';

type HistoryFilter = 'all' | 'active' | 'archived';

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

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function SettingsModal({
  open,
  initialTab = 'appearance',
  user,
  enterprise,
  theme,
  accent,
  petVisible,
  onTogglePetVisible,
  onPetChanged,
  onThreadsChanged,
  onChangeTheme,
  onChangeAccent,
  onLogout,
  onClose,
}: {
  open: boolean;
  initialTab?: SettingsTab;
  user: UserInfo;
  enterprise?: EnterpriseSummary | null;
  theme: 'light' | 'dark' | 'system';
  accent: string;
  petVisible?: boolean;
  onTogglePetVisible?: (visible: boolean) => void;
  onPetChanged?: () => void;
  onThreadsChanged?: () => Promise<void> | void;
  onChangeTheme: (t: 'light' | 'dark' | 'system') => void;
  onChangeAccent: (a: string) => void;
  onLogout: () => Promise<void>;
  onClose: () => void;
}) {
  const { notify } = useToast();
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [threads, setThreads] = useState<TaskThreadSummary[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all');
  const [confirmState, setConfirmState] = useState<
    | { kind: 'single'; thread: TaskThreadSummary }
    | { kind: 'bulk'; scope: 'archived' | 'active'; count: number }
    | null
  >(null);
  const [archiveLinkedDrafts, setArchiveLinkedDrafts] = useState(false);

  useEffect(() => {
    if (confirmState) {
      setArchiveLinkedDrafts(false);
    }
  }, [confirmState]);

  const petAdapter = useMemo(
    () => (enterprise ? new EnterprisePetAdapter({ enterpriseId: enterprise.id, mode: 'web_overlay' }) : null),
    [enterprise?.id],
  );

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  const loadAllThreads = useCallback(async () => {
    if (!enterprise) return;
    setLoadingThreads(true);
    try {
      const res = await apiRequest<{ threads: TaskThreadSummary[] }>(
        `/api/enterprises/${enterprise.id}/threads?includeArchived=1`,
      );
      setThreads(res.threads);
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载历史对话失败', 'error');
    } finally {
      setLoadingThreads(false);
    }
  }, [enterprise, notify]);

  useEffect(() => {
    if (open && tab === 'history' && enterprise) {
      void loadAllThreads();
    }
  }, [open, tab, enterprise, loadAllThreads]);

  const activeThreads = useMemo(() => threads.filter((t) => !t.archivedAt), [threads]);
  const archivedThreads = useMemo(() => threads.filter((t) => Boolean(t.archivedAt)), [threads]);

  const manageableActiveCount = useMemo(() => {
    if (!enterprise) return 0;
    const isAdmin = enterprise.role === 'owner' || enterprise.role === 'admin';
    return activeThreads.filter((t) => isAdmin || t.ownerUserId === user.id).length;
  }, [enterprise, activeThreads, user.id]);

  const manageableArchivedCount = useMemo(() => {
    if (!enterprise) return 0;
    const isAdmin = enterprise.role === 'owner' || enterprise.role === 'admin';
    return archivedThreads.filter((t) => isAdmin || t.ownerUserId === user.id).length;
  }, [enterprise, archivedThreads, user.id]);

  const visibleThreads = useMemo(() => {
    if (historyFilter === 'active') return activeThreads;
    if (historyFilter === 'archived') return archivedThreads;
    return threads;
  }, [historyFilter, threads, activeThreads, archivedThreads]);

  async function handleToggleArchive(thread: TaskThreadSummary, archive: boolean) {
    if (!enterprise) return;
    setBusyId(thread.id);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/threads/${thread.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ archived: archive }),
      });
      await loadAllThreads();
      await onThreadsChanged?.();
      notify(archive ? '已归档对话' : '已恢复对话', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '操作失败', 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function handleConfirmDelete() {
    if (!enterprise || !confirmState) return;
    const formatCleanupSuffix = (archivedCampaignCount: number, deletedVideoDraftCount: number) => {
      const parts: string[] = [];
      if (archivedCampaignCount > 0) parts.push(`归档 ${archivedCampaignCount} 个未发布推广活动`);
      if (deletedVideoDraftCount > 0) parts.push(`清理 ${deletedVideoDraftCount} 个未渲染视频草稿`);
      return parts.length > 0 ? `，并${parts.join('、')}` : '';
    };
    if (confirmState.kind === 'single') {
      const query = archiveLinkedDrafts ? '?archiveLinkedDrafts=1' : '';
      const res = await apiRequest<{
        deletedId: string;
        archivedCampaignCount?: number;
        deletedVideoDraftCount?: number;
      }>(`/api/enterprises/${enterprise.id}/threads/${confirmState.thread.id}${query}`, {
        method: 'DELETE',
      });
      notify(
        `已永久删除对话${formatCleanupSuffix(res.archivedCampaignCount ?? 0, res.deletedVideoDraftCount ?? 0)}`,
        'success',
      );
    } else {
      const res = await apiRequest<{
        deletedCount: number;
        archivedCampaignCount?: number;
        deletedVideoDraftCount?: number;
      }>(`/api/enterprises/${enterprise.id}/threads/bulk-delete`, {
        method: 'POST',
        body: JSON.stringify({ scope: confirmState.scope, archiveLinkedDrafts }),
      });
      const suffix = formatCleanupSuffix(
        res.archivedCampaignCount ?? 0,
        res.deletedVideoDraftCount ?? 0,
      );
      notify(
        confirmState.scope === 'archived'
          ? `已永久删除 ${res.deletedCount} 条已归档对话${suffix}`
          : `已永久删除 ${res.deletedCount} 条未归档对话${suffix}`,
        'success',
      );
    }
    await loadAllThreads();
    await onThreadsChanged?.();
  }

  if (!open) return null;

  const isOwnerOrAdmin = enterprise?.role === 'owner' || enterprise?.role === 'admin';

  return (
    <>
      <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="偏好设置">
        <div
          className="settings-modal"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="settings-header">
            <h1 style={{ margin: 0, fontSize: 'var(--text-reading)', fontWeight: 700 }}>偏好设置</h1>
            <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" aria-label="关闭设置" onClick={onClose}>
              <X size={18} />
            </button>
          </div>

          <div className="settings-body">
            <div className="settings-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'appearance'}
                className={`settings-tab-btn ${tab === 'appearance' ? 'active' : ''}`}
                onClick={() => setTab('appearance')}
              >
                <Palette size={16} /> 外观与主题
              </button>
              {enterprise && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'pet'}
                  className={`settings-tab-btn ${tab === 'pet' ? 'active' : ''}`}
                  onClick={() => setTab('pet')}
                >
                  <Bot size={16} /> 伴随宠物
                </button>
              )}
              {enterprise && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'history'}
                  className={`settings-tab-btn ${tab === 'history' ? 'active' : ''}`}
                  onClick={() => setTab('history')}
                >
                  <MessageSquare size={16} /> 历史对话
                </button>
              )}
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'account'}
                className={`settings-tab-btn ${tab === 'account' ? 'active' : ''}`}
                onClick={() => setTab('account')}
              >
                <Shield size={16} /> 账号与安全
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'shortcuts'}
                className={`settings-tab-btn ${tab === 'shortcuts' ? 'active' : ''}`}
                onClick={() => setTab('shortcuts')}
              >
                <Keyboard size={16} /> 快捷键
              </button>
            </div>

            <div className="settings-content">
              {tab === 'appearance' && (
                <>
                  <div className="stack" style={{ gap: 10 }}>
                    <div>
                      <div style={{ fontWeight: 600 }}>界面外观</div>
                      <div className="muted" style={{ fontSize: 'var(--text-caption)' }}>切换浅色、深色或跟随系统外观。</div>
                    </div>
                    <div className="seg-tabs" style={{ alignSelf: 'flex-start' }}>
                      {THEMES.map((item) => (
                        <button
                          key={item.key}
                          type="button"
                          className={`seg-tab ${theme === item.key ? 'active' : ''}`}
                          onClick={() => onChangeTheme(item.key)}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="stack" style={{ gap: 10 }}>
                    <div>
                      <div style={{ fontWeight: 600 }}>系统强调色</div>
                      <div className="muted" style={{ fontSize: 'var(--text-caption)' }}>沿用 macOS 风格强调色系，保存在本机浏览器。</div>
                    </div>
                    <div className="row" style={{ gap: 10 }}>
                      {ACCENTS.map((item) => (
                        <button
                          key={item.key}
                          type="button"
                          className="ui-btn ui-btn-sm"
                          style={{
                            borderColor: accent === item.key ? item.color : undefined,
                            boxShadow: accent === item.key ? `0 0 0 2px color-mix(in srgb, ${item.color} 22%, transparent)` : undefined,
                          }}
                          onClick={() => onChangeAccent(item.key)}
                        >
                          <span
                            style={{
                              width: 12,
                              height: 12,
                              borderRadius: '50%',
                              background: item.color,
                              display: 'inline-block',
                            }}
                          />
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {tab === 'pet' && enterprise && petAdapter && (
                <PetSettingsPanel
                  adapter={petAdapter}
                  petVisible={petVisible ?? true}
                  onTogglePetVisible={(next) => onTogglePetVisible?.(next)}
                  onChanged={onPetChanged}
                />
              )}

              {tab === 'history' && enterprise && (
                <div className="stack" style={{ gap: 12, minHeight: 0 }}>
                  <div>
                    <div style={{ fontWeight: 600 }}>历史对话管理</div>
                    <div className="muted" style={{ fontSize: 'var(--text-caption)', marginTop: 2 }}>
                      管理「{enterprise.name}」下可操作的未归档与已归档对话记录，支持归档、恢复或永久删除。
                    </div>
                  </div>

                  <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <div className="seg-tabs">
                      <button
                        type="button"
                        className={`seg-tab ${historyFilter === 'all' ? 'active' : ''}`}
                        onClick={() => setHistoryFilter('all')}
                      >
                        全部 ({threads.length})
                      </button>
                      <button
                        type="button"
                        className={`seg-tab ${historyFilter === 'active' ? 'active' : ''}`}
                        onClick={() => setHistoryFilter('active')}
                      >
                        未归档 ({activeThreads.length})
                      </button>
                      <button
                        type="button"
                        className={`seg-tab ${historyFilter === 'archived' ? 'active' : ''}`}
                        onClick={() => setHistoryFilter('archived')}
                      >
                        已归档 ({archivedThreads.length})
                      </button>
                    </div>

                    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm ui-btn-danger"
                        disabled={manageableArchivedCount === 0}
                        onClick={() =>
                          setConfirmState({
                            kind: 'bulk',
                            scope: 'archived',
                            count: manageableArchivedCount,
                          })
                        }
                      >
                        <Trash2 size={13} /> 删除已归档 ({manageableArchivedCount})
                      </button>
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm ui-btn-danger"
                        disabled={manageableActiveCount === 0}
                        onClick={() =>
                          setConfirmState({
                            kind: 'bulk',
                            scope: 'active',
                            count: manageableActiveCount,
                          })
                        }
                      >
                        <Trash2 size={13} /> 删除未归档 ({manageableActiveCount})
                      </button>
                    </div>
                  </div>

                  {loadingThreads ? (
                    <div className="muted" style={{ fontSize: 13, padding: '16px 0' }}>
                      <InlineLoader label="正在加载历史对话…" />
                    </div>
                  ) : visibleThreads.length === 0 ? (
                    <div className="ui-card-subtle muted" style={{ fontSize: 13, padding: 16, textAlign: 'center' }}>
                      当前分类下没有对话记录。
                    </div>
                  ) : (
                    <div className="stack" style={{ gap: 6, maxHeight: 340, overflowY: 'auto', paddingRight: 2 }}>
                      {visibleThreads.map((t) => {
                        const canManage = Boolean(isOwnerOrAdmin || t.ownerUserId === user.id);
                        const isArchived = Boolean(t.archivedAt);
                        return (
                          <div
                            key={t.id}
                            className="ui-card-subtle row"
                            style={{
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 10,
                              padding: '10px 12px',
                              flexWrap: 'wrap',
                            }}
                          >
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                                <strong
                                  style={{
                                    fontSize: 13,
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                    maxWidth: 'min(300px, 100%)',
                                  }}
                                  title={t.title}
                                >
                                  {t.title}
                                </strong>
                                <span className={`ui-badge ${t.visibility === 'team' ? 'badge-brand' : 'badge-muted'}`}>
                                  {t.visibility === 'team' ? (
                                    <>
                                      <Users size={10} /> 团队共享
                                    </>
                                  ) : (
                                    <>
                                      <Lock size={10} /> 仅自己
                                    </>
                                  )}
                                </span>
                                <span className={`ui-badge ${isArchived ? 'badge-muted' : 'badge-active'}`}>
                                  {isArchived ? '已归档' : '未归档'}
                                </span>
                              </div>
                              <div className="muted" style={{ fontSize: 11.5, marginTop: 3 }}>
                                更新于 {formatShortTime(t.updatedAt)}
                              </div>
                            </div>

                            {canManage && (
                              <div className="row" style={{ gap: 6, flex: 'none' }}>
                                <button
                                  type="button"
                                  className="ui-btn ui-btn-sm ui-btn-ghost"
                                  disabled={busyId === t.id}
                                  onClick={() => void handleToggleArchive(t, !isArchived)}
                                >
                                  {isArchived ? <RotateCcw size={13} /> : <Archive size={13} />}
                                  {isArchived ? '恢复' : '归档'}
                                </button>
                                <button
                                  type="button"
                                  className="ui-btn ui-btn-sm ui-btn-danger"
                                  disabled={busyId === t.id}
                                  onClick={() => setConfirmState({ kind: 'single', thread: t })}
                                >
                                  <Trash2 size={13} /> 删除
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {tab === 'account' && (
                <>
                  <div className="ui-card-subtle row" style={{ justifyContent: 'space-between' }}>
                    <div className="row" style={{ gap: 12 }}>
                      <span className="shell-user-avatar" style={{ width: 38, height: 38, fontSize: 15 }}>
                        {user.displayName.slice(0, 1).toUpperCase()}
                      </span>
                      <div>
                        <div style={{ fontWeight: 600 }}>{user.displayName}</div>
                        <div className="muted" style={{ fontSize: 'var(--text-caption)' }}>{user.email}</div>
                      </div>
                    </div>
                    <span className="ui-badge badge-active">已登录</span>
                  </div>

                  <div className="ui-card-subtle stack" style={{ gap: 8 }}>
                    <div style={{ fontWeight: 600 }}>独立平台管理后台</div>
                    <p className="muted" style={{ margin: 0, fontSize: 'var(--text-caption)' }}>
                      平台管理使用完全独立的 Cookie 与 Redis 会话，访问后台需重新完成管理员登录。
                    </p>
                    <Link
                      to="/admin/login"
                      className="ui-btn ui-btn-sm"
                      style={{ alignSelf: 'flex-start' }}
                      onClick={onClose}
                    >
                      打开管理员登录入口
                    </Link>
                  </div>

                  <div>
                    <button type="button" className="ui-btn ui-btn-danger ui-btn-sm" onClick={() => void onLogout()}>
                      <LogOut size={14} /> 退出当前账号
                    </button>
                  </div>
                </>
              )}

              {tab === 'shortcuts' && (
                <div className="stack" style={{ gap: 10 }}>
                  <div style={{ fontWeight: 600 }}>键盘快捷键</div>
                  <div className="ui-card-subtle row" style={{ justifyContent: 'space-between' }}>
                    <span>快速跳转与搜索</span>
                    <span className="kbd">⌘ K</span>
                  </div>
                  <div className="ui-card-subtle row" style={{ justifyContent: 'space-between' }}>
                    <span>折叠 / 展开左侧栏</span>
                    <span className="kbd">⌘ B</span>
                  </div>
                  <div className="ui-card-subtle row" style={{ justifyContent: 'space-between' }}>
                    <span>独立紧急停派 / 接管</span>
                    <span className="kbd">⌘ .</span>
                  </div>
                  <div className="ui-card-subtle row" style={{ justifyContent: 'space-between' }}>
                    <span>关闭当前抽屉或弹窗</span>
                    <span className="kbd">Esc</span>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(confirmState)}
        danger
        title={
          confirmState?.kind === 'single'
            ? '永久删除对话？'
            : confirmState?.scope === 'archived'
              ? '永久删除全部已归档对话？'
              : '永久删除全部未归档对话？'
        }
        description={
          confirmState?.kind === 'single'
            ? `确认永久删除对话「${confirmState.thread.title}」吗？删除后无法恢复（已关联的推广活动和视频项目会保留）。`
            : confirmState?.scope === 'archived'
              ? `将永久删除 ${confirmState.count} 条已归档对话记录，删除后无法恢复。`
              : `将永久删除 ${confirmState?.count ?? 0} 条未归档对话记录，删除后无法恢复（已关联的推广活动和视频项目会保留）。`
        }
        confirmLabel="永久删除"
        extraContent={
          <label
            className="row"
            style={{ gap: 8, alignItems: 'flex-start', fontSize: 12.5, cursor: 'pointer' }}
          >
            <input
              type="checkbox"
              checked={archiveLinkedDrafts}
              onChange={(e) => setArchiveLinkedDrafts(e.target.checked)}
              style={{ marginTop: 2 }}
            />
            <span>
              同时归档关联的未发布推广活动草稿（并清理未渲染的视频草稿）
              <span className="muted" style={{ display: 'block', marginTop: 2, fontSize: 11.5 }}>
                已发布的推广活动和已渲染成片的视频项目不会受影响；默认不勾选。
              </span>
            </span>
          </label>
        }
        onClose={() => setConfirmState(null)}
        onConfirm={handleConfirmDelete}
      />
    </>
  );
}
