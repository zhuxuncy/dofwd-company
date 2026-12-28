import {
  DomainError,
  MAX_BRAND_SCREENSHOTS,
  type BrandAssetKind,
  type BrandFontStyle,
  type BrandLogoRecord,
  type BrandLogoView,
  type BrandScreenshotRecord,
  type BrandScreenshotView,
  type ProductProfileData,
  type VisualCardTheme,
} from '@dofwd-company/contracts';
import {
  campaignConversions,
  campaignCtaClicks,
  campaigns,
  enterpriseProductProfiles,
  enterprises,
  evidenceItems,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { appendAuditLog } from './control-service.js';

export interface AirumoPresetSeed {
  profile: ProductProfileData;
  evidenceItems: Array<{
    code: string;
    title: string;
    claimText: string;
    sourceType: 'claim';
  }>;
}

/**
 * Built-in flagship product preset based on public information from https://airumo.cn/zh/.
 * Users can load this with one click to bootstrap an AIRumo marketing workspace,
 * or edit/replace every field to promote any other product.
 */
export function buildAirumoPresetProfile(): AirumoPresetSeed {
  return {
    profile: {
      productName: 'AIRumo',
      tagline: '人与 AI 的会话空间 —— 连接联系人、群聊与 AI，让日常沟通和工作自然继续',
      websiteUrl: 'https://airumo.cn/zh/',
      downloadUrl: 'https://airumo.cn/zh/',
      summary:
        'AIRumo 是一个专为个人与小团队打造的 AI 会话与协作空间。它将传统私聊、群聊话题、文件/收藏管理，以及 AI Agent 接入群聊协同融合进一个专注的桌面与多端工作环境中，避免在聊天软件与 AI 工具之间来回切换。',
      targetAudiences: [
        '每天同时使用微信/Slack 与多家 AI 工具的独立开发者与创作者',
        '希望让 AI 机器人直接进群参与讨论和协作的小型产品/运营团队',
        '注重专注桌面体验与资料留存效率的知识工作者',
        '需要统一管理私聊、群聊、文件收藏与 AI 对话的重度办公用户',
      ],
      valueProps: [
        {
          title: '一体化会话空间',
          detail: '在一个专注界面里同时管理联系人私聊、群聊与 AI 会话，沟通与任务自然衔接，不再割裂。',
          proofHint: 'EV-AIRUMO-01',
        },
        {
          title: 'AI Agent 接入群聊协作',
          detail: '不仅能 1:1 问 AI，还能把 AI Agent 引入群聊话题，与团队成员共同拆解任务、跟进结果。',
          proofHint: 'EV-AIRUMO-02',
        },
        {
          title: '文件、话题与收藏有序沉淀',
          detail: '支持群聊话题续聊（Thread）、附件查找、群文件与内容收藏，重要结论不再沉没在消息流里。',
          proofHint: 'EV-AIRUMO-01',
        },
        {
          title: '全平台桌面与 Web 支持',
          detail: '覆盖 macOS（Intel / Apple Silicon）、Windows、Linux 桌面客户端与 Web 端，并持续规划移动端入口。',
          proofHint: 'EV-AIRUMO-03',
        },
      ],
      useCases: [
        '产品/运营小组在群聊话题里 @AI Agent 一起头脑风暴、汇总需求与生成初稿',
        '独立开发者把日常资料、联系人沟通与 AI 编程/写作对话收拢到同一个桌面工作台',
        '远程协作团队沉淀群规则、附件文件与可复用的 AI 任务组合',
        '跨设备办公时通过桌面端或浏览器随时接续同一段工作会话',
      ],
      differentiators: [
        '不同于单一聊天机器人网页，AIRumo 让 AI 直接融入人与人的真实群聊与私聊工作流',
        '不同于臃肿的企业 OA/IM，以专注的个人与小团队桌面体验为核心，上手轻快',
        '支持按实际运行环境接入多样化 AI Agent，协作方式开放且可扩展',
      ],
      ctaText: '免费下载桌面端 / 体验 Web 端',
      brandTone: '克制专业、场景导向、真诚具体，少用空洞营销口号',
      forbiddenClaims: ['世界第一', '绝对零错误', '保证暴涨', '完全替代人类', '永久免费承诺'],
      operatingPrinciples: [
        '真实体验优先于噱头宣传，未验证能力标“规划中”或“待补证”',
        '先小规模试水验证点击与留资，再扩大投放或批量产稿',
        '任何对外主张不得与官网当前公开信息冲突',
      ],
    },
    evidenceItems: [
      {
        code: 'EV-AIRUMO-01',
        title: '一体化会话与文件管理能力',
        claimText:
          '依据 AIRumo 官网公开介绍（airumo.cn/zh/）：AIRumo 是「人与 AI 的会话空间」，融合联系人私聊、群聊话题续聊、消息搜索、附件/群文件及收藏管理。',
        sourceType: 'claim',
      },
      {
        code: 'EV-AIRUMO-02',
        title: '群聊 AI Agent 接入与协同',
        claimText:
          '依据 AIRumo 帮助中心公开说明：支持按运行环境接入具备执行能力的 AI Agent，并引入群聊话题中实现多人与 AI 共同协作与任务结果查看。',
        sourceType: 'claim',
      },
      {
        code: 'EV-AIRUMO-03',
        title: '多端客户端支持范围',
        claimText:
          '依据 AIRumo 下载页公开信息：提供 macOS（Intel / Apple Silicon）、Windows (x64)、Linux (x64 AppImage) 桌面端及 Web 端入口；移动端开放状态以官网下载页为准。',
        sourceType: 'claim',
      },
    ],
  };
}

export function buildBrandAssetProxyUrl(enterpriseId: string, assetId: string): string {
  return `/api/enterprises/${enterpriseId}/product-profile/brand-assets/${assetId}`;
}

export function assertBrandAssetObjectKeyBelongsToEnterprise(
  objectKey: string,
  enterpriseId: string,
): void {
  const expectedPrefix = `enterprises/${enterpriseId}/brand-assets/`;
  if (!objectKey.startsWith(expectedPrefix) || objectKey.includes('..') || objectKey.includes('\\')) {
    throw new DomainError('FORBIDDEN', '品牌资产存储路径越权或不合法', {
      operation: 'product_profile.brand_asset',
      field: 'objectKey',
    });
  }
}

export interface ProductProfileView {
  enterpriseId: string;
  productName: string;
  tagline: string;
  websiteUrl: string;
  downloadUrl: string;
  summary: string;
  targetAudiences: string[];
  valueProps: ProductProfileData['valueProps'];
  useCases: string[];
  differentiators: string[];
  ctaText: string;
  brandTone: string;
  forbiddenClaims: string[];
  operatingPrinciples: string[];
  brandAccent: string;
  brandDefaultTheme: VisualCardTheme;
  brandFontStyle: BrandFontStyle;
  brandLogo: BrandLogoView | null;
  brandLogoDark: BrandLogoView | null;
  brandScreenshots: BrandScreenshotView[];
  updatedAt: Date;
}

export interface BrandVisualAssetLookupResult {
  id: string;
  kind: BrandAssetKind;
  objectKey: string;
  mimeType: string;
  filename: string;
  sizeBytes: number;
  title?: string;
  caption?: string;
  sceneTags?: string[];
  sourceUrl?: string;
  sourceEvidenceId?: string;
}

function toLogoView(enterpriseId: string, record: BrandLogoRecord | null | undefined): BrandLogoView | null {
  if (!record) return null;
  return {
    ...record,
    url: buildBrandAssetProxyUrl(enterpriseId, record.id),
  };
}

function toScreenshotViews(
  enterpriseId: string,
  records: BrandScreenshotRecord[] | null | undefined,
): BrandScreenshotView[] {
  if (!Array.isArray(records)) return [];
  return records.map((item) => ({
    ...item,
    sceneTags: Array.isArray(item.sceneTags) ? item.sceneTags : [],
    url: buildBrandAssetProxyUrl(enterpriseId, item.id),
  }));
}

function normalizeSceneTags(raw: string[] | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const tag of raw) {
    const cleaned = tag.trim().slice(0, 24);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
    if (result.length >= 8) break;
  }
  return result;
}

function formatProfileRow(row: typeof enterpriseProductProfiles.$inferSelect): ProductProfileView {
  return {
    enterpriseId: row.enterpriseId,
    productName: row.productName,
    tagline: row.tagline,
    websiteUrl: row.websiteUrl,
    downloadUrl: row.downloadUrl,
    summary: row.summary,
    targetAudiences: row.targetAudiencesJson ?? [],
    valueProps: row.valuePropsJson ?? [],
    useCases: row.useCasesJson ?? [],
    differentiators: row.differentiatorsJson ?? [],
    ctaText: row.ctaText,
    brandTone: row.brandTone,
    forbiddenClaims: row.forbiddenClaimsJson ?? [],
    operatingPrinciples: row.operatingPrinciplesJson ?? [],
    brandAccent: row.brandAccent ?? '',
    brandDefaultTheme: (row.brandDefaultTheme || 'glass') as VisualCardTheme,
    brandFontStyle: (row.brandFontStyle || 'modern_sans') as BrandFontStyle,
    brandLogo: toLogoView(row.enterpriseId, row.brandLogoJson),
    brandLogoDark: toLogoView(row.enterpriseId, row.brandLogoDarkJson),
    brandScreenshots: toScreenshotViews(row.enterpriseId, row.brandScreenshotsJson),
    updatedAt: row.updatedAt,
  };
}

type DbTx = Parameters<Parameters<AppDatabase['transaction']>[0]>[0];

// Ensures a profile row exists before locking so brand assets can be uploaded before first profile save.
async function ensureProductProfileRowLockedInTx(
  tx: DbTx,
  enterpriseId: string,
  userId: string,
): Promise<typeof enterpriseProductProfiles.$inferSelect> {
  const [ent] = await tx
    .select({ name: enterprises.name })
    .from(enterprises)
    .where(eq(enterprises.id, enterpriseId));
  if (!ent) {
    throw new DomainError('NOT_FOUND', 'AI 公司不存在', { operation: 'product_profile.ensure' });
  }

  await tx
    .insert(enterpriseProductProfiles)
    .values({
      enterpriseId,
      productName: ent.name,
      updatedByUserId: userId,
    })
    .onConflictDoNothing({ target: enterpriseProductProfiles.enterpriseId });

  await tx.execute(
    sql`SELECT enterprise_id FROM enterprise_product_profiles WHERE enterprise_id = ${enterpriseId} FOR UPDATE`,
  );

  const [row] = await tx
    .select()
    .from(enterpriseProductProfiles)
    .where(eq(enterpriseProductProfiles.enterpriseId, enterpriseId));
  if (!row) {
    throw new DomainError('PERMANENT_FAILURE', '初始化产品档案失败', {
      operation: 'product_profile.ensure',
    });
  }
  return row;
}

export async function getProductProfile(db: AppDatabase, enterpriseId: string): Promise<ProductProfileView | null> {
  const [row] = await db
    .select()
    .from(enterpriseProductProfiles)
    .where(eq(enterpriseProductProfiles.enterpriseId, enterpriseId));
  return row ? formatProfileRow(row) : null;
}

export async function upsertProductProfile(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    profile: ProductProfileData & {
      brandAccent?: string;
      brandDefaultTheme?: VisualCardTheme;
      brandFontStyle?: BrandFontStyle;
    };
  },
): Promise<ProductProfileView> {
  const now = new Date();
  return db.transaction(async (tx) => {
    const updateSet: Partial<typeof enterpriseProductProfiles.$inferInsert> = {
      productName: input.profile.productName,
      tagline: input.profile.tagline,
      websiteUrl: input.profile.websiteUrl,
      downloadUrl: input.profile.downloadUrl,
      summary: input.profile.summary,
      targetAudiencesJson: input.profile.targetAudiences,
      valuePropsJson: input.profile.valueProps,
      useCasesJson: input.profile.useCases,
      differentiatorsJson: input.profile.differentiators,
      ctaText: input.profile.ctaText,
      brandTone: input.profile.brandTone,
      forbiddenClaimsJson: input.profile.forbiddenClaims,
      operatingPrinciplesJson: input.profile.operatingPrinciples ?? [],
      updatedByUserId: input.userId,
      updatedAt: now,
    };
    // Preserve existing brand visual preferences when older callers omit these optional fields.
    if (input.profile.brandAccent !== undefined) {
      updateSet.brandAccent = input.profile.brandAccent;
    }
    if (input.profile.brandDefaultTheme !== undefined) {
      updateSet.brandDefaultTheme = input.profile.brandDefaultTheme;
    }
    if (input.profile.brandFontStyle !== undefined) {
      updateSet.brandFontStyle = input.profile.brandFontStyle;
    }

    const [saved] = await tx
      .insert(enterpriseProductProfiles)
      .values({
        enterpriseId: input.enterpriseId,
        productName: input.profile.productName,
        tagline: input.profile.tagline,
        websiteUrl: input.profile.websiteUrl,
        downloadUrl: input.profile.downloadUrl,
        summary: input.profile.summary,
        targetAudiencesJson: input.profile.targetAudiences,
        valuePropsJson: input.profile.valueProps,
        useCasesJson: input.profile.useCases,
        differentiatorsJson: input.profile.differentiators,
        ctaText: input.profile.ctaText,
        brandTone: input.profile.brandTone,
        forbiddenClaimsJson: input.profile.forbiddenClaims,
        operatingPrinciplesJson: input.profile.operatingPrinciples ?? [],
        brandAccent: input.profile.brandAccent ?? '',
        brandDefaultTheme: input.profile.brandDefaultTheme ?? 'glass',
        brandFontStyle: input.profile.brandFontStyle ?? 'modern_sans',
        updatedByUserId: input.userId,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: enterpriseProductProfiles.enterpriseId,
        set: updateSet,
      })
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'product_profile.updated',
      targetType: 'product_profile',
      targetId: input.enterpriseId,
      outcome: 'allowed',
      metadata: {
        productName: input.profile.productName,
        valuePropCount: input.profile.valueProps.length,
        brandDefaultTheme: saved?.brandDefaultTheme,
        brandFontStyle: saved?.brandFontStyle,
      },
    });

    return formatProfileRow(saved!);
  });
}

export async function saveBrandLogoAsset(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    variant: 'logo' | 'logo_dark';
    asset: {
      id: string;
      objectKey: string;
      filename: string;
      mimeType: string;
      sizeBytes: number;
      sourceUrl?: string;
    };
  },
): Promise<{
  asset: BrandLogoView;
  replacedObjectKey: string | null;
  profile: ProductProfileView;
}> {
  assertBrandAssetObjectKeyBelongsToEnterprise(input.asset.objectKey, input.enterpriseId);
  const now = new Date();
  const record: BrandLogoRecord = {
    id: input.asset.id,
    objectKey: input.asset.objectKey,
    filename: input.asset.filename,
    mimeType: input.asset.mimeType,
    sizeBytes: input.asset.sizeBytes,
    ...(input.asset.sourceUrl ? { sourceUrl: input.asset.sourceUrl } : {}),
    uploadedAt: now.toISOString(),
  };

  return db.transaction(async (tx) => {
    const existing = await ensureProductProfileRowLockedInTx(tx, input.enterpriseId, input.userId);
    const replacedObjectKey =
      input.variant === 'logo'
        ? (existing.brandLogoJson?.objectKey ?? null)
        : (existing.brandLogoDarkJson?.objectKey ?? null);

    const [updated] = await tx
      .update(enterpriseProductProfiles)
      .set({
        ...(input.variant === 'logo' ? { brandLogoJson: record } : { brandLogoDarkJson: record }),
        updatedByUserId: input.userId,
        updatedAt: now,
      })
      .where(eq(enterpriseProductProfiles.enterpriseId, input.enterpriseId))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'product_profile.brand_logo_saved',
      targetType: 'brand_asset',
      targetId: record.id,
      outcome: 'allowed',
      metadata: {
        variant: input.variant,
        filename: record.filename,
        sizeBytes: record.sizeBytes,
        hasSourceUrl: Boolean(record.sourceUrl),
      },
    });

    return {
      asset: {
        ...record,
        url: buildBrandAssetProxyUrl(input.enterpriseId, record.id),
      },
      replacedObjectKey,
      profile: formatProfileRow(updated!),
    };
  });
}

export async function saveBrandScreenshotAsset(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    asset: {
      id: string;
      title: string;
      caption?: string;
      sceneTags?: string[];
      objectKey: string;
      filename: string;
      mimeType: string;
      sizeBytes: number;
      sourceUrl?: string;
      sourceEvidenceId?: string;
    };
  },
): Promise<{
  asset: BrandScreenshotView;
  profile: ProductProfileView;
}> {
  assertBrandAssetObjectKeyBelongsToEnterprise(input.asset.objectKey, input.enterpriseId);
  const now = new Date();
  const title = input.asset.title.trim() || input.asset.filename;
  const caption = input.asset.caption?.trim() ?? '';
  const sceneTags = normalizeSceneTags(input.asset.sceneTags);

  const record: BrandScreenshotRecord = {
    id: input.asset.id,
    title,
    caption,
    sceneTags,
    objectKey: input.asset.objectKey,
    filename: input.asset.filename,
    mimeType: input.asset.mimeType,
    sizeBytes: input.asset.sizeBytes,
    ...(input.asset.sourceUrl ? { sourceUrl: input.asset.sourceUrl } : {}),
    ...(input.asset.sourceEvidenceId ? { sourceEvidenceId: input.asset.sourceEvidenceId } : {}),
    uploadedAt: now.toISOString(),
  };

  return db.transaction(async (tx) => {
    const existing = await ensureProductProfileRowLockedInTx(tx, input.enterpriseId, input.userId);
    const currentList = Array.isArray(existing.brandScreenshotsJson) ? existing.brandScreenshotsJson : [];
    if (currentList.length >= MAX_BRAND_SCREENSHOTS) {
      throw new DomainError(
        'CONFLICT',
        `产品截图库最多保存 ${MAX_BRAND_SCREENSHOTS} 张，请先删除旧截图再添加`,
        { operation: 'product_profile.brand_screenshot.save', field: 'brandScreenshots' },
      );
    }

    const nextList = [...currentList, record];
    const [updated] = await tx
      .update(enterpriseProductProfiles)
      .set({
        brandScreenshotsJson: nextList,
        updatedByUserId: input.userId,
        updatedAt: now,
      })
      .where(eq(enterpriseProductProfiles.enterpriseId, input.enterpriseId))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'product_profile.brand_screenshot_saved',
      targetType: 'brand_asset',
      targetId: record.id,
      outcome: 'allowed',
      metadata: {
        title: record.title,
        sceneTags: record.sceneTags,
        filename: record.filename,
        sizeBytes: record.sizeBytes,
        sourceEvidenceId: record.sourceEvidenceId ?? null,
      },
    });

    return {
      asset: {
        ...record,
        url: buildBrandAssetProxyUrl(input.enterpriseId, record.id),
      },
      profile: formatProfileRow(updated!),
    };
  });
}

export async function updateBrandScreenshotAsset(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    assetId: string;
    title?: string;
    caption?: string;
    sceneTags?: string[];
  },
): Promise<{ asset: BrandScreenshotView; profile: ProductProfileView }> {
  const now = new Date();
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT enterprise_id FROM enterprise_product_profiles WHERE enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const [existing] = await tx
      .select()
      .from(enterpriseProductProfiles)
      .where(eq(enterpriseProductProfiles.enterpriseId, input.enterpriseId));
    if (!existing) {
      throw new DomainError('NOT_FOUND', '未找到该品牌截图资产', {
        operation: 'product_profile.brand_screenshot.update',
      });
    }

    const currentList = Array.isArray(existing.brandScreenshotsJson) ? existing.brandScreenshotsJson : [];
    const targetIndex = currentList.findIndex((item) => item.id === input.assetId);
    if (targetIndex === -1) {
      throw new DomainError('NOT_FOUND', '未找到该品牌截图资产', {
        operation: 'product_profile.brand_screenshot.update',
      });
    }

    const current = currentList[targetIndex]!;
    const updatedRecord: BrandScreenshotRecord = {
      ...current,
      title: input.title !== undefined ? input.title.trim() : current.title,
      caption: input.caption !== undefined ? input.caption.trim() : current.caption,
      sceneTags: input.sceneTags !== undefined ? normalizeSceneTags(input.sceneTags) : (current.sceneTags ?? []),
    };
    const nextList = [...currentList];
    nextList[targetIndex] = updatedRecord;

    const [updated] = await tx
      .update(enterpriseProductProfiles)
      .set({
        brandScreenshotsJson: nextList,
        updatedByUserId: input.userId,
        updatedAt: now,
      })
      .where(eq(enterpriseProductProfiles.enterpriseId, input.enterpriseId))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'product_profile.brand_screenshot_updated',
      targetType: 'brand_asset',
      targetId: updatedRecord.id,
      outcome: 'allowed',
      metadata: {
        title: updatedRecord.title,
        sceneTags: updatedRecord.sceneTags,
      },
    });

    return {
      asset: {
        ...updatedRecord,
        url: buildBrandAssetProxyUrl(input.enterpriseId, updatedRecord.id),
      },
      profile: formatProfileRow(updated!),
    };
  });
}

export async function deleteBrandVisualAsset(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    assetId: string;
  },
): Promise<{
  deleted: { id: string; kind: BrandAssetKind; objectKey: string };
  profile: ProductProfileView;
}> {
  const now = new Date();
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT enterprise_id FROM enterprise_product_profiles WHERE enterprise_id = ${input.enterpriseId} FOR UPDATE`,
    );
    const [existing] = await tx
      .select()
      .from(enterpriseProductProfiles)
      .where(eq(enterpriseProductProfiles.enterpriseId, input.enterpriseId));
    if (!existing) {
      throw new DomainError('NOT_FOUND', '未找到该品牌视觉资产', {
        operation: 'product_profile.brand_asset.delete',
      });
    }

    let deleted: { id: string; kind: BrandAssetKind; objectKey: string } | null = null;
    const patch: Partial<typeof enterpriseProductProfiles.$inferInsert> = {
      updatedByUserId: input.userId,
      updatedAt: now,
    };

    if (existing.brandLogoJson?.id === input.assetId) {
      deleted = { id: existing.brandLogoJson.id, kind: 'logo', objectKey: existing.brandLogoJson.objectKey };
      patch.brandLogoJson = null;
    } else if (existing.brandLogoDarkJson?.id === input.assetId) {
      deleted = {
        id: existing.brandLogoDarkJson.id,
        kind: 'logo_dark',
        objectKey: existing.brandLogoDarkJson.objectKey,
      };
      patch.brandLogoDarkJson = null;
    } else {
      const currentList = Array.isArray(existing.brandScreenshotsJson) ? existing.brandScreenshotsJson : [];
      const target = currentList.find((item) => item.id === input.assetId);
      if (target) {
        deleted = { id: target.id, kind: 'screenshot', objectKey: target.objectKey };
        patch.brandScreenshotsJson = currentList.filter((item) => item.id !== input.assetId);
      }
    }

    if (!deleted) {
      throw new DomainError('NOT_FOUND', '未找到该品牌视觉资产', {
        operation: 'product_profile.brand_asset.delete',
      });
    }

    const [updated] = await tx
      .update(enterpriseProductProfiles)
      .set(patch)
      .where(eq(enterpriseProductProfiles.enterpriseId, input.enterpriseId))
      .returning();

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'product_profile.brand_asset_deleted',
      targetType: 'brand_asset',
      targetId: deleted.id,
      outcome: 'allowed',
      metadata: { kind: deleted.kind },
    });

    return {
      deleted,
      profile: formatProfileRow(updated!),
    };
  });
}

export async function getBrandVisualAssetForEnterprise(
  db: AppDatabase,
  enterpriseId: string,
  assetId: string,
): Promise<BrandVisualAssetLookupResult> {
  const [row] = await db
    .select({
      enterpriseId: enterpriseProductProfiles.enterpriseId,
      brandLogoJson: enterpriseProductProfiles.brandLogoJson,
      brandLogoDarkJson: enterpriseProductProfiles.brandLogoDarkJson,
      brandScreenshotsJson: enterpriseProductProfiles.brandScreenshotsJson,
    })
    .from(enterpriseProductProfiles)
    .where(eq(enterpriseProductProfiles.enterpriseId, enterpriseId));

  if (!row) {
    throw new DomainError('NOT_FOUND', '品牌视觉资产不存在', {
      operation: 'product_profile.brand_asset.get',
    });
  }

  if (row.brandLogoJson?.id === assetId) {
    assertBrandAssetObjectKeyBelongsToEnterprise(row.brandLogoJson.objectKey, enterpriseId);
    return {
      id: row.brandLogoJson.id,
      kind: 'logo',
      objectKey: row.brandLogoJson.objectKey,
      mimeType: row.brandLogoJson.mimeType,
      filename: row.brandLogoJson.filename,
      sizeBytes: row.brandLogoJson.sizeBytes,
      ...(row.brandLogoJson.sourceUrl ? { sourceUrl: row.brandLogoJson.sourceUrl } : {}),
    };
  }

  if (row.brandLogoDarkJson?.id === assetId) {
    assertBrandAssetObjectKeyBelongsToEnterprise(row.brandLogoDarkJson.objectKey, enterpriseId);
    return {
      id: row.brandLogoDarkJson.id,
      kind: 'logo_dark',
      objectKey: row.brandLogoDarkJson.objectKey,
      mimeType: row.brandLogoDarkJson.mimeType,
      filename: row.brandLogoDarkJson.filename,
      sizeBytes: row.brandLogoDarkJson.sizeBytes,
      ...(row.brandLogoDarkJson.sourceUrl ? { sourceUrl: row.brandLogoDarkJson.sourceUrl } : {}),
    };
  }

  const screenshots = Array.isArray(row.brandScreenshotsJson) ? row.brandScreenshotsJson : [];
  const screenshot = screenshots.find((item) => item.id === assetId);
  if (screenshot) {
    assertBrandAssetObjectKeyBelongsToEnterprise(screenshot.objectKey, enterpriseId);
    return {
      id: screenshot.id,
      kind: 'screenshot',
      objectKey: screenshot.objectKey,
      mimeType: screenshot.mimeType,
      filename: screenshot.filename,
      sizeBytes: screenshot.sizeBytes,
      title: screenshot.title,
      caption: screenshot.caption,
      sceneTags: Array.isArray(screenshot.sceneTags) ? screenshot.sceneTags : [],
      ...(screenshot.sourceUrl ? { sourceUrl: screenshot.sourceUrl } : {}),
      ...(screenshot.sourceEvidenceId ? { sourceEvidenceId: screenshot.sourceEvidenceId } : {}),
    };
  }

  throw new DomainError('NOT_FOUND', '品牌视觉资产不存在', {
    operation: 'product_profile.brand_asset.get',
  });
}

export async function applyAirumoPreset(
  db: AppDatabase,
  enterpriseId: string,
  userId: string,
) {
  const preset = buildAirumoPresetProfile();
  const now = new Date();
  return db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(enterpriseProductProfiles)
      .values({
        enterpriseId,
        productName: preset.profile.productName,
        tagline: preset.profile.tagline,
        websiteUrl: preset.profile.websiteUrl,
        downloadUrl: preset.profile.downloadUrl,
        summary: preset.profile.summary,
        targetAudiencesJson: preset.profile.targetAudiences,
        valuePropsJson: preset.profile.valueProps,
        useCasesJson: preset.profile.useCases,
        differentiatorsJson: preset.profile.differentiators,
        ctaText: preset.profile.ctaText,
        brandTone: preset.profile.brandTone,
        forbiddenClaimsJson: preset.profile.forbiddenClaims,
        operatingPrinciplesJson: preset.profile.operatingPrinciples ?? [],
        updatedByUserId: userId,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: enterpriseProductProfiles.enterpriseId,
        set: {
          productName: preset.profile.productName,
          tagline: preset.profile.tagline,
          websiteUrl: preset.profile.websiteUrl,
          downloadUrl: preset.profile.downloadUrl,
          summary: preset.profile.summary,
          targetAudiencesJson: preset.profile.targetAudiences,
          valuePropsJson: preset.profile.valueProps,
          useCasesJson: preset.profile.useCases,
          differentiatorsJson: preset.profile.differentiators,
          ctaText: preset.profile.ctaText,
          brandTone: preset.profile.brandTone,
          forbiddenClaimsJson: preset.profile.forbiddenClaims,
          operatingPrinciplesJson: preset.profile.operatingPrinciples ?? [],
          updatedByUserId: userId,
          updatedAt: now,
        },
      })
      .returning();

    const presetCodes = preset.evidenceItems.map((e) => e.code);
    const existingRows = await tx
      .select({ code: evidenceItems.code })
      .from(evidenceItems)
      .where(and(eq(evidenceItems.enterpriseId, enterpriseId), inArray(evidenceItems.code, presetCodes)));
    const existingCodes = new Set(existingRows.map((r) => r.code));

    let seededEvidenceCount = 0;
    for (const item of preset.evidenceItems) {
      if (existingCodes.has(item.code)) continue;
      await tx.insert(evidenceItems).values({
        enterpriseId,
        projectCode: null,
        code: item.code,
        version: 1,
        title: item.title,
        claimText: item.claimText,
        sourceType: item.sourceType,
        status: 'active',
        createdByUserId: userId,
      });
      seededEvidenceCount += 1;
    }

    await appendAuditLog(tx, {
      enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: userId,
      action: 'product_profile.preset_applied',
      targetType: 'product_profile',
      targetId: enterpriseId,
      outcome: 'allowed',
      metadata: { preset: 'airumo', seededEvidenceCount },
    });

    return {
      profile: formatProfileRow(saved!),
      seededEvidenceCount,
    };
  });
}

function readMetricsNumber(metrics: Record<string, unknown> | null, key: string): number {
  const raw = metrics?.[key];
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
}

const FORMAT_BUCKET_ALIASES: Record<string, string> = {
  xiaohongshu_graphic_text: 'xiaohongshu',
  xiaohongshu_note: 'xiaohongshu',
};

function normalizeFormatBucket(raw: string | null | undefined): string {
  const key = (raw ?? '').trim();
  if (!key) return 'other';
  return FORMAT_BUCKET_ALIASES[key] ?? key;
}

export async function getMarketingAnalytics(db: AppDatabase, enterpriseId: string) {
  const [campaignRows, conversionAggs, clickAggs, recentLeadRows] = await Promise.all([
    db
      .select({
        id: campaigns.id,
        title: campaigns.title,
        slug: campaigns.slug,
        channel: campaigns.channel,
        contentFormat: campaigns.contentFormat,
        adapterMode: campaigns.adapterMode,
        status: campaigns.status,
        metricsJson: campaigns.metricsJson,
        publishedAt: campaigns.publishedAt,
      })
      .from(campaigns)
      .where(and(eq(campaigns.enterpriseId, enterpriseId), isNull(campaigns.archivedAt))),
    db
      .select({ campaignId: campaignConversions.campaignId, total: sql<number>`count(*)` })
      .from(campaignConversions)
      .where(eq(campaignConversions.enterpriseId, enterpriseId))
      .groupBy(campaignConversions.campaignId),
    db
      .select({ campaignId: campaignCtaClicks.campaignId, total: sql<number>`count(*)` })
      .from(campaignCtaClicks)
      .where(eq(campaignCtaClicks.enterpriseId, enterpriseId))
      .groupBy(campaignCtaClicks.campaignId),
    db
      .select({
        id: campaignConversions.id,
        campaignId: campaignConversions.campaignId,
        contactName: campaignConversions.contactName,
        contactEmail: campaignConversions.contactEmail,
        organization: campaignConversions.organization,
        notes: campaignConversions.notes,
        utmSource: campaignConversions.utmSource,
        utmMedium: campaignConversions.utmMedium,
        utmCampaign: campaignConversions.utmCampaign,
        createdAt: campaignConversions.createdAt,
      })
      .from(campaignConversions)
      .where(eq(campaignConversions.enterpriseId, enterpriseId))
      .orderBy(desc(campaignConversions.createdAt))
      .limit(50),
  ]);

  const activeCampaignIds = new Set(campaignRows.map((c) => c.id));
  const conversionMap = new Map(conversionAggs.map((r) => [r.campaignId, Number(r.total)]));
  const clickMap = new Map(clickAggs.map((r) => [r.campaignId, Number(r.total)]));
  const titleMap = new Map(campaignRows.map((c) => [c.id, c.title]));

  let totalViews = 0;
  let totalInteractions = 0;
  let totalCtaClicks = 0;
  let totalConversions = 0;
  let publishedCampaigns = 0;

  const formatAgg = new Map<
    string,
    {
      format: string;
      campaignCount: number;
      publishedCount: number;
      views: number;
      interactions: number;
      ctaClicks: number;
      conversions: number;
    }
  >();

  const scoredCampaigns = campaignRows.map((c) => {
    const views = readMetricsNumber(c.metricsJson, 'views');
    const likes = readMetricsNumber(c.metricsJson, 'likes');
    const bookmarks = readMetricsNumber(c.metricsJson, 'bookmarks');
    const comments = readMetricsNumber(c.metricsJson, 'comments');
    const shares = readMetricsNumber(c.metricsJson, 'shares');
    const manualClicks = readMetricsNumber(c.metricsJson, 'manualClicks');
    const interactions = likes + bookmarks + comments + shares;
    const ctaClicks = (clickMap.get(c.id) ?? 0) + manualClicks;
    const conversions = conversionMap.get(c.id) ?? 0;

    if (c.status === 'published') publishedCampaigns += 1;
    totalViews += views;
    totalInteractions += interactions;
    totalCtaClicks += ctaClicks;
    totalConversions += conversions;

    const bucketKey = normalizeFormatBucket(c.contentFormat || c.channel || 'other');
    const current = formatAgg.get(bucketKey) ?? {
      format: bucketKey,
      campaignCount: 0,
      publishedCount: 0,
      views: 0,
      interactions: 0,
      ctaClicks: 0,
      conversions: 0,
    };
    current.campaignCount += 1;
    if (c.status === 'published') current.publishedCount += 1;
    current.views += views;
    current.interactions += interactions;
    current.ctaClicks += ctaClicks;
    current.conversions += conversions;
    formatAgg.set(bucketKey, current);

    return {
      id: c.id,
      title: c.title,
      channel: c.channel,
      contentFormat: c.contentFormat ?? null,
      status: c.status,
      views,
      interactions,
      ctaClicks,
      conversions,
    };
  });

  scoredCampaigns.sort((a, b) => {
    const scoreA = a.conversions * 100 + a.ctaClicks * 10 + a.interactions * 2 + a.views;
    const scoreB = b.conversions * 100 + b.ctaClicks * 10 + b.interactions * 2 + b.views;
    return scoreB - scoreA;
  });

  const clickToLeadRate =
    totalCtaClicks > 0 ? Math.round((totalConversions / totalCtaClicks) * 1000) / 10 : 0;

  return {
    summary: {
      totalCampaigns: campaignRows.length,
      publishedCampaigns,
      totalViews,
      totalInteractions,
      totalCtaClicks,
      totalConversions,
      clickToLeadRate,
    },
    byFormat: [...formatAgg.values()].sort((a, b) => b.views + b.ctaClicks * 10 - (a.views + a.ctaClicks * 10)),
    topCampaigns: scoredCampaigns.slice(0, 8),
    recentLeads: recentLeadRows
      .filter((lead) => activeCampaignIds.has(lead.campaignId))
      .map((lead) => ({
        ...lead,
        campaignTitle: titleMap.get(lead.campaignId) ?? '未知活动',
      })),
  };
}
