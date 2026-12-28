import { z } from 'zod';
import { AI_ROLE_KEYS } from './agent-skills.js';
import { CREATOR_PLATFORMS } from './creator-channels.js';
import {
  ACTOR_KINDS,
  BINDING_RELATIONS,
  BUDGET_TRANSITION_ACTIONS,
  CHANNEL_ADAPTER_MODES,
  CONTENT_FORMATS,
  ENTERPRISE_PERMISSIONS,
  ENTERPRISE_TEMPLATES,
  EVIDENCE_SOURCE_TYPES,
  EVIDENCE_STATUSES,
  EVIDENCE_WRITABLE_STATUSES,
  HANDOVER_STAGES,
  IMAGE_ASPECT_RATIOS,
  INDEPENDENT_KINDS,
  INVITATION_KINDS,
  MEMORY_CATEGORIES,
  LEGACY_MODEL_DEFAULT_MODES,
  MODEL_DEFAULT_MODES,
  MODEL_PRICING_CURRENCIES,
  MODEL_PROVIDER_KINDS,
  MODEL_PURPOSE_SCOPES,
  MODEL_REASONING_MODES,
  MODEL_REGIONS,
  MODEL_VENDORS,
  REVIEW_DECISIONS,
  STOP_MODES,
  TICKET_KINDS,
} from './domains.js';
import {
  detectMediaKind,
  getVendorPreset,
  normalizeRegionForVendor,
  resolveVendorBaseUrl,
} from './models.js';
import {
  brandAccentSchema,
  brandFontStyleSchema,
  VISUAL_CARD_THEMES,
} from './visual-studio.js';

export const registerSchema = z.object({
  email: z.string().trim().email('请输入有效邮箱').max(160).transform((v) => v.toLowerCase()),
  displayName: z.string().trim().min(1, '请填写显示名称').max(64),
  password: z.string().min(8, '密码至少需要 8 位').max(128),
  inviteToken: z.string().trim().min(1).max(200).optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().email('请输入有效邮箱').max(160).transform((v) => v.toLowerCase()),
  password: z.string().min(1, '请输入密码').max(128),
});

export const adminLoginSchema = z.object({
  username: z.string().trim().min(1, '请输入管理员账号').max(64),
  password: z.string().min(1, '请输入密码').max(128),
});

const safeHttpUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((val) => {
    if (!val) return true;
    if (!/^https?:\/\/.+/.test(val)) return false;
    try {
      const parsed = new URL(val);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, '链接必须以 http:// 或 https:// 开头且格式合法');

export const createEnterpriseSchema = z.object({
  name: z.string().trim().min(1, '请填写企业名称').max(80),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/, '企业标识需为 3–48 位小写字母、数字或连字符'),
  template: z.enum(ENTERPRISE_TEMPLATES),
  autoActivateTeam: z.boolean().optional().default(false),
  productPreset: z.enum(['none', 'airumo']).optional().default('none'),
});

export const updateEnterpriseSchema = z.object({
  name: z.string().trim().min(1, '请填写企业名称').max(80),
  description: z.string().trim().max(500).optional(),
});
export type UpdateEnterpriseInput = z.infer<typeof updateEnterpriseSchema>;

export const deleteEnterpriseSchema = z.object({
  confirmName: z.string().trim().min(1, '请输入完整企业名称以确认删除').max(80),
});
export type DeleteEnterpriseInput = z.infer<typeof deleteEnterpriseSchema>;

export const createActorSchema = z.object({
  kind: z.enum(ACTOR_KINDS),
  subjectCode: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9._-]{1,47}$/, '主体编码需为 2–48 位字母、数字、点、下划线或连字符'),
  displayName: z.string().trim().min(1, '请填写主体名称').max(64),
  principalKey: z.string().trim().min(1, '请填写归属标识（用于同源回避）').max(64),
  relatedActorIds: z.array(z.string().uuid()).max(50).default([]),
  roles: z.array(z.string().trim().min(1).max(16)).max(20).default([]),
  capabilities: z.array(z.string().trim().min(1).max(48)).max(40).default([]),
  rights: z.array(z.string().trim().min(1).max(48)).max(40).default([]),
});

export const saveDraftBindingSchema = z
  .object({
    actorId: z.string().uuid('请选择有效主体'),
    roleCode: z.string().trim().min(1).max(16),
    dutyKey: z.string().trim().min(1).max(48),
    dutyVersion: z.number().int().min(1).default(1),
    relation: z.enum(BINDING_RELATIONS),
    projectScope: z.string().trim().min(1, '请选择项目范围或 *').max(64),
    effectiveFrom: z.string().datetime({ offset: true }),
    effectiveUntil: z.string().datetime({ offset: true }),
  })
  .refine((data) => new Date(data.effectiveFrom).getTime() < new Date(data.effectiveUntil).getTime(), {
    message: '生效结束时间必须晚于开始时间',
    path: ['effectiveUntil'],
  });

export const previewCommitSchema = z.object({
  bindingIds: z.array(z.string().uuid()).min(1, '请至少选择一条草案'),
});

export const commitDraftsSchema = z.object({
  expectedRevision: z.number().int().min(0),
  bindingIds: z.array(z.string().uuid()).min(1, '请至少选择一条草案'),
  summary: z.string().trim().min(1).max(200).optional(),
});

export const revokeBindingSchema = z.object({
  expectedRevision: z.number().int().min(0),
  reason: z.string().trim().min(2, '请填写撤销原因').max(300),
});

export const emergencyControlSchema = z.object({
  projectScope: z.string().trim().min(1).max(64).default('*'),
  mode: z.enum(STOP_MODES),
  reason: z.string().trim().min(2, '请填写停派或接管原因').max(300),
  allowPostStopSettlement: z.boolean().optional(),
});

export const liftEmergencySchema = z.object({
  expectedRevision: z.number().int().min(0),
  reason: z.string().trim().min(2, '请填写解除原因').max(300),
});

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export function buildPaginationMeta(
  page: number,
  pageSize: number,
  total: number,
): PaginationMeta {
  const safePageSize = Math.max(1, Math.floor(Number.isFinite(pageSize) ? pageSize : 20));
  const safeTotal = Math.max(0, Math.floor(Number.isFinite(total) ? total : 0));
  const totalPages = Math.max(1, Math.ceil(safeTotal / safePageSize));
  const requestedPage = Math.max(1, Math.floor(Number.isFinite(page) ? page : 1));
  return {
    page: Math.min(requestedPage, totalPages),
    pageSize: safePageSize,
    total: safeTotal,
    totalPages,
  };
}

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const auditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  action: z.string().trim().max(80).optional(),
});

export const adminListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  q: z.string().trim().max(120).optional(),
  status: z.enum(['active', 'suspended', 'disabled']).optional(),
});

export const channelContentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  platform: z.enum(CREATOR_PLATFORMS).optional(),
  accountId: z.string().uuid().optional(),
  q: z.string().trim().max(120).optional(),
});

export const adminUpdateEnterpriseStatusSchema = z.object({
  status: z.enum(['active', 'suspended']),
  reason: z.string().trim().min(2, '请填写至少 2 个字符的原因').max(300),
});

export const adminUpdateUserStatusSchema = z.object({
  status: z.enum(['active', 'disabled']),
  reason: z.string().trim().min(2, '请填写至少 2 个字符的原因').max(300),
});

export const adminCreateAdminSchema = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9._-]{2,31}$/, '账号需为 3–32 位小写字母、数字、点、下划线或连字符'),
  displayName: z.string().trim().min(1, '请填写显示名称').max(64),
  password: z.string().min(8, '密码至少需要 8 位').max(128),
  isOwner: z.boolean().default(false),
});

export const adminUpdateAdminStatusSchema = z.object({
  status: z.enum(['active', 'disabled']),
  reason: z.string().trim().min(2, '请填写至少 2 个字符的原因').max(300),
});

export const adminAuditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  scope: z.enum(['platform', 'enterprise']).optional(),
  outcome: z.enum(['allowed', 'denied', 'failed']).optional(),
  action: z.string().trim().max(80).optional(),
});

/* --- M2-A: Evidence (proof), Projects (goal), Budget (budget), Model Gateway --- */

export const createEvidenceItemSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9_-]{1,47}$/, '证据编号需为 2–48 位大写字母、数字、下划线或连字符'),
  title: z.string().trim().min(1, '请填写证据标题').max(120),
  claimText: z.string().trim().min(1, '请填写证据主张或内容说明').max(4000),
  sourceType: z.enum(EVIDENCE_SOURCE_TYPES),
  status: z.enum(EVIDENCE_WRITABLE_STATUSES).default('active'),
  projectCode: z.string().trim().min(1).max(64).nullable().optional(),
  createNewVersion: z.boolean().default(false),
});

export const evidenceQuerySchema = z.object({
  status: z.enum(EVIDENCE_STATUSES).optional(),
  projectCode: z.string().trim().max(64).optional(),
});

export const revokeEvidenceItemSchema = z.object({
  reason: z.string().trim().min(2, '请填写至少 2 个字符的撤回原因').max(500),
});

export const updateEvidenceSchema = z
  .object({
    title: z.string().trim().min(1, '请填写证据标题').max(120).optional(),
    summary: z.string().trim().min(1, '请填写证据主张或内容说明').max(4000).optional(),
    claimText: z.string().trim().min(1, '请填写证据主张或内容说明').max(4000).optional(),
    sourceType: z.enum(EVIDENCE_SOURCE_TYPES).optional(),
    status: z.enum(EVIDENCE_WRITABLE_STATUSES).optional(),
    tags: z.array(z.string().trim().min(1).max(32)).max(12).optional(),
  })
  .refine(
    (data) =>
      data.title !== undefined ||
      data.summary !== undefined ||
      data.claimText !== undefined ||
      data.sourceType !== undefined ||
      data.status !== undefined ||
      data.tags !== undefined,
    { message: '请至少提供一项要修改的证据字段' },
  );
export type UpdateEvidenceInput = z.infer<typeof updateEvidenceSchema>;

export const createProjectSchema = z.object({
  code: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9_-]{1,47}$/, '项目代码需为 2–48 位小写字母、数字、下划线或连字符'),
  name: z.string().trim().min(1, '请填写项目名称').max(80),
  objective: z.string().trim().min(1, '请填写项目目标').max(500),
  active: z.boolean().default(true),
  budgetLimit: z.number().int().min(1, '预算上限至少为 1').max(1_000_000),
  targetCount: z.number().int().min(1, '目标数至少为 1').max(1_000_000),
  deadlineAt: z.string().datetime({ offset: true }),
  channelsJson: z.array(z.string().trim().min(1).max(48)).max(30).default([]),
});

export const updateProjectSchema = z.object({
  expectedVersion: z.number().int().min(1),
  name: z.string().trim().min(1, '项目名称不能为空').max(80).optional(),
  objective: z.string().trim().min(1, '项目目标不能为空').max(500).optional(),
  active: z.boolean().optional(),
  budgetLimit: z.number().int().min(1, '预算上限至少为 1').max(1_000_000).optional(),
  targetCount: z.number().int().min(1, '目标数至少为 1').max(1_000_000).optional(),
  deadlineAt: z.string().datetime({ offset: true }).optional(),
  channelsJson: z.array(z.string().trim().min(1).max(48)).max(30).optional(),
});

export const reserveBudgetSchema = z.object({
  projectCode: z.string().trim().min(1, '请选择项目').max(64),
  taskKey: z.string().trim().min(1, '请提供任务幂等键').max(120),
  units: z.number().int().min(1, '预占额度至少为 1').max(1_000_000),
  reason: z.string().trim().max(300).optional(),
});

export const transitionBudgetSchema = z.object({
  action: z.enum(BUDGET_TRANSITION_ACTIONS),
  reason: z.string().trim().max(300).optional(),
});

export const modelPricingSchema = z.object({
  currency: z.enum(MODEL_PRICING_CURRENCIES),
  inputPerMillion: z.number().finite().min(0, '输入单价不能为负数').max(100_000).default(0),
  outputPerMillion: z.number().finite().min(0, '输出单价不能为负数').max(100_000).default(0),
  cacheReadPerMillion: z.number().finite().min(0).max(100_000).nullable().optional(),
  cacheWritePerMillion: z.number().finite().min(0).max(100_000).nullable().optional(),
  perImage: z.number().finite().min(0, '单张图片单价不能为负数').max(10_000).nullable().optional(),
  perSecond: z.number().finite().min(0, '每秒单价不能为负数').max(10_000).nullable().optional(),
  perThousandChars: z.number().finite().min(0, '每千字单价不能为负数').max(10_000).nullable().optional(),
  source: z.enum(['custom', 'official']).optional(),
});

export const upsertReferencePriceSchema = z.object({
  vendor: z.enum(MODEL_VENDORS),
  modelPattern: z.string().trim().min(1, '请填写模型 ID 或通配前缀（如 qwen-image-*）').max(120),
  requestKind: z.enum(['chat', 'image', 'video', 'audio']).default('chat'),
  currency: z.enum(MODEL_PRICING_CURRENCIES),
  pricingJson: modelPricingSchema,
  note: z.string().trim().max(240).default(''),
});

export const updateSpendBudgetSchema = z.object({
  scopeType: z.enum(['platform_default', 'platform_user']),
  targetKey: z.string().trim().min(1).max(80),
  monthlyCnyWarnMicro: z.number().int().min(0).max(9_000_000_000_000).nullable().optional(),
  monthlyCnyCapMicro: z.number().int().min(0).max(9_000_000_000_000).nullable().optional(),
  monthlyUsdWarnMicro: z.number().int().min(0).max(9_000_000_000_000).nullable().optional(),
  monthlyUsdCapMicro: z.number().int().min(0).max(9_000_000_000_000).nullable().optional(),
  blockOnCap: z.boolean().default(true),
  platformModelDisabled: z.boolean().default(false),
});

export const updateEnterpriseBudgetSchema = z.object({
  enterpriseApplyScope: z.enum(['all', 'platform_only']).default('all'),
  monthlyCnyWarnMicro: z.number().int().min(0).max(9_000_000_000_000).nullable().optional(),
  monthlyCnyCapMicro: z.number().int().min(0).max(9_000_000_000_000).nullable().optional(),
  monthlyUsdWarnMicro: z.number().int().min(0).max(9_000_000_000_000).nullable().optional(),
  monthlyUsdCapMicro: z.number().int().min(0).max(9_000_000_000_000).nullable().optional(),
  blockOnCap: z.boolean().default(true),
});

export const generateSettlementSchema = z.object({
  periodKey: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, '结算月份格式需为 YYYY-MM'),
});

export const upsertReconciliationSchema = z.object({
  vendor: z.string().trim().min(1).max(40),
  currency: z.enum(MODEL_PRICING_CURRENCIES),
  officialCostMicro: z.number().int().min(0).max(9_000_000_000_000),
  note: z.string().trim().max(300).default(''),
  source: z.enum(['manual', 'balance_api']).default('manual'),
});

export const updatePricingWatchSourceSchema = z.object({
  enabled: z.boolean().optional(),
  pricingUrl: z
    .string()
    .trim()
    .max(400)
    .refine((v) => v.startsWith('https://'), '官方定价页 URL 必须使用 https://')
    .optional(),
  checkIntervalHours: z.number().int().min(1).max(168).optional(),
});

export const triggerPricingCheckSchema = z.object({
  sourceId: z.string().uuid().optional(),
});

export const dismissPricingAlertSchema = z.object({
  note: z.string().trim().max(240).default(''),
});

export const repricePreviewSchema = z.object({
  vendor: z.enum(MODEL_VENDORS),
  modelPattern: z.string().trim().min(1).max(120),
  requestKind: z.enum(['chat', 'image', 'video', 'audio']).default('chat'),
  currency: z.enum(MODEL_PRICING_CURRENCIES),
  pricingJson: modelPricingSchema,
  effectiveFrom: z.string().datetime({ offset: true }),
  effectiveUntil: z.string().datetime({ offset: true }).optional().nullable(),
});

export const repriceApplySchema = repricePreviewSchema.extend({
  applyReferenceUpdate: z.boolean().default(true),
  alertId: z.string().uuid().optional().nullable(),
  note: z.string().trim().max(300).default(''),
});

/* --- REQ-019: Human member invitations, fine-grained permissions & dual review --- */

export const enterprisePermissionSchema = z.enum(ENTERPRISE_PERMISSIONS);

export const createEnterpriseInvitationSchema = z.object({
  kind: z.enum(INVITATION_KINDS),
  targetEmail: z.string().trim().email('请输入有效邮箱地址').max(160).optional(),
  presetLabel: z.string().trim().max(40).optional(),
  permissions: z.array(enterprisePermissionSchema).max(16),
  expiresInDays: z.number().int().min(1).max(30).default(7),
  maxUses: z.number().int().min(1).max(100).default(1),
});

export const updateMemberPermissionsSchema = z.object({
  permissions: z.array(enterprisePermissionSchema).max(16),
});

export const transferEnterpriseOwnerSchema = z.object({
  targetUserId: z.string().uuid(),
});

export const updateDualReviewSchema = z.object({
  enabled: z.boolean(),
});

export const createModelProviderSchema = z
  .object({
    providerKind: z.enum(MODEL_PROVIDER_KINDS).optional(),
    vendor: z.enum(MODEL_VENDORS).optional(),
    region: z.enum(MODEL_REGIONS).optional(),
    purposeScope: z.enum(MODEL_PURPOSE_SCOPES).default('chat'),
    reasoningMode: z.enum(MODEL_REASONING_MODES).default('auto'),
    name: z.string().trim().min(1, '请填写提供商名称').max(80),
    baseUrl: z.string().trim().max(300).default(''),
    defaultModel: z.string().trim().min(1, '请填写默认模型名称').max(120),
    apiKey: z.string().trim().max(400).optional(),
    pricingJson: modelPricingSchema.nullable().optional(),
    enabled: z.boolean().default(true),
    isDefault: z.boolean().default(false),
    isImageDefault: z.boolean().default(false),
    isVideoDefault: z.boolean().default(false),
    isAudioDefault: z.boolean().default(false),
  })
  .transform((data) => {
    const vendor =
      data.vendor ??
      (data.providerKind === 'synthetic_mock'
        ? 'synthetic_mock'
        : data.providerKind === 'gemini'
          ? 'gemini'
          : data.providerKind === 'anthropic'
            ? 'anthropic'
            : 'custom');
    const preset = getVendorPreset(vendor);
    const providerKind = data.providerKind ?? preset.providerKind;
    const region = normalizeRegionForVendor(vendor, data.region);
    const baseUrl = resolveVendorBaseUrl(vendor, region, data.baseUrl);
    const detected = detectMediaKind(vendor, data.defaultModel);
    const purposeScope = detected ?? data.purposeScope;
    return {
      ...data,
      vendor,
      providerKind,
      region,
      baseUrl,
      purposeScope,
    };
  })
  .superRefine((data, ctx) => {
    if (data.providerKind === 'openai_compatible' && !data.baseUrl) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'OpenAI 兼容接口需要填写 Base URL',
        path: ['baseUrl'],
      });
    }
    if (data.baseUrl && !/^https?:\/\/.+/.test(data.baseUrl)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Base URL 必须以 http:// 或 https:// 开头',
        path: ['baseUrl'],
      });
    }
    if (data.purposeScope === 'image' && !getVendorPreset(data.vendor).supportsImageScope) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '当前厂商暂不支持图片生成用途',
        path: ['purposeScope'],
      });
    }
    if (data.purposeScope === 'video' && !getVendorPreset(data.vendor).supportsVideoScope) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '当前厂商暂不支持视频生成用途',
        path: ['purposeScope'],
      });
    }
    if (data.purposeScope === 'audio' && !getVendorPreset(data.vendor).supportsAudioScope) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '当前厂商暂不支持音频/语音用途',
        path: ['purposeScope'],
      });
    }
  });

export const updateModelProviderSchema = z.object({
  connectionId: z.string().uuid().optional(),
  vendor: z.enum(MODEL_VENDORS).optional(),
  region: z.enum(MODEL_REGIONS).optional(),
  purposeScope: z.enum(MODEL_PURPOSE_SCOPES).optional(),
  reasoningMode: z.enum(MODEL_REASONING_MODES).optional(),
  name: z.string().trim().min(1, '名称不能为空').max(80).optional(),
  baseUrl: z
    .string()
    .trim()
    .max(300)
    .refine((v) => v === '' || /^https?:\/\/.+/.test(v), 'Base URL 必须以 http:// 或 https:// 开头')
    .optional(),
  defaultModel: z.string().trim().min(1, '默认模型不能为空').max(120).optional(),
  apiKey: z.string().trim().max(400).optional(),
  pricingJson: modelPricingSchema.nullable().optional(),
  enabled: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  isReasoningDefault: z.boolean().optional(),
  isVisionDefault: z.boolean().optional(),
  isImageDefault: z.boolean().optional(),
  isVideoDefault: z.boolean().optional(),
  isAudioDefault: z.boolean().optional(),
});

export const modelCatalogRequestSchema = z.object({
  providerId: z.string().uuid().optional(),
  vendor: z.enum(MODEL_VENDORS),
  region: z.enum(MODEL_REGIONS).optional(),
  purposeScope: z.enum(['all', 'chat', 'image', 'video', 'audio']).default('all'),
  baseUrl: z
    .string()
    .trim()
    .max(300)
    .refine((v) => v === '' || /^https?:\/\/.+/.test(v), 'Base URL 必须以 http:// 或 https:// 开头')
    .optional(),
  apiKey: z.string().trim().max(400).optional(),
});

export const modelProbeRequestSchema = z.object({
  providerId: z.string().uuid().optional(),
  vendor: z.enum(MODEL_VENDORS),
  region: z.enum(MODEL_REGIONS).optional(),
  purposeScope: z.enum(MODEL_PURPOSE_SCOPES).default('chat'),
  baseUrl: z
    .string()
    .trim()
    .max(300)
    .refine((v) => v === '' || /^https?:\/\/.+/.test(v), 'Base URL 必须以 http:// 或 https:// 开头')
    .optional(),
  model: z.string().trim().min(1, '请填写要测试的模型 ID').max(120),
  apiKey: z.string().trim().max(400).optional(),
});

export const saveAccountModelDefaultsSchema = z.object({
  version: z.number().int().min(0),
  mode: z.enum(LEGACY_MODEL_DEFAULT_MODES),
  choices: z.object({
    chat: z.string().uuid().nullable(),
    reasoning: z.string().uuid().nullable(),
    vision: z.string().uuid().nullable(),
    image: z.string().uuid().nullable(),
    video: z.string().uuid().nullable().optional(),
    audio: z.string().uuid().nullable().optional(),
  }),
});

export const createModelConnectionSchema = z
  .object({
    providerKind: z.enum(MODEL_PROVIDER_KINDS).optional(),
    vendor: z.enum(MODEL_VENDORS),
    region: z.enum(MODEL_REGIONS).optional(),
    name: z.string().trim().min(1, '请填写供应商连接名称').max(80),
    baseUrl: z.string().trim().max(300).default(''),
    apiKey: z.string().trim().max(400).optional(),
    enabled: z.boolean().default(true),
  })
  .transform((data) => {
    const preset = getVendorPreset(data.vendor);
    const providerKind = data.providerKind ?? preset.providerKind;
    const region = normalizeRegionForVendor(data.vendor, data.region);
    const baseUrl = resolveVendorBaseUrl(data.vendor, region, data.baseUrl);
    return {
      ...data,
      providerKind,
      region,
      baseUrl,
    };
  })
  .superRefine((data, ctx) => {
    if (data.providerKind === 'openai_compatible' && !data.baseUrl) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'OpenAI 兼容接口需要填写 Base URL',
        path: ['baseUrl'],
      });
    }
    if (data.baseUrl && !/^https?:\/\/.+/.test(data.baseUrl)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Base URL 必须以 http:// 或 https:// 开头',
        path: ['baseUrl'],
      });
    }
  });

export const updateModelConnectionSchema = z.object({
  vendor: z.enum(MODEL_VENDORS).optional(),
  region: z.enum(MODEL_REGIONS).optional(),
  name: z.string().trim().min(1, '名称不能为空').max(80).optional(),
  baseUrl: z
    .string()
    .trim()
    .max(300)
    .refine((v) => v === '' || /^https?:\/\/.+/.test(v), 'Base URL 必须以 http:// 或 https:// 开头')
    .optional(),
  apiKey: z.string().trim().max(400).optional(),
  enabled: z.boolean().optional(),
});

export const probeModelConnectionSchema = z.object({
  connectionId: z.string().uuid().optional(),
  vendor: z.enum(MODEL_VENDORS),
  region: z.enum(MODEL_REGIONS).optional(),
  baseUrl: z
    .string()
    .trim()
    .max(300)
    .refine((v) => v === '' || /^https?:\/\/.+/.test(v), 'Base URL 必须以 http:// 或 https:// 开头')
    .optional(),
  apiKey: z.string().trim().max(400).optional(),
});

export const connectionModelSelectionSchema = z.object({
  connectionId: z.string().uuid(),
  model: z.string().trim().min(1, '请填写模型 ID').max(120),
});

const modelDefaultsSelectionsSchema = z.object({
  chat: connectionModelSelectionSchema.nullable().optional(),
  reasoning: connectionModelSelectionSchema.nullable().optional(),
  vision: connectionModelSelectionSchema.nullable().optional(),
  image: connectionModelSelectionSchema.nullable().optional(),
  video: connectionModelSelectionSchema.nullable().optional(),
  audio: connectionModelSelectionSchema.nullable().optional(),
});

export const saveEnterpriseModelDefaultsSchema = z.object({
  version: z.number().int().min(0),
  mode: z.enum(MODEL_DEFAULT_MODES),
  choices: z.object({
    chat: z.string().uuid().nullable(),
    reasoning: z.string().uuid().nullable(),
    vision: z.string().uuid().nullable(),
    image: z.string().uuid().nullable(),
    video: z.string().uuid().nullable().optional(),
    audio: z.string().uuid().nullable().optional(),
  }),
  selections: modelDefaultsSelectionsSchema.optional(),
});

export const savePlatformModelDefaultsSchema = z.object({
  choices: z
    .object({
      chat: z.string().uuid().nullable().optional(),
      reasoning: z.string().uuid().nullable().optional(),
      vision: z.string().uuid().nullable().optional(),
      image: z.string().uuid().nullable().optional(),
      video: z.string().uuid().nullable().optional(),
      audio: z.string().uuid().nullable().optional(),
    })
    .optional(),
  selections: modelDefaultsSelectionsSchema.optional(),
});

export const inferModelRequestSchema = z.object({
  providerId: z.string().uuid().optional(),
  routingPurpose: z.enum(['chat', 'reasoning', 'vision']).default('chat'),
  requestId: z
    .string()
    .trim()
    .min(1, '请提供 requestId')
    .max(120)
    .regex(/^[A-Za-z0-9._:-]+$/, 'requestId 仅支持字母、数字、点、下划线、冒号与连字符'),
  purpose: z.string().trim().min(1, '请填写调用用途').max(80),
  model: z.string().trim().min(1).max(120).optional(),
  systemPrompt: z.string().max(4000).optional(),
  prompt: z.string().trim().min(1, '请输入提示词').max(16000),
  maxTokens: z.number().int().min(1).max(8192).optional(),
  temperature: z.number().min(0).max(2).optional(),
});

/* --- M2-B: Campaigns, task leases, A09 review, A03 ledger, channel adapters & public landing --- */

export const createCampaignSchema = z.object({
  projectCode: z.string().trim().min(1, '请选择推广项目').max(64),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/, '活动标识需为 3–64 位小写字母、数字或连字符'),
  title: z.string().trim().min(2, '请填写活动标题').max(120),
  channel: z.string().trim().min(1, '请填写推广渠道').max(48),
  adapterMode: z.enum(CHANNEL_ADAPTER_MODES),
  contentFormat: z.enum(CONTENT_FORMATS).optional(),
  destinationUrl: safeHttpUrlSchema.optional(),
  targetAudience: z.string().trim().min(1, '请填写目标受众').max(200),
  brief: z.string().trim().min(4, '请填写活动简报').max(4000),
  citedEvidenceIds: z.array(z.string().uuid()).max(30).default([]),
  selectedSkillKeys: z.array(z.string().trim().min(1).max(64)).max(24).nullable().optional(),
  assigneeUserId: z.string().uuid().nullable().optional(),
  reviewerUserId: z.string().uuid().nullable().optional(),
  budgetUnits: z.number().int().min(1, '预算单位至少为 1').max(100_000).default(1),
});

export const updateCampaignAssignmentSchema = z.object({
  assigneeUserId: z.string().uuid().nullable().optional(),
  reviewerUserId: z.string().uuid().nullable().optional(),
});

export const updateCampaignSchema = z
  .object({
    title: z.string().trim().min(2, '请填写活动标题').max(120).optional(),
    brief: z.string().trim().min(4, '请填写活动简报').max(4000).optional(),
    targetAudience: z.string().trim().min(1, '请填写目标受众').max(200).optional(),
    channel: z.string().trim().min(1, '请填写推广渠道').max(48).optional(),
    contentFormat: z.enum(CONTENT_FORMATS).optional(),
    destinationUrl: safeHttpUrlSchema.nullable().optional(),
  })
  .refine(
    (data) =>
      data.title !== undefined ||
      data.brief !== undefined ||
      data.targetAudience !== undefined ||
      data.channel !== undefined ||
      data.contentFormat !== undefined ||
      data.destinationUrl !== undefined,
    { message: '请至少提供一项要修改的活动字段' },
  );
export type UpdateCampaignInput = z.infer<typeof updateCampaignSchema>;

export const generateCampaignSchema = z.object({
  providerId: z.string().uuid().optional(),
  asyncQueue: z.boolean().default(false),
  selectedSkillKeys: z.array(z.string().trim().min(1).max(64)).max(24).nullable().optional(),
});

export const submitCampaignRevisionSchema = z.object({
  headline: z.string().trim().min(2, '请填写修订标题').max(160),
  body: z.string().trim().min(1, '请填写修订正文').max(8000),
  citedEvidenceIds: z.array(z.string().uuid()).max(30).optional(),
  deliverablesJson: z.record(z.unknown()).optional(),
  summary: z.string().trim().max(300).optional(),
});

export const submitReviewVerdictSchema = z.object({
  reviewerActorId: z.string().uuid().optional(),
  decision: z.enum(REVIEW_DECISIONS),
  rationale: z.string().trim().min(2, '请填写至少 2 个字符的审查依据').max(1000),
  overrideGuardrails: z.boolean().optional(),
  overrideReason: z.string().trim().max(300).optional(),
});

export const publishCampaignSchema = z.object({
  executorActorId: z.string().uuid().optional(),
  note: z.string().trim().max(300).optional(),
});

export const backfillCampaignSchema = z.object({
  publishedUrl: z
    .string()
    .trim()
    .url('请填写有效的 http(s) 发布链接')
    .refine((v) => /^https?:\/\//.test(v), '发布链接必须以 http:// 或 https:// 开头'),
  externalPostId: z.string().trim().max(120).optional(),
  actualSpendUnits: z.number().int().min(0).max(1_000_000),
  notes: z.string().trim().max(500).optional(),
});

export const postLedgerEntrySchema = z.object({
  actionId: z.string().uuid('请提供有效的发布动作 ID'),
  accountantActorId: z.string().uuid().optional(),
  spendUnits: z.number().int().min(0).max(1_000_000),
  evidenceNote: z.string().trim().min(2, '请填写核算凭据说明').max(500),
});

export const reverseLedgerEntrySchema = z.object({
  accountantActorId: z.string().uuid().optional(),
  reason: z.string().trim().min(2, '请填写冲正原因').max(500),
});

export const adjustLedgerEntrySchema = z.object({
  accountantActorId: z.string().uuid().optional(),
  deltaSpendUnits: z.number().int().min(-1_000_000).max(1_000_000),
  attributedConversions: z.number().int().min(0).max(1_000_000).optional(),
  receiptSource: z.string().trim().min(1).max(80).optional(),
  externalReceiptId: z.string().trim().min(1).max(160).optional(),
  revenueConfirmed: z.boolean().optional(),
  allowPostStopSettlement: z.boolean().optional(),
  reason: z.string().trim().min(2, '请填写延迟回执调整原因').max(500),
});

export const publicConversionSchema = z.object({
  visitorKey: z.string().trim().min(1, '缺少访客去重标识').max(120),
  contactName: z.string().trim().min(1, '请填写联系人姓名').max(80),
  contactEmail: z.string().trim().email('请填写有效邮箱').max(160).transform((v) => v.toLowerCase()),
  organization: z.string().trim().max(120).optional(),
  consentAccepted: z.boolean(),
  utmSource: z.string().trim().max(120).optional(),
  utmMedium: z.string().trim().max(120).optional(),
  utmCampaign: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(1000).optional(),
});

/* --- M3: Portfolio revisit (A01), Research (A02), Handover (A06), Support/Repair/QA (A08+T01), Memory, Plugins --- */

export const runPortfolioReviewSchema = z.object({
  focusNote: z.string().trim().max(400).optional(),
  triggerCondition: z.string().trim().min(2, '请填写重评触发条件').max(300),
  revisitDelaySeconds: z.number().int().min(0).max(30 * 86400).default(0),
});

export const researchSourceSchema = z.object({
  url: z.string().trim().url('来源 URL 格式无效').max(500),
  title: z.string().trim().min(1, '请填写来源标题').max(200),
  publisher: z.string().trim().max(100).optional(),
});

export const createResearchReportSchema = z.object({
  projectCode: z.string().trim().min(1).max(64).nullable().optional(),
  topic: z.string().trim().min(2, '请填写研究主题').max(160),
  summary: z.string().trim().min(4, '请填写研究摘要').max(4000),
  sources: z.array(researchSourceSchema).min(1, '请至少提供一条来源').max(40),
  counterEvidence: z.string().trim().min(4, '请填写至少 4 个字符的反证说明').max(2000),
  uncertaintyNote: z.string().trim().min(4, '请填写至少 4 个字符的不确定性说明').max(2000),
});

export const createHandoverSchema = z.object({
  projectCode: z.string().trim().min(1, '请选择项目').max(64),
  customerName: z.string().trim().min(1, '请填写客户名称').max(120),
  stage: z.enum(HANDOVER_STAGES),
  amountUnits: z.number().int().min(0).max(100_000_000).default(0),
  evidenceSummary: z.string().trim().min(4, '请填写交接依据摘要').max(2000),
  initiatorActorId: z.string().uuid().optional(),
});

export const decideHandoverSchema = z.object({
  recipientActorId: z.string().uuid('请选择接收主体'),
  decision: z.enum(['accepted', 'rejected']),
  note: z.string().trim().min(2, '请填写至少 2 个字符的决定说明').max(500),
});

export const createSupportTicketSchema = z.object({
  projectCode: z.string().trim().min(1, '请选择项目').max(64),
  kind: z.enum(TICKET_KINDS),
  customerLabel: z.string().trim().min(1, '请填写客户标识').max(120),
  sanitizedCase: z.string().trim().min(4, '请填写脱敏原案说明').max(3000),
  triageActorId: z.string().uuid().optional(),
});

export const dispatchTicketRepairSchema = z.object({
  repairActorId: z.string().uuid().optional(),
  note: z.string().trim().max(400).optional(),
});

export const submitTicketRepairSchema = z.object({
  repairActorId: z.string().uuid().optional(),
  repairEvidence: z.string().trim().min(4, '请填写修复证据').max(2000),
  impactScope: z.string().trim().min(2, '请填写影响范围').max(1000),
  rollbackPlan: z.string().trim().min(4, '请填写回退方案').max(1000),
});

export const submitTicketQaSchema = z.object({
  qaActorId: z.string().uuid().optional(),
  passed: z.boolean(),
  qaNote: z.string().trim().min(2, '请填写独立质检结论').max(1000),
});

export const submitCustomerRetestSchema = z.object({
  confirmed: z.boolean(),
  customerSignoffName: z.string().trim().min(1, '请填写客户确认人').max(80),
  retestNote: z.string().trim().min(2, '请填写复验说明').max(1000),
  customerProofRef: z.string().trim().max(240).optional(),
  recordedByInternalProxy: z.boolean().optional(),
});

export const createMemorySchema = z.object({
  category: z.enum(MEMORY_CATEGORIES),
  projectCode: z.string().trim().min(1).max(64).nullable().optional(),
  roleKey: z.enum(AI_ROLE_KEYS).nullable().optional(),
  title: z.string().trim().min(2, '请填写经验标题').max(120),
  lessonText: z.string().trim().min(4, '请填写经验内容').max(3000),
  sourceRef: z.string().trim().max(200).optional(),
  applicableScope: z.string().trim().max(300).default(''),
  counterExample: z.string().trim().max(500).default(''),
  linkedEvidenceIds: z.array(z.string().uuid()).max(20).default([]),
  sourceCampaignId: z.string().uuid().nullable().optional(),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
  tier: z.enum(['core', 'archive']).optional(),
  supersedesId: z.string().uuid().nullable().optional(),
});

export const revokeMemorySchema = z.object({
  reason: z.string().trim().min(2, '请填写撤回原因').max(500),
});

export const togglePluginSchema = z.object({
  enabled: z.boolean(),
  reason: z.string().trim().min(2, '请填写启停原因').max(300),
});

export const registerCustomDutySchema = z.object({
  roleCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z][0-9]{2}$/, '扩展岗位编码格式如 A12 / A13 / A14'),
  dutyKey: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z][a-z0-9_]{1,40}$/, '职责键需为小写字母开头的字母/数字/下划线'),
  name: z.string().trim().min(1, '请填写职责名称').max(64),
  capability: z.string().trim().min(1, '请填写所需能力').max(48),
  requiredRight: z.string().trim().min(1, '请填写所需授权').max(48),
  independentKind: z.enum(INDEPENDENT_KINDS).nullable().default(null),
  outputSpec: z.string().trim().min(1, '请填写产出说明').max(200),
  acceptanceSpec: z.string().trim().min(1, '请填写验收标准').max(200),
});

/* --- REQ-015: Marketing Studio (product profile, AI ideas, rewrite, metrics, CTA clicks) --- */

export const productValuePropSchema = z.object({
  title: z.string().trim().min(1, '请填写卖点标题').max(80),
  detail: z.string().trim().min(1, '请填写卖点说明').max(400),
  proofHint: z.string().trim().max(120).optional(),
});

export const upsertProductProfileSchema = z.object({
  productName: z.string().trim().min(1, '请填写产品名称').max(80),
  tagline: z.string().trim().max(160).default(''),
  websiteUrl: safeHttpUrlSchema.default(''),
  downloadUrl: safeHttpUrlSchema.default(''),
  summary: z.string().trim().max(2000).default(''),
  targetAudiences: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  valueProps: z.array(productValuePropSchema).max(20).default([]),
  useCases: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  differentiators: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  ctaText: z.string().trim().max(80).default(''),
  brandTone: z.string().trim().max(160).default(''),
  forbiddenClaims: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
  operatingPrinciples: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  brandAccent: brandAccentSchema.optional(),
  brandDefaultTheme: z.enum(VISUAL_CARD_THEMES).optional(),
  brandFontStyle: brandFontStyleSchema.optional(),
});

/* --- REQ-050: Baseline Change Proposals (Plan / Apply separation) --- */

export const baselineProposalL1PatchSchema = z
  .object({
    productName: z.string().trim().min(1, '产品名称不能为空').max(80).optional(),
    tagline: z.string().trim().max(160).optional(),
    websiteUrl: safeHttpUrlSchema.optional(),
    downloadUrl: safeHttpUrlSchema.optional(),
    summary: z.string().trim().max(2000).optional(),
    targetAudiences: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
    valueProps: z.array(productValuePropSchema).max(20).optional(),
    useCases: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
    differentiators: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
    ctaText: z.string().trim().max(80).optional(),
    brandTone: z.string().trim().max(160).optional(),
    forbiddenClaims: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
    operatingPrinciples: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  })
  .strict();
export type BaselineProposalL1Patch = z.infer<typeof baselineProposalL1PatchSchema>;

export const baselineProposalEvidenceOpSchema = z
  .discriminatedUnion('op', [
    z.object({
      op: z.literal('create'),
      code: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z0-9][A-Z0-9_-]{1,47}$/, '证据编号需为 2–48 位大写字母、数字、下划线或连字符'),
      title: z.string().trim().min(1, '请填写证据标题').max(120),
      claimText: z.string().trim().min(1, '请填写证据主张或内容说明').max(4000),
      sourceType: z.enum(EVIDENCE_SOURCE_TYPES).default('document'),
      status: z.enum(EVIDENCE_WRITABLE_STATUSES).default('active'),
      projectCode: z.string().trim().min(1).max(64).nullable().optional(),
      createNewVersion: z.boolean().optional(),
      note: z.string().trim().max(500).optional(),
    }),
    z.object({
      op: z.literal('revise'),
      itemId: z.string().uuid('证据 ID 格式无效').optional(),
      code: z.string().trim().toUpperCase().max(48).optional(),
      title: z.string().trim().min(1, '请填写证据标题').max(120).optional(),
      claimText: z.string().trim().min(1, '请填写证据主张或内容说明').max(4000).optional(),
      sourceType: z.enum(EVIDENCE_SOURCE_TYPES).optional(),
      status: z.enum(EVIDENCE_WRITABLE_STATUSES).optional(),
      note: z.string().trim().max(500).optional(),
    }),
    z.object({
      op: z.literal('revoke'),
      itemId: z.string().uuid('证据 ID 格式无效').optional(),
      code: z.string().trim().toUpperCase().max(48).optional(),
      reason: z.string().trim().min(2, '请填写至少 2 个字符的撤回原因').max(500),
      note: z.string().trim().max(500).optional(),
    }),
  ])
  .superRefine((val, ctx) => {
    if ((val.op === 'revise' || val.op === 'revoke') && !val.itemId && !val.code) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: val.op === 'revise' ? '修订证据必须提供 itemId 或 code' : '撤回证据必须提供 itemId 或 code',
        path: ['code'],
      });
    }
  });
export type BaselineProposalEvidenceOp = z.infer<typeof baselineProposalEvidenceOpSchema>;

export const applyProductPresetSchema = z.object({
  preset: z.literal('airumo'),
});

export const extractProductProfileDraftSchema = z
  .object({
    sourceMode: z.enum(['text', 'url']).default('text'),
    sourceText: z.string().trim().max(16_000).optional(),
    sourceUrl: z.string().trim().max(500).optional(),
  })
  .refine(
    (v) =>
      (v.sourceMode === 'text' && Boolean(v.sourceText && v.sourceText.length >= 10)) ||
      (v.sourceMode === 'url' && Boolean(v.sourceUrl && v.sourceUrl.length >= 8)),
    { message: '请提供至少 10 字的产品资料文本，或填写有效的公开官网链接' },
  );

export const generateMarketingIdeasSchema = z.object({
  count: z.number().int().min(2).max(8).default(4),
  focusGoal: z.string().trim().max(300).optional(),
  channels: z.array(z.enum(CONTENT_FORMATS)).max(6).optional(),
  selectedSkillKeys: z.array(z.string().trim().min(1).max(64)).max(24).optional(),
});

export const rewriteCampaignSchema = z.object({
  instruction: z.string().trim().min(2, '请填写改写要求').max(500),
  stylePreset: z.enum(['shorter', 'xiaohongshu', 'professional', 'contrast', 'custom']).default('custom'),
  applyImmediately: z.boolean().default(false),
  selectedSkillKeys: z.array(z.string().trim().min(1).max(64)).max(24).optional(),
});

export const updateCampaignMetricsSchema = z.object({
  views: z.number().int().min(0).max(100_000_000),
  likes: z.number().int().min(0).max(100_000_000),
  bookmarks: z.number().int().min(0).max(100_000_000),
  comments: z.number().int().min(0).max(100_000_000),
  shares: z.number().int().min(0).max(100_000_000),
  manualClicks: z.number().int().min(0).max(100_000_000),
});

export const publicCtaClickSchema = z.object({
  visitorKey: z.string().trim().min(1, '缺少访客标识').max(120),
  targetUrl: safeHttpUrlSchema.optional(),
  utmSource: z.string().trim().max(120).optional(),
  utmMedium: z.string().trim().max(120).optional(),
  utmCampaign: z.string().trim().max(120).optional(),
});

/* --- REQ-016: Real Image Generation & Campaign Assets --- */

export const generateCampaignImageSchema = z.object({
  prompt: z.string().trim().min(2, '请输入配图提示词').max(2000),
  aspectRatio: z.enum(IMAGE_ASPECT_RATIOS).default('3:4'),
  providerId: z.string().uuid().optional(),
  setAsCover: z.boolean().default(true),
  referenceAssetId: z.string().uuid().optional().nullable(),
  referenceWorkspaceFileId: z.string().uuid().optional().nullable(),
  stylePresetId: z.string().trim().max(64).optional().nullable(),
  count: z.number().int().min(1).max(4).default(1),
});
