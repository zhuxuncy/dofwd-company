import { z } from 'zod';
import { IMAGE_ASPECT_RATIOS, type ImageAspectRatio } from './domains.js';

export interface VisualImageStylePreset {
  id: string;
  name: string;
  category: 'clean' | 'editorial' | 'product' | 'social';
  sceneHint: string;
  promptSuffix: string;
}

/**
 * 16 curated marketing image style presets shared by UI & `role_a04` visual skills.
 * Inspired by high-performing SaaS, Xiaohongshu & editorial cover art patterns.
 */
export const VISUAL_IMAGE_STYLE_PRESETS: readonly VisualImageStylePreset[] = [
  {
    id: 'liquid_glass',
    name: '浅色液态玻璃',
    category: 'clean',
    sceneHint: '通用科技产品封面 / 主视觉',
    promptSuffix: 'clean light frosted liquid glass layers, soft ambient studio daylight, minimalist modern SaaS aesthetic, generous negative space for title overlay, no text',
  },
  {
    id: 'minimal_studio',
    name: '极简白棚柔光',
    category: 'clean',
    sceneHint: '功能演示 / 硬件与软件概念',
    promptSuffix: 'minimalist white cyclorama studio photography, soft diffused directional light, crisp contact shadows, calm architectural composition, no text',
  },
  {
    id: 'pastel_desk',
    name: '莫兰迪浅色桌面',
    category: 'social',
    sceneHint: '小红书效率种草 / 办公日常',
    promptSuffix: 'overhead flatlay modern clean desk setup, soft pastel muted tones, warm natural window sunlight, uncluttered minimalist workspace, breathing room, no text',
  },
  {
    id: 'editorial_film',
    name: '杂志编辑胶片感',
    category: 'editorial',
    sceneHint: '品牌故事 / 公众号长文头图',
    promptSuffix: 'independent magazine editorial photography style, subtle organic grain, warm natural lighting, calm refined color palette, thoughtful framing, no text',
  },
  {
    id: 'swiss_geometry',
    name: '瑞士抽象几何',
    category: 'editorial',
    sceneHint: '方法论 / 框架拆解封面',
    promptSuffix: 'Swiss modernist abstract geometric composition, crisp grid-aligned matte paper planes, single indigo or cobalt accent against off-white background, no text',
  },
  {
    id: 'isometric_3d',
    name: '轻量 3D 等距插画',
    category: 'product',
    sceneHint: '流程串联 / 多端协同概念',
    promptSuffix: 'clean matte clay isometric 3D minimal illustration, soft global illumination, pastel blue and white palette, airy floating modular blocks, no text',
  },
  {
    id: 'dark_keynote',
    name: '极客深空发布',
    category: 'product',
    sceneHint: '重大版本发布 / B 站横版封面',
    promptSuffix: 'refined dark slate keynote stage background, subtle rim lighting, calm indigo and teal atmospheric glow, clean horizon line, no garish neon, no text',
  },
  {
    id: 'paper_craft',
    name: '温润纸张肌理',
    category: 'editorial',
    sceneHint: '理性评测 / 知乎深度答疑',
    promptSuffix: 'tactile cotton paper texture backdrop, soft architectural sunlight shadows, muted sage and sand accents, calm literary editorial atmosphere, no text',
  },
  {
    id: 'split_contrast',
    name: '左右对比意象',
    category: 'social',
    sceneHint: '以前 vs 现在 / 效率反差封面',
    promptSuffix: 'balanced diptych split composition contrasting cluttered warm gray side with serene airy organized light blue side, crisp visual metaphor, no text',
  },
  {
    id: 'gradient_mesh',
    name: '柔和极光渐变',
    category: 'clean',
    sceneHint: '万能文字底图（无干扰主体）',
    promptSuffix: 'subtle ultra-smooth ambient gradient mesh background, pearl white with soft sky blue and lavender mist, calm low-contrast wallpaper ideal for crisp typography overlay, no text',
  },
  {
    id: 'botanical_calm',
    name: '自然植物静物',
    category: 'social',
    sceneHint: '生活方式 / 轻盈专注主题',
    promptSuffix: 'minimalist calm still life with soft sunlit foliage shadow on warm ivory plaster wall, airy serene mood, clean negative space, no text',
  },
  {
    id: 'macro_prism',
    name: '通透棱镜折射',
    category: 'product',
    sceneHint: 'AI 智能 / 光感科技隐喻',
    promptSuffix: 'macro studio shot of a single optical clear glass prism casting a subtle soft blue refraction on matte white surface, ultra-clean luxury tech look, no text',
  },
  {
    id: 'duotone_print',
    name: '双色版画风',
    category: 'editorial',
    sceneHint: '观点表达 / 播客与专栏封面',
    promptSuffix: 'tasteful modern risograph duotone illustration, deep navy and muted coral on cream paper, clean bold shapes, generous margin, no text',
  },
  {
    id: 'architect_window',
    name: '晨光建筑空间',
    category: 'editorial',
    sceneHint: '团队协作 / 远程办公主题',
    promptSuffix: 'serene minimalist sunlit architectural interior, clean travertine and pale oak textures, calm morning shadows, wide airy framing, no text',
  },
  {
    id: 'blueprint_grid',
    name: '工程蓝图线稿',
    category: 'product',
    sceneHint: '架构拆解 / 开发者工具',
    promptSuffix: 'clean minimalist technical blueprint aesthetic on crisp off-white grid paper, fine slate-blue geometric drafting lines, subtle focal node, no text',
  },
  {
    id: 'warm_cafe',
    name: '暖阳手记氛围',
    category: 'social',
    sceneHint: '个人复盘 / 经验干货笔记',
    promptSuffix: 'soft morning sunlight falling across an open blank linen notebook and minimal ceramic cup on pale wood table, shallow depth of field, cozy productive mood, no text',
  },
] as const;

export const VISUAL_IMAGE_STYLE_PRESET_MAP = Object.fromEntries(
  VISUAL_IMAGE_STYLE_PRESETS.map((p) => [p.id, p]),
) as Record<string, VisualImageStylePreset>;

export const VISUAL_CARD_THEMES = ['editorial', 'swiss', 'glass', 'dark_tech'] as const;
export type VisualCardTheme = (typeof VISUAL_CARD_THEMES)[number];

export const VISUAL_CARD_THEME_META: ReadonlyArray<{
  id: VisualCardTheme;
  label: string;
  description: string;
}> = [
  { id: 'glass', label: '清爽浅色（Clean Light）', description: '浅灰蓝画布与扁平细边卡片，自动适配品牌主色' },
  { id: 'editorial', label: '杂志编辑风', description: '暖纸温润 · 适合观点与故事分享' },
  { id: 'swiss', label: '瑞士国际栅格', description: '秩序高对比 · 适合干货与对比拆解' },
  { id: 'dark_tech', label: '极客深空发布', description: '沉稳聚焦 · 适合版本发布与横版封面' },
];

export const VISUAL_CARD_LAYOUTS = [
  'cover',
  'bullet_list',
  'comparison',
  'quote',
  'screenshot_showcase',
  'cta',
  'editorial_cover',
  'bento_grid',
  'step_flow',
  'feature_spotlight',
  'promo_poster',
  'news_brief',
  'stat_highlight',
] as const;
export type VisualCardLayout = (typeof VISUAL_CARD_LAYOUTS)[number];

export const VISUAL_CARD_LAYOUT_META: ReadonlyArray<{
  id: VisualCardLayout;
  label: string;
}> = [
  { id: 'promo_poster', label: '推广海报' },
  { id: 'news_brief', label: '产品快讯' },
  { id: 'stat_highlight', label: '数据大字报' },
  { id: 'editorial_cover', label: '杂志主视觉封面' },
  { id: 'bento_grid', label: 'Bento 功能全景' },
  { id: 'step_flow', label: '步骤玩法流程' },
  { id: 'feature_spotlight', label: '功能结构拆解' },
  { id: 'cover', label: '封面主标题' },
  { id: 'bullet_list', label: '要点清单' },
  { id: 'comparison', label: '左右对比' },
  { id: 'quote', label: '观点金句' },
  { id: 'screenshot_showcase', label: '截图展示' },
  { id: 'cta', label: '结尾引导' },
];

export const VISUAL_CARD_ITEM_TONES = ['blue', 'lavender', 'pink', 'mint', 'neutral'] as const;
export type VisualCardItemTone = (typeof VISUAL_CARD_ITEM_TONES)[number];

export const visualCardItemSchema = z.object({
  title: z.string().trim().min(1, '请填写模块标题').max(40),
  description: z.string().trim().max(110).optional(),
  badge: z.string().trim().max(24).optional(),
  icon: z.string().trim().max(24).optional(),
  tone: z.enum(VISUAL_CARD_ITEM_TONES).optional(),
});
export type VisualCardItemInput = z.infer<typeof visualCardItemSchema>;

export const VISUAL_CARD_DIMENSIONS: Record<ImageAspectRatio, { width: number; height: number }> = {
  '3:4': { width: 1080, height: 1440 },
  '16:9': { width: 1600, height: 900 },
  '1:1': { width: 1080, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
  '4:3': { width: 1200, height: 900 },
};

export const BRAND_FONT_STYLES = ['modern_sans', 'editorial_serif', 'tech_mono'] as const;
export type BrandFontStyle = (typeof BRAND_FONT_STYLES)[number];

export const BRAND_FONT_STYLE_META: ReadonlyArray<{
  id: BrandFontStyle;
  label: string;
  description: string;
}> = [
  { id: 'modern_sans', label: '现代无衬线', description: '清爽利落 · 适合产品与效率种草' },
  { id: 'editorial_serif', label: '编辑人文', description: '温润典雅 · 适合观点长文与品牌故事' },
  { id: 'tech_mono', label: '极客科技', description: '秩序硬朗 · 适合开发者工具与版本发布' },
];

export const MAX_BRAND_SCREENSHOTS = 8;

export const brandFontStyleSchema = z.enum(BRAND_FONT_STYLES);

export const brandAccentSchema = z
  .string()
  .trim()
  .refine(
    (value) => value === '' || /^#[0-9a-fA-F]{6}$/.test(value),
    '品牌主色需为空或 6 位十六进制颜色，如 #4f46e5',
  );

export type BrandAssetKind = 'logo' | 'logo_dark' | 'screenshot';

export interface BrandLogoRecord {
  id: string;
  objectKey: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sourceUrl?: string;
  uploadedAt: string;
}

export interface BrandLogoView extends BrandLogoRecord {
  url: string;
}

export interface BrandScreenshotRecord {
  id: string;
  title: string;
  caption: string;
  sceneTags: string[];
  objectKey: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sourceUrl?: string;
  sourceEvidenceId?: string;
  uploadedAt: string;
}

export interface BrandScreenshotView extends BrandScreenshotRecord {
  url: string;
}

export interface DefaultHandoffSettings {
  defaultReviewerUserId?: string | null;
  defaultPublisherByPlatform?: Record<string, string>;
}

export const defaultHandoffSettingsSchema = z.object({
  defaultReviewerUserId: z.string().uuid().nullable().optional(),
  defaultPublisherByPlatform: z
    .record(z.string().trim().min(1).max(48), z.string().uuid())
    .optional(),
});

export const brandAssetUrlIngestSchema = z
  .object({
    kind: z.enum(['logo', 'logo_dark', 'screenshot']),
    imageUrl: z
      .string()
      .trim()
      .url('请填写有效的公开 HTTPS 图片链接')
      .max(1000)
      .refine((value) => {
        try {
          return new URL(value).protocol === 'https:';
        } catch {
          return false;
        }
      }, '仅支持 https:// 开头的公开图片链接')
      .optional(),
    evidenceFileId: z.string().uuid().optional(),
    title: z.string().trim().max(80).optional(),
    caption: z.string().trim().max(240).optional(),
    sceneTags: z.array(z.string().trim().min(1).max(24)).max(8).optional(),
  })
  .superRefine((data, ctx) => {
    const hasUrl = Boolean(data.imageUrl);
    const hasEvidence = Boolean(data.evidenceFileId);
    if (hasUrl === hasEvidence) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '请提供 imageUrl 或 evidenceFileId 中的一项',
      });
    }
    if (hasEvidence && data.kind !== 'screenshot') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '引用 L2 证据图片仅支持添加到产品截图库',
        path: ['kind'],
      });
    }
  });

export type BrandAssetUrlIngestInput = z.infer<typeof brandAssetUrlIngestSchema>;

export const updateBrandScreenshotSchema = z
  .object({
    title: z.string().trim().min(1, '请填写截图标题').max(80).optional(),
    caption: z.string().trim().max(240).optional(),
    sceneTags: z.array(z.string().trim().min(1).max(24)).max(8).optional(),
  })
  .refine(
    (data) => data.title !== undefined || data.caption !== undefined || data.sceneTags !== undefined,
    { message: '请至少提供一项要修改的截图信息' },
  );
export type UpdateBrandScreenshotInput = z.infer<typeof updateBrandScreenshotSchema>;

export const screenshotCropSchema = z
  .object({
    x: z.number().min(0).max(0.85),
    y: z.number().min(0).max(0.85),
    width: z.number().min(0.15).max(1),
    height: z.number().min(0.15).max(1),
  })
  .refine((v) => v.x + v.width <= 1.001 && v.y + v.height <= 1.001, {
    message: '截图裁切区域不能超出原图边界（x+width≤1 且 y+height≤1）',
  });
export type ScreenshotCropRect = z.infer<typeof screenshotCropSchema>;

export const SCREENSHOT_FIT_MODES = ['adaptive', 'cover', 'contain'] as const;
export type ScreenshotFitMode = (typeof SCREENSHOT_FIT_MODES)[number];

export const visualCardSlideSchema = z.object({
  layout: z.enum(VISUAL_CARD_LAYOUTS).default('bullet_list'),
  eyebrow: z.string().trim().max(40).optional(),
  title: z.string().trim().min(1, '请填写卡片标题').max(80),
  subtitle: z.string().trim().max(180).optional(),
  bullets: z.array(z.string().trim().min(1).max(120)).max(6).optional(),
  leftTitle: z.string().trim().max(40).optional(),
  leftItems: z.array(z.string().trim().min(1).max(80)).max(5).optional(),
  rightTitle: z.string().trim().max(40).optional(),
  rightItems: z.array(z.string().trim().min(1).max(80)).max(5).optional(),
  quoteAuthor: z.string().trim().max(40).optional(),
  footer: z.string().trim().max(60).optional(),
  backgroundAssetId: z.string().uuid().optional().nullable(),
  backgroundWorkspaceFileId: z.string().uuid().optional().nullable(),
  backgroundBrandAssetId: z.string().uuid().optional().nullable(),
  screenshotAssetId: z.string().uuid().optional().nullable(),
  screenshotWorkspaceFileId: z.string().uuid().optional().nullable(),
  screenshotBrandAssetId: z.string().uuid().optional().nullable(),
  screenshotCrop: screenshotCropSchema.optional().nullable(),
  screenshotFit: z.enum(SCREENSHOT_FIT_MODES).optional(),
  highlightWord: z.string().trim().max(18).optional(),
  tags: z.array(z.string().trim().min(1).max(20)).max(5).optional(),
  items: z.array(visualCardItemSchema).max(6).optional(),
  heroImageAssetId: z.string().uuid().optional().nullable(),
  heroImageWorkspaceFileId: z.string().uuid().optional().nullable(),
  heroImageBrandAssetId: z.string().uuid().optional().nullable(),
  statValue: z.string().trim().max(24).optional(),
  statLabel: z.string().trim().max(40).optional(),
  ctaText: z.string().trim().max(36).optional(),
  showPageNumber: z.boolean().optional(),
  pageNumber: z.number().int().min(1).max(99).optional(),
  pageTotal: z.number().int().min(1).max(99).optional(),
  storyboardSlotIndex: z.number().int().min(1).max(9).optional(),
});

export type VisualCardSlideInput = z.infer<typeof visualCardSlideSchema>;

export const renderVisualCardsSchema = z
  .object({
    theme: z.enum(VISUAL_CARD_THEMES).default('glass'),
    fontStyle: brandFontStyleSchema.optional(),
    aspectRatio: z.enum(IMAGE_ASPECT_RATIOS).default('3:4'),
    brandName: z.string().trim().max(40).optional(),
    brandAccent: z
      .string()
      .trim()
      .regex(/^#[0-9a-fA-F]{6}$/, '品牌强调色需为 6 位十六进制颜色，如 #4f46e5')
      .optional(),
    setFirstAsCover: z.boolean().default(true),
    showPageNumber: z.boolean().default(false),
    replaceAssetId: z.string().uuid().optional(),
    slides: z.array(visualCardSlideSchema).min(1, '至少需要 1 张卡片').max(8, '单次最多渲染 8 张卡片'),
  })
  .superRefine((data, ctx) => {
    if (data.replaceAssetId && data.slides.length !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '指定 replaceAssetId 单张原位替换时，slides 必须恰好包含 1 张卡片',
        path: ['slides'],
      });
    }
    data.slides.forEach((slide, idx) => {
      if (
        slide.pageNumber !== undefined &&
        slide.pageTotal !== undefined &&
        slide.pageNumber > slide.pageTotal
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `第 ${idx + 1} 张卡片的 pageNumber 不能大于 pageTotal`,
          path: ['slides', idx, 'pageNumber'],
        });
      }
    });
  });

export type RenderVisualCardsInput = z.infer<typeof renderVisualCardsSchema>;
