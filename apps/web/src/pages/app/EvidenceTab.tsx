import {
  ChevronDown,
  ChevronRight,
  Download,
  Paperclip,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  apiRequest,
  apiUploadBinary,
  type ControlSnapshot,
  type EnterpriseSummary,
  type EvidenceFileRecord,
  type EvidenceItemRecord,
} from '../../api/client';
import { CardGridSkeleton } from '../../components/AppLoading';
import { AppSelect } from '../../components/AppSelect';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ConfirmModal } from '../../components/ConfirmModal';
import { DetailDrawer } from '../../components/DetailDrawer';
import { useToast } from '../../components/ToastProvider';
import { hasPermission } from '../../lib/permissions';

const SOURCE_LABELS: Record<EvidenceItemRecord['sourceType'], string> = {
  claim: '卖点主张',
  document: '产品文档',
  asset: '宣传素材',
};

const EVIDENCE_STATUS_META: Record<
  EvidenceItemRecord['status'],
  { label: string; badgeClass: string; hint: string }
> = {
  active: { label: '有效', badgeClass: 'badge-active', hint: '可被推广活动与经验记忆引用' },
  pending_source: {
    label: '待补证',
    badgeClass: 'badge-warn',
    hint: '仅存档待核，补齐来源并转正为「有效」前禁止对外引用',
  },
  example_level: {
    label: '示例级',
    badgeClass: 'badge-muted',
    hint: '仅作展示示例，禁止作为普遍承诺或对外主张依据引用',
  },
  revoked: { label: '已撤回', badgeClass: 'badge-danger', hint: '已撤回，附件下载与引用已锁定' },
};

const WRITABLE_STATUS_OPTIONS: Array<{
  value: 'active' | 'pending_source' | 'example_level';
  label: string;
}> = [
  { value: 'active', label: '有效（可对外引用）' },
  { value: 'pending_source', label: '待补证（存档待核，禁引）' },
  { value: 'example_level', label: '示例级（仅示例，禁引）' },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function EvidenceTab({
  enterprise,
  snapshot,
  onChanged,
}: {
  enterprise: EnterpriseSummary;
  snapshot: ControlSnapshot;
  onChanged?: () => void;
}) {
  const { notify } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const canEdit = hasPermission(enterprise, 'product:edit');

  const [items, setItems] = useState<EvidenceItemRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [revokedOpen, setRevokedOpen] = useState(false);

  const [activeId, setActiveId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [uploadingItemId, setUploadingItemId] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<EvidenceItemRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<EvidenceItemRecord | null>(null);
  const [deleteFileTarget, setDeleteFileTarget] = useState<{ item: EvidenceItemRecord; file: EvidenceFileRecord } | null>(null);

  // Inline edit state inside detail drawer
  const [editingActive, setEditingActive] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editClaimText, setEditClaimText] = useState('');
  const [editSourceType, setEditSourceType] = useState<EvidenceItemRecord['sourceType']>('claim');
  const [editStatus, setEditStatus] = useState<'active' | 'pending_source' | 'example_level'>('active');
  const [editSaving, setEditSaving] = useState(false);

  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [claimText, setClaimText] = useState('');
  const [sourceType, setSourceType] = useState<EvidenceItemRecord['sourceType']>('claim');
  const [status, setStatus] = useState<'active' | 'pending_source' | 'example_level'>('active');
  const [projectCode, setProjectCode] = useState('');
  const [createNewVersion, setCreateNewVersion] = useState(false);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function loadEvidence() {
    setLoading(true);
    try {
      const res = await apiRequest<{ items: EvidenceItemRecord[] }>(
        `/api/enterprises/${enterprise.id}/evidence`,
      );
      setItems(res.items);
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载事实证据失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadEvidence();
  }, [enterprise.id]);

  const activeItem = useMemo(
    () => items.find((i) => i.id === activeId) ?? null,
    [items, activeId],
  );

  useEffect(() => {
    setEditingActive(false);
    if (activeItem) {
      setEditTitle(activeItem.title);
      setEditClaimText(activeItem.claimText);
      setEditSourceType(activeItem.sourceType);
      setEditStatus(activeItem.status === 'revoked' ? 'active' : activeItem.status);
    }
  }, [activeItem?.id]);

  const q = searchQuery.trim().toLowerCase();
  const activeItems = useMemo(
    () =>
      items.filter((item) => {
        if (item.status === 'revoked') return false;
        if (!q) return true;
        return (
          item.code.toLowerCase().includes(q) ||
          item.title.toLowerCase().includes(q) ||
          item.claimText.toLowerCase().includes(q)
        );
      }),
    [items, q],
  );
  const nonActiveCount = useMemo(
    () => items.filter((i) => i.status === 'pending_source' || i.status === 'example_level').length,
    [items],
  );
  const revokedItems = useMemo(
    () => items.filter((item) => item.status === 'revoked'),
    [items],
  );
  const totalFiles = items.reduce((acc, i) => acc + i.files.length, 0);

  function openNewEvidence() {
    setCode('');
    setTitle('');
    setClaimText('');
    setSourceType('claim');
    setStatus('active');
    setProjectCode('');
    setCreateNewVersion(false);
    setFormError('');
    setCreateOpen(true);
  }

  function openNewVersion(item: EvidenceItemRecord) {
    setActiveId(null);
    setCode(item.code);
    setTitle(item.title);
    setClaimText(item.claimText);
    setSourceType(item.sourceType);
    setStatus(item.status === 'revoked' ? 'active' : item.status);
    setProjectCode(item.projectCode ?? '');
    setCreateNewVersion(true);
    setFormError('');
    setCreateOpen(true);
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setFormError('');
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/evidence`, {
        method: 'POST',
        body: JSON.stringify({
          code: code.trim().toUpperCase(),
          title: title.trim(),
          claimText: claimText.trim(),
          sourceType,
          status,
          projectCode: projectCode || null,
          createNewVersion,
        }),
      });
      notify(createNewVersion ? '证据新版本已发布' : '事实证据已创建', 'success');
      setCreateOpen(false);
      await loadEvidence();
      onChanged?.();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '创建证据失败');
    } finally {
      setSubmitting(false);
    }
  }

  function triggerUpload(itemId: string) {
    setUploadingItemId(itemId);
    fileInputRef.current?.click();
  }

  async function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !uploadingItemId) return;
    try {
      await apiUploadBinary(
        `/api/enterprises/${enterprise.id}/evidence/${uploadingItemId}/files`,
        file,
      );
      notify(`已上传附件 ${file.name}`, 'success');
      await loadEvidence();
      onChanged?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : '附件上传失败', 'error');
    } finally {
      setUploadingItemId(null);
    }
  }

  async function handleRevoke(reason: string) {
    if (!revokeTarget) return;
    const res = await apiRequest<{ affectedProjectCodes: string[] }>(
      `/api/enterprises/${enterprise.id}/evidence/${revokeTarget.id}/revoke`,
      { method: 'POST', body: JSON.stringify({ reason }) },
    );
    const affectedText =
      res.affectedProjectCodes.length > 0 ? res.affectedProjectCodes.join('、') : '无关联项目';
    notify(`已撤回 ${revokeTarget.code}，受影响项目：${affectedText}`, 'success');
    setActiveId(null);
    await loadEvidence();
    onChanged?.();
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!activeItem) return;
    setEditSaving(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/evidence/${activeItem.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: editTitle.trim(),
          summary: editClaimText.trim(),
          sourceType: editSourceType,
          status: editStatus,
        }),
      });
      notify(`已更新证据 ${activeItem.code}`, 'success');
      setEditingActive(false);
      await loadEvidence();
      onChanged?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新证据失败', 'error');
    } finally {
      setEditSaving(false);
    }
  }

  async function handleDeleteEvidence() {
    if (!deleteTarget) return;
    await apiRequest(`/api/enterprises/${enterprise.id}/evidence/${deleteTarget.id}`, {
      method: 'DELETE',
    });
    notify(`已删除证据 ${deleteTarget.code}`, 'success');
    setActiveId((prev) => (prev === deleteTarget.id ? null : prev));
    await loadEvidence();
    onChanged?.();
  }

  async function handleDeleteFile() {
    if (!deleteFileTarget) return;
    await apiRequest(
      `/api/enterprises/${enterprise.id}/evidence/${deleteFileTarget.item.id}/files/${deleteFileTarget.file.id}`,
      { method: 'DELETE' },
    );
    notify(`已删除附件 ${deleteFileTarget.file.filename}`, 'success');
    await loadEvidence();
    onChanged?.();
  }

  return (
    <section id="doc-chapter-evidence" className="doc-chapter" aria-label="事实证据">
      <input
        ref={fileInputRef}
        type="file"
        style={{ display: 'none' }}
        accept=".pdf,.txt,.md,.csv,.json,.png,.jpg,.jpeg,.webp"
        onChange={(e) => void handleFileSelected(e)}
      />

      <div className="doc-chapter-head">
        <div>
          <h2 className="doc-chapter-title">
            事实证据
            <span className="doc-chapter-count">
              有效 {items.filter((i) => i.status === 'active').length} 条
              {nonActiveCount > 0 ? ` · 待核/示例 ${nonActiveCount} 条` : ''}
              {totalFiles > 0 ? ` · ${totalFiles} 附件` : ''}
            </span>
          </h2>
          <p className="doc-chapter-sub">
            AI 写稿与审校按编号引用；撤回共享证据将自动挂起依赖活动与衍生记忆。
          </p>
        </div>
        <div className="doc-chapter-actions">
          {items.length > 4 && (
            <div className="doc-compact-search">
              <Search size={12} className="tp-search-icon" />
              <input
                className="ui-input ui-input-sm"
                placeholder="筛选证据…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
          )}
          {canEdit && (
            <button type="button" className="doc-add-btn" style={{ marginLeft: 0 }} onClick={openNewEvidence}>
              <Plus size={13} /> 新增证据
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <CardGridSkeleton count={3} columns={2} label="正在加载事实证据…" />
      ) : activeItems.length === 0 ? (
        <div className="muted" style={{ fontSize: 13.5, padding: '4px 0' }}>
          {q ? '没有匹配当前筛选的有效证据。' : '暂未录入有效事实证据，点击「+ 新增证据」补充实测数据或证明材料。'}
        </div>
      ) : (
        <div className="doc-item-list">
          {activeItems.map((item) => (
            <div
              key={item.id}
              role="button"
              tabIndex={0}
              className="doc-item-row"
              onClick={() => setActiveId(item.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setActiveId(item.id);
                }
              }}
            >
              <div className="doc-item-main">
                <div className="doc-item-top">
                  <span className="mono muted" style={{ fontSize: 11.5 }}>
                    {item.code}
                  </span>
                  <span className="doc-item-title">{item.title}</span>
                  {item.status !== 'active' && (
                    <span className={`ui-badge ${EVIDENCE_STATUS_META[item.status].badgeClass}`}>
                      {EVIDENCE_STATUS_META[item.status].label}
                    </span>
                  )}
                  {item.projectCode !== null && (
                    <span className="ui-badge badge-muted">{item.projectCode}</span>
                  )}
                </div>
                <div className="doc-item-sub">{item.claimText}</div>
              </div>
              <div className="doc-item-side">
                {item.files.length > 0 && (
                  <span className="muted row-nowrap" style={{ fontSize: 11.5, gap: 3 }}>
                    <Paperclip size={11} /> {item.files.length}
                  </span>
                )}
                <ChevronRight size={14} className="muted" />
              </div>
            </div>
          ))}
        </div>
      )}

      {revokedItems.length > 0 && (
        <div>
          <button
            type="button"
            className="doc-disclosure"
            aria-expanded={revokedOpen}
            onClick={() => setRevokedOpen((v) => !v)}
          >
            <span className="doc-disclosure-left">
              {revokedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              已撤回证据（{revokedItems.length}）
            </span>
            <span className="muted" style={{ fontSize: 11.5 }}>附件下载已锁定</span>
          </button>
          {revokedOpen && (
            <div className="doc-disclosure-body">
              <div className="doc-item-list">
                {revokedItems.map((item) => (
                  <div
                    key={item.id}
                    role="button"
                    tabIndex={0}
                    className="doc-item-row is-muted"
                    onClick={() => setActiveId(item.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setActiveId(item.id);
                      }
                    }}
                  >
                    <div className="doc-item-main">
                      <div className="doc-item-top">
                        <span className="mono muted" style={{ fontSize: 11.5 }}>{item.code}</span>
                        <span className="doc-item-title">{item.title}</span>
                        <span className="ui-badge badge-danger">已撤回</span>
                      </div>
                      {item.revokedReason && (
                        <div className="doc-item-sub">撤回原因：{item.revokedReason}</div>
                      )}
                    </div>
                    <div className="doc-item-side">
                      <ChevronRight size={14} className="muted" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Evidence Detail Drawer */}
      <DetailDrawer
        open={Boolean(activeItem)}
        title={activeItem?.title ?? '证据详情'}
        subtitle={
          activeItem
            ? `${activeItem.code} · v${activeItem.version} · ${SOURCE_LABELS[activeItem.sourceType]}`
            : undefined
        }
        onClose={() => setActiveId(null)}
        footer={
          activeItem && canEdit ? (
            <>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost"
                style={{ color: 'var(--status-danger)' }}
                onClick={() => setDeleteTarget(activeItem)}
              >
                <Trash2 size={13} /> 删除
              </button>
              {activeItem.status !== 'revoked' && (
                <>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    onClick={() => setEditingActive((v) => !v)}
                  >
                    <Pencil size={13} /> {editingActive ? '取消编辑' : '编辑'}
                  </button>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    onClick={() => openNewVersion(activeItem)}
                  >
                    <RotateCcw size={13} /> 发布新版本
                  </button>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-danger"
                    onClick={() => setRevokeTarget(activeItem)}
                  >
                    <ShieldAlert size={13} /> 撤回证据
                  </button>
                </>
              )}
            </>
          ) : undefined
        }
      >
        {activeItem && (
          <>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <span className={`ui-badge ${EVIDENCE_STATUS_META[activeItem.status].badgeClass}`}>
                {EVIDENCE_STATUS_META[activeItem.status].label}
              </span>
              <span className={`ui-badge ${activeItem.projectCode === null ? 'badge-brand' : 'badge-muted'}`}>
                {activeItem.projectCode === null ? '跨项目共享' : `项目：${activeItem.projectCode}`}
              </span>
            </div>

            {activeItem.status !== 'active' && activeItem.status !== 'revoked' && (
              <div className="alert-box" style={{ fontSize: 12.5 }}>
                {EVIDENCE_STATUS_META[activeItem.status].hint}
              </div>
            )}

            {activeItem.status === 'revoked' && activeItem.revokedReason && (
              <div className="alert-box alert-error" style={{ fontSize: 12.5 }}>
                <strong>撤回原因：</strong>{activeItem.revokedReason}
              </div>
            )}

            {editingActive ? (
              <form className="ui-card-subtle stack" style={{ gap: 10 }} onSubmit={(e) => void handleSaveEdit(e)}>
                <div className="grid-2" style={{ gap: 8 }}>
                  <label className="ui-label">
                    证据标题
                    <input
                      className="ui-input"
                      required
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                    />
                  </label>
                  <label className="ui-label">
                    素材类型
                    <AppSelect
                      value={editSourceType}
                      onChange={(v) => setEditSourceType(v as EvidenceItemRecord['sourceType'])}
                      options={[
                        { value: 'claim', label: '卖点主张' },
                        { value: 'document', label: '产品文档' },
                        { value: 'asset', label: '宣传素材' },
                      ]}
                    />
                  </label>
                </div>
                <label className="ui-label">
                  证据状态（仅「有效」可被推广活动与经验记忆引用）
                  <AppSelect
                    value={editStatus}
                    onChange={(v) =>
                      setEditStatus(v as 'active' | 'pending_source' | 'example_level')
                    }
                    options={WRITABLE_STATUS_OPTIONS}
                  />
                </label>
                <label className="ui-label">
                  可核验主张 / 内容摘要
                  <textarea
                    className="ui-textarea"
                    rows={4}
                    required
                    value={editClaimText}
                    onChange={(e) => setEditClaimText(e.target.value)}
                  />
                </label>
                <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    disabled={editSaving}
                    onClick={() => setEditingActive(false)}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="ui-btn ui-btn-sm ui-btn-primary"
                    disabled={editSaving}
                  >
                    {editSaving ? '保存中…' : '保存修改'}
                  </button>
                </div>
              </form>
            ) : (
              <div className="tp-field">
                <span className="tp-field-label">可核验主张 / 内容摘要</span>
                <div
                  className="ui-card-subtle"
                  style={{ fontSize: 13.5, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}
                >
                  {activeItem.claimText}
                </div>
              </div>
            )}

            <div className="tp-field">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="tp-field-label">私有附件（{activeItem.files.length}）</span>
                {canEdit && activeItem.status !== 'revoked' && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    onClick={() => triggerUpload(activeItem.id)}
                  >
                    <Upload size={13} /> 上传附件
                  </button>
                )}
              </div>
              {activeItem.files.length === 0 ? (
                <div className="muted" style={{ fontSize: 12.5 }}>尚未上传附件文件</div>
              ) : (
                <div className="tp-list">
                  {activeItem.files.map((file) => (
                    <div key={file.id} className="tp-row" style={{ cursor: 'default' }}>
                      <div className="tp-row-main">
                        <span style={{ fontSize: 13, fontWeight: 500, wordBreak: 'break-all' }}>
                          {file.filename}
                        </span>
                        <span className="muted" style={{ fontSize: 11.5 }}>
                          {formatBytes(file.sizeBytes)} · SHA {file.sha256.slice(0, 8)}
                        </span>
                      </div>
                      <div className="row" style={{ gap: 4, flex: 'none' }}>
                        {activeItem.status === 'revoked' ? (
                          <span className="muted" style={{ fontSize: 12 }}>已锁定</span>
                        ) : (
                          <a
                            href={`/api/enterprises/${enterprise.id}/evidence/files/${file.id}/download`}
                            className="ui-btn ui-btn-sm ui-btn-ghost"
                          >
                            <Download size={13} /> 下载
                          </a>
                        )}
                        {canEdit && (
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-ghost ui-btn-icon"
                            aria-label={`删除附件 ${file.filename}`}
                            title="删除附件"
                            style={{ color: 'var(--status-danger)' }}
                            onClick={() => setDeleteFileTarget({ item: activeItem, file })}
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
          </>
        )}
      </DetailDrawer>

      {/* Create / New Version Drawer */}
      <DetailDrawer
        open={createOpen}
        title={createNewVersion ? '发布证据新版本' : '新增事实证据'}
        subtitle="填写可核验的产品参数、实测结论或对外宣传口径。"
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => setCreateOpen(false)}>
              取消
            </button>
            <button
              type="submit"
              form="evidence-create-form"
              className="ui-btn ui-btn-sm ui-btn-primary"
              disabled={submitting}
            >
              {submitting ? '保存中…' : '保存证据'}
            </button>
          </>
        }
      >
        <form id="evidence-create-form" className="stack" style={{ gap: 14 }} onSubmit={handleCreate}>
          {formError && <div className="alert-box alert-error">{formError}</div>}
          <div className="grid-2">
            <label className="ui-label">
              证据编号
              <input
                className="ui-input mono"
                required
                placeholder="EV-PRODUCT-001"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
            <label className="ui-label">
              素材类型
              <AppSelect
                value={sourceType}
                onChange={(v) => setSourceType(v as EvidenceItemRecord['sourceType'])}
                options={[
                  { value: 'claim', label: '卖点主张' },
                  { value: 'document', label: '产品文档' },
                  { value: 'asset', label: '宣传素材' },
                ]}
              />
            </label>
          </div>
          <label className="ui-label">
            证据标题
            <input
              className="ui-input"
              required
              placeholder="例如：续航能力第三方实测报告"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label className="ui-label">
            证据状态
            <AppSelect
              value={status}
              onChange={(v) => setStatus(v as 'active' | 'pending_source' | 'example_level')}
              options={WRITABLE_STATUS_OPTIONS}
            />
          </label>
          <label className="ui-label">
            适用作用域
            <AppSelect
              value={projectCode}
              onChange={setProjectCode}
              options={[
                { value: '', label: '跨项目共享（撤证影响全部项目）' },
                ...snapshot.projects.map((p) => ({
                  value: p.code,
                  label: `仅项目：${p.name} (${p.code})`,
                })),
              ]}
            />
          </label>
          <label className="ui-label">
            证据主张 / 内容摘要
            <textarea
              className="ui-textarea"
              rows={5}
              required
              placeholder="填写可核验的产品参数、实测结论或对外宣传口径…"
              value={claimText}
              onChange={(e) => setClaimText(e.target.value)}
            />
          </label>
          <label className="row-nowrap" style={{ gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={createNewVersion}
              onChange={(e) => setCreateNewVersion(e.target.checked)}
            />
            <span>若编号已存在，自动递增发布为新版本</span>
          </label>
        </form>
      </DetailDrawer>

      <ConfirmModal
        open={Boolean(revokeTarget)}
        title={`撤回证据 ${revokeTarget?.code ?? ''}`}
        description={
          revokeTarget?.projectCode === null
            ? '该证据为跨项目共享证据。撤回后将发布级联撤证事件影响企业全部项目，并立即阻断所有私有附件下载。'
            : `撤回后将影响项目「${revokeTarget?.projectCode ?? ''}」，并立即阻断该条目的私有附件下载。`
        }
        confirmText="确认撤回"
        danger
        reasonPlaceholder="例如：参数口径已更新，需替换为新版检测报告"
        onClose={() => setRevokeTarget(null)}
        onConfirm={handleRevoke}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`删除证据 ${deleteTarget?.code ?? ''}`}
        description="仅未被任何推广活动引用的证据允许彻底删除；若已被活动引用，系统将提示改用「撤回证据」以保留审计链。"
        confirmLabel="确认删除"
        danger
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDeleteEvidence}
      />

      <ConfirmDialog
        open={Boolean(deleteFileTarget)}
        title="删除证据附件"
        description={`确定永久删除附件「${deleteFileTarget?.file.filename ?? ''}」吗？删除后无法恢复。`}
        confirmLabel="确认删除"
        danger
        onClose={() => setDeleteFileTarget(null)}
        onConfirm={handleDeleteFile}
      />
    </section>
  );
}
