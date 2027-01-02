import { Archive, RotateCcw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import {
  apiRequest,
  executeGoalInterventionApi,
  getOperatingWorkforceProfilesApi,
  listGovernanceDecisionsApi,
  listInterventionsApi,
  listResourceConflictsApi,
  resolveGovernanceDecisionApi,
  resolveResourceConflictApi,
  verifyExternalReceiptApi,
  type CampaignRecord,
  type ControlSnapshot,
  type EnterpriseSummary,
  type ExternalReceiptView,
  type GoalInterventionView,
  type GovernanceDecisionView,
  type OperatingAnnotationStance,
  type OperatingGoalDetail,
  type OperatingGoalSummary,
  type OperatingHubDashboardResponse,
  type OperatingHydratedArtifact,
  type OperatingSessionLiveFeed,
  type OperatingStaffWorkforceProfile,
  type ResourceConflictView,
} from '../../../api/client';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { DetailDrawer } from '../../../components/DetailDrawer';
import { useToast } from '../../../components/ToastProvider';
import { hasPermission } from '../../../lib/permissions';
import {
  buildGateDecisionPayload,
  clampInspectorRatio,
  extractCampaignIdsFromNodes,
  extractVideoProjectIdsFromNodes,
  isCampaignPendingPublish,
  pickDefaultArtifactTab,
  pickPriorityCampaign,
  pickPriorityVideoProject,
  type OperatingArtifactTab,
  type PlaybookPreset,
} from './hq-helpers';
import { createVideoProject, listVideoProjects } from '../video/api';
import type { VideoProjectSummary } from '../video/types';
import { OperatingArtifactPane } from './OperatingArtifactPane';
import { OperatingGoalForm, type OperatingGoalFormValues } from './OperatingGoalForm';
import { OperatingGoalWizardModal } from './OperatingGoalWizardModal';
import { OperatingInterventionDrawer } from './OperatingInterventionDrawer';
import { OperatingSplitInspector } from './OperatingSplitInspector';
import { OperatingStaffProfileDrawer } from './OperatingStaffProfileDrawer';
import { OperatingStreamPane } from './OperatingStreamPane';
import { OperatingTopBar } from './OperatingTopBar';
import './operating-hq.css';

const INSPECTOR_RATIO_STORAGE_KEY = 'dofwd.ohq.artifactRatio';
const NARROW_MEDIA_QUERY = '(max-width: 1079px)';

function readIsNarrow(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(NARROW_MEDIA_QUERY).matches;
}

function readSavedArtifactRatio(): number | null {
  try {
    const raw = window.localStorage.getItem(INSPECTOR_RATIO_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 30 && parsed <= 62) {
      return parsed;
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

function notifySidebarInboxRefresh() {
  window.dispatchEvent(new CustomEvent('dofwd:operating-updated'));
}

export function OperatingHqPage({
  enterprise,
  snapshot,
}: {
  enterprise: EnterpriseSummary;
  snapshot: ControlSnapshot;
}) {
  const { goalId: routeGoalId } = useParams<{ goalId?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { notify } = useToast();
  const canManage = enterprise.role === 'owner' || enterprise.role === 'admin';
  const canReviewCampaign = hasPermission(enterprise, 'campaign:review');

  const splitBodyRef = useRef<HTMLDivElement | null>(null);
  const autoPickedArtifactRef = useRef<string | null>(null);

  const [dashboard, setDashboard] = useState<OperatingHubDashboardResponse | null>(null);
  const [goals, setGoals] = useState<OperatingGoalSummary[]>([]);
  const [goalDetailsById, setGoalDetailsById] = useState<Record<string, OperatingGoalDetail>>({});
  const [campaigns, setCampaigns] = useState<CampaignRecord[]>([]);
  const [videoProjects, setVideoProjects] = useState<VideoProjectSummary[]>([]);
  const [selectedCycleId, setSelectedCycleId] = useState<string | null>(null);
  const [decisions, setDecisions] = useState<GovernanceDecisionView[]>([]);
  const [conflicts, setConflicts] = useState<ResourceConflictView[]>([]);
  const [unverifiedReceipts, setUnverifiedReceipts] = useState<ExternalReceiptView[]>([]);
  const [btwHistory, setBtwHistory] = useState<GoalInterventionView[]>([]);
  const [profiles, setProfiles] = useState<OperatingStaffWorkforceProfile[]>([]);
  const [liveFeedsByNodeId, setLiveFeedsByNodeId] = useState<
    Record<string, OperatingSessionLiveFeed | null>
  >({});
  const [qaLiveFeedsByNodeId, setQaLiveFeedsByNodeId] = useState<
    Record<string, OperatingSessionLiveFeed | null>
  >({});
  const [artifactsByNodeId, setArtifactsByNodeId] = useState<
    Record<string, OperatingHydratedArtifact[]>
  >({});

  const [artifactTab, setArtifactTab] = useState<OperatingArtifactTab>('campaign');
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(null);
  const [selectedVideoProjectId, setSelectedVideoProjectId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [inspectedIsQaView, setInspectedIsQaView] = useState(false);

  const [artifactRatio, setArtifactRatio] = useState<number | null>(readSavedArtifactRatio);
  const [isNarrow, setIsNarrow] = useState<boolean>(readIsNarrow);
  const [artifactOpen, setArtifactOpen] = useState<boolean>(() => !readIsNarrow());
  const [artifactWide, setArtifactWide] = useState(false);
  const [focusNonce, setFocusNonce] = useState(0);

  const [profileRoleKey, setProfileRoleKey] = useState<string | null>(null);
  const [newGoalOpen, setNewGoalOpen] = useState(false);
  const [newGoalPreset, setNewGoalPreset] = useState<PlaybookPreset | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [interventionOpen, setInterventionOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [btwBusy, setBtwBusy] = useState(false);
  const [syncingChannels, setSyncingChannels] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(NARROW_MEDIA_QUERY);
    const onChange = (ev: MediaQueryListEvent) => {
      setIsNarrow(ev.matches);
      if (ev.matches) {
        setArtifactWide(false);
        setArtifactOpen(false);
      }
    };
    setIsNarrow(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (searchParams.get('newGoal') === '1' && canManage) {
      setNewGoalPreset(null);
      setNewGoalOpen(true);
      const next = new URLSearchParams(searchParams);
      next.delete('newGoal');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams, canManage]);

  // Automatically pick the most relevant active goal when landing on /operating
  const activeGoalId = useMemo(() => {
    if (routeGoalId && goals.some((g) => g.id === routeGoalId)) return routeGoalId;
    if (routeGoalId) return routeGoalId;
    const awaiting = goals.find(
      (g) => g.status === 'active' && (g.nodeCounts.awaitingHuman > 0 || g.nextActionState === 'awaiting_human'),
    );
    if (awaiting) return awaiting.id;
    const active = goals.find((g) => g.status === 'active');
    return active?.id ?? goals.find((g) => g.status !== 'archived')?.id ?? goals[0]?.id ?? null;
  }, [routeGoalId, goals]);

  const activeGoal = activeGoalId ? (goalDetailsById[activeGoalId] ?? null) : null;
  const activeGoalSummary = activeGoalId
    ? (goals.find((g) => g.id === activeGoalId) ?? null)
    : null;

  const loadMeta = useCallback(async () => {
    try {
      const [dashRes, goalsRes, campRes, videoRes, decRes, conflictRes, intRes, profRes] = await Promise.all([
        apiRequest<OperatingHubDashboardResponse>(
          `/api/enterprises/${enterprise.id}/operating-hub/dashboard`,
        ),
        apiRequest<{ goals: OperatingGoalSummary[] }>(
          `/api/enterprises/${enterprise.id}/operating-hub/goals?includeArchived=true`,
        ),
        apiRequest<{ campaigns: CampaignRecord[] }>(
          `/api/enterprises/${enterprise.id}/campaigns`,
        ).catch(() => ({ campaigns: [] })),
        listVideoProjects(enterprise.id).catch(() => []),
        listGovernanceDecisionsApi(enterprise.id).catch(() => ({ decisions: [], launchItems: [] })),
        listResourceConflictsApi(enterprise.id).catch(() => ({ conflicts: [] })),
        listInterventionsApi(enterprise.id).catch(() => ({
          interventions: [],
          unverifiedReceipts: [],
        })),
        getOperatingWorkforceProfilesApi(enterprise.id).catch(() => ({ profiles: [] })),
      ]);
      setDashboard(dashRes);
      setGoals(goalsRes.goals);
      setCampaigns(campRes.campaigns ?? []);
      setVideoProjects(videoRes);
      setDecisions(decRes.decisions);
      setConflicts(conflictRes.conflicts);
      setUnverifiedReceipts(intRes.unverifiedReceipts);
      setProfiles(profRes.profiles);
      notifySidebarInboxRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载 AI 公司数据失败', 'error');
    }
  }, [enterprise.id, notify]);

  const loadGoalDetail = useCallback(
    async (goalId: string) => {
      try {
        const [detailRes, intRes] = await Promise.all([
          apiRequest<{ goal: OperatingGoalDetail }>(
            `/api/enterprises/${enterprise.id}/operating-hub/goals/${goalId}`,
          ),
          listInterventionsApi(enterprise.id, goalId).catch(() => ({
            interventions: [],
            unverifiedReceipts: [],
          })),
        ]);
        setGoalDetailsById((prev) => ({ ...prev, [goalId]: detailRes.goal }));
        if (goalId === activeGoalId) {
          setBtwHistory(
            intRes.interventions.filter((i) => i.intent === 'inquiry' || i.intent === 'suggestion'),
          );
        }
      } catch (err) {
        notify(err instanceof Error ? err.message : '加载事项详情失败', 'error');
      }
    },
    [enterprise.id, notify, activeGoalId],
  );

  const refreshAll = useCallback(async () => {
    const tasks: Array<Promise<unknown>> = [loadMeta()];
    if (activeGoalId) tasks.push(loadGoalDetail(activeGoalId));
    await Promise.all(tasks);
  }, [loadMeta, loadGoalDetail, activeGoalId]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    setSelectedCycleId(null);
    setSelectedNodeId(null);
    setInspectedIsQaView(false);
    if (activeGoalId) {
      void loadGoalDetail(activeGoalId);
    }
  }, [activeGoalId, loadGoalDetail]);

  // Real-time SSE sync + tab focus refresh
  useEffect(() => {
    let source: EventSource | null = null;
    try {
      source = new EventSource(`/api/enterprises/${enterprise.id}/operating-hub/stream`, {
        withCredentials: true,
      });
      source.addEventListener('operating_hub.updated', () => {
        void refreshAll();
      });
    } catch {
      // Ignore if SSE unavailable
    }
    const onFocus = () => void refreshAll();
    window.addEventListener('focus', onFocus);
    return () => {
      source?.close();
      window.removeEventListener('focus', onFocus);
    };
  }, [enterprise.id, refreshAll]);

  const activeCycle = useMemo(() => {
    if (!activeGoal) return null;
    if (selectedCycleId) {
      const match = activeGoal.cycles.find((c) => c.id === selectedCycleId);
      if (match) return match;
    }
    return activeGoal.cycles.find((c) => c.status === 'active') ?? activeGoal.cycles[0] ?? null;
  }, [activeGoal, selectedCycleId]);

  const cycleNodes = useMemo(() => {
    if (!activeGoal || !activeCycle) return [];
    return activeGoal.nodes
      .filter((n) => n.cycleId === activeCycle.id)
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }, [activeGoal, activeCycle]);

  const goalCampaignIds = useMemo(
    () => (activeGoal ? extractCampaignIdsFromNodes(activeGoal.nodes) : []),
    [activeGoal],
  );

  const goalVideoProjectIds = useMemo(
    () => (activeGoal ? extractVideoProjectIdsFromNodes(activeGoal.nodes) : []),
    [activeGoal],
  );

  const priorityVideoProject = useMemo(
    () => pickPriorityVideoProject(videoProjects, goalVideoProjectIds, goalCampaignIds),
    [videoProjects, goalVideoProjectIds, goalCampaignIds],
  );

  const priorityCampaign = useMemo(
    () =>
      pickPriorityCampaign(
        campaigns.map((c) => ({ ...c, assetCount: c.assets?.length ?? 0 })),
        goalCampaignIds,
      ),
    [campaigns, goalCampaignIds],
  );

  const pendingPublishCampaign = useMemo(() => {
    if (priorityCampaign && isCampaignPendingPublish(priorityCampaign)) {
      return campaigns.find((c) => c.id === priorityCampaign.id) ?? null;
    }
    return campaigns.find((c) => isCampaignPendingPublish(c)) ?? null;
  }, [priorityCampaign, campaigns]);

  const pendingPublishCountByGoal = useMemo(() => {
    const map = new Map<string, number>();
    const totalPendingPub = campaigns.filter((c) => isCampaignPendingPublish(c)).length;
    if (activeGoalId && totalPendingPub > 0) {
      map.set(activeGoalId, totalPendingPub);
    }
    return map;
  }, [campaigns, activeGoalId]);

  // Smart default right-pane artifact focus when a goal first loads
  useEffect(() => {
    if (!activeGoalId || !activeGoal) return;
    if (autoPickedArtifactRef.current === activeGoalId) return;
    autoPickedArtifactRef.current = activeGoalId;

    const awaiting = cycleNodes.find((n) => n.status === 'awaiting_human') ?? null;
    const nextTab = pickDefaultArtifactTab({
      hasPendingPublishCampaign: Boolean(pendingPublishCampaign),
      hasAnyCampaign: Boolean(priorityCampaign),
      hasAwaitingNode: Boolean(awaiting),
      hasStaleChannelAlert: (dashboard?.channelFreshnessAlert?.staleAccountCount ?? 0) > 0,
      hasVideoProject: Boolean(priorityVideoProject),
    });
    setArtifactTab(nextTab);
    if (pendingPublishCampaign) {
      setSelectedCampaignId(pendingPublishCampaign.id);
    } else if (priorityCampaign) {
      setSelectedCampaignId(priorityCampaign.id);
    }
    if (priorityVideoProject) {
      setSelectedVideoProjectId(priorityVideoProject.id);
    }
    if (awaiting) {
      setSelectedNodeId(awaiting.id);
    } else if (cycleNodes[0]) {
      setSelectedNodeId(cycleNodes[cycleNodes.length - 1]!.id);
    }
  }, [
    activeGoalId,
    activeGoal,
    cycleNodes,
    pendingPublishCampaign,
    priorityCampaign,
    priorityVideoProject,
    dashboard?.channelFreshnessAlert?.staleAccountCount,
  ]);

  const fetchNodeLive = useCallback(
    async (nodeId: string, goalIdForSync: string | null, includeArtifacts = false) => {
      try {
        const res = await apiRequest<{
          liveFeed: OperatingSessionLiveFeed | null;
          qaLiveFeed?: OperatingSessionLiveFeed | null;
          hydratedArtifacts: OperatingHydratedArtifact[];
          synced: boolean;
        }>(`/api/enterprises/${enterprise.id}/operating-hub/nodes/${nodeId}/live`);
        setLiveFeedsByNodeId((prev) => ({ ...prev, [nodeId]: res.liveFeed }));
        if (res.qaLiveFeed !== undefined) {
          setQaLiveFeedsByNodeId((prev) => ({ ...prev, [nodeId]: res.qaLiveFeed ?? null }));
        }
        if (includeArtifacts) {
          setArtifactsByNodeId((prev) => ({ ...prev, [nodeId]: res.hydratedArtifacts ?? [] }));
        }
        if (res.synced && goalIdForSync) {
          void loadGoalDetail(goalIdForSync);
          void loadMeta();
        }
      } catch {
        // Silent background polling error
      }
    },
    [enterprise.id, loadGoalDetail, loadMeta],
  );

  // Hydrate artifacts for the active node + running nodes
  const runningIdsKey = useMemo(
    () =>
      cycleNodes
        .filter((n) => n.status === 'running')
        .map((n) => n.id)
        .sort()
        .join(','),
    [cycleNodes],
  );

  useEffect(() => {
    const ids = new Set<string>(runningIdsKey ? runningIdsKey.split(',') : []);
    if (selectedNodeId) ids.add(selectedNodeId);
    if (ids.size === 0) return;

    const runOnce = () => {
      ids.forEach((id) => {
        void fetchNodeLive(id, activeGoalId, id === selectedNodeId);
      });
    };
    runOnce();
    const timer = window.setInterval(runOnce, 4000);
    return () => window.clearInterval(timer);
  }, [runningIdsKey, selectedNodeId, activeGoalId, fetchNodeLive]);

  // Pre-hydrate docs from completed nodes when opening the "调研文档" tab
  useEffect(() => {
    if (artifactTab !== 'docs') return;
    const targets = cycleNodes.filter(
      (n) => (n.status === 'completed' || n.status === 'awaiting_human') && !artifactsByNodeId[n.id],
    );
    targets.slice(0, 4).forEach((n) => {
      void fetchNodeLive(n.id, activeGoalId, true);
    });
  }, [artifactTab, cycleNodes, artifactsByNodeId, activeGoalId, fetchNodeLive]);

  const allGoalDocs = useMemo(() => {
    const docs: Array<NonNullable<OperatingHydratedArtifact['document']>> = [];
    const seen = new Set<string>();
    for (const node of cycleNodes) {
      for (const art of artifactsByNodeId[node.id] ?? []) {
        if (art.document && !seen.has(art.document.id)) {
          seen.add(art.document.id);
          docs.push(art.document);
        }
      }
    }
    return docs;
  }, [cycleNodes, artifactsByNodeId]);

  /* ---------------- Mutations ---------------- */

  const handleResizeRatio = useCallback((desiredRatio: number) => {
    const next = clampInspectorRatio(desiredRatio);
    setArtifactRatio(next);
    try {
      window.localStorage.setItem(INSPECTOR_RATIO_STORAGE_KEY, String(next));
    } catch {
      // Ignore storage errors
    }
  }, []);

  async function handleCreateGoal(values: OperatingGoalFormValues) {
    setBusy(true);
    try {
      const res = await apiRequest<{ goal: OperatingGoalDetail }>(
        `/api/enterprises/${enterprise.id}/operating-hub/goals`,
        { method: 'POST', body: JSON.stringify(values) },
      );
      notify('已创建新事项', 'success');
      setNewGoalOpen(false);
      setNewGoalPreset(null);
      setGoalDetailsById((prev) => ({ ...prev, [res.goal.id]: res.goal }));
      await loadMeta();
      navigate(`/app/c/${enterprise.id}/operating/${res.goal.id}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '创建事项失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateGoal(
    targetGoalId: string,
    patch: Partial<OperatingGoalFormValues> & { status?: string },
  ) {
    setBusy(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/operating-hub/goals/${targetGoalId}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      notify(
        patch.status === 'active'
          ? '已恢复运转，正在自动续跑下一步'
          : patch.status === 'paused'
            ? '已暂停该事项'
            : '已保存设置',
        'success',
      );
      await Promise.all([loadMeta(), loadGoalDetail(targetGoalId)]);
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新事项失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteGoal() {
    if (!activeGoal) return;
    const deletedId = activeGoal.id;
    setBusy(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/operating-hub/goals/${deletedId}`, {
        method: 'DELETE',
      });
      notify('已删除事项', 'success');
      setConfirmDeleteOpen(false);
      setSettingsOpen(false);
      setGoalDetailsById((prev) => {
        const next = { ...prev };
        delete next[deletedId];
        return next;
      });
      navigate(`/app/c/${enterprise.id}/operating`, { replace: true });
      await loadMeta();
    } catch (err) {
      notify(err instanceof Error ? err.message : '删除事项失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleStartCycle() {
    if (!activeGoalId) return;
    setBusy(true);
    try {
      await apiRequest(
        `/api/enterprises/${enterprise.id}/operating-hub/goals/${activeGoalId}/cycles/start`,
        { method: 'POST', body: JSON.stringify({ forceNew: false, dispatchAi: true }) },
      );
      notify('已发号施令，总控正在编排分工', 'success');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '启动失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleStartRollingCycle() {
    if (!activeGoalId) return;
    setBusy(true);
    try {
      await apiRequest(
        `/api/enterprises/${enterprise.id}/operating-hub/goals/${activeGoalId}/cycles/rolling`,
        { method: 'POST', body: JSON.stringify({ dispatchAi: true }) },
      );
      notify('已开启下一批滚动轮次', 'success');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '开启下一批失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleRunNode(nodeId: string) {
    setBusy(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/operating-hub/nodes/${nodeId}/run`, {
        method: 'POST',
        body: JSON.stringify({ dispatchAi: true }),
      });
      notify('已唤醒对应 AI 员工执行', 'success');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '执行失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleResetNode(nodeId: string) {
    setBusy(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/operating-hub/nodes/${nodeId}/reset`, {
        method: 'POST',
        body: JSON.stringify({ reason: '老板中止并重置' }),
      });
      notify('已中止并重置为待执行', 'success');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '重置失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleRetryQa(nodeId: string) {
    setBusy(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/operating-hub/nodes/${nodeId}/retry-qa`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      notify('已重新发起 A09 独立审查', 'success');
      await refreshAll();
      void fetchNodeLive(nodeId, activeGoalId, true);
    } catch (err) {
      notify(err instanceof Error ? err.message : '重新发起 A09 审查失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleDecideGate(nodeId: string, action: 'approve' | 'skip', note: string) {
    setBusy(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/operating-hub/nodes/${nodeId}/gate`, {
        method: 'POST',
        body: JSON.stringify(buildGateDecisionPayload(action, note)),
      });
      notify(
        action === 'approve' ? '已拍板放行，正在自动推进下一步' : '已跳过该步骤，正在自动推进下一步',
        'success',
      );
      await refreshAll();
      window.setTimeout(() => void refreshAll(), 900);
    } catch (err) {
      notify(err instanceof Error ? err.message : '拍板操作失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleSendBtw(question: string) {
    if (!activeGoalId) return;
    setBtwBusy(true);
    try {
      await executeGoalInterventionApi(enterprise.id, activeGoalId, {
        intent: 'inquiry',
        message: question,
      });
      await loadGoalDetail(activeGoalId);
    } catch (err) {
      notify(err instanceof Error ? err.message : '询问失败', 'error');
    } finally {
      setBtwBusy(false);
    }
  }

  async function handleSubmitAnnotation(input: {
    goalId: string;
    nodeId: string | null;
    stance: OperatingAnnotationStance;
    content: string;
    promoteAsPrinciple: boolean;
  }) {
    setBusy(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/operating-hub/annotations`, {
        method: 'POST',
        body: JSON.stringify({
          goalId: input.goalId,
          cycleId: activeCycle?.id ?? null,
          nodeId: input.nodeId,
          stance: input.stance,
          content: input.content,
          promoteAsPrinciple: input.promoteAsPrinciple,
        }),
      });
      notify(input.promoteAsPrinciple ? '已记录并沉淀为本事项长期原则' : '已记录纠偏意见', 'success');
      await loadGoalDetail(input.goalId);
    } catch (err) {
      notify(err instanceof Error ? err.message : '提交意见失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handlePromoteMemory(annotationId: string) {
    setBusy(true);
    try {
      await apiRequest(
        `/api/enterprises/${enterprise.id}/operating-hub/annotations/${annotationId}/promote-memory`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      notify('已提炼入企业经验库', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '存入经验库失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleBackfillPublishUrl(campaignId: string, publishedUrl: string) {
    setBusy(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/campaigns/${campaignId}/publish-url`, {
        method: 'POST',
        body: JSON.stringify({ publishedUrl }),
      });
      notify('已确认发布并绑定真实链接，系统已自动唤醒观察追踪', 'success');
      await refreshAll();
      setArtifactTab('metrics');
    } catch (err) {
      notify(err instanceof Error ? err.message : '回填发布链接失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleApproveCampaignReview(campaignId: string) {
    setBusy(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/campaigns/${campaignId}/reviews`, {
        method: 'POST',
        body: JSON.stringify({
          decision: 'approved',
          rationale: '老板已在 AI 公司成品区审校通过，待人工外发并回填链接',
        }),
      });
      notify('审校已通过；发到渠道后请记得回填真实链接', 'success');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '提交审校失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateVideoProject(input: {
    title: string;
    script: string;
    format: 'portrait' | 'landscape';
    campaignId?: string | null;
  }) {
    try {
      const created = await createVideoProject(enterprise.id, {
        title: input.title,
        script: input.script,
        format: input.format,
        sourceMode: 'text',
        campaignId: input.campaignId ?? null,
        visibility: 'team',
      });
      notify('已创建短视频分镜草稿（未触发付费生成）', 'success');
      setSelectedVideoProjectId(created.id);
      setArtifactTab('video');
      await loadMeta();
    } catch (err) {
      notify(err instanceof Error ? err.message : '创建短视频项目失败', 'error');
      throw err;
    }
  }

  async function handleSyncChannels() {
    const accounts = dashboard?.channels.accounts ?? [];
    if (accounts.length === 0) {
      notify('暂未接入创作者渠道账号，请先在「作品与资料 → 渠道与效果」接入', 'info');
      return;
    }
    setSyncingChannels(true);
    try {
      await Promise.all(
        accounts.map((acc) =>
          apiRequest(`/api/enterprises/${enterprise.id}/channels/accounts/${acc.id}/sync`, {
            method: 'POST',
            body: JSON.stringify({}),
          }).catch(() => undefined),
        ),
      );
      if (canManage) {
        await apiRequest(
          `/api/enterprises/${enterprise.id}/operating-hub/check-all-watches`,
          { method: 'POST', body: JSON.stringify({}) },
        ).catch(() => undefined);
      }
      notify('已触发渠道真实数据同步并刷新巡检', 'success');
      await refreshAll();
    } finally {
      setSyncingChannels(false);
    }
  }

  async function handleRefreshAndPatrol() {
    setBusy(true);
    try {
      if (canManage && activeGoalId) {
        await apiRequest(
          `/api/enterprises/${enterprise.id}/operating-hub/goals/${activeGoalId}/check-watches`,
          { method: 'POST', body: JSON.stringify({}) },
        ).catch(() => undefined);
      }
      await refreshAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleApproveDecision(
    decision: GovernanceDecisionView,
    action: 'approve' | 'reject',
  ) {
    setBusy(true);
    try {
      await resolveGovernanceDecisionApi(enterprise.id, decision.id, {
        expectedRevision: decision.targetRevision,
        decision: action === 'approve' ? 'approved' : 'rejected',
        requestId: `hq-dec-${decision.id}-${Date.now()}`,
        note: action === 'approve' ? '已在 AI 公司工作台批准放行' : '已在 AI 公司工作台驳回',
      });
      notify(action === 'approve' ? '已批准该决策' : '已驳回该决策', 'success');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '决策操作失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleResolveConflict(conflictId: string) {
    setBusy(true);
    try {
      await resolveResourceConflictApi(enterprise.id, conflictId, '已在 AI 公司工作台核验解除');
      notify('资源冲突已核验解除', 'success');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '当前冲突仍未解除', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyReceipt(receiptId: string) {
    setBusy(true);
    try {
      await verifyExternalReceiptApi(enterprise.id, receiptId, {
        status: 'confirmed_stopped',
        note: '老板已在 AI 公司工作台核实外部状态',
      });
      notify('已更新外部停止回执', 'success');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '核验回执失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  /* ---------------- Derived Inspector Props ---------------- */

  const inspectedNode =
    cycleNodes.find((n) => n.id === selectedNodeId) ??
    cycleNodes.find((n) => n.status === 'awaiting_human') ??
    cycleNodes[cycleNodes.length - 1] ??
    null;

  const inspectedRoleKey = inspectedIsQaView
    ? 'role_a09'
    : (inspectedNode?.ownerRoleKey ?? 'coordinator');

  const canStartRollingCycle = Boolean(
    activeGoal &&
      activeGoal.status === 'active' &&
      activeGoal.cycles.filter((c) => c.status === 'active').length <
        (activeGoal.maxConcurrentCycles ?? 2),
  );

  const artifactTabItems: Array<{ id: OperatingArtifactTab; label: string; dot?: boolean }> = [
    {
      id: 'campaign',
      label: '图文成品',
      dot: Boolean(pendingPublishCampaign),
    },
    {
      id: 'video',
      label: videoProjects.length > 0 ? `视频成品 (${videoProjects.length})` : '视频成品',
    },
    { id: 'node', label: '步骤详情' },
    {
      id: 'docs',
      label: allGoalDocs.length > 0 ? `调研文档 (${allGoalDocs.length})` : '调研文档',
    },
    {
      id: 'metrics',
      label: '真实数据',
      dot: (dashboard?.channelFreshnessAlert?.staleAccountCount ?? 0) > 0,
    },
    { id: 'backlog', label: '选题板' },
  ];

  const artifactHeaderTabs = (
    <div className="ohq-artifact-tabs" role="tablist" aria-label="右侧成品区切换">
      {artifactTabItems.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={artifactTab === tab.id}
          className={`ohq-artifact-tab ${artifactTab === tab.id ? 'is-active' : ''}`}
          onClick={() => setArtifactTab(tab.id)}
        >
          <span>{tab.label}</span>
          {tab.dot && <span className="ohq-status-dot is-warning" aria-hidden="true" />}
        </button>
      ))}
    </div>
  );

  return (
    <div className="ohq-shell ohq-workspace">
      <OperatingTopBar
        goals={goals}
        activeGoalId={activeGoalId}
        pendingPublishCountByGoal={pendingPublishCountByGoal}
        monthSpendCny={dashboard?.modelSpend.monthCostCny ?? 0}
        activeGoalSpentRmb={activeGoalSummary?.spentRmb ?? activeGoal?.spentRmb ?? 0}
        activeGoalBudgetCapRmb={activeGoalSummary?.budgetCapRmb ?? activeGoal?.budgetCapRmb ?? 0}
        activeGoalStatus={activeGoal?.status ?? activeGoalSummary?.status ?? null}
        showOpenArtifactButton={!artifactOpen}
        canManage={canManage}
        busy={busy}
        onSelectGoal={(gId) => {
          autoPickedArtifactRef.current = null;
          navigate(`/app/c/${enterprise.id}/operating/${gId}`);
        }}
        onTogglePause={() => {
          if (!activeGoalId) return;
          const nextStatus = activeGoal?.status === 'paused' ? 'active' : 'paused';
          void handleUpdateGoal(activeGoalId, { status: nextStatus });
        }}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenNewGoal={() => {
          setNewGoalPreset(null);
          setNewGoalOpen(true);
        }}
        onRefreshAndPatrol={() => void handleRefreshAndPatrol()}
        onOpenArtifactPane={() => setArtifactOpen(true)}
      />

      <div className="ohq-split-body" ref={splitBodyRef}>
        <main className="ohq-main-pane">
          <OperatingStreamPane
            dashboard={dashboard}
            goal={activeGoal}
            cycles={activeGoal?.cycles ?? []}
            activeCycle={activeCycle}
            cycleNodes={cycleNodes}
            reviews={activeGoal?.reviews ?? []}
            briefings={activeGoal?.briefings ?? []}
            liveFeedsByNodeId={liveFeedsByNodeId}
            decisions={decisions}
            conflicts={conflicts}
            unverifiedReceipts={unverifiedReceipts}
            pendingPublishCampaign={pendingPublishCampaign}
            btwHistory={btwHistory}
            selectedNodeId={selectedNodeId}
            canManage={canManage}
            busy={busy}
            btwBusy={btwBusy}
            syncingChannels={syncingChannels}
            canStartRollingCycle={canStartRollingCycle}
            onSelectCycle={setSelectedCycleId}
            onInspectNode={(nodeId, isQa) => {
              setSelectedNodeId(nodeId);
              setInspectedIsQaView(Boolean(isQa));
              setArtifactTab('node');
              setArtifactOpen(true);
              setFocusNonce((n) => n + 1);
              void fetchNodeLive(nodeId, activeGoalId, true);
            }}
            onFocusCampaignArtifact={(cId) => {
              if (cId) setSelectedCampaignId(cId);
              setArtifactTab('campaign');
              setArtifactOpen(true);
            }}
            onFocusMetricsArtifact={() => {
              setArtifactTab('metrics');
              setArtifactOpen(true);
            }}
            onSyncChannels={() => void handleSyncChannels()}
            onApproveDecision={(d, a) => void handleApproveDecision(d, a)}
            onResolveConflict={(id) => void handleResolveConflict(id)}
            onVerifyReceipt={(id) => void handleVerifyReceipt(id)}
            onDecideGate={(nId, a, note) => void handleDecideGate(nId, a, note)}
            onRunNode={(nId) => void handleRunNode(nId)}
            onResetNode={(nId) => void handleResetNode(nId)}
            onRetryQa={(nId) => void handleRetryQa(nId)}
            onStartCycle={() => void handleStartCycle()}
            onStartRollingCycle={() => void handleStartRollingCycle()}
            onSendBtw={handleSendBtw}
            onSubmitPrinciple={(content, stance, promote) =>
              activeGoalId
                ? handleSubmitAnnotation({
                    goalId: activeGoalId,
                    nodeId: null,
                    stance,
                    content,
                    promoteAsPrinciple: promote,
                  })
                : Promise.resolve()
            }
            onOpenIntervention={() => setInterventionOpen(true)}
            onPickPlaybook={(preset) => {
              setNewGoalPreset(preset);
              setNewGoalOpen(true);
            }}
            onOpenNewGoal={() => {
              setNewGoalPreset(null);
              setNewGoalOpen(true);
            }}
          />
        </main>

        <OperatingSplitInspector
          title="成品预览区"
          headerLeft={artifactHeaderTabs}
          ratio={artifactRatio ?? 50}
          open={artifactOpen}
          isNarrow={isNarrow}
          isWide={artifactWide}
          onToggleWide={() => setArtifactWide((v) => !v)}
          onResizeRatio={handleResizeRatio}
          onCollapse={() => {
            setArtifactWide(false);
            setArtifactOpen(false);
          }}
        >
          <OperatingArtifactPane
            enterpriseId={enterprise.id}
            activeTab={artifactTab}
            goals={goals}
            activeGoalId={activeGoalId}
            activeGoalTitle={activeGoal?.title ?? activeGoalSummary?.title ?? 'AI 公司'}
            dashboard={dashboard}
            campaigns={campaigns}
            selectedCampaignId={selectedCampaignId}
            onSelectCampaign={setSelectedCampaignId}
            videoProjects={videoProjects}
            selectedVideoProjectId={selectedVideoProjectId}
            onSelectVideoProject={setSelectedVideoProjectId}
            onCreateVideoProject={handleCreateVideoProject}
            onVideoProjectsRefresh={() => {
              void listVideoProjects(enterprise.id)
                .then(setVideoProjects)
                .catch(() => undefined);
            }}
            inspectedNode={inspectedNode}
            inspectedRoleKey={inspectedRoleKey}
            inspectedIsQaView={inspectedIsQaView}
            isWide={artifactWide && !isNarrow}
            focusNonce={focusNonce}
            liveFeed={
              inspectedNode
                ? inspectedIsQaView
                  ? (qaLiveFeedsByNodeId[inspectedNode.id] ?? null)
                  : (liveFeedsByNodeId[inspectedNode.id] ?? null)
                : null
            }
            hydratedArtifacts={inspectedNode ? (artifactsByNodeId[inspectedNode.id] ?? []) : []}
            allGoalDocs={allGoalDocs}
            annotations={
              activeGoal && inspectedNode
                ? activeGoal.annotations.filter((a) => a.nodeId === inspectedNode.id)
                : []
            }
            reviews={
              activeGoal && inspectedNode
                ? activeGoal.reviews.filter((r) => r.nodeId === inspectedNode.id)
                : []
            }
            profile={profiles.find((p) => p.roleKey === inspectedRoleKey) ?? null}
            briefings={
              activeGoal
                ? activeGoal.briefings.map((b) => ({ ...b, goalTitle: activeGoal.title }))
                : (dashboard?.recentBriefings ?? [])
            }
            canManage={canManage}
            canReviewCampaign={canReviewCampaign}
            goalActive={activeGoal ? activeGoal.status === 'active' : true}
            busy={busy}
            syncingChannels={syncingChannels}
            onSwitchQaView={setInspectedIsQaView}
            onOpenProfile={setProfileRoleKey}
            onRunNode={handleRunNode}
            onResetNode={handleResetNode}
            onRetryQa={handleRetryQa}
            onDecideGate={handleDecideGate}
            onSubmitAnnotation={handleSubmitAnnotation}
            onPromoteMemory={handlePromoteMemory}
            onCheckWatches={async (gId) => {
              await apiRequest(
                `/api/enterprises/${enterprise.id}/operating-hub/goals/${gId}/check-watches`,
                { method: 'POST', body: JSON.stringify({}) },
              );
              await refreshAll();
            }}
            onLiveRefresh={() => {
              if (inspectedNode) void fetchNodeLive(inspectedNode.id, activeGoalId, true);
            }}
            onBackfillPublishUrl={handleBackfillPublishUrl}
            onApproveCampaignReview={handleApproveCampaignReview}
            onSyncChannels={handleSyncChannels}
            onOpenNewGoal={() => {
              setNewGoalPreset(null);
              setNewGoalOpen(true);
            }}
            onOpenIntervention={() => setInterventionOpen(true)}
            onSelectNode={(_gId, nId) => {
              setSelectedNodeId(nId);
              setArtifactTab('node');
            }}
            onBacklogChanged={(gId) => void loadGoalDetail(gId)}
          />
        </OperatingSplitInspector>
      </div>

      <OperatingStaffProfileDrawer
        open={Boolean(profileRoleKey)}
        enterpriseId={enterprise.id}
        profile={
          profileRoleKey ? (profiles.find((p) => p.roleKey === profileRoleKey) ?? null) : null
        }
        onClose={() => setProfileRoleKey(null)}
      />

      <OperatingGoalWizardModal
        open={newGoalOpen}
        initialPreset={newGoalPreset}
        projects={snapshot.projects}
        channelAccounts={dashboard?.channels.accounts ?? []}
        submitting={busy}
        onClose={() => {
          setNewGoalOpen(false);
          setNewGoalPreset(null);
        }}
        onSubmit={handleCreateGoal}
      />

      {interventionOpen && activeGoalId && (
        <OperatingInterventionDrawer
          open
          enterpriseId={enterprise.id}
          goalId={activeGoalId}
          goalStatus={activeGoal?.status ?? activeGoalSummary?.status ?? 'active'}
          canManage={canManage}
          onClose={() => setInterventionOpen(false)}
          onChanged={() => void refreshAll()}
        />
      )}

      {activeGoal && (
        <DetailDrawer
          open={settingsOpen}
          title="事项设置与生命周期"
          subtitle="修改事项参数、归档留存或彻底删除"
          onClose={() => setSettingsOpen(false)}
        >
          <div className="df-ui df-stack" style={{ gap: 16 }}>
            <OperatingGoalForm
              initialGoal={goals.find((g) => g.id === activeGoal.id)}
              projects={snapshot.projects}
              channelAccounts={dashboard?.channels.accounts ?? []}
              submitting={busy}
              onSubmit={async (values) => {
                await handleUpdateGoal(activeGoal.id, values);
                setSettingsOpen(false);
              }}
              onCancel={() => setSettingsOpen(false)}
            />
            {canManage && (
              <div className="df-panel-subtle df-row" style={{ gap: 8 }}>
                {activeGoal.status === 'archived' ? (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-secondary"
                    disabled={busy}
                    onClick={() => void handleUpdateGoal(activeGoal.id, { status: 'active' })}
                  >
                    <RotateCcw size={12} /> 恢复为进行中
                  </button>
                ) : (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-secondary"
                    disabled={busy}
                    onClick={() => void handleUpdateGoal(activeGoal.id, { status: 'archived' })}
                  >
                    <Archive size={12} /> 归档此事项
                  </button>
                )}
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-danger"
                  disabled={busy}
                  onClick={() => setConfirmDeleteOpen(true)}
                >
                  <Trash2 size={12} /> 彻底删除
                </button>
              </div>
            )}
          </div>
        </DetailDrawer>
      )}

      <ConfirmDialog
        open={confirmDeleteOpen}
        danger
        title="彻底删除此事项？"
        description="将清理该事项及其轮次与节点记录（已发布作品与审计记录保留）。此操作不可撤销。"
        confirmLabel="确认删除"
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={() => void handleDeleteGoal()}
      />
    </div>
  );
}
