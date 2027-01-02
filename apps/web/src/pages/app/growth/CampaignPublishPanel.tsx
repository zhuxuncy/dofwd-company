import {
  ArchiveRestore,
  ArrowRight,
  BookOpenCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  Copy,
  ExternalLink,
  EyeOff,
  FileText,
  Globe,
  Megaphone,
  MessageSquareText,
  Pencil,
  Plus,
  Rocket,
  Search,
  Share2,
  ShieldAlert,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  apiRequest,
  type AssignableMemberRecord,
  type CampaignRecord,
  type ChannelAdapterMode,
  type ContentFormat,
  type ControlSnapshot,
  type CreatorChannelAccountRecord,
  type EnterpriseSummary,
  type EvidenceItemRecord,
  type MarketingIdeaItem,
  type ProductProfileRecord,
  type PublishGuardrailReport,
  type SkillDefinition,
  type WorkflowTaskRecord,
  type WorkspaceItemRecord,
} from '../../../api/client';
import { DashboardSkeleton } from '../../../components/AppLoading';
import { AppPagination, useClientPagination } from '../../../components/AppPagination';
import { AppCheckbox, AppSelect } from '../../../components/form';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { DetailDrawer } from '../../../components/DetailDrawer';
import { ToolEmptyState, ToolToolbar } from '../../../components/ToolPageShell';
import { useToast } from '../../../components/ToastProvider';
import { hasAnyPermission } from '../../../lib/permissions';
import {
  CampaignImageStudio,
  DeliverablesPreview,
  FORMAT_CATALOG,
  formatLabel,
  generateCampaignSlug,
  IdeasGeneratorModal,
} from '../campaigns/CampaignStudioParts';
import { ExecutionTraceCard } from '../campaigns/ExecutionTraceCard';
import { SkillOverridePicker } from '../campaigns/SkillOverridePicker';
import { PLATFORM_CONFIG_MAP, PlatformLogo } from '../channels/PlatformLogos';
import { mapCampaignToCreatorPlatform } from './growthHubState';

type CampaignScope = 'all' | 'assigned_to_me' | 'review_by_me' | 'assigned_by_me' | 'needs_reassign';
type StatusFilter = 'all' | 'draft' | 'in_review' | 'approved' | 'published';

const STATUS_META: Record<CampaignRecord['status'], { label: string; badge: string }> = {
  draft: { label: '草稿', badge: 'badge-muted' },
  running: { label: '生成中', badge: 'badge-brand' },
  in_review: { label: '待审稿', badge: 'badge-draft' },
  revision_required: { label: '已打回待改', badge: 'badge-danger' },
  approved: { label: '已通过待发布', badge: 'badge-active' },
  exported: { label: '待手动发布回填', badge: 'badge-draft' },
  published: { label: '已发布', badge: 'badge-active' },
  suspended_evidence_revoked: { label: '依据撤回已下线', badge: 'badge-danger' },
  failed: { label: '失败', badge: 'badge-danger' },
};

const ADAPTER_LABELS: Record<ChannelAdapterMode, string> = {
  simulated: '模拟演练',
  manual_export: '复制外发回填',
  public_landing: '公开落地页',
};

const REWRITE_PRESETS: Array<{
  id: 'shorter' | 'xiaohongshu' | 'professional' | 'contrast';
  label: string;
  hint: string;
}> = [
  { id: 'shorter', label: '改短更抓人', hint: '精简篇幅并强化开头钩子' },
  { id: 'xiaohongshu', label: '小红书种草风', hint: '短段落、强共鸣、带标签' },
  { id: 'professional', label: '知乎专业风', hint: '克制理性、结构清晰' },
  { id: 'contrast', label: '突出前后对比', hint: '强化改用前 vs 改用后的反差' },
];

function FormatBadge({ contentFormat, channel }: { contentFormat?: string | null; channel?: string | null }) {
  const platformKey = mapCampaignToCreatorPlatform(contentFormat, channel);
  if (platformKey) {
    return <PlatformLogo platform={platformKey} size={32} />;
  }
  const Icon =
    contentFormat === 'landing_page'
      ? Globe
      : contentFormat === 'zhihu'
        ? MessageSquareText
        : FileText;
  return (
    <span className="gp-format-icon" aria-hidden="true">
      <Icon size={16} />
    </span>
  );
}

function matchesStatusFilter(status: CampaignRecord['status'], filter: StatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'draft') return status === 'draft' || status === 'running' || status === 'failed';
  if (filter === 'in_review') return status === 'in_review' || status === 'revision_required';
  if (filter === 'approved') return status === 'approved' || status === 'exported';
  return status === 'published' || status === 'suspended_evidence_revoked';
}

export function CampaignPublishPanel({
  enterprise,
  snapshot,
  currentUserId,
  externalCreateTrigger = 0,
  externalIdeasTrigger = 0,
  onSummaryChange,
  onOpenChannelsTab,
}: {
  enterprise: EnterpriseSummary;
  snapshot: ControlSnapshot;
  currentUserId?: string;
  externalCreateTrigger?: number;
  externalIdeasTrigger?: number;
  onSummaryChange?: (summary: { total: number; alertCount: number }) => void;
  onOpenChannelsTab: () => void;
}) {
  const { notify } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const canCreate = hasAnyPermission(enterprise, ['campaign:create']);
  const canAssign = hasAnyPermission(enterprise, ['campaign:create', 'members:manage']);
  const canViewChannels = hasAnyPermission(enterprise, ['channels:view', 'channels:manage']);

  const rawScope = searchParams.get('scope');
  const activeScope: CampaignScope =
    rawScope === 'assigned_to_me' ||
    rawScope === 'review_by_me' ||
    rawScope === 'assigned_by_me' ||
    rawScope === 'needs_reassign'
      ? rawScope
      : 'all';

  const [campaigns, setCampaigns] = useState<CampaignRecord[]>([]);
  const [channelAccounts, setChannelAccounts] = useState<CreatorChannelAccountRecord[]>([]);
  const [assignableMembers, setAssignableMembers] = useState<AssignableMemberRecord[]>([]);
  const [tasks, setTasks] = useState<WorkflowTaskRecord[]>([]);
  const [evidences, setEvidences] = useState<EvidenceItemRecord[]>([]);
  const [productProfile, setProductProfile] = useState<ProductProfileRecord | null>(null);
  const [roleSkills, setRoleSkills] = useState<SkillDefinition[]>([]);
  const [loading, setLoading] = useState(true);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [showArchived, setShowArchived] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [ideasOpen, setIdeasOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteConfirmTarget, setDeleteConfirmTarget] = useState<CampaignRecord | null>(null);
  const [editBasicOpen, setEditBasicOpen] = useState(false);
  const [editBasicTitle, setEditBasicTitle] = useState('');
  const [editBasicAudience, setEditBasicAudience] = useState('');
  const [editBasicChannel, setEditBasicChannel] = useState('');
  const [editBasicDestinationUrl, setEditBasicDestinationUrl] = useState('');
  const [editBasicBrief, setEditBasicBrief] = useState('');

  // Disclosure toggles for low-frequency drawer & page panels
  const [rewriteOpen, setRewriteOpen] = useState(false);
  const [metricsOpen, setMetricsOpen] = useState(false);
  const [ledgerFormOpen, setLedgerFormOpen] = useState(false);
  const [tasksExpanded, setTasksExpanded] = useState(false);

  // Create form state
  const [contentFormat, setContentFormat] = useState<ContentFormat>('xiaohongshu');
  const [projectCode, setProjectCode] = useState(snapshot.projects[0]?.code ?? '');
  const [slug, setSlug] = useState('');
  const [title, setTitle] = useState('');
  const [channel, setChannel] = useState('xiaohongshu');
  const [adapterMode, setAdapterMode] = useState<ChannelAdapterMode>('manual_export');
  const [destinationUrl, setDestinationUrl] = useState('');
  const [targetAudience, setTargetAudience] = useState('');
  const [brief, setBrief] = useState('');
  const [budgetUnits, setBudgetUnits] = useState(1);
  const [citedEvidenceIds, setCitedEvidenceIds] = useState<string[]>([]);
  const [createSkillKeys, setCreateSkillKeys] = useState<string[] | null>(null);
  const [createAssigneeId, setCreateAssigneeId] = useState('');
  const [createReviewerId, setCreateReviewerId] = useState('');
  const [createError, setCreateError] = useState('');

  // Drawer form state
  const [drawerAssigneeId, setDrawerAssigneeId] = useState('');
  const [drawerReviewerId, setDrawerReviewerId] = useState('');
  const [rewriteSkillKeys, setRewriteSkillKeys] = useState<string[] | null>(null);
  const [revHeadline, setRevHeadline] = useState('');
  const [revBody, setRevBody] = useState('');
  const [rewriteInstruction, setRewriteInstruction] = useState('');
  const [rewriteStyle, setRewriteStyle] = useState<'shorter' | 'xiaohongshu' | 'professional' | 'contrast' | 'custom'>('shorter');
  const [reviewerActorId, setReviewerActorId] = useState('');
  const [reviewRationale, setReviewRationale] = useState('事实依据与表达口吻核对无误，准予发布');
  const [guardrails, setGuardrails] = useState<PublishGuardrailReport | null>(null);
  const [overrideGuardrails, setOverrideGuardrails] = useState(false);
  const [backfillUrl, setBackfillUrl] = useState('');
  const [backfillPostId, setBackfillPostId] = useState('');
  const [backfillSpend, setBackfillSpend] = useState(1);
  const [metricViews, setMetricViews] = useState(0);
  const [metricLikes, setMetricLikes] = useState(0);
  const [metricBookmarks, setMetricBookmarks] = useState(0);
  const [metricComments, setMetricComments] = useState(0);
  const [metricShares, setMetricShares] = useState(0);
  const [metricClicks, setMetricClicks] = useState(0);
  const [ledgerNote, setLedgerNote] = useState('核对发布回执与预算消耗无误');
  const [ledgerSpend, setLedgerSpend] = useState(1);

  const seenCreateTriggerRef = useRef(externalCreateTrigger);
  const seenIdeasTriggerRef = useRef(externalIdeasTrigger);

  async function loadAll() {
    setLoading(true);
    try {
      const [cRes, tRes, eRes, pRes, rRes, mRes, accRes] = await Promise.all([
        apiRequest<{ campaigns: CampaignRecord[] }>(
          `/api/enterprises/${enterprise.id}/campaigns${showArchived ? '?includeArchived=1' : ''}`,
        ),
        apiRequest<{ tasks: WorkflowTaskRecord[] }>(`/api/enterprises/${enterprise.id}/tasks`),
        apiRequest<{ items: EvidenceItemRecord[] }>(`/api/enterprises/${enterprise.id}/evidence?status=active`),
        apiRequest<{ profile: ProductProfileRecord | null }>(`/api/enterprises/${enterprise.id}/product-profile`),
        apiRequest<{ skills: SkillDefinition[] }>(`/api/enterprises/${enterprise.id}/ai-roles`),
        apiRequest<{ members: AssignableMemberRecord[] }>(`/api/enterprises/${enterprise.id}/members/assignable`),
        canViewChannels
          ? apiRequest<{ accounts: CreatorChannelAccountRecord[] }>(
              `/api/enterprises/${enterprise.id}/channels/accounts`,
            ).catch(() => ({ accounts: [] as CreatorChannelAccountRecord[] }))
          : Promise.resolve({ accounts: [] as CreatorChannelAccountRecord[] }),
      ]);
      setCampaigns(cRes.campaigns);
      setTasks(tRes.tasks);
      setEvidences(eRes.items);
      setProductProfile(pRes.profile);
      setRoleSkills(rRes.skills ?? []);
      setAssignableMembers(mRes.members ?? []);
      setChannelAccounts(accRes.accounts ?? []);
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载推广发布工作台失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, [enterprise.id, canViewChannels, showArchived]);

  useEffect(() => {
    const alertCount = campaigns.filter(
      (c) =>
        c.status === 'in_review' ||
        c.status === 'revision_required' ||
        Boolean(c.assignmentAlert),
    ).length;
    onSummaryChange?.({ total: campaigns.length, alertCount });
  }, [campaigns, onSummaryChange]);

  useEffect(() => {
    if (externalCreateTrigger !== seenCreateTriggerRef.current) {
      seenCreateTriggerRef.current = externalCreateTrigger;
      openCreateDialog();
    }
  }, [externalCreateTrigger]);

  useEffect(() => {
    if (externalIdeasTrigger !== seenIdeasTriggerRef.current) {
      seenIdeasTriggerRef.current = externalIdeasTrigger;
      setIdeasOpen(true);
    }
  }, [externalIdeasTrigger]);

  // Support jumping directly from MemberSpacesTab with a cited workspace item.
  const fromWorkspaceItemId = searchParams.get('fromWorkspaceItem');
  useEffect(() => {
    if (!fromWorkspaceItemId) return;
    let cancelled = false;
    apiRequest<{ item: WorkspaceItemRecord }>(
      `/api/enterprises/${enterprise.id}/workspaces/items/${fromWorkspaceItemId}`,
    )
      .then((res) => {
        if (cancelled) return;
        const item = res.item;
        const meta = FORMAT_CATALOG[0]!;
        setContentFormat(meta.id);
        setProjectCode(snapshot.projects[0]?.code ?? '');
        setSlug(generateCampaignSlug(meta.id));
        setTitle(item.title.slice(0, 100));
        setChannel(meta.defaultChannel);
        setAdapterMode(meta.defaultAdapterMode);
        setDestinationUrl(productProfile?.downloadUrl || productProfile?.websiteUrl || '');
        setTargetAudience(productProfile?.targetAudiences[0] ?? '');
        const briefParts = [item.summary, item.content].filter(Boolean).join('\n\n');
        setBrief(briefParts.slice(0, 2000));
        setCitedEvidenceIds(evidences.slice(0, 3).map((e) => e.id));
        setCreateAssigneeId('');
        setCreateReviewerId('');
        setCreateError('');
        setIdeasOpen(false);
        setCreateOpen(true);
        notify(`已引用「文件与草稿」条目「${item.title}」`, 'success');
      })
      .catch((err) => {
        if (cancelled) return;
        notify(err instanceof Error ? err.message : '无法读取引用的空间条目', 'error');
      })
      .finally(() => {
        if (cancelled) return;
        const next = new URLSearchParams(searchParams);
        next.delete('fromWorkspaceItem');
        setSearchParams(next, { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [fromWorkspaceItemId, enterprise.id]);

  // Support jumping directly from Inbox or War Room to open a specific campaign drawer.
  const targetCampaignIdParam = searchParams.get('campaignId');
  useEffect(() => {
    if (!targetCampaignIdParam || loading) return;
    const found = campaigns.find((c) => c.id === targetCampaignIdParam);
    if (found) {
      setSelectedId(found.id);
    } else if (!showArchived) {
      setShowArchived(true);
      return;
    }
    const next = new URLSearchParams(searchParams);
    next.delete('campaignId');
    setSearchParams(next, { replace: true });
  }, [targetCampaignIdParam, loading, campaigns, showArchived]);

  const selected = campaigns.find((c) => c.id === selectedId) ?? null;

  useEffect(() => {
    setOverrideGuardrails(false);
    if (!selectedId) {
      setGuardrails(null);
      return;
    }
    let cancelled = false;
    apiRequest<{ guardrails: PublishGuardrailReport }>(
      `/api/enterprises/${enterprise.id}/campaigns/${selectedId}/guardrails`,
    )
      .then((res) => {
        if (!cancelled) setGuardrails(res.guardrails);
      })
      .catch(() => {
        if (!cancelled) setGuardrails(null);
      });
    return () => {
      cancelled = true;
    };
  }, [enterprise.id, selectedId, selected?.revisionNo, selected?.copyHeadline, selected?.copyBody, selected?.assets?.length]);
  const defaultHumanReviewerId =
    snapshot.actors.find((a) => a.kind === 'human' && a.active && a.roles.includes('A09'))?.id ?? '';

  useEffect(() => {
    if (selected) {
      setRevHeadline(selected.copyHeadline ?? selected.title);
      setRevBody(selected.copyBody ?? '');
      setBackfillSpend(selected.budgetUnits);
      setLedgerSpend(selected.actions[0]?.actualSpendUnits ?? selected.budgetUnits);
      setReviewerActorId(defaultHumanReviewerId);
      setDrawerAssigneeId(selected.assigneeUserId ?? '');
      setDrawerReviewerId(selected.reviewerUserId ?? '');
      setRewriteSkillKeys(selected.selectedSkillKeys ?? null);
      setMetricViews(selected.metricsJson?.views ?? 0);
      setMetricLikes(selected.metricsJson?.likes ?? 0);
      setMetricBookmarks(selected.metricsJson?.bookmarks ?? 0);
      setMetricComments(selected.metricsJson?.comments ?? 0);
      setMetricShares(selected.metricsJson?.shares ?? 0);
      setMetricClicks(selected.metricsJson?.manualClicks ?? 0);
      setRewriteOpen(false);
      setMetricsOpen(false);
      setLedgerFormOpen(false);
      setEditBasicOpen(false);
      setEditBasicTitle(selected.title);
      setEditBasicAudience(selected.targetAudience);
      setEditBasicChannel(selected.channel);
      setEditBasicDestinationUrl(selected.destinationUrl ?? '');
      setEditBasicBrief(selected.brief);
    }
  }, [selected?.id, selected?.revisionNo, defaultHumanReviewerId]);

  function openCreateDialog(preset?: MarketingIdeaItem) {
    const fmt = preset?.contentFormat ?? 'xiaohongshu';
    const meta = FORMAT_CATALOG.find((item) => item.id === fmt) ?? FORMAT_CATALOG[0]!;
    setContentFormat(fmt);
    setProjectCode(snapshot.projects[0]?.code ?? '');
    setSlug(generateCampaignSlug(fmt));
    setTitle(preset?.title ?? '');
    setChannel(preset?.channel ?? meta.defaultChannel);
    setAdapterMode(preset?.adapterMode ?? meta.defaultAdapterMode);
    setDestinationUrl(productProfile?.downloadUrl || productProfile?.websiteUrl || '');
    setTargetAudience(preset?.targetAudience ?? productProfile?.targetAudiences[0] ?? '');
    setBrief(preset?.brief ?? '');
    setCitedEvidenceIds(evidences.slice(0, 3).map((e) => e.id));
    setCreateAssigneeId('');
    setCreateReviewerId('');
    setCreateError('');
    setIdeasOpen(false);
    setCreateOpen(true);
  }

  function selectFormatChip(fmt: ContentFormat) {
    const meta = FORMAT_CATALOG.find((item) => item.id === fmt) ?? FORMAT_CATALOG[0]!;
    setContentFormat(fmt);
    setChannel(meta.defaultChannel);
    setAdapterMode(meta.defaultAdapterMode);
    setSlug(generateCampaignSlug(fmt));
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusyAction(true);
    setCreateError('');
    try {
      const res = await apiRequest<{ campaign: CampaignRecord }>(`/api/enterprises/${enterprise.id}/campaigns`, {
        method: 'POST',
        body: JSON.stringify({
          projectCode: projectCode || snapshot.projects[0]?.code,
          slug: slug.trim().toLowerCase() || generateCampaignSlug(contentFormat),
          title: title.trim(),
          channel: channel.trim(),
          adapterMode,
          contentFormat,
          destinationUrl: destinationUrl.trim() || undefined,
          targetAudience: targetAudience.trim(),
          brief: brief.trim(),
          budgetUnits: Number(budgetUnits),
          citedEvidenceIds,
          selectedSkillKeys: createSkillKeys,
          assigneeUserId: createAssigneeId || null,
          reviewerUserId: createReviewerId || null,
        }),
      });
      notify('推广内容已创建，点击「AI 生成成稿」即可出稿', 'success');
      setCreateOpen(false);
      setCreateSkillKeys(null);
      await loadAll();
      setSelectedId(res.campaign.id);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : '创建失败');
    } finally {
      setBusyAction(false);
    }
  }

  async function runGenerate(campaignId: string) {
    setBusyAction(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/campaigns/${campaignId}/generate`, {
        method: 'POST',
        body: JSON.stringify({ asyncQueue: false }),
      });
      notify('AI 已产出定位、结构化成稿与渠道建议，请审阅后通过', 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'AI 生成失败', 'error');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleRewrite(
    preset: 'shorter' | 'xiaohongshu' | 'professional' | 'contrast' | 'custom',
    instruction: string,
  ) {
    if (!selected) return;
    setBusyAction(true);
    try {
      const res = await apiRequest<{
        suggestion: { headline: string; body: string; summary: string };
      }>(`/api/enterprises/${enterprise.id}/campaigns/${selected.id}/rewrite`, {
        method: 'POST',
        body: JSON.stringify({
          stylePreset: preset,
          instruction,
          applyImmediately: false,
          ...(rewriteSkillKeys !== null ? { selectedSkillKeys: rewriteSkillKeys } : {}),
        }),
      });
      setRevHeadline(res.suggestion.headline);
      setRevBody(res.suggestion.body);
      notify(`${res.suggestion.summary}（确认后点「保存修订并送审」）`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'AI 改写失败', 'error');
    } finally {
      setBusyAction(false);
    }
  }

  async function submitReview(campaignId: string, decision: 'approved' | 'rejected') {
    if (reviewRationale.trim().length < 2) {
      notify('请填写至少 2 个字符的审稿意见', 'error');
      return;
    }
    setBusyAction(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/campaigns/${campaignId}/reviews`, {
        method: 'POST',
        body: JSON.stringify({
          reviewerActorId: reviewerActorId || undefined,
          decision,
          rationale: reviewRationale.trim(),
          overrideGuardrails: decision === 'approved' && overrideGuardrails ? true : undefined,
          overrideReason: decision === 'approved' && overrideGuardrails ? reviewRationale.trim() : undefined,
        }),
      });
      setOverrideGuardrails(false);
      notify(decision === 'approved' ? '审稿通过，现在可以一键发布！' : '已打回并保留否决记录', 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '审稿提交被拦截', 'error');
    } finally {
      setBusyAction(false);
    }
  }

  async function saveAssignment(campaignId: string) {
    setBusyAction(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/campaigns/${campaignId}/assignment`, {
        method: 'PATCH',
        body: JSON.stringify({
          assigneeUserId: drawerAssigneeId || null,
          reviewerUserId: drawerReviewerId || null,
        }),
      });
      notify('已更新活动责任人指派', 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新指派失败', 'error');
    } finally {
      setBusyAction(false);
    }
  }

  async function submitRevision(campaignId: string) {
    setBusyAction(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/campaigns/${campaignId}/revisions`, {
        method: 'POST',
        body: JSON.stringify({
          headline: revHeadline.trim(),
          body: revBody.trim(),
          summary: '工作台提交修订稿',
        }),
      });
      notify('修订稿已保存并送审', 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存修订失败', 'error');
    } finally {
      setBusyAction(false);
    }
  }

  async function runPublish(campaignId: string) {
    setBusyAction(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/campaigns/${campaignId}/publish`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      notify('已执行发布 / 生成外发包', 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '发布被拦截', 'error');
    } finally {
      setBusyAction(false);
    }
  }

  async function submitBackfill(campaignId: string) {
    setBusyAction(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/campaigns/${campaignId}/backfill`, {
        method: 'POST',
        body: JSON.stringify({
          publishedUrl: backfillUrl.trim(),
          externalPostId: backfillPostId.trim() || undefined,
          actualSpendUnits: Number(backfillSpend),
        }),
      });
      notify('已回填真实发布链接', 'success');
      setBackfillUrl('');
      setBackfillPostId('');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '回填失败', 'error');
    } finally {
      setBusyAction(false);
    }
  }

  async function saveMetrics(campaignId: string) {
    setBusyAction(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/campaigns/${campaignId}/metrics`, {
        method: 'POST',
        body: JSON.stringify({
          views: Number(metricViews) || 0,
          likes: Number(metricLikes) || 0,
          bookmarks: Number(metricBookmarks) || 0,
          comments: Number(metricComments) || 0,
          shares: Number(metricShares) || 0,
          manualClicks: Number(metricClicks) || 0,
        }),
      });
      notify('效果数据已更新并同步至「效果与成本」', 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存数据失败', 'error');
    } finally {
      setBusyAction(false);
    }
  }

  async function postLedger(actionId: string) {
    setBusyAction(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/ledger/entries`, {
        method: 'POST',
        body: JSON.stringify({
          actionId,
          spendUnits: Number(ledgerSpend),
          evidenceNote: ledgerNote.trim(),
        }),
      });
      notify('独立账本已入账并结算预算', 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '入账被拦截', 'error');
    } finally {
      setBusyAction(false);
    }
  }

  async function saveBasicInfo(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;
    setBusyAction(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/campaigns/${selected.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: editBasicTitle.trim(),
          targetAudience: editBasicAudience.trim(),
          channel: editBasicChannel.trim(),
          destinationUrl: editBasicDestinationUrl.trim() || null,
          brief: editBasicBrief.trim(),
        }),
      });
      notify('活动基本信息已更新', 'success');
      setEditBasicOpen(false);
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新基本信息失败', 'error');
    } finally {
      setBusyAction(false);
    }
  }

  async function duplicateCampaign(campaignId: string) {
    setBusyAction(true);
    try {
      const res = await apiRequest<{ campaign: CampaignRecord }>(
        `/api/enterprises/${enterprise.id}/campaigns/${campaignId}/duplicate`,
        { method: 'POST' },
      );
      notify(`已复制为新草稿「${res.campaign.title}」`, 'success');
      await loadAll();
      setSelectedId(res.campaign.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : '复制活动失败', 'error');
    } finally {
      setBusyAction(false);
    }
  }

  async function unpublishLanding(campaignId: string) {
    setBusyAction(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/campaigns/${campaignId}/unpublish`, {
        method: 'POST',
      });
      notify('公开落地页已下线，状态退回「已通过待发布」', 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '下线落地页失败', 'error');
    } finally {
      setBusyAction(false);
    }
  }

  async function unarchiveCampaign(campaignId: string) {
    setBusyAction(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/campaigns/${campaignId}/unarchive`, {
        method: 'POST',
      });
      notify('活动已恢复（取消归档）', 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : '取消归档失败', 'error');
    } finally {
      setBusyAction(false);
    }
  }

  async function confirmDeleteOrArchiveCampaign() {
    if (!deleteConfirmTarget) return;
    const res = await apiRequest<{ mode: 'deleted' | 'archived'; campaignId: string }>(
      `/api/enterprises/${enterprise.id}/campaigns/${deleteConfirmTarget.id}`,
      { method: 'DELETE' },
    );
    notify(
      res.mode === 'deleted'
        ? `已彻底删除草稿「${deleteConfirmTarget.title}」`
        : `活动「${deleteConfirmTarget.title}」已发布或存在账本记录，已安全归档`,
      'success',
    );
    if (selectedId === deleteConfirmTarget.id && (res.mode === 'deleted' || !showArchived)) {
      setSelectedId(null);
    }
    await loadAll();
  }

  function switchScope(next: CampaignScope) {
    const params = new URLSearchParams(searchParams);
    if (next === 'all') params.delete('scope');
    else params.set('scope', next);
    setSearchParams(params, { replace: true });
  }

  const assigneeOptions = assignableMembers.filter((m) => m.permissions.includes('campaign:create'));
  const reviewerOptions = assignableMembers.filter((m) => m.permissions.includes('campaign:review'));
  const isAssignedByMe = (c: CampaignRecord) =>
    Boolean(currentUserId) &&
    c.createdByUserId === currentUserId &&
    ((Boolean(c.assigneeUserId) && c.assigneeUserId !== currentUserId) || Boolean(c.reviewerUserId));

  const scopeCounts = useMemo(
    () => ({
      all: campaigns.length,
      assigned_to_me: currentUserId
        ? campaigns.filter((c) => c.assigneeUserId === currentUserId).length
        : 0,
      review_by_me: currentUserId
        ? campaigns.filter((c) => c.reviewerUserId === currentUserId).length
        : 0,
      assigned_by_me: campaigns.filter(isAssignedByMe).length,
      needs_reassign: campaigns.filter((c) => Boolean(c.assignmentAlert)).length,
    }),
    [campaigns, currentUserId],
  );

  const filteredCampaigns = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return campaigns.filter((c) => {
      if (activeScope === 'assigned_to_me' && !(currentUserId && c.assigneeUserId === currentUserId)) {
        return false;
      }
      if (activeScope === 'review_by_me' && !(currentUserId && c.reviewerUserId === currentUserId)) {
        return false;
      }
      if (activeScope === 'assigned_by_me' && !isAssignedByMe(c)) {
        return false;
      }
      if (activeScope === 'needs_reassign' && !c.assignmentAlert) {
        return false;
      }
      if (!matchesStatusFilter(c.status, statusFilter)) {
        return false;
      }
      if (q) {
        const hay = `${c.title} ${c.targetAudience} ${c.channel} ${c.maskedHeadline ?? ''} ${c.brief}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [campaigns, activeScope, statusFilter, searchQuery, currentUserId]);

  const totalConversions = campaigns.reduce((acc, c) => acc + c.conversionCount, 0);
  const campaignPaging = useClientPagination(filteredCampaigns, {
    initialPageSize: 20,
    resetKey: `${enterprise.id}:${activeScope}:${statusFilter}:${searchQuery}:${showArchived ? '1' : '0'}`,
  });
  const taskPaging = useClientPagination(tasks, {
    initialPageSize: 10,
    resetKey: enterprise.id,
  });
  const totalClicks = campaigns.reduce(
    (acc, c) => acc + (c.ctaClickCount ?? 0) + (c.metricsJson?.manualClicks ?? 0),
    0,
  );
  const pendingReviewCount = campaigns.filter(
    (c) => c.status === 'in_review' || c.status === 'revision_required',
  ).length;
  const publishedCount = campaigns.filter(
    (c) => c.status === 'published' || c.status === 'exported',
  ).length;
  const actorsById = new Map(snapshot.actors.map((a) => [a.id, a]));

  const hasCopy = Boolean(selected?.copyHeadline || selected?.copyBody);
  const isApprovedOrBeyond = Boolean(
    selected && ['approved', 'exported', 'published'].includes(selected.status),
  );
  const isPublished = selected?.status === 'published';

  const selectedPlatformKey = selected
    ? mapCampaignToCreatorPlatform(selected.contentFormat, selected.channel)
    : null;
  const matchingChannelAccounts = selectedPlatformKey
    ? channelAccounts.filter((acc) => acc.platform === selectedPlatformKey)
    : [];

  const scopeChips: Array<{ key: CampaignScope; label: string; count: number; showAlert?: boolean }> = [
    { key: 'all', label: '全部', count: scopeCounts.all },
    { key: 'assigned_to_me', label: '我跟进的', count: scopeCounts.assigned_to_me },
    { key: 'review_by_me', label: '待我审校的', count: scopeCounts.review_by_me },
    { key: 'assigned_by_me', label: '我指派出的', count: scopeCounts.assigned_by_me },
  ];
  if (scopeCounts.needs_reassign > 0 || activeScope === 'needs_reassign') {
    scopeChips.push({
      key: 'needs_reassign',
      label: '待重派',
      count: scopeCounts.needs_reassign,
      showAlert: scopeCounts.needs_reassign > 0,
    });
  }

  return (
    <div className="stack-lg">
      {/* Compact stat strip aligned with Knowledge & Channels pages */}
      <div className="tp-stat-bar">
        <div className="tp-stat-group">
          <span className="tp-stat-item">
            推广内容 <strong>{campaigns.length}</strong>
          </span>
          <span className="tp-stat-item">
            已发布/导出 <strong>{publishedCount}</strong>
          </span>
          <span className="tp-stat-item">
            待审稿/待修订 <strong>{pendingReviewCount}</strong>
          </span>
          <span className="tp-stat-item">
            导流点击 <strong>{totalClicks}</strong>
          </span>
          <span className="tp-stat-item">
            留资转化 <strong>{totalConversions}</strong>
          </span>
        </div>
        {productProfile?.productName && (
          <span className="muted" style={{ fontSize: 12 }}>
            当前产品：{productProfile.productName}
          </span>
        )}
      </div>

      {/* Unified toolbar: scope chips left, search + status filter right */}
      <ToolToolbar
        left={
          <div className="ch-filter-row" role="tablist" aria-label="任务视角筛选">
            {scopeChips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                role="tab"
                aria-selected={activeScope === chip.key}
                className={`ch-filter-chip ${activeScope === chip.key ? 'active' : ''}`}
                onClick={() => switchScope(chip.key)}
              >
                <span>{chip.label}</span>
                <span className="ch-filter-count">{chip.count}</span>
              </button>
            ))}
          </div>
        }
        right={
          <>
            <div className="tp-search">
              <Search size={14} className="tp-search-icon" />
              <input
                className="ui-input"
                placeholder="搜索标题、受众或渠道…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            <div style={{ minWidth: 128 }}>
              <AppSelect
                value={statusFilter}
                onChange={(v) => setStatusFilter(v as StatusFilter)}
                options={[
                  { value: 'all', label: '全部状态' },
                  { value: 'draft', label: '草稿 / 生成中' },
                  { value: 'in_review', label: '待审稿 / 待改' },
                  { value: 'approved', label: '待发布 / 待回填' },
                  { value: 'published', label: '已发布 / 已下线' },
                ]}
              />
            </div>
            <AppCheckbox
              size="sm"
              checked={showArchived}
              onChange={setShowArchived}
              label="显示已归档"
              style={{ fontSize: 12.5, color: 'var(--fg-secondary)', whiteSpace: 'nowrap' }}
            />
          </>
        }
      />

      {loading ? (
        <DashboardSkeleton kpis={4} showChart={false} rows={5} label="正在加载推广发布清单…" />
      ) : filteredCampaigns.length === 0 ? (
        <ToolEmptyState
          icon={<Megaphone size={26} />}
          title={
            activeScope === 'all' && !searchQuery.trim() && statusFilter === 'all'
              ? '还没有推广内容'
              : '当前筛选下暂无推广内容'
          }
          description={
            activeScope === 'all' && !searchQuery.trim() && statusFilter === 'all'
              ? '可以在对话作战室让 AI 员工直接起草并推入这里，也可以点「AI 灵感选题」生成 4 个跨渠道方案，或直接新建推广内容。'
              : '试试清空搜索/状态筛选，或切换回「全部」视角查看团队活动。'
          }
          action={
            <div className="row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
              <Link to={`/app/c/${enterprise.id}`} className="ui-btn ui-btn-sm">
                去对话区让 AI 员工写稿
              </Link>
              {canCreate && (
                <>
                  <button type="button" className="ui-btn ui-btn-sm" onClick={() => setIdeasOpen(true)}>
                    <Sparkles size={13} /> AI 灵感选题
                  </button>
                  <button
                    type="button"
                    className="ui-btn ui-btn-primary ui-btn-sm"
                    onClick={() => openCreateDialog()}
                  >
                    <Plus size={13} /> 新建推广内容
                  </button>
                </>
              )}
            </div>
          }
        />
      ) : (
        <div className="tp-list">
          {campaignPaging.pagedItems.map((c) => {
            const meta = STATUS_META[c.status];
            const views = c.metricsJson?.views ?? 0;
            const interactions =
              (c.metricsJson?.likes ?? 0) +
              (c.metricsJson?.bookmarks ?? 0) +
              (c.metricsJson?.comments ?? 0) +
              (c.metricsJson?.shares ?? 0);
            const clicks = (c.ctaClickCount ?? 0) + (c.metricsJson?.manualClicks ?? 0);
            return (
              <div
                key={c.id}
                className="tp-row gp-row"
                role="button"
                tabIndex={0}
                onClick={() => setSelectedId(c.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSelectedId(c.id);
                  }
                }}
              >
                <FormatBadge contentFormat={c.contentFormat} channel={c.channel} />
                <div className="tp-row-main">
                  <div className="tp-row-top">
                    <span className="tp-row-title">{c.title}</span>
                    <span className={`ui-badge ${meta.badge}`}>{meta.label}</span>
                    {c.archivedAt && <span className="ui-badge badge-muted">已归档</span>}
                    {c.vetoActive && <span className="ui-badge badge-danger">否决保留</span>}
                    {c.assignmentAlert && (
                      <span className="ui-badge badge-danger">
                        <ShieldAlert size={11} /> 待重派
                      </span>
                    )}
                    {c.revokedEvidenceCodes.length > 0 && (
                      <span className="ui-badge badge-danger">
                        <ShieldAlert size={11} /> 撤证保护
                      </span>
                    )}
                  </div>
                  <p className="tp-row-sub">
                    {formatLabel(c.contentFormat ?? c.channel)} · {ADAPTER_LABELS[c.adapterMode]} ·{' '}
                    {c.targetAudience}
                    {c.maskedHeadline ? ` · ${c.maskedHeadline}` : ''}
                  </p>
                  <div className="tp-row-meta">
                    <span>跟进：{c.assigneeName ?? '未指派'}</span>
                    <span>审校：{c.reviewerName ?? '未指派'}</span>
                    <span>曝光 {views}</span>
                    <span>互动 {interactions}</span>
                    <span>点击 {clicks}</span>
                    <span>留资 {c.conversionCount}</span>
                  </div>
                </div>
                <div className="tp-row-actions">
                  {c.coverImageUrl && (
                    <img src={c.coverImageUrl} alt="" className="gp-row-thumb" />
                  )}
                  {canCreate && (
                    c.archivedAt ? (
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm ui-btn-ghost"
                        title="恢复（取消归档）"
                        aria-label={`恢复活动 ${c.title}`}
                        disabled={busyAction}
                        onClick={(e) => {
                          e.stopPropagation();
                          void unarchiveCampaign(c.id);
                        }}
                      >
                        <ArchiveRestore size={14} />
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm ui-btn-ghost"
                        style={{ color: 'var(--text-muted)' }}
                        title="删除或归档该活动"
                        aria-label={`删除或归档 ${c.title}`}
                        disabled={busyAction}
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteConfirmTarget(c);
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    )
                  )}
                  <ChevronRight size={16} className="muted" />
                </div>
              </div>
            );
          })}
          <AppPagination
            page={campaignPaging.page}
            pageSize={campaignPaging.pageSize}
            total={campaignPaging.total}
            onPageChange={campaignPaging.setPage}
            onPageSizeChange={campaignPaging.setPageSize}
          />
        </div>
      )}

      {/* Low-frequency legacy execution queue folded cleanly at the bottom */}
      {tasks.length > 0 && (
        <div className="stack" style={{ gap: 8 }}>
          <button
            type="button"
            className="doc-disclosure"
            aria-expanded={tasksExpanded}
            onClick={() => setTasksExpanded((v) => !v)}
          >
            <span className="doc-disclosure-left">
              {tasksExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              <span>后台生成任务队列（{tasks.length}）</span>
            </span>
            <span className="muted" style={{ fontSize: 'var(--text-mini)', fontWeight: 400 }}>
              {tasksExpanded ? '收起' : '展开查看'}
            </span>
          </button>
          {tasksExpanded && (
            <div className="studio-table-wrap">
              <table className="studio-table">
                <thead>
                  <tr>
                    <th>任务键</th>
                    <th>状态</th>
                    <th>代际</th>
                    <th>重试</th>
                    <th>完成步骤</th>
                    <th>更新时间</th>
                  </tr>
                </thead>
                <tbody>
                  {taskPaging.pagedItems.map((t) => (
                    <tr key={t.id}>
                      <td className="mono">{t.dedupKey}</td>
                      <td>
                        <span
                          className={`ui-badge ${
                            t.status === 'succeeded'
                              ? 'badge-active'
                              : t.status === 'dead_letter'
                                ? 'badge-danger'
                                : 'badge-brand'
                          }`}
                        >
                          {t.status}
                        </span>
                      </td>
                      <td className="mono">g{t.generation}</td>
                      <td>
                        {t.attemptCount}/{t.maxAttempts}
                      </td>
                      <td className="muted">{Object.keys(t.stepStateJson).join(' → ') || '-'}</td>
                      <td className="muted">{new Date(t.updatedAt).toLocaleString('zh-CN')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <AppPagination
                page={taskPaging.page}
                pageSize={taskPaging.pageSize}
                total={taskPaging.total}
                onPageChange={taskPaging.setPage}
                onPageSizeChange={taskPaging.setPageSize}
              />
            </div>
          )}
        </div>
      )}

      {/* 4-Step Campaign Publish Drawer */}
      <DetailDrawer
        open={Boolean(selected)}
        title={selected?.title ?? ''}
        subtitle={
          selected
            ? `${formatLabel(selected.contentFormat ?? selected.channel)} · ${ADAPTER_LABELS[selected.adapterMode]} · Rev ${selected.revisionNo}`
            : undefined
        }
        width="lg"
        headerActions={
          selected ? (
            <Link
              to={`/app/c/${enterprise.id}`}
              className="ui-btn ui-btn-sm ui-btn-primary"
              style={{ whiteSpace: 'nowrap' }}
            >
              <MessageSquareText size={13} /> 在总控台继续让 AI 改稿/出图
            </Link>
          ) : undefined
        }
        onClose={() => setSelectedId(null)}
      >
        {selected && (
          <div className="stack-lg">
            <div className="studio-progress-steps">
              <span className={`studio-progress-pill ${hasCopy ? 'done' : 'active'}`}>1. 成稿配图</span>
              <span
                className={`studio-progress-pill ${
                  isApprovedOrBeyond ? 'done' : hasCopy ? 'active' : ''
                }`}
              >
                2. 审改通过
              </span>
              <span
                className={`studio-progress-pill ${
                  isPublished ? 'done' : isApprovedOrBeyond ? 'active' : ''
                }`}
              >
                3. 渠道发布
              </span>
              <span
                className={`studio-progress-pill ${
                  (selected.metricsJson?.views ?? 0) > 0 ? 'done' : isPublished ? 'active' : ''
                }`}
              >
                4. 数据复盘
              </span>
            </div>

            <div className="row" style={{ gap: 6, flexWrap: 'wrap', justifyContent: 'space-between' }}>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <span className={`ui-badge ${STATUS_META[selected.status].badge}`}>
                  {STATUS_META[selected.status].label}
                </span>
                {selected.archivedAt && <span className="ui-badge badge-muted">已归档</span>}
                {selected.vetoActive && <span className="ui-badge badge-danger">否决保留</span>}
                {selected.citedEvidenceCodes.map((code) => (
                  <span
                    key={code}
                    className={`ui-badge ${
                      selected.revokedEvidenceCodes.includes(code) ? 'badge-danger' : 'badge-muted'
                    }`}
                  >
                    {code}
                  </span>
                ))}
              </div>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                {canCreate && !selected.archivedAt && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    disabled={busyAction}
                    onClick={() => setEditBasicOpen((v) => !v)}
                  >
                    <Pencil size={12} /> {editBasicOpen ? '收起编辑' : '编辑基本信息'}
                  </button>
                )}
                {canCreate && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    disabled={busyAction}
                    onClick={() => void duplicateCampaign(selected.id)}
                  >
                    <Copy size={12} /> 复制为新活动
                  </button>
                )}
                {selected.status === 'published' && selected.adapterMode === 'public_landing' && !selected.archivedAt && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    disabled={busyAction}
                    onClick={() => void unpublishLanding(selected.id)}
                  >
                    <EyeOff size={12} /> 下线落地页
                  </button>
                )}
                {canCreate && selected.archivedAt ? (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm"
                    disabled={busyAction}
                    onClick={() => void unarchiveCampaign(selected.id)}
                  >
                    <ArchiveRestore size={12} /> 取消归档
                  </button>
                ) : canCreate ? (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    style={{ color: 'var(--status-danger)' }}
                    disabled={busyAction}
                    onClick={() => setDeleteConfirmTarget(selected)}
                  >
                    <Trash2 size={12} /> 归档 / 删除
                  </button>
                ) : null}
              </div>
            </div>

            {editBasicOpen && !selected.archivedAt && (
              <form className="ui-card-subtle stack" style={{ gap: 8 }} onSubmit={(e) => void saveBasicInfo(e)}>
                <strong style={{ fontSize: 'var(--text-caption)' }}>编辑基本信息</strong>
                <div className="grid-2" style={{ gap: 8 }}>
                  <label className="ui-label">
                    活动标题
                    <input
                      className="ui-input"
                      required
                      value={editBasicTitle}
                      onChange={(e) => setEditBasicTitle(e.target.value)}
                    />
                  </label>
                  <label className="ui-label">
                    投放渠道
                    <input
                      className="ui-input"
                      required
                      value={editBasicChannel}
                      onChange={(e) => setEditBasicChannel(e.target.value)}
                    />
                  </label>
                </div>
                <div className="grid-2" style={{ gap: 8 }}>
                  <label className="ui-label">
                    目标受众
                    <input
                      className="ui-input"
                      required
                      value={editBasicAudience}
                      onChange={(e) => setEditBasicAudience(e.target.value)}
                    />
                  </label>
                  <label className="ui-label">
                    导流目标链接（可选）
                    <input
                      className="ui-input mono"
                      placeholder="https://..."
                      value={editBasicDestinationUrl}
                      onChange={(e) => setEditBasicDestinationUrl(e.target.value)}
                    />
                  </label>
                </div>
                <label className="ui-label">
                  核心诉求与写作简报
                  <textarea
                    className="ui-textarea"
                    rows={3}
                    required
                    value={editBasicBrief}
                    onChange={(e) => setEditBasicBrief(e.target.value)}
                  />
                </label>
                <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    disabled={busyAction}
                    onClick={() => setEditBasicOpen(false)}
                  >
                    取消
                  </button>
                  <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary" disabled={busyAction}>
                    {busyAction ? '保存中…' : '保存基本信息'}
                  </button>
                </div>
              </form>
            )}

            {selected.assignmentAlert && (
              <div className="alert-box alert-error">待重派提醒：{selected.assignmentAlert}</div>
            )}

            {selected.revokedEvidenceCodes.length > 0 && (
              <div className="alert-box alert-error">
                引用的产品依据已撤回（{selected.revokedEvidenceCodes.join('、')}），发布已自动阻断，正文编号已脱敏。
              </div>
            )}

            {/* Responsibility assignment */}
            <div className="ui-card-subtle stack" style={{ gap: 8 }}>
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                <strong style={{ fontSize: 'var(--text-caption)' }}>责任人指派</strong>
                {canAssign && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm"
                    disabled={busyAction}
                    onClick={() => void saveAssignment(selected.id)}
                  >
                    保存指派
                  </button>
                )}
              </div>
              <div className="grid-2" style={{ gap: 8 }}>
                <label className="ui-label">
                  执行跟进人
                  <AppSelect
                    disabled={!canAssign}
                    value={drawerAssigneeId}
                    onChange={setDrawerAssigneeId}
                    options={[
                      { value: '', label: '未指派（创建人兜底）' },
                      ...assigneeOptions.map((m) => ({
                        value: m.userId,
                        label: `${m.displayName}（${m.role === 'owner' ? '负责人' : m.email}）`,
                      })),
                    ]}
                  />
                </label>
                <label className="ui-label">
                  独立审校人
                  <AppSelect
                    disabled={!canAssign}
                    value={drawerReviewerId}
                    onChange={setDrawerReviewerId}
                    options={[
                      { value: '', label: '未指定（有审校权限成员可审）' },
                      ...reviewerOptions.map((m) => ({
                        value: m.userId,
                        label: `${m.displayName}（${m.role === 'owner' ? '负责人' : m.email}）`,
                      })),
                    ]}
                  />
                </label>
              </div>
            </div>

            {/* Step 1: Deliverables & Images */}
            <div className="ui-card-subtle stack" style={{ gap: 10 }}>
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <strong>1. 内容成稿与配图</strong>
                <div className="row" style={{ gap: 6 }}>
                  {selected.maskedBody && (
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm"
                      onClick={() => {
                        void navigator.clipboard.writeText(
                          `${selected.maskedHeadline ?? selected.title}\n\n${selected.maskedBody}`,
                        );
                        notify('标题与正文已复制到剪贴板', 'success');
                      }}
                    >
                      <ClipboardCopy size={12} /> 复制全文
                    </button>
                  )}
                  <button
                    type="button"
                    className={`ui-btn ui-btn-sm ${hasCopy ? 'ui-btn-ghost' : 'ui-btn-primary'}`}
                    disabled={busyAction || selected.status === 'suspended_evidence_revoked'}
                    onClick={() => void runGenerate(selected.id)}
                  >
                    <Sparkles size={13} /> {hasCopy ? '手动重新生成' : 'AI 生成成稿'}
                  </button>
                </div>
              </div>

              {selected.deliverablesJson && (
                <DeliverablesPreview
                  deliverables={selected.deliverablesJson}
                  selectedHeadline={revHeadline}
                  onSelectTitle={(t) => setRevHeadline(t)}
                />
              )}

              {selected.maskedBody && (
                <div
                  style={{ fontSize: 'var(--text-caption)', whiteSpace: 'pre-wrap', lineHeight: 1.6 }}
                  className="ui-card"
                >
                  <div style={{ fontWeight: 600, marginBottom: 6 }}>{selected.maskedHeadline}</div>
                  <div className="secondary">{selected.maskedBody}</div>
                </div>
              )}

              {selected.growthNotes && (
                <div className="studio-mini-alert">
                  <strong>投放与转化建议：</strong>
                  {selected.growthNotes}
                </div>
              )}

              <ExecutionTraceCard trace={selected.executionTraceJson} />
            </div>

            <CampaignImageStudio
              enterpriseId={enterprise.id}
              campaignId={selected.id}
              campaignTitle={selected.title}
              contentFormat={selected.contentFormat}
              defaultPrompt={selected.deliverablesJson?.visualPrompt}
              assets={(selected.assets ?? []).filter(
                (a) => a.kind !== 'video_final' && a.kind !== 'video_subtitle',
              )}
              brandProfile={productProfile}
              disabled={selected.status === 'suspended_evidence_revoked'}
              onChanged={loadAll}
            />

            {/* REQ-040: Video Studio handoff & auto-attached final MP4 / SRT deliverables */}
            {(() => {
              const videoAssets = (selected.assets ?? []).filter((a) => a.kind === 'video_final');
              const subtitleAssets = (selected.assets ?? []).filter((a) => a.kind === 'video_subtitle');
              const isShortVideo = selected.contentFormat === 'short_video';
              return (
                <div className="ui-card-subtle stack" style={{ gap: 10 }}>
                  <div className="row between wrap" style={{ gap: 8 }}>
                    <div className="stack" style={{ gap: 2 }}>
                      <strong style={{ fontSize: 13 }}>
                        推广短视频交付（归属「内容创作专家」）
                      </strong>
                      <span className="secondary" style={{ fontSize: 12 }}>
                        {isShortVideo
                          ? '该活动为短视频脚本，点击右侧按钮直接拉起内容创作专家拆镜、配音、精剪并导出成片。'
                          : '需要搭配推广短视频时，可随时交给内容创作专家制作，合成完成后成片与 SRT 自动挂载至此。'}
                      </span>
                    </div>
                    <Link
                      to={`/app/c/${enterprise.id}?videoCampaignId=${encodeURIComponent(selected.id)}&autoOpenVideo=1`}
                      className={`ui-btn ui-btn-sm ${isShortVideo ? 'ui-btn-primary' : ''}`}
                    >
                      交给内容创作专家制作视频
                    </Link>
                  </div>

                  {videoAssets.length > 0 && (
                    <div className="stack" style={{ gap: 8 }}>
                      {videoAssets.map((va) => {
                        const url = `/api/enterprises/${enterprise.id}/campaigns/${selected.id}/assets/${va.id}`;
                        return (
                          <div key={va.id} className="ui-card stack" style={{ gap: 8, padding: 10 }}>
                            <div className="row between wrap" style={{ gap: 8 }}>
                              <strong style={{ fontSize: 12.5 }}>{va.prompt || '推广短视频成片'}</strong>
                              <span className="secondary" style={{ fontSize: 11.5 }}>
                                {(va.sizeBytes / 1024 / 1024).toFixed(2)} MB · {va.aspectRatio}
                              </span>
                            </div>
                            <video
                              controls
                              playsInline
                              preload="metadata"
                              src={url}
                              style={{ width: '100%', maxHeight: 300, borderRadius: 8, background: '#0f172a' }}
                            />
                            <div className="row wrap" style={{ gap: 8 }}>
                              <a href={`${url}?download=1`} className="ui-btn ui-btn-sm">
                                下载 MP4
                              </a>
                              {subtitleAssets.map((sa) => (
                                <a
                                  key={sa.id}
                                  href={`/api/enterprises/${enterprise.id}/campaigns/${selected.id}/assets/${sa.id}?download=1`}
                                  className="ui-btn ui-btn-sm"
                                >
                                  下载 SRT 字幕
                                </a>
                              ))}
                              <Link
                                to={`/app/c/${enterprise.id}?videoCampaignId=${encodeURIComponent(selected.id)}`}
                                className="ui-btn ui-btn-sm ui-btn-ghost"
                              >
                                去内容创作专家继续剪辑
                              </Link>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Step 2: Edit & Independent Review (AI rewrite tucked into disclosure) */}
            <div className="ui-card-subtle stack" style={{ gap: 10 }}>
              <strong>2. 人工修订与独立审稿</strong>

              <div className="stack" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="doc-disclosure gp-disclosure-in-card"
                  aria-expanded={rewriteOpen}
                  onClick={() => setRewriteOpen((v) => !v)}
                >
                  <span className="doc-disclosure-left">
                    {rewriteOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    <Wand2 size={13} />
                    <span>快捷 AI 改写与技能覆盖（可选）</span>
                  </span>
                  <span className="muted" style={{ fontSize: 'var(--text-mini)', fontWeight: 400 }}>
                    {rewriteOpen ? '收起' : '展开'}
                  </span>
                </button>
                {rewriteOpen && (
                  <div className="stack" style={{ gap: 8 }}>
                    <div className="studio-style-chips">
                      {REWRITE_PRESETS.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className={`studio-pill-btn ${rewriteStyle === p.id ? 'active' : ''}`}
                          disabled={busyAction}
                          onClick={() => {
                            setRewriteStyle(p.id);
                            void handleRewrite(p.id, p.hint);
                          }}
                        >
                          <Wand2 size={11} style={{ marginRight: 3 }} />
                          {p.label}
                        </button>
                      ))}
                    </div>
                    <div className="row" style={{ gap: 6 }}>
                      <input
                        className="ui-input"
                        style={{ flex: '1 1 180px' }}
                        placeholder="或输入自定义改写指令（例如：开头加入开发者场景）"
                        value={rewriteInstruction}
                        onChange={(e) => setRewriteInstruction(e.target.value)}
                      />
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm"
                        disabled={busyAction || rewriteInstruction.trim().length < 2}
                        onClick={() => void handleRewrite('custom', rewriteInstruction.trim())}
                      >
                        AI 改写
                      </button>
                    </div>
                    <SkillOverridePicker
                      skills={roleSkills}
                      roleKeys={['role_a04']}
                      selectedKeys={rewriteSkillKeys}
                      onChange={setRewriteSkillKeys}
                    />
                  </div>
                )}
              </div>

              <input
                className="ui-input"
                value={revHeadline}
                onChange={(e) => setRevHeadline(e.target.value)}
                placeholder="成稿标题"
              />
              <textarea
                className="ui-textarea"
                rows={4}
                value={revBody}
                onChange={(e) => setRevBody(e.target.value)}
                placeholder="成稿正文"
              />
              <button
                type="button"
                className="ui-btn ui-btn-sm"
                disabled={busyAction}
                onClick={() => void submitRevision(selected.id)}
              >
                保存修订并送审
              </button>

              <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }} className="stack">
                {guardrails && (
                  <div
                    className="ui-card stack"
                    data-testid="publish-guardrail-card"
                    style={{
                      gap: 8,
                      padding: 10,
                      borderColor:
                        guardrails.blockingCount > 0
                          ? '#f5c2c7'
                          : guardrails.warningCount > 0
                            ? '#fde68a'
                            : '#bbf7d0',
                      background:
                        guardrails.blockingCount > 0
                          ? '#fef2f2'
                          : guardrails.warningCount > 0
                            ? '#fffbeb'
                            : '#f0fdf4',
                    }}
                  >
                    <div className="row between wrap" style={{ gap: 6 }}>
                      <div className="row" style={{ gap: 6, fontSize: 12.5 }}>
                        <ShieldAlert
                          size={14}
                          style={{
                            color:
                              guardrails.blockingCount > 0
                                ? '#dc2626'
                                : guardrails.warningCount > 0
                                  ? '#d97706'
                                  : '#16a34a',
                          }}
                        />
                        <strong>发布前红线体检（{guardrails.platformLabel}）</strong>
                      </div>
                      <span
                        className={`ui-badge ${
                          guardrails.blockingCount > 0
                            ? 'badge-danger'
                            : guardrails.warningCount > 0
                              ? 'badge-draft'
                              : 'badge-active'
                        }`}
                      >
                        {guardrails.blockingCount > 0
                          ? `${guardrails.blockingCount} 项阻断 · ${guardrails.warningCount} 项提醒`
                          : guardrails.warningCount > 0
                            ? `${guardrails.warningCount} 项优化提醒`
                            : '体检通过'}
                      </span>
                    </div>
                    {guardrails.issues.length > 0 && (
                      <div className="stack" style={{ gap: 5, fontSize: 12 }}>
                        {guardrails.issues.map((issue) => (
                          <div key={issue.id} style={{ lineHeight: 1.45 }}>
                            <strong
                              style={{ color: issue.severity === 'blocking' ? '#b91c1c' : '#b45309' }}
                            >
                              {issue.severity === 'blocking' ? '[阻断] ' : '[提醒] '}
                              {issue.title}
                            </strong>
                            <span className="secondary"> — {issue.detail}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {guardrails.suggestedUtmUrl && (
                      <div className="row wrap" style={{ gap: 8 }}>
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm"
                          onClick={() => {
                            void navigator.clipboard.writeText(guardrails.suggestedUtmUrl!);
                            notify('已复制标准 UTM 归因链接', 'success');
                          }}
                        >
                          <ClipboardCopy size={12} /> 复制标准 UTM 链接
                        </button>
                      </div>
                    )}
                    {guardrails.blockingCount > 0 && hasAnyPermission(enterprise, ['campaign:review']) && (
                      <AppCheckbox
                        size="sm"
                        checked={overrideGuardrails}
                        onChange={setOverrideGuardrails}
                        label="已知风险仍提交通过（将记录至企业审计日志）"
                        style={{ fontSize: 12, color: '#991b1b' }}
                      />
                    )}
                  </div>
                )}

                <div className="grid-2">
                  <label className="ui-label">
                    审核人（默认选独立审查员）
                    <AppSelect
                      value={reviewerActorId}
                      onChange={setReviewerActorId}
                      options={[
                        { value: '', label: '自动选择在任主责' },
                        ...snapshot.actors
                          .filter((a) => a.active)
                          .map((a) => ({
                            value: a.id,
                            label: `${a.displayName} (${a.kind === 'ai_agent' ? 'AI' : '人工'})`,
                          })),
                      ]}
                    />
                  </label>
                  <label className="ui-label">
                    审稿意见
                    <input
                      className="ui-input"
                      value={reviewRationale}
                      onChange={(e) => setReviewRationale(e.target.value)}
                      placeholder="填写审核意见…"
                    />
                  </label>
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-primary"
                    disabled={busyAction}
                    onClick={() => void submitReview(selected.id, 'approved')}
                  >
                    <CheckCircle2 size={13} /> 审核通过
                  </button>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-danger"
                    disabled={busyAction}
                    onClick={() => void submitReview(selected.id, 'rejected')}
                  >
                    打回修订
                  </button>
                </div>
                {selected.verdicts.length > 0 && (
                  <div className="stack" style={{ gap: 4, fontSize: 'var(--text-mini)' }}>
                    {selected.verdicts.map((v) => (
                      <div key={v.id} className="row" style={{ justifyContent: 'space-between' }}>
                        <span>
                          Rev {v.revisionNo} · <strong>{v.decision}</strong> · {v.rationale}
                        </span>
                        <span className="muted">
                          {actorsById.get(v.reviewerActorId)?.displayName ?? '-'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Step 3: Channel Publish & Account Linkage */}
            <div className="ui-card-subtle stack" style={{ gap: 10 }}>
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <strong>3. 渠道发布与导流</strong>
                {selected.status === 'approved' && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-primary"
                    disabled={busyAction}
                    onClick={() => void runPublish(selected.id)}
                  >
                    <Rocket size={13} />{' '}
                    {selected.adapterMode === 'public_landing' ? '一键发布落地页' : '生成外发包'}
                  </button>
                )}
              </div>

              {/* Linked creator channel account banner */}
              {selectedPlatformKey && canViewChannels && (
                <div className="gp-channel-link-bar">
                  <div className="gp-channel-link-info">
                    <PlatformLogo platform={selectedPlatformKey} size={24} />
                    <div style={{ minWidth: 0 }}>
                      <div className="gp-channel-link-title">
                        {matchingChannelAccounts.length > 0
                          ? `已接入 ${matchingChannelAccounts.length} 个${PLATFORM_CONFIG_MAP[selectedPlatformKey].label}账号`
                          : `尚未接入${PLATFORM_CONFIG_MAP[selectedPlatformKey].label}创作者账号`}
                      </div>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {matchingChannelAccounts.length > 0
                          ? matchingChannelAccounts
                              .map((a) => a.accountHandle || a.displayName)
                              .join(' · ')
                          : '接入后可通过 CSV 或浏览器插件自动同步发布后的真实数据。'}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm"
                    onClick={() => {
                      setSelectedId(null);
                      onOpenChannelsTab();
                    }}
                  >
                    <Share2 size={12} />{' '}
                    {matchingChannelAccounts.length > 0 ? '去同步数据' : '去接入账号'}
                    <ArrowRight size={12} />
                  </button>
                </div>
              )}

              {selected.publishedUrl && (
                <div className="row" style={{ gap: 8, flexWrap: 'wrap', fontSize: 'var(--text-caption)' }}>
                  <a
                    href={selected.publishedUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="ui-btn ui-btn-sm ui-btn-primary"
                  >
                    <ExternalLink size={13} /> 新窗口打开落地页
                  </a>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm"
                    onClick={() => {
                      const fullUrl = selected.publishedUrl!.startsWith('http')
                        ? selected.publishedUrl!
                        : `${window.location.origin}${selected.publishedUrl}`;
                      void navigator.clipboard.writeText(fullUrl);
                      notify('推广链接已复制', 'success');
                    }}
                  >
                    <ClipboardCopy size={12} /> 复制链接
                  </button>
                  <span className="muted mono" style={{ wordBreak: 'break-all' }}>
                    {selected.publishedUrl}
                  </span>
                </div>
              )}

              {selected.adapterMode === 'manual_export' && selected.actions[0] && (
                <div className="stack" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm"
                    onClick={() => {
                      const payload = `${selected.maskedHeadline ?? selected.title}\n\n${selected.maskedBody ?? selected.brief}${
                        selected.deliverablesJson?.hashtags?.length
                          ? `\n\n${selected.deliverablesJson.hashtags.map((t) => `#${t}`).join(' ')}`
                          : ''
                      }`;
                      void navigator.clipboard.writeText(payload);
                      notify('发布正文与标签已复制，去平台粘贴即可', 'success');
                    }}
                  >
                    <ClipboardCopy size={13} /> 复制可直接发布的正文 + 标签
                  </button>
                  {selected.status === 'exported' && (
                    <div className="stack" style={{ gap: 6 }}>
                      <input
                        className="ui-input"
                        placeholder="发完后回填帖子链接 (https://...)"
                        value={backfillUrl}
                        onChange={(e) => setBackfillUrl(e.target.value)}
                      />
                      <div className="grid-2">
                        <input
                          className="ui-input"
                          placeholder="外部帖子 ID（可选）"
                          value={backfillPostId}
                          onChange={(e) => setBackfillPostId(e.target.value)}
                        />
                        <input
                          className="ui-input"
                          type="number"
                          min={0}
                          value={backfillSpend}
                          onChange={(e) => setBackfillSpend(Number(e.target.value))}
                          placeholder="实际投放费用"
                        />
                      </div>
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm ui-btn-primary"
                        disabled={busyAction}
                        onClick={() => void submitBackfill(selected.id)}
                      >
                        确认回填链接
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Step 4: Manual metrics backfill (collapsed by default; prefer Channels sync) */}
            <div className="ui-card-subtle stack" style={{ gap: 8 }}>
              <button
                type="button"
                className="doc-disclosure gp-disclosure-in-card"
                aria-expanded={metricsOpen}
                onClick={() => setMetricsOpen((v) => !v)}
              >
                <span className="doc-disclosure-left">
                  {metricsOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  <span>4. 手工效果数据回填（同步至「效果与成本」）</span>
                </span>
                <span className="muted" style={{ fontSize: 'var(--text-mini)', fontWeight: 400 }}>
                  {metricsOpen ? '收起' : '展开'}
                </span>
              </button>
              {metricsOpen && (
                <div className="stack" style={{ gap: 10 }}>
                  <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                    若已在「渠道账号」绑定账号，建议优先通过 CSV 或 Chrome 同步助手插件批量同步作品数据。
                  </p>
                  <div className="studio-metrics-grid">
                    <label className="ui-label">
                      曝光 / 播放
                      <input
                        className="ui-input"
                        type="number"
                        min={0}
                        value={metricViews}
                        onChange={(e) => setMetricViews(Number(e.target.value))}
                      />
                    </label>
                    <label className="ui-label">
                      点赞
                      <input
                        className="ui-input"
                        type="number"
                        min={0}
                        value={metricLikes}
                        onChange={(e) => setMetricLikes(Number(e.target.value))}
                      />
                    </label>
                    <label className="ui-label">
                      收藏
                      <input
                        className="ui-input"
                        type="number"
                        min={0}
                        value={metricBookmarks}
                        onChange={(e) => setMetricBookmarks(Number(e.target.value))}
                      />
                    </label>
                    <label className="ui-label">
                      评论
                      <input
                        className="ui-input"
                        type="number"
                        min={0}
                        value={metricComments}
                        onChange={(e) => setMetricComments(Number(e.target.value))}
                      />
                    </label>
                    <label className="ui-label">
                      转发
                      <input
                        className="ui-input"
                        type="number"
                        min={0}
                        value={metricShares}
                        onChange={(e) => setMetricShares(Number(e.target.value))}
                      />
                    </label>
                    <label className="ui-label">
                      外链点击
                      <input
                        className="ui-input"
                        type="number"
                        min={0}
                        value={metricClicks}
                        onChange={(e) => setMetricClicks(Number(e.target.value))}
                      />
                    </label>
                  </div>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-primary"
                    disabled={busyAction}
                    onClick={() => void saveMetrics(selected.id)}
                  >
                    保存效果数据
                  </button>
                </div>
              )}
            </div>

            {/* Advanced collapsible: A03 Ledger entry */}
            {selected.actions[0] && (
              <div className="ui-card-subtle stack" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="doc-disclosure gp-disclosure-in-card"
                  aria-expanded={ledgerFormOpen}
                  onClick={() => setLedgerFormOpen((v) => !v)}
                >
                  <span className="doc-disclosure-left">
                    {ledgerFormOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    <BookOpenCheck size={13} />
                    <span>高级：财务核算入账（A03 独立账本）</span>
                  </span>
                  <span className="muted" style={{ fontSize: 'var(--text-mini)', fontWeight: 400 }}>
                    {ledgerFormOpen ? '收起' : '展开'}
                  </span>
                </button>
                {ledgerFormOpen && (
                  <div className="stack" style={{ gap: 8 }}>
                    <div className="grid-2">
                      <input
                        className="ui-input"
                        type="number"
                        min={0}
                        value={ledgerSpend}
                        onChange={(e) => setLedgerSpend(Number(e.target.value))}
                        placeholder="消耗单位"
                      />
                      <input
                        className="ui-input"
                        value={ledgerNote}
                        onChange={(e) => setLedgerNote(e.target.value)}
                        placeholder="核算凭据说明"
                      />
                    </div>
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm"
                      disabled={busyAction}
                      onClick={() => void postLedger(selected.actions[0]!.id)}
                    >
                      <BookOpenCheck size={13} /> 登记原始分录并结算预算
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </DetailDrawer>

      {/* AI Ideas Generator Modal */}
      <IdeasGeneratorModal
        open={ideasOpen}
        enterpriseId={enterprise.id}
        onClose={() => setIdeasOpen(false)}
        onPickIdea={(idea) => openCreateDialog(idea)}
      />

      <ConfirmDialog
        open={Boolean(deleteConfirmTarget)}
        title={`归档或删除活动「${deleteConfirmTarget?.title ?? ''}」`}
        description="未发布且无账本/计费记录的草稿将直接彻底删除并清理关联素材；已发布、已导出或存在账本/模型计费记录的活动将自动转为安全归档以保留财务与审计记录（随时可勾选「显示已归档」查看与恢复）。"
        confirmLabel="确认执行"
        danger
        onClose={() => setDeleteConfirmTarget(null)}
        onConfirm={confirmDeleteOrArchiveCampaign}
      />

      {/* Create Campaign Modal */}
      {createOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setCreateOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="新建推广内容"
        >
          <form
            className="modal-panel is-structured"
            style={{ width: 'min(48rem, calc(100vw - 2rem))' }}
            onSubmit={handleCreate}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h2 style={{ margin: 0, fontSize: 'var(--text-title)' }}>新建推广内容</h2>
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
              {createError && <div className="alert-box alert-error">{createError}</div>}

              <div className="stack" style={{ gap: 8 }}>
                <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 600 }}>
                  选择内容格式
                </span>
                <div className="studio-format-grid">
                  {FORMAT_CATALOG.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`studio-format-chip ${contentFormat === item.id ? 'active' : ''}`}
                      onClick={() => selectFormatChip(item.id)}
                    >
                      <strong style={{ fontSize: 'var(--text-caption)' }}>{item.label}</strong>
                      <span className="muted" style={{ fontSize: 'var(--text-mini)', lineHeight: 1.4 }}>
                        {item.description}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <label className="ui-label">
                推广标题 / 选题
                <input
                  className="ui-input"
                  required
                  placeholder="例如：告别多窗口切换，我把群聊和 AI 搬进了 AIRumo"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>

              <div className="grid-2">
                <label className="ui-label">
                  目标人群
                  <input
                    className="ui-input"
                    required
                    placeholder="例如：每天使用多家 AI 工具的独立开发者"
                    value={targetAudience}
                    onChange={(e) => setTargetAudience(e.target.value)}
                  />
                </label>
                <label className="ui-label">
                  导流目标官网链接（可选）
                  <input
                    className="ui-input mono"
                    placeholder="https://airumo.cn/zh/"
                    value={destinationUrl}
                    onChange={(e) => setDestinationUrl(e.target.value)}
                  />
                </label>
              </div>

              <label className="ui-label">
                核心诉求与写作简报
                <textarea
                  className="ui-textarea"
                  rows={4}
                  required
                  placeholder="希望突出哪些痛点、使用场景或转化目标？"
                  value={brief}
                  onChange={(e) => setBrief(e.target.value)}
                />
              </label>

              {evidences.length > 0 && (
                <div className="stack" style={{ gap: 6 }}>
                  <span className="muted" style={{ fontSize: 'var(--text-caption)', fontWeight: 600 }}>
                    引用真实产品依据（防止 AI 瞎编）
                  </span>
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    {evidences.map((ev) => {
                      const checked = citedEvidenceIds.includes(ev.id);
                      return (
                        <label key={ev.id} className="filter-pill" style={{ cursor: 'pointer' }}>
                          <AppCheckbox
                            size="sm"
                            checked={checked}
                            onChange={() =>
                              setCitedEvidenceIds((prev) =>
                                checked ? prev.filter((id) => id !== ev.id) : [...prev, ev.id],
                              )
                            }
                          />
                          {ev.code} · {ev.title}
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              <details className="ui-card-subtle">
                <summary
                  style={{ cursor: 'pointer', fontSize: 'var(--text-caption)', color: 'var(--fg-secondary)' }}
                >
                  高级选项（所属项目 / 链接标识 / 预算）
                </summary>
                <div className="grid-2" style={{ marginTop: 12 }}>
                  <label className="ui-label">
                    所属项目
                    <AppSelect
                      value={projectCode}
                      onChange={setProjectCode}
                      options={snapshot.projects.map((p) => ({
                        value: p.code,
                        label: `${p.name} (${p.code})`,
                      }))}
                    />
                  </label>
                  <label className="ui-label">
                    活动链接标识 (slug)
                    <input
                      className="ui-input mono"
                      required
                      value={slug}
                      onChange={(e) => setSlug(e.target.value)}
                    />
                  </label>
                  <label className="ui-label">
                    发布方式
                    <AppSelect
                      value={adapterMode}
                      onChange={(v) => setAdapterMode(v as ChannelAdapterMode)}
                      options={[
                        { value: 'public_landing', label: '公开落地页' },
                        { value: 'manual_export', label: '复制外发回填' },
                        { value: 'simulated', label: '模拟演练' },
                      ]}
                    />
                  </label>
                  <label className="ui-label">
                    预算单位
                    <input
                      className="ui-input"
                      type="number"
                      min={1}
                      value={budgetUnits}
                      onChange={(e) => setBudgetUnits(Number(e.target.value))}
                    />
                  </label>
                </div>
              </details>

              <div className="grid-2">
                <label className="ui-label">
                  执行跟进人（可选）
                  <AppSelect
                    value={createAssigneeId}
                    onChange={setCreateAssigneeId}
                    options={[
                      { value: '', label: '未指派（创建人兜底）' },
                      ...assigneeOptions.map((m) => ({
                        value: m.userId,
                        label: m.displayName,
                      })),
                    ]}
                  />
                </label>
                <label className="ui-label">
                  独立审校人（可选）
                  <AppSelect
                    value={createReviewerId}
                    onChange={setCreateReviewerId}
                    options={[
                      { value: '', label: '未指定' },
                      ...reviewerOptions.map((m) => ({
                        value: m.userId,
                        label: m.displayName,
                      })),
                    ]}
                  />
                </label>
              </div>

              <SkillOverridePicker
                skills={roleSkills}
                roleKeys={['role_a07', 'role_a04', 'role_a05']}
                selectedKeys={createSkillKeys}
                onChange={setCreateSkillKeys}
              />
            </div>

            <div className="modal-footer">
              <button type="button" className="ui-btn ui-btn-sm" onClick={() => setCreateOpen(false)}>
                取消
              </button>
              <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary" disabled={busyAction}>
                {busyAction ? '创建中…' : '创建并进入创作'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
