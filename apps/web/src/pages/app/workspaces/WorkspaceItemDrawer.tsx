import {
  ArrowUpRight,
  BookOpenCheck,
  Download,
  Globe2,
  Lock,
  Paperclip,
  Save,
  Send,
  Share2,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  apiRequest,
  apiUploadBinary,
  type AiRoleKey,
  type EnterpriseSummary,
  type TaskThreadSummary,
  type WorkspaceDirectoryEntry,
  type WorkspaceItemRecord,
  type WorkspaceItemType,
  type WorkspaceVisibility,
} from '../../../api/client';
import { AppSelect } from '../../../components/AppSelect';
import { ConfirmModal } from '../../../components/ConfirmModal';
import { DetailDrawer } from '../../../components/DetailDrawer';
import { useToast } from '../../../components/ToastProvider';
import { hasAnyPermission, hasPermission } from '../../../lib/permissions';

export const ITEM_TYPE_LABELS: Record<WorkspaceItemType, string> = {
  note: '工作笔记',
  positioning_brief: '定位简报',
  copy_draft: '文案草稿',
  visual_asset: '视觉资产',
  growth_plan: '增长方案',
  review_report: '复盘报告',
  file_pack: '素材附件包',
};

export const VISIBILITY_META: Record<
  WorkspaceVisibility,
  { label: string; badge: string; desc: string }
> = {
  private: {
    label: '仅自己可见',
    badge: 'badge-muted',
    desc: '默认私有：仅条目所有者（或 AI 触发人）与公司负责人可见。',
  },
  shared: {
    label: '定向共享',
    badge: 'badge-draft',
    desc: '仅向你勾选的本公司真人成员与 AI 角色开放。',
  },
  enterprise: {
    label: '全公司公开',
    badge: 'badge-active',
    desc: '公司内所有正式成员均可阅读与下载附件。',
  },
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function WorkspaceItemDrawer({
  enterprise,
  item,
  directory,
  onClose,
  onChanged,
  onDeleted,
}: {
  enterprise: EnterpriseSummary;
  item: WorkspaceItemRecord | null;
  directory: WorkspaceDirectoryEntry[];
  onClose: () => void;
  onChanged: (updated: WorkspaceItemRecord) => void;
  onDeleted: (deletedId: string) => void;
}) {
  const { notify } = useToast();
  const navigate = useNavigate();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [itemType, setItemType] = useState<WorkspaceItemType>('note');
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [content, setContent] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [visibility, setVisibility] = useState<WorkspaceVisibility>('private');
  const [targetUserIds, setTargetUserIds] = useState<string[]>([]);
  const [targetRoleKeys, setTargetRoleKeys] = useState<AiRoleKey[]>([]);
  const [shareNote, setShareNote] = useState('');

  const [saving, setSaving] = useState(false);
  const [sharingBusy, setSharingBusy] = useState(false);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [fileDeleteTarget, setFileDeleteTarget] = useState<{ id: string; filename: string } | null>(null);

  // Send to task thread modal
  const [sendOpen, setSendOpen] = useState(false);
  const [threadsList, setThreadsList] = useState<TaskThreadSummary[]>([]);
  const [sendTarget, setSendTarget] = useState('new');
  const [sendNote, setSendNote] = useState('');
  const [sendBusy, setSendBusy] = useState(false);

  // Promote to L3 knowledge modal
  const [promoteOpen, setPromoteOpen] = useState(false);
  const [promoteCategory, setPromoteCategory] = useState<'industry' | 'competitor' | 'channel_rule' | 'brand_guide' | 'methodology'>('industry');
  const [promoteRoleKeys, setPromoteRoleKeys] = useState<AiRoleKey[]>(['role_a07', 'role_a04']);
  const [promoteBusy, setPromoteBusy] = useState(false);

  useEffect(() => {
    if (!item) return;
    setItemType(item.itemType);
    setTitle(item.title);
    setSummary(item.summary);
    setContent(item.content);
    setTagsText(item.tags.join(', '));
    setVisibility(item.visibility);
    setTargetUserIds(
      item.shares.filter((s) => s.targetType === 'human' && s.targetUserId).map((s) => s.targetUserId!),
    );
    setTargetRoleKeys(
      item.shares.filter((s) => s.targetType === 'ai_role' && s.targetRoleKey).map((s) => s.targetRoleKey!),
    );
    setShareNote(item.shares.find((s) => s.note)?.note ?? '');
  }, [item?.id, item?.updatedAt]);

  if (!item) return null;

  const canCreateCampaign = hasAnyPermission(enterprise, ['campaign:create']);
  const canEditProduct = hasPermission(enterprise, 'product:edit');
  const humanTargets = directory.filter(
    (entry) => entry.ownerType === 'human' && entry.ownerId !== item.ownerUserId,
  );
  const aiTargets = directory.filter((entry) => entry.ownerType === 'ai_role');

  async function openSendToThread() {
    setSendOpen(true);
    setSendNote('');
    setSendTarget('new');
    try {
      const res = await apiRequest<{ threads: TaskThreadSummary[] }>(
        `/api/enterprises/${enterprise.id}/threads`,
      );
      setThreadsList(res.threads.filter((t) => !t.archivedAt));
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载任务线程失败', 'error');
    }
  }

  async function handleSendToThread(e: React.FormEvent) {
    e.preventDefault();
    if (!item || !sendTarget) return;
    setSendBusy(true);
    try {
      const promptText = `请读取并处理我的工作空间条目「${item.title}」（itemId: ${item.id}）${
        sendNote.trim() ? `：${sendNote.trim()}` : '，帮我整理要点并给出下一步建议。'
      }`;
      if (sendTarget === 'new') {
        try {
          sessionStorage.setItem(
            'dc-thread-seed:new',
            JSON.stringify({
              title: item.title.slice(0, 48) || '文件处理',
              prompt: promptText,
            }),
          );
        } catch {
          // Ignore storage errors and still navigate to the workbench.
        }
        setSendOpen(false);
        onClose();
        notify('正在新建任务线程…', 'success');
        navigate(`/app/c/${enterprise.id}?newThread=1`);
        return;
      }
      try {
        sessionStorage.setItem(`dc-thread-seed:${sendTarget}`, promptText);
      } catch {
        // Ignore storage errors and still navigate to the thread.
      }
      setSendOpen(false);
      onClose();
      notify('已跳转到任务线程', 'success');
      navigate(`/app/c/${enterprise.id}?thread=${sendTarget}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '发送失败', 'error');
    } finally {
      setSendBusy(false);
    }
  }

  async function handlePromoteKnowledge(e: React.FormEvent) {
    e.preventDefault();
    if (!item || promoteRoleKeys.length === 0) return;
    setPromoteBusy(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/workspaces/items/${item.id}/promote-knowledge`, {
        method: 'POST',
        body: JSON.stringify({
          category: promoteCategory,
          roleKeys: promoteRoleKeys,
          title: item.title,
          summary: item.summary,
        }),
      });
      setPromoteOpen(false);
      notify('已沉淀为公司 L3 知识库文档', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '沉淀失败', 'error');
    } finally {
      setPromoteBusy(false);
    }
  }

  function toggleUser(userId: string) {
    setTargetUserIds((prev) => (prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]));
  }

  function toggleRole(roleKey: AiRoleKey) {
    setTargetRoleKeys((prev) => (prev.includes(roleKey) ? prev.filter((rk) => rk !== roleKey) : [...prev, roleKey]));
  }

  async function handleSaveContent(e: React.FormEvent) {
    e.preventDefault();
    if (!item) return;
    setSaving(true);
    try {
      const tags = tagsText
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 12);
      const res = await apiRequest<{ item: WorkspaceItemRecord }>(
        `/api/enterprises/${enterprise.id}/workspaces/items/${item.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            itemType,
            title: title.trim(),
            summary: summary.trim(),
            content,
            tags,
          }),
        },
      );
      onChanged(res.item);
      notify('条目内容已保存', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveSharing() {
    if (!item) return;
    if (visibility === 'shared' && targetUserIds.length === 0 && targetRoleKeys.length === 0) {
      notify('定向共享至少需要选择 1 位真人成员或 1 位 AI 员工', 'error');
      return;
    }
    setSharingBusy(true);
    try {
      const res = await apiRequest<{ item: WorkspaceItemRecord }>(
        `/api/enterprises/${enterprise.id}/workspaces/items/${item.id}/sharing`,
        {
          method: 'PUT',
          body: JSON.stringify({
            visibility,
            targetUserIds: visibility === 'shared' ? targetUserIds : [],
            targetRoleKeys: visibility === 'private' ? [] : targetRoleKeys,
            note: shareNote.trim() || undefined,
          }),
        },
      );
      onChanged(res.item);
      notify(
        visibility === 'private'
          ? '已收回共享，恢复为仅自己可见'
          : visibility === 'enterprise'
            ? '已设为全公司公开'
            : '已更新定向共享对象',
        'success',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新共享设置失败', 'error');
    } finally {
      setSharingBusy(false);
    }
  }

  async function handleUploadFile(file: File | null) {
    if (!file || !item) return;
    setUploadBusy(true);
    try {
      await apiUploadBinary(
        `/api/enterprises/${enterprise.id}/workspaces/items/${item.id}/files`,
        file,
      );
      const refreshed = await apiRequest<{ item: WorkspaceItemRecord }>(
        `/api/enterprises/${enterprise.id}/workspaces/items/${item.id}`,
      );
      onChanged(refreshed.item);
      notify(`已上传附件 ${file.name}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '附件上传失败', 'error');
    } finally {
      setUploadBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function handleDeleteFile() {
    if (!item || !fileDeleteTarget) return;
    await apiRequest(
      `/api/enterprises/${enterprise.id}/workspaces/items/${item.id}/files/${fileDeleteTarget.id}`,
      { method: 'DELETE' },
    );
    const refreshed = await apiRequest<{ item: WorkspaceItemRecord }>(
      `/api/enterprises/${enterprise.id}/workspaces/items/${item.id}`,
    );
    onChanged(refreshed.item);
    notify(`已删除附件 ${fileDeleteTarget.filename}`, 'success');
  }

  async function handleDeleteItem() {
    if (!item) return;
    await apiRequest(`/api/enterprises/${enterprise.id}/workspaces/items/${item.id}`, {
      method: 'DELETE',
    });
    notify('已删除工作空间条目', 'success');
    onDeleted(item.id);
    onClose();
  }

  const visMeta = VISIBILITY_META[item.visibility];

  return (
    <>
      <DetailDrawer
        open={Boolean(item)}
        title={item.title}
        subtitle={`归属：${item.ownerType === 'ai_role' ? 'AI 员工 · ' : ''}${item.ownerLabel} · ${ITEM_TYPE_LABELS[item.itemType]}`}
        onClose={onClose}
      >
        <div className="stack-lg">
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <span className={`ui-badge ${visMeta.badge}`}>{visMeta.label}</span>
              <span className="ui-badge badge-muted">{ITEM_TYPE_LABELS[item.itemType]}</span>
              {item.sourceCampaignId && <span className="ui-badge badge-brand">来自推广活动</span>}
            </div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="ui-btn ui-btn-sm"
                onClick={() => void openSendToThread()}
              >
                <Send size={13} /> 发到任务线程
              </button>
              {canEditProduct && (
                <button
                  type="button"
                  className="ui-btn ui-btn-sm"
                  onClick={() => setPromoteOpen(true)}
                >
                  <BookOpenCheck size={13} /> 沉淀为知识库 (L3)
                </button>
              )}
              {canCreateCampaign && (
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-primary"
                  onClick={() => navigate(`/app/c/${enterprise.id}/campaigns?fromWorkspaceItem=${item.id}`)}
                >
                  <ArrowUpRight size={14} /> 转推广活动
                </button>
              )}
            </div>
          </div>

          <form className="ui-card stack" style={{ gap: 12 }} onSubmit={handleSaveContent}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <strong style={{ fontSize: 'var(--text-support)' }}>条目内容</strong>
              {!item.canManage && <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>只读共享</span>}
            </div>

            <div className="grid-2" style={{ gap: 10 }}>
              <label className="ui-label">
                类型
                <AppSelect
                  value={itemType}
                  disabled={!item.canManage}
                  onChange={(v) => setItemType(v as WorkspaceItemType)}
                  options={Object.entries(ITEM_TYPE_LABELS).map(([k, label]) => ({ value: k, label }))}
                />
              </label>
              <label className="ui-label">
                标签（逗号分隔）
                <input
                  className="ui-input"
                  value={tagsText}
                  disabled={!item.canManage}
                  placeholder="例如：AIRumo, 小红书, Q1"
                  onChange={(e) => setTagsText(e.target.value)}
                />
              </label>
            </div>

            <label className="ui-label">
              标题
              <input
                className="ui-input"
                required
                value={title}
                disabled={!item.canManage}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>

            <label className="ui-label">
              摘要
              <textarea
                className="ui-textarea"
                rows={2}
                value={summary}
                disabled={!item.canManage}
                onChange={(e) => setSummary(e.target.value)}
              />
            </label>

            <label className="ui-label">
              正文
              <textarea
                className="ui-textarea"
                rows={8}
                value={content}
                disabled={!item.canManage}
                onChange={(e) => setContent(e.target.value)}
              />
            </label>

            {item.canManage && (
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-ghost"
                  style={{ color: 'var(--status-danger)' }}
                  onClick={() => setDeleteOpen(true)}
                >
                  <Trash2 size={14} /> 删除条目
                </button>
                <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary" disabled={saving}>
                  <Save size={14} /> {saving ? '保存中…' : '保存内容'}
                </button>
              </div>
            )}
          </form>

          <div className="ui-card stack" style={{ gap: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <span className="row-nowrap" style={{ gap: 6, fontWeight: 600, fontSize: 'var(--text-support)' }}>
                <Share2 size={15} /> 可见范围与显式共享
              </span>
              <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                {VISIBILITY_META[visibility].desc}
              </span>
            </div>

            {item.canManage ? (
              <>
                <div className="grid-3" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className={`ui-btn ui-btn-sm ${visibility === 'private' ? 'ui-btn-primary' : ''}`}
                    onClick={() => setVisibility('private')}
                  >
                    <Lock size={13} /> 仅自己可见
                  </button>
                  <button
                    type="button"
                    className={`ui-btn ui-btn-sm ${visibility === 'shared' ? 'ui-btn-primary' : ''}`}
                    onClick={() => setVisibility('shared')}
                  >
                    <Users size={13} /> 定向共享
                  </button>
                  <button
                    type="button"
                    className={`ui-btn ui-btn-sm ${visibility === 'enterprise' ? 'ui-btn-primary' : ''}`}
                    onClick={() => setVisibility('enterprise')}
                  >
                    <Globe2 size={13} /> 全公司公开
                  </button>
                </div>

                {visibility === 'shared' && (
                  <div className="stack" style={{ gap: 10 }}>
                    <div className="stack" style={{ gap: 6 }}>
                      <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>共享给真人成员</span>
                      {humanTargets.length === 0 ? (
                        <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                          当前暂无其他真人成员，可先在「团队与治理」中邀请。
                        </span>
                      ) : (
                        <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                          {humanTargets.map((m) => {
                            const checked = targetUserIds.includes(m.ownerId);
                            return (
                              <button
                                key={m.ownerId}
                                type="button"
                                className={`ui-btn ui-btn-sm ${checked ? 'ui-btn-primary' : ''}`}
                                onClick={() => toggleUser(m.ownerId)}
                              >
                                {m.displayName}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    <div className="stack" style={{ gap: 6 }}>
                      <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                        共享给 AI 员工（仅你与获共享同事在 1v1 私聊该 AI 时自动参考，绝不泄漏给其他同事或群聊）
                      </span>
                      <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                        {aiTargets.map((ai) => {
                          const rk = ai.ownerId as AiRoleKey;
                          const checked = targetRoleKeys.includes(rk);
                          return (
                            <button
                              key={rk}
                              type="button"
                              className={`ui-btn ui-btn-sm ${checked ? 'ui-btn-primary' : ''}`}
                              onClick={() => toggleRole(rk)}
                            >
                              {ai.displayName}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <label className="ui-label">
                      共享备注（可选）
                      <input
                        className="ui-input"
                        value={shareNote}
                        placeholder="说明需要对方审阅或引用的部分"
                        onChange={(e) => setShareNote(e.target.value)}
                      />
                    </label>
                  </div>
                )}

                {visibility === 'enterprise' && (
                  <div className="stack" style={{ gap: 6 }}>
                    <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                      可选：允许以下 AI 员工在群聊与 1v1 中自动参考这份公开资料
                    </span>
                    <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                      {aiTargets.map((ai) => {
                        const rk = ai.ownerId as AiRoleKey;
                        const checked = targetRoleKeys.includes(rk);
                        return (
                          <button
                            key={rk}
                            type="button"
                            className={`ui-btn ui-btn-sm ${checked ? 'ui-btn-primary' : ''}`}
                            onClick={() => toggleRole(rk)}
                          >
                            {ai.displayName}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-primary"
                    disabled={sharingBusy}
                    onClick={() => void handleSaveSharing()}
                  >
                    {sharingBusy ? '保存中…' : '保存共享设置'}
                  </button>
                </div>
              </>
            ) : (
              <div className="stack" style={{ gap: 6 }}>
                <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                  由 {item.createdByLabel} 创建并授权共享给你。
                </span>
                {item.shares.length > 0 && (
                  <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                    {item.shares.map((s) => (
                      <span key={s.id} className="ui-badge badge-muted">
                        {s.targetType === 'ai_role' ? 'AI · ' : ''}
                        {s.targetLabel}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="ui-card stack" style={{ gap: 10 }}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <span className="row-nowrap" style={{ gap: 6, fontWeight: 600, fontSize: 'var(--text-support)' }}>
                <Paperclip size={15} /> 私有附件 ({item.files.length})
              </span>
              {item.canManage && (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    hidden
                    onChange={(e) => void handleUploadFile(e.target.files?.[0] ?? null)}
                  />
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm"
                    disabled={uploadBusy}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={13} /> {uploadBusy ? '上传中…' : '上传附件'}
                  </button>
                </>
              )}
            </div>

            {item.files.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 'var(--text-caption)' }}>
                暂无附件（支持 PDF、TXT、Markdown、CSV、JSON、PNG、JPG、WebP，单文件不超过 10MB）。
              </p>
            ) : (
              <div className="stack" style={{ gap: 6 }}>
                {item.files.map((f) => (
                  <div
                    key={f.id}
                    className="ui-card-subtle row"
                    style={{ justifyContent: 'space-between', padding: '8px 12px', gap: 8, flexWrap: 'wrap' }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 'var(--text-support)', fontWeight: 500, wordBreak: 'break-all' }}>
                        {f.filename}
                      </div>
                      <div className="muted" style={{ fontSize: 11 }}>
                        {formatBytes(f.sizeBytes)} · {f.mimeType}
                      </div>
                    </div>
                    <div className="row" style={{ gap: 6 }}>
                      <a
                        className="ui-btn ui-btn-sm"
                        href={`/api/enterprises/${enterprise.id}/workspaces/items/${item.id}/files/${f.id}/download`}
                      >
                        <Download size={13} /> 下载
                      </a>
                      {item.canManage && (
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-ghost"
                          aria-label={`删除附件 ${f.filename}`}
                          onClick={() => setFileDeleteTarget({ id: f.id, filename: f.filename })}
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </DetailDrawer>

      <ConfirmModal
        open={deleteOpen}
        title="确认删除该空间条目"
        description={`将永久删除「${item.title}」及其全部共享记录与私有附件。`}
        defaultReason="清理不再需要的工作空间草稿"
        confirmText="确认删除"
        danger
        onClose={() => setDeleteOpen(false)}
        onConfirm={handleDeleteItem}
      />

      <ConfirmModal
        open={Boolean(fileDeleteTarget)}
        title="确认删除附件"
        description={`将永久删除附件「${fileDeleteTarget?.filename ?? ''}」。`}
        defaultReason="移除旧版附件"
        confirmText="删除附件"
        danger
        onClose={() => setFileDeleteTarget(null)}
        onConfirm={handleDeleteFile}
      />

      {sendOpen && (
        <div className="modal-backdrop" onClick={() => setSendOpen(false)}>
          <form
            className="modal-panel modal-sm"
            onSubmit={handleSendToThread}
            onClick={(e) => e.stopPropagation()}
          >
            <h2 style={{ margin: 0, fontSize: 16 }}>发送到任务线程</h2>
            <label className="ui-label">
              目标线程
              <AppSelect
                value={sendTarget}
                onChange={setSendTarget}
                placeholder="请选择任务线程"
                options={[
                  { value: 'new', label: '+ 新建任务线程并交给 AI 处理' },
                  ...threadsList.map((t) => ({
                    value: t.id,
                    label: `${t.visibility === 'team' ? '共享 · ' : '私有 · '}${t.title}`,
                  })),
                ]}
              />
            </label>
            <label className="ui-label">
              附言或指令（可选）
              <textarea
                className="ui-textarea"
                rows={3}
                placeholder="例如：帮我提炼 3 个核心卖点"
                value={sendNote}
                onChange={(e) => setSendNote(e.target.value)}
              />
            </label>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => setSendOpen(false)}>
                取消
              </button>
              <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary" disabled={sendBusy || !sendTarget}>
                {sendBusy ? '跳转中…' : '立即发送'}
              </button>
            </div>
          </form>
        </div>
      )}

      {promoteOpen && (
        <div className="modal-backdrop" onClick={() => setPromoteOpen(false)}>
          <form
            className="modal-panel modal-sm"
            onSubmit={handlePromoteKnowledge}
            onClick={(e) => e.stopPropagation()}
          >
            <h2 style={{ margin: 0, fontSize: 16 }}>沉淀为公司知识库 (L3)</h2>
            <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
              将以「{item.title}」创建一条正式公司知识文档，供所选 AI 员工长期调用。
            </p>
            <label className="ui-label">
              知识分类
              <AppSelect
                value={promoteCategory}
                onChange={(v) =>
                  setPromoteCategory(
                    v as 'industry' | 'competitor' | 'channel_rule' | 'brand_guide' | 'methodology',
                  )
                }
                options={[
                  { value: 'industry', label: '行业洞察' },
                  { value: 'competitor', label: '竞品研究' },
                  { value: 'channel_rule', label: '渠道规则' },
                  { value: 'brand_guide', label: '品牌规范' },
                  { value: 'methodology', label: '方法论沉淀' },
                ]}
              />
            </label>
            <div className="stack" style={{ gap: 6 }}>
              <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>适用 AI 员工（至少选 1 位）</span>
              <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                {aiTargets.map((ai) => {
                  const rk = ai.ownerId as AiRoleKey;
                  const checked = promoteRoleKeys.includes(rk);
                  return (
                    <button
                      key={rk}
                      type="button"
                      className={`ui-btn ui-btn-sm ${checked ? 'ui-btn-primary' : ''}`}
                      onClick={() =>
                        setPromoteRoleKeys((prev) =>
                          prev.includes(rk) ? prev.filter((k) => k !== rk) : [...prev, rk],
                        )
                      }
                    >
                      {ai.displayName}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => setPromoteOpen(false)}>
                取消
              </button>
              <button
                type="submit"
                className="ui-btn ui-btn-sm ui-btn-primary"
                disabled={promoteBusy || promoteRoleKeys.length === 0}
              >
                {promoteBusy ? '入库中…' : '确认沉淀'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
