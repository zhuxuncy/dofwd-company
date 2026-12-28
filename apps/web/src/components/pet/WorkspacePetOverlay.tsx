import {
  PetStage,
  type CompanyFeedbackEventRecord,
  type PetCompanyEventView,
  type PetCoordinatorChatBridge,
  type PetCoordinatorMessage,
  type PetEventsBridge,
  type PetNativeInboxBridge,
  type PetNativeInboxItem,
  type PetNativeNoteItem,
  type PetNativeNotesBridge,
  type PetWorkStateSignal,
} from '@dofwd-company/pet-engine';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  apiRequest,
  type ConfirmationGateRecord,
  type ControlSnapshot,
  type TaskThreadSummary,
  type UnifiedInboxResponse,
} from '../../api/client';
import type { ConversationMessage, EnterpriseDshState } from '../../dsh-client';
import { EnterprisePetAdapter } from './EnterprisePetAdapter';
import { useCompanyEventStream } from './useCompanyEventStream';

interface WorkspaceItemRow {
  id: string;
  title: string;
  summary: string;
  content: string;
  tags: string[];
  updatedAt: string;
}

function projectDshMessage(msg: ConversationMessage, streaming = false): PetCoordinatorMessage | null {
  if (msg.role !== 'user' && msg.role !== 'assistant') return null;
  const textParts: string[] = [];
  const reasoningParts: string[] = [];
  const toolNames: string[] = [];
  for (const part of msg.parts) {
    if (part.type === 'text' && part.text.trim()) textParts.push(part.text.trim());
    else if (part.type === 'reasoning' && part.text.trim()) reasoningParts.push(part.text.trim());
    else if (part.type === 'tool') toolNames.push(part.name);
  }
  const text = textParts.join('\n\n').trim();
  const thinkingText = reasoningParts.join('\n').trim() || null;
  if (!text && toolNames.length === 0 && !streaming) return null;
  return {
    id: msg.id,
    role: msg.role,
    text,
    thinkingText: streaming ? thinkingText : null,
    toolNames,
    streaming,
    createdAt: msg.timestampMs ? new Date(msg.timestampMs).toISOString() : null,
  };
}

function toEventView(ev: CompanyFeedbackEventRecord): PetCompanyEventView {
  return {
    id: ev.id,
    category: ev.category,
    eventCode: ev.eventCode,
    severity: ev.severity,
    mood: ev.mood,
    title: ev.title,
    summary: ev.summary,
    targetHref: ev.targetHref,
    createdAt: ev.createdAt,
  };
}

export function WorkspacePetOverlay({
  enterpriseId,
  currentUserId,
  snapshot,
  dshState,
  pendingGates,
  threads,
  activeThread,
  reloadToken = 0,
  onSelectThread,
  onStartNewThread,
  onSendMessage,
  onStopGenerating,
  onOpenFullWorkspace,
  onOpenFullInbox,
  onOpenPetSettings,
  onPetHubOpenChange,
  onRefreshSidebarInbox,
  visible = true,
}: {
  enterpriseId: string;
  currentUserId: string;
  snapshot: ControlSnapshot | null;
  dshState: EnterpriseDshState;
  pendingGates: ConfirmationGateRecord[];
  threads: TaskThreadSummary[];
  activeThread: TaskThreadSummary | null;
  reloadToken?: number;
  onSelectThread: (threadId: string | null) => void;
  onStartNewThread: () => void;
  onSendMessage: (text: string, files: File[]) => Promise<void>;
  onStopGenerating?: () => Promise<void>;
  onOpenFullWorkspace?: () => void;
  onOpenFullInbox?: () => void;
  onOpenPetSettings?: () => void;
  onPetHubOpenChange?: (open: boolean) => void;
  onRefreshSidebarInbox?: () => void;
  visible?: boolean;
}) {
  const navigate = useNavigate();
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() =>
    typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false,
  );
  const [autoHideInFullscreen, setAutoHideInFullscreen] = useState(true);

  const [events, setEvents] = useState<PetCompanyEventView[]>([]);
  const [unreadEvents, setUnreadEvents] = useState(0);
  const [latestIncomingEvent, setLatestIncomingEvent] = useState<PetCompanyEventView | null>(null);

  const [inboxItems, setInboxItems] = useState<PetNativeInboxItem[]>([]);
  const [inboxCounts, setInboxCounts] = useState({
    pendingConfirm: 0,
    pendingReview: 0,
    pendingPublish: 0,
    assignedTask: 0,
    totalPending: 0,
  });
  const [inboxLoading, setInboxLoading] = useState(false);

  const [noteItems, setNoteItems] = useState<PetNativeNoteItem[]>([]);
  const [notesLoading, setNotesLoading] = useState(false);

  const completedTimerRef = useRef<number | null>(null);
  const prevRunningRef = useRef(false);
  const [completedPulse, setCompletedPulse] = useState<{ headline: string; sessionId?: string | null } | null>(null);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    return () => {
      if (completedTimerRef.current) window.clearTimeout(completedTimerRef.current);
    };
  }, []);

  const adapter = useMemo(
    () =>
      new EnterprisePetAdapter({
        enterpriseId,
        mode: 'web_overlay',
        onOpenWorkspace: () => (onOpenFullWorkspace ? onOpenFullWorkspace() : navigate(`/app/c/${enterpriseId}`)),
      }),
    [enterpriseId, navigate, onOpenFullWorkspace],
  );

  // Load initial historical company events
  useEffect(() => {
    apiRequest<{ events: CompanyFeedbackEventRecord[] }>(`/api/enterprises/${enterpriseId}/pet/events?limit=40`)
      .then((res) => {
        setEvents(res.events.map(toEventView));
      })
      .catch(() => undefined);
  }, [enterpriseId, reloadToken]);

  const refreshInbox = useCallback(async () => {
    setInboxLoading(true);
    try {
      const res = await apiRequest<UnifiedInboxResponse>(`/api/enterprises/${enterpriseId}/chat/inbox`);
      setInboxItems(
        res.items.map((item) => ({
          id: item.id,
          category: item.category,
          title: item.title,
          subtitle: item.subtitle,
          taskId: item.taskId ?? null,
          linkedThreadId: item.linkedThreadId ?? null,
          campaignId: item.campaignId ?? null,
          status: item.status ?? undefined,
          createdAt: item.createdAt,
        })),
      );
      setInboxCounts(res.counts);
    } catch {
      // Quietly ignore during restarts
    } finally {
      setInboxLoading(false);
    }
  }, [enterpriseId]);

  const refreshNotes = useCallback(async () => {
    setNotesLoading(true);
    try {
      const res = await apiRequest<{ items: WorkspaceItemRow[] }>(
        `/api/enterprises/${enterpriseId}/workspaces/items?scope=mine`,
      );
      setNoteItems(
        (res.items ?? []).map((row) => ({
          id: row.id,
          title: row.title,
          content: row.content ?? '',
          summary: row.summary ?? '',
          tags: Array.isArray(row.tags) ? row.tags : [],
          updatedAt: row.updatedAt,
        })),
      );
    } catch {
      // Quietly ignore during restarts
    } finally {
      setNotesLoading(false);
    }
  }, [enterpriseId]);

  useEffect(() => {
    void refreshInbox();
    void refreshNotes();
  }, [refreshInbox, refreshNotes]);

  // Real-time SSE stream (`company.event` + `task.updated`)
  useCompanyEventStream(enterpriseId, {
    onCompanyEvent: (rawEvent) => {
      const view = toEventView(rawEvent);
      setEvents((prev) => [view, ...prev.filter((e) => e.id !== view.id)].slice(0, 60));
      setUnreadEvents((c) => c + 1);
      setLatestIncomingEvent(view);
      if (rawEvent.category === 'inbox_todo') {
        void refreshInbox();
        onRefreshSidebarInbox?.();
      }
    },
    onTaskUpdated: () => {
      void refreshInbox();
      onRefreshSidebarInbox?.();
    },
  });

  // Track coordinator running -> idle completion celebration
  useEffect(() => {
    const running = dshState.conversation.running;
    const wasRunning = prevRunningRef.current;
    prevRunningRef.current = running;
    if (wasRunning && !running) {
      let summary = '任务已完成，点击查看详情。';
      for (let i = dshState.conversation.messages.length - 1; i >= 0; i -= 1) {
        const msg = dshState.conversation.messages[i];
        if (msg?.role !== 'assistant') continue;
        const textPart = msg.parts.find((p) => p.type === 'text' && p.text.trim());
        if (textPart && textPart.type === 'text') {
          summary = textPart.text.replace(/\s+/g, ' ').trim().slice(0, 48);
          break;
        }
      }
      setCompletedPulse({ headline: summary, sessionId: dshState.activeSessionId });
      if (completedTimerRef.current) window.clearTimeout(completedTimerRef.current);
      completedTimerRef.current = window.setTimeout(() => setCompletedPulse(null), 4500);
    }
  }, [dshState.conversation.running, dshState.conversation.messages, dshState.activeSessionId]);

  const isStopped = Boolean(snapshot?.stops?.some((s) => s.active && s.projectScope === '*'));

  const coordinatorMessages = useMemo<PetCoordinatorMessage[]>(() => {
    const list: PetCoordinatorMessage[] = [];
    for (const msg of dshState.conversation.messages) {
      const projected = projectDshMessage(msg, false);
      if (projected) list.push(projected);
    }
    if (dshState.conversation.live) {
      const liveProjected = projectDshMessage(dshState.conversation.live, true);
      if (liveProjected) list.push(liveProjected);
    }
    return list;
  }, [dshState.conversation.messages, dshState.conversation.live]);

  const coordinatorBridge = useMemo<PetCoordinatorChatBridge>(
    () => ({
      assistantLabel: '公司总控助手',
      activeThreadId: activeThread?.id ?? null,
      activeThreadTitle: activeThread?.title ?? null,
      threads: threads.slice(0, 20).map((t) => ({
        id: t.id,
        title: t.title || '新对话',
        updatedAt: t.updatedAt,
      })),
      messages: coordinatorMessages,
      running: dshState.conversation.running,
      connection: dshState.connection,
      pendingApprovalCount: pendingGates.length,
      sendMessage: onSendMessage,
      stopGenerating: onStopGenerating,
      selectThread: onSelectThread,
      startNewThread: onStartNewThread,
      openFullWorkspace: () => (onOpenFullWorkspace ? onOpenFullWorkspace() : navigate(`/app/c/${enterpriseId}`)),
    }),
    [
      activeThread?.id,
      activeThread?.title,
      threads,
      coordinatorMessages,
      dshState.conversation.running,
      dshState.connection,
      pendingGates.length,
      onSendMessage,
      onStopGenerating,
      onSelectThread,
      onStartNewThread,
      onOpenFullWorkspace,
      navigate,
      enterpriseId,
    ],
  );

  const eventsBridge = useMemo<PetEventsBridge>(
    () => ({
      events,
      unreadCount: unreadEvents,
      markAllRead: () => setUnreadEvents(0),
      openEventTarget: (ev) => {
        if (ev.targetHref && ev.targetHref.startsWith('/app/')) {
          navigate(ev.targetHref);
        }
      },
    }),
    [events, unreadEvents, navigate],
  );

  const inboxBridge = useMemo<PetNativeInboxBridge>(
    () => ({
      items: inboxItems,
      counts: inboxCounts,
      loading: inboxLoading,
      refresh: refreshInbox,
      createTask: async (title) => {
        await apiRequest(`/api/enterprises/${enterpriseId}/chat/tasks`, {
          method: 'POST',
          body: JSON.stringify({
            title,
            assigneeType: 'human',
            assigneeUserId: currentUserId,
            priority: 'normal',
          }),
        });
        await refreshInbox();
        onRefreshSidebarInbox?.();
      },
      toggleTaskDone: async (taskId, done) => {
        await apiRequest(`/api/enterprises/${enterpriseId}/chat/tasks/${taskId}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: done ? 'done' : 'todo' }),
        });
        await refreshInbox();
        onRefreshSidebarInbox?.();
      },
      openItem: (item) => {
        if (item.linkedThreadId) {
          onSelectThread(item.linkedThreadId);
          onOpenFullWorkspace?.();
        } else if (item.campaignId) {
          navigate(`/app/c/${enterpriseId}/campaigns`);
        } else {
          onOpenFullInbox?.();
        }
      },
      openFullInbox: () => onOpenFullInbox?.(),
    }),
    [inboxItems, inboxCounts, inboxLoading, refreshInbox, enterpriseId, currentUserId, onSelectThread, onOpenFullWorkspace, onOpenFullInbox, onRefreshSidebarInbox, navigate],
  );

  const notesBridge = useMemo<PetNativeNotesBridge>(
    () => ({
      items: noteItems,
      loading: notesLoading,
      refresh: refreshNotes,
      createNote: async (input) => {
        const res = await apiRequest<{ item: WorkspaceItemRow }>(
          `/api/enterprises/${enterpriseId}/workspaces/items`,
          {
            method: 'POST',
            body: JSON.stringify({
              title: input.title,
              content: input.content,
              itemType: 'note',
            }),
          },
        );
        const mapped: PetNativeNoteItem = {
          id: res.item.id,
          title: res.item.title,
          content: res.item.content ?? '',
          summary: res.item.summary ?? '',
          tags: Array.isArray(res.item.tags) ? res.item.tags : [],
          updatedAt: res.item.updatedAt,
        };
        setNoteItems((prev) => [mapped, ...prev.filter((n) => n.id !== mapped.id)]);
        return mapped;
      },
      updateNote: async (itemId, patch) => {
        const res = await apiRequest<{ item: WorkspaceItemRow }>(
          `/api/enterprises/${enterpriseId}/workspaces/items/${itemId}`,
          {
            method: 'PATCH',
            body: JSON.stringify(patch),
          },
        );
        const mapped: PetNativeNoteItem = {
          id: res.item.id,
          title: res.item.title,
          content: res.item.content ?? '',
          summary: res.item.summary ?? '',
          tags: Array.isArray(res.item.tags) ? res.item.tags : [],
          updatedAt: res.item.updatedAt,
        };
        setNoteItems((prev) => prev.map((n) => (n.id === mapped.id ? mapped : n)));
        return mapped;
      },
      deleteNote: async (itemId) => {
        await apiRequest(`/api/enterprises/${enterpriseId}/workspaces/items/${itemId}`, {
          method: 'DELETE',
        });
        setNoteItems((prev) => prev.filter((n) => n.id !== itemId));
      },
      openSpacesPage: () => navigate(`/app/c/${enterpriseId}/spaces`),
    }),
    [noteItems, notesLoading, refreshNotes, enterpriseId, navigate],
  );

  const workState = useMemo<PetWorkStateSignal>(() => {
    if (isStopped) {
      return { state: 'emergency_stop', headline: '已触发紧急停派', updatedAt: new Date().toISOString() };
    }
    const firstApproval = dshState.interactions.find((i) => i.kind === 'approval');
    if (firstApproval || pendingGates.length > 0) {
      return {
        state: 'waiting_approval',
        headline: `有 ${Math.max(1, pendingGates.length)} 项操作等你批准`,
        sessionId: dshState.activeSessionId,
        sessionTitle: dshState.conversation.title,
        pendingCount: Math.max(1, pendingGates.length),
        updatedAt: new Date().toISOString(),
      };
    }
    if (dshState.interactions.some((i) => i.kind === 'question')) {
      return {
        state: 'waiting_question',
        headline: '总控助手正在等你的回答',
        sessionId: dshState.activeSessionId,
        sessionTitle: dshState.conversation.title,
        updatedAt: new Date().toISOString(),
      };
    }
    if (dshState.conversation.running) {
      const hasLiveReasoning = Boolean(
        dshState.conversation.live?.parts.some((p) => p.type === 'reasoning' && p.text.trim()),
      );
      return {
        state: hasLiveReasoning ? 'thinking' : 'working',
        headline: hasLiveReasoning ? '正在认真思考…' : '正在执行任务…',
        sessionId: dshState.activeSessionId,
        sessionTitle: dshState.conversation.title,
        updatedAt: new Date().toISOString(),
      };
    }
    if (completedPulse) {
      return {
        state: 'completed',
        headline: completedPulse.headline,
        sessionId: completedPulse.sessionId ?? dshState.activeSessionId,
        sessionTitle: dshState.conversation.title,
        updatedAt: new Date().toISOString(),
      };
    }
    return {
      state: 'idle',
      headline: '',
      sessionId: dshState.activeSessionId,
      sessionTitle: dshState.conversation.title,
      updatedAt: new Date().toISOString(),
    };
  }, [isStopped, dshState.interactions, dshState.conversation.running, dshState.conversation.live, dshState.conversation.title, dshState.activeSessionId, pendingGates.length, completedPulse]);

  if (!visible || (isFullscreen && autoHideInFullscreen)) return null;

  return (
    <PetStage
      adapter={adapter}
      workState={workState}
      coordinatorBridge={coordinatorBridge}
      eventsBridge={eventsBridge}
      inboxBridge={inboxBridge}
      notesBridge={notesBridge}
      latestIncomingEvent={latestIncomingEvent}
      reloadToken={reloadToken}
      onOpenSettings={onOpenPetSettings}
      onHubOpenChange={onPetHubOpenChange}
      onPreferencesChange={(prefs) => setAutoHideInFullscreen(prefs.autoHideInFullscreen)}
      onWorkSessionFocus={() => (onOpenFullWorkspace ? onOpenFullWorkspace() : navigate(`/app/c/${enterpriseId}`))}
    />
  );
}
