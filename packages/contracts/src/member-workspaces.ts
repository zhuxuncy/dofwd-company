import { z } from 'zod';
import { AI_ROLE_KEYS, type AiRoleKey } from './agent-skills.js';
import { KNOWLEDGE_DOC_CATEGORIES } from './domains.js';

export const WORKSPACE_OWNER_TYPES = ['human', 'ai_role'] as const;
export type WorkspaceOwnerType = (typeof WORKSPACE_OWNER_TYPES)[number];

export const WORKSPACE_ITEM_TYPES = [
  'note',
  'positioning_brief',
  'copy_draft',
  'visual_asset',
  'growth_plan',
  'review_report',
  'file_pack',
] as const;
export type WorkspaceItemType = (typeof WORKSPACE_ITEM_TYPES)[number];

export const WORKSPACE_VISIBILITIES = ['private', 'shared', 'enterprise'] as const;
export type WorkspaceVisibility = (typeof WORKSPACE_VISIBILITIES)[number];

export const WORKSPACE_ITEM_TYPE_LABELS: Record<WorkspaceItemType, string> = {
  note: '工作笔记',
  positioning_brief: '定位简报',
  copy_draft: '文案草稿',
  visual_asset: '视觉资产',
  growth_plan: '增长方案',
  review_report: '复盘报告',
  file_pack: '素材附件包',
};

export const WORKSPACE_VISIBILITY_LABELS: Record<WorkspaceVisibility, string> = {
  private: '仅自己可见',
  shared: '已定向共享',
  enterprise: '全公司公开',
};

export interface WorkspaceFileRecord {
  id: string;
  itemId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  uploadedByUserId: string;
  createdAt: string;
}

export interface WorkspaceShareRecord {
  id: string;
  itemId: string;
  targetType: WorkspaceOwnerType;
  targetUserId: string | null;
  targetRoleKey: AiRoleKey | null;
  targetLabel: string;
  sharedByUserId: string;
  note: string | null;
  createdAt: string;
}

export interface WorkspaceItemRecord {
  id: string;
  enterpriseId: string;
  ownerType: WorkspaceOwnerType;
  ownerUserId: string | null;
  ownerRoleKey: AiRoleKey | null;
  ownerLabel: string;
  itemType: WorkspaceItemType;
  title: string;
  summary: string;
  content: string;
  tags: string[];
  visibility: WorkspaceVisibility;
  sourceCampaignId: string | null;
  createdByUserId: string;
  createdByLabel: string;
  shares: WorkspaceShareRecord[];
  files: WorkspaceFileRecord[];
  canManage: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceDirectoryEntry {
  ownerType: WorkspaceOwnerType;
  ownerId: string;
  displayName: string;
  subtitle: string;
  roleOrStage: string;
  visibleItemCount: number;
  isCurrentUser: boolean;
}

export const createWorkspaceItemSchema = z.object({
  ownerType: z.enum(WORKSPACE_OWNER_TYPES).default('human'),
  ownerRoleKey: z.enum(AI_ROLE_KEYS).optional(),
  itemType: z.enum(WORKSPACE_ITEM_TYPES).default('note'),
  title: z.string().trim().min(1, '标题不能为空').max(160, '标题最多 160 个字符'),
  summary: z.string().trim().max(500, '摘要最多 500 个字符').default(''),
  content: z.string().max(40000, '正文最多 40000 个字符').default(''),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).default([]),
  sourceCampaignId: z.string().uuid().nullable().optional(),
}).superRefine((val, ctx) => {
  if (val.ownerType === 'ai_role' && !val.ownerRoleKey) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['ownerRoleKey'],
      message: '归属 AI 角色空间时必须指定 ownerRoleKey',
    });
  }
});

export const updateWorkspaceItemSchema = z.object({
  itemType: z.enum(WORKSPACE_ITEM_TYPES).optional(),
  title: z.string().trim().min(1, '标题不能为空').max(160, '标题最多 160 个字符').optional(),
  summary: z.string().trim().max(500, '摘要最多 500 个字符').optional(),
  content: z.string().max(40000, '正文最多 40000 个字符').optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).optional(),
});

export const updateWorkspaceSharingSchema = z.object({
  visibility: z.enum(WORKSPACE_VISIBILITIES),
  targetUserIds: z.array(z.string().uuid()).max(100).optional(),
  targetRoleKeys: z.array(z.enum(AI_ROLE_KEYS)).max(10).optional(),
  note: z.string().trim().max(240).optional(),
});

export const workspaceItemsQuerySchema = z.object({
  scope: z.enum(['mine', 'shared_with_me', 'enterprise', 'space']).default('mine'),
  ownerType: z.enum(WORKSPACE_OWNER_TYPES).optional(),
  ownerId: z.string().trim().min(1).max(128).optional(),
  itemType: z.enum(WORKSPACE_ITEM_TYPES).optional(),
});

export const shareWorkspaceItemToChatSchema = z
  .object({
    roomId: z.string().uuid().optional(),
    targetAiRoleKey: z.enum(AI_ROLE_KEYS).optional(),
    note: z.string().trim().max(1000).default(''),
    triggerAi: z.boolean().default(false),
    syncAi: z.boolean().default(false),
  })
  .superRefine((data, ctx) => {
    if (!data.roomId && !data.targetAiRoleKey) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '请选择目标频道或 AI 员工',
        path: ['roomId'],
      });
    }
  });

export const promoteWorkspaceItemToKnowledgeSchema = z.object({
  category: z.enum(KNOWLEDGE_DOC_CATEGORIES).default('industry'),
  roleKeys: z.array(z.enum(AI_ROLE_KEYS)).min(1, '至少选择 1 位适用 AI 员工').max(5),
  title: z.string().trim().min(1).max(160).optional(),
  summary: z.string().trim().max(500).optional(),
});
