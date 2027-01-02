import {
  BarChart3,
  ChevronRight,
  Compass,
  FileText,
  FolderOpen,
  Globe2,
  Image as ImageIcon,
  Lock,
  MessageSquare,
  Paperclip,
  PenLine,
  Plus,
  Search,
  Sparkles,
  Trash2,
  TrendingUp,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  apiRequest,
  apiUploadBinary,
  type AiRoleKey,
  type EnterpriseSummary,
  type WorkspaceDirectoryEntry,
  type WorkspaceItemRecord,
  type WorkspaceItemType,
  type WorkspaceOwnerType,
} from '../../api/client';
import { CardGridSkeleton } from '../../components/AppLoading';
import { AppCheckbox, AppSelect } from '../../components/form';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ToolEmptyState, ToolPageShell, ToolToolbar } from '../../components/ToolPageShell';
import { useToast } from '../../components/ToastProvider';
import {
  ITEM_TYPE_LABELS,
  VISIBILITY_META,
  WorkspaceItemDrawer,
} from './workspaces/WorkspaceItemDrawer';

type ScopeTab = 'mine' | 'shared_with_me' | 'enterprise' | 'space';

function WorkspaceItemIcon({ itemType }: { itemType: WorkspaceItemType }) {
  const Icon =
    itemType === 'visual_asset'
      ? ImageIcon
      : itemType === 'positioning_brief'
        ? Compass
        : itemType === 'copy_draft'
          ? PenLine
          : itemType === 'growth_plan'
            ? TrendingUp
            : itemType === 'review_report'
              ? BarChart3
              : itemType === 'file_pack'
                ? Paperclip
                : FileText;
  return (
    <span className="gp-format-icon" aria-hidden="true">
      <Icon size={16} />
    </span>
  );
}

export function MemberSpacesTab({
  enterprise,
}: {
  enterprise: EnterpriseSummary;
  currentUserId?: string;
}) {
  const { notify } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const [scope, setScope] = useState<ScopeTab>('mine');
  const [selectedRoleKey, setSelectedRoleKey] = useState<AiRoleKey | null>(null);
  const [itemTypeFilter, setItemTypeFilter] = useState<WorkspaceItemType | ''>('');
  const [keyword, setKeyword] = useState('');

  const [directory, setDirectory] = useState<WorkspaceDirectoryEntry[]>([]);
  const [scopeCounts, setScopeCounts] = useState<{ mine: number; shared: number; enterprise: number }>({
    mine: 0,
    shared: 0,
    enterprise: 0,
  });
  const [items, setItems] = useState<WorkspaceItemRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [activeItem, setActiveItem] = useState<WorkspaceItemRecord | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [createOwnerType, setCreateOwnerType] = useState<WorkspaceOwnerType>('human');
  const [createOwnerRoleKey, setCreateOwnerRoleKey] = useState<AiRoleKey>('role_a07');
  const [createItemType, setCreateItemType] = useState<WorkspaceItemType>('note');
  const [createTitle, setCreateTitle] = useState('');
  const [createSummary, setCreateSummary] = useState('');
  const [createContent, setCreateContent] = useState('');
  const [createTags, setCreateTags] = useState('');
  const [creating, setCreating] = useState(false);

  async function loadDirectoryAndCounts() {
    const [dirRes, mineRes, sharedRes, entRes] = await Promise.all([
      apiRequest<{ entries: WorkspaceDirectoryEntry[] }>(
        `/api/enterprises/${enterprise.id}/workspaces/directory`,
      ),
      apiRequest<{ items: WorkspaceItemRecord[] }>(
        `/api/enterprises/${enterprise.id}/workspaces/items?scope=mine`,
      ),
      apiRequest<{ items: WorkspaceItemRecord[] }>(
        `/api/enterprises/${enterprise.id}/workspaces/items?scope=shared_with_me`,
      ),
      apiRequest<{ items: WorkspaceItemRecord[] }>(
        `/api/enterprises/${enterprise.id}/workspaces/items?scope=enterprise`,
      ),
    ]);
    setDirectory(dirRes.entries);
    setScopeCounts({
      mine: mineRes.items.length,
      shared: sharedRes.items.length,
      enterprise: entRes.items.length,
    });
  }

  async function loadItems(targetScope: ScopeTab, roleKey: AiRoleKey | null) {
    const params = new URLSearchParams({ scope: targetScope });
    if (targetScope === 'space' && roleKey) {
      params.set('ownerType', 'ai_role');
      params.set('ownerId', roleKey);
    }
    if (itemTypeFilter) {
      params.set('itemType', itemTypeFilter);
    }
    const res = await apiRequest<{ items: WorkspaceItemRecord[] }>(
      `/api/enterprises/${enterprise.id}/workspaces/items?${params.toString()}`,
    );
    setItems(res.items);
  }

  async function refreshAll(targetScope: ScopeTab = scope, roleKey = selectedRoleKey) {
    setLoading(true);
    try {
      await Promise.all([loadDirectoryAndCounts(), loadItems(targetScope, roleKey)]);
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载文件与草稿失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refreshAll(scope, selectedRoleKey);
  }, [enterprise.id, scope, selectedRoleKey, itemTypeFilter]);

  useEffect(() => {
    setSelectedIds([]);
  }, [enterprise.id, scope, selectedRoleKey, keyword, itemTypeFilter]);

  // Deep-link support: /app/c/:enterpriseId/spaces?itemId=<uuid>
  const queryItemId = searchParams.get('itemId');
  useEffect(() => {
    if (!queryItemId) return;
    let cancelled = false;
    apiRequest<{ item: WorkspaceItemRecord }>(
      `/api/enterprises/${enterprise.id}/workspaces/items/${queryItemId}`,
    )
      .then((res) => {
        if (!cancelled) setActiveItem(res.item);
      })
      .catch((err) => {
        if (!cancelled) {
          notify(err instanceof Error ? err.message : '无法打开指定文件', 'error');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [enterprise.id, queryItemId]);

  function closeDrawer() {
    setActiveItem(null);
    if (searchParams.has('itemId')) {
      const next = new URLSearchParams(searchParams);
      next.delete('itemId');
      setSearchParams(next, { replace: true });
    }
  }

  function openAiFolder(roleKey: AiRoleKey) {
    setSelectedRoleKey(roleKey);
    setScope('space');
  }

  function openScope(next: 'mine' | 'shared_with_me' | 'enterprise') {
    setSelectedRoleKey(null);
    setScope(next);
  }

  function openCreateModal() {
    if (scope === 'space' && selectedRoleKey) {
      setCreateOwnerType('ai_role');
      setCreateOwnerRoleKey(selectedRoleKey);
    } else {
      setCreateOwnerType('human');
    }
    setCreateItemType('note');
    setCreateTitle('');
    setCreateSummary('');
    setCreateContent('');
    setCreateTags('');
    setCreateOpen(true);
  }

  async function handleQuickUpload(file: File | null) {
    if (!file) return;
    setUploading(true);
    try {
      const baseTitle = file.name.replace(/\.[^.]+$/, '').slice(0, 140) || file.name.slice(0, 140);
      const isAiFolder = scope === 'space' && Boolean(selectedRoleKey);
      const created = await apiRequest<{ item: WorkspaceItemRecord }>(
        `/api/enterprises/${enterprise.id}/workspaces/items`,
        {
          method: 'POST',
          body: JSON.stringify({
            ownerType: isAiFolder ? 'ai_role' : 'human',
            ownerRoleKey: isAiFolder ? selectedRoleKey : undefined,
            itemType: 'file_pack',
            title: baseTitle,
            summary: `已上传文件：${file.name}`,
            content: '',
            tags: [],
          }),
        },
      );
      await apiUploadBinary(
        `/api/enterprises/${enterprise.id}/workspaces/items/${created.item.id}/files`,
        file,
      );
      const refreshed = await apiRequest<{ item: WorkspaceItemRecord }>(
        `/api/enterprises/${enterprise.id}/workspaces/items/${created.item.id}`,
      );
      notify(`已上传「${file.name}」（默认仅自己可见）`, 'success');
      await refreshAll();
      setActiveItem(refreshed.item);
    } catch (err) {
      notify(err instanceof Error ? err.message : '上传文件失败', 'error');
    } finally {
      setUploading(false);
      if (uploadInputRef.current) uploadInputRef.current.value = '';
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      const tags = createTags
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 12);
      const res = await apiRequest<{ item: WorkspaceItemRecord }>(
        `/api/enterprises/${enterprise.id}/workspaces/items`,
        {
          method: 'POST',
          body: JSON.stringify({
            ownerType: createOwnerType,
            ownerRoleKey: createOwnerType === 'ai_role' ? createOwnerRoleKey : undefined,
            itemType: createItemType,
            title: createTitle.trim(),
            summary: createSummary.trim(),
            content: createContent,
            tags,
          }),
        },
      );
      notify('已保存到文件与草稿（默认仅自己可见）', 'success');
      setCreateOpen(false);
      await refreshAll();
      setActiveItem(res.item);
    } catch (err) {
      notify(err instanceof Error ? err.message : '创建失败', 'error');
    } finally {
      setCreating(false);
    }
  }

  const aiSpaces = directory.filter((d) => d.ownerType === 'ai_role');
  const selectedAiEntry =
    scope === 'space' && selectedRoleKey
      ? aiSpaces.find((d) => d.ownerId === selectedRoleKey) ?? null
      : null;

  const filteredItems = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) =>
        it.title.toLowerCase().includes(q) ||
        it.summary.toLowerCase().includes(q) ||
        it.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }, [items, keyword]);

  const manageableItems = useMemo(
    () => filteredItems.filter((it) => it.canManage),
    [filteredItems],
  );
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const allManageableSelected =
    manageableItems.length > 0 && manageableItems.every((it) => selectedIdSet.has(it.id));

  function toggleSelectItem(itemId: string) {
    setSelectedIds((prev) =>
      prev.includes(itemId) ? prev.filter((id) => id !== itemId) : [...prev, itemId],
    );
  }

  function toggleSelectAllManageable() {
    if (allManageableSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(manageableItems.map((it) => it.id));
    }
  }

  async function handleConfirmBulkDelete() {
    if (selectedIds.length === 0) return;
    const res = await apiRequest<{ deletedIds: string[]; deletedCount: number }>(
      `/api/enterprises/${enterprise.id}/workspaces/items/bulk-delete`,
      {
        method: 'POST',
        body: JSON.stringify({ itemIds: selectedIds }),
      },
    );
    notify(`已删除 ${res.deletedCount} 个条目`, 'success');
    setSelectedIds([]);
    await refreshAll();
  }

  const currentHeading =
    scope === 'mine'
      ? '我的私有'
      : scope === 'shared_with_me'
        ? '共享给我'
        : scope === 'enterprise'
          ? '全公司公开'
          : selectedAiEntry
            ? `${selectedAiEntry.displayName} · 产出归档`
            : 'AI 员工产出归档';

  const currentEmptyDesc =
    scope === 'mine'
      ? '这里相当于你的个人云盘与草稿箱：直接上传文件、写笔记，或在任务工作台里点「存我的私有」收集 AI 稿件。支持拖拽 PDF、TXT、Markdown、CSV、JSON、PNG/JPG/WebP（≤10MB）。'
      : scope === 'shared_with_me'
        ? '同事显式定向共享给你的草稿、文档和素材会集中出现在这里。'
        : scope === 'enterprise'
          ? '设为「全公司公开」的资料会展示在这里；勾选对应 AI 后还可在任务线程中被自动参考。'
          : 'AI 员工在推广发布流水线或聊天归档中的产出默认仅创建者与负责人可见，可按需共享或沉淀为公司知识库。';

  return (
    <ToolPageShell
      title="文件与草稿"
      subtitle="存放个人笔记、草稿、上传素材与 AI 产出归档。默认仅自己可见，可一键共享、发到任务线程或沉淀为公司知识库。"
      actions={
        <>
          <input
            ref={uploadInputRef}
            type="file"
            hidden
            onChange={(e) => void handleQuickUpload(e.target.files?.[0] ?? null)}
          />
          <button
            type="button"
            className="ui-btn ui-btn-sm"
            disabled={uploading}
            onClick={() => uploadInputRef.current?.click()}
          >
            <Upload size={14} /> {uploading ? '上传中…' : '上传文件'}
          </button>
          <button type="button" className="ui-btn ui-btn-primary" onClick={openCreateModal}>
            <Plus size={14} /> 新建笔记 / 草稿
          </button>
        </>
      }
    >
      <div className="ws-layout">
        <nav className="ws-rail" aria-label="文件与草稿目录">
          <div className="ws-rail-group">
            <div className="ws-rail-label">我的与共享</div>
            <button
              type="button"
              className={`ws-rail-item ${scope === 'mine' ? 'active' : ''}`}
              onClick={() => openScope('mine')}
            >
              <Lock size={14} style={{ flex: 'none' }} />
              <span className="ws-rail-item-text">我的私有</span>
              <span className="ws-rail-count">{scopeCounts.mine}</span>
            </button>
            <button
              type="button"
              className={`ws-rail-item ${scope === 'shared_with_me' ? 'active' : ''}`}
              onClick={() => openScope('shared_with_me')}
            >
              <Users size={14} style={{ flex: 'none' }} />
              <span className="ws-rail-item-text">共享给我</span>
              <span className="ws-rail-count">{scopeCounts.shared}</span>
            </button>
            <button
              type="button"
              className={`ws-rail-item ${scope === 'enterprise' ? 'active' : ''}`}
              onClick={() => openScope('enterprise')}
            >
              <Globe2 size={14} style={{ flex: 'none' }} />
              <span className="ws-rail-item-text">全公司公开</span>
              <span className="ws-rail-count">{scopeCounts.enterprise}</span>
            </button>
          </div>

          <div className="ws-rail-group">
            <div className="ws-rail-label">AI 员工产出归档</div>
            {aiSpaces.map((entry) => {
              const rk = entry.ownerId as AiRoleKey;
              const isSelected = scope === 'space' && selectedRoleKey === rk;
              return (
                <button
                  key={rk}
                  type="button"
                  className={`ws-rail-item ${isSelected ? 'active' : ''}`}
                  onClick={() => openAiFolder(rk)}
                >
                  <span className={`ws-avatar-sm role-${rk}`}>{entry.displayName.slice(0, 1)}</span>
                  <span className="ws-rail-item-text">{entry.displayName}</span>
                  <span className="ws-rail-count">{entry.visibleItemCount}</span>
                </button>
              );
            })}
          </div>
        </nav>

        <section
          className={`ws-content ${dragging ? 'is-dragging' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            if (!dragging) setDragging(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setDragging(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const dropped = e.dataTransfer.files?.[0] ?? null;
            if (dropped) void handleQuickUpload(dropped);
          }}
        >
          <ToolToolbar
            left={
              <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                <div className="row" style={{ gap: 8 }}>
                  <strong style={{ fontSize: 'var(--text-section)' }}>{currentHeading}</strong>
                  <span className="tp-tab-count">{filteredItems.length}</span>
                </div>
                {manageableItems.length > 0 && (
                  <div className="row" style={{ gap: 8 }}>
                    <label
                      className="row"
                      style={{ gap: 5, fontSize: 12.5, cursor: 'pointer', color: 'var(--text-2)' }}
                    >
                      <AppCheckbox
                        size="sm"
                        checked={allManageableSelected}
                        onChange={() => toggleSelectAllManageable()}
                        aria-label="全选可管理条目"
                      />
                      全选
                    </label>
                    {selectedIds.length > 0 && (
                      <>
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-danger"
                          onClick={() => setBulkDeleteOpen(true)}
                        >
                          <Trash2 size={13} /> 批量删除 ({selectedIds.length})
                        </button>
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-ghost"
                          onClick={() => setSelectedIds([])}
                        >
                          取消
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            }
            right={
              <>
                <div className="tp-search">
                  <Search size={14} className="tp-search-icon" />
                  <input
                    className="ui-input"
                    aria-label="搜索文件与草稿"
                    placeholder="搜索标题、摘要或标签…"
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                  />
                </div>
                <div style={{ minWidth: 128 }}>
                  <AppSelect
                    aria-label="按类型筛选"
                    value={itemTypeFilter}
                    onChange={(v) => setItemTypeFilter(v as WorkspaceItemType | '')}
                    options={[
                      { value: '', label: '全部类型' },
                      ...Object.entries(ITEM_TYPE_LABELS).map(([k, label]) => ({ value: k, label })),
                    ]}
                  />
                </div>
              </>
            }
          />

          {dragging && (
            <div className="alert-box" style={{ textAlign: 'center', justifyContent: 'center' }}>
              松开即可直接上传到「{scope === 'space' && selectedAiEntry ? selectedAiEntry.displayName : '我的私有'}」
            </div>
          )}

          {loading ? (
            <CardGridSkeleton count={3} columns={2} label="正在加载空间内容…" />
          ) : filteredItems.length === 0 ? (
            <ToolEmptyState
              icon={<FolderOpen size={26} />}
              title={keyword ? '未找到匹配内容' : '这里还是空的'}
              description={keyword ? '试试清空搜索关键词或切换左侧目录。' : currentEmptyDesc}
              action={
                !keyword ? (
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm ui-btn-primary"
                      onClick={() => uploadInputRef.current?.click()}
                    >
                      <Upload size={13} /> 直接上传文件
                    </button>
                    <button type="button" className="ui-btn ui-btn-sm" onClick={openCreateModal}>
                      <FileText size={13} /> 新建笔记 / 草稿
                    </button>
                    <Link to={`/app/c/${enterprise.id}`} className="ui-btn ui-btn-sm ui-btn-ghost">
                      <MessageSquare size={13} /> 去任务工作台让 AI 生成并收藏
                    </Link>
                  </div>
                ) : undefined
              }
            />
          ) : (
            <div className="tp-list">
              {filteredItems.map((item) => {
                const vis = VISIBILITY_META[item.visibility];
                const aiShares = item.shares.filter((s) => s.targetType === 'ai_role');
                return (
                  <div
                    key={item.id}
                    className="tp-row gp-row"
                    role="button"
                    tabIndex={0}
                    onClick={() => setActiveItem(item)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setActiveItem(item);
                      }
                    }}
                  >
                    {item.canManage && (
                      <label
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                        style={{ display: 'flex', alignItems: 'center', flex: 'none', cursor: 'pointer' }}
                      >
                        <AppCheckbox
                          size="sm"
                          checked={selectedIdSet.has(item.id)}
                          onChange={() => toggleSelectItem(item.id)}
                          aria-label={`选择 ${item.title}`}
                        />
                      </label>
                    )}
                    <WorkspaceItemIcon itemType={item.itemType} />
                    <div className="tp-row-main">
                      <div className="tp-row-top">
                        <span className="tp-row-title">{item.title}</span>
                        <span className={`ui-badge ${vis.badge}`}>{vis.label}</span>
                        <span className="ui-badge badge-muted">{ITEM_TYPE_LABELS[item.itemType]}</span>
                      </div>
                      {item.summary && <p className="tp-row-sub">{item.summary}</p>}
                      <div className="tp-row-meta">
                        <span>
                          归属：{item.ownerType === 'ai_role' ? 'AI · ' : ''}
                          {item.ownerLabel}
                        </span>
                        {item.files.length > 0 && (
                          <span className="row-nowrap" style={{ gap: 3 }}>
                            <Paperclip size={11} /> {item.files.length} 个附件
                          </span>
                        )}
                        {aiShares.length > 0 && (
                          <span className="ui-badge badge-brand" style={{ fontSize: 10.5 }}>
                            <Sparkles size={10} /> AI 自动参考：{aiShares.map((s) => s.targetLabel).join('、')}
                          </span>
                        )}
                        <span>
                          {new Date(item.updatedAt).toLocaleString('zh-CN', { hour12: false })}
                        </span>
                      </div>
                    </div>
                    <div className="tp-row-actions">
                      <ChevronRight size={16} className="muted" />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {createOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setCreateOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="新建笔记或草稿"
        >
          <form
            className="modal-panel is-structured"
            style={{ width: 'min(42rem, calc(100vw - 2rem))' }}
            onSubmit={handleCreate}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h2 style={{ margin: 0, fontSize: 'var(--text-title)' }}>新建笔记 / 草稿</h2>
              <button
                type="button"
                className="ui-btn ui-btn-ghost ui-btn-icon"
                aria-label="关闭弹窗"
                onClick={() => setCreateOpen(false)}
              >
                <X size={18} />
              </button>
            </div>

            <div className="modal-body">
              <div className="alert-box row-nowrap" style={{ gap: 8 }}>
                <Lock size={14} style={{ flex: 'none' }} />
                <span>默认强制「仅自己可见」。创建后可上传附件、共享给同事或指定 AI 自动参考，也可发到任务线程或沉淀为 L3 知识库。</span>
              </div>

              <div className="grid-2" style={{ gap: 10 }}>
                <label className="ui-label">
                  保存位置
                  <AppSelect
                    value={createOwnerType}
                    onChange={(v) => setCreateOwnerType(v as WorkspaceOwnerType)}
                    options={[
                      { value: 'human', label: '我的私有' },
                      { value: 'ai_role', label: 'AI 员工产出归档' },
                    ]}
                  />
                </label>

                {createOwnerType === 'ai_role' ? (
                  <label className="ui-label">
                    AI 员工
                    <AppSelect
                      value={createOwnerRoleKey}
                      onChange={(v) => setCreateOwnerRoleKey(v as AiRoleKey)}
                      options={aiSpaces.map((ai) => ({ value: ai.ownerId, label: ai.displayName }))}
                    />
                  </label>
                ) : (
                  <label className="ui-label">
                    类型
                    <AppSelect
                      value={createItemType}
                      onChange={(v) => setCreateItemType(v as WorkspaceItemType)}
                      options={Object.entries(ITEM_TYPE_LABELS).map(([k, label]) => ({ value: k, label }))}
                    />
                  </label>
                )}
              </div>

              {createOwnerType === 'ai_role' && (
                <label className="ui-label">
                  类型
                  <AppSelect
                    value={createItemType}
                    onChange={(v) => setCreateItemType(v as WorkspaceItemType)}
                    options={Object.entries(ITEM_TYPE_LABELS).map(([k, label]) => ({ value: k, label }))}
                  />
                </label>
              )}

              <label className="ui-label">
                标题
                <input
                  className="ui-input"
                  required
                  placeholder="例如：Airumo 春季小红书爆款选题思考"
                  value={createTitle}
                  onChange={(e) => setCreateTitle(e.target.value)}
                />
              </label>

              <label className="ui-label">
                摘要（可选）
                <textarea
                  className="ui-textarea"
                  rows={2}
                  placeholder="一句话概括核心观点或用途"
                  value={createSummary}
                  onChange={(e) => setCreateSummary(e.target.value)}
                />
              </label>

              <label className="ui-label">
                正文（可选）
                <textarea
                  className="ui-textarea"
                  rows={6}
                  placeholder="填写草稿内容、调研记录或素材说明"
                  value={createContent}
                  onChange={(e) => setCreateContent(e.target.value)}
                />
              </label>

              <label className="ui-label">
                标签（逗号分隔，可选）
                <input
                  className="ui-input"
                  placeholder="AIRumo, 选题, 草稿"
                  value={createTags}
                  onChange={(e) => setCreateTags(e.target.value)}
                />
              </label>
            </div>

            <div className="modal-footer">
              <button type="button" className="ui-btn ui-btn-sm" onClick={() => setCreateOpen(false)}>
                取消
              </button>
              <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary" disabled={creating}>
                {creating ? '保存中…' : '创建并保存'}
              </button>
            </div>
          </form>
        </div>
      )}

      <WorkspaceItemDrawer
        enterprise={enterprise}
        item={activeItem}
        directory={directory}
        onClose={closeDrawer}
        onChanged={(updated) => {
          setActiveItem(updated);
          void refreshAll();
        }}
        onDeleted={() => {
          closeDrawer();
          void refreshAll();
        }}
      />

      <ConfirmDialog
        open={bulkDeleteOpen}
        danger
        title={`批量删除 ${selectedIds.length} 个条目？`}
        description="将永久删除已选中的文件与草稿条目及其关联附件，删除后无法恢复。"
        confirmLabel="永久删除"
        onClose={() => setBulkDeleteOpen(false)}
        onConfirm={handleConfirmBulkDelete}
      />
    </ToolPageShell>
  );
}
