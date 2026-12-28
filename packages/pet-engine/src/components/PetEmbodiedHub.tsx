import type { CompanyEventCategory, PetHostMode, PetInstanceRecord } from '@dofwd-company/contracts';
import {
  Activity,
  BarChart3,
  Bot,
  Check,
  ChevronDown,
  ExternalLink,
  Eye,
  FileCheck2,
  Inbox,
  Mic,
  NotebookPen,
  Paperclip,
  Pencil,
  Plus,
  Search,
  Send,
  ShieldAlert,
  Square,
  Trash2,
  Volume2,
  Wallet,
  Wrench,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { speakPetText, startVoiceInput, type VoiceRecorderHandle } from '../audio.js';
import { PetMarkdownPreview } from '../markdown.js';
import type {
  PetCompanyEventView,
  PetCoordinatorChatBridge,
  PetEventsBridge,
  PetHostAdapter,
  PetHubTab,
  PetNativeInboxBridge,
  PetNativeNoteItem,
  PetNativeNotesBridge,
} from '../types.js';
import type { PetVoicePreferences } from '@dofwd-company/contracts';

const EVENT_CAT_LABELS: Record<CompanyEventCategory, string> = {
  task_lifecycle: '任务',
  channel_metrics: '渠道',
  product_evidence: '产品证据',
  product_analytics: '运营数据',
  inbox_todo: '待办审批',
  budget_alert: '预算',
};

function EventCatIcon({ category }: { category: CompanyEventCategory }) {
  switch (category) {
    case 'channel_metrics': return <BarChart3 size={13} />;
    case 'product_evidence': return <FileCheck2 size={13} />;
    case 'product_analytics': return <Activity size={13} />;
    case 'inbox_todo': return <Inbox size={13} />;
    case 'budget_alert': return <Wallet size={13} />;
    default: return <ShieldAlert size={13} />;
  }
}

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Unified 4-in-1 embodied floating hub opened by clicking the pet:
 * - 总控对话 (Official DSH `company-coordinator`)
 * - 公司动态 (Real-time `company_feedback_events` stream)
 * - 待我处理 (Native Unified Inbox + `member_tasks`)
 * - 私有笔记 (Native `member_workspace_items?scope=mine`)
 */
export function PetEmbodiedHub({
  pet,
  adapter,
  mode,
  voicePrefs,
  activeTab,
  onChangeTab,
  coordinatorBridge,
  eventsBridge,
  inboxBridge,
  notesBridge,
  onClose,
}: {
  pet: PetInstanceRecord;
  adapter: PetHostAdapter;
  mode: PetHostMode;
  voicePrefs: PetVoicePreferences;
  activeTab: PetHubTab;
  onChangeTab: (tab: PetHubTab) => void;
  coordinatorBridge?: PetCoordinatorChatBridge;
  eventsBridge?: PetEventsBridge;
  inboxBridge?: PetNativeInboxBridge;
  notesBridge?: PetNativeNotesBridge;
  onClose: () => void;
}) {
  // Coordinator chat state
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [recording, setRecording] = useState(false);
  const [threadMenuOpen, setThreadMenuOpen] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const recorderRef = useRef<VoiceRecorderHandle | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const threadMenuRef = useRef<HTMLDivElement | null>(null);

  // Events filter state
  const [eventCatFilter, setEventCatFilter] = useState<'all' | CompanyEventCategory>('all');

  // Native inbox quick-add state
  const [taskDraft, setTaskDraft] = useState('');
  const [creatingTask, setCreatingTask] = useState(false);

  // Native private notes state
  const [noteQuery, setNoteQuery] = useState('');
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [notePreview, setNotePreview] = useState(false);
  const [noteSaveHint, setNoteSaveHint] = useState('');
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (activeTab === 'events') eventsBridge?.markAllRead();
    if (activeTab === 'inbox') void inboxBridge?.refresh();
    if (activeTab === 'notes') void notesBridge?.refresh();
  }, [activeTab]);

  useEffect(() => {
    if (!threadMenuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (threadMenuRef.current && !threadMenuRef.current.contains(e.target as Node)) {
        setThreadMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [threadMenuOpen]);

  useEffect(() => {
    if (activeTab === 'coordinator' && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [coordinatorBridge?.messages.length, coordinatorBridge?.running, activeTab]);

  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onEsc);
    return () => document.removeEventListener('keydown', onEsc);
  }, [onClose]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  const filteredEvents = useMemo<PetCompanyEventView[]>(() => {
    const src = eventsBridge?.events ?? [];
    if (eventCatFilter === 'all') return src;
    return src.filter((ev) => ev.category === eventCatFilter);
  }, [eventsBridge?.events, eventCatFilter]);

  const noteItems = notesBridge?.items ?? [];
  const filteredNotes = useMemo<PetNativeNoteItem[]>(() => {
    const q = noteQuery.trim().toLowerCase();
    if (!q) return noteItems;
    return noteItems.filter(
      (n) => n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q),
    );
  }, [noteItems, noteQuery]);

  const activeNote = noteItems.find((n) => n.id === selectedNoteId) ?? null;

  useEffect(() => {
    if (!activeNote) return;
    setNoteTitle(activeNote.title);
    setNoteContent(activeNote.content);
    setNoteSaveHint('');
  }, [activeNote?.id]);

  const handleSendCoord = async () => {
    if (!coordinatorBridge) return;
    const text = input.trim();
    if ((!text && pendingFiles.length === 0) || sending) return;
    const filesToSend = [...pendingFiles];
    setSending(true);
    setSendError('');
    setInput('');
    setPendingFiles([]);
    try {
      await coordinatorBridge.sendMessage(text, filesToSend);
    } catch (err) {
      setInput(text);
      setPendingFiles(filesToSend);
      setSendError(err instanceof Error ? err.message : '发送失败，请稍后重试');
    } finally {
      setSending(false);
    }
  };

  const handleMicDown = () => {
    if (recording) return;
    const handle = startVoiceInput(adapter);
    if (!handle) return;
    recorderRef.current = handle;
    setRecording(true);
  };

  const handleMicUp = async () => {
    if (!recorderRef.current) return;
    const handle = recorderRef.current;
    recorderRef.current = null;
    setRecording(false);
    const transcript = await handle.stop();
    if (transcript) setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
  };

  const handleCreateTask = async () => {
    if (!inboxBridge || !taskDraft.trim() || creatingTask) return;
    setCreatingTask(true);
    try {
      await inboxBridge.createTask(taskDraft.trim());
      setTaskDraft('');
    } finally {
      setCreatingTask(false);
    }
  };

  const scheduleNoteSave = (title: string, content: string) => {
    if (!notesBridge || !activeNote) return;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    setNoteSaveHint('保存中…');
    const id = activeNote.id;
    saveTimerRef.current = window.setTimeout(() => {
      void notesBridge
        .updateNote(id, { title: title.trim() || '无标题笔记', content })
        .then(() => setNoteSaveHint('已自动保存'))
        .catch(() => setNoteSaveHint('保存失败'));
    }, 800);
  };

  const isGenerating = Boolean(coordinatorBridge?.running);
  const unreadEvents = eventsBridge?.unreadCount ?? 0;
  const totalInbox = inboxBridge?.counts.totalPending ?? 0;

  return (
    <div
      className="pet-drawer pet-hub-card"
      data-mode={mode}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <div className="pet-drawer-header">
        <div className="pet-drawer-title">
          <span
            className={`pet-coord-dot ${isGenerating ? 'is-running' : coordinatorBridge?.connection === 'connected' ? 'is-online' : ''}`}
          />
          <strong>{pet.name} · 公司总控助手</strong>
        </div>
        <div className="pet-drawer-actions">
          {coordinatorBridge && (
            <button
              type="button"
              className="pet-icon-btn"
              title="在主工作台打开"
              onClick={() => coordinatorBridge.openFullWorkspace()}
            >
              <ExternalLink size={14} />
            </button>
          )}
          <button type="button" className="pet-icon-btn" title="收起 (Esc)" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
      </div>

      {/* 4-in-1 Native Tabs */}
      <div className="pet-hub-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'coordinator'}
          className={`pet-hub-tab ${activeTab === 'coordinator' ? 'is-active' : ''}`}
          onClick={() => onChangeTab('coordinator')}
        >
          <Bot size={13} /> 总控对话
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'events'}
          className={`pet-hub-tab ${activeTab === 'events' ? 'is-active' : ''}`}
          onClick={() => onChangeTab('events')}
        >
          <Activity size={13} /> 动态
          {unreadEvents > 0 && <span className="pet-hub-badge">{unreadEvents > 99 ? '99+' : unreadEvents}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'inbox'}
          className={`pet-hub-tab ${activeTab === 'inbox' ? 'is-active' : ''}`}
          onClick={() => onChangeTab('inbox')}
        >
          <Inbox size={13} /> 待我处理
          {totalInbox > 0 && <span className="pet-hub-badge is-warn">{totalInbox > 99 ? '99+' : totalInbox}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'notes'}
          className={`pet-hub-tab ${activeTab === 'notes' ? 'is-active' : ''}`}
          onClick={() => onChangeTab('notes')}
        >
          <NotebookPen size={13} /> 笔记
        </button>
      </div>

      {/* Tab 1: Coordinator Chat */}
      {activeTab === 'coordinator' && coordinatorBridge && (
        <>
          <div className="pet-coord-bar">
            <div className="pet-coord-thread-picker" ref={threadMenuRef}>
              <button
                type="button"
                className="pet-coord-thread-trigger"
                onClick={() => setThreadMenuOpen((v) => !v)}
              >
                <span>{coordinatorBridge.activeThreadTitle || '新任务对话'}</span>
                <ChevronDown size={13} />
              </button>
              {threadMenuOpen && (
                <div className="pet-coord-thread-menu">
                  <button
                    type="button"
                    className={`pet-coord-thread-option ${!coordinatorBridge.activeThreadId ? 'is-active' : ''}`}
                    onClick={() => {
                      coordinatorBridge.startNewThread();
                      setThreadMenuOpen(false);
                    }}
                  >
                    + 新建空白对话
                  </button>
                  {coordinatorBridge.threads.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`pet-coord-thread-option ${coordinatorBridge.activeThreadId === t.id ? 'is-active' : ''}`}
                      onClick={() => {
                        coordinatorBridge.selectThread(t.id);
                        setThreadMenuOpen(false);
                      }}
                    >
                      {t.title}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button
              type="button"
              className="pet-secondary-btn pet-coord-new-btn"
              onClick={() => coordinatorBridge.startNewThread()}
            >
              <Plus size={12} /> 新对话
            </button>
          </div>

          {coordinatorBridge.pendingApprovalCount > 0 && (
            <button
              type="button"
              className="pet-coord-approval-bar"
              onClick={() => onChangeTab('inbox')}
            >
              有 {coordinatorBridge.pendingApprovalCount} 项操作等待你拍板处理 →
            </button>
          )}

          <div className="pet-chat-messages" ref={listRef}>
            {coordinatorBridge.messages.length === 0 ? (
              <div className="pet-empty-hint">
                直接吩咐公司总控助手即可——调用全套业务工具、委派 10 位 AI 员工、附带文件或按住话筒说话。
              </div>
            ) : (
              coordinatorBridge.messages.map((msg) => (
                <div key={msg.id} className={`pet-chat-msg ${msg.role === 'user' ? 'is-user' : 'is-bot'}`}>
                  {msg.role === 'assistant' && ((msg.toolNames && msg.toolNames.length > 0) || msg.thinkingText) && (
                    <div className="pet-coord-badges">
                      {msg.thinkingText && <span className="pet-coord-badge">思考中…</span>}
                      {msg.toolNames?.slice(0, 3).map((name, i) => (
                        <span key={`${name}-${i}`} className="pet-coord-badge">
                          <Wrench size={10} /> {name}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="pet-chat-bubble">
                    <span className="pet-chat-text">
                      {msg.text || (msg.streaming ? '正在组织回复…' : '（已执行操作）')}
                    </span>
                    {msg.role === 'assistant' && msg.text && !msg.streaming && (
                      <button
                        type="button"
                        className="pet-speak-btn"
                        title="朗读"
                        onClick={() => void speakPetText(msg.text, { ...voicePrefs, enabled: true }, adapter)}
                      >
                        <Volume2 size={12} />
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          {sendError && <div className="pet-chat-error">{sendError}</div>}

          {pendingFiles.length > 0 && (
            <div className="pet-pending-files-bar">
              {pendingFiles.map((file, idx) => (
                <span key={`${file.name}-${idx}`} className="pet-pending-file-chip">
                  {file.name}
                  <button
                    type="button"
                    className="pet-icon-btn"
                    onClick={() => setPendingFiles((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="pet-chat-composer">
            <input
              ref={fileRef}
              type="file"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                if (e.target.files) {
                  setPendingFiles((prev) => [...prev, ...Array.from(e.target.files!)].slice(0, 6));
                }
                e.target.value = '';
              }}
            />
            <button type="button" className="pet-icon-btn" title="添加文件或图片" onClick={() => fileRef.current?.click()}>
              <Paperclip size={15} />
            </button>
            <button
              type="button"
              className={`pet-icon-btn ${recording ? 'is-recording' : ''}`}
              title="按住说话"
              onPointerDown={handleMicDown}
              onPointerUp={() => void handleMicUp()}
              onPointerLeave={() => {
                if (recording) void handleMicUp();
              }}
            >
              <Mic size={15} />
            </button>
            <input
              type="text"
              value={input}
              placeholder={recording ? '正在聆听…松开转文字' : '直接吩咐公司总控助手…'}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSendCoord();
                }
              }}
            />
            {isGenerating && coordinatorBridge.stopGenerating ? (
              <button
                type="button"
                className="pet-stop-btn"
                title="停止生成"
                onClick={() => void coordinatorBridge.stopGenerating!()}
              >
                <Square size={12} />
              </button>
            ) : (
              <button
                type="button"
                className="pet-primary-btn"
                disabled={sending || (!input.trim() && pendingFiles.length === 0)}
                onClick={() => void handleSendCoord()}
              >
                <Send size={14} />
              </button>
            )}
          </div>
        </>
      )}

      {/* Tab 2: Company Events Feed */}
      {activeTab === 'events' && (
        <div className="pet-hub-pane">
          <div className="pet-event-filters">
            <button
              type="button"
              className={`pet-chip ${eventCatFilter === 'all' ? 'is-active' : ''}`}
              onClick={() => setEventCatFilter('all')}
            >
              全部
            </button>
            {(Object.keys(EVENT_CAT_LABELS) as CompanyEventCategory[]).map((cat) => (
              <button
                key={cat}
                type="button"
                className={`pet-chip ${eventCatFilter === cat ? 'is-active' : ''}`}
                onClick={() => setEventCatFilter(cat)}
              >
                {EVENT_CAT_LABELS[cat]}
              </button>
            ))}
          </div>
          <div className="pet-event-list">
            {filteredEvents.length === 0 ? (
              <div className="pet-empty-hint">暂无公司动态，当渠道同步、证据变更、任务完成或预算预警时会自动推送到这里。</div>
            ) : (
              filteredEvents.map((ev) => (
                <button
                  key={ev.id}
                  type="button"
                  className={`pet-event-item is-${ev.severity}`}
                  onClick={() => eventsBridge?.openEventTarget(ev)}
                >
                  <div className="pet-event-item-head">
                    <span className="pet-event-cat">
                      <EventCatIcon category={ev.category} />
                      {EVENT_CAT_LABELS[ev.category]}
                    </span>
                    <span className="pet-event-time">
                      {ev.mergedCount && ev.mergedCount > 1 ? `聚合 ${ev.mergedCount} 条 · ` : ''}
                      {formatShortTime(ev.createdAt)}
                    </span>
                  </div>
                  <div className="pet-event-title">{ev.title}</div>
                  <div className="pet-event-summary">{ev.summary}</div>
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {/* Tab 3: Native Unified Inbox & Member Tasks */}
      {activeTab === 'inbox' && inboxBridge && (
        <div className="pet-hub-pane">
          <div className="pet-inbox-counts">
            <span>闸门 {inboxBridge.counts.pendingConfirm}</span>
            <span>待审 {inboxBridge.counts.pendingReview}</span>
            <span>待发 {inboxBridge.counts.pendingPublish}</span>
            <span>任务 {inboxBridge.counts.assignedTask}</span>
            <button type="button" className="pet-link-btn" onClick={() => inboxBridge.openFullInbox()}>
              完整列表 <ExternalLink size={11} />
            </button>
          </div>
          <div className="pet-inbox-quick-add">
            <input
              type="text"
              value={taskDraft}
              placeholder="快捷新建一条指派给我的任务…"
              onChange={(e) => setTaskDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleCreateTask();
              }}
            />
            <button
              type="button"
              className="pet-primary-btn"
              disabled={creatingTask || !taskDraft.trim()}
              onClick={() => void handleCreateTask()}
            >
              <Plus size={13} /> 添加
            </button>
          </div>
          <div className="pet-event-list">
            {inboxBridge.loading && inboxBridge.items.length === 0 ? (
              <div className="pet-empty-hint">正在读取待我处理…</div>
            ) : inboxBridge.items.length === 0 ? (
              <div className="pet-empty-hint">太棒了，当前没有待处理的审批、审校或任务。</div>
            ) : (
              inboxBridge.items.map((item) => {
                const isTask = item.category === 'assigned_task' && Boolean(item.taskId);
                return (
                  <div key={item.id} className="pet-inbox-row">
                    {isTask ? (
                      <button
                        type="button"
                        className="pet-check-btn"
                        title="标记完成"
                        onClick={() => void inboxBridge.toggleTaskDone(item.taskId!, true)}
                      >
                        <Check size={11} style={{ opacity: 0.25 }} />
                      </button>
                    ) : (
                      <span className={`pet-inbox-dot is-${item.category}`} />
                    )}
                    <button
                      type="button"
                      className="pet-inbox-main"
                      onClick={() => inboxBridge.openItem(item)}
                    >
                      <div className="pet-event-title">{item.title}</div>
                      {item.subtitle && <div className="pet-event-summary">{item.subtitle}</div>}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Tab 4: Native Workspace Private Notes */}
      {activeTab === 'notes' && notesBridge && (
        <div className="pet-hub-pane">
          {!activeNote ? (
            <>
              <div className="pet-notes-toolbar">
                <div className="pet-note-search">
                  <Search size={13} />
                  <input
                    type="text"
                    value={noteQuery}
                    placeholder="搜索我的私有笔记…"
                    onChange={(e) => setNoteQuery(e.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className="pet-primary-btn"
                  onClick={() => {
                    void notesBridge
                      .createNote({ title: '新私有笔记', content: '' })
                      .then((created) => {
                        setSelectedNoteId(created.id);
                        setNotePreview(false);
                      });
                  }}
                >
                  <Plus size={13} /> 新建
                </button>
              </div>
              <div className="pet-event-list">
                {notesBridge.loading && filteredNotes.length === 0 ? (
                  <div className="pet-empty-hint">正在读取我的私有空间…</div>
                ) : filteredNotes.length === 0 ? (
                  <div className="pet-empty-hint">暂无私有笔记，新建内容会自动保存到「文件与草稿 → 我的私有」。</div>
                ) : (
                  filteredNotes.map((note) => (
                    <div key={note.id} className="pet-inbox-row">
                      <button
                        type="button"
                        className="pet-inbox-main"
                        onClick={() => {
                          setSelectedNoteId(note.id);
                          setNotePreview(false);
                        }}
                      >
                        <div className="pet-event-title">{note.title}</div>
                        <div className="pet-event-summary">
                          {note.summary || note.content.slice(0, 60) || '空白笔记'}
                        </div>
                      </button>
                      <button
                        type="button"
                        className="pet-icon-btn"
                        title="删除"
                        onClick={() => void notesBridge.deleteNote(note.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))
                )}
              </div>
              <div className="pet-hub-footer">
                <button type="button" className="pet-link-btn" onClick={() => notesBridge.openSpacesPage()}>
                  打开「文件与草稿 → 我的私有」 <ExternalLink size={11} />
                </button>
              </div>
            </>
          ) : (
            <div className="pet-hub-note-editor">
              <div className="pet-note-toolbar">
                <button type="button" className="pet-secondary-btn" onClick={() => setSelectedNoteId(null)}>
                  返回列表
                </button>
                <span className="pet-save-hint">{noteSaveHint || '私有 · 自动保存'}</span>
                <button
                  type="button"
                  className="pet-icon-btn"
                  title={notePreview ? '编辑' : '预览'}
                  onClick={() => setNotePreview((v) => !v)}
                >
                  {notePreview ? <Pencil size={14} /> : <Eye size={14} />}
                </button>
              </div>
              <input
                type="text"
                className="pet-note-title-input"
                value={noteTitle}
                placeholder="标题"
                onChange={(e) => {
                  const next = e.target.value;
                  setNoteTitle(next);
                  scheduleNoteSave(next, noteContent);
                }}
              />
              {notePreview ? (
                <div className="pet-note-preview">
                  <PetMarkdownPreview content={noteContent || '*空白笔记*'} />
                </div>
              ) : (
                <textarea
                  className="pet-note-textarea"
                  value={noteContent}
                  placeholder="支持 Markdown，停止输入 0.8s 自动同步至「文件与草稿 → 我的私有」…"
                  onChange={(e) => {
                    const next = e.target.value;
                    setNoteContent(next);
                    scheduleNoteSave(noteTitle, next);
                  }}
                />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
