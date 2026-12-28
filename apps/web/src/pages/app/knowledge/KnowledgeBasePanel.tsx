import {
  Archive,
  BookOpen,
  ChevronDown,
  ChevronRight,
  FileText,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  apiRequest,
  type AiRoleKey,
  type EnterpriseSummary,
  type KnowledgeDocCategory,
  type KnowledgeDocRecord,
} from '../../../api/client';
import { CardGridSkeleton } from '../../../components/AppLoading';
import { AppSelect } from '../../../components/AppSelect';
import { ConfirmModal } from '../../../components/ConfirmModal';
import { DetailDrawer } from '../../../components/DetailDrawer';
import { useToast } from '../../../components/ToastProvider';
import { hasPermission } from '../../../lib/permissions';
import { MarkdownMessage } from '../chat/MarkdownMessage';

const CATEGORY_LABELS: Record<KnowledgeDocCategory, string> = {
  industry: '行业背景',
  competitor: '竞品分析',
  channel_rule: '渠道规则',
  brand_guide: '品牌规范',
  methodology: '方法论',
};

const ROLE_OPTIONS: Array<{ key: AiRoleKey; label: string }> = [
  { key: 'role_a07', label: '产品定位参谋' },
  { key: 'role_a04', label: '内容创作专家' },
  { key: 'role_a05', label: '渠道增长分析师' },
  { key: 'role_a03', label: '数据复盘参谋' },
];

interface DocFormState {
  editingId: string | null;
  title: string;
  category: KnowledgeDocCategory;
  summary: string;
  content: string;
  roleKeys: AiRoleKey[];
  tagsText: string;
}

const EMPTY_FORM: DocFormState = {
  editingId: null,
  title: '',
  category: 'industry',
  summary: '',
  content: '',
  roleKeys: [],
  tagsText: '',
};

export function KnowledgeBasePanel({
  enterprise,
  onChanged,
}: {
  enterprise: EnterpriseSummary;
  onChanged?: () => void;
}) {
  const { notify } = useToast();
  const canEdit = hasPermission(enterprise, 'product:edit');

  const [docs, setDocs] = useState<KnowledgeDocRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [platformOpen, setPlatformOpen] = useState(false);
  const [platformQuery, setPlatformQuery] = useState('');
  const [platformRole, setPlatformRole] = useState('');

  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [form, setForm] = useState<DocFormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<KnowledgeDocRecord | null>(null);

  async function loadDocs() {
    setLoading(true);
    try {
      const res = await apiRequest<{ docs: KnowledgeDocRecord[] }>(
        `/api/enterprises/${enterprise.id}/knowledge`,
      );
      setDocs(res.docs);
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载行业知识失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadDocs();
  }, [enterprise.id]);

  const enterpriseDocs = useMemo(
    () => docs.filter((d) => d.source === 'enterprise'),
    [docs],
  );
  const platformDocs = useMemo(
    () => docs.filter((d) => d.source === 'platform'),
    [docs],
  );
  const filteredPlatformDocs = useMemo(() => {
    const q = platformQuery.trim().toLowerCase();
    return platformDocs.filter((doc) => {
      if (platformRole && doc.roleKeys.length > 0 && !doc.roleKeys.includes(platformRole as AiRoleKey)) {
        return false;
      }
      if (!q) return true;
      return (
        doc.title.toLowerCase().includes(q) ||
        doc.summary.toLowerCase().includes(q) ||
        doc.content.toLowerCase().includes(q)
      );
    });
  }, [platformDocs, platformQuery, platformRole]);

  const activeDoc = useMemo(
    () => docs.find((d) => d.id === activeDocId) ?? null,
    [docs, activeDocId],
  );

  function roleSummary(roleKeys: AiRoleKey[]) {
    if (roleKeys.length === 0) return '全部 AI 员工';
    return roleKeys.map((k) => ROLE_OPTIONS.find((r) => r.key === k)?.label ?? k).join(' · ');
  }

  function toggleFormRole(key: AiRoleKey) {
    if (!form) return;
    setForm({
      ...form,
      roleKeys: form.roleKeys.includes(key)
        ? form.roleKeys.filter((k) => k !== key)
        : [...form.roleKeys, key],
    });
  }

  function openEditDoc(doc: KnowledgeDocRecord) {
    setActiveDocId(null);
    setForm({
      editingId: doc.id,
      title: doc.title,
      category: doc.category,
      summary: doc.summary,
      content: doc.content,
      roleKeys: doc.roleKeys,
      tagsText: doc.tags.join(' '),
    });
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setSaving(true);
    const payload = {
      title: form.title.trim(),
      category: form.category,
      summary: form.summary.trim(),
      content: form.content.trim(),
      roleKeys: form.roleKeys,
      tags: form.tagsText
        .split(/[,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 12),
    };
    try {
      if (form.editingId) {
        await apiRequest(`/api/enterprises/${enterprise.id}/knowledge/${form.editingId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        notify('知识文档已更新', 'success');
      } else {
        await apiRequest(`/api/enterprises/${enterprise.id}/knowledge`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        notify('知识文档已创建并按角色自动挂载', 'success');
      }
      setForm(null);
      await loadDocs();
      onChanged?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存知识文档失败', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleArchive(doc: KnowledgeDocRecord) {
    const nextStatus = doc.status === 'active' ? 'archived' : 'active';
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/knowledge/${doc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      notify(nextStatus === 'archived' ? '已归档，将立即退出 AI 检索' : '已恢复生效', 'success');
      await loadDocs();
      onChanged?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新状态失败', 'error');
    }
  }

  return (
    <section id="doc-chapter-knowledge" className="doc-chapter" aria-label="行业知识">
      <div className="doc-chapter-head">
        <div>
          <h2 className="doc-chapter-title">
            行业知识
            <span className="doc-chapter-count">
              公司文档 {enterpriseDocs.length} 篇
            </span>
          </h2>
          <p className="doc-chapter-sub">
            存放行业背景、竞品分析与渠道规则；点击文档在右侧舒适阅读或编辑。
          </p>
        </div>
        {canEdit && (
          <div className="doc-chapter-actions">
            <button
              type="button"
              className="doc-add-btn"
              style={{ marginLeft: 0 }}
              onClick={() => setForm({ ...EMPTY_FORM })}
            >
              <Plus size={13} /> 新建文档
            </button>
          </div>
        )}
      </div>

      {/* Company-authored sub-pages */}
      {loading ? (
        <CardGridSkeleton count={3} columns={2} label="正在加载行业知识…" />
      ) : enterpriseDocs.length === 0 ? (
        <div className="muted" style={{ fontSize: 13.5, padding: '2px 0' }}>
          暂未添加本公司专属知识文档，当前可直接使用下方平台预置方法论。
        </div>
      ) : (
        <div className="doc-item-list">
          {enterpriseDocs.map((doc) => (
            <div
              key={doc.id}
              role="button"
              tabIndex={0}
              className={`doc-item-row ${doc.status === 'archived' ? 'is-muted' : ''}`}
              onClick={() => setActiveDocId(doc.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setActiveDocId(doc.id);
                }
              }}
            >
              <FileText size={15} className="muted" style={{ marginTop: 3, flex: 'none' }} />
              <div className="doc-item-main">
                <div className="doc-item-top">
                  <span className="doc-item-title">{doc.title}</span>
                  <span className="ui-badge badge-brand">{CATEGORY_LABELS[doc.category]}</span>
                  {doc.status === 'archived' && (
                    <span className="ui-badge badge-muted">已归档</span>
                  )}
                </div>
                <div className="doc-item-sub">{doc.summary || roleSummary(doc.roleKeys)}</div>
              </div>
              <div className="doc-item-side">
                <ChevronRight size={14} className="muted" />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Collapsible Platform Preset Methodology Docs */}
      {platformDocs.length > 0 && (
        <div>
          <button
            type="button"
            className="doc-disclosure"
            aria-expanded={platformOpen}
            onClick={() => setPlatformOpen((v) => !v)}
          >
            <span className="doc-disclosure-left">
              {platformOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <BookOpen size={13} />
              平台预置方法论（{platformDocs.length} 篇 · 只读）
            </span>
            <span className="muted" style={{ fontSize: 11.5 }}>开箱即用</span>
          </button>
          {platformOpen && (
            <div className="doc-disclosure-body">
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <div className="doc-compact-search">
                  <Search size={12} className="tp-search-icon" />
                  <input
                    className="ui-input ui-input-sm"
                    placeholder="检索方法论…"
                    value={platformQuery}
                    onChange={(e) => setPlatformQuery(e.target.value)}
                  />
                </div>
                <AppSelect
                  size="sm"
                  style={{ width: 'auto', minWidth: 132 }}
                  value={platformRole}
                  onChange={setPlatformRole}
                  options={[
                    { value: '', label: '全部 AI 角色' },
                    ...ROLE_OPTIONS.map((r) => ({ value: r.key, label: r.label })),
                  ]}
                />
              </div>

              <div className="doc-item-list">
                {filteredPlatformDocs.map((doc) => (
                  <div
                    key={doc.id}
                    role="button"
                    tabIndex={0}
                    className="doc-item-row"
                    onClick={() => setActiveDocId(doc.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setActiveDocId(doc.id);
                      }
                    }}
                  >
                    <BookOpen size={14} className="muted" style={{ marginTop: 4, flex: 'none' }} />
                    <div className="doc-item-main">
                      <div className="doc-item-top">
                        <span className="doc-item-title">{doc.title}</span>
                        <span className="ui-badge badge-muted">{CATEGORY_LABELS[doc.category]}</span>
                      </div>
                      <div className="doc-item-sub">{doc.summary || roleSummary(doc.roleKeys)}</div>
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

      {/* Read Drawer */}
      <DetailDrawer
        open={Boolean(activeDoc)}
        width="lg"
        title={activeDoc?.title ?? '知识详情'}
        subtitle={
          activeDoc
            ? `${CATEGORY_LABELS[activeDoc.category]} · ${activeDoc.source === 'platform' ? '平台预置（只读）' : `公司自建 v${activeDoc.version}`}`
            : undefined
        }
        onClose={() => setActiveDocId(null)}
        footer={
          activeDoc && canEdit && activeDoc.source === 'enterprise' ? (
            <>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-danger"
                onClick={() => setDeleteTarget(activeDoc)}
              >
                <Trash2 size={13} /> 删除
              </button>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost"
                onClick={() => void handleToggleArchive(activeDoc)}
              >
                {activeDoc.status === 'active' ? (
                  <>
                    <Archive size={13} /> 归档
                  </>
                ) : (
                  <>
                    <RotateCcw size={13} /> 恢复生效
                  </>
                )}
              </button>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-primary"
                onClick={() => openEditDoc(activeDoc)}
              >
                <Pencil size={13} /> 编辑知识
              </button>
            </>
          ) : undefined
        }
      >
        {activeDoc && (
          <>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <span className="ui-badge badge-brand">{CATEGORY_LABELS[activeDoc.category]}</span>
              <span className={`ui-badge ${activeDoc.status === 'active' ? 'badge-active' : 'badge-muted'}`}>
                {activeDoc.status === 'active' ? '生效中' : '已归档'}
              </span>
              {activeDoc.source === 'platform' && (
                <span className="ui-badge badge-muted">平台只读</span>
              )}
              {activeDoc.tags.map((t) => (
                <span key={t} className="ui-badge badge-muted">#{t}</span>
              ))}
            </div>
            <div className="muted" style={{ fontSize: 12 }}>
              挂载角色：{roleSummary(activeDoc.roleKeys)}
            </div>
            {activeDoc.summary && (
              <div className="ui-card-subtle" style={{ fontSize: 13, lineHeight: 1.55 }}>
                {activeDoc.summary}
              </div>
            )}
            <div className="tp-section-card" style={{ padding: 16 }}>
              <MarkdownMessage text={activeDoc.content} />
            </div>
          </>
        )}
      </DetailDrawer>

      {/* Create / Edit Drawer */}
      <DetailDrawer
        open={Boolean(form)}
        width="lg"
        title={form?.editingId ? '编辑公司知识' : '新建公司知识'}
        subtitle="支持 Markdown 格式；挂载角色后 AI 会话与推广生成会自动召回。"
        onClose={() => setForm(null)}
        footer={
          <>
            <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => setForm(null)}>
              取消
            </button>
            <button
              type="submit"
              form="knowledge-edit-form"
              className="ui-btn ui-btn-sm ui-btn-primary"
              disabled={saving}
            >
              {saving ? '保存中…' : '保存知识'}
            </button>
          </>
        }
      >
        {form && (
          <form id="knowledge-edit-form" className="stack" style={{ gap: 14 }} onSubmit={handleSave}>
            <div className="grid-2" style={{ gap: 12 }}>
              <label className="ui-label">
                文档标题
                <input
                  className="ui-input"
                  required
                  placeholder="例如：2026 小红书效率工具避坑清单"
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                />
              </label>
              <label className="ui-label">
                知识分类
                <AppSelect
                  value={form.category}
                  onChange={(v) => setForm({ ...form, category: v as KnowledgeDocCategory })}
                  options={Object.entries(CATEGORY_LABELS).map(([k, v]) => ({ value: k, label: v }))}
                />
              </label>
            </div>
            <label className="ui-label">
              一句话摘要（可选）
              <input
                className="ui-input"
                placeholder="帮助 AI 和同事快速判断这篇知识讲什么"
                value={form.summary}
                onChange={(e) => setForm({ ...form, summary: e.target.value })}
              />
            </label>
            <label className="ui-label">
              正文内容（支持 Markdown）
              <textarea
                className="ui-textarea"
                rows={10}
                required
                placeholder="填写具体的行业规律、竞品对比维度或渠道发布规则…"
                value={form.content}
                onChange={(e) => setForm({ ...form, content: e.target.value })}
              />
            </label>
            <div className="tp-field">
              <span className="tp-field-label">挂载给哪些 AI 员工（不选则对全部角色生效）</span>
              <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                {ROLE_OPTIONS.map((r) => (
                  <label key={r.key} className="row-nowrap" style={{ gap: 5, fontSize: 12.5, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={form.roleKeys.includes(r.key)}
                      onChange={() => toggleFormRole(r.key)}
                    />
                    {r.label}
                  </label>
                ))}
              </div>
            </div>
            <label className="ui-label">
              标签（空格或逗号分隔，可选）
              <input
                className="ui-input"
                placeholder="小红书 竞品 避坑"
                value={form.tagsText}
                onChange={(e) => setForm({ ...form, tagsText: e.target.value })}
              />
            </label>
          </form>
        )}
      </DetailDrawer>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="删除公司知识文档"
        description={`确定永久删除「${deleteTarget?.title ?? ''}」吗？如只想临时停用，建议改为「归档」。`}
        defaultReason="内容已过时，清理移除"
        confirmText="确认删除"
        danger
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          await apiRequest(`/api/enterprises/${enterprise.id}/knowledge/${deleteTarget.id}`, {
            method: 'DELETE',
          });
          setActiveDocId(null);
          notify('知识文档已删除', 'success');
          await loadDocs();
          onChanged?.();
        }}
      />
    </section>
  );
}
