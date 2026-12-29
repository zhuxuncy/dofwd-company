import { createHash, randomUUID } from 'node:crypto';
import {
  DomainError,
  VISUAL_IMAGE_STYLE_PRESET_MAP,
  type EnterprisePermission,
  type ImageAspectRatio,
  type MembershipRole,
  type RenderVisualCardsInput,
  type VisualCardSlideInput,
} from '@dofwd-company/contracts';
import {
  campaignAssets,
  campaigns,
  chatRooms,
  memberWorkspaceFiles,
  type AppDatabase,
} from '@dofwd-company/db';
import {
  attachWorkspaceFileRecord,
  buildChatAttachmentMetaKey,
  buildWorkspaceFileObjectKey,
  createCampaignAsset,
  createWorkspaceItem,
  getBrandVisualAssetForEnterprise,
  getProductProfile,
} from '@dofwd-company/governance';
import { and, eq } from 'drizzle-orm';
import type { ModelGatewayClient } from './gateway-client.js';
import { isChromiumAvailable } from './chromium-runtime.js';
import {
  EDITORIAL_ONLY_LAYOUTS,
  renderEditorialCardPng,
  shouldUseEditorialRenderer,
} from './editorial-card-renderer.js';
import { ensureResvgCompatibleRaster } from './raster-transcode.js';
import type { StorageService } from './s3.js';
import { renderVisualCardPng, smartTruncateText } from './visual-card-renderer.js';

export { smartTruncateText };

export interface LoadedRasterImage {
  buffer: Buffer;
  base64: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  dataUri: string;
}

export type DshChatImageReader = (
  dshSessionId: string,
  attachmentId: string,
) => Promise<LoadedRasterImage>;

export interface ParsedMultipartFile {
  fieldName: string;
  filename: string;
  contentType: string;
  buffer: Buffer;
}

export interface ParsedMultipartForm {
  fields: Record<string, string>;
  files: ParsedMultipartFile[];
}

function decodeMultipartParam(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return trimmed;
}

function parseContentDisposition(headerValue: string): { fieldName?: string; filename?: string } {
  let fieldName: string | undefined;
  let filename: string | undefined;
  let filenameExt: string | undefined;
  const parts = headerValue.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim().toLowerCase();
    const val = part.slice(eqIdx + 1).trim();
    if (key === 'name') {
      fieldName = decodeMultipartParam(val);
    } else if (key === 'filename') {
      filename = decodeMultipartParam(val);
    } else if (key === 'filename*') {
      const cleaned = decodeMultipartParam(val).replace(/^utf-8''/i, '');
      try {
        filenameExt = decodeURIComponent(cleaned);
      } catch {
        filenameExt = cleaned;
      }
    }
  }
  return { fieldName, filename: filenameExt || filename };
}

/**
 * Parses `multipart/form-data` directly on raw Buffer bytes so binary PNG/JPG/WebP payloads
 * are never corrupted by UTF-8 string decoding.
 */
export function parseMultipartFormData(
  contentTypeHeader: string | undefined,
  body: Buffer,
  maxFileBytes = 12 * 1024 * 1024,
): ParsedMultipartForm {
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentTypeHeader ?? '');
  const boundary = boundaryMatch?.[1] || boundaryMatch?.[2];
  if (!boundary) {
    throw new DomainError('VALIDATION_ERROR', 'multipart/form-data 缺少 boundary 参数', {
      operation: 'upload.multipart.parse',
    });
  }

  const delimiter = Buffer.from(`--${boundary}`);
  const fields: Record<string, string> = {};
  const files: ParsedMultipartFile[] = [];

  let cursor = body.indexOf(delimiter);
  while (cursor !== -1) {
    const afterDelimiter = cursor + delimiter.length;
    // Closing boundary `--boundary--`
    if (body[afterDelimiter] === 0x2d && body[afterDelimiter + 1] === 0x2d) {
      break;
    }
    const partStart =
      body[afterDelimiter] === 0x0d && body[afterDelimiter + 1] === 0x0a
        ? afterDelimiter + 2
        : body[afterDelimiter] === 0x0a
          ? afterDelimiter + 1
          : afterDelimiter;
    const nextDelimiter = body.indexOf(delimiter, partStart);
    if (nextDelimiter === -1) break;

    let partEnd = nextDelimiter;
    if (partEnd >= 2 && body[partEnd - 2] === 0x0d && body[partEnd - 1] === 0x0a) {
      partEnd -= 2;
    } else if (partEnd >= 1 && body[partEnd - 1] === 0x0a) {
      partEnd -= 1;
    }
    cursor = nextDelimiter;

    const part = body.subarray(partStart, partEnd);
    let headerEnd = part.indexOf('\r\n\r\n');
    let sepLen = 4;
    if (headerEnd === -1) {
      headerEnd = part.indexOf('\n\n');
      sepLen = 2;
    }
    if (headerEnd === -1) continue;

    const headerText = part.subarray(0, headerEnd).toString('utf8');
    const content = part.subarray(headerEnd + sepLen);
    let disposition = '';
    let partContentType = 'application/octet-stream';
    for (const line of headerText.split(/\r?\n/)) {
      const colonIdx = line.indexOf(':');
      if (colonIdx === -1) continue;
      const name = line.slice(0, colonIdx).trim().toLowerCase();
      const value = line.slice(colonIdx + 1).trim();
      if (name === 'content-disposition') disposition = value;
      else if (name === 'content-type') partContentType = value;
    }

    const { fieldName, filename } = parseContentDisposition(disposition);
    if (!fieldName) continue;
    if (filename !== undefined) {
      if (content.length > maxFileBytes) {
        throw new DomainError('VALIDATION_ERROR', '上传图片体积超过 12MB 上限', {
          operation: 'upload.multipart.size',
          field: fieldName,
        });
      }
      files.push({
        fieldName,
        filename: filename || 'upload.png',
        contentType: partContentType,
        buffer: Buffer.from(content),
      });
    } else {
      fields[fieldName] = content.toString('utf8');
    }
  }

  return { fields, files };
}

export function detectRasterMime(
  buffer: Buffer,
): { mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; ext: string } {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return { mimeType: 'image/png', ext: 'png' };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', ext: 'webp' };
  }
  throw new DomainError('VALIDATION_ERROR', '图片内容不是合法的 PNG / JPG / WebP 文件', {
    operation: 'visual.image.detect',
  });
}

export function applyImageStylePreset(prompt: string, stylePresetId?: string | null): string {
  const trimmed = prompt.trim();
  if (!stylePresetId) return trimmed;
  const preset = VISUAL_IMAGE_STYLE_PRESET_MAP[stylePresetId];
  if (!preset) return trimmed;
  return `${trimmed}\nStyle direction (${preset.name}): ${preset.promptSuffix}`;
}

export async function loadEnterpriseRasterImage(
  db: AppDatabase,
  storage: StorageService,
  enterpriseId: string,
  ref: {
    assetId?: string | null;
    workspaceFileId?: string | null;
    brandAssetId?: string | null;
    chatFileId?: { roomId: string; fileId: string } | null;
    dshChatFile?: { dshSessionId: string; attachmentId: string } | null;
  },
  fieldLabel = '参考图',
  dshChatImageReader?: DshChatImageReader,
): Promise<LoadedRasterImage | null> {
  let objectKey: string | null = null;
  if (ref.assetId) {
    const [asset] = await db
      .select({ objectKey: campaignAssets.objectKey })
      .from(campaignAssets)
      .where(and(eq(campaignAssets.id, ref.assetId), eq(campaignAssets.enterpriseId, enterpriseId)));
    if (!asset) {
      throw new DomainError('NOT_FOUND', `${fieldLabel}不存在或无权访问`, {
        operation: 'visual.image.ref',
        field: 'assetId',
      });
    }
    objectKey = asset.objectKey;
  } else if (ref.workspaceFileId) {
    const [file] = await db
      .select({ objectKey: memberWorkspaceFiles.objectKey })
      .from(memberWorkspaceFiles)
      .where(
        and(
          eq(memberWorkspaceFiles.id, ref.workspaceFileId),
          eq(memberWorkspaceFiles.enterpriseId, enterpriseId),
        ),
      );
    if (!file) {
      throw new DomainError('NOT_FOUND', `${fieldLabel}不存在或无权访问`, {
        operation: 'visual.image.ref',
        field: 'workspaceFileId',
      });
    }
    objectKey = file.objectKey;
  } else if (ref.brandAssetId) {
    const brandAsset = await getBrandVisualAssetForEnterprise(db, enterpriseId, ref.brandAssetId);
    objectKey = brandAsset.objectKey;
  } else if (ref.chatFileId) {
    const { roomId, fileId } = ref.chatFileId;
    const tryDshFallback = async (): Promise<LoadedRasterImage | null> => {
      if (ref.dshChatFile?.dshSessionId && ref.dshChatFile.attachmentId && dshChatImageReader) {
        return dshChatImageReader(ref.dshChatFile.dshSessionId, ref.dshChatFile.attachmentId);
      }
      return null;
    };
    if (!/^[0-9a-f-]{8,64}$/i.test(fileId)) {
      const fallback = await tryDshFallback();
      if (fallback) return fallback;
      throw new DomainError('NOT_FOUND', `${fieldLabel}不存在或无权访问`, {
        operation: 'visual.image.ref',
        field: 'chatFileId',
      });
    }
    // Verify the referenced chat room belongs to the caller's enterprise before reading S3.
    const [room] = await db
      .select({ id: chatRooms.id })
      .from(chatRooms)
      .where(and(eq(chatRooms.id, roomId), eq(chatRooms.enterpriseId, enterpriseId)));
    if (!room) {
      const fallback = await tryDshFallback();
      if (fallback) return fallback;
      throw new DomainError('NOT_FOUND', `${fieldLabel}所属对话不存在或无权访问`, {
        operation: 'visual.image.ref',
        field: 'chatFileId',
      });
    }
    const allowedPrefix = `enterprises/${enterpriseId}/chat/${roomId}/`;
    try {
      const { buffer: metaBuf } = await storage.getObjectBuffer(
        buildChatAttachmentMetaKey(enterpriseId, roomId, fileId),
      );
      const meta = JSON.parse(metaBuf.toString('utf8')) as {
        enterpriseId?: string;
        roomId?: string;
        objectKey?: string;
      };
      if (
        meta.enterpriseId !== enterpriseId ||
        meta.roomId !== roomId ||
        !meta.objectKey ||
        !meta.objectKey.startsWith(allowedPrefix)
      ) {
        throw new DomainError('FORBIDDEN', `${fieldLabel}归属校验未通过`, {
          operation: 'visual.image.ref',
          field: 'chatFileId',
        });
      }
      objectKey = meta.objectKey;
    } catch (err) {
      if (err instanceof DomainError) throw err;
      // Fallback matches chat.ts readability for MCP chat images written before `.meta.json`.
      const prefix = `${allowedPrefix}${fileId}-`;
      const keys = await storage.listObjectKeys(prefix, 5).catch(() => []);
      const matchedKey = keys.find((key) => !key.endsWith('.meta.json'));
      if (!matchedKey) {
        const fallback = await tryDshFallback();
        if (fallback) return fallback;
        throw new DomainError('NOT_FOUND', `${fieldLabel}不存在或已过期`, {
          operation: 'visual.image.ref',
          field: 'chatFileId',
        });
      }
      objectKey = matchedKey;
    }
  } else if (ref.dshChatFile) {
    if (!ref.dshChatFile.dshSessionId || !dshChatImageReader) {
      throw new DomainError(
        'NOT_FOUND',
        `当前会话无法读取${fieldLabel}，请先调用 company_list_chat_images 确认附件状态`,
        { operation: 'visual.image.ref', field: 'dshChatFile' },
      );
    }
    return dshChatImageReader(ref.dshChatFile.dshSessionId, ref.dshChatFile.attachmentId);
  }
  if (!objectKey) return null;

  const { buffer } = await storage.getObjectBuffer(objectKey);
  if (buffer.length === 0 || buffer.length > 12 * 1024 * 1024) {
    throw new DomainError('VALIDATION_ERROR', `${fieldLabel}体积须在 12MB 以内`, {
      operation: 'visual.image.ref',
    });
  }
  const { mimeType } = detectRasterMime(buffer);
  const base64 = buffer.toString('base64');
  return {
    buffer,
    base64,
    mimeType,
    dataUri: `data:${mimeType};base64,${base64}`,
  };
}

export async function generateCampaignImageBatch(deps: {
  db: AppDatabase;
  storage: StorageService;
  gateway: ModelGatewayClient;
  enterpriseId: string;
  campaignId: string;
  projectCode: string;
  userId: string;
  purpose: string;
  prompt: string;
  aspectRatio: ImageAspectRatio;
  providerId?: string;
  stylePresetId?: string | null;
  referenceAssetId?: string | null;
  referenceWorkspaceFileId?: string | null;
  referenceBrandAssetId?: string | null;
  referenceChatFile?: { roomId: string; fileId: string } | null;
  referenceImageOverride?: {
    buffer: Buffer;
    mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  } | null;
  count: number;
  setAsCover: boolean;
}) {
  const refImage: LoadedRasterImage | null = deps.referenceImageOverride
    ? {
        buffer: deps.referenceImageOverride.buffer,
        base64: deps.referenceImageOverride.buffer.toString('base64'),
        mimeType: deps.referenceImageOverride.mimeType,
        dataUri: `data:${deps.referenceImageOverride.mimeType};base64,${deps.referenceImageOverride.buffer.toString('base64')}`,
      }
    : await loadEnterpriseRasterImage(
        deps.db,
        deps.storage,
        deps.enterpriseId,
        {
          assetId: deps.referenceAssetId,
          workspaceFileId: deps.referenceWorkspaceFileId,
          brandAssetId: deps.referenceBrandAssetId,
          chatFileId: deps.referenceChatFile,
        },
        '参考垫图',
      );
  const effectivePrompt = applyImageStylePreset(deps.prompt, deps.stylePresetId);
  const safeCount = Math.min(4, Math.max(1, Math.floor(deps.count || 1)));
  const createdAssets = [];

  for (let i = 0; i < safeCount; i += 1) {
    const generated = await deps.gateway.generateImage({
      enterpriseId: deps.enterpriseId,
      userId: deps.userId,
      providerId: deps.providerId,
      projectCode: deps.projectCode,
      campaignId: deps.campaignId,
      requestId: `img:${deps.campaignId}:${randomUUID()}`,
      purpose: deps.purpose,
      prompt: safeCount > 1 ? `${effectivePrompt} (variation ${i + 1}/${safeCount})` : effectivePrompt,
      aspectRatio: deps.aspectRatio,
      referenceImageBase64: refImage?.base64,
      referenceImageMimeType: refImage?.mimeType,
    });
    const buffer = Buffer.from(generated.imageBase64, 'base64');
    if (buffer.length === 0 || buffer.length > 12 * 1024 * 1024) {
      throw new DomainError('VALIDATION_ERROR', '生成图片大小不合法（需 ≤ 12MB）', {
        operation: 'campaign.image.generate',
      });
    }
    const { mimeType, ext } = detectRasterMime(buffer);
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const objectKey = `enterprises/${deps.enterpriseId}/campaigns/${deps.campaignId}/assets/${randomUUID()}.${ext}`;
    await deps.storage.putObject({
      key: objectKey,
      body: buffer,
      contentType: mimeType,
      sha256,
    });
    try {
      const asset = await createCampaignAsset(deps.db, {
        enterpriseId: deps.enterpriseId,
        campaignId: deps.campaignId,
        providerId: generated.request.providerId,
        model: generated.request.model,
        prompt: deps.prompt.trim(),
        aspectRatio: deps.aspectRatio,
        objectKey,
        mimeType,
        sizeBytes: buffer.length,
        sha256,
        isCover: deps.setAsCover && i === 0,
        kind: refImage ? 'img2img' : 'cover',
        userId: deps.userId,
      });
      createdAssets.push(asset);
    } catch (err) {
      await deps.storage.deleteObject(objectKey).catch(() => undefined);
      throw err;
    }
  }
  return createdAssets;
}

export async function autoDraftCampaignCards(
  db: AppDatabase,
  enterpriseId: string,
  camp: {
    title: string;
    brief: string;
    contentFormat?: string | null;
    maskedHeadline?: string | null;
    maskedBody?: string | null;
    deliverablesJson?: {
      altTitles?: string[];
      coverText?: string;
      callToAction?: string;
      cta?: string;
    } | null;
  },
): Promise<{ brandName: string; theme: 'glass' | 'editorial' | 'swiss' | 'dark_tech'; slides: VisualCardSlideInput[] }> {
  const profile = await getProductProfile(db, enterpriseId);
  const brandName = profile?.productName?.trim() || 'dofwd';
  const coverTitle = smartTruncateText(
    camp.deliverablesJson?.coverText ||
      camp.maskedHeadline ||
      camp.title,
    24,
  );

  const rawBody = (camp.maskedBody || camp.brief || '').replace(/\r/g, '');
  const sentences = rawBody
    .split(/\n+/)
    .map((line) => line.replace(/^[\-\*•\d.、\s]+/, '').trim())
    .filter((line) => line.length >= 6 && !line.startsWith('#'));

  const bullets = sentences.slice(0, 4).map((s) => smartTruncateText(s, 38));
  const rawCtaText = (
    camp.deliverablesJson?.callToAction ||
    camp.deliverablesJson?.cta ||
    profile?.ctaText ||
    '立即免费体验'
  )
    .replace(/\s+/g, ' ')
    .trim();
  const ctaButtonText =
    Array.from(rawCtaText).length > 20 && rawCtaText.includes('·')
      ? smartTruncateText(rawCtaText.split('·')[0] ?? rawCtaText, 20)
      : smartTruncateText(rawCtaText, 20);
  const ctaTitle = smartTruncateText(rawCtaText, 22);

  const slides: VisualCardSlideInput[] = [
    {
      layout: 'cover',
      eyebrow: brandName,
      title: coverTitle || smartTruncateText(camp.title, 24),
      subtitle: smartTruncateText(sentences[0] || camp.brief, 52),
      footer: '向右滑看核心要点',
    },
    {
      layout: 'comparison',
      eyebrow: '痛点反差',
      title: '旧做法 vs 新体验',
      leftTitle: '过去常见困扰',
      leftItems: [
        smartTruncateText(sentences[0] || '工具分散，信息来回切换', 26),
        '重要上下文沉没在聊天记录里',
        '重复整理素材，效率偏低',
      ],
      rightTitle: `${brandName} 方案`,
      rightItems: [
        smartTruncateText(sentences[1] || '统一工作空间，协作自然接续', 26),
        '核心事实与证据随时可追溯',
        '更快产出可发布的高质量内容',
      ],
      footer: brandName,
    },
    {
      layout: 'bullet_list',
      eyebrow: '核心亮点',
      title: '3 个可直接感知的改善',
      bullets:
        bullets.length >= 2
          ? bullets.slice(0, 4)
          : [
              '一个空间串联私聊、群聊与 AI 协同',
              '所有对外主张绑定可核验依据',
              '从策略到成稿配图一站式完成',
            ],
      footer: brandName,
    },
    {
      layout: 'cta',
      eyebrow: '开始体验',
      title: ctaTitle || '立即免费体验',
      subtitle: smartTruncateText(profile?.tagline || '轻量上手，团队成员即时协作', 52),
      bullets: [ctaButtonText || '立即免费体验'],
      footer: brandName,
    },
  ];

  const theme =
    camp.contentFormat === 'zhihu'
      ? 'editorial'
      : camp.contentFormat === 'short_video'
        ? 'dark_tech'
        : 'glass';

  return { brandName, theme, slides };
}

export async function renderAndPersistVisualCards(deps: {
  db: AppDatabase;
  storage: StorageService;
  enterpriseId: string;
  campaignId?: string | null;
  campaignTitle?: string;
  userId: string;
  role: MembershipRole;
  permissions: EnterprisePermission[];
  input: Omit<RenderVisualCardsInput, 'showPageNumber'> & { showPageNumber?: boolean };
  dshChatImageReader?: DshChatImageReader;
  onSlideRendered?: (slide: {
    slideIndex: number;
    filename: string;
    buffer: Buffer;
    assetId: string | null;
    fileId: string;
  }) => Promise<string | null | undefined> | string | null | undefined;
  slideChatRefs?: Array<{
    backgroundChatFileId?: { roomId?: string | null; dshSessionId?: string | null; fileId: string } | null;
    screenshotChatFileId?: { roomId?: string | null; dshSessionId?: string | null; fileId: string } | null;
    heroImageChatFileId?: { roomId?: string | null; dshSessionId?: string | null; fileId: string } | null;
  }>;
}) {
  const imageCache = new Map<string, LoadedRasterImage | null>();
  const loadCached = async (
    ref: {
      assetId?: string | null;
      workspaceFileId?: string | null;
      brandAssetId?: string | null;
      chatFileId?: { roomId: string; fileId: string } | null;
      dshChatFile?: { dshSessionId: string; attachmentId: string } | null;
    },
    label = '图片',
  ) => {
    const chatKey = ref.chatFileId ? `${ref.chatFileId.roomId}/${ref.chatFileId.fileId}` : '';
    const dshKey = ref.dshChatFile ? `${ref.dshChatFile.dshSessionId}/${ref.dshChatFile.attachmentId}` : '';
    const key = `${ref.assetId ?? ''}:${ref.workspaceFileId ?? ''}:${ref.brandAssetId ?? ''}:${chatKey}:${dshKey}`;
    if (key === '::::') return null;
    if (imageCache.has(key)) return imageCache.get(key) ?? null;
    const loaded = await loadEnterpriseRasterImage(
      deps.db,
      deps.storage,
      deps.enterpriseId,
      ref,
      label,
      deps.dshChatImageReader,
    );
    // Transcode WebP once on cache miss because `@resvg/resvg-js` silently blanks WebP `<image>` tags.
    const compatible = loaded ? await ensureResvgCompatibleRaster(loaded) : null;
    imageCache.set(key, compatible);
    return compatible;
  };

  // Auto-populate brand identity, safe font, and dual-slot Logos from L1 product profile.
  const profile = await getProductProfile(deps.db, deps.enterpriseId);
  const resolvedBrandName = deps.input.brandName?.trim() || profile?.productName?.trim() || undefined;
  const resolvedBrandAccent =
    deps.input.brandAccent?.trim() ||
    (profile?.brandAccent?.trim() ? profile.brandAccent.trim() : undefined);
  const resolvedFontStyle = deps.input.fontStyle || profile?.brandFontStyle || 'modern_sans';
  const brandLogo = profile?.brandLogo?.id
    ? await loadCached({ brandAssetId: profile.brandLogo.id }, '品牌主 Logo')
    : null;
  const brandLogoDark = profile?.brandLogoDark?.id
    ? await loadCached({ brandAssetId: profile.brandLogoDark.id }, '深色底反白 Logo')
    : null;

  const results: Array<{
    slideIndex: number;
    title: string;
    theme: RenderVisualCardsInput['theme'];
    assetId: string | null;
    workspaceItemId: string;
    fileId: string;
    width: number;
    height: number;
    url: string;
    previewFilePath?: string;
  }> = [];

  // Validate replacement target up front before rendering or deleting anything.
  const replaceAssetId = deps.input.replaceAssetId?.trim() || null;
  let replaceTarget: {
    id: string;
    objectKey: string;
    isCover: boolean;
  } | null = null;
  if (replaceAssetId) {
    if (!deps.campaignId) {
      throw new DomainError('VALIDATION_ERROR', '使用 replaceAssetId 单张原位替换时必须指定 campaignId', {
        operation: 'visual.cards.replace',
        field: 'replaceAssetId',
      });
    }
    const [oldAsset] = await deps.db
      .select({
        id: campaignAssets.id,
        objectKey: campaignAssets.objectKey,
        isCover: campaignAssets.isCover,
      })
      .from(campaignAssets)
      .where(
        and(
          eq(campaignAssets.id, replaceAssetId),
          eq(campaignAssets.campaignId, deps.campaignId),
          eq(campaignAssets.enterpriseId, deps.enterpriseId),
        ),
      );
    if (!oldAsset) {
      throw new DomainError('NOT_FOUND', '待替换的原图片不存在或不属于当前活动', {
        operation: 'visual.cards.replace',
        field: 'replaceAssetId',
      });
    }
    replaceTarget = oldAsset;
  }

  const viewer = { userId: deps.userId, role: deps.role, permissions: deps.permissions };
  const total = deps.input.slides.length;
  const renderedSlotPairs: Array<{ slotIndex?: number; assetId: string }> = [];

  for (let i = 0; i < total; i += 1) {
    const slide = deps.input.slides[i]!;
    const effectiveShowPageNumber = Boolean(slide.showPageNumber ?? deps.input.showPageNumber ?? false);
    const chatRef = deps.slideChatRefs?.[i];
    const toChatRefArgs = (
      entry?: { roomId?: string | null; dshSessionId?: string | null; fileId: string } | null,
    ) => {
      if (!entry) return { chatFileId: null, dshChatFile: null };
      const dshChatFile = entry.dshSessionId
        ? { dshSessionId: entry.dshSessionId, attachmentId: entry.fileId }
        : null;
      if (entry.roomId) {
        return {
          chatFileId: { roomId: entry.roomId, fileId: entry.fileId },
          dshChatFile,
        };
      }
      return {
        chatFileId: null,
        dshChatFile: { dshSessionId: entry.dshSessionId ?? '', attachmentId: entry.fileId },
      };
    };
    const bgChat = toChatRefArgs(chatRef?.backgroundChatFileId);
    const shotChat = toChatRefArgs(chatRef?.screenshotChatFileId);
    const heroChat = toChatRefArgs(chatRef?.heroImageChatFileId);
    const bg = await loadCached(
      {
        assetId: slide.backgroundAssetId,
        workspaceFileId: slide.backgroundWorkspaceFileId,
        brandAssetId: slide.backgroundBrandAssetId,
        chatFileId: bgChat.chatFileId,
        dshChatFile: bgChat.dshChatFile,
      },
      '底图',
    );
    const shot = await loadCached(
      {
        assetId: slide.screenshotAssetId,
        workspaceFileId: slide.screenshotWorkspaceFileId,
        brandAssetId: slide.screenshotBrandAssetId,
        chatFileId: shotChat.chatFileId,
        dshChatFile: shotChat.dshChatFile,
      },
      '截图',
    );
    const hero = await loadCached(
      {
        assetId: slide.heroImageAssetId,
        workspaceFileId: slide.heroImageWorkspaceFileId,
        brandAssetId: slide.heroImageBrandAssetId,
        chatFileId: heroChat.chatFileId,
        dshChatFile: heroChat.dshChatFile,
      },
      '主视觉插画',
    );

    const useEditorial =
      shouldUseEditorialRenderer(slide, hero?.dataUri) && isChromiumAvailable();
    let renderModelTag = `card-svg:${deps.input.theme}`;
    let buffer: Buffer;
    let width: number;
    let height: number;
    if (useEditorial) {
      const rendered = await renderEditorialCardPng({
        slide,
        theme: deps.input.theme,
        aspectRatio: deps.input.aspectRatio,
        slideIndex: i,
        slideTotal: total,
        showPageNumber: effectiveShowPageNumber,
        pageNumber: slide.pageNumber,
        pageTotal: slide.pageTotal,
        brandName: resolvedBrandName,
        brandAccent: resolvedBrandAccent,
        brandLogoDataUri: brandLogo?.dataUri,
        brandLogoDarkDataUri: brandLogoDark?.dataUri,
        fontStyle: resolvedFontStyle,
        backgroundDataUri: bg?.dataUri,
        heroImageDataUri: hero?.dataUri,
      });
      buffer = rendered.buffer;
      width = rendered.width;
      height = rendered.height;
      renderModelTag = `card-editorial:${deps.input.theme}`;
    } else {
      // Map editorial-only layout names cleanly when Chromium is unavailable.
      const fallbackSlide: VisualCardSlideInput = EDITORIAL_ONLY_LAYOUTS.has(slide.layout)
        ? {
            ...slide,
            layout:
              slide.layout === 'editorial_cover' || slide.layout === 'promo_poster'
                ? 'cover'
                : 'bullet_list',
            ...(slide.bullets && slide.bullets.length > 0
              ? {}
              : slide.items && slide.items.length > 0
                ? {
                    bullets: slide.items.map((it) =>
                      it.description ? `${it.title}：${it.description}` : it.title,
                    ),
                  }
                : {}),
          }
        : slide;
      const rendered = renderVisualCardPng({
        slide: fallbackSlide,
        theme: deps.input.theme,
        aspectRatio: deps.input.aspectRatio,
        slideIndex: i,
        slideTotal: total,
        showPageNumber: effectiveShowPageNumber,
        pageNumber: slide.pageNumber,
        pageTotal: slide.pageTotal,
        brandName: resolvedBrandName,
        brandAccent: resolvedBrandAccent,
        brandLogoDataUri: brandLogo?.dataUri,
        brandLogoDarkDataUri: brandLogoDark?.dataUri,
        fontStyle: resolvedFontStyle,
        backgroundDataUri: bg?.dataUri ?? hero?.dataUri,
        screenshotDataUri: shot?.dataUri,
      });
      buffer = rendered.buffer;
      width = rendered.width;
      height = rendered.height;
    }
    const sha256 = createHash('sha256').update(buffer).digest('hex');

    // Archive to role_a04 workspace WITHOUT sourceCampaignId (avoids member_ws_items_campaign_ai_role_uq)
    const tags = ['visual-card', `theme:${deps.input.theme}`];
    if (deps.campaignId) tags.push(`campaign:${deps.campaignId}`);
    const wsItem = await createWorkspaceItem(deps.db, {
      enterpriseId: deps.enterpriseId,
      viewer,
      ownerType: 'ai_role',
      ownerRoleKey: 'role_a04',
      itemType: 'visual_asset',
      title: `${deps.campaignTitle || '高清卡片'} · P${i + 1} ${slide.title.slice(0, 24)}`.slice(0, 120),
      summary: `${deps.input.aspectRatio} · ${width}×${height} · ${deps.input.theme}`,
      content: [slide.eyebrow, slide.title, slide.subtitle, ...(slide.bullets ?? [])].filter(Boolean).join('\n'),
      tags,
    });
    const wsFileId = randomUUID();
    const filename = `card-p${i + 1}-${wsFileId.slice(0, 6)}.png`;
    const wsObjectKey = buildWorkspaceFileObjectKey(deps.enterpriseId, wsItem.id, wsFileId, filename);
    await deps.storage.putObject({ key: wsObjectKey, body: buffer, contentType: 'image/png', sha256 });
    const wsFile = await attachWorkspaceFileRecord(deps.db, {
      id: wsFileId,
      enterpriseId: deps.enterpriseId,
      itemId: wsItem.id,
      viewer,
      filename,
      objectKey: wsObjectKey,
      mimeType: 'image/png',
      sizeBytes: buffer.length,
      sha256,
    });

    let assetId: string | null = null;
    let url = `/api/enterprises/${deps.enterpriseId}/video-media/files/${wsFile.id}`;

    if (deps.campaignId) {
      const assetKey = `enterprises/${deps.enterpriseId}/campaigns/${deps.campaignId}/assets/${randomUUID()}.png`;
      await deps.storage.putObject({ key: assetKey, body: buffer, contentType: 'image/png', sha256 });
      const created = await createCampaignAsset(deps.db, {
        enterpriseId: deps.enterpriseId,
        campaignId: deps.campaignId,
        providerId: null,
        model: renderModelTag,
        prompt: `${slide.storyboardSlotIndex ? `S${slide.storyboardSlotIndex}` : `P${i + 1}/${total}`} · ${slide.title}`.slice(0, 500),
        aspectRatio: deps.input.aspectRatio,
        objectKey: assetKey,
        mimeType: 'image/png',
        sizeBytes: buffer.length,
        sha256,
        isCover: replaceTarget ? replaceTarget.isCover : deps.input.setFirstAsCover && i === 0,
        kind: 'card_slide',
        userId: deps.userId,
      });
      assetId = created.id;
      url = created.url;
      renderedSlotPairs.push({ slotIndex: slide.storyboardSlotIndex, assetId: created.id });

      // Remove the replaced asset only AFTER the new image is persisted cleanly.
      if (replaceTarget && i === 0) {
        await deps.db
          .delete(campaignAssets)
          .where(
            and(
              eq(campaignAssets.id, replaceTarget.id),
              eq(campaignAssets.campaignId, deps.campaignId),
              eq(campaignAssets.enterpriseId, deps.enterpriseId),
            ),
          );
        if (replaceTarget.objectKey && replaceTarget.objectKey !== assetKey) {
          await deps.storage.deleteObject(replaceTarget.objectKey).catch(() => undefined);
        }
      }
    }

    let previewFilePath: string | null | undefined;
    if (deps.onSlideRendered) {
      previewFilePath = await deps.onSlideRendered({
        slideIndex: i,
        filename,
        buffer,
        assetId,
        fileId: wsFile.id,
      });
    }

    results.push({
      slideIndex: i,
      title: slide.title,
      theme: deps.input.theme,
      assetId,
      workspaceItemId: wsItem.id,
      fileId: wsFile.id,
      width,
      height,
      url,
      ...(previewFilePath ? { previewFilePath } : {}),
    });
  }

  // Sync rendered assets back into the campaign's visual storyboard slots when present.
  if (deps.campaignId && renderedSlotPairs.length > 0) {
    const [campRow] = await deps.db
      .select({
        status: campaigns.status,
        creationStage: campaigns.creationStage,
        visualStoryboardJson: campaigns.visualStoryboardJson,
      })
      .from(campaigns)
      .where(and(eq(campaigns.id, deps.campaignId), eq(campaigns.enterpriseId, deps.enterpriseId)));
    const storyboard = campRow?.visualStoryboardJson;
    if (storyboard && Array.isArray(storyboard.slots) && storyboard.slots.length > 0) {
      let changed = false;
      const updatedSlots = storyboard.slots.map((slot) => ({ ...slot }));
      renderedSlotPairs.forEach((pair, idx) => {
        let targetIdx = -1;
        if (pair.slotIndex !== undefined) {
          targetIdx = updatedSlots.findIndex((s) => s.slotIndex === pair.slotIndex);
        } else if (replaceTarget) {
          targetIdx = updatedSlots.findIndex((s) => s.linkedAssetId === replaceTarget!.id);
        } else if (renderedSlotPairs.length === updatedSlots.length) {
          targetIdx = idx;
        }
        if (targetIdx >= 0) {
          updatedSlots[targetIdx] = {
            ...updatedSlots[targetIdx]!,
            linkedAssetId: pair.assetId,
            status: 'rendered',
          };
          changed = true;
        }
      });
      if (changed) {
        const allRendered = updatedSlots.every((s) => Boolean(s.linkedAssetId) || s.status === 'rendered');
        const nextStage =
          allRendered &&
          campRow.status !== 'in_review' &&
          campRow.status !== 'approved' &&
          campRow.status !== 'exported' &&
          campRow.status !== 'published'
            ? 'visuals_ready'
            : campRow.creationStage;
        await deps.db
          .update(campaigns)
          .set({
            visualStoryboardJson: { ...storyboard, slots: updatedSlots },
            ...(nextStage ? { creationStage: nextStage } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(campaigns.id, deps.campaignId), eq(campaigns.enterpriseId, deps.enterpriseId)));
      }
    }
  }

  return results;
}
