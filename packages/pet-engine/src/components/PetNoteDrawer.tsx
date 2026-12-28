import type { PetNoteRecord, PetTodoRecord } from '@dofwd-company/contracts';
import { Archive, Eye, Pencil, Pin, Plus, Search, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { PetMarkdownPreview } from '../markdown.js';

function formatShortUpdated(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function PetNoteDrawer({
  notes,
  todos,
  initialNoteId,
  initialTodoId,
  onCreate,
  onUpdate,
  onDelete,
  onClose,
}: {
  notes: PetNoteRecord[];
  todos: PetTodoRecord[];
  initialNoteId?: string | null;
  initialTodoId?: string | null;
  onCreate: (input: { todoId?: string | null; title: string; contentMarkdown: string; category: string }) => Promise<PetNoteRecord>;
  onUpdate: (
    noteId: string,
    patch: { title?: string; contentMarkdown?: string; category?: string; pinned?: boolean; archived?: boolean; todoId?: string | null },
  ) => Promise<void>;
  onDelete: (noteId: string) => Promise<void>;
  onClose: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(initialNoteId ?? null);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [previewMode, setPreviewMode] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [draftCategory, setDraftCategory] = useState('日常');
  const [saveHint, setSaveHint] = useState('');
  const saveTimerRef = useRef<number | null>(null);
  const autoCreatedForTodoRef = useRef<string | null>(null);

  const visibleNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return notes.filter((n) => {
      if (!showArchived && n.archivedAt) return false;
      if (categoryFilter !== 'all' && n.category !== categoryFilter) return false;
      if (q && !n.title.toLowerCase().includes(q) && !n.contentMarkdown.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [notes, categoryFilter, showArchived, searchQuery]);

  const categories = useMemo(() => {
    const set = new Set<string>(['日常', '工作', '复盘']);
    notes.forEach((n) => set.add(n.category));
    return Array.from(set);
  }, [notes]);

  const activeNote = notes.find((n) => n.id === selectedId) ?? null;

  useEffect(() => {
    if (initialNoteId) {
      setSelectedId(initialNoteId);
      return;
    }
    if (initialTodoId && autoCreatedForTodoRef.current !== initialTodoId) {
      const existing = notes.find((n) => n.todoId === initialTodoId && !n.archivedAt);
      if (existing) {
        setSelectedId(existing.id);
      } else {
        autoCreatedForTodoRef.current = initialTodoId;
        const todoTitle = todos.find((t) => t.id === initialTodoId)?.title ?? '待办记录';
        void onCreate({
          todoId: initialTodoId,
          title: `${todoTitle} · 过程记录`,
          contentMarkdown: `## ${todoTitle}\n\n- `,
          category: '工作',
        }).then((created) => setSelectedId(created.id));
      }
    } else if (!selectedId && visibleNotes.length > 0) {
      setSelectedId(visibleNotes[0]!.id);
    }
  }, [initialNoteId, initialTodoId]);

  useEffect(() => {
    if (!activeNote) return;
    setDraftTitle(activeNote.title);
    setDraftBody(activeNote.contentMarkdown);
    setDraftCategory(activeNote.category);
    setSaveHint(formatShortUpdated(activeNote.updatedAt) ? `更新于 ${formatShortUpdated(activeNote.updatedAt)}` : '');
  }, [activeNote?.id]);

  const saveImmediately = () => {
    if (!activeNote) return;
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    setSaveHint('保存中…');
    void onUpdate(activeNote.id, {
      title: draftTitle,
      contentMarkdown: draftBody,
      category: draftCategory || '日常',
    }).then(() => setSaveHint('已保存'));
  };

  // Debounced autosave (800ms after user stops typing)
  const scheduleSave = (patch: { title?: string; contentMarkdown?: string; category?: string }) => {
    if (!activeNote) return;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    setSaveHint('保存中…');
    const targetId = activeNote.id;
    saveTimerRef.current = window.setTimeout(() => {
      void onUpdate(targetId, patch).then(() => {
        setSaveHint('已自动保存');
      });
    }, 800);
  };

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  const handleNew = async () => {
    const created = await onCreate({
      todoId: null,
      title: '新建笔记',
      contentMarkdown: '',
      category: categoryFilter === 'all' ? '日常' : categoryFilter,
    });
    setSelectedId(created.id);
    setPreviewMode(false);
  };

  return (
    <div
      className="pet-drawer pet-note-drawer"
      onContextMenu={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          saveImmediately();
        }
      }}
    >
      <div className="pet-drawer-header">
        <strong>Markdown 笔记</strong>
        <div className="pet-drawer-actions">
          <button type="button" className="pet-primary-btn" onClick={() => void handleNew()}>
            <Plus size={14} /> 新建
          </button>
          <button type="button" className="pet-icon-btn" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
      </div>

      <div className="pet-note-filters">
        <div className="pet-note-search">
          <Search size={13} />
          <input
            type="text"
            value={searchQuery}
            placeholder="搜索标题或正文…"
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
        <button
          type="button"
          className={`pet-chip ${categoryFilter === 'all' ? 'is-active' : ''}`}
          onClick={() => setCategoryFilter('all')}
        >
          全部
        </button>
        {categories.map((cat) => (
          <button
            key={cat}
            type="button"
            className={`pet-chip ${categoryFilter === cat ? 'is-active' : ''}`}
            onClick={() => setCategoryFilter(cat)}
          >
            {cat}
          </button>
        ))}
        <button
          type="button"
          className={`pet-chip ${showArchived ? 'is-active' : ''}`}
          onClick={() => setShowArchived((v) => !v)}
        >
          含归档
        </button>
      </div>

      <div className="pet-note-layout">
        <div className="pet-note-sidebar">
          {visibleNotes.length === 0 ? (
            <div className="pet-empty-hint">{searchQuery.trim() ? '无匹配笔记' : '暂无笔记'}</div>
          ) : (
            visibleNotes.map((note) => (
              <button
                key={note.id}
                type="button"
                className={`pet-note-list-item ${note.id === activeNote?.id ? 'is-active' : ''}`}
                onClick={() => setSelectedId(note.id)}
              >
                <div className="pet-note-item-title">
                  {note.pinned && <Pin size={11} />}
                  <span>{note.title}</span>
                </div>
                <div className="pet-note-item-meta">
                  <span>{note.category}</span>
                  {note.archivedAt && <span>已归档</span>}
                </div>
              </button>
            ))
          )}
        </div>

        <div className="pet-note-editor">
          {!activeNote ? (
            <div className="pet-empty-hint">选择或新建一篇笔记</div>
          ) : (
            <>
              <div className="pet-note-toolbar">
                <input
                  type="text"
                  className="pet-note-title-input"
                  value={draftTitle}
                  placeholder="笔记标题"
                  onChange={(e) => {
                    const next = e.target.value;
                    setDraftTitle(next);
                    scheduleSave({ title: next, contentMarkdown: draftBody, category: draftCategory });
                  }}
                />
                <button
                  type="button"
                  className="pet-icon-btn"
                  title={previewMode ? '切换编辑' : '预览 Markdown'}
                  onClick={() => setPreviewMode((v) => !v)}
                >
                  {previewMode ? <Pencil size={14} /> : <Eye size={14} />}
                </button>
                <button
                  type="button"
                  className={`pet-icon-btn ${activeNote.pinned ? 'is-active' : ''}`}
                  title={activeNote.pinned ? '取消置顶' : '置顶'}
                  onClick={() => void onUpdate(activeNote.id, { pinned: !activeNote.pinned })}
                >
                  <Pin size={14} />
                </button>
                <button
                  type="button"
                  className={`pet-icon-btn ${activeNote.archivedAt ? 'is-active' : ''}`}
                  title={activeNote.archivedAt ? '取消归档' : '归档'}
                  onClick={() => void onUpdate(activeNote.id, { archived: !activeNote.archivedAt })}
                >
                  <Archive size={14} />
                </button>
                <button
                  type="button"
                  className="pet-icon-btn"
                  title="删除"
                  onClick={() => {
                    void onDelete(activeNote.id).then(() => setSelectedId(null));
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </div>

              <div className="pet-note-meta-bar">
                <input
                  type="text"
                  value={draftCategory}
                  placeholder="分类"
                  onChange={(e) => {
                    const next = e.target.value || '日常';
                    setDraftCategory(next);
                    scheduleSave({ title: draftTitle, contentMarkdown: draftBody, category: next });
                  }}
                />
                {activeNote.todoId && (
                  <span className="pet-note-linked-badge">
                    关联待办：{todos.find((t) => t.id === activeNote.todoId)?.title ?? '已关联'}
                  </span>
                )}
                <span className="pet-save-hint">{saveHint}</span>
              </div>

              {previewMode ? (
                <div className="pet-note-preview">
                  <PetMarkdownPreview content={draftBody || '*空白笔记*'} />
                </div>
              ) : (
                <textarea
                  className="pet-note-textarea"
                  value={draftBody}
                  placeholder="支持 Markdown（# 标题、- 列表、- [ ] 待办、**加粗**、`代码`），停止输入 0.8s 自动保存，⌘/Ctrl+S 立即保存…"
                  onChange={(e) => {
                    const next = e.target.value;
                    setDraftBody(next);
                    scheduleSave({ title: draftTitle, contentMarkdown: next, category: draftCategory });
                  }}
                />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
