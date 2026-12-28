import type { PetTodoRecord } from '@dofwd-company/contracts';
import { Check, ChevronDown, ChevronRight, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useMemo, useState } from 'react';

function formatDueCountdown(dueAt: string | null): string | null {
  if (!dueAt) return null;
  const target = new Date(dueAt).getTime();
  if (!Number.isFinite(target)) return null;
  const diffMin = Math.round((target - Date.now()) / 60_000);
  if (diffMin < 0) return `已逾期 ${Math.abs(diffMin)}m`;
  if (diffMin < 60) return `${diffMin} 分钟后`;
  const hours = Math.round(diffMin / 60);
  if (hours < 24) return `${hours} 小时后`;
  return `${Math.round(hours / 24)} 天后`;
}

function toDatetimeLocalValue(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function PetTodoPopover({
  todos,
  onAdd,
  onToggle,
  onUpdate,
  onDelete,
  onOpenNote,
  onClose,
}: {
  todos: PetTodoRecord[];
  onAdd: (title: string, dueAt: string | null) => Promise<void>;
  onToggle: (todo: PetTodoRecord) => Promise<void>;
  onUpdate: (todoId: string, patch: { title?: string; dueAt?: string | null }) => Promise<void>;
  onDelete: (todoId: string) => Promise<void>;
  onOpenNote: (todoId: string, linkedNoteId: string | null) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState('');
  const [dueLocal, setDueLocal] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDueLocal, setEditDueLocal] = useState('');
  const [showDone, setShowDone] = useState(false);

  const pendingTodos = useMemo(() => todos.filter((t) => !t.completedAt), [todos]);
  const doneTodos = useMemo(() => todos.filter((t) => Boolean(t.completedAt)), [todos]);

  const handleSubmit = async () => {
    const trimmed = title.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      const dueIso = dueLocal ? new Date(dueLocal).toISOString() : null;
      await onAdd(trimmed, dueIso);
      setTitle('');
      setDueLocal('');
    } finally {
      setSubmitting(false);
    }
  };

  const startEdit = (todo: PetTodoRecord) => {
    setEditingId(todo.id);
    setEditTitle(todo.title);
    setEditDueLocal(toDatetimeLocalValue(todo.dueAt));
  };

  const commitEdit = async (todoId: string) => {
    const trimmed = editTitle.trim();
    if (!trimmed) return;
    const dueIso = editDueLocal ? new Date(editDueLocal).toISOString() : null;
    await onUpdate(todoId, { title: trimmed, dueAt: dueIso });
    setEditingId(null);
  };

  const renderTodoRow = (todo: PetTodoRecord) => {
    const dueText = !todo.completedAt ? formatDueCountdown(todo.dueAt) : null;
    const overdue = Boolean(dueText?.startsWith('已逾期'));
    const isEditing = editingId === todo.id;

    if (isEditing) {
      return (
        <div key={todo.id} className="pet-todo-item is-editing">
          <div className="pet-todo-edit-box">
            <input
              type="text"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void commitEdit(todo.id);
                if (e.key === 'Escape') setEditingId(null);
              }}
              autoFocus
            />
            <div className="pet-todo-form-row">
              <input
                type="datetime-local"
                value={editDueLocal}
                onChange={(e) => setEditDueLocal(e.target.value)}
              />
              <button type="button" className="pet-primary-btn" onClick={() => void commitEdit(todo.id)}>保存</button>
              <button type="button" className="pet-secondary-btn" onClick={() => setEditingId(null)}>取消</button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div key={todo.id} className={`pet-todo-item ${todo.completedAt ? 'is-done' : ''}`}>
        <button
          type="button"
          className={`pet-check-btn ${todo.completedAt ? 'is-checked' : ''}`}
          onClick={() => void onToggle(todo)}
        >
          {todo.completedAt && <Check size={12} />}
        </button>
        <div className="pet-todo-main" onDoubleClick={() => startEdit(todo)}>
          <div className="pet-todo-title">{todo.title}</div>
          <div className="pet-todo-meta">
            {dueText && <span className={overdue ? 'is-overdue' : undefined}>{dueText}</span>}
            <button
              type="button"
              className="pet-note-jump-btn"
              title={todo.noteCount > 0 ? '跳转查看关联笔记' : '为这条待办新建笔记'}
              onClick={() => onOpenNote(todo.id, todo.linkedNoteId)}
            >
              {todo.noteCount > 0 ? `📝 ${todo.noteCount}` : '+ 笔记'}
            </button>
          </div>
        </div>
        <button type="button" className="pet-icon-btn" title="编辑" onClick={() => startEdit(todo)}>
          <Pencil size={13} />
        </button>
        <button type="button" className="pet-icon-btn" title="删除" onClick={() => void onDelete(todo.id)}>
          <Trash2 size={13} />
        </button>
      </div>
    );
  };

  return (
    <div className="pet-drawer pet-todo-popover" onContextMenu={(e) => e.stopPropagation()}>
      <div className="pet-drawer-header">
        <strong>待办事项 ({pendingTodos.length})</strong>
        <button type="button" className="pet-icon-btn" onClick={onClose}>
          <X size={15} />
        </button>
      </div>

      <div className="pet-todo-form">
        <input
          type="text"
          value={title}
          placeholder="一句话待办…"
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void handleSubmit();
          }}
        />
        <div className="pet-todo-form-row">
          <input
            type="datetime-local"
            value={dueLocal}
            onChange={(e) => setDueLocal(e.target.value)}
            title="可选到期时间（临近会自动加密提醒）"
          />
          <button type="button" className="pet-primary-btn" disabled={submitting || !title.trim()} onClick={() => void handleSubmit()}>
            <Plus size={14} /> 添加
          </button>
        </div>
      </div>

      <div className="pet-todo-list">
        {pendingTodos.length === 0 && doneTodos.length === 0 ? (
          <div className="pet-empty-hint">暂无待办，添加后会自动挂在宠物头顶。</div>
        ) : (
          <>
            {pendingTodos.map(renderTodoRow)}
            {doneTodos.length > 0 && (
              <div className="pet-todo-done-section">
                <button
                  type="button"
                  className="pet-todo-done-toggle"
                  onClick={() => setShowDone((v) => !v)}
                >
                  {showDone ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  <span>已完成（{doneTodos.length}）</span>
                </button>
                {showDone && doneTodos.map(renderTodoRow)}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
