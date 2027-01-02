import {
  applyAnnotationReplanSchema,
  DomainError,
  EVIDENCE_WRITABLE_STATUSES,
  KNOWLEDGE_DOC_CATEGORIES,
  PERMISSION_LABEL_MAP,
  proposeCyclePlanSchema,
  putOperatingNodeIntoWatchSchema,
  submitOperatingNodeQaReviewSchema,
  updateOperatingNodeResultSchema,
  type AiRoleKey,
  type CreatorPlatform,
  type EnterprisePermission,
  type EvidenceWritableStatus,
  type KnowledgeDocCategory,
  type MembershipRole,
} from '@dofwd-company/contracts';
import {
  campaigns,
  dshChatSessionBindings,
  enterpriseModelDefaults,
  modelConnections,
  modelProviders,
  type AppDatabase,
} from '@dofwd-company/db';
import {
  CONFIRMATION_ACTION_TYPES,
  appendAuditLog,
  appendBaselineProposalChanges,
  applyAnnotationReplan,
  applyCapabilityPolicyProposalAtomic,
  createBaselineProposal,
  createCapabilityPolicyProposal,
  createChannelAccount,
  createConfirmationGate,
  createEvidenceItem,
  createHandover,
  createKnowledgeDoc,
  createResearchReport,
  createSupportTicket,
  decideHandover,
  deleteCampaignAsset,
  deleteKnowledgeDoc,
  deleteMemberTask,
  deleteOrArchiveCampaign,
  deleteWorkspaceItem,
  duplicateCampaign,
  evaluateCampaignEditAuthority,
  evaluateCampaignGuardrails,
  getBaselineProposalById,
  getCohortReminderStatus,
  getControlSnapshot,
  getEnterpriseBudget,
  getOperatingGoalContext,
  getProductProfile,
  getUnifiedActionInbox,
  getUsageSummary,
  getVisibleWorkspaceItemById,
  linkBaselineProposalToGate,
  linkCapabilityProposalToGate,
  listChannelAccounts,
  listEnterpriseCapabilities,
  listEnterpriseMembersAndInvites,
  listEnterpriseRolesAndSkills,
  listExperienceMemories,
  listResearchReports,
  loadAuthorizedCapabilitySkill,
  normalizeEvidenceSourceType,
  proposeCyclePlan,
  putOperatingNodeIntoWatch,
  recordReviewOpinion,
  resolveEnterpriseCapabilityPlan,
  shouldRequireInternalQa,
  submitCustomerRetest,
  submitOperatingNodeQaReview,
  updateOperatingNodeResult,
  verifyCapabilityProposalReadyForGate,
  verifyEffectiveDutyAuthority,
  verifyProposalReadyForGate,
  setCampaignCoverAsset,
  submitCampaignRevision,
  toggleOfficialSkill,
  unarchiveCampaign,
  updateChannelAccount,
  updateEvidenceItem,
  updateKnowledgeDoc,
  updateMemberTask,
  updateTaskThread,
  updateWorkspaceItem,
  updateWorkspaceItemSharing,
  validateConfirmationGatePayload,
  type ConfirmationActionType,
} from '@dofwd-company/governance';
import { and, desc, eq, or } from 'drizzle-orm';
import { buildReviewRequestPayload } from '../services/campaign-relay.js';
import type { ChatEventBus } from '../services/chat-events.js';
import type { ModelGatewayClient } from '../services/gateway-client.js';
import { rewriteCampaignContent } from '../services/marketing-ai.js';
import {
  advanceOperatingCycleAutoPilot,
  launchNodeQaReview,
  publishOperatingHubEvent,
  triggerOperatingHubWatchWakeup,
  type OperatingHubDshRunner,
} from '../services/operating-hub-runner.js';
import type { StorageService } from '../services/s3.js';
import { loadRuntimeSkillAssets } from '../services/skill-runtime-assets.js';
import {
  hydrateVideoProject,
  listVisibleVideoProjects,
  reviseVideoProjectScript,
} from '../video/project-service.js';
import { syncRenderJobStatus } from '../video/render-service.js';
import { VideoStudioClient } from '../video/studio-client.js';

export interface PlatformMcpActor {
  enterpriseId: string;
  userId: string;
  displayName: string;
  role: MembershipRole;
  permissions: EnterprisePermission[];
  roomId: string | null;
  roomKind: string;
  roleKey: AiRoleKey;
  isCoordinator?: boolean;
  visibility?: 'private' | 'team';
  isGroupSession: boolean;
  dshSessionId: string;
}

export interface PlatformMcpDeps {
  db: AppDatabase;
  gateway: ModelGatewayClient;
  storage: StorageService;
  chatEvents: ChatEventBus;
  dsh?: Partial<OperatingHubDshRunner> & {
    syncCompanyConfig?: (enterpriseId: string) => Promise<unknown>;
  };
}

export interface PlatformMcpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const FORBIDDEN_SECRET_KEYS = /api[-_]?key|secret|password|token|credential/i;

function assertPerm(actor: PlatformMcpActor, perm: EnterprisePermission): void {
  if (actor.role === 'owner' || actor.permissions.includes(perm)) return;
  throw new DomainError(
    'FORBIDDEN',
    `当前发起人缺少「${PERMISSION_LABEL_MAP[perm] ?? perm}」权限，拒绝执行该工具`,
    { operation: 'dsh.mcp.permission', field: perm },
  );
}

function assertAnyPerm(actor: PlatformMcpActor, perms: readonly EnterprisePermission[]): void {
  if (actor.role === 'owner' || perms.some((p) => actor.permissions.includes(p))) return;
  throw new DomainError(
    'FORBIDDEN',
    `当前发起人缺少所需权限（${perms.map((p) => PERMISSION_LABEL_MAP[p] ?? p).join(' / ')}）`,
    { operation: 'dsh.mcp.permission' },
  );
}

const KNOWLEDGE_DOC_CATEGORY_ALIASES: Record<string, KnowledgeDocCategory> = {
  brand: 'brand_guide',
  product: 'brand_guide',
  compliance: 'brand_guide',
  channel: 'channel_rule',
  playbooks: 'methodology',
  playbook: 'methodology',
  sop: 'methodology',
};

// 旧版工具描述曾误引导传 product/brand/channel/playbooks/compliance，此处做别名归一避免在途会话撞 DB CHECK 约束。
function normalizeKnowledgeDocCategory(
  raw: unknown,
  fallback?: KnowledgeDocCategory,
): KnowledgeDocCategory {
  if (raw === undefined || raw === null || (typeof raw === 'string' && !raw.trim())) {
    if (fallback) return fallback;
    throw new DomainError(
      'VALIDATION_ERROR',
      `知识库分类 category 不能为空，仅支持：${KNOWLEDGE_DOC_CATEGORIES.join(' / ')}`,
      { operation: 'dsh.mcp.knowledge', field: 'category' },
    );
  }
  if (typeof raw !== 'string') {
    throw new DomainError(
      'VALIDATION_ERROR',
      `知识库分类 category 无效，仅支持：${KNOWLEDGE_DOC_CATEGORIES.join(' / ')}`,
      { operation: 'dsh.mcp.knowledge', field: 'category' },
    );
  }
  const normalized = raw.trim().toLowerCase();
  if ((KNOWLEDGE_DOC_CATEGORIES as readonly string[]).includes(normalized)) {
    return normalized as KnowledgeDocCategory;
  }
  const mapped = KNOWLEDGE_DOC_CATEGORY_ALIASES[normalized];
  if (mapped) return mapped;
  throw new DomainError(
    'VALIDATION_ERROR',
    `知识库分类 category 无效，仅支持：${KNOWLEDGE_DOC_CATEGORIES.join(' / ')}`,
    { operation: 'dsh.mcp.knowledge', field: 'category' },
  );
}

export const PLATFORM_EXTRA_MCP_TOOLS: readonly PlatformMcpToolDef[] = [
  // Domain 1: Baseline Change Proposals (REQ-050 Plan / Apply separation for L1 & batch L2)
  {
    name: 'company_create_baseline_proposal',
    description:
      '[Plan] 起草公司级基线变更提案（修改 L1 产品档案及/或批量新增、修订、撤回 L2 证据；需 product:edit 权限）。写入后返回 proposalId 与 contentSha256；条目较多时可再调 company_append_baseline_proposal_changes 分批追加，最后以 actionType=baseline_change_apply 发起 L3 人工确认闸门，真人点击确认后单事务原子生效。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '提案标题（简明说明本次基线升级内容）。' },
        rationale: { type: 'string', description: '变更依据与影响说明。' },
        l1Patch: {
          type: 'object',
          description:
            '仅填写拟修改的 L1 产品档案字段（productName, tagline, summary, websiteUrl, downloadUrl, ctaText, brandTone, targetAudiences, valueProps[{title,detail,proofHint}], useCases, differentiators, operatingPrinciples, forbiddenClaims）。未传字段自动保留。',
        },
        evidenceOps: {
          type: 'array',
          description:
            'L2 证据操作列表（建议单批 2–6 条）。每项含 op ("create" | "revise" | "revoke") 及对应字段：create 含 code/title/claimText/sourceType/status；revise 含 itemId 或 code 及待改字段；revoke 含 itemId 或 code 及 reason。',
          items: {
            type: 'object',
            additionalProperties: true,
            properties: {
              op: { type: 'string', enum: ['create', 'revise', 'revoke'] },
              itemId: { type: 'string' },
              code: { type: 'string' },
              title: { type: 'string' },
              claimText: { type: 'string' },
              sourceType: { type: 'string', enum: ['claim', 'document', 'asset'] },
              status: { type: 'string', enum: [...EVIDENCE_WRITABLE_STATUSES] },
              projectCode: { type: 'string' },
              createNewVersion: { type: 'boolean' },
              reason: { type: 'string' },
              note: { type: 'string' },
            },
          },
        },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_append_baseline_proposal_changes',
    description:
      '[Plan] 向已有草稿态（draft）基线变更提案分批追加或合并 L1 字段与 L2 证据操作（避免单次工具参数过大）。返回更新后的 diffPreview 与最新 contentSha256。',
    inputSchema: {
      type: 'object',
      properties: {
        proposalId: { type: 'string', description: '草稿提案 ID（UUID）。' },
        l1Patch: {
          type: 'object',
          description: '要合并写入提案的 L1 字段（同名字段覆盖提案内旧值）。',
        },
        evidenceOps: {
          type: 'array',
          description: '要追加到提案末尾的 L2 证据操作（建议每次 2–6 条）。',
          items: {
            type: 'object',
            additionalProperties: true,
            properties: {
              op: { type: 'string', enum: ['create', 'revise', 'revoke'] },
              itemId: { type: 'string' },
              code: { type: 'string' },
              title: { type: 'string' },
              claimText: { type: 'string' },
              sourceType: { type: 'string', enum: ['claim', 'document', 'asset'] },
              status: { type: 'string', enum: [...EVIDENCE_WRITABLE_STATUSES] },
              projectCode: { type: 'string' },
              createNewVersion: { type: 'boolean' },
              reason: { type: 'string' },
              note: { type: 'string' },
            },
          },
        },
      },
      required: ['proposalId'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_get_baseline_proposal',
    description: '读取指定基线变更提案的当前状态、Diff 预览与最新 contentSha256。',
    inputSchema: {
      type: 'object',
      properties: {
        proposalId: { type: 'string', description: '提案 ID（UUID）。' },
      },
      required: ['proposalId'],
      additionalProperties: false,
    },
  },
  // Domain 2: L2 Evidence
  {
    name: 'company_create_evidence',
    description:
      '[L1] 新增单条 L2 证据条目（需 product:edit 权限）。status 支持 active（可对外引用）/ pending_source（待补证，禁引）/ example_level（示例级，禁引）。批量拆分或修订请改用 company_create_baseline_proposal。',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', description: '证据编号，例如 EV-001。' },
        title: { type: 'string' },
        claimText: { type: 'string' },
        sourceType: { type: 'string', enum: ['claim', 'document', 'asset'] },
        status: {
          type: 'string',
          enum: [...EVIDENCE_WRITABLE_STATUSES],
          description: '证据状态：active（有效可引）/ pending_source（待补证禁引）/ example_level（示例级禁引）。默认 active。',
        },
        projectCode: { type: 'string' },
      },
      required: ['code', 'title', 'claimText', 'sourceType'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_update_evidence',
    description: '[L2] 更新单条 L2 证据条目（撤回证据或批量修订请走 company_create_baseline_proposal 或 company_request_human_confirmation）。',
    inputSchema: {
      type: 'object',
      properties: {
        itemId: { type: 'string' },
        title: { type: 'string' },
        summary: { type: 'string' },
        claimText: { type: 'string' },
        sourceType: { type: 'string', enum: ['claim', 'document', 'asset'] },
        status: { type: 'string', enum: [...EVIDENCE_WRITABLE_STATUSES] },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['itemId'],
      additionalProperties: false,
    },
  },
  // Domain 3: L3 Knowledge & L4 Memories
  {
    name: 'company_create_knowledge_doc',
    description: '[L1] 新增本公司 L3 知识库文档（需 product:edit 权限）。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        category: {
          type: 'string',
          enum: [...KNOWLEDGE_DOC_CATEGORIES],
          description: '分类：industry（行业）/ competitor（竞品）/ channel_rule（渠道规则）/ brand_guide（品牌与产品规范）/ methodology（方法论与SOP）。',
        },
        summary: { type: 'string' },
        content: { type: 'string' },
        roleScope: { type: 'array', items: { type: 'string' } },
      },
      required: ['title', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_update_knowledge_doc',
    description: '[L2] 更新本公司 L3 知识库文档（需 product:edit 权限）。',
    inputSchema: {
      type: 'object',
      properties: {
        docId: { type: 'string' },
        title: { type: 'string' },
        summary: { type: 'string' },
        content: { type: 'string' },
        category: {
          type: 'string',
          enum: [...KNOWLEDGE_DOC_CATEGORIES],
          description: '分类：industry（行业）/ competitor（竞品）/ channel_rule（渠道规则）/ brand_guide（品牌与产品规范）/ methodology（方法论与SOP）。',
        },
      },
      required: ['docId'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_archive_knowledge_doc',
    description: '[L2] 删除/归档本公司 L3 知识库文档（需 product:edit 权限）。',
    inputSchema: {
      type: 'object',
      properties: { docId: { type: 'string' } },
      required: ['docId'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_list_memory_candidates',
    description: '[L0] 列出待人工审核的 L4 经验记忆候选（激活须走 L3 确认闸门）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  // Domain 4 & 5: Campaign Lifecycle & Assets
  {
    name: 'company_get_campaign_detail',
    description: '[L0] 读取单条推广活动完整详情（文案、版本、资产、红线体检、关联视频项目与发布包状态）。',
    inputSchema: {
      type: 'object',
      properties: { campaignId: { type: 'string' } },
      required: ['campaignId'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_update_campaign_draft',
    description: '[L2] 保存推广活动新修订稿（需 campaign:create 权限与主责人校验）。',
    inputSchema: {
      type: 'object',
      properties: {
        campaignId: { type: 'string' },
        headline: { type: 'string' },
        body: { type: 'string' },
        summary: { type: 'string' },
      },
      required: ['campaignId', 'headline', 'body'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_run_campaign_guardrails',
    description: '[L0] 执行推广活动多平台发布红线体检。',
    inputSchema: {
      type: 'object',
      properties: { campaignId: { type: 'string' } },
      required: ['campaignId'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_revise_campaign',
    description: '[L2] 真实调用模型按修改意见修订推广活动（零假改写兜底；需 campaign:create 权限）。',
    inputSchema: {
      type: 'object',
      properties: {
        campaignId: { type: 'string' },
        instruction: { type: 'string' },
        stylePreset: { type: 'string', enum: ['shorter', 'xiaohongshu', 'professional', 'contrast', 'custom'] },
      },
      required: ['campaignId', 'instruction'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_manage_campaign_asset',
    description: '[L2] 设置推广活动封面或删除废图资产（需 campaign:create 权限）。',
    inputSchema: {
      type: 'object',
      properties: {
        campaignId: { type: 'string' },
        assetId: { type: 'string' },
        action: { type: 'string', enum: ['set_cover', 'delete'] },
      },
      required: ['campaignId', 'assetId', 'action'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_archive_campaign',
    description: '[L2] 归档、恢复或复制推广活动（需 campaign:create 权限）。',
    inputSchema: {
      type: 'object',
      properties: {
        campaignId: { type: 'string' },
        action: { type: 'string', enum: ['archive', 'unarchive', 'duplicate'] },
      },
      required: ['campaignId', 'action'],
      additionalProperties: false,
    },
  },
  // Domain 6: Video Studio Extras
  {
    name: 'company_video_list_projects',
    description: '[L0] 列出当前成员可见的视频项目列表（可选按 campaignId 过滤）。',
    inputSchema: {
      type: 'object',
      properties: { campaignId: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'company_video_revise_script',
    description: '[L2] 用新确认的剧本更新视频项目草稿（需 campaign:create 权限）。',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        script: { type: 'string' },
        title: { type: 'string' },
      },
      required: ['projectId', 'script'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_video_render_status',
    description: '[L0] 查询视频项目当前渲染任务状态与成片信息。',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' } },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  // Domain 7: Channels & Cohort Reminders
  {
    name: 'company_list_channels',
    description: '[L0] 查询本公司创作者渠道账号列表与同步状态（需 channels:view 权限）。',
    inputSchema: {
      type: 'object',
      properties: { platform: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'company_manage_channel_account',
    description: '[L2] 新增或更新创作者渠道账号元信息（需 channels:manage 权限；不处理明文密钥）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'update'] },
        accountId: { type: 'string' },
        platform: { type: 'string' },
        accountName: { type: 'string' },
        handle: { type: 'string' },
        profileUrl: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_get_cohort_reminder',
    description: '[L0] 查询是否已有满 3/7 天待复盘推广活动提醒（需 analytics:view 或 channels:view 权限）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  // Domain 8: Workspace Management
  {
    name: 'company_update_workspace_item',
    description: '[L2] 更新或删除当前发起人有权管理的「文件与草稿」条目。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['update', 'delete'] },
        itemId: { type: 'string' },
        title: { type: 'string' },
        content: { type: 'string' },
        summary: { type: 'string' },
      },
      required: ['action', 'itemId'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_share_workspace_item',
    description: '[L2] 切换工作空间条目的共享可见范围（private / company / specific）。',
    inputSchema: {
      type: 'object',
      properties: {
        itemId: { type: 'string' },
        isCompanyShared: { type: 'boolean' },
      },
      required: ['itemId', 'isCompanyShared'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_promote_workspace_to_knowledge',
    description: '[L2] 将可见的工作空间条目晋升沉淀为 L3 公司知识库文档（需 product:edit 权限）。',
    inputSchema: {
      type: 'object',
      properties: {
        itemId: { type: 'string' },
        category: { type: 'string' },
      },
      required: ['itemId'],
      additionalProperties: false,
    },
  },
  // Domain 9: Threads, Inbox, Tasks & Governance
  {
    name: 'company_update_task',
    description: '[L2] 更新或删除团队协作任务（状态/优先级/指派）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['update', 'delete'] },
        taskId: { type: 'string' },
        title: { type: 'string' },
        status: { type: 'string', enum: ['todo', 'in_progress', 'done', 'cancelled'] },
        priority: { type: 'string', enum: ['normal', 'high', 'urgent'] },
      },
      required: ['action', 'taskId'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_get_inbox',
    description: '[L0] 查询当前发起人的「待我处理」统一收件箱聚合列表。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'company_list_members',
    description: '[L0] 查询本公司真人成员列表、角色与权限概览。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'company_manage_thread',
    description: '[L2] 重命名、置顶、归档或切换当前任务线程的可见性（private / team）。',
    inputSchema: {
      type: 'object',
      properties: {
        threadId: { type: 'string' },
        title: { type: 'string' },
        visibility: { type: 'string', enum: ['private', 'team'] },
        pinned: { type: 'boolean' },
        archived: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'company_get_governance_snapshot',
    description: '[L0] 只读查询九岗治理快照、项目列表与紧急停派状态。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  // Domain 10: Models, Usage, Budget & Skills (Zero secret exposure!)
  {
    name: 'company_list_models_and_defaults',
    description: '[L0] 查询公司模型池启用模型目录与 6 用途默认路由（严禁返回任何 API Key 明文或密文）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'company_get_usage_and_budget',
    description: '[L0] 查询本公司月度预算与分币种模型用量摘要（需 analytics:view / budget:manage / models:manage）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'company_list_roles_and_skills',
    description: '[L0] 查询 4 位 AI 员工角色及启用技能包列表。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'company_set_model_defaults',
    description: '[L2] 切换公司 6 用途默认模型路由（需 models:manage 权限）。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['platform', 'enterprise', 'custom'] },
        chatProviderId: { type: 'string' },
        reasoningProviderId: { type: 'string' },
        visionProviderId: { type: 'string' },
        imageProviderId: { type: 'string' },
        videoProviderId: { type: 'string' },
        audioProviderId: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'company_toggle_skill',
    description: '[L2] 启用或停用指定官方技能包（需 product:edit 或 members:manage 权限）。',
    inputSchema: {
      type: 'object',
      properties: {
        roleKey: { type: 'string' },
        skillKey: { type: 'string' },
        enabled: { type: 'boolean' },
      },
      required: ['roleKey', 'skillKey', 'enabled'],
      additionalProperties: false,
    },
  },
  // REQ-047: Nine-Role Governance Enforcement & Advisory Opinion Tools
  {
    name: 'company_check_duty_authority',
    description: '[L0 治理校验] 实时核验指定项目与九岗职责（plan/product/research/ledger/copy/growth/business/position/support/review/quality/technical）当前有效主责与执行席位（execute 优先于 lead）、时钟回拨及停派状态。',
    inputSchema: {
      type: 'object',
      properties: {
        projectCode: { type: 'string' },
        dutyKey: { type: 'string' },
      },
      required: ['projectCode', 'dutyKey'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_submit_advisory_opinion',
    description: '[意见/草案] 供 A03（核算）、A09（独审/质检）、T01（技术）提交结构化核查意见或修复草案（绝不代批、代过账或代签质检）。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['ledger_opinion', 'review_opinion', 'qa_opinion', 'repair_draft'] },
        projectCode: { type: 'string' },
        targetId: { type: 'string' },
        requestId: { type: 'string', description: '可选 review_opinion_requests UUID（传入则回写单次独审请求）。' },
        summary: { type: 'string' },
        suggestion: { type: 'string', enum: ['approve_candidate', 'reject_candidate', 'need_more_evidence'] },
      },
      required: ['kind', 'projectCode', 'targetId', 'summary'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_list_research_reports',
    description: '[L0] 列出 A02 行业研究与反证报告。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'company_create_research_report',
    description: '[A02] 提交行业研究与反证报告（来源自动去重，强制填写 counterEvidence 与 uncertaintyNote，canApproveSpec 恒为 false）。',
    inputSchema: {
      type: 'object',
      properties: {
        projectCode: { type: 'string' },
        topic: { type: 'string' },
        summary: { type: 'string' },
        sources: {
          type: 'array',
          description: '信源列表，每项为对象，必填 url 与 title，可选 publisher。',
          items: {
            type: 'object',
            additionalProperties: true,
            properties: {
              url: { type: 'string' },
              title: { type: 'string' },
              publisher: { type: 'string' },
            },
          },
        },
        counterEvidence: { type: 'string' },
        uncertaintyNote: { type: 'string' },
      },
      required: ['topic', 'summary', 'sources', 'counterEvidence', 'uncertaintyNote'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_create_business_handover',
    description: '[A06] 创建商务交接单（区分 lead_intent / deal_won / payment_received）。',
    inputSchema: {
      type: 'object',
      properties: {
        projectCode: { type: 'string' },
        customerName: { type: 'string' },
        stage: { type: 'string', enum: ['lead_intent', 'deal_won', 'payment_received'] },
        amountUnits: { type: 'integer' },
        evidenceSummary: { type: 'string' },
      },
      required: ['projectCode', 'customerName', 'stage', 'evidenceSummary'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_decide_business_handover',
    description: '[A06] 接收或拒收商务交接单（拒收须写明缺口便于原案补证）。',
    inputSchema: {
      type: 'object',
      properties: {
        handoverId: { type: 'string' },
        decision: { type: 'string', enum: ['accepted', 'rejected'] },
        recipientActorId: { type: 'string', description: '当前在任接收主体 actorId。' },
        note: { type: 'string' },
      },
      required: ['handoverId', 'decision', 'recipientActorId'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_triage_support_ticket',
    description: '[A08] 创建脱敏客户反馈分流工单（defect / feature_request）。',
    inputSchema: {
      type: 'object',
      properties: {
        projectCode: { type: 'string' },
        kind: { type: 'string', enum: ['defect', 'feature_request'] },
        customerLabel: { type: 'string' },
        sanitizedCase: { type: 'string' },
      },
      required: ['projectCode', 'kind', 'customerLabel', 'sanitizedCase'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_record_customer_retest',
    description: '[A08] 记录原试用者复验结果（未通过则沿原案重开）。',
    inputSchema: {
      type: 'object',
      properties: {
        ticketId: { type: 'string' },
        customerSignoffName: { type: 'string' },
        confirmed: { type: 'boolean' },
        note: { type: 'string' },
      },
      required: ['ticketId', 'customerSignoffName', 'confirmed'],
      additionalProperties: false,
    },
  },
  // L3 Human Confirmation Gate & Secret Entry Modal
  {
    name: 'company_request_human_confirmation',
    description:
      '[L3 闸门] 为高风险操作生成统一人工确认闸门卡，等待有权限真人点击确认（绝不代人执行）。严禁在 payload 中塞入大段正文（上限 4KB）；改 L1 产品档案或批量 L2 证据必须先调 company_create_baseline_proposal，再用 actionType="baseline_change_apply" 只传 { proposalId, expectedSha256 }。',
    inputSchema: {
      type: 'object',
      properties: {
        actionType: {
          type: 'string',
          enum: CONFIRMATION_ACTION_TYPES.filter((t) => t !== 'secret_entry_modal'),
          description: `合法动作枚举（可选值：${CONFIRMATION_ACTION_TYPES.filter((t) => t !== 'secret_entry_modal').join(' | ')}）`,
        },
        title: { type: 'string', description: '确认卡标题（140 字内）。' },
        summary: { type: 'string', description: '面向真人的简明摘要（1200 字内）。' },
        payload: {
          type: 'object',
          description:
            '轻量实体引用（<=4KB）。baseline_change_apply 必填 { proposalId, expectedSha256 }；campaign_* 传 { campaignId }；evidence_revoke 传 { itemId, reason }；memory_* 传 { memoryId }；budget_update 传 { projectCode, capUnits }；ledger_* / ticket_qa_signoff 传对应记录 ID 与摘要。',
        },
      },
      required: ['actionType', 'title', 'summary'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_request_secret_entry',
    description: '[安全弹窗] 当用户请求新增或更换模型 API Key 时，唤起前端安全内联录入弹窗直写网关（严禁在入参中传任何明文密钥或 token）。',
    inputSchema: {
      type: 'object',
      properties: {
        secretKind: { type: 'string', enum: ['model_provider_key'] },
        vendor: { type: 'string' },
        purposeScope: { type: 'string' },
        title: { type: 'string' },
        note: { type: 'string' },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_get_operating_goal_context',
    description: '[L0 只读] 读取指定白盒自主经营目标的完整上下文：目标定义、长期原则、剩余预算、最新轮次与节点、待处理批注、真实渠道同步数据、近期作品、产品档案及可选参考打法范例（REQ-065）。',
    inputSchema: {
      type: 'object',
      properties: {
        goalId: { type: 'string', description: '经营目标 UUID' },
      },
      required: ['goalId'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_propose_cycle_plan',
    description: '[L2 写入] 总控依据真实数据与目标自主创建或更新本轮白盒执行节点计划（1～10 个节点，含 DAG 依赖校验、expectedPlanVersion 乐观锁与急停/预算硬护栏）。涉及对外发布须包含 publish_gate 节点。',
    inputSchema: {
      type: 'object',
      properties: {
        goalId: { type: 'string' },
        cycleId: { type: 'string' },
        expectedPlanVersion: { type: 'number' },
        summary: { type: 'string' },
        reason: { type: 'string' },
        nodes: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: {
            type: 'object',
            properties: {
              nodeKey: { type: 'string' },
              nodeKind: {
                type: 'string',
                enum: ['research', 'product_inspect', 'strategy', 'content_creation', 'publish_gate', 'data_review', 'custom'],
              },
              title: { type: 'string' },
              description: { type: 'string' },
              dependsOn: { type: 'array', items: { type: 'string' } },
              ownerRoleKey: { type: 'string' },
              inputContext: { type: 'object' },
            },
            required: ['nodeKey', 'nodeKind', 'title'],
          },
        },
      },
      required: ['goalId', 'expectedPlanVersion', 'summary', 'nodes'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_update_operating_node_result',
    description: '[L2 写入] 回写白盒节点的执行状态、结论摘要、关键指标快照、关联产物引用与费用消耗。受服务端卡点护栏约束：publish_gate 永不可由 AI 放行，checkpoint 模式下 strategy 完成将强制停在 awaiting_human。',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        status: {
          type: 'string',
          enum: ['running', 'awaiting_human', 'completed', 'failed', 'skipped', 'needs_revision'],
        },
        outputSummary: { type: 'string' },
        outputMetrics: { type: 'object' },
        artifactRefs: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['campaign', 'workspace_item', 'video_project', 'channel_account', 'url'] },
              id: { type: 'string' },
              title: { type: 'string' },
              url: { type: 'string' },
            },
            required: ['kind', 'id', 'title'],
          },
        },
        inputContext: { type: 'object' },
        costRmb: { type: 'number' },
        durationMs: { type: 'number' },
      },
      required: ['nodeId', 'status'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_apply_annotation_replan',
    description: '[L2 写入] 读取真人批注后提交结构化「纠偏响应卡」并修订本轮白盒节点图（增/改/标记 needs_revision 重跑）、记录 Revision Diff 并推进批注至 applied（REQ-065）。',
    inputSchema: {
      type: 'object',
      properties: {
        goalId: { type: 'string' },
        cycleId: { type: 'string' },
        annotationId: { type: 'string' },
        expectedPlanVersion: { type: 'number' },
        aiResponse: {
          type: 'object',
          properties: {
            understoodOpinion: { type: 'string' },
            deviationDiagnosis: { type: 'string' },
            plannedChangesSummary: { type: 'string' },
          },
          required: ['understoodOpinion', 'deviationDiagnosis', 'plannedChangesSummary'],
        },
        reason: { type: 'string' },
        nodes: { type: 'array', minItems: 1, maxItems: 10 },
        markRevisionNodeKeys: { type: 'array', items: { type: 'string' } },
      },
      required: ['goalId', 'cycleId', 'annotationId', 'expectedPlanVersion', 'aiResponse', 'reason'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_submit_node_qa_review',
    description: '[L2 写入] 供 A09 独立审查官提交节点产出审查评分（0-100）、红线判定、问题清单与修改指令；>=75 且无红线自动通过并生成 A01 总经理汇总，否则自动打回原岗重做（最多 2 次，超限升级老板仲裁，REQ-069）。',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        score: { type: 'number', minimum: 0, maximum: 100 },
        hasRedlineViolation: { type: 'boolean' },
        findings: { type: 'array', items: { type: 'string' } },
        revisionInstructions: { type: 'string' },
        summary: { type: 'string' },
        gmSummary: { type: 'string' },
        costRmb: { type: 'number' },
      },
      required: ['nodeId', 'score', 'summary'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_put_node_into_watch',
    description: '[L2 写入] 当复盘等节点的外部前提尚未就绪（如新稿未发布回填链接、或未满 7 天观察期）时，主动转入 watching 等待观察态，由系统事件与定时巡检自动唤醒，严禁草率标记 completed 提前结束（REQ-069）。',
    inputSchema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        watchType: {
          type: 'string',
          enum: ['await_publish_url', 'await_observation_window', 'await_channel_sync'],
        },
        waitingReason: { type: 'string' },
        outputSummary: { type: 'string' },
        outputMetrics: { type: 'object' },
        artifactRefs: { type: 'array' },
        campaignIds: { type: 'array', items: { type: 'string' } },
        observationDays: { type: 'number', minimum: 1, maximum: 90 },
        nextCheckHours: { type: 'number', minimum: 0.25, maximum: 168 },
      },
      required: ['nodeId', 'watchType', 'waitingReason'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_list_capabilities',
    description: '[REQ-072 只读] 列出当前岗位可用的专业能力包简介、启用状态、工作方式模式、企业修订号与缺失必需技能（不返回技能正文）。',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'company_resolve_capability_plan',
    description: '[REQ-072 只读] 按企业、项目与渠道解析本次唯一有效的工作方式策略与可用技能集合。executionMode 由服务端根据当前会话类型自动推导，严禁传参伪造。',
    inputSchema: {
      type: 'object',
      properties: {
        capabilityId: { type: 'string', description: '可选：content.xhs / content.wechat_oa；未传时按 channel 自动推断。' },
        channel: { type: 'string', description: '渠道标识（如 xiaohongshu / wechat_oa / 小红书 / 公众号）。' },
        projectCode: { type: 'string', description: '可选项目编号。' },
        needsNewVisual: { type: 'boolean', description: '本次任务是否需要新制作配图。' },
        campaignId: { type: 'string', description: '可选关联活动 ID。' },
        runId: { type: 'string', description: '可选执行跟踪编号，用于关联 capability_run_records。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'company_load_capability_skill',
    description: '[REQ-072 实时鉴权] 通过服务端读取能力包内某项已启用 Skill 的完整 SOP 与文本附件，并自动记账到 capability_run_records。停用技能或越包读取会被实时拒绝。',
    inputSchema: {
      type: 'object',
      properties: {
        capabilityId: { type: 'string', description: '能力包标识：content.xhs / content.wechat_oa。' },
        skillKey: { type: 'string', description: '业务键（如 content.xiaohongshu_note）或 DSH slug（如 content-xiaohongshu-note）。' },
        channel: { type: 'string' },
        projectCode: { type: 'string' },
        campaignId: { type: 'string' },
        runId: { type: 'string' },
      },
      required: ['capabilityId', 'skillKey'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_propose_capability_policy',
    description: '[REQ-072 Plan] 当用户在日常对话中明确提出长期工作方式偏好（如「以后小红书出 5 个标题，先看文案再做图」）时，起草仅保存白名单差异的策略提案，返回 proposalId 与 contentSha256。随后须调用 company_request_human_confirmation(actionType="capability_policy_apply", payload={ proposalId, expectedSha256 }) 弹出确认卡等待真人拍板。',
    inputSchema: {
      type: 'object',
      properties: {
        capabilityId: { type: 'string', enum: ['content.xhs', 'content.wechat_oa'] },
        title: { type: 'string', description: '简短提案标题（2–120 字）。' },
        rationale: { type: 'string', description: '为什么建议这项调整。' },
        when: {
          type: 'object',
          properties: {
            projectCode: { type: 'string' },
            channel: { type: 'string' },
            needsNewVisual: { type: 'boolean' },
          },
          additionalProperties: false,
        },
        change: {
          type: 'object',
          properties: {
            confirmCopyBeforeVisual: { type: 'boolean' },
            confirmStoryboardBeforeVisual: { type: 'boolean' },
            candidateTitleCount: { type: 'integer', minimum: 1, maximum: 5 },
            draftDisplayOrder: { type: 'string', enum: ['title_first', 'body_first'] },
          },
          additionalProperties: false,
        },
      },
      required: ['capabilityId', 'title', 'change'],
      additionalProperties: false,
    },
  },
];

export const PLATFORM_EXTRA_TOOL_NAMES = new Set(PLATFORM_EXTRA_MCP_TOOLS.map((t) => t.name));

export async function executePlatformExtraMcpTool(
  deps: PlatformMcpDeps,
  actor: PlatformMcpActor,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const videoActor = {
    enterpriseId: actor.enterpriseId,
    userId: actor.userId,
    role: actor.role,
    permissions: actor.permissions,
  };

  switch (name) {
    case 'company_update_product_profile': {
      throw new DomainError(
        'FORBIDDEN',
        'L1 产品档案属于公司级真相源（REQ-050），AI 不允许直接覆盖；请改用 company_create_baseline_proposal 起草变更提案，再通过 company_request_human_confirmation（actionType: baseline_change_apply）传 { proposalId, expectedSha256 } 等待真人 L3 确认后原子生效。',
        { operation: 'dsh.mcp.product_profile.direct_write_blocked' },
      );
    }

    case 'company_create_baseline_proposal': {
      assertPerm(actor, 'product:edit');
      const proposal = await createBaselineProposal(deps.db, {
        enterpriseId: actor.enterpriseId,
        dshSessionId: actor.dshSessionId,
        createdByUserId: actor.userId,
        title: String(args.title ?? '').trim(),
        rationale: typeof args.rationale === 'string' ? args.rationale : '',
        l1Patch: args.l1Patch,
        evidenceOps: args.evidenceOps,
      });
      return {
        proposalId: proposal.id,
        status: proposal.status,
        contentSha256: proposal.contentSha256,
        diffPreview: proposal.diffPreview,
        nextStep:
          '如需继续追加证据操作请调 company_append_baseline_proposal_changes；全部就绪后调用 company_request_human_confirmation(actionType="baseline_change_apply", payload={ proposalId, expectedSha256: contentSha256 })。',
      };
    }

    case 'company_append_baseline_proposal_changes': {
      assertPerm(actor, 'product:edit');
      const proposal = await appendBaselineProposalChanges(deps.db, {
        enterpriseId: actor.enterpriseId,
        proposalId: String(args.proposalId ?? '').trim(),
        l1Patch: args.l1Patch,
        evidenceOps: args.evidenceOps,
      });
      return {
        proposalId: proposal.id,
        status: proposal.status,
        contentSha256: proposal.contentSha256,
        diffPreview: proposal.diffPreview,
      };
    }

    case 'company_get_baseline_proposal': {
      const proposal = await getBaselineProposalById(
        deps.db,
        actor.enterpriseId,
        String(args.proposalId ?? '').trim(),
      );
      return { proposal };
    }

    case 'company_create_evidence': {
      assertPerm(actor, 'product:edit');
      const rawStatus = typeof args.status === 'string' ? args.status.trim() : 'active';
      if (!(EVIDENCE_WRITABLE_STATUSES as readonly string[]).includes(rawStatus)) {
        throw new DomainError(
          'VALIDATION_ERROR',
          `证据状态无效（${rawStatus}），仅支持：${EVIDENCE_WRITABLE_STATUSES.join(' / ')}`,
          { operation: 'dsh.mcp.evidence.create', field: 'status' },
        );
      }
      const item = await createEvidenceItem(deps.db, {
        enterpriseId: actor.enterpriseId,
        userId: actor.userId,
        code: String(args.code ?? '').trim(),
        title: String(args.title ?? '').trim(),
        claimText: String(args.claimText ?? '').trim(),
        sourceType: normalizeEvidenceSourceType(args.sourceType),
        status: rawStatus as EvidenceWritableStatus,
        projectCode: typeof args.projectCode === 'string' ? args.projectCode : null,
      });
      return { evidence: item };
    }

    case 'company_update_evidence': {
      assertPerm(actor, 'product:edit');
      let nextStatus: EvidenceWritableStatus | undefined;
      if (typeof args.status === 'string' && args.status.trim()) {
        const s = args.status.trim();
        if (!(EVIDENCE_WRITABLE_STATUSES as readonly string[]).includes(s)) {
          throw new DomainError(
            'VALIDATION_ERROR',
            `证据状态无效（${s}），仅支持：${EVIDENCE_WRITABLE_STATUSES.join(' / ')}`,
            { operation: 'dsh.mcp.evidence.update', field: 'status' },
          );
        }
        nextStatus = s as EvidenceWritableStatus;
      }
      const updated = await updateEvidenceItem(deps.db, {
        enterpriseId: actor.enterpriseId,
        itemId: String(args.itemId ?? ''),
        userId: actor.userId,
        patch: {
          ...(typeof args.title === 'string' ? { title: args.title } : {}),
          ...(typeof args.summary === 'string' ? { summary: args.summary } : {}),
          ...(typeof args.claimText === 'string' ? { claimText: args.claimText } : {}),
          ...(typeof args.sourceType === 'string'
            ? { sourceType: normalizeEvidenceSourceType(args.sourceType) }
            : {}),
          ...(nextStatus !== undefined ? { status: nextStatus } : {}),
          ...(Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {}),
        },
      });
      return { evidence: updated };
    }

    case 'company_create_knowledge_doc': {
      assertPerm(actor, 'product:edit');
      const doc = await createKnowledgeDoc(deps.db, {
        enterpriseId: actor.enterpriseId,
        userId: actor.userId,
        category: normalizeKnowledgeDocCategory(args.category, 'brand_guide'),
        title: String(args.title ?? '').trim(),
        summary: typeof args.summary === 'string' ? args.summary : '',
        content: String(args.content ?? ''),
        roleKeys: Array.isArray(args.roleScope) ? (args.roleScope as AiRoleKey[]) : [],
        tags: [],
      });
      return { doc };
    }

    case 'company_update_knowledge_doc': {
      assertPerm(actor, 'product:edit');
      const doc = await updateKnowledgeDoc(deps.db, {
        enterpriseId: actor.enterpriseId,
        docId: String(args.docId ?? ''),
        userId: actor.userId,
        ...(typeof args.title === 'string' ? { title: args.title } : {}),
        ...(typeof args.summary === 'string' ? { summary: args.summary } : {}),
        ...(typeof args.content === 'string' ? { content: args.content } : {}),
        ...(args.category !== undefined ? { category: normalizeKnowledgeDocCategory(args.category) } : {}),
      });
      return { doc };
    }

    case 'company_archive_knowledge_doc': {
      assertPerm(actor, 'product:edit');
      return deleteKnowledgeDoc(deps.db, {
        enterpriseId: actor.enterpriseId,
        docId: String(args.docId ?? ''),
        userId: actor.userId,
      });
    }

    case 'company_list_memory_candidates': {
      const items = await listExperienceMemories(deps.db, actor.enterpriseId, { status: 'candidate' });
      return { candidates: items };
    }

    case 'company_get_campaign_detail': {
      const built = await buildReviewRequestPayload(deps.db, actor.enterpriseId, String(args.campaignId ?? ''));
      return { campaign: built.payload };
    }

    case 'company_update_campaign_draft': {
      assertPerm(actor, 'campaign:create');
      const campaignId = String(args.campaignId ?? '');
      const [camp] = await deps.db
        .select()
        .from(campaigns)
        .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, actor.enterpriseId)))
        .limit(1);
      if (!camp) {
        throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'dsh.mcp.campaign.update' });
      }
      const check = evaluateCampaignEditAuthority({
        callerUserId: actor.userId,
        callerRole: actor.role,
        createdByUserId: camp.createdByUserId,
        assigneeUserId: camp.assigneeUserId,
        reviewerUserId: camp.reviewerUserId,
      });
      if (!check.ok) throw new DomainError(check.code, check.message, { operation: 'dsh.mcp.campaign.update' });
      const revised = await submitCampaignRevision(deps.db, {
        enterpriseId: actor.enterpriseId,
        campaignId,
        userId: actor.userId,
        headline: String(args.headline ?? ''),
        body: String(args.body ?? ''),
        summary: typeof args.summary === 'string' ? args.summary : '总控助手更新草稿',
      });
      return { campaign: { id: revised.id, revisionNo: revised.revisionNo, status: revised.status } };
    }

    case 'company_run_campaign_guardrails': {
      const report = await evaluateCampaignGuardrails(deps.db, actor.enterpriseId, String(args.campaignId ?? ''));
      return { guardrails: report };
    }

    case 'company_revise_campaign': {
      assertPerm(actor, 'campaign:create');
      const campaignId = String(args.campaignId ?? '');
      const [camp] = await deps.db
        .select()
        .from(campaigns)
        .where(and(eq(campaigns.id, campaignId), eq(campaigns.enterpriseId, actor.enterpriseId)))
        .limit(1);
      if (!camp) {
        throw new DomainError('NOT_FOUND', '推广活动不存在', { operation: 'dsh.mcp.campaign.revise' });
      }
      const check = evaluateCampaignEditAuthority({
        callerUserId: actor.userId,
        callerRole: actor.role,
        createdByUserId: camp.createdByUserId,
        assigneeUserId: camp.assigneeUserId,
        reviewerUserId: camp.reviewerUserId,
        isRejectionRevision: true,
      });
      if (!check.ok) throw new DomainError(check.code, check.message, { operation: 'dsh.mcp.campaign.revise' });
      const suggestion = await rewriteCampaignContent({
        db: deps.db,
        gateway: deps.gateway,
        storage: deps.storage,
        enterpriseId: actor.enterpriseId,
        userId: actor.userId,
        campaignId,
        instruction: String(args.instruction ?? ''),
        stylePreset: (typeof args.stylePreset === 'string' ? args.stylePreset : 'custom') as
          | 'shorter'
          | 'xiaohongshu'
          | 'professional'
          | 'contrast'
          | 'custom',
      });
      const saved = await submitCampaignRevision(deps.db, {
        enterpriseId: actor.enterpriseId,
        campaignId,
        userId: actor.userId,
        headline: suggestion.headline,
        body: suggestion.body,
        summary: `AI 修订：${String(args.instruction ?? '').slice(0, 80)}`,
        appendTraceStep: suggestion.traceStep as unknown as Record<string, unknown> | undefined,
      });
      return { revision: { id: saved.id, revisionNo: saved.revisionNo, headline: suggestion.headline, summary: suggestion.summary } };
    }

    case 'company_manage_campaign_asset': {
      assertPerm(actor, 'campaign:create');
      const campaignId = String(args.campaignId ?? '');
      const assetId = String(args.assetId ?? '');
      if (args.action === 'set_cover') {
        return setCampaignCoverAsset(deps.db, actor.enterpriseId, campaignId, assetId, actor.userId);
      }
      return deleteCampaignAsset(deps.db, actor.enterpriseId, campaignId, assetId, actor.userId);
    }

    case 'company_archive_campaign': {
      assertPerm(actor, 'campaign:create');
      const campaignId = String(args.campaignId ?? '');
      if (args.action === 'unarchive') {
        return unarchiveCampaign(deps.db, { enterpriseId: actor.enterpriseId, campaignId, userId: actor.userId });
      }
      if (args.action === 'duplicate') {
        return duplicateCampaign(deps.db, { enterpriseId: actor.enterpriseId, campaignId, userId: actor.userId });
      }
      return deleteOrArchiveCampaign(deps.db, { enterpriseId: actor.enterpriseId, campaignId, userId: actor.userId });
    }

    case 'company_video_list_projects': {
      const items = await listVisibleVideoProjects(
        deps.db,
        videoActor,
        typeof args.campaignId === 'string' ? { campaignId: args.campaignId } : undefined,
      );
      return { projects: items };
    }

    case 'company_video_revise_script': {
      assertPerm(actor, 'campaign:create');
      const projectId = String(args.projectId ?? '');
      const current = await hydrateVideoProject(deps.db, videoActor, projectId);
      const storyboard = String(args.script ?? '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const match = /\[(\d+(?:\.\d+)?)s\]\s*$/i.exec(line);
          const seconds = match ? Math.max(2, Math.min(15, Number(match[1]))) : undefined;
          const text = match ? line.slice(0, match.index).trim() : line;
          return { text, ...(seconds ? { seconds } : {}) };
        })
        .filter((s) => s.text.length > 0);
      const updated = await reviseVideoProjectScript(
        deps.db,
        new VideoStudioClient(),
        videoActor,
        projectId,
        {
          expectedRevision: current.revision,
          storyboard,
        },
      );
      return { project: updated };
    }

    case 'company_video_render_status': {
      const projectId = String(args.projectId ?? '');
      const hydrated = await hydrateVideoProject(deps.db, videoActor, projectId);
      if (hydrated.activeRenderJob?.id && hydrated.activeRenderJob.status !== 'completed') {
        const synced = await syncRenderJobStatus(
          deps.db,
          new VideoStudioClient(),
          deps.storage,
          deps.chatEvents,
          videoActor,
          projectId,
          hydrated.activeRenderJob.id,
        ).catch(() => hydrated);
        return { projectId: synced.id, activeRenderJob: synced.activeRenderJob ?? null };
      }
      return { projectId: hydrated.id, activeRenderJob: hydrated.activeRenderJob ?? null };
    }

    case 'company_list_channels': {
      assertPerm(actor, 'channels:view');
      const platform = typeof args.platform === 'string' ? (args.platform as CreatorPlatform) : undefined;
      const accounts = await listChannelAccounts(deps.db, actor.enterpriseId, platform);
      return { accounts };
    }

    case 'company_manage_channel_account': {
      assertPerm(actor, 'channels:manage');
      const secretKey = process.env.DOFWD_COMPANY_SESSION_SECRET || 'dofwd-mcp-local-channel-key';
      if (args.action === 'update') {
        return updateChannelAccount(
          deps.db,
          actor.enterpriseId,
          String(args.accountId ?? ''),
          actor.userId,
          {
            ...(typeof args.accountName === 'string' ? { displayName: args.accountName } : {}),
            ...(typeof args.handle === 'string' ? { accountHandle: args.handle } : {}),
          },
          secretKey,
        );
      }
      return createChannelAccount(
        deps.db,
        {
          enterpriseId: actor.enterpriseId,
          userId: actor.userId,
          platform: String(args.platform ?? 'xiaohongshu') as CreatorPlatform,
          displayName: String(args.accountName ?? '').trim() || '新渠道账号',
          accountHandle: typeof args.handle === 'string' ? args.handle : null,
          ingestTrack: 'csv_webhook',
        },
        secretKey,
      );
    }

    case 'company_get_cohort_reminder': {
      assertAnyPerm(actor, ['analytics:view', 'channels:view']);
      const reminder = await getCohortReminderStatus(deps.db, actor.enterpriseId);
      return { reminder };
    }

    case 'company_update_workspace_item': {
      const itemId = String(args.itemId ?? '');
      const viewer = { userId: actor.userId, role: actor.role };
      if (args.action === 'delete') {
        return deleteWorkspaceItem(deps.db, actor.enterpriseId, itemId, viewer);
      }
      return updateWorkspaceItem(deps.db, actor.enterpriseId, itemId, viewer, {
        ...(typeof args.title === 'string' ? { title: args.title } : {}),
        ...(typeof args.content === 'string' ? { content: args.content } : {}),
        ...(typeof args.summary === 'string' ? { summary: args.summary } : {}),
      });
    }

    case 'company_share_workspace_item': {
      const itemId = String(args.itemId ?? '');
      const isCompanyShared = Boolean(args.isCompanyShared);
      return updateWorkspaceItemSharing(
        deps.db,
        actor.enterpriseId,
        itemId,
        { userId: actor.userId, role: actor.role },
        { visibility: isCompanyShared ? 'enterprise' : 'private' },
      );
    }

    case 'company_promote_workspace_to_knowledge': {
      assertPerm(actor, 'product:edit');
      const itemId = String(args.itemId ?? '');
      const item = await getVisibleWorkspaceItemById(deps.db, actor.enterpriseId, itemId, {
        userId: actor.userId,
        role: actor.role,
      });
      if (actor.isGroupSession && item.visibility !== 'enterprise') {
        throw new DomainError('FORBIDDEN', '共享线程禁止读取并晋升非公开私有工作空间条目', {
          operation: 'dsh.mcp.workspace.promote',
        });
      }
      const doc = await createKnowledgeDoc(deps.db, {
        enterpriseId: actor.enterpriseId,
        userId: actor.userId,
        category: (typeof args.category === 'string' ? args.category : 'brand_guide') as KnowledgeDocCategory,
        title: item.title,
        summary: item.summary ?? '',
        content: item.content,
        roleKeys: [],
        tags: [],
      });
      return { doc };
    }

    case 'company_update_task': {
      const taskId = String(args.taskId ?? '');
      if (args.action === 'delete') {
        return deleteMemberTask(deps.db, {
          enterpriseId: actor.enterpriseId,
          taskId,
          userId: actor.userId,
          role: actor.role,
        });
      }
      return updateMemberTask(deps.db, {
        enterpriseId: actor.enterpriseId,
        taskId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        ...(typeof args.title === 'string' ? { title: args.title } : {}),
        ...(typeof args.status === 'string' ? { status: args.status as 'todo' | 'in_progress' | 'done' | 'cancelled' } : {}),
        ...(typeof args.priority === 'string' ? { priority: args.priority as 'normal' | 'high' | 'urgent' } : {}),
      });
    }

    case 'company_get_inbox': {
      return getUnifiedActionInbox(deps.db, {
        enterpriseId: actor.enterpriseId,
        userId: actor.userId,
        role: actor.role,
        permissions: actor.permissions,
        dualReviewEnabled: false,
      });
    }

    case 'company_list_members': {
      const data = await listEnterpriseMembersAndInvites(deps.db, actor.enterpriseId);
      return {
        members: data.members.map((m) => ({
          userId: m.userId,
          displayName: m.displayName,
          role: m.role,
          permissions: m.permissions,
        })),
      };
    }

    case 'company_manage_thread': {
      let threadId = typeof args.threadId === 'string' ? args.threadId.trim() : '';
      if (!threadId) {
        const [binding] = await deps.db
          .select({ id: dshChatSessionBindings.id })
          .from(dshChatSessionBindings)
          .where(
            and(
              eq(dshChatSessionBindings.enterpriseId, actor.enterpriseId),
              eq(dshChatSessionBindings.dshSessionId, actor.dshSessionId),
            ),
          )
          .limit(1);
        threadId = binding?.id ?? '';
      }
      if (!threadId) {
        throw new DomainError('NOT_FOUND', '未找到可管理的任务线程', { operation: 'dsh.mcp.thread.manage' });
      }
      return {
        thread: await updateTaskThread(deps.db, {
          enterpriseId: actor.enterpriseId,
          threadId,
          actorUserId: actor.userId,
          actorRole: actor.role,
          patch: {
            ...(typeof args.title === 'string' ? { title: args.title } : {}),
            ...(args.visibility === 'private' || args.visibility === 'team'
              ? { visibility: args.visibility }
              : {}),
            ...(typeof args.pinned === 'boolean' ? { pinned: args.pinned } : {}),
            ...(typeof args.archived === 'boolean' ? { archived: args.archived } : {}),
          },
        }),
      };
    }

    case 'company_get_governance_snapshot': {
      const snap = await getControlSnapshot(deps.db, actor.enterpriseId);
      return {
        revision: snap.revision,
        projects: snap.projects,
        dutyCoverage: snap.dutyCoverage,
        bindingsCount: snap.bindings.length,
      };
    }

    case 'company_list_models_and_defaults': {
      const [rows, defaults] = await Promise.all([
        deps.db
          .select({
            id: modelProviders.id,
            name: modelProviders.name,
            scope: modelProviders.scope,
            vendor: modelProviders.vendor,
            purposeScope: modelProviders.purposeScope,
            defaultModel: modelProviders.defaultModel,
            isDefault: modelProviders.isDefault,
            enabled: modelProviders.enabled,
            connectionEnabled: modelConnections.enabled,
          })
          .from(modelProviders)
          .leftJoin(modelConnections, eq(modelProviders.connectionId, modelConnections.id))
          .where(
            and(
              eq(modelProviders.enabled, true),
              or(
                and(eq(modelProviders.scope, 'enterprise'), eq(modelProviders.enterpriseId, actor.enterpriseId)),
                eq(modelProviders.scope, 'platform'),
              ),
            ),
          )
          .orderBy(desc(modelProviders.isDefault), desc(modelProviders.createdAt)),
        deps.db
          .select()
          .from(enterpriseModelDefaults)
          .where(eq(enterpriseModelDefaults.enterpriseId, actor.enterpriseId))
          .limit(1),
      ]);
      // Security hard rule: NEVER expose apiKeyCiphertext, baseUrl credentials, or raw key material.
      return {
        models: rows
          .filter((r) => r.connectionEnabled !== false)
          .map(({ connectionEnabled: _ce, ...rest }) => rest),
        defaults: defaults[0] ?? null,
      };
    }

    case 'company_get_usage_and_budget': {
      assertAnyPerm(actor, ['analytics:view', 'budget:manage', 'models:manage']);
      const [usage, budget] = await Promise.all([
        getUsageSummary(deps.db, { enterpriseId: actor.enterpriseId }),
        getEnterpriseBudget(deps.db, actor.enterpriseId),
      ]);
      return { usage, budget };
    }

    case 'company_list_roles_and_skills': {
      return listEnterpriseRolesAndSkills(deps.db, actor.enterpriseId);
    }

    case 'company_set_model_defaults': {
      assertPerm(actor, 'models:manage');
      const [existing] = await deps.db
        .select()
        .from(enterpriseModelDefaults)
        .where(eq(enterpriseModelDefaults.enterpriseId, actor.enterpriseId))
        .limit(1);
      const rawMode = typeof args.mode === 'string' ? args.mode : existing?.mode ?? 'platform';
      const normalizedMode =
        rawMode === 'enterprise' || rawMode === 'custom' || rawMode === 'platform'
          ? rawMode
          : 'platform';
      const next = {
        mode: normalizedMode,
        chatProviderId:
          typeof args.chatProviderId === 'string' ? args.chatProviderId : existing?.chatProviderId ?? null,
        reasoningProviderId:
          typeof args.reasoningProviderId === 'string'
            ? args.reasoningProviderId
            : existing?.reasoningProviderId ?? null,
        visionProviderId:
          typeof args.visionProviderId === 'string' ? args.visionProviderId : existing?.visionProviderId ?? null,
        imageProviderId:
          typeof args.imageProviderId === 'string' ? args.imageProviderId : existing?.imageProviderId ?? null,
        videoProviderId:
          typeof args.videoProviderId === 'string' ? args.videoProviderId : existing?.videoProviderId ?? null,
        audioProviderId:
          typeof args.audioProviderId === 'string' ? args.audioProviderId : existing?.audioProviderId ?? null,
        version: (existing?.version ?? 0) + 1,
        updatedAt: new Date(),
      };
      if (existing) {
        await deps.db
          .update(enterpriseModelDefaults)
          .set(next)
          .where(eq(enterpriseModelDefaults.enterpriseId, actor.enterpriseId));
      } else {
        await deps.db.insert(enterpriseModelDefaults).values({
          enterpriseId: actor.enterpriseId,
          ...next,
        });
      }
      return { defaults: next };
    }

    case 'company_toggle_skill': {
      assertAnyPerm(actor, ['product:edit', 'members:manage']);
      const result = await toggleOfficialSkill(deps.db, {
        enterpriseId: actor.enterpriseId,
        userId: actor.userId,
        skillKey: String(args.skillKey ?? ''),
        enabled: Boolean(args.enabled),
      });
      void deps.dsh?.syncCompanyConfig?.(actor.enterpriseId).catch(() => {});
      return result;
    }

    case 'company_check_duty_authority': {
      const projectCode = String(args.projectCode ?? '').trim();
      const dutyKey = String(args.dutyKey ?? '').trim();
      if (!projectCode || !dutyKey) {
        throw new DomainError('VALIDATION_ERROR', 'projectCode 与 dutyKey 均为必填项', {
          operation: 'dsh.mcp.check_duty',
        });
      }
      const res = await verifyEffectiveDutyAuthority(deps.db, actor.enterpriseId, {
        projectCode,
        dutyKey,
      });
      if (!res.ok) {
        return {
          ok: false,
          code: res.code,
          message: res.message,
          controlRevision: res.controlRevision,
          controlCenterHint: true,
        };
      }
      return {
        ok: true,
        projectCode,
        dutyKey,
        controlRevision: res.controlRevision,
        usedExecuteSeat: res.usedExecuteSeat,
        lead: { id: res.lead.id, displayName: res.lead.displayName, kind: res.lead.kind },
        executor: { id: res.executor.id, displayName: res.executor.displayName, kind: res.executor.kind },
      };
    }

    case 'company_submit_advisory_opinion': {
      const kind = String(args.kind ?? '') as 'ledger_opinion' | 'review_opinion' | 'qa_opinion' | 'repair_draft';
      const projectCode = String(args.projectCode ?? '').trim();
      const targetId = String(args.targetId ?? '').trim();
      const summary = String(args.summary ?? '').trim();
      if (!projectCode || !targetId || !summary) {
        throw new DomainError('VALIDATION_ERROR', 'projectCode、targetId 与 summary 均为必填项', {
          operation: 'dsh.mcp.advisory_opinion',
        });
      }
      const dutyMap = {
        ledger_opinion: 'ledger',
        review_opinion: 'review',
        qa_opinion: 'quality',
        repair_draft: 'technical',
      } as const;
      const dutyKey = dutyMap[kind];
      if (!dutyKey) {
        throw new DomainError('VALIDATION_ERROR', `不支持的意见类型：${kind}`, {
          operation: 'dsh.mcp.advisory_opinion',
        });
      }
      const auth = await verifyEffectiveDutyAuthority(deps.db, actor.enterpriseId, {
        projectCode,
        dutyKey,
      });
      if (!auth.ok) {
        throw new DomainError(
          auth.code === 'EMERGENCY_STOPPED' ? 'EMERGENCY_STOPPED' : 'CONFLICT',
          auth.message,
          {
            operation: 'dsh.mcp.advisory_opinion',
            details: { governanceCode: auth.code, projectCode, dutyKey, controlCenterHint: true },
          },
        );
      }
      const suggestion =
        args.suggestion === 'approve_candidate' ||
        args.suggestion === 'reject_candidate' ||
        args.suggestion === 'need_more_evidence'
          ? args.suggestion
          : 'need_more_evidence';

      if (kind === 'review_opinion' && typeof args.requestId === 'string' && args.requestId.trim()) {
        const updated = await recordReviewOpinion(deps.db, {
          enterpriseId: actor.enterpriseId,
          requestId: args.requestId.trim(),
          reviewerActorId: auth.executor.id,
          opinionSummary: summary,
          verdictSuggestion: suggestion,
          userId: actor.userId,
        });
        return { advisoryOnly: true, kind, request: updated, note: '已记录独立审查意见（未批准、未放行；正式决定须真人 L3 确认）。' };
      }

      await appendAuditLog(deps.db, {
        enterpriseId: actor.enterpriseId,
        scope: 'enterprise',
        actorType: 'user',
        actorId: actor.userId,
        action: `advisory.${kind}`,
        targetType: 'governed_entity',
        targetId,
        outcome: 'allowed',
        reason: summary.slice(0, 300),
        metadata: {
          projectCode,
          dutyKey,
          executorActorId: auth.executor.id,
          verdictSuggestion: suggestion,
          advisoryOnly: true,
        },
      });
      return {
        advisoryOnly: true,
        kind,
        projectCode,
        targetId,
        dutyKey,
        actorId: auth.executor.id,
        verdictSuggestion: suggestion,
        note: '已记录结构化意见/草案（仅作参考，正式过账/批准/质检签收必须经真人 L3 确认卡完成）。',
      };
    }

    case 'company_list_research_reports': {
      return { reports: await listResearchReports(deps.db, actor.enterpriseId) };
    }

    case 'company_create_research_report': {
      const report = await createResearchReport(deps.db, {
        enterpriseId: actor.enterpriseId,
        userId: actor.userId,
        projectCode: typeof args.projectCode === 'string' ? args.projectCode : undefined,
        topic: String(args.topic ?? ''),
        summary: String(args.summary ?? ''),
        sources: Array.isArray(args.sources)
          ? (args.sources as Array<{ url: string; title: string; publisher?: string }>)
          : [],
        counterEvidence: String(args.counterEvidence ?? ''),
        uncertaintyNote: String(args.uncertaintyNote ?? ''),
      });
      return { report };
    }

    case 'company_create_business_handover': {
      const handover = await createHandover(deps.db, {
        enterpriseId: actor.enterpriseId,
        userId: actor.userId,
        projectCode: String(args.projectCode ?? ''),
        customerName: String(args.customerName ?? ''),
        stage: String(args.stage ?? 'lead_intent') as 'lead_intent' | 'deal_won' | 'payment_received',
        amountUnits: Number(args.amountUnits ?? 0),
        evidenceSummary: String(args.evidenceSummary ?? ''),
      });
      return { handover };
    }

    case 'company_decide_business_handover': {
      const rawDecision = String(args.decision ?? 'rejected');
      const decision: 'accepted' | 'rejected' =
        rawDecision === 'accept' || rawDecision === 'accepted' ? 'accepted' : 'rejected';
      const handover = await decideHandover(deps.db, {
        enterpriseId: actor.enterpriseId,
        userId: actor.userId,
        handoverId: String(args.handoverId ?? ''),
        recipientActorId: String(args.recipientActorId ?? ''),
        decision,
        note: typeof args.note === 'string' ? args.note : '',
      });
      return { handover };
    }

    case 'company_triage_support_ticket': {
      const ticket = await createSupportTicket(deps.db, {
        enterpriseId: actor.enterpriseId,
        userId: actor.userId,
        projectCode: String(args.projectCode ?? ''),
        kind: String(args.kind ?? 'defect') as 'defect' | 'feature_request',
        customerLabel: String(args.customerLabel ?? ''),
        sanitizedCase: String(args.sanitizedCase ?? ''),
      });
      return { ticket };
    }

    case 'company_record_customer_retest': {
      const ticket = await submitCustomerRetest(deps.db, {
        enterpriseId: actor.enterpriseId,
        userId: actor.userId,
        ticketId: String(args.ticketId ?? ''),
        customerSignoffName: String(args.customerSignoffName ?? ''),
        confirmed: Boolean(args.confirmed),
        retestNote: typeof args.note === 'string' ? args.note : '',
      });
      return { ticket };
    }

    case 'company_request_human_confirmation': {
      const allowedTypes = CONFIRMATION_ACTION_TYPES.filter((t) => t !== 'secret_entry_modal');
      const rawAction = String(args.actionType ?? '');
      if (rawAction === 'secret_entry_modal' || !(allowedTypes as readonly string[]).includes(rawAction)) {
        throw new DomainError(
          'VALIDATION_ERROR',
          `不支持的 L3 确认类型：${rawAction}。合法值：${allowedTypes.join(' | ')}（如修改 L1 产品档案或批量 L2 证据，请先调 company_create_baseline_proposal 再使用 actionType="baseline_change_apply"）。`,
          { operation: 'dsh.mcp.confirmation_gate', field: 'actionType' },
        );
      }
      const rawPayload =
        args.payload && typeof args.payload === 'object' && !Array.isArray(args.payload)
          ? (args.payload as Record<string, unknown>)
          : {};
      const validatedPayload = validateConfirmationGatePayload(
        rawAction as ConfirmationActionType,
        rawPayload,
      );
      if (rawAction === 'baseline_change_apply') {
        await verifyProposalReadyForGate(deps.db, {
          enterpriseId: actor.enterpriseId,
          proposalId: String(validatedPayload.proposalId),
          expectedSha256: String(validatedPayload.expectedSha256),
        });
      } else if (rawAction === 'capability_policy_apply') {
        await verifyCapabilityProposalReadyForGate(deps.db, {
          enterpriseId: actor.enterpriseId,
          proposalId: String(validatedPayload.proposalId),
          expectedSha256: String(validatedPayload.expectedSha256),
        });
      }
      const gate = await createConfirmationGate(deps.db, {
        enterpriseId: actor.enterpriseId,
        dshSessionId: actor.dshSessionId,
        requestedByUserId: actor.userId,
        actionType: rawAction as ConfirmationActionType,
        title: String(args.title ?? '').trim() || '待人工确认操作',
        summary: String(args.summary ?? '').trim() || '请确认是否执行该高风险操作',
        payload: validatedPayload,
      });
      if (rawAction === 'baseline_change_apply') {
        await linkBaselineProposalToGate(deps.db, {
          enterpriseId: actor.enterpriseId,
          proposalId: String(gate.payload.proposalId),
          expectedSha256: String(gate.payload.expectedSha256),
          gateId: gate.id,
        });
      } else if (rawAction === 'capability_policy_apply') {
        await linkCapabilityProposalToGate(deps.db, {
          enterpriseId: actor.enterpriseId,
          proposalId: String(gate.payload.proposalId),
          expectedSha256: String(gate.payload.expectedSha256),
          gateId: gate.id,
        });
      }
      return {
        gateId: gate.id,
        status: gate.status,
        note: '已生成 L3 人工确认闸门卡，等待有权限的真人点击确认后才会执行。',
      };
    }

    case 'company_request_secret_entry': {
      for (const k of Object.keys(args)) {
        if (FORBIDDEN_SECRET_KEYS.test(k) && k !== 'secretKind') {
          throw new DomainError(
            'FORBIDDEN',
            `安全红线：严禁通过对话或 MCP 参数传递明文密钥字段（${k}），请使用前端安全录入弹窗直写网关`,
            { operation: 'dsh.mcp.secret_guard', field: k },
          );
        }
      }
      const gate = await createConfirmationGate(deps.db, {
        enterpriseId: actor.enterpriseId,
        dshSessionId: actor.dshSessionId,
        requestedByUserId: actor.userId,
        actionType: 'secret_entry_modal',
        title: String(args.title ?? '安全录入模型 API Key').trim(),
        summary:
          typeof args.note === 'string' && args.note.trim()
            ? args.note.trim()
            : '请点击下方按钮打开安全录入弹窗，密钥将直连模型网关加密存储，绝不经过 AI 对话上下文。',
        payload: {
          secretKind: 'model_provider_key',
          vendor: typeof args.vendor === 'string' ? args.vendor : 'deepseek',
          purposeScope: typeof args.purposeScope === 'string' ? args.purposeScope : 'all',
        },
      });
      return {
        gateId: gate.id,
        status: gate.status,
        note: '已在当前线程弹出安全录入入口，密钥将直连模型网关加密落盘，绝不进入模型上下文。',
      };
    }

    case 'company_get_operating_goal_context': {
      const goalId = String(args.goalId ?? '').trim();
      if (!goalId) {
        throw new DomainError('VALIDATION_ERROR', '缺少 goalId', {
          operation: 'dsh.mcp.operating_hub.context',
        });
      }
      return await getOperatingGoalContext(deps.db, actor.enterpriseId, goalId);
    }

    case 'company_propose_cycle_plan': {
      if (actor.role !== 'owner' && actor.role !== 'admin' && !actor.isCoordinator) {
        throw new DomainError('FORBIDDEN', '仅管理员或总控会话可提交本轮经营节点计划', {
          operation: 'dsh.mcp.operating_hub.propose',
        });
      }
      const parsed = proposeCyclePlanSchema.safeParse(args);
      if (!parsed.success) {
        throw new DomainError(
          'VALIDATION_ERROR',
          parsed.error.issues.map((i) => i.message).join('；') || '规划参数无效',
          { operation: 'dsh.mcp.operating_hub.propose' },
        );
      }
      const planResult = await proposeCyclePlan(deps.db, actor.enterpriseId, actor.userId, parsed.data);
      publishOperatingHubEvent(deps.chatEvents, actor.enterpriseId, {
        goalId: planResult.cycle.goalId,
        cycleId: planResult.cycle.id,
        reason: 'plan_proposed',
      });
      if (deps.dsh?.createAndPromptSession && deps.dsh?.getSessionLatestTurnSummary) {
        const runner = deps.dsh as OperatingHubDshRunner;
        setImmediate(() => {
          void advanceOperatingCycleAutoPilot(
            { db: deps.db, dsh: runner },
            {
              enterpriseId: actor.enterpriseId,
              goalId: planResult.cycle.goalId,
              cycleId: planResult.cycle.id,
              userId: actor.userId,
            },
          ).catch(() => undefined);
        });
      }
      return planResult;
    }

    case 'company_update_operating_node_result': {
      const parsed = updateOperatingNodeResultSchema.safeParse(args);
      if (!parsed.success) {
        throw new DomainError(
          'VALIDATION_ERROR',
          parsed.error.issues.map((i) => i.message).join('；') || '节点回写参数无效',
          { operation: 'dsh.mcp.operating_hub.update_node' },
        );
      }

      const updateResult = await updateOperatingNodeResult(
        deps.db,
        actor.enterpriseId,
        actor.userId,
        {
          ...parsed.data,
          dshSessionId: parsed.data.dshSessionId || actor.dshSessionId,
        },
        { callerIsAi: true },
      );

      // REQ-069 two-tier QA/GM review loop: core deliverables route through A09 before unlocking downstream.
      const needsInternalQa =
        !updateResult.budgetFuseTripped &&
        parsed.data.status === 'completed' &&
        shouldRequireInternalQa(updateResult.node.nodeKind) &&
        updateResult.node.qaStatus !== 'approved' &&
        Boolean(deps.dsh?.createAndPromptSession && deps.dsh?.getSessionLatestTurnSummary);

      if (needsInternalQa) {
        const runner = deps.dsh as OperatingHubDshRunner;
        const qaNode = await launchNodeQaReview(
          { db: deps.db, dsh: runner, chatEvents: deps.chatEvents },
          {
            enterpriseId: actor.enterpriseId,
            nodeId: updateResult.node.id,
            userId: actor.userId,
            draftSummary: updateResult.node.outputSummary,
            dispatchAi: true,
          },
        );
        return {
          ...updateResult,
          node: qaNode.node,
          qaDispatched: qaNode.dispatched,
          qaSessionId: qaNode.dshSessionId,
        };
      }

      publishOperatingHubEvent(deps.chatEvents, actor.enterpriseId, {
        goalId: updateResult.node.goalId,
        cycleId: updateResult.node.cycleId,
        nodeId: updateResult.node.id,
        reason: 'node_updated',
      });

      if (
        !updateResult.gateEnforced &&
        !updateResult.budgetFuseTripped &&
        updateResult.node.status === 'completed' &&
        deps.dsh?.createAndPromptSession &&
        deps.dsh?.getSessionLatestTurnSummary
      ) {
        const runner = deps.dsh as OperatingHubDshRunner;
        setImmediate(() => {
          void advanceOperatingCycleAutoPilot(
            { db: deps.db, dsh: runner },
            {
              enterpriseId: actor.enterpriseId,
              goalId: updateResult.node.goalId,
              cycleId: updateResult.node.cycleId,
              userId: actor.userId,
            },
          ).catch(() => undefined);
        });
      }
      return updateResult;
    }

    case 'company_submit_node_qa_review': {
      if (!actor.isCoordinator && actor.roleKey !== 'role_a09') {
        throw new DomainError(
          'FORBIDDEN',
          '仅 A09 独立审查官或总控可提交节点独立审查裁决',
          { operation: 'dsh.mcp.operating_hub.qa_submit', field: 'roleKey' },
        );
      }
      const parsed = submitOperatingNodeQaReviewSchema.safeParse(args);
      if (!parsed.success) {
        throw new DomainError(
          'VALIDATION_ERROR',
          parsed.error.issues.map((i) => i.message).join('；') || '审查结果参数无效',
          { operation: 'dsh.mcp.operating_hub.qa_submit' },
        );
      }
      const qaResult = await submitOperatingNodeQaReview(deps.db, actor.enterpriseId, actor.userId, {
        ...parsed.data,
        dshSessionId: parsed.data.dshSessionId || actor.dshSessionId,
      });
      publishOperatingHubEvent(deps.chatEvents, actor.enterpriseId, {
        goalId: qaResult.node.goalId,
        cycleId: qaResult.node.cycleId,
        nodeId: qaResult.node.id,
        reason: `qa_${qaResult.outcome.verdict}`,
      });
      if (
        !qaResult.budgetFuseTripped &&
        deps.dsh?.createAndPromptSession &&
        deps.dsh?.getSessionLatestTurnSummary
      ) {
        const runner = deps.dsh as OperatingHubDshRunner;
        if (qaResult.outcome.verdict === 'rejected' || qaResult.outcome.nextNodeStatus === 'completed') {
          setImmediate(() => {
            void advanceOperatingCycleAutoPilot(
              { db: deps.db, dsh: runner },
              {
                enterpriseId: actor.enterpriseId,
                goalId: qaResult.node.goalId,
                cycleId: qaResult.node.cycleId,
                userId: actor.userId,
              },
            )
              .then(() =>
                qaResult.node.nodeKind === 'data_review' && qaResult.outcome.nextNodeStatus === 'completed'
                  ? triggerOperatingHubWatchWakeup(
                      { db: deps.db, dsh: runner, chatEvents: deps.chatEvents },
                      { enterpriseId: actor.enterpriseId, goalId: qaResult.node.goalId, trigger: 'timer' },
                    )
                  : undefined,
              )
              .catch(() => undefined);
          });
        }
      }
      return qaResult;
    }

    case 'company_put_node_into_watch': {
      const parsed = putOperatingNodeIntoWatchSchema.safeParse(args);
      if (!parsed.success) {
        throw new DomainError(
          'VALIDATION_ERROR',
          parsed.error.issues.map((i) => i.message).join('；') || '进入观察态参数无效',
          { operation: 'dsh.mcp.operating_hub.watch' },
        );
      }
      const watched = await putOperatingNodeIntoWatch(deps.db, actor.enterpriseId, actor.userId, {
        ...parsed.data,
        dshSessionId: parsed.data.dshSessionId || actor.dshSessionId,
      });
      publishOperatingHubEvent(deps.chatEvents, actor.enterpriseId, {
        goalId: watched.goalId,
        cycleId: watched.cycleId,
        nodeId: watched.id,
        reason: 'node_watching',
      });
      return { node: watched };
    }

    case 'company_apply_annotation_replan': {
      if (actor.role !== 'owner' && actor.role !== 'admin' && !actor.isCoordinator) {
        throw new DomainError('FORBIDDEN', '仅管理员或总控会话可执行批注纠偏重规划', {
          operation: 'dsh.mcp.operating_hub.replan',
        });
      }
      const parsed = applyAnnotationReplanSchema.safeParse(args);
      if (!parsed.success) {
        throw new DomainError(
          'VALIDATION_ERROR',
          parsed.error.issues.map((i) => i.message).join('；') || '纠偏重规划参数无效',
          { operation: 'dsh.mcp.operating_hub.replan' },
        );
      }
      const replanResult = await applyAnnotationReplan(deps.db, actor.enterpriseId, actor.userId, parsed.data);
      publishOperatingHubEvent(deps.chatEvents, actor.enterpriseId, {
        goalId: replanResult.cycle.goalId,
        cycleId: replanResult.cycle.id,
        reason: 'replan_applied',
      });
      if (deps.dsh?.createAndPromptSession && deps.dsh?.getSessionLatestTurnSummary) {
        const runner = deps.dsh as OperatingHubDshRunner;
        setImmediate(() => {
          void advanceOperatingCycleAutoPilot(
            { db: deps.db, dsh: runner },
            {
              enterpriseId: actor.enterpriseId,
              goalId: replanResult.cycle.goalId,
              cycleId: replanResult.cycle.id,
              userId: actor.userId,
            },
          ).catch(() => undefined);
        });
      }
      return replanResult;
    }

    case 'company_list_capabilities': {
      const targetRole = actor.isCoordinator ? 'role_a04' : actor.roleKey;
      const items = await listEnterpriseCapabilities(deps.db, actor.enterpriseId, {
        roleKey: targetRole,
      });
      return {
        capabilities: items.map((c) => ({
          capabilityId: c.capabilityId,
          name: c.name,
          description: c.description,
          baseVersion: c.baseVersion,
          revision: c.revision,
          enabled: c.enabled,
          ready: c.ready,
          mode: c.mode,
          defaultChannels: c.defaultChannels,
          requiredSkillKeys: c.requiredSkillKeys,
          optionalSkillKeys: c.optionalSkillKeys,
          missingRequiredSkillKeys: c.missingRequiredSkillKeys,
          effectiveSkillKeys: c.effectiveSkillKeys,
          activeRuleCount: c.activeRules.length,
        })),
      };
    }

    case 'company_resolve_capability_plan': {
      // Zero-trust server derivation: never accept model/client-supplied executionMode.
      const executionMode = actor.roomKind === 'operating_hub' ? 'autonomous' : 'interactive';
      const targetRole = actor.isCoordinator ? 'role_a04' : actor.roleKey;
      const runId =
        typeof args.runId === 'string' && args.runId.trim()
          ? args.runId.trim()
          : actor.dshSessionId || undefined;
      return resolveEnterpriseCapabilityPlan(deps.db, {
        enterpriseId: actor.enterpriseId,
        roleKey: targetRole,
        capabilityId: typeof args.capabilityId === 'string' ? args.capabilityId : null,
        channel: typeof args.channel === 'string' ? args.channel : null,
        projectCode: typeof args.projectCode === 'string' ? args.projectCode : null,
        needsNewVisual: typeof args.needsNewVisual === 'boolean' ? args.needsNewVisual : null,
        campaignId: typeof args.campaignId === 'string' ? args.campaignId : null,
        executionMode,
        runId,
        dshSessionId: actor.dshSessionId || null,
      });
    }

    case 'company_load_capability_skill': {
      const executionMode = actor.roomKind === 'operating_hub' ? 'autonomous' : 'interactive';
      const targetRole = actor.isCoordinator ? 'role_a04' : actor.roleKey;
      const runId =
        typeof args.runId === 'string' && args.runId.trim()
          ? args.runId.trim()
          : actor.dshSessionId || undefined;
      const loaded = await loadAuthorizedCapabilitySkill(deps.db, {
        enterpriseId: actor.enterpriseId,
        roleKey: targetRole,
        capabilityId: String(args.capabilityId ?? ''),
        skillKey: String(args.skillKey ?? ''),
        executionMode,
        runId,
        dshSessionId: actor.dshSessionId || null,
        projectCode: typeof args.projectCode === 'string' ? args.projectCode : null,
        channel: typeof args.channel === 'string' ? args.channel : null,
        campaignId: typeof args.campaignId === 'string' ? args.campaignId : null,
      });
      const assets = await loadRuntimeSkillAssets({
        db: deps.db,
        storage: deps.storage,
        enterpriseId: actor.enterpriseId,
        activeSkills: [loaded.skill],
      });
      return {
        capabilityId: loaded.capabilityId,
        baseVersion: loaded.baseVersion,
        revision: loaded.revision,
        skillKey: loaded.skill.skillKey,
        dshName: loaded.dshName,
        name: loaded.skill.name,
        version: loaded.skill.version,
        triggerHint: loaded.skill.triggerHint,
        instructions: loaded.skill.instructions,
        outputFormat: loaded.skill.outputFormat,
        guardChecklist: loaded.skill.guardChecklist,
        assets: assets.map((a) => ({
          category: a.category,
          relativePath: a.relativePath,
          content: a.content,
        })),
      };
    }

    case 'company_propose_capability_policy': {
      assertAnyPerm(actor, ['members:manage', 'product:edit']);
      const proposal = await createCapabilityPolicyProposal(deps.db, {
        enterpriseId: actor.enterpriseId,
        capabilityId: String(args.capabilityId ?? ''),
        title: String(args.title ?? ''),
        rationale: typeof args.rationale === 'string' ? args.rationale : undefined,
        when: args.when,
        change: args.change,
        source: 'user_confirmed',
        dshSessionId: actor.dshSessionId || null,
        createdByUserId: actor.userId,
      });
      return {
        proposalId: proposal.id,
        contentSha256: proposal.contentSha256,
        expectedRevision: proposal.expectedRevision,
        diffPreview: proposal.diffPreview,
        nextStepHint:
          '请立即调用 company_request_human_confirmation(actionType="capability_policy_apply", payload={ proposalId, expectedSha256: contentSha256 }) 弹出确认卡等待真人确认。',
      };
    }

    default:
      throw new DomainError('FORBIDDEN', `未知扩展 MCP 工具：${name}`, { operation: 'dsh.mcp.call' });
  }
}
