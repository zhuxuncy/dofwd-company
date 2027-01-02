import type {
  OperatingGoalSummary,
  OperatingNodeRecord,
  OperatingStaffWorkforceProfile,
} from '../../../api/client';

export interface HqRoleMeta {
  roleKey: string;
  code: string;
  name: string;
  shortName: string;
  title: string;
  accentVar: string;
}

export const HQ_ROLE_META: Record<string, HqRoleMeta> = {
  coordinator: {
    roleKey: 'coordinator',
    code: '总控',
    name: '总控助手',
    shortName: '总控',
    title: '编排与派单',
    accentVar: 'var(--brand-primary)',
  },
  role_a01: {
    roleKey: 'role_a01',
    code: 'A01',
    name: 'A01 总经理',
    shortName: '总经理',
    title: '统筹与经营汇报',
    accentVar: '#2563eb',
  },
  role_a02: {
    roleKey: 'role_a02',
    code: 'A02',
    name: 'A02 战略研究',
    shortName: '战略研究',
    title: '痛点与市场调研',
    accentVar: '#0891b2',
  },
  role_a03: {
    roleKey: 'role_a03',
    code: 'A03',
    name: 'A03 财务分析',
    shortName: '财务分析',
    title: '预算与投入核算',
    accentVar: '#0d9488',
  },
  role_a04: {
    roleKey: 'role_a04',
    code: 'A04',
    name: 'A04 创意内容',
    shortName: '创意内容',
    title: '图文与视觉创作',
    accentVar: '#ea580c',
  },
  role_a05: {
    roleKey: 'role_a05',
    code: 'A05',
    name: 'A05 增长渠道',
    shortName: '增长渠道',
    title: '数据复盘与分发',
    accentVar: '#16a34a',
  },
  role_a06: {
    roleKey: 'role_a06',
    code: 'A06',
    name: 'A06 商务拓展',
    shortName: '商务拓展',
    title: '合作线索与交接',
    accentVar: '#ca8a04',
  },
  role_a07: {
    roleKey: 'role_a07',
    code: 'A07',
    name: 'A07 产品营销',
    shortName: '产品营销',
    title: '产品体验核验',
    accentVar: '#0284c7',
  },
  role_a08: {
    roleKey: 'role_a08',
    code: 'A08',
    name: 'A08 客户成功',
    shortName: '客户成功',
    title: '反馈与问题跟进',
    accentVar: '#dc2626',
  },
  role_a09: {
    roleKey: 'role_a09',
    code: 'A09',
    name: 'A09 独立审查',
    shortName: '独立审查',
    title: '红线质检与仲裁',
    accentVar: '#d97706',
  },
};

export type HqDeskVisualState =
  | 'awaiting_human'
  | 'escalated'
  | 'failed'
  | 'reviewing'
  | 'running'
  | 'watching'
  | 'pending'
  | 'completed'
  | 'standby';

export interface HqProficiencyBadge {
  label: string;
  qaText: string;
  isSenior: boolean;
}

export function computeFactualProficiency(
  profile: OperatingStaffWorkforceProfile | null,
): HqProficiencyBadge {
  if (!profile) {
    return { label: '新上岗', qaText: '暂无样本', isSenior: false };
  }
  const done = profile.completedNodes;
  const qaScore = profile.avgQaScore;
  const qaText = qaScore === null ? '暂无样本' : `均分 ${qaScore}`;
  if (done >= 5 && qaScore !== null && qaScore >= 85) {
    return { label: '资深骨干', qaText, isSenior: true };
  }
  if (done >= 1) {
    return { label: `已完 ${done} 项`, qaText, isSenior: false };
  }
  return { label: '待首单', qaText, isSenior: false };
}

export const DEFAULT_INSPECTOR_RATIO = 50;

export function clampInspectorRatio(desiredRatio: number): number {
  if (!Number.isFinite(desiredRatio)) {
    return DEFAULT_INSPECTOR_RATIO;
  }
  return Math.round(Math.max(30, Math.min(62, desiredRatio)) * 10) / 10;
}

export function computeOperatingBadgeCount(input: {
  awaitingHumanNodes: number;
  pendingPublishCampaigns: number;
  pendingGovernanceDecisions?: number;
  openConflicts?: number;
  unverifiedReceipts?: number;
}): number {
  const safe = (n?: number) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
  // Strict 1:1 reconciliation with actionable items rendered inside「AI 公司」— never leaks invisible legacy chat gates.
  return (
    safe(input.awaitingHumanNodes) +
    safe(input.pendingPublishCampaigns) +
    safe(input.pendingGovernanceDecisions) +
    safe(input.openConflicts) +
    safe(input.unverifiedReceipts)
  );
}

export function buildGateDecisionPayload(
  action: 'approve' | 'skip',
  note: string,
): { action: 'approve' | 'skip'; note: string; autoAdvance: true } {
  return {
    action,
    note,
    // Keep auto-pilot moving immediately after boss approval/skip unless another gate blocks it.
    autoAdvance: true,
  };
}

export interface PlaybookPreset {
  key: string;
  title: string;
  badge: string;
  summary: string;
  objective: string;
  budgetCapRmb: number;
  principles: string[];
}

export const STARTER_PLAYBOOKS: PlaybookPreset[] = [
  {
    key: 'xhs_growth',
    title: '小红书持续获客',
    badge: '最受欢迎',
    summary: '调研职场痛点 → 核验产品 → 产出图文 → 复盘迭代',
    objective:
      '面向高频使用多个 AI 工具的职场人，在小红书持续产出真实痛点场景图文笔记，根据曝光与互动数据自动复盘优化下一轮选题。',
    budgetCapRmb: 60,
    principles: [
      '优先写职场真实踩坑和前后对比，不写干巴巴的功能清单',
      '所有产品功能描述须基于真实体验，严禁虚构数据或夸大承诺',
    ],
  },
  {
    key: 'launch_sprint',
    title: '新品上市冲刺',
    badge: '节奏紧凑',
    summary: '聚焦卖点验证、多篇预热内容排期与发布闸门把关',
    objective:
      '围绕本次核心新功能完成用户痛点验证、差异化定位和首批上线宣传内容制作，发布前统一经由我审批放行并跟踪首批反馈。',
    budgetCapRmb: 120,
    principles: ['正式发布前必须经老板确认批准', '聚焦一个最清晰的核心使用场景'],
  },
  {
    key: 'research_cold_start',
    title: '痛点调研与冷启动',
    badge: '低成本试跑',
    summary: '先摸清受众真痛点与竞品表达，再出首篇试点内容',
    objective:
      '先针对目标客群在公开渠道开展痛点与表达调研，并实操核验产品对应能力，整理清晰结论报告后再制定首批内容试水方案。',
    budgetCapRmb: 30,
    principles: ['先用真实证据说话，不凭空拍脑袋定选题'],
  },
];

export interface OperatingCampaignDigest {
  id: string;
  title: string;
  channel: string;
  status: string;
  publishedUrl: string | null;
  archivedAt?: string | null;
  updatedAt?: string;
  assetCount?: number;
}

/**
 * Enforces Jeff's strict "approved !== published" boundary:
 * a non-archived campaign without a real publishedUrl is still pending human publish & backfill.
 */
export function isCampaignPendingPublish(
  campaign: Pick<OperatingCampaignDigest, 'status' | 'publishedUrl' | 'archivedAt'>,
): boolean {
  if (campaign.archivedAt) return false;
  if (campaign.publishedUrl && campaign.publishedUrl.trim().length > 0) return false;
  return (
    campaign.status === 'draft' ||
    campaign.status === 'in_review' ||
    campaign.status === 'approved' ||
    campaign.status === 'exported'
  );
}

export function extractCampaignIdsFromNodes(nodes: OperatingNodeRecord[]): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    for (const ref of node.artifactRefsJson ?? []) {
      const kind = typeof ref.kind === 'string' ? ref.kind : '';
      const id =
        typeof ref.campaignId === 'string'
          ? ref.campaignId
          : kind === 'campaign' && typeof ref.id === 'string'
            ? ref.id
            : null;
      if (id && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
  }
  return ids;
}

export function pickPriorityCampaign<T extends OperatingCampaignDigest>(
  campaigns: T[],
  preferredIds: string[] = [],
): T | null {
  const nonArchived = campaigns.filter((c) => !c.archivedAt);
  if (nonArchived.length === 0) return null;
  const prefSet = new Set(preferredIds);
  const rank = (c: T): number => {
    const inGoal = prefSet.has(c.id) ? 10 : 0;
    const pendingPub = isCampaignPendingPublish(c) ? 5 : 0;
    const hasAssets = (c.assetCount ?? 0) > 0 ? 2 : 0;
    return inGoal + pendingPub + hasAssets;
  };
  return (
    [...nonArchived].sort((a, b) => {
      const diff = rank(b) - rank(a);
      if (diff !== 0) return diff;
      return (Date.parse(b.updatedAt ?? '') || 0) - (Date.parse(a.updatedAt ?? '') || 0);
    })[0] ?? null
  );
}

export interface GoalStatusIndicator {
  tone: 'warning' | 'primary' | 'success' | 'muted';
  shortLabel: string;
}

export function computeGoalStatusIndicator(
  goal: OperatingGoalSummary,
  pendingPublishCount = 0,
): GoalStatusIndicator {
  if (goal.status === 'paused') {
    return { tone: 'muted', shortLabel: '已暂停' };
  }
  if (goal.status === 'archived' || goal.status === 'completed') {
    return { tone: 'muted', shortLabel: goal.status === 'completed' ? '已完成' : '已归档' };
  }
  if (goal.nodeCounts.awaitingHuman > 0 || goal.nextActionState === 'awaiting_human') {
    return { tone: 'warning', shortLabel: '待你拍板' };
  }
  if (pendingPublishCount > 0) {
    return { tone: 'warning', shortLabel: '待发回填链接' };
  }
  if (goal.nextActionState === 'running') {
    return { tone: 'primary', shortLabel: 'AI 推进中' };
  }
  const hasWatching = goal.activeCycles.some((c) => c.watchingNodes > 0 || c.phase === 'observing');
  if (hasWatching) {
    return { tone: 'success', shortLabel: '数据观察中' };
  }
  return { tone: 'muted', shortLabel: '待命' };
}

export type BossGuidanceTone =
  | 'issue'
  | 'decision'
  | 'review'
  | 'running'
  | 'watching'
  | 'empty';

export interface BossGuidanceBanner {
  tone: BossGuidanceTone;
  tag: string;
  headline: string;
  detail: string;
  actionKind:
    | 'focus_gate'
    | 'focus_campaign'
    | 'sync_channels'
    | 'start_cycle'
    | 'new_goal'
    | null;
  actionLabel: string | null;
}

export function buildBossGuidanceBanner(input: {
  hasGoal: boolean;
  goalPaused?: boolean;
  hasCycle?: boolean;
  blockingIssueCount: number;
  awaitingNode: Pick<OperatingNodeRecord, 'id' | 'title' | 'qaStatus'> | null;
  pendingGovernanceCount: number;
  pendingPublishCampaign: Pick<OperatingCampaignDigest, 'id' | 'title' | 'status'> | null;
  staleChannelAccountsCount: number;
  runningNodeTitle: string | null;
  watchingNodeCount: number;
}): BossGuidanceBanner {
  if (!input.hasGoal) {
    return {
      tone: 'empty',
      tag: '准备开局',
      headline: '还没有正在运转的经营事项',
      detail: '用一句话下达目标，或选一个现成剧本，AI 团队会自动完成调研、核验、创作与复盘。',
      actionKind: 'new_goal',
      actionLabel: '下达首个事项',
    };
  }
  if (input.blockingIssueCount > 0) {
    return {
      tone: 'issue',
      tag: '异常阻断',
      headline: `有 ${input.blockingIssueCount} 项风险/冲突需要核验`,
      detail: '请先处理上方阻断项或核对外部渠道停止回执，确保经营边界安全。',
      actionKind: null,
      actionLabel: null,
    };
  }
  if (input.awaitingNode) {
    const escalated = input.awaitingNode.qaStatus === 'escalated';
    return {
      tone: 'decision',
      tag: escalated ? 'A09 升级待仲裁' : '需要你拍板',
      headline: input.awaitingNode.title,
      detail: escalated
        ? '独立审查发现需老板裁定的问题，请在下方直接放行、提意见微调或重发审查。'
        : 'AI 已完成前置工作并在卡点停下等你确认，批准后会自动推进下一步。',
      actionKind: 'focus_gate',
      actionLabel: '在右侧查看完整依据',
    };
  }
  if (input.pendingGovernanceCount > 0) {
    return {
      tone: 'decision',
      tag: '治理审批',
      headline: `有 ${input.pendingGovernanceCount} 条治理决策待放行`,
      detail: '命中公司治理章程红线，请在上方告警条直接批准或驳回。',
      actionKind: null,
      actionLabel: null,
    };
  }
  if (input.pendingPublishCampaign) {
    return {
      tone: 'review',
      tag: '等待你发布并回填链接',
      headline: `《${input.pendingPublishCampaign.title}》已就绪，尚未发布`,
      detail:
        '审核通过不等于已发布。请在右侧预览图文并一键复制正文，发到渠道后粘贴真实链接，系统将自动开启真实曝光追踪。',
      actionKind: 'focus_campaign',
      actionLabel: '去右侧看图并回填链接',
    };
  }
  if (input.staleChannelAccountsCount > 0) {
    return {
      tone: 'issue',
      tag: '数据待核实',
      headline: `${input.staleChannelAccountsCount} 个渠道账号数据已滞后`,
      detail: '当前渠道快照已过期，系统拒绝基于过时样本下结论，建议先同步一次最新真实数据。',
      actionKind: 'sync_channels',
      actionLabel: '同步最新真实数据',
    };
  }
  if (input.runningNodeTitle) {
    return {
      tone: 'running',
      tag: 'AI 推进中',
      headline: `正在执行：${input.runningNodeTitle}`,
      detail: '你可以继续做别的事，或在底部随时提问（只读旁路绝不打断正在运行的 AI）。',
      actionKind: null,
      actionLabel: null,
    };
  }
  if (input.watchingNodeCount > 0) {
    return {
      tone: 'watching',
      tag: '数据观察中',
      headline: '已进入发布后真实效果观察期',
      detail: 'A05 增长渠道会按观察窗持续跟踪真实曝光与互动，到位后自动汇总下轮建议。',
      actionKind: null,
      actionLabel: null,
    };
  }
  if (input.goalPaused) {
    return {
      tone: 'watching',
      tag: '已暂停',
      headline: '当前事项已手动暂停',
      detail: '恢复运转后系统会自动从第一个未完成步骤继续推进。',
      actionKind: null,
      actionLabel: null,
    };
  }
  if (!input.hasCycle) {
    return {
      tone: 'empty',
      tag: '待启动',
      headline: '目标已建立，等待启动首轮执行',
      detail: '点击下方按钮发号施令，总控会自动拆解调研、核验、创作与复盘步骤。',
      actionKind: 'start_cycle',
      actionLabel: '启动首轮执行',
    };
  }
  return {
    tone: 'watching',
    tag: '运行平稳',
    headline: '当前全部待办已清空',
    detail: '可在底部随时向幕僚长提问、调整打法，或开启下一批滚动创作。',
    actionKind: null,
    actionLabel: null,
  };
}

export type OperatingArtifactTab = 'campaign' | 'video' | 'node' | 'docs' | 'metrics' | 'backlog';

export function pickDefaultArtifactTab(input: {
  hasPendingPublishCampaign: boolean;
  hasAnyCampaign: boolean;
  hasAwaitingNode: boolean;
  hasStaleChannelAlert: boolean;
  hasVideoProject?: boolean;
}): OperatingArtifactTab {
  if (input.hasPendingPublishCampaign) return 'campaign';
  if (input.hasAwaitingNode) return 'node';
  if (input.hasAnyCampaign) return 'campaign';
  if (input.hasVideoProject) return 'video';
  if (input.hasStaleChannelAlert) return 'metrics';
  return 'node';
}

/* --- REQ-081: Short-Video Workbench helpers & honest 5-step progress --- */

export interface VideoProjectLike {
  id: string;
  title: string;
  campaignId: string | null;
  updatedAt?: string;
  shotCount?: number;
  fileCount?: number;
  outputWorkspaceItemId?: string | null;
  plan?: { shots: Array<{ id: string; slot: string }> };
  files?: Array<{ slot: string; mimeType: string; dialogue?: unknown }>;
  timeline?: { clips: unknown[] } | null;
  audioSettings?: { subtitles?: { enabled: boolean } } | null;
  speechUsage?: { synthesisCharacters: number };
  activeRenderJob?: { status: string; outputWorkspaceItemId?: string | null } | null;
}

export function extractVideoProjectIdsFromNodes(nodes: OperatingNodeRecord[]): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    for (const ref of node.artifactRefsJson ?? []) {
      const kind = typeof ref.kind === 'string' ? ref.kind : '';
      const id =
        typeof ref.videoProjectId === 'string'
          ? ref.videoProjectId
          : kind === 'video_project' && typeof ref.id === 'string'
            ? ref.id
            : null;
      if (id && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
  }
  return ids;
}

export function pickPriorityVideoProject<T extends Pick<VideoProjectLike, 'id' | 'campaignId' | 'updatedAt'>>(
  projects: T[],
  preferredProjectIds: string[] = [],
  linkedCampaignIds: string[] = [],
): T | null {
  if (projects.length === 0) return null;
  const prefIds = new Set(preferredProjectIds);
  const campIds = new Set(linkedCampaignIds);
  const rank = (p: T): number => {
    const direct = prefIds.has(p.id) ? 10 : 0;
    const byCamp = p.campaignId && campIds.has(p.campaignId) ? 5 : 0;
    return direct + byCamp;
  };
  return (
    [...projects].sort((a, b) => {
      const diff = rank(b) - rank(a);
      if (diff !== 0) return diff;
      return (Date.parse(b.updatedAt ?? '') || 0) - (Date.parse(a.updatedAt ?? '') || 0);
    })[0] ?? null
  );
}

export interface VideoStageStep {
  key: 'storyboard' | 'shots' | 'voice' | 'timeline' | 'render';
  label: string;
  state: 'done' | 'active' | 'pending';
}

export interface VideoStageProgress {
  steps: VideoStageStep[];
  mp4Ready: boolean;
  honestStatusLabel: string;
}

/**
 * Computes an honest 5-step short-video progress bar modeled after dofwd-assistant:
 * never treats static storyboards or draft timelines as exported MP4 output.
 */
export function computeVideoStageProgress(project: VideoProjectLike): VideoStageProgress {
  const shotTotal = project.plan?.shots?.length ?? project.shotCount ?? 0;

  let visualShotCount = 0;
  let hasVoice = false;
  if (Array.isArray(project.files)) {
    const visualSlots = new Set<string>();
    for (const f of project.files) {
      const isDialogue =
        Boolean(f.dialogue) ||
        f.slot.startsWith('dialogue') ||
        f.slot.startsWith('voice') ||
        f.mimeType.startsWith('audio/');
      if (isDialogue) {
        if (f.slot !== 'music' && !f.slot.startsWith('bgm')) {
          hasVoice = true;
        }
      } else if (f.mimeType.startsWith('image/') || f.mimeType.startsWith('video/')) {
        visualSlots.add(f.slot);
      }
    }
    visualShotCount = visualSlots.size;
  } else if ((project.fileCount ?? 0) > 0) {
    visualShotCount = Math.min(shotTotal || project.fileCount!, project.fileCount!);
  }

  if ((project.speechUsage?.synthesisCharacters ?? 0) > 0) {
    hasVoice = true;
  }

  const hasTimeline =
    (project.timeline?.clips?.length ?? 0) > 0 ||
    Boolean(project.audioSettings?.subtitles?.enabled);

  const renderStatus = project.activeRenderJob?.status ?? null;
  const mp4Ready = Boolean(
    project.outputWorkspaceItemId ||
      project.activeRenderJob?.outputWorkspaceItemId ||
      renderStatus === 'completed',
  );
  const isRendering =
    !mp4Ready &&
    (renderStatus === 'queued' || renderStatus === 'running' || renderStatus === 'confirming');

  const steps: VideoStageStep[] = [
    {
      key: 'storyboard',
      label: shotTotal > 0 ? `分镜 (${shotTotal})` : '分镜',
      state: shotTotal > 0 ? 'done' : 'pending',
    },
    {
      key: 'shots',
      label: shotTotal > 0 ? `画面 ${Math.min(visualShotCount, shotTotal)}/${shotTotal}` : '画面',
      state:
        shotTotal > 0 && visualShotCount >= shotTotal
          ? 'done'
          : visualShotCount > 0
            ? 'active'
            : 'pending',
    },
    {
      key: 'voice',
      label: '配音',
      state: hasVoice ? 'done' : 'pending',
    },
    {
      key: 'timeline',
      label: '剪辑与字幕',
      state: hasTimeline ? 'done' : 'pending',
    },
    {
      key: 'render',
      label: mp4Ready ? '已导出 MP4' : isRendering ? '渲染中…' : '成片导出',
      state: mp4Ready ? 'done' : isRendering ? 'active' : 'pending',
    },
  ];

  const honestStatusLabel = mp4Ready
    ? 'MP4 成片已导出'
    : isRendering
      ? '正在合成 MP4…'
      : '尚未导出 MP4（当前为分镜/草稿阶段）';

  return { steps, mp4Ready, honestStatusLabel };
}
