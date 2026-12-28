import {
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Pencil,
  Pin,
  Plus,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  apiRequest,
  type AiRoleKey,
  type EnterpriseSummary,
  type EvidenceItemRecord,
  type ExperienceMemoryRecord,
  type MemoryEpisodeRecord,
  type MemoryStatus,
  type MemoryTier,
  type MemoryTierCounts,
} from '../../../api/client';
import { CardGridSkeleton } from '../../../components/AppLoading';
import { AppSelect } from '../../../components/AppSelect';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { ConfirmModal } from '../../../components/ConfirmModal';
import { DetailDrawer } from '../../../components/DetailDrawer';
import { useToast } from '../../../components/ToastProvider';
import { hasPermission } from '../../../lib/permissions';

const STATUS_META: Record<MemoryStatus, { label: string; cls: string }> = {
  candidate: { label: '待审核', cls: 'badge-draft' },
  active: { label: '生效中', cls: 'badge-active' },
  quarantined: { label: '撤证已隔离', cls: 'badge-danger' },
  expired: { label: '已过期', cls: 'badge-muted' },
  revoked: { label: '已撤回', cls: 'badge-muted' },
};

const ROLE_OPTIONS: Array<{ key: AiRoleKey; label: string }> = [
  { key: 'role_a07', label: '产品定位参谋' },
  { key: 'role_a04', label: '内容创作专家' },
  { key: 'role_a05', label: '渠道增长分析师' },
  { key: 'role_a03', label: '数据复盘参谋' },
];

interface MemoryFormState {
  editingId: string | null;
  title: string;
  lessonText: string;
  roleKey: string;
  applicableScope: string;
  counterExample: string;
  linkedEvidenceIds: string[];
  expiresDate: string;
  pinCore: boolean;
}

const EMPTY_FORM: MemoryFormState = {
  editingId: null,
  title: '',
  lessonText: '',
  roleKey: 'role_a04',
  applicableScope: '',
  counterExample: '',
  linkedEvidenceIds: [],
  expiresDate: '',
  pinCore: false,
};

export function MemoryReviewPanel({
  enterprise,
  onChanged,
}: {
  enterprise: EnterpriseSummary;
  onChanged?: () => void;
}) {
  const { notify } = useToast();
  const canReview = hasPermission(enterprise, 'product:edit');

  const [memories, setMemories] = useState<ExperienceMemoryRecord[]>([]);
  const [counts, setCounts] = useState<MemoryTierCounts>({
    coreCount: 0,
    coreChars: 0,
    archiveCount: 0,
    totalCount: 0,
  });
  const [limits, setLimits] = useState({ maxCoreMemories: 20, maxCoreTotalChars: 1600 });
  const [episodes, setEpisodes] = useState<MemoryEpisodeRecord[]>([]);
  const [evidences, setEvidences] = useState<EvidenceItemRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveQuery, setArchiveQuery] = useState('');
  const [archiveStatusFilter, setArchiveStatusFilter] = useState<'all' | 'active' | 'history'>('all');
  const [episodesOpen, setEpisodesOpen] = useState(false);

  const [activeMemId, setActiveMemId] = useState<string | null>(null);
  const [form, setForm] = useState<MemoryFormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<ExperienceMemoryRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ExperienceMemoryRecord | null>(null);
  const [archiveEpTarget, setArchiveEpTarget] = useState<MemoryEpisodeRecord | null>(null);

  async function loadAll() {
    setLoading(true);
    try {
      const [memRes, evRes, epRes] = await Promise.all([
        apiRequest<{
          memories: ExperienceMemoryRecord[];
          counts?: MemoryTierCounts;
          limits?: { maxCoreMemories: number; maxCoreTotalChars: number };
        }>(`/api/enterprises/${enterprise.id}/memories`),
        apiRequest<{ items: EvidenceItemRecord[] }>(
          `/api/enterprises/${enterprise.id}/evidence?status=active`,
        ),
        apiRequest<{ episodes: MemoryEpisodeRecord[] }>(
          `/api/enterprises/${enterprise.id}/memory-episodes?limit=20`,
        ).catch(() => ({ episodes: [] })),
      ]);
      setMemories(memRes.memories);
      if (memRes.counts) setCounts(memRes.counts);
      if (memRes.limits) setLimits(memRes.limits);
      setEvidences(evRes.items);
      setEpisodes(epRes.episodes);
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载经验记忆失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, [enterprise.id]);

  const activeMem = useMemo(
    () => memories.find((m) => m.id === activeMemId) ?? null,
    [memories, activeMemId],
  );
  const evidenceCodeMap = useMemo(
    () => new Map(evidences.map((e) => [e.id, e.code])),
    [evidences],
  );

  const pendingItems = useMemo(
    () => memories.filter((m) => m.status === 'candidate' || m.status === 'quarantined'),
    [memories],
  );
  const coreItems = useMemo(
    () => memories.filter((m) => m.status === 'active' && m.tier === 'core'),
    [memories],
  );
  const archiveAndHistory = useMemo(
    () =>
      memories.filter(
        (m) =>
          (m.status === 'active' && m.tier !== 'core') ||
          m.status === 'expired' ||
          m.status === 'revoked',
      ),
    [memories],
  );

  const filteredArchive = useMemo(() => {
    const q = archiveQuery.trim().toLowerCase();
    return archiveAndHistory.filter((m) => {
      if (archiveStatusFilter === 'active' && m.status !== 'active') return false;
      if (archiveStatusFilter === 'history' && m.status === 'active') return false;
      if (!q) return true;
      return (
        m.title.toLowerCase().includes(q) ||
        m.lessonText.toLowerCase().includes(q) ||
        (m.applicableScope ?? '').toLowerCase().includes(q)
      );
    });
  }, [archiveAndHistory, archiveStatusFilter, archiveQuery]);

  function roleName(roleKey?: string | null) {
    if (!roleKey) return '全部 AI 员工';
    return ROLE_OPTIONS.find((r) => r.key === roleKey)?.label ?? roleKey;
  }

  function toggleEvidence(id: string) {
    if (!form) return;
    setForm({
      ...form,
      linkedEvidenceIds: form.linkedEvidenceIds.includes(id)
        ? form.linkedEvidenceIds.filter((item) => item !== id)
        : [...form.linkedEvidenceIds, id],
    });
  }

  function openEditMem(mem: ExperienceMemoryRecord) {
    setActiveMemId(null);
    setForm({
      editingId: mem.id,
      title: mem.title,
      lessonText: mem.lessonText,
      roleKey: mem.roleKey ?? '',
      applicableScope: mem.applicableScope ?? '',
      counterExample: mem.counterExample ?? '',
      linkedEvidenceIds: Array.isArray(mem.linkedEvidenceIds) ? mem.linkedEvidenceIds : [],
      expiresDate: mem.expiresAt ? mem.expiresAt.slice(0, 10) : '',
      pinCore: mem.tier === 'core',
    });
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setSaving(true);
    const expiresAt = form.expiresDate ? new Date(`${form.expiresDate}T23:59:59+08:00`).toISOString() : null;
    try {
      if (form.editingId) {
        await apiRequest(`/api/enterprises/${enterprise.id}/memories/${form.editingId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            title: form.title.trim(),
            lessonText: form.lessonText.trim(),
            roleKey: form.roleKey || null,
            applicableScope: form.applicableScope.trim(),
            counterExample: form.counterExample.trim(),
            linkedEvidenceIds: form.linkedEvidenceIds,
            tier: form.pinCore ? 'core' : 'archive',
            expiresAt,
          }),
        });
        notify('经验记录已更新，可重新审核激活', 'success');
      } else {
        await apiRequest(`/api/enterprises/${enterprise.id}/memories`, {
          method: 'POST',
          body: JSON.stringify({
            category: 'marketing',
            roleKey: form.roleKey || null,
            title: form.title.trim(),
            lessonText: form.lessonText.trim(),
            applicableScope: form.applicableScope.trim(),
            counterExample: form.counterExample.trim(),
            linkedEvidenceIds: form.linkedEvidenceIds,
            tier: form.pinCore ? 'core' : 'archive',
            expiresAt,
          }),
        });
        notify('已提交为「待审核」经验候选，审核通过后才会注入 AI 生成', 'success');
      }
      setForm(null);
      await loadAll();
      onChanged?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存经验记录失败', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleApprove(mem: ExperienceMemoryRecord) {
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/memories/${mem.id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ note: '人工复核通过，准许长期复用' }),
      });
      notify(`「${mem.title}」已生效，后续对应角色将自动复用`, 'success');
      await loadAll();
      onChanged?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : '审核激活失败', 'error');
    }
  }

  async function handleToggleTier(mem: ExperienceMemoryRecord, nextTier: MemoryTier) {
    try {
      const res = await apiRequest<{ demotedIds?: string[] }>(
        `/api/enterprises/${enterprise.id}/memories/${mem.id}/tier`,
        { method: 'PATCH', body: JSON.stringify({ tier: nextTier }) },
      );
      const demotedNote =
        res.demotedIds && res.demotedIds.length > 0
          ? `（已自动将 ${res.demotedIds.length} 条最久未用核心记忆降级至归档）`
          : '';
      notify(
        nextTier === 'core' ? `已置顶为核心常驻记忆${demotedNote}` : '已移至归档检索层',
        'success',
      );
      await loadAll();
      onChanged?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : '调整记忆层级失败', 'error');
    }
  }

  return (
    <section id="doc-chapter-memory" className="doc-chapter" aria-label="经验记忆与共识">
      <div className="doc-chapter-head">
        <div>
          <h2 className="doc-chapter-title">
            经验记忆与共识
            <span className="doc-chapter-count">
              核心常驻 {counts.coreCount} / {limits.maxCoreMemories} 条 · {counts.coreChars} / {limits.maxCoreTotalChars} 字
            </span>
          </h2>
          <p className="doc-chapter-sub">
            经人工审核通过的经验才会注入 AI；超额时最久未用项自动降级至归档检索层，绝不删数据。
          </p>
        </div>
        <div className="doc-chapter-actions">
          <button
            type="button"
            className="doc-add-btn"
            style={{ marginLeft: 0 }}
            onClick={() => setForm({ ...EMPTY_FORM })}
          >
            <Plus size={13} /> 提交经验
          </button>
        </div>
      </div>

      {/* Pending Review Callout */}
      {!loading && pendingItems.length > 0 && (
        <div className="doc-callout-warn" role="region" aria-label="待审核经验候选">
          <div className="doc-callout-head">
            <Sparkles size={13} />
            待审核经验（{pendingItems.length}）
          </div>
          <div className="doc-item-list">
            {pendingItems.map((mem) => (
              <div
                key={mem.id}
                role="button"
                tabIndex={0}
                className="doc-item-row"
                onClick={() => setActiveMemId(mem.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setActiveMemId(mem.id);
                  }
                }}
              >
                <div className="doc-item-main">
                  <div className="doc-item-top">
                    <span className="doc-item-title">{mem.title}</span>
                    {mem.status === 'quarantined' && (
                      <span className="ui-badge badge-danger">撤证已隔离</span>
                    )}
                    <span className="ui-badge badge-muted">{roleName(mem.roleKey)}</span>
                  </div>
                  <div className="doc-item-sub">{mem.lessonText}</div>
                </div>
                <div className="doc-item-side" onClick={(e) => e.stopPropagation()}>
                  {canReview && mem.status === 'candidate' && (
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm ui-btn-ghost ui-btn-icon"
                      aria-label={`删除待审核经验 ${mem.title}`}
                      title="删除候选经验"
                      onClick={() => setDeleteTarget(mem)}
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                  {canReview && (
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm ui-btn-primary"
                      onClick={() => void handleApprove(mem)}
                    >
                      <CheckCircle2 size={12} /> 通过
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Core Active Consensus */}
      {loading ? (
        <CardGridSkeleton count={3} columns={2} label="正在加载经验记忆…" />
      ) : coreItems.length === 0 ? (
        <div className="muted" style={{ fontSize: 13.5, padding: '2px 0' }}>
          暂无核心常驻记忆，审核通过或从下方归档层「置顶为核心」后将常驻展示在此处。
        </div>
      ) : (
        <div className="doc-item-list">
          {coreItems.map((mem) => (
            <div
              key={mem.id}
              role="button"
              tabIndex={0}
              className="doc-item-row"
              onClick={() => setActiveMemId(mem.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setActiveMemId(mem.id);
                }
              }}
            >
              <div className="doc-item-main">
                <div className="doc-item-top">
                  <span className="doc-item-title">{mem.title}</span>
                  <span className="ui-badge badge-active">核心常驻</span>
                  <span className="ui-badge badge-muted">{roleName(mem.roleKey)}</span>
                </div>
                <div className="doc-item-sub">{mem.lessonText}</div>
              </div>
              <div className="doc-item-side" onClick={(e) => e.stopPropagation()}>
                {canReview && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    onClick={() => void handleToggleTier(mem, 'archive')}
                  >
                    <Archive size={12} /> 移至归档
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Collapsible: Archive & History Memories */}
      <div>
        <button
          type="button"
          className="doc-disclosure"
          aria-expanded={archiveOpen}
          onClick={() => setArchiveOpen((v) => !v)}
        >
          <span className="doc-disclosure-left">
            {archiveOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            归档检索与历史记录（{archiveAndHistory.length}）
          </span>
          <span className="muted" style={{ fontSize: 11.5 }}>由 AI 按需检索</span>
        </button>
        {archiveOpen && (
          <div className="doc-disclosure-body">
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <div className="doc-compact-search">
                <Search size={12} className="tp-search-icon" />
                <input
                  className="ui-input ui-input-sm"
                  placeholder="检索归档记忆…"
                  value={archiveQuery}
                  onChange={(e) => setArchiveQuery(e.target.value)}
                />
              </div>
              <AppSelect
                size="sm"
                style={{ width: 'auto', minWidth: 112 }}
                value={archiveStatusFilter}
                onChange={(v) => setArchiveStatusFilter(v as 'all' | 'active' | 'history')}
                options={[
                  { value: 'all', label: '全部' },
                  { value: 'active', label: '生效归档' },
                  { value: 'history', label: '已过期/撤回' },
                ]}
              />
            </div>

            {filteredArchive.length === 0 ? (
              <div className="muted" style={{ fontSize: 13 }}>当前没有匹配的归档或历史记忆。</div>
            ) : (
              <div className="doc-item-list">
                {filteredArchive.map((mem) => {
                  const meta = STATUS_META[mem.status] ?? { label: mem.status, cls: 'badge-muted' };
                  return (
                    <div
                      key={mem.id}
                      role="button"
                      tabIndex={0}
                      className={`doc-item-row ${mem.status !== 'active' ? 'is-muted' : ''}`}
                      onClick={() => setActiveMemId(mem.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setActiveMemId(mem.id);
                        }
                      }}
                    >
                      <div className="doc-item-main">
                        <div className="doc-item-top">
                          <span className="doc-item-title">{mem.title}</span>
                          <span className={`ui-badge ${meta.cls}`}>{meta.label}</span>
                          <span className="ui-badge badge-muted">{roleName(mem.roleKey)}</span>
                        </div>
                        <div className="doc-item-sub">{mem.lessonText}</div>
                      </div>
                      <div className="doc-item-side" onClick={(e) => e.stopPropagation()}>
                        {canReview && mem.status === 'active' && (
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-ghost"
                            onClick={() => void handleToggleTier(mem, 'core')}
                          >
                            <Pin size={12} /> 置顶为核心
                          </button>
                        )}
                        {canReview && mem.status === 'revoked' && (
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-ghost"
                            style={{ color: 'var(--status-danger)' }}
                            onClick={() => setDeleteTarget(mem)}
                          >
                            <Trash2 size={12} /> 删除
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Collapsible: Cross-Topic Episodes */}
      <div>
        <button
          type="button"
          className="doc-disclosure"
          aria-expanded={episodesOpen}
          onClick={() => setEpisodesOpen((v) => !v)}
        >
          <span className="doc-disclosure-left">
            {episodesOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            跨话题情景摘要（{episodes.length}）
          </span>
          <span className="muted" style={{ fontSize: 11.5 }}>自动收录 /compact 与阶段总结</span>
        </button>
        {episodesOpen && (
          <div className="doc-disclosure-body">
            {episodes.length === 0 ? (
              <div className="muted" style={{ fontSize: 13 }}>
                暂无情景摘要，在共享或私有任务线程中沉淀阶段结论后自动收录于此。
              </div>
            ) : (
              <div className="doc-item-list">
                {episodes.map((ep) => (
                  <div key={ep.id} className="doc-item-row" style={{ cursor: 'default' }}>
                    <div className="doc-item-main">
                      <div className="doc-item-top">
                        <span className="doc-item-title">{ep.topic}</span>
                        <span className={`ui-badge ${ep.scope === 'group' ? 'badge-draft' : 'badge-muted'}`}>
                          {ep.scope === 'group' ? '共享线程摘要' : '私有线程摘要'}
                        </span>
                      </div>
                      <div className="secondary" style={{ fontSize: 13, lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>
                        {ep.summary}
                      </div>
                      <div className="doc-item-meta">
                        <span>更新于 {ep.updatedAt.slice(0, 10)}</span>
                        {ep.coveredCount > 0 && <span>涵盖 {ep.coveredCount} 条消息</span>}
                      </div>
                    </div>
                    <div className="doc-item-side">
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm ui-btn-ghost"
                        onClick={() => setArchiveEpTarget(ep)}
                      >
                        <Trash2 size={12} /> 遗忘
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Memory Detail Drawer */}
      <DetailDrawer
        open={Boolean(activeMem)}
        title={activeMem?.title ?? '经验详情'}
        subtitle={
          activeMem
            ? `${activeMem.tier === 'core' ? '核心常驻记忆' : '归档检索记忆'} · ${roleName(activeMem.roleKey)}`
            : undefined
        }
        onClose={() => setActiveMemId(null)}
        footer={
          activeMem && canReview ? (
            <>
              {(activeMem.status === 'candidate' || activeMem.status === 'revoked') && (
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-danger"
                  onClick={() => setDeleteTarget(activeMem)}
                >
                  <Trash2 size={13} /> 删除
                </button>
              )}
              {activeMem.status !== 'revoked' && (
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-danger"
                  onClick={() => setRevokeTarget(activeMem)}
                >
                  <XCircle size={13} /> 撤回
                </button>
              )}
              {(activeMem.status === 'candidate' || activeMem.status === 'quarantined') && (
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-ghost"
                  onClick={() => openEditMem(activeMem)}
                >
                  <Pencil size={13} /> 编辑
                </button>
              )}
              {activeMem.status === 'active' && (
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-ghost"
                  onClick={() =>
                    void handleToggleTier(activeMem, activeMem.tier === 'core' ? 'archive' : 'core')
                  }
                >
                  {activeMem.tier === 'core' ? <><Archive size={13} /> 移至归档</> : <><Pin size={13} /> 置顶为核心</>}
                </button>
              )}
              {(activeMem.status === 'candidate' || activeMem.status === 'quarantined' || activeMem.status === 'expired') && (
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-primary"
                  onClick={() => void handleApprove(activeMem)}
                >
                  <CheckCircle2 size={13} /> 审核通过并生效
                </button>
              )}
            </>
          ) : undefined
        }
      >
        {activeMem && (
          <>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <span className={`ui-badge ${(STATUS_META[activeMem.status] ?? { cls: 'badge-muted' }).cls}`}>
                {(STATUS_META[activeMem.status] ?? { label: activeMem.status }).label}
              </span>
              <span className={`ui-badge ${activeMem.tier === 'core' ? 'badge-active' : 'badge-muted'}`}>
                {activeMem.tier === 'core' ? '核心常驻' : '归档检索'}
              </span>
            </div>

            {activeMem.status === 'quarantined' && activeMem.quarantineReason && (
              <div className="alert-box alert-error row-nowrap" style={{ gap: 6, fontSize: 12.5 }}>
                <ShieldAlert size={14} style={{ flex: 'none' }} />
                <span>{activeMem.quarantineReason}</span>
              </div>
            )}

            <div className="tp-field">
              <span className="tp-field-label">经验结论与做法</span>
              <div className="ui-card-subtle" style={{ fontSize: 13.5, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
                {activeMem.lessonText}
              </div>
            </div>

            {activeMem.applicableScope && (
              <div className="tp-field">
                <span className="tp-field-label">适用范围</span>
                <div style={{ fontSize: 13 }}>{activeMem.applicableScope}</div>
              </div>
            )}

            {activeMem.counterExample && (
              <div className="tp-field">
                <span className="tp-field-label">反例与边界提醒</span>
                <div style={{ fontSize: 13 }}>{activeMem.counterExample}</div>
              </div>
            )}

            {Array.isArray(activeMem.linkedEvidenceIds) && activeMem.linkedEvidenceIds.length > 0 && (
              <div className="tp-field">
                <span className="tp-field-label">绑定事实证据</span>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {activeMem.linkedEvidenceIds.map((id) => (
                    <span key={id} className="ui-badge badge-muted mono">
                      {evidenceCodeMap.get(id) ?? id.slice(0, 8)}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="muted" style={{ fontSize: 12 }}>
              {activeMem.expiresAt ? `有效期至：${activeMem.expiresAt.slice(0, 10)} · ` : '长期有效 · '}
              {activeMem.lastAccessedAt ? `最近调用：${activeMem.lastAccessedAt.slice(0, 10)}` : '尚未被调用'}
            </div>
          </>
        )}
      </DetailDrawer>

      {/* Create / Edit Drawer */}
      <DetailDrawer
        open={Boolean(form)}
        width="lg"
        title={form?.editingId ? '编辑经验记录' : '提交经验候选'}
        subtitle="提交后进入「待审核」队列，人工审核通过后才会注入 AI 生成。"
        onClose={() => setForm(null)}
        footer={
          <>
            <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => setForm(null)}>
              取消
            </button>
            <button
              type="submit"
              form="memory-edit-form"
              className="ui-btn ui-btn-sm ui-btn-primary"
              disabled={saving}
            >
              {saving ? '保存中…' : '保存'}
            </button>
          </>
        }
      >
        {form && (
          <form id="memory-edit-form" className="stack" style={{ gap: 14 }} onSubmit={handleSave}>
            <div className="grid-2" style={{ gap: 12 }}>
              <label className="ui-label">
                经验标题
                <input
                  className="ui-input"
                  required
                  placeholder="例如：小红书首行直击切换窗口痛点点击更高"
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                />
              </label>
              <label className="ui-label">
                适用 AI 角色
                <AppSelect
                  value={form.roleKey}
                  onChange={(v) => setForm({ ...form, roleKey: v })}
                  options={[
                    { value: '', label: '全局（所有 AI 员工）' },
                    ...ROLE_OPTIONS.map((r) => ({ value: r.key, label: r.label })),
                  ]}
                />
              </label>
            </div>
            <label className="ui-label">
              经验结论与做法
              <textarea
                className="ui-textarea"
                rows={4}
                required
                placeholder="写清可复用的做法与判断依据…"
                value={form.lessonText}
                onChange={(e) => setForm({ ...form, lessonText: e.target.value })}
              />
            </label>
            <div className="grid-2" style={{ gap: 12 }}>
              <label className="ui-label">
                适用范围（可选）
                <input
                  className="ui-input"
                  placeholder="例如：小红书 / 知乎"
                  value={form.applicableScope}
                  onChange={(e) => setForm({ ...form, applicableScope: e.target.value })}
                />
              </label>
              <label className="ui-label">
                有效期至（留空长期有效）
                <input
                  className="ui-input"
                  type="date"
                  value={form.expiresDate}
                  onChange={(e) => setForm({ ...form, expiresDate: e.target.value })}
                />
              </label>
            </div>
            <label className="ui-label">
              反例与边界提醒（可选）
              <input
                className="ui-input"
                placeholder="例如：样本不足 3 篇时不要套用"
                value={form.counterExample}
                onChange={(e) => setForm({ ...form, counterExample: e.target.value })}
              />
            </label>
            <label className="row-nowrap" style={{ gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={form.pinCore}
                onChange={(e) => setForm({ ...form, pinCore: e.target.checked })}
              />
              <span>审核通过后固定为核心常驻记忆（超额时自动降级最久未用项至归档）</span>
            </label>
            {evidences.length > 0 && (
              <div className="tp-field">
                <span className="tp-field-label">绑定事实证据（证据撤回时，此经验将自动隔离）</span>
                <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                  {evidences.map((ev) => (
                    <label key={ev.id} className="row-nowrap" style={{ gap: 5, fontSize: 12, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={form.linkedEvidenceIds.includes(ev.id)}
                        onChange={() => toggleEvidence(ev.id)}
                      />
                      <span className="mono">{ev.code}</span> {ev.title}
                    </label>
                  ))}
                </div>
              </div>
            )}
          </form>
        )}
      </DetailDrawer>

      <ConfirmModal
        open={Boolean(revokeTarget)}
        title="撤回经验记忆"
        description={`确定撤回「${revokeTarget?.title ?? ''}」吗？撤回后立即停止注入 AI 上下文。`}
        defaultReason="已不适用新版产品或缺乏依据"
        confirmText="确认撤回"
        danger
        onClose={() => setRevokeTarget(null)}
        onConfirm={async (reason) => {
          if (!revokeTarget) return;
          await apiRequest(`/api/enterprises/${enterprise.id}/memories/${revokeTarget.id}/revoke`, {
            method: 'POST',
            body: JSON.stringify({ reason }),
          });
          setActiveMemId(null);
          notify('经验记忆已撤回', 'success');
          await loadAll();
          onChanged?.();
        }}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="永久删除经验记忆"
        description={`确定删除「${deleteTarget?.title ?? ''}」吗？仅待审核或已撤回的记忆支持彻底删除，删除后不可恢复。`}
        confirmLabel="确认删除"
        danger
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          await apiRequest(`/api/enterprises/${enterprise.id}/memories/${deleteTarget.id}`, {
            method: 'DELETE',
          });
          setActiveMemId((prev) => (prev === deleteTarget.id ? null : prev));
          notify('经验记忆已删除', 'success');
          await loadAll();
          onChanged?.();
        }}
      />

      <ConfirmModal
        open={Boolean(archiveEpTarget)}
        title="遗忘情景摘要"
        description={`确定遗忘「${archiveEpTarget?.topic ?? ''}」吗？遗忘后 AI 将不再检索到此条摘要。`}
        confirmText="确认遗忘"
        danger
        onClose={() => setArchiveEpTarget(null)}
        onConfirm={async () => {
          if (!archiveEpTarget) return;
          await apiRequest(`/api/enterprises/${enterprise.id}/memory-episodes/${archiveEpTarget.id}`, {
            method: 'DELETE',
          });
          notify('情景摘要已遗忘', 'success');
          await loadAll();
          onChanged?.();
        }}
      />
    </section>
  );
}
