import {
  AlertCircle,
  ArrowDown,
  Lock,
  Menu,
  PanelLeft,
  PanelRight,
  Pencil,
  Sparkles,
  Upload,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import {
  apiRequest,
  type ConfirmationGateRecord,
  type ControlSnapshot,
  type EnterpriseSummary,
  type MemberTaskPriority,
  type MemberTaskQueueResponse,
  type MemberTaskStatus,
  type TaskThreadArtifactsResponse,
  type TaskThreadCampaignActionPayload,
  type TaskThreadSummary,
  type UnifiedInboxItem,
  type UnifiedInboxResponse,
  type UserInfo,
} from '../../../api/client';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { WorkspacePetOverlay } from '../../../components/pet/WorkspacePetOverlay';
import { useToast } from '../../../components/ToastProvider';
import { EnterpriseDshStore, type EnterpriseDshState } from '../../../dsh-client';
import { MotionPageTransition } from '../../../lib/motion';
import { hasPermission } from '../../../lib/permissions';
import { CommandPalette } from '../../../shell/CommandPalette';
import { EmergencyModal } from '../../../shell/EmergencyModal';
import { SettingsModal } from '../../../shell/SettingsModal';
import { ChatSidebar } from './ChatSidebar';
import { ConfirmationGateBar } from './ConfirmationGateBar';
import { DshInteractionDock, DshTranscriptView, extractDshPreviewTargets } from './DshTranscriptView';
import { FilePreviewModal, type PreviewTarget } from './FilePreviewModal';
import { MyTasksPanel, type MemberTaskPatchInput } from './MyTasksPanel';
import { SecretKeyEntryModal } from './SecretKeyEntryModal';
import { isSafeInternalAppHref, type SmartUiAction } from './smart-ui/types';
import { ThreadArtifactPane } from './ThreadArtifactPane';
import { MAX_COMPOSER_FILES, normalizeIncomingFiles, ThreadComposer } from './ThreadComposer';
import { useResizablePane } from './useResizablePane';

const EMPTY_DSH_STATE: EnterpriseDshState = {
  connection: 'sleeping',
  issue: '',
  runtimeLoaded: false,
  syncing: false,
  models: [],
  defaultModel: null,
  coordinatorPreset: 'company-coordinator',
  rolePresets: {},
  bindings: {},
  bindingChains: {},
  activeRoomId: null,
  activeThreadId: null,
  activeRoleKey: null,
  activeSessionId: null,
  conversation: {
    sessionId: null,
    agentPreset: null,
    permissionPreset: null,
    teamEnabled: false,
    title: null,
    model: null,
    running: false,
    messages: [],
    turnRecords: [],
    live: null,
    cursor: -1,
    firstSeq: null,
    hasMore: false,
    revision: 0,
    attempt: null,
  },
  archivedSegments: [],
  unloadedArchived: [],
  canLoadEarlier: false,
  interactions: [],
  submittingIds: new Set(),
};

const QUICK_STARTERS = [
  {
    title: '策划并生成小红书图文',
    prompt: '面向 2–10 人小团队负责人，写一篇介绍产品核心价值的实用小红书图文，并设计 4 张高清中文卡片套图。',
  },
  {
    title: '制作 30 秒竖屏短视频',
    prompt: '帮我写一份 30 秒竖屏口播短视频剧本，确认后拆镜创建视频项目。',
  },
  {
    title: '做本周渠道与漏斗复盘',
    prompt: '帮我查询最近的推广复盘、创作者渠道快照和官网漏斗数据，给出 3 条下周可直接执行的动作。',
  },
  {
    title: '盘点产品档案与有效证据',
    prompt: '读取当前公司的 L1 产品档案和有效 L2 证据清单，帮我梳理还缺哪些可引用的事实依据。',
  },
];

function emptyDshSubscribe() {
  return () => undefined;
}

function emptyDshSnap(): EnterpriseDshState {
  return EMPTY_DSH_STATE;
}

/**
 * Unified Three-Column Task Thread Workbench (REQ-046 Phase 2):
 * - Left: Task threads (private / team) + 待我处理 inbox + collapsible platform ledgers.
 * - Center: Single `company-coordinator` Agent Harness session (no IM groups, no DMs, no @ rules).
 * - Right: Real-time artifact workbench synced to the active thread's latest campaign / video / files.
 */
export function AgentChatWorkspace({
  user,
  enterprises,
  enterprise,
  snapshot,
  subSegment,
  currentSectionTitle,
  toolContent,
  modelsRevision,
  onRefresh,
}: {
  user: UserInfo;
  enterprises: EnterpriseSummary[];
  enterprise: EnterpriseSummary;
  snapshot: ControlSnapshot | null;
  subSegment: string;
  currentSectionTitle: string;
  toolContent?: ReactNode;
  modelsRevision?: number;
  onRefresh: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { notify } = useToast();
  const isToolView = subSegment !== '';
  const pendingSeedThreadRef = useRef<string | null>(null);

  const [threads, setThreads] = useState<TaskThreadSummary[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [artifacts, setArtifacts] = useState<TaskThreadArtifactsResponse | null>(null);
  const [creatingThread, setCreatingThread] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const [taskQueue, setTaskQueue] = useState<MemberTaskQueueResponse | null>(null);
  const [unifiedInbox, setUnifiedInbox] = useState<UnifiedInboxResponse | null>(null);
  const [showingTasks, setShowingTasks] = useState(false);
  const [tasksInitialTab, setTasksInitialTab] = useState<'assigned_to_me' | 'review_by_me' | 'assigned_by_me' | 'needs_reassign'>('assigned_to_me');

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('dc-sidebar-collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [isCompactViewport, setIsCompactViewport] = useState(() => window.innerWidth <= 960);
  const [artifactOpen, setArtifactOpen] = useState(false);
  const [artifactTab, setArtifactTab] = useState<'deliverable' | 'video' | 'file'>('deliverable');
  const [activePreviewTarget, setActivePreviewTarget] = useState<PreviewTarget | null>(null);
  const [fullscreenTarget, setFullscreenTarget] = useState<PreviewTarget | null>(null);
  const [videoRefreshSignal, setVideoRefreshSignal] = useState(0);

  const [renameTarget, setRenameTarget] = useState<TaskThreadSummary | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [shareConfirmTarget, setShareConfirmTarget] = useState<TaskThreadSummary | null>(null);
  const [secretGateTarget, setSecretGateTarget] = useState<ConfirmationGateRecord | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'appearance' | 'pet' | 'history' | 'account' | 'shortcuts'>('appearance');
  const [petVisible, setPetVisible] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('dofwd-pet-overlay-visible') !== '0';
    } catch {
      return true;
    }
  });
  const [petReloadToken, setPetReloadToken] = useState(0);
  const [petChatOpen, setPetChatOpen] = useState(false);
  const [emergencyOpen, setEmergencyOpen] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>(() => {
    try {
      const saved = localStorage.getItem('dc-theme');
      if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
    } catch {
      // ignore
    }
    return 'system';
  });
  const [accent, setAccent] = useState<string>(() => {
    try {
      return localStorage.getItem('dc-accent') || 'indigo';
    } catch {
      return 'indigo';
    }
  });

  useEffect(() => {
    document.documentElement.dataset.personalTheme = theme;
    try {
      localStorage.setItem('dc-theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.personalAccent = accent;
    try {
      localStorage.setItem('dc-accent', accent);
    } catch {
      // ignore
    }
  }, [accent]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const wasRunningRef = useRef(false);
  const dragDepthRef = useRef(0);
  const [composerFiles, setComposerFiles] = useState<File[]>([]);
  const [dragOverChat, setDragOverChat] = useState(false);

  const [dshStore, setDshStore] = useState<EnterpriseDshStore | null>(null);
  useEffect(() => {
    const store = new EnterpriseDshStore(enterprise.id);
    setDshStore(store);
    void store.refreshRuntime().catch(() => undefined);
    return () => {
      store.dispose();
    };
  }, [enterprise.id]);

  const dshState = useSyncExternalStore(
    dshStore ? dshStore.subscribe : emptyDshSubscribe,
    dshStore ? dshStore.snapshot : emptyDshSnap,
  );

  // Propagate changes saved in「公司模型 → 默认模型」into the active DSH store & idle threads.
  const prevModelsRevisionRef = useRef(modelsRevision);
  useEffect(() => {
    if (prevModelsRevisionRef.current === modelsRevision) return;
    prevModelsRevisionRef.current = modelsRevision;
    dshStore?.invalidateRuntime();
  }, [modelsRevision, dshStore]);

  const leftPane = useResizablePane({
    side: 'left',
    storageKey: 'dc-left-w',
    defaultWidth: 256,
    minWidth: 208,
    maxWidth: 360,
  });

  const rightMaxWidth = useCallback(() => Math.max(420, Math.round(window.innerWidth * 0.62)), []);
  const rightPane = useResizablePane({
    side: 'right',
    storageKey: 'dc-right-w',
    defaultWidth: 440,
    minWidth: 340,
    maxWidth: rightMaxWidth,
  });

  useEffect(() => {
    const onResize = () => setIsCompactViewport(window.innerWidth <= 960);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('dc-sidebar-collapsed', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleSidebarCollapsed();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleSidebarCollapsed]);

  const loadThreads = useCallback(async (pickFirst = false) => {
    try {
      const res = await apiRequest<{ threads: TaskThreadSummary[] }>(
        `/api/enterprises/${enterprise.id}/threads`,
      );
      setThreads(res.threads);
      setActiveThreadId((prev) => {
        if (prev && res.threads.some((t) => t.id === prev)) return prev;
        if (pickFirst && res.threads.length > 0) return res.threads[0]!.id;
        return null;
      });
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载任务线程失败', 'error');
    }
  }, [enterprise.id, notify]);

  const loadInbox = useCallback(async () => {
    try {
      const [inbox, queue] = await Promise.all([
        apiRequest<UnifiedInboxResponse>(`/api/enterprises/${enterprise.id}/chat/inbox`),
        apiRequest<MemberTaskQueueResponse>(`/api/enterprises/${enterprise.id}/chat/my-tasks`),
      ]);
      setUnifiedInbox(inbox);
      setTaskQueue(queue);
    } catch {
      // Non-blocking background refresh.
    }
  }, [enterprise.id]);

  const loadArtifacts = useCallback(async (threadId: string | null) => {
    if (!threadId) {
      setArtifacts(null);
      setArtifactOpen(false);
      return;
    }
    try {
      const res = await apiRequest<TaskThreadArtifactsResponse>(
        `/api/enterprises/${enterprise.id}/threads/${threadId}/artifacts`,
      );
      setArtifacts(res);
      const hasCampaign = Boolean(res.campaign);
      const hasVideo = Boolean(res.videoProject);
      if (hasCampaign || hasVideo) {
        setArtifactTab((prev) => {
          if (hasVideo && !hasCampaign) return 'video';
          if (hasCampaign && !hasVideo && prev === 'video') return 'deliverable';
          return prev;
        });
      }
      setThreads((prev) => prev.map((t) => (t.id === res.thread.id ? res.thread : t)));
    } catch {
      setArtifacts(null);
    }
  }, [enterprise.id]);

  useEffect(() => {
    setActiveThreadId(null);
    setArtifacts(null);
    setArtifactOpen(false);
    setActivePreviewTarget(null);
    setComposerFiles([]);
    void loadThreads(true);
    void loadInbox();
  }, [enterprise.id, loadThreads, loadInbox]);

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) ?? null,
    [threads, activeThreadId],
  );

  useEffect(() => {
    if (!dshStore) return;
    // Keep the DSH session live when the embodied pet chat drawer is open, even on tool sub-pages.
    if (((isToolView || showingTasks) && !petChatOpen) || !activeThread) {
      dshStore.openThread(null);
      return;
    }
    dshStore.openThread(activeThread);
  }, [dshStore, isToolView, showingTasks, petChatOpen, activeThread]);

  // Lazy creation: clicking "+ 新建对话" opens a blank canvas without creating an empty DB row.
  const handleStartNewDraft = useCallback(() => {
    setShowingTasks(false);
    setActiveThreadId(null);
    setArtifacts(null);
    setArtifactOpen(false);
    setActivePreviewTarget(null);
    setComposerFiles([]);
    setSendError(null);
    if (isToolView) navigate(`/app/c/${enterprise.id}`);
  }, [isToolView, navigate, enterprise.id]);

  useEffect(() => {
    setSendError(null);
    if (!activeThreadId || isToolView) return;
    void loadArtifacts(activeThreadId);
  }, [activeThreadId, isToolView, loadArtifacts]);

  // Refresh artifacts and thread list automatically when a Harness turn finishes.
  useEffect(() => {
    const running = dshState.conversation.running;
    if (wasRunningRef.current && !running && activeThreadId) {
      void loadArtifacts(activeThreadId);
      void loadThreads(false);
      void loadInbox();
      setVideoRefreshSignal((v) => v + 1);
    }
    wasRunningRef.current = running;
  }, [dshState.conversation.running, activeThreadId, loadArtifacts, loadThreads, loadInbox]);

  const previewItems = useMemo(
    () => extractDshPreviewTargets(dshState.conversation),
    [dshState.conversation],
  );

  const artifactCount =
    (artifacts?.campaign ? 1 : 0) +
    (artifacts?.videoProject ? 1 : 0) +
    previewItems.length;

  // Default the artifact tab to files when a thread only has presented files.
  useEffect(() => {
    if (!activeThreadId || isToolView || showingTasks) return;
    if (!artifacts?.campaign && !artifacts?.videoProject && previewItems.length > 0) {
      setArtifactTab('file');
    }
  }, [
    activeThreadId,
    isToolView,
    showingTasks,
    artifacts?.campaign,
    artifacts?.videoProject,
    previewItems.length,
  ]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || showScrollBottom) return;
    el.scrollTop = el.scrollHeight;
  }, [dshState.conversation.messages.length, dshState.conversation.live, showScrollBottom]);

  const handleCreateThread = useCallback(async (opts?: {
    title?: string;
    visibility?: 'private' | 'team';
    linkedCampaignId?: string | null;
    initialPrompt?: string;
  }) => {
    if (!dshStore) return;
    setCreatingThread(true);
    try {
      const created = await dshStore.createAndOpenThread({
        title: opts?.title,
        visibility: opts?.visibility ?? 'private',
        linkedCampaignId: opts?.linkedCampaignId ?? null,
      });
      setThreads((prev) => [created, ...prev.filter((t) => t.id !== created.id)]);
      setShowingTasks(false);
      setActiveThreadId(created.id);
      if (isToolView) navigate(`/app/c/${enterprise.id}`);
      if (opts?.initialPrompt) {
        await dshStore.sendThreadMessage(created.dshSessionId, opts.initialPrompt);
      }
      return created;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '新建任务线程失败';
      setSendError(msg);
      notify(msg, 'error');
      return undefined;
    } finally {
      setCreatingThread(false);
    }
  }, [dshStore, isToolView, navigate, enterprise.id, notify]);

  // Honor `?newThread=1` and `?thread=<id>` deep-links (e.g. from WorkspaceItemDrawer) and auto-send any seeded prompt once.
  useEffect(() => {
    if (isToolView) return;
    const wantNew = searchParams.get('newThread') === '1';
    if (wantNew && dshStore) {
      setSearchParams({}, { replace: true });
      let seed: { title?: string; prompt?: string } | null = null;
      try {
        const raw = sessionStorage.getItem('dc-thread-seed:new');
        if (raw) {
          sessionStorage.removeItem('dc-thread-seed:new');
          seed = JSON.parse(raw) as { title?: string; prompt?: string };
        }
      } catch {
        seed = null;
      }
      void handleCreateThread({
        title: seed?.title,
        visibility: 'private',
        initialPrompt: seed?.prompt,
      });
      return;
    }
    const requestedThreadId = searchParams.get('thread');
    if (!requestedThreadId) return;
    pendingSeedThreadRef.current = requestedThreadId;
    setShowingTasks(false);
    if (threads.some((t) => t.id === requestedThreadId)) {
      setActiveThreadId(requestedThreadId);
      setSearchParams({}, { replace: true });
    } else {
      void loadThreads(false).then(() => {
        setActiveThreadId(requestedThreadId);
        setSearchParams({}, { replace: true });
      });
    }
  }, [isToolView, searchParams, threads, setSearchParams, loadThreads, dshStore, handleCreateThread]);

  useEffect(() => {
    const targetId = pendingSeedThreadRef.current;
    if (!targetId || !dshStore || !activeThread || activeThread.id !== targetId) return;
    pendingSeedThreadRef.current = null;
    let seededPrompt: string | null = null;
    try {
      const key = `dc-thread-seed:${targetId}`;
      seededPrompt = sessionStorage.getItem(key);
      if (seededPrompt) sessionStorage.removeItem(key);
    } catch {
      seededPrompt = null;
    }
    if (seededPrompt) {
      void dshStore.sendThreadMessage(activeThread.dshSessionId, seededPrompt).catch((err) => {
        notify(err instanceof Error ? err.message : '自动发送失败', 'error');
      });
    }
  }, [dshStore, activeThread, notify]);

  const handleAddComposerFiles = useCallback(
    (incoming: File[]) => {
      if (incoming.length === 0) return;
      setComposerFiles((prev) => {
        const { accepted, rejectedOverLimit } = normalizeIncomingFiles(
          incoming,
          prev.length,
          MAX_COMPOSER_FILES,
        );
        if (rejectedOverLimit > 0) {
          notify(`单次最多添加 ${MAX_COMPOSER_FILES} 个附件，已忽略多余的 ${rejectedOverLimit} 个`, 'info');
        }
        return accepted.length > 0 ? [...prev, ...accepted] : prev;
      });
    },
    [notify],
  );

  const handleRemoveComposerFile = useCallback((index: number) => {
    setComposerFiles((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const canDropFilesOnChat = !isToolView && !showingTasks;

  const handleMainDragEnter = useCallback(
    (e: React.DragEvent<HTMLElement>) => {
      if (!canDropFilesOnChat) return;
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setDragOverChat(true);
    },
    [canDropFilesOnChat],
  );

  const handleMainDragOver = useCallback(
    (e: React.DragEvent<HTMLElement>) => {
      if (!canDropFilesOnChat) return;
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    },
    [canDropFilesOnChat],
  );

  const handleMainDragLeave = useCallback(
    (e: React.DragEvent<HTMLElement>) => {
      if (!canDropFilesOnChat) return;
      if (!e.dataTransfer?.types?.includes('Files')) return;
      dragDepthRef.current -= 1;
      if (dragDepthRef.current <= 0) {
        dragDepthRef.current = 0;
        setDragOverChat(false);
      }
    },
    [canDropFilesOnChat],
  );

  const handleMainDrop = useCallback(
    (e: React.DragEvent<HTMLElement>) => {
      if (!canDropFilesOnChat) return;
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setDragOverChat(false);
      const dropped = Array.from(e.dataTransfer.files ?? []);
      if (dropped.length > 0) handleAddComposerFiles(dropped);
    },
    [canDropFilesOnChat, handleAddComposerFiles],
  );

  const handleSendMessage = useCallback(async (text: string, files: File[]) => {
    if (!dshStore) return;
    setSendError(null);
    try {
      let target = activeThread;
      if (!target) {
        const autoTitle =
          text.replace(/\s+/g, ' ').trim().slice(0, 28) ||
          files[0]?.name.slice(0, 28) ||
          '新对话';
        const created = await dshStore.createAndOpenThread({ title: autoTitle, visibility: 'private' });
        setThreads((prev) => [created, ...prev.filter((t) => t.id !== created.id)]);
        setActiveThreadId(created.id);
        target = created;
      } else if (target.title === '新对话' && text.trim()) {
        const autoTitle = text.replace(/\s+/g, ' ').trim().slice(0, 28);
        const updated = await apiRequest<{ thread: TaskThreadSummary }>(
          `/api/enterprises/${enterprise.id}/threads/${target.id}`,
          { method: 'PATCH', body: JSON.stringify({ title: autoTitle }) },
        ).catch(() => null);
        if (updated?.thread) {
          setThreads((prev) => prev.map((t) => (t.id === updated.thread.id ? updated.thread : t)));
        }
      }
      await dshStore.sendThreadMessage(target.dshSessionId, text, files);
      setComposerFiles([]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '发送消息失败';
      setSendError(msg);
      notify(msg, 'error');
      // Re-throw so ThreadComposer keeps the user's draft text and attachments intact.
      throw err;
    }
  }, [dshStore, activeThread, enterprise.id, notify]);

  const handleSmartAction = useCallback(
    (action: SmartUiAction) => {
      if (action.kind === 'prompt') {
        if (dshState.conversation.running) {
          notify('当前正在回复中，请稍候再点', 'info');
          return;
        }
        void handleSendMessage(action.prompt, []).catch(() => undefined);
        return;
      }
      if (action.kind === 'navigate') {
        if (isSafeInternalAppHref(action.href)) {
          navigate(action.href);
        }
        return;
      }
      if (action.kind === 'open_workbench') {
        setArtifactTab(action.tab ?? 'deliverable');
        setArtifactOpen(true);
        return;
      }
      if (action.kind === 'open_html_preview') {
        setActivePreviewTarget({
          id: `smart-widget-${Date.now()}`,
          name: action.title || '交互预览',
          kind: 'html',
          inlineText: action.html,
          source: 'smart_widget',
        });
        setArtifactTab('file');
        setArtifactOpen(true);
      }
    },
    [dshState.conversation.running, handleSendMessage, navigate, notify],
  );

  const handleGateDecision = useCallback(async (
    gate: ConfirmationGateRecord,
    decision: 'confirm' | 'reject',
    note?: string,
  ) => {
    if (!activeThreadId) return;
    const res = await apiRequest<TaskThreadArtifactsResponse & { gate: ConfirmationGateRecord }>(
      `/api/enterprises/${enterprise.id}/threads/${activeThreadId}/confirmations/${gate.id}/decide`,
      { method: 'POST', body: JSON.stringify({ decision, note }) },
    );
    setArtifacts(res);
    setThreads((prev) => prev.map((t) => (t.id === res.thread.id ? res.thread : t)));
    void loadInbox();
    if (res.decisionSummary) {
      notify(res.decisionSummary, decision === 'confirm' ? 'success' : 'info');
      if (dshStore && activeThread) {
        await dshStore
          .sendThreadMessage(
            activeThread.dshSessionId,
            `[系统同步 · 真人 L3 确认结果] ${res.decisionSummary}。请基于最新权威状态继续协同。`,
          )
          .catch(() => undefined);
      }
    }
  }, [activeThreadId, enterprise.id, loadInbox, notify, dshStore, activeThread]);

  const handleCampaignAction = useCallback(async (payload: TaskThreadCampaignActionPayload) => {
    if (!activeThreadId) return;
    const res = await apiRequest<TaskThreadArtifactsResponse>(
      `/api/enterprises/${enterprise.id}/threads/${activeThreadId}/campaign-action`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
    setArtifacts(res);
    setThreads((prev) => prev.map((t) => (t.id === res.thread.id ? res.thread : t)));
    void loadInbox();
    if (res.decisionSummary) {
      notify(res.decisionSummary, 'success');
      // Feed human decision event back into the active Harness session so AI stays in sync.
      if (dshStore && activeThread) {
        await dshStore
          .sendThreadMessage(
            activeThread.dshSessionId,
            `[系统同步 · 真人决策事件] ${res.decisionSummary}。请基于当前最新权威状态继续协同，切勿误报旧状态。`,
          )
          .catch(() => undefined);
      }
    }
  }, [activeThreadId, enterprise.id, loadInbox, notify, dshStore, activeThread]);

  const applyVisibilityChange = useCallback(async (thread: TaskThreadSummary, next: 'private' | 'team') => {
    try {
      const res = await apiRequest<{ thread: TaskThreadSummary }>(
        `/api/enterprises/${enterprise.id}/threads/${thread.id}`,
        { method: 'PATCH', body: JSON.stringify({ visibility: next }) },
      );
      setThreads((prev) => prev.map((t) => (t.id === res.thread.id ? res.thread : t)));
      notify(next === 'team' ? '已共享给团队（本线程已禁读个人私有空间）' : '已转为仅自己可见的私有线程', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '修改可见性失败', 'error');
    }
  }, [enterprise.id, notify]);

  const handleRenameSubmit = useCallback(async () => {
    if (!renameTarget || !renameValue.trim()) return;
    try {
      const res = await apiRequest<{ thread: TaskThreadSummary }>(
        `/api/enterprises/${enterprise.id}/threads/${renameTarget.id}`,
        { method: 'PATCH', body: JSON.stringify({ title: renameValue.trim() }) },
      );
      setThreads((prev) => prev.map((t) => (t.id === res.thread.id ? res.thread : t)));
      setRenameTarget(null);
      setRenameValue('');
    } catch (err) {
      notify(err instanceof Error ? err.message : '重命名失败', 'error');
    }
  }, [renameTarget, renameValue, enterprise.id, notify]);

  const handleTogglePin = useCallback(async (thread: TaskThreadSummary) => {
    try {
      const res = await apiRequest<{ thread: TaskThreadSummary }>(
        `/api/enterprises/${enterprise.id}/threads/${thread.id}`,
        { method: 'PATCH', body: JSON.stringify({ pinned: !thread.pinnedAt }) },
      );
      setThreads((prev) =>
        prev
          .map((t) => (t.id === res.thread.id ? res.thread : t))
          .sort((a, b) => (b.pinnedAt ?? '').localeCompare(a.pinnedAt ?? '') || b.updatedAt.localeCompare(a.updatedAt)),
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : '置顶操作失败', 'error');
    }
  }, [enterprise.id, notify]);

  const handleArchiveThread = useCallback(async (thread: TaskThreadSummary) => {
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/threads/${thread.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ archived: true }),
      });
      setThreads((prev) => prev.filter((t) => t.id !== thread.id));
      if (activeThreadId === thread.id) {
        setActiveThreadId(null);
        setArtifacts(null);
      }
      notify('线程已归档', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '归档失败', 'error');
    }
  }, [enterprise.id, activeThreadId, notify]);

  const handleJumpInboxItem = useCallback(async (item: UnifiedInboxItem) => {
    if (item.linkedThreadId) {
      setShowingTasks(false);
      setActiveThreadId(item.linkedThreadId);
      setArtifactTab('deliverable');
      setArtifactOpen(true);
      if (isToolView) navigate(`/app/c/${enterprise.id}`);
      return;
    }
    if (item.campaignId) {
      const existing = threads.find((t) => t.linkedCampaignId === item.campaignId);
      if (existing) {
        setShowingTasks(false);
        setActiveThreadId(existing.id);
        setArtifactTab('deliverable');
        setArtifactOpen(true);
        if (isToolView) navigate(`/app/c/${enterprise.id}`);
        return;
      }
      const created = await handleCreateThread({
        title: item.title.slice(0, 40),
        visibility: 'team',
        linkedCampaignId: item.campaignId,
      });
      if (created) {
        setArtifactTab('deliverable');
        setArtifactOpen(true);
      }
      return;
    }
    setTasksInitialTab('assigned_to_me');
    setShowingTasks(true);
  }, [isToolView, navigate, enterprise.id, handleCreateThread]);

  const handleUpdateTask = useCallback(async (taskId: string, patch: MemberTaskPatchInput) => {
    await apiRequest(`/api/enterprises/${enterprise.id}/chat/tasks/${taskId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    await loadInbox();
  }, [enterprise.id, loadInbox]);

  const handleDeleteTask = useCallback(async (taskId: string) => {
    await apiRequest(`/api/enterprises/${enterprise.id}/chat/tasks/${taskId}`, { method: 'DELETE' });
    await loadInbox();
  }, [enterprise.id, loadInbox]);

  const handleCreateQuickTask = useCallback(async (input: {
    title: string;
    description: string;
    priority: MemberTaskPriority;
    assigneeType: 'human' | 'ai_role';
    assigneeUserId: string | null;
    assigneeRoleKey: string | null;
  }) => {
    await apiRequest(`/api/enterprises/${enterprise.id}/chat/tasks`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
    await loadInbox();
  }, [enterprise.id, loadInbox]);

  const canReview = hasPermission(enterprise, 'campaign:review');
  const pendingTasksCount = unifiedInbox
    ? unifiedInbox.counts.totalPending
    : (taskQueue?.counts?.totalPending ?? 0);

  const paneToggleLabel = artifactOpen
    ? '收起右侧产物工作台'
    : artifactCount > 0
      ? `展开右侧产物工作台（本会话共 ${artifactCount} 项）`
      : '展开右侧产物工作台';

  return (
    <div className="wc-shell">
      {mobileMenuOpen && <div className="wc-scrim" onClick={() => setMobileMenuOpen(false)} />}

      <ChatSidebar
        user={user}
        enterprises={enterprises}
        activeEnterprise={enterprise}
        threads={threads}
        activeThreadId={activeThreadId}
        showingTasks={showingTasks}
        activeSubSegment={subSegment}
        pendingTasksCount={pendingTasksCount}
        mobileOpen={mobileMenuOpen}
        collapsed={sidebarCollapsed}
        width={leftPane.width}
        dragging={leftPane.dragging}
        creatingThread={creatingThread}
        onToggleCollapse={toggleSidebarCollapsed}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onCreateThread={handleStartNewDraft}
        onSelectThread={(t) => {
          setShowingTasks(false);
          setActiveThreadId(t.id);
          setArtifactOpen(false);
          setActivePreviewTarget(null);
          if (isToolView) navigate(`/app/c/${enterprise.id}`);
        }}
        onRenameThread={(t) => {
          setRenameTarget(t);
          setRenameValue(t.title);
        }}
        onTogglePinThread={(t) => void handleTogglePin(t)}
        onToggleVisibilityThread={(t) => {
          if (t.visibility === 'private') {
            setShareConfirmTarget(t);
          } else {
            void applyVisibilityChange(t, 'private');
          }
        }}
        onArchiveThread={(t) => void handleArchiveThread(t)}
        onOpenTasks={() => {
          setShowingTasks(true);
          if (isToolView) navigate(`/app/c/${enterprise.id}`);
        }}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {!isCompactViewport && !sidebarCollapsed && (
        <div className="wc-resize-handle is-left" {...leftPane.handleProps} />
      )}

      <main
        className="wc-main"
        onDragEnter={handleMainDragEnter}
        onDragOver={handleMainDragOver}
        onDragLeave={handleMainDragLeave}
        onDrop={handleMainDrop}
      >
        {isToolView ? (
          <>
            <header className="wc-header">
              <div className="wc-header-left">
                <button
                  type="button"
                  className="wc-icon-toggle wc-mobile-only"
                  aria-label="打开导航"
                  onClick={() => setMobileMenuOpen(true)}
                >
                  <Menu size={18} />
                </button>
                {!isCompactViewport && sidebarCollapsed && (
                  <button
                    type="button"
                    className="wc-icon-toggle"
                    title="展开侧栏 (⌘B)"
                    aria-label="展开侧栏"
                    onClick={toggleSidebarCollapsed}
                  >
                    <PanelLeft size={16} />
                  </button>
                )}
                <strong style={{ fontSize: 15 }}>{currentSectionTitle}</strong>
              </div>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost"
                onClick={() => navigate(`/app/c/${enterprise.id}`)}
              >
                返回任务工作台
              </button>
            </header>
            <div className="wc-tool-body">
              <MotionPageTransition motionKey={subSegment}>{toolContent}</MotionPageTransition>
            </div>
          </>
        ) : showingTasks ? (
          <>
            <header className="wc-header">
              <div className="wc-header-left">
                <button
                  type="button"
                  className="wc-icon-toggle wc-mobile-only"
                  aria-label="打开导航"
                  onClick={() => setMobileMenuOpen(true)}
                >
                  <Menu size={18} />
                </button>
                {!isCompactViewport && sidebarCollapsed && (
                  <button
                    type="button"
                    className="wc-icon-toggle"
                    title="展开侧栏 (⌘B)"
                    aria-label="展开侧栏"
                    onClick={toggleSidebarCollapsed}
                  >
                    <PanelLeft size={16} />
                  </button>
                )}
                <strong style={{ fontSize: 15 }}>待我处理</strong>
              </div>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost"
                onClick={() => setShowingTasks(false)}
              >
                返回任务工作台
              </button>
            </header>
            <div className="wc-tool-body">
              <MotionPageTransition motionKey="tasks">
                <MyTasksPanel
                  enterpriseId={enterprise.id}
                  queue={taskQueue}
                  inbox={unifiedInbox}
                  initialTab={tasksInitialTab}
                  onJumpToItem={(item) => void handleJumpInboxItem(item)}
                  onRefresh={async () => {
                    await loadInbox();
                  }}
                  onUpdateTaskStatus={async (taskId, status) => {
                    await apiRequest(`/api/enterprises/${enterprise.id}/chat/tasks/${taskId}`, {
                      method: 'PATCH',
                      body: JSON.stringify({ status }),
                    });
                    await loadInbox();
                  }}
                  onUpdateTask={handleUpdateTask}
                  onDeleteTask={handleDeleteTask}
                  onOpenCreateTask={() => {
                    void handleCreateQuickTask({
                      title: '待跟进事项',
                      description: '',
                      priority: 'normal' as MemberTaskPriority,
                      assigneeType: 'human',
                      assigneeUserId: user.id,
                      assigneeRoleKey: null,
                    });
                  }}
                />
              </MotionPageTransition>
            </div>
          </>
        ) : (
          <>
            <header className="wc-header">
              <div className="wc-header-left">
                <button
                  type="button"
                  className="wc-icon-toggle wc-mobile-only"
                  aria-label="打开导航"
                  onClick={() => setMobileMenuOpen(true)}
                >
                  <Menu size={18} />
                </button>
                {!isCompactViewport && sidebarCollapsed && (
                  <button
                    type="button"
                    className="wc-icon-toggle"
                    title="展开侧栏 (⌘B)"
                    aria-label="展开侧栏"
                    onClick={toggleSidebarCollapsed}
                  >
                    <PanelLeft size={16} />
                  </button>
                )}
                <strong
                  style={{
                    fontSize: 15,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {activeThread?.title ?? '新任务对话'}
                </strong>
                {activeThread && (
                  <button
                    type="button"
                    className="wc-icon-toggle"
                    title="重命名线程"
                    aria-label="重命名线程"
                    onClick={() => {
                      setRenameTarget(activeThread);
                      setRenameValue(activeThread.title);
                    }}
                  >
                    <Pencil size={13} />
                  </button>
                )}
                {activeThread && (
                  <button
                    type="button"
                    className={`ui-badge ${activeThread.visibility === 'team' ? 'badge-brand' : 'badge-muted'}`}
                    style={{ border: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                    onClick={() => {
                      if (activeThread.visibility === 'private') {
                        setShareConfirmTarget(activeThread);
                      } else {
                        void applyVisibilityChange(activeThread, 'private');
                      }
                    }}
                  >
                    {activeThread.visibility === 'team' ? <Users size={11} /> : <Lock size={11} />}
                    {activeThread.visibility === 'team' ? '团队共享' : '仅自己'}
                  </button>
                )}
              </div>

              <div className="row" style={{ gap: 6, flex: 'none' }}>
                <button
                  type="button"
                  className={`wc-pane-toggle-btn ${artifactOpen ? 'is-active' : ''}`}
                  title={paneToggleLabel}
                  aria-label={paneToggleLabel}
                  onClick={() => setArtifactOpen((prev) => !prev)}
                >
                  <PanelRight size={16} />
                </button>
              </div>
            </header>

            {(sendError || dshState.issue) && (
              <div className="alert-box alert-error" style={{ margin: '8px 16px 0', display: 'flex', alignItems: 'center', gap: 8 }}>
                <AlertCircle size={14} style={{ flex: 'none' }} />
                <span style={{ flex: 1 }}>{sendError || dshState.issue}</span>
                {sendError && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-xs ui-btn-ghost"
                    onClick={() => setSendError(null)}
                  >
                    关闭
                  </button>
                )}
              </div>
            )}

            <div
              ref={scrollRef}
              className="wc-messages"
              style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}
              onScroll={(e) => {
                const el = e.currentTarget;
                const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
                setShowScrollBottom(dist > 140);
              }}
            >
              {!activeThread || dshState.conversation.messages.length === 0 ? (
                <div style={{ maxWidth: 'min(760px, 100%)', margin: '8vh auto 24px', padding: '0 20px' }}>
                  <div className="row" style={{ gap: 8, marginBottom: 8 }}>
                    <Sparkles size={18} style={{ color: 'var(--wc-accent)' }} />
                    <h2 style={{ margin: 0, fontSize: 20 }}>公司总控助手已就绪</h2>
                  </div>
                  <p className="muted" style={{ fontSize: 13.5, lineHeight: 1.6, margin: '0 0 20px' }}>
                    直接用自然语言说明目标即可，无需 @角色或记指令。总控助手会自动调用平台工具、委派定位/创作/增长/复盘专职能力，并在右侧实时更新交付成品与视频工作台。
                  </p>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(min(240px, 100%), 1fr))',
                      gap: 10,
                    }}
                  >
                    {QUICK_STARTERS.map((starter) => (
                      <button
                        key={starter.title}
                        type="button"
                        className="wc-card"
                        style={{ textAlign: 'left', cursor: 'pointer', padding: 14 }}
                        onClick={() =>
                          void handleCreateThread({
                            title: starter.title,
                            initialPrompt: starter.prompt,
                          })
                        }
                      >
                        <strong style={{ fontSize: 13.5 }}>{starter.title}</strong>
                        <span className="muted" style={{ fontSize: 12, lineHeight: 1.45, display: 'block', marginTop: 4 }}>
                          {starter.prompt}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <DshTranscriptView
                  enterpriseId={enterprise.id}
                  roleKey="coordinator"
                  roleName="公司总控助手"
                  userName={user.displayName}
                  conversation={dshState.conversation}
                  archivedSegments={dshState.archivedSegments}
                  interactions={dshState.interactions}
                  submittingIds={dshState.submittingIds}
                  onSmartAction={handleSmartAction}
                  onDownloadFile={(path) =>
                    dshStore ? dshStore.downloadPresentedFile(path) : Promise.resolve()
                  }
                  onLoadPreviewBlob={(path) =>
                    dshStore
                      ? dshStore.previewPresentedFile(path)
                      : Promise.resolve({ status: 'too-large' as const, bytes: 0 })
                  }
                  onLoadImageAttachment={
                    dshStore ? (att, sid) => dshStore.loadImageAttachmentUrl(att, sid) : undefined
                  }
                  onRespondApproval={(item, allow) =>
                    dshStore ? dshStore.respondApproval(item, allow) : Promise.resolve()
                  }
                  onRespondQuestion={(item, answers) =>
                    dshStore ? dshStore.respondQuestion(item, answers) : Promise.resolve()
                  }
                  onSaveMarkdown={async (_owner, md) => {
                    await apiRequest(`/api/enterprises/${enterprise.id}/workspaces/items`, {
                      method: 'POST',
                      body: JSON.stringify({
                        ownerType: 'human',
                        itemType: 'note',
                        title: activeThread?.title || '线程沉淀笔记',
                        content: md,
                      }),
                    });
                    notify('已保存到我的私有空间', 'success');
                  }}
                  onPreviewFile={(target) => {
                    setActivePreviewTarget(target);
                    setArtifactTab('file');
                    setArtifactOpen(true);
                  }}
                  onLoadEarlier={() =>
                    dshStore ? dshStore.loadEarlier() : Promise.resolve()
                  }
                />
              )}
            </div>

            {showScrollBottom && (
              <div className="wc-scroll-bottom-anchor">
                <button
                  type="button"
                  className="wc-scroll-bottom-circle"
                  title="回到底部"
                  aria-label="回到底部"
                  onClick={() => {
                    const el = scrollRef.current;
                    if (el) el.scrollTop = el.scrollHeight;
                    setShowScrollBottom(false);
                  }}
                >
                  <ArrowDown size={15} />
                </button>
              </div>
            )}

            <ConfirmationGateBar
              gates={artifacts?.pendingConfirmations ?? []}
              onDecide={handleGateDecision}
              onOpenSecretModal={(gate) => setSecretGateTarget(gate)}
            />

            <DshInteractionDock
              interactions={dshState.interactions}
              submittingIds={dshState.submittingIds}
              onRespondApproval={(item, allow) =>
                dshStore ? dshStore.respondApproval(item, allow) : Promise.resolve()
              }
              onRespondQuestion={(item, answers) =>
                dshStore ? dshStore.respondQuestion(item, answers) : Promise.resolve()
              }
            />

            {dragOverChat && (
              <div className="wc-drop-overlay" role="status" aria-live="polite">
                <Upload size={26} />
                <span>松开即可添加附件（支持图片、PDF、文档、表格等，最多 {MAX_COMPOSER_FILES} 个）</span>
              </div>
            )}

            <ThreadComposer
              running={dshState.conversation.running}
              disabled={creatingThread}
              files={composerFiles}
              dragActive={dragOverChat}
              onAddFiles={handleAddComposerFiles}
              onRemoveFile={handleRemoveComposerFile}
              onSend={handleSendMessage}
              onCancel={async () => {
                await dshStore?.cancel();
              }}
            />
          </>
        )}
      </main>

      {!isToolView && !showingTasks && !isCompactViewport && artifactOpen && (
        <div className="wc-resize-handle is-right" {...rightPane.handleProps} />
      )}

      {!isToolView && !showingTasks && (
        <ThreadArtifactPane
          open={artifactOpen}
          enterpriseId={enterprise.id}
          artifacts={artifacts}
          canReview={canReview}
          previewTarget={activePreviewTarget ?? previewItems[0] ?? null}
          previewItems={previewItems}
          videoRefreshSignal={videoRefreshSignal}
          width={rightPane.width}
          dragging={rightPane.dragging}
          isCompact={isCompactViewport}
          resizeHandleProps={rightPane.handleProps}
          activeTab={artifactTab}
          onChangeTab={setArtifactTab}
          onSelectPreviewItem={(it) => setActivePreviewTarget(it)}
          onLoadBlob={dshStore ? (path) => dshStore.previewPresentedFile(path) : undefined}
          onOpenFullscreen={(target) => setFullscreenTarget(target)}
          onCampaignAction={handleCampaignAction}
          onRequestSlotRedo={({ slotIndex, assetId, role }) => {
            const prompt = assetId
              ? `请原位重做第 ${slotIndex} 张图（${role}，使用 replaceAssetId="${assetId}"，storyboardSlotIndex=${slotIndex}），保留其他图片不变。`
              : `请按企划表生成第 ${slotIndex} 张图（${role}，storyboardSlotIndex=${slotIndex}）。`;
            void handleSendMessage(prompt, []);
          }}
          onRefreshArtifacts={() => loadArtifacts(activeThreadId)}
          onClose={() => {
            setArtifactOpen(false);
          }}
        />
      )}

      {renameTarget && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="重命名任务线程"
          onClick={() => setRenameTarget(null)}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>重命名任务线程</h3>
            <input
              className="ui-input"
              value={renameValue}
              autoFocus
              onChange={(e) => setRenameValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleRenameSubmit();
              }}
              placeholder="输入线程标题…"
            />
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => setRenameTarget(null)}>
                取消
              </button>
              <button type="button" className="ui-btn ui-btn-sm ui-btn-primary" onClick={() => void handleRenameSubmit()}>
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(shareConfirmTarget)}
        title="切换为团队共享线程"
        description="切换为「团队共享」后，本公司所有成员均可查看并接力此线程；同时为保护个人隐私，本线程将自动禁止 AI 读取任何人的 S3 私有空间条目。确认继续吗？"
        confirmLabel="确认共享"
        onClose={() => setShareConfirmTarget(null)}
        onConfirm={async () => {
          const target = shareConfirmTarget;
          setShareConfirmTarget(null);
          if (target) await applyVisibilityChange(target, 'team');
        }}
      />

      <SecretKeyEntryModal
        open={Boolean(secretGateTarget)}
        enterpriseId={enterprise.id}
        initialVendor={
          typeof secretGateTarget?.payload?.vendor === 'string'
            ? secretGateTarget.payload.vendor
            : 'deepseek'
        }
        initialPurposeScope={
          typeof secretGateTarget?.payload?.purposeScope === 'string'
            ? secretGateTarget.payload.purposeScope
            : 'all'
        }
        title={secretGateTarget?.title || '安全录入模型 API Key'}
        onClose={() => setSecretGateTarget(null)}
        onSaved={async (summary) => {
          const target = secretGateTarget;
          setSecretGateTarget(null);
          await dshStore?.refreshRuntime().catch(() => undefined);
          if (target) {
            await handleGateDecision(target, 'confirm', summary).catch(() => undefined);
          }
        }}
      />

      {fullscreenTarget && (
        <FilePreviewModal
          target={fullscreenTarget}
          onLoadBlob={dshStore ? (path) => dshStore.previewPresentedFile(path) : undefined}
          onClose={() => setFullscreenTarget(null)}
        />
      )}

      <CommandPalette
        open={paletteOpen}
        enterprises={enterprises}
        activeEnterprise={enterprise}
        onOpenSettings={() => {
          setPaletteOpen(false);
          setSettingsOpen(true);
        }}
        onOpenEmergency={() => {
          setPaletteOpen(false);
          setEmergencyOpen(true);
        }}
        onClose={() => setPaletteOpen(false)}
      />

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        user={user}
        enterprise={enterprise}
        theme={theme}
        accent={accent}
        petVisible={petVisible}
        onTogglePetVisible={(next) => {
          setPetVisible(next);
          try {
            window.localStorage.setItem('dofwd-pet-overlay-visible', next ? '1' : '0');
          } catch {
            // noop
          }
        }}
        onPetChanged={() => setPetReloadToken((v) => v + 1)}
        onThreadsChanged={async () => {
          await Promise.all([loadThreads(false), loadInbox()]);
        }}
        onChangeTheme={(next) => {
          setTheme(next);
        }}
        onChangeAccent={(next) => {
          setAccent(next);
        }}
        onLogout={async () => {
          await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
          navigate('/login');
        }}
        onClose={() => setSettingsOpen(false)}
      />

      <EmergencyModal
        open={emergencyOpen}
        enterpriseId={enterprise.id}
        projects={snapshot?.projects ?? []}
        onClose={() => setEmergencyOpen(false)}
        onDone={onRefresh}
      />

      <WorkspacePetOverlay
        enterpriseId={enterprise.id}
        currentUserId={user.id}
        snapshot={snapshot}
        dshState={dshState}
        pendingGates={artifacts?.pendingConfirmations ?? []}
        threads={threads}
        activeThread={activeThread}
        reloadToken={petReloadToken}
        onSelectThread={(threadId) => setActiveThreadId(threadId)}
        onStartNewThread={() => setActiveThreadId(null)}
        onSendMessage={handleSendMessage}
        onStopGenerating={dshStore ? () => dshStore.cancel() : undefined}
        onOpenFullWorkspace={() => {
          setShowingTasks(false);
          navigate(`/app/c/${enterprise.id}`);
        }}
        onOpenFullInbox={() => {
          setShowingTasks(true);
          void loadInbox();
        }}
        onOpenPetSettings={() => {
          setSettingsTab('pet');
          setSettingsOpen(true);
        }}
        onPetHubOpenChange={setPetChatOpen}
        onRefreshSidebarInbox={() => void loadInbox()}
        visible={petVisible}
      />
    </div>
  );
}
