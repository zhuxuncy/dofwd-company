import { z } from 'zod';

export const PRODUCT_DEMO_LOGIN_STATUSES = [
  'never',
  'ok',
  'needs_human_verification',
  'auth_failed',
  'error',
] as const;
export type ProductDemoLoginStatus = (typeof PRODUCT_DEMO_LOGIN_STATUSES)[number];

export const productDemoLoginHintsSchema = z
  .object({
    usernameSelector: z.string().trim().max(180).optional(),
    passwordSelector: z.string().trim().max(180).optional(),
    submitSelector: z.string().trim().max(180).optional(),
    postLoginIndicator: z.string().trim().max(180).optional(),
  })
  .optional();
export type ProductDemoLoginHints = z.infer<NonNullable<typeof productDemoLoginHintsSchema>>;

export const createProductDemoAccountSchema = z.object({
  label: z.string().trim().min(1, '请填写账号备注名称').max(60),
  baseUrl: z.string().trim().min(8, '请填写产品入口地址').max(400),
  loginUrl: z.string().trim().max(400).optional().nullable(),
  extraAllowedHosts: z.array(z.string().trim().min(1).max(120)).max(6).optional(),
  username: z.string().trim().min(1, '请填写体验账号或邮箱').max(160),
  password: z.string().min(1, '请填写登录密码').max(256),
  loginHints: productDemoLoginHintsSchema,
  enabled: z.boolean().optional(),
});
export type CreateProductDemoAccountInput = z.infer<typeof createProductDemoAccountSchema>;

export const updateProductDemoAccountSchema = z.object({
  label: z.string().trim().min(1, '账号备注名称不能为空').max(60).optional(),
  baseUrl: z.string().trim().min(8).max(400).optional(),
  loginUrl: z.string().trim().max(400).optional().nullable(),
  extraAllowedHosts: z.array(z.string().trim().min(1).max(120)).max(6).optional(),
  username: z.string().trim().min(1).max(160).optional(),
  password: z.string().max(256).optional(),
  loginHints: productDemoLoginHintsSchema,
  enabled: z.boolean().optional(),
});
export type UpdateProductDemoAccountInput = z.infer<typeof updateProductDemoAccountSchema>;

export const productExploreActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('goto'),
    target: z.string().trim().min(1).max(500),
  }),
  z.object({
    type: z.literal('click'),
    text: z.string().trim().min(1).max(80).optional(),
    selector: z.string().trim().min(1).max(180).optional(),
  }),
  z.object({
    type: z.literal('fill_search'),
    value: z.string().trim().min(1).max(120),
    selector: z.string().trim().min(1).max(180).optional(),
  }),
  z.object({
    type: z.literal('scroll'),
    direction: z.enum(['down', 'up']).default('down'),
    amountPx: z.number().int().min(100).max(2400).optional(),
  }),
  z.object({
    type: z.literal('wait'),
    ms: z.number().int().min(100).max(3000).default(800),
  }),
  z.object({
    type: z.literal('capture'),
    label: z.string().trim().max(60).optional(),
  }),
]);
export type ProductExploreAction = z.infer<typeof productExploreActionSchema>;

export const productExploreInputSchema = z.object({
  accountId: z.string().uuid('accountId 必须是有效的 UUID'),
  startPath: z.string().trim().max(500).optional(),
  actions: z.array(productExploreActionSchema).max(10, '单次巡检最多执行 10 个步骤').optional(),
  maxTextChars: z.number().int().min(500).max(12_000).default(6000),
});
export type ProductExploreInput = z.infer<typeof productExploreInputSchema>;

/** Safe API projection — NEVER carries encrypted or plaintext credentials. */
export interface ProductDemoAccountView {
  id: string;
  enterpriseId: string;
  label: string;
  baseUrl: string;
  loginUrl: string | null;
  allowedHosts: string[];
  usernameHint: string;
  hasPassword: boolean;
  hasSavedSession: boolean;
  loginHints: ProductDemoLoginHints;
  enabled: boolean;
  lastLoginStatus: ProductDemoLoginStatus;
  lastLoginMessage: string | null;
  lastVerifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProductExploreCardItem {
  title: string;
  summary: string;
  tags: string[];
  href?: string;
}

export interface ProductExploreScreenshot {
  label: string;
  previewFilePath: string;
  sizeBytes: number;
}

export interface ProductExploreResult {
  accountId: string;
  accountLabel: string;
  finalUrl: string;
  pageTitle: string;
  authenticated: boolean;
  loginPerformed: boolean;
  actionLog: string[];
  navigationItems: string[];
  headings: string[];
  tabsAndButtons: string[];
  cards: ProductExploreCardItem[];
  inDomainLinks: Array<{ text: string; href: string }>;
  readableText: string;
  inspectionScreenshots: ProductExploreScreenshot[];
  usageWarning: string;
}
