import {
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  Download,
  ImagePlus,
  Layers,
  Link2,
  Loader2,
  Palette,
  Plus,
  Sparkles,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AppPagination, useClientPagination } from '../../../components/AppPagination';
import { createPortal } from 'react-dom';
import {
  apiRequest,
  apiUploadFormData,
  type BrandCardTheme,
  type BrandFontStyle,
  type CampaignAssetRecord,
  type CampaignDeliverables,
  type ContentFormat,
  type ImageAspectRatio,
  type MarketingIdeaItem,
  type ProductProfileRecord,
} from '../../../api/client';
import { AppSelect } from '../../../components/AppSelect';
import { useToast } from '../../../components/ToastProvider';
import { resolveBrandAssetUrl } from '../knowledge/BrandVisualPackSection';

export const FORMAT_CATALOG: Array<{
  id: ContentFormat;
  label: string;
  shortLabel: string;
  defaultChannel: string;
  defaultAdapterMode: 'manual_export' | 'public_landing';
  description: string;
}> = [
  {
    id: 'xiaohongshu',
    label: '小红书图文',
    shortLabel: '小红书',
    defaultChannel: 'xiaohongshu',
    defaultAdapterMode: 'manual_export',
    description: '备选标题 + 分段正文 + 标签 + 配图建议',
  },
  {
    id: 'zhihu',
    label: '知乎深度回答',
    shortLabel: '知乎',
    defaultChannel: 'zhihu',
    defaultAdapterMode: 'manual_export',
    description: '痛点拆解 + 对比分析 + 依据引用',
  },
  {
    id: 'wechat_article',
    label: '公众号长文',
    shortLabel: '公众号',
    defaultChannel: 'wechat',
    defaultAdapterMode: 'manual_export',
    description: '章节完整成稿 + 行动引导',
  },
  {
    id: 'short_post',
    label: '即刻 / X / 社群短帖',
    shortLabel: '短帖',
    defaultChannel: 'social',
    defaultAdapterMode: 'manual_export',
    description: '精炼钩子 + 核心卖点 + 导流链接',
  },
  {
    id: 'short_video',
    label: '短视频口播脚本',
    shortLabel: '短视频',
    defaultChannel: 'video',
    defaultAdapterMode: 'manual_export',
    description: '前 3 秒钩子 + 分镜画面与口播表',
  },
  {
    id: 'landing_page',
    label: '专属推广落地页',
    shortLabel: '落地页',
    defaultChannel: 'landing',
    defaultAdapterMode: 'public_landing',
    description: '免登录专题页 + 官网下载按钮 + 留资',
  },
];

export function formatLabel(format?: string | null): string {
  return FORMAT_CATALOG.find((item) => item.id === format)?.shortLabel ?? format ?? '常规';
}

export function generateCampaignSlug(format: ContentFormat): string {
  const rand = Math.random().toString(36).slice(2, 7);
  const prefix = format === 'landing_page' ? 'page' : format.replace('_', '-');
  return `${prefix}-${rand}`;
}

export function IdeasGeneratorModal({
  open,
  enterpriseId,
  onClose,
  onPickIdea,
}: {
  open: boolean;
  enterpriseId: string;
  onClose: () => void;
  onPickIdea: (idea: MarketingIdeaItem) => void;
}) {
  const { notify } = useToast();
  const [focusGoal, setFocusGoal] = useState('');
  const [channels, setChannels] = useState<ContentFormat[]>([
    'xiaohongshu',
    'zhihu',
    'short_video',
    'landing_page',
  ]);
  const [ideas, setIdeas] = useState<MarketingIdeaItem[]>([]);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  function toggleFormat(fmt: ContentFormat) {
    setChannels((prev) =>
      prev.includes(fmt) ? (prev.length > 1 ? prev.filter((item) => item !== fmt) : prev) : [...prev, fmt],
    );
  }

  async function handleGenerate() {
    setBusy(true);
    setNotice('');
    try {
      const res = await apiRequest<{ ideas: MarketingIdeaItem[]; modelNotice: string }>(
        `/api/enterprises/${enterpriseId}/marketing/ideas`,
        {
          method: 'POST',
          body: JSON.stringify({
            count: 4,
            focusGoal: focusGoal.trim() || undefined,
            channels,
          }),
        },
      );
      setIdeas(res.ideas);
      setNotice(res.modelNotice);
    } catch (err) {
      notify(err instanceof Error ? err.message : '生成选题失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="AI 灵感选题">
      <div className="modal-panel" style={{ width: 'min(52rem, 100%)' }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0, fontSize: 'var(--text-title)' }}>AI 灵感选题</h2>
          <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={onClose}>关闭</button>
        </div>
        <p className="muted" style={{ margin: 0, fontSize: 'var(--text-caption)' }}>
          基于当前产品档案与真实依据生成可直接建稿的跨渠道选题，选中任意一条自动填好创建表单。
        </p>

        <div className="studio-style-chips">
          {FORMAT_CATALOG.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`studio-pill-btn ${channels.includes(item.id) ? 'active' : ''}`}
              onClick={() => toggleFormat(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="row" style={{ gap: 8 }}>
          <input
            className="ui-input"
            style={{ flex: '1 1 220px' }}
            placeholder="可选：本轮重点目标（如：吸引桌面端下载、收集小团队试用）"
            value={focusGoal}
            onChange={(e) => setFocusGoal(e.target.value)}
          />
          <button
            type="button"
            className="ui-btn ui-btn-primary ui-btn-sm"
            disabled={busy}
            onClick={() => void handleGenerate()}
          >
            <Sparkles size={13} /> {busy ? '生成中…' : '生成选题'}
          </button>
        </div>

        {notice && <div className="studio-mini-alert">{notice}</div>}

        {ideas.length > 0 && (
          <div className="studio-idea-grid">
            {ideas.map((idea, idx) => (
              <div key={idx} className="studio-idea-card">
                <div className="row" style={{ justifyContent: 'space-between', gap: 6 }}>
                  <span className="ui-badge badge-brand">{formatLabel(idea.contentFormat)}</span>
                  <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>{idea.angle}</span>
                </div>
                <strong style={{ fontSize: 'var(--text-support)', lineHeight: 1.45 }}>{idea.title}</strong>
                <span className="secondary" style={{ fontSize: 'var(--text-caption)', lineHeight: 1.5, flex: 1 }}>
                  {idea.brief}
                </span>
                <div className="row-nowrap" style={{ justifyContent: 'space-between', gap: 10, alignItems: 'center' }}>
                  <span
                    className="muted"
                    style={{
                      fontSize: 'var(--text-mini)',
                      minWidth: 0,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title={idea.targetAudience}
                  >
                    受众：{idea.targetAudience}
                  </span>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-primary"
                    style={{ flex: 'none' }}
                    onClick={() => onPickIdea(idea)}
                  >
                    以此建稿
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function DeliverablesPreview({
  deliverables,
  selectedHeadline,
  onSelectTitle,
}: {
  deliverables: CampaignDeliverables;
  selectedHeadline: string;
  onSelectTitle: (title: string) => void;
}) {
  const { notify } = useToast();
  const storyboardPaging = useClientPagination(deliverables.storyboard ?? [], {
    initialPageSize: 10,
  });

  function copyText(text: string, label: string) {
    void navigator.clipboard.writeText(text);
    notify(`${label}已复制到剪贴板`, 'success');
  }

  return (
    <div className="stack" style={{ gap: 10 }}>
      {deliverables.titleOptions?.length > 0 && (
        <div className="stack" style={{ gap: 6 }}>
          <strong style={{ fontSize: 'var(--text-caption)' }}>备选标题（点击选为主标题）</strong>
          {deliverables.titleOptions.map((title, i) => (
            <button
              key={i}
              type="button"
              className={`studio-title-option ${selectedHeadline === title ? 'active' : ''}`}
              onClick={() => onSelectTitle(title)}
            >
              {title}
            </button>
          ))}
        </div>
      )}

      {deliverables.storyboard && deliverables.storyboard.length > 0 && (
        <div className="stack" style={{ gap: 6 }}>
          <strong style={{ fontSize: 'var(--text-caption)' }}>短视频分镜脚本表</strong>
          <div className="studio-table-wrap">
            <table className="studio-table">
              <thead>
                <tr>
                  <th>时长</th>
                  <th>段落</th>
                  <th>画面</th>
                  <th>口播</th>
                </tr>
              </thead>
              <tbody>
                {storyboardPaging.pagedItems.map((scene, i) => (
                  <tr key={i}>
                    <td className="mono">{scene.duration}</td>
                    <td><strong>{scene.scene}</strong></td>
                    <td>{scene.visual}</td>
                    <td>{scene.voiceover}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <AppPagination
              compact
              page={storyboardPaging.page}
              pageSize={storyboardPaging.pageSize}
              total={storyboardPaging.total}
              onPageChange={storyboardPaging.setPage}
            />
          </div>
        </div>
      )}

      {deliverables.landingHighlights && deliverables.landingHighlights.length > 0 && (
        <div className="stack" style={{ gap: 6 }}>
          <strong style={{ fontSize: 'var(--text-caption)' }}>落地页亮点模块预览</strong>
          <div className="landing-highlight-grid">
            {deliverables.landingHighlights.map((h, i) => (
              <div key={i} className="ui-card-subtle stack" style={{ gap: 3 }}>
                <strong style={{ fontSize: 'var(--text-caption)' }}>{h.title}</strong>
                <span className="muted" style={{ fontSize: 'var(--text-mini)' }}>{h.desc}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {deliverables.hashtags?.length > 0 && (
        <div className="studio-tag-row">
          {deliverables.hashtags.map((tag) => (
            <span key={tag} className="studio-hashtag">#{tag}</span>
          ))}
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-ghost"
            onClick={() => copyText(deliverables.hashtags.map((t) => `#${t}`).join(' '), '话题标签')}
          >
            <ClipboardCopy size={12} /> 复制标签
          </button>
        </div>
      )}

      {deliverables.visualPrompt && (
        <div className="studio-mini-alert stack" style={{ gap: 4 }}>
          <strong>配图 / 封面建议</strong>
          <span>{deliverables.visualPrompt}</span>
        </div>
      )}
    </div>
  );
}

const ASPECT_RATIO_OPTIONS: Array<{ value: ImageAspectRatio; label: string }> = [
  { value: '3:4', label: '3:4 小红书' },
  { value: '16:9', label: '16:9 横版' },
  { value: '1:1', label: '1:1 方形' },
  { value: '9:16', label: '9:16 竖屏' },
  { value: '4:3', label: '4:3 图文' },
];

function defaultRatioForFormat(format?: string | null): ImageAspectRatio {
  if (format === 'landing_page' || format === 'wechat_article') return '16:9';
  if (format === 'short_video') return '9:16';
  if (format === 'short_post' || format === 'zhihu') return '4:3';
  return '3:4';
}

const STYLE_PRESET_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: '默认（按提示词自由发挥）' },
  { value: 'liquid_glass', label: '浅色液态玻璃 · 科技产品封面' },
  { value: 'minimal_studio', label: '极简白棚柔光 · 功能概念' },
  { value: 'pastel_desk', label: '莫兰迪浅色桌面 · 小红书种草' },
  { value: 'editorial_film', label: '杂志编辑胶片 · 公众号头图' },
  { value: 'swiss_geometry', label: '瑞士抽象几何 · 方法论拆解' },
  { value: 'isometric_3d', label: '轻量 3D 等距 · 多端协同' },
  { value: 'dark_keynote', label: '极客深空发布 · 横版主视觉' },
  { value: 'paper_craft', label: '温润纸张肌理 · 知乎深度' },
  { value: 'split_contrast', label: '左右对比意象 · 效率反差' },
  { value: 'gradient_mesh', label: '柔和极光渐变 · 万能文字底图' },
  { value: 'botanical_calm', label: '自然植物静物 · 轻盈专注' },
  { value: 'macro_prism', label: '通透棱镜折射 · 光感科技' },
  { value: 'duotone_print', label: '双色版画风 · 观点专栏' },
  { value: 'architect_window', label: '晨光建筑空间 · 团队协作' },
  { value: 'blueprint_grid', label: '工程蓝图线稿 · 架构拆解' },
  { value: 'warm_cafe', label: '暖阳手记氛围 · 经验复盘' },
];

type CardThemeId = BrandCardTheme;
type CardLayoutId = 'cover' | 'bullet_list' | 'comparison' | 'quote' | 'screenshot_showcase' | 'cta';

interface CardSlideDraft {
  layout: CardLayoutId;
  eyebrow?: string;
  title: string;
  subtitle?: string;
  bulletsText?: string;
  leftTitle?: string;
  leftItemsText?: string;
  rightTitle?: string;
  rightItemsText?: string;
  quoteAuthor?: string;
  footer?: string;
  backgroundAssetId?: string;
  screenshotAssetId?: string;
}

const CARD_THEME_OPTIONS: Array<{ value: CardThemeId; label: string }> = [
  { value: 'glass', label: '浅色液态玻璃' },
  { value: 'editorial', label: '杂志编辑风' },
  { value: 'swiss', label: '瑞士国际栅格' },
  { value: 'dark_tech', label: '极客深空发布' },
];

const CARD_FONT_OPTIONS: Array<{ value: BrandFontStyle; label: string }> = [
  { value: 'modern_sans', label: '现代无衬线' },
  { value: 'editorial_serif', label: '编辑人文' },
  { value: 'tech_mono', label: '极客科技' },
];

const CARD_LAYOUT_OPTIONS: Array<{ value: CardLayoutId; label: string }> = [
  { value: 'cover', label: '封面主标题' },
  { value: 'bullet_list', label: '要点清单' },
  { value: 'comparison', label: '左右对比' },
  { value: 'quote', label: '观点金句' },
  { value: 'screenshot_showcase', label: '截图展示' },
  { value: 'cta', label: '结尾引导' },
];

function kindBadgeLabel(kind: string): string {
  if (kind === 'card_slide') return '高清卡片';
  if (kind === 'img2img') return '垫图二改';
  if (kind === 'reference') return '参考图';
  return 'AI 配图';
}

interface SelectedBrandRef {
  id: string;
  label: string;
  url: string;
  kind: 'logo' | 'logo_dark' | 'screenshot';
}

export function CampaignImageStudio({
  enterpriseId,
  campaignId,
  campaignTitle,
  contentFormat,
  defaultPrompt,
  assets,
  brandProfile,
  disabled,
  onChanged,
}: {
  enterpriseId: string;
  campaignId: string;
  campaignTitle: string;
  contentFormat?: string | null;
  defaultPrompt?: string | null;
  assets: CampaignAssetRecord[];
  brandProfile?: ProductProfileRecord | null;
  disabled?: boolean;
  onChanged: () => Promise<void>;
}) {
  const { notify } = useToast();
  const [studioMode, setStudioMode] = useState<'ai' | 'cards'>('ai');
  const [moreOptionsOpen, setMoreOptionsOpen] = useState(false);
  const [prompt, setPrompt] = useState(
    defaultPrompt?.trim() ||
      `为推广内容「${campaignTitle}」设计干净通透、现代科技感的封面配图，Tahoe 液态玻璃质感，避免文字乱码`,
  );
  const [aspectRatio, setAspectRatio] = useState<ImageAspectRatio>(defaultRatioForFormat(contentFormat));
  const [stylePresetId, setStylePresetId] = useState('');
  const [referenceAssetId, setReferenceAssetId] = useState<string>('');
  const [selectedBrandRef, setSelectedBrandRef] = useState<SelectedBrandRef | null>(null);
  const [referenceImageUrl, setReferenceImageUrl] = useState<string>('');
  const [refUrlOpen, setRefUrlOpen] = useState(false);
  const [refUrlInput, setRefUrlInput] = useState('');
  const [brandPickerOpen, setBrandPickerOpen] = useState(false);
  const [uploadingRef, setUploadingRef] = useState(false);
  const refFileInputRef = useRef<HTMLInputElement>(null);

  const [batchCount, setBatchCount] = useState<number>(1);
  const [generating, setGenerating] = useState(false);

  // REQ-042 Engine B: Original SVG -> HD Chinese PNG card designer
  const [cardTheme, setCardTheme] = useState<CardThemeId>(brandProfile?.brandDefaultTheme ?? 'glass');
  const [cardFontStyle, setCardFontStyle] = useState<BrandFontStyle>(brandProfile?.brandFontStyle ?? 'modern_sans');
  const [cardBrandName, setCardBrandName] = useState(brandProfile?.productName ?? '');
  const [cardBgAssetId, setCardBgAssetId] = useState('');
  const [cardShotAssetId, setCardShotAssetId] = useState('');
  const [cardDrafting, setCardDrafting] = useState(false);
  const [cardRendering, setCardRendering] = useState(false);
  const [cardSlides, setCardSlides] = useState<CardSlideDraft[]>([
    {
      layout: 'cover',
      eyebrow: '核心亮点',
      title: campaignTitle.slice(0, 22),
      subtitle: '高清中文排版 · 无乱码 · 一键挂载推广活动',
      footer: '向右滑看更多',
    },
  ]);

  const [busyAssetId, setBusyAssetId] = useState<string | null>(null);
  const [previewAsset, setPreviewAsset] = useState<CampaignAssetRecord | null>(null);

  useEffect(() => {
    setAspectRatio(defaultRatioForFormat(contentFormat));
    if (defaultPrompt?.trim()) {
      setPrompt(defaultPrompt.trim());
    }
    setReferenceAssetId('');
    setSelectedBrandRef(null);
    setReferenceImageUrl('');
    setRefUrlOpen(false);
    setRefUrlInput('');
    setBrandPickerOpen(false);
    setCardBgAssetId('');
    setCardShotAssetId('');
    setMoreOptionsOpen(false);
  }, [campaignId, contentFormat, defaultPrompt]);

  useEffect(() => {
    if (brandProfile?.brandDefaultTheme) {
      setCardTheme(brandProfile.brandDefaultTheme);
    }
    if (brandProfile?.brandFontStyle) {
      setCardFontStyle(brandProfile.brandFontStyle);
    }
    if (brandProfile?.productName && !cardBrandName) {
      setCardBrandName(brandProfile.productName);
    }
  }, [brandProfile?.brandDefaultTheme, brandProfile?.brandFontStyle, brandProfile?.productName]);

  const brandPackOptions: SelectedBrandRef[] = [];
  if (brandProfile?.brandLogo) {
    brandPackOptions.push({
      id: brandProfile.brandLogo.id,
      label: '主 Logo',
      url: resolveBrandAssetUrl(enterpriseId, brandProfile.brandLogo),
      kind: 'logo',
    });
  }
  if (brandProfile?.brandLogoDark) {
    brandPackOptions.push({
      id: brandProfile.brandLogoDark.id,
      label: '反白 Logo',
      url: resolveBrandAssetUrl(enterpriseId, brandProfile.brandLogoDark),
      kind: 'logo_dark',
    });
  }
  for (const shot of brandProfile?.brandScreenshots ?? []) {
    brandPackOptions.push({
      id: shot.id,
      label: shot.title || shot.filename || '产品截图',
      url: resolveBrandAssetUrl(enterpriseId, shot),
      kind: 'screenshot',
    });
  }

  const refAsset = assets.find((a) => a.id === referenceAssetId) ?? null;
  const assetSelectOptions = [
    { value: '', label: '不使用' },
    ...assets.map((a, idx) => ({
      value: a.id,
      label: `#${idx + 1} ${kindBadgeLabel(a.kind)} · ${a.aspectRatio} · ${(a.prompt || '').slice(0, 14)}`,
    })),
    ...(brandProfile?.brandScreenshots ?? []).map((s) => ({
      value: `brand:${s.id}`,
      label: `品牌截图 · ${(s.title || s.filename || '截图').slice(0, 14)}`,
    })),
  ];

  async function handleUploadRefFile(file: File) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      notify('仅支持上传 PNG、JPG 或 WebP 图片', 'error');
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      notify('图片大小须在 12MB 以内', 'error');
      return;
    }
    setUploadingRef(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiUploadFormData<{ asset: CampaignAssetRecord }>(
        `/api/enterprises/${enterpriseId}/campaigns/${campaignId}/images/upload-reference`,
        fd,
      );
      setSelectedBrandRef(null);
      setReferenceImageUrl('');
      setReferenceAssetId(res.asset.id);
      await onChanged();
      notify('本地参考图已上传并设为当前垫图', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '上传参考图失败', 'error');
    } finally {
      setUploadingRef(false);
    }
  }

  function handleImportRefUrl() {
    const trimmed = refUrlInput.trim();
    if (!trimmed.startsWith('https://')) {
      notify('请填写公开的 HTTPS 图片链接（严禁把网址放进提示词）', 'error');
      return;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:') throw new Error('protocol');
    } catch {
      notify('图片链接格式不合法，请输入完整的 https:// 地址', 'error');
      return;
    }
    setReferenceAssetId('');
    setSelectedBrandRef(null);
    setReferenceImageUrl(trimmed);
    setRefUrlInput('');
    setRefUrlOpen(false);
    notify('已挂载参考图片 URL（生图时服务端安全拉取，不写入提示词）', 'success');
  }

  async function handleGenerate() {
    if (prompt.trim().length < 2) {
      notify('请输入配图提示词', 'error');
      return;
    }
    if (/https?:\/\//i.test(prompt)) {
      notify('请勿在文字提示词中直接粘贴网址，请使用上方「粘贴图片 URL」导入参考图', 'error');
      return;
    }
    setGenerating(true);
    try {
      const res = await apiRequest<{ assets?: CampaignAssetRecord[] }>(
        `/api/enterprises/${enterpriseId}/campaigns/${campaignId}/images`,
        {
          method: 'POST',
          body: JSON.stringify({
            prompt: prompt.trim(),
            aspectRatio,
            stylePresetId: stylePresetId || null,
            referenceAssetId: referenceAssetId || null,
            referenceBrandAssetId: selectedBrandRef?.id || null,
            referenceImageUrl: referenceImageUrl || null,
            count: batchCount,
            setAsCover: true,
          }),
        },
      );
      const count = res.assets?.length ?? batchCount;
      notify(
        count > 1
          ? `已批量生成 ${count} 张配图并保存至对象存储`
          : '配图已生成并设为当前封面（已永久保存至对象存储）',
        'success',
      );
      await onChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : '生成配图失败', 'error');
    } finally {
      setGenerating(false);
    }
  }

  async function handleAutoDraftCards() {
    setCardDrafting(true);
    try {
      const res = await apiRequest<{
        brandName: string;
        theme: CardThemeId;
        slides: Array<{
          layout: CardLayoutId;
          eyebrow?: string;
          title: string;
          subtitle?: string;
          bullets?: string[];
          leftTitle?: string;
          leftItems?: string[];
          rightTitle?: string;
          rightItems?: string[];
          quoteAuthor?: string;
          footer?: string;
        }>;
      }>(`/api/enterprises/${enterpriseId}/campaigns/${campaignId}/cards/auto-draft`, {
        method: 'POST',
        body: '{}',
      });
      setCardBrandName(res.brandName || '');
      setCardTheme(res.theme || 'glass');
      setCardSlides(
        res.slides.map((s) => ({
          layout: s.layout,
          eyebrow: s.eyebrow ?? '',
          title: s.title,
          subtitle: s.subtitle ?? '',
          bulletsText: (s.bullets ?? []).join('\n'),
          leftTitle: s.leftTitle ?? '',
          leftItemsText: (s.leftItems ?? []).join('\n'),
          rightTitle: s.rightTitle ?? '',
          rightItemsText: (s.rightItems ?? []).join('\n'),
          quoteAuthor: s.quoteAuthor ?? '',
          footer: s.footer ?? '',
        })),
      );
      notify(`已零成本拆出 ${res.slides.length} 页卡片草稿，可微调后直接渲染 PNG`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '自动拆卡失败', 'error');
    } finally {
      setCardDrafting(false);
    }
  }

  async function handleRenderCards() {
    if (cardSlides.length === 0) return;
    setCardRendering(true);
    try {
      const payloadSlides = cardSlides.map((s) => ({
        layout: s.layout,
        eyebrow: s.eyebrow?.trim() || undefined,
        title: s.title.trim() || campaignTitle.slice(0, 20),
        subtitle: s.subtitle?.trim() || undefined,
        bullets: s.bulletsText
          ? s.bulletsText
              .split('\n')
              .map((l) => l.trim())
              .filter(Boolean)
              .slice(0, 6)
          : undefined,
        leftTitle: s.leftTitle?.trim() || undefined,
        leftItems: s.leftItemsText
          ? s.leftItemsText
              .split('\n')
              .map((l) => l.trim())
              .filter(Boolean)
              .slice(0, 5)
          : undefined,
        rightTitle: s.rightTitle?.trim() || undefined,
        rightItems: s.rightItemsText
          ? s.rightItemsText
              .split('\n')
              .map((l) => l.trim())
              .filter(Boolean)
              .slice(0, 5)
          : undefined,
        quoteAuthor: s.quoteAuthor?.trim() || undefined,
        footer: s.footer?.trim() || undefined,
        backgroundAssetId:
          s.layout === 'cover' && cardBgAssetId && !cardBgAssetId.startsWith('brand:')
            ? cardBgAssetId
            : undefined,
        backgroundBrandAssetId:
          s.layout === 'cover' && cardBgAssetId.startsWith('brand:')
            ? cardBgAssetId.slice('brand:'.length)
            : undefined,
        screenshotAssetId:
          s.layout === 'screenshot_showcase' && cardShotAssetId && !cardShotAssetId.startsWith('brand:')
            ? cardShotAssetId
            : undefined,
        screenshotBrandAssetId:
          s.layout === 'screenshot_showcase' && cardShotAssetId.startsWith('brand:')
            ? cardShotAssetId.slice('brand:'.length)
            : undefined,
      }));
      const res = await apiRequest<{ slides: Array<{ width: number; height: number }> }>(
        `/api/enterprises/${enterpriseId}/campaigns/${campaignId}/cards/render`,
        {
          method: 'POST',
          body: JSON.stringify({
            theme: cardTheme,
            fontStyle: cardFontStyle,
            aspectRatio,
            brandName: cardBrandName.trim() || undefined,
            setFirstAsCover: true,
            slides: payloadSlides,
          }),
        },
      );
      notify(`已渲染 ${res.slides.length} 张高清中文卡片 PNG（零费用）并挂载至活动与工作空间`, 'success');
      await onChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : '渲染高清卡片失败', 'error');
    } finally {
      setCardRendering(false);
    }
  }

  function updateSlide(idx: number, patch: Partial<CardSlideDraft>) {
    setCardSlides((prev) => prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)));
  }

  async function handleSetCover(assetId: string) {
    setBusyAssetId(assetId);
    try {
      await apiRequest(`/api/enterprises/${enterpriseId}/campaigns/${campaignId}/assets/${assetId}/cover`, {
        method: 'POST',
        body: '{}',
      });
      notify('已设为封面图', 'success');
      await onChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : '设置封面失败', 'error');
    } finally {
      setBusyAssetId(null);
    }
  }

  async function handleDelete(assetId: string) {
    setBusyAssetId(assetId);
    try {
      await apiRequest(`/api/enterprises/${enterpriseId}/campaigns/${campaignId}/assets/${assetId}`, {
        method: 'DELETE',
      });
      notify('配图已删除', 'success');
      if (previewAsset?.id === assetId) setPreviewAsset(null);
      if (referenceAssetId === assetId) setReferenceAssetId('');
      if (cardBgAssetId === assetId) setCardBgAssetId('');
      if (cardShotAssetId === assetId) setCardShotAssetId('');
      await onChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : '删除配图失败', 'error');
    } finally {
      setBusyAssetId(null);
    }
  }

  return (
    <div className="ui-card-subtle stack" style={{ gap: 10 }}>
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <strong style={{ fontSize: 13 }}>配图与高清卡片</strong>
        <div className="row" style={{ gap: 6 }}>
          <button
            type="button"
            className={`studio-pill-btn ${studioMode === 'ai' ? 'active' : ''}`}
            onClick={() => setStudioMode('ai')}
          >
            <ImagePlus size={12} style={{ marginRight: 3 }} /> AI 配图
          </button>
          <button
            type="button"
            className={`studio-pill-btn ${studioMode === 'cards' ? 'active' : ''}`}
            onClick={() => setStudioMode('cards')}
          >
            <Layers size={12} style={{ marginRight: 3 }} /> 高清中文卡片
          </button>
        </div>
      </div>

      {/* Finished gallery stays calm and front-and-center */}
      {assets.length > 0 && (
        <div className="studio-asset-grid">
          {assets.map((asset) => (
            <div key={asset.id} className={`studio-asset-card ${asset.isCover ? 'is-cover' : ''}`}>
              <button
                type="button"
                className="studio-asset-thumb-btn"
                title="点击放大预览"
                onClick={() => setPreviewAsset(asset)}
              >
                <img src={asset.url} alt={`${kindBadgeLabel(asset.kind)} ${asset.aspectRatio}`} />
                {asset.isCover && <span className="studio-asset-cover-tag">封面</span>}
              </button>
              <div className="muted" style={{ fontSize: 'var(--text-mini)' }}>
                {kindBadgeLabel(asset.kind)} · {asset.aspectRatio}
              </div>
              <div className="studio-asset-actions">
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-ghost studio-asset-ref-btn"
                  title="选为参考垫图继续二改"
                  onClick={() => {
                    setSelectedBrandRef(null);
                    setReferenceImageUrl('');
                    setReferenceAssetId(asset.id);
                    setStudioMode('ai');
                    notify('已选为参考垫图，输入修改指令即可继续出图', 'success');
                  }}
                >
                  垫图
                </button>
                <a
                  href={`${asset.url}?download=1`}
                  className="ui-btn ui-btn-sm ui-btn-ghost ui-btn-icon"
                  title="下载原图"
                  aria-label="下载原图"
                >
                  <Download size={12} />
                </a>
                {!asset.isCover && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost ui-btn-icon"
                    disabled={busyAssetId === asset.id}
                    title="设为封面"
                    aria-label="设为封面"
                    onClick={() => void handleSetCover(asset.id)}
                  >
                    <Star size={12} />
                  </button>
                )}
                <button
                  type="button"
                  className="ui-btn ui-btn-sm ui-btn-ghost ui-btn-icon"
                  disabled={busyAssetId === asset.id}
                  title="删除配图"
                  aria-label="删除配图"
                  onClick={() => void handleDelete(asset.id)}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {studioMode === 'ai' ? (
        <div className="stack" style={{ gap: 8 }}>
          {/* Reference / Logo / Screenshot Picker Bar right above prompt box */}
          <div className="studio-ref-bar">
            <input
              ref={refFileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void handleUploadRefFile(file);
              }}
            />
            <button
              type="button"
              className="ui-btn ui-btn-sm"
              disabled={uploadingRef || disabled}
              onClick={() => refFileInputRef.current?.click()}
            >
              {uploadingRef ? <Loader2 size={12} className="spin" /> : <Upload size={12} />}
              上传参考图
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-ghost"
              disabled={uploadingRef || disabled}
              onClick={() => {
                setRefUrlOpen((v) => !v);
                setBrandPickerOpen(false);
              }}
            >
              <Link2 size={12} /> 粘贴图片 URL
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-ghost"
              disabled={disabled}
              onClick={() => {
                setBrandPickerOpen((v) => !v);
                setRefUrlOpen(false);
              }}
            >
              <Palette size={12} /> 选用品牌视觉包{brandPackOptions.length > 0 ? `（${brandPackOptions.length}）` : ''}
            </button>
          </div>

          {refUrlOpen && (
            <div className="row" style={{ gap: 6 }}>
              <input
                className="ui-input mono"
                style={{ flex: 1, minWidth: 0, height: 32, fontSize: 12 }}
                placeholder="https://example.com/reference.png（安全拉取，不写入提示词）"
                value={refUrlInput}
                onChange={(e) => setRefUrlInput(e.target.value)}
              />
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-primary"
                disabled={uploadingRef}
                onClick={handleImportRefUrl}
              >
                挂载
              </button>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost ui-btn-icon"
                aria-label="取消"
                onClick={() => setRefUrlOpen(false)}
              >
                <X size={13} />
              </button>
            </div>
          )}

          {brandPickerOpen && (
            <div className="ui-card stack" style={{ gap: 8, padding: 10, border: '1px solid var(--border-subtle)' }}>
              {brandPackOptions.length === 0 ? (
                <span className="muted" style={{ fontSize: 12 }}>
                  暂未配置 L1 品牌视觉包，可前往「知识与产品 → 品牌视觉包」上传 Logo 或产品截图。
                </span>
              ) : (
                <div className="studio-brand-picker-grid">
                  {brandPackOptions.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="studio-brand-picker-item"
                      onClick={() => {
                        setReferenceAssetId('');
                        setReferenceImageUrl('');
                        setSelectedBrandRef(item);
                        setBrandPickerOpen(false);
                        notify(`已选用「${item.label}」作为参考图`, 'success');
                      }}
                    >
                      <div
                        className={`studio-brand-picker-thumb ${
                          item.kind === 'logo_dark' ? 'is-dark' : item.kind === 'screenshot' ? 'is-cover' : ''
                        }`}
                      >
                        <img src={item.url} alt={item.label} />
                      </div>
                      <span
                        style={{
                          fontSize: 11.5,
                          fontWeight: 600,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {item.label}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {(refAsset || selectedBrandRef || referenceImageUrl) && (
            <div
              className="row"
              style={{
                gap: 8,
                padding: '6px 10px',
                borderRadius: 8,
                border: '1px solid var(--border-subtle)',
                background: 'var(--bg-surface)',
              }}
            >
              {refAsset || selectedBrandRef ? (
                <img
                  src={refAsset ? refAsset.url : selectedBrandRef!.url}
                  alt="参考垫图"
                  style={{ width: 32, height: 32, borderRadius: 6, objectFit: 'cover', flexShrink: 0 }}
                />
              ) : (
                <span
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 6,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: 'var(--bg-subtle)',
                    flexShrink: 0,
                  }}
                >
                  <Link2 size={14} className="muted" />
                </span>
              )}
              <span
                className="secondary"
                style={{
                  fontSize: 12,
                  flex: 1,
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {refAsset
                  ? `已选参考垫图：${refAsset.aspectRatio} · ${refAsset.model}`
                  : selectedBrandRef
                    ? `已选品牌素材：${selectedBrandRef.label}`
                    : `已挂载参考 URL：${referenceImageUrl}`}
              </span>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost"
                onClick={() => {
                  setReferenceAssetId('');
                  setSelectedBrandRef(null);
                  setReferenceImageUrl('');
                }}
              >
                <X size={12} /> 清除
              </button>
            </div>
          )}

          <textarea
            className="ui-textarea"
            rows={2}
            placeholder="简洁描述画面主体与氛围（切勿粘贴网址；中文标题海报推荐右侧「高清中文卡片」）…"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />

          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <span className="muted" style={{ fontSize: 11.5 }}>
              默认比例 {aspectRatio}{stylePresetId ? ` · 已选预设` : ''}{batchCount > 1 ? ` · ${batchCount} 张` : ''}
            </span>
            <button
              type="button"
              className="ui-btn ui-btn-sm"
              disabled={generating || disabled}
              onClick={() => void handleGenerate()}
            >
              <ImagePlus size={13} />{' '}
              {generating ? '出图中…' : batchCount > 1 ? `生成 ${batchCount} 张` : '生成配图'}
            </button>
          </div>
        </div>
      ) : (
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <button
            type="button"
            className="ui-btn ui-btn-sm"
            disabled={cardDrafting || disabled}
            onClick={() => void handleAutoDraftCards()}
          >
            <Sparkles size={13} /> {cardDrafting ? '拆卡中…' : '一键拆卡片'}
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-primary"
            disabled={cardRendering || disabled}
            onClick={() => void handleRenderCards()}
          >
            <Layers size={13} /> {cardRendering ? '渲染中…' : `生成高清卡片（${cardSlides.length} 张 · 零费用）`}
          </button>
        </div>
      )}

      {/* Calm collapsible panel for 16-preset selector, batch count, ratio, and per-slide card editor */}
      <button
        type="button"
        className="studio-more-toggle"
        aria-expanded={moreOptionsOpen}
        onClick={() => setMoreOptionsOpen((v) => !v)}
      >
        <span className="row-nowrap" style={{ gap: 6 }}>
          {moreOptionsOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span>更多微调选项</span>
        </span>
        <span className="muted" style={{ fontSize: 11.5, fontWeight: 400 }}>
          {studioMode === 'ai' ? '比例 · 16 套风格预设 · 批量张数' : `比例 · 主题 · 逐页卡片编辑（${cardSlides.length} 页）`}
        </span>
      </button>

      {moreOptionsOpen && (
        <div className="stack" style={{ gap: 10, paddingTop: 2 }}>
          <div className="studio-style-chips">
            {ASPECT_RATIO_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`studio-pill-btn ${aspectRatio === opt.value ? 'active' : ''}`}
                onClick={() => setAspectRatio(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {studioMode === 'ai' ? (
            <div className="grid-2" style={{ gap: 8 }}>
              <label className="ui-label">
                精选营销风格预设
                <AppSelect value={stylePresetId} onChange={setStylePresetId} options={STYLE_PRESET_OPTIONS} />
              </label>
              <label className="ui-label">
                生成张数
                <AppSelect
                  value={String(batchCount)}
                  onChange={(v) => setBatchCount(Number(v) || 1)}
                  options={[
                    { value: '1', label: '1 张（单图）' },
                    { value: '2', label: '2 张（批量套图）' },
                    { value: '3', label: '3 张（批量套图）' },
                    { value: '4', label: '4 张（批量套图）' },
                  ]}
                />
              </label>
            </div>
          ) : (
            <div className="stack" style={{ gap: 10 }}>
              <div className="grid-2" style={{ gap: 8 }}>
                <label className="ui-label">
                  设计主题
                  <AppSelect
                    value={cardTheme}
                    onChange={(v) => setCardTheme(v as CardThemeId)}
                    options={CARD_THEME_OPTIONS}
                  />
                </label>
                <label className="ui-label">
                  字体风格
                  <AppSelect
                    value={cardFontStyle}
                    onChange={(v) => setCardFontStyle(v as BrandFontStyle)}
                    options={CARD_FONT_OPTIONS}
                  />
                </label>
                <label className="ui-label">
                  左下角品牌签名
                  <input
                    className="ui-input"
                    placeholder="例如：AIRumo"
                    value={cardBrandName}
                    onChange={(e) => setCardBrandName(e.target.value)}
                  />
                </label>
                <label className="ui-label">
                  封面叠加 AI 底图（可选）
                  <AppSelect value={cardBgAssetId} onChange={setCardBgAssetId} options={assetSelectOptions} />
                </label>
                <label className="ui-label">
                  截图展示页嵌入图片（可选）
                  <AppSelect value={cardShotAssetId} onChange={setCardShotAssetId} options={assetSelectOptions} />
                </label>
              </div>

              <div className="stack" style={{ gap: 8 }}>
                {cardSlides.map((slide, idx) => (
                  <div
                    key={idx}
                    className="ui-card stack"
                    style={{ gap: 6, padding: 10, border: '1px solid var(--border-subtle)' }}
                  >
                    <div className="row" style={{ justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 12 }}>P{idx + 1}</strong>
                      <div className="row" style={{ gap: 6, flex: 1, minWidth: 160 }}>
                        <AppSelect
                          value={slide.layout}
                          onChange={(v) => updateSlide(idx, { layout: v as CardLayoutId })}
                          options={CARD_LAYOUT_OPTIONS}
                        />
                        <input
                          className="ui-input"
                          style={{ flex: 1, minWidth: 0 }}
                          placeholder="眉标（如：痛点反差）"
                          value={slide.eyebrow ?? ''}
                          onChange={(e) => updateSlide(idx, { eyebrow: e.target.value })}
                        />
                      </div>
                      {cardSlides.length > 1 && (
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-ghost"
                          title="删除本页"
                          onClick={() => setCardSlides((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>

                    <input
                      className="ui-input"
                      placeholder="主标题（建议 ≤16 字）"
                      value={slide.title}
                      onChange={(e) => updateSlide(idx, { title: e.target.value })}
                    />

                    {(slide.layout === 'cover' || slide.layout === 'cta' || slide.layout === 'bullet_list') && (
                      <input
                        className="ui-input"
                        placeholder="副标题或补充说明（可选）"
                        value={slide.subtitle ?? ''}
                        onChange={(e) => updateSlide(idx, { subtitle: e.target.value })}
                      />
                    )}

                    {slide.layout === 'bullet_list' && (
                      <textarea
                        className="ui-textarea"
                        rows={3}
                        placeholder="每行一条要点（建议每条 ≤36 字，最多 5 条）"
                        value={slide.bulletsText ?? ''}
                        onChange={(e) => updateSlide(idx, { bulletsText: e.target.value })}
                      />
                    )}

                    {slide.layout === 'comparison' && (
                      <div className="grid-2" style={{ gap: 6 }}>
                        <div className="stack" style={{ gap: 4 }}>
                          <input
                            className="ui-input"
                            placeholder="左栏标题（旧做法）"
                            value={slide.leftTitle ?? ''}
                            onChange={(e) => updateSlide(idx, { leftTitle: e.target.value })}
                          />
                          <textarea
                            className="ui-textarea"
                            rows={2}
                            placeholder="每行一条痛点"
                            value={slide.leftItemsText ?? ''}
                            onChange={(e) => updateSlide(idx, { leftItemsText: e.target.value })}
                          />
                        </div>
                        <div className="stack" style={{ gap: 4 }}>
                          <input
                            className="ui-input"
                            placeholder="右栏标题（新方案）"
                            value={slide.rightTitle ?? ''}
                            onChange={(e) => updateSlide(idx, { rightTitle: e.target.value })}
                          />
                          <textarea
                            className="ui-textarea"
                            rows={2}
                            placeholder="每行一条改善"
                            value={slide.rightItemsText ?? ''}
                            onChange={(e) => updateSlide(idx, { rightItemsText: e.target.value })}
                          />
                        </div>
                      </div>
                    )}

                    {slide.layout === 'quote' && (
                      <input
                        className="ui-input"
                        placeholder="来源 / 作者（可选）"
                        value={slide.quoteAuthor ?? ''}
                        onChange={(e) => updateSlide(idx, { quoteAuthor: e.target.value })}
                      />
                    )}
                  </div>
                ))}

                {cardSlides.length < 8 && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    onClick={() =>
                      setCardSlides((prev) => [
                        ...prev,
                        { layout: 'bullet_list', eyebrow: '补充要点', title: '新页面标题', bulletsText: '要点 1\n要点 2' },
                      ])
                    }
                  >
                    <Plus size={12} /> 新增卡片页（最多 8 页）
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {previewAsset &&
        createPortal(
          <div
            className="modal-backdrop"
            style={{ zIndex: 1300 }}
            onClick={() => setPreviewAsset(null)}
            role="dialog"
            aria-modal="true"
            aria-label="预览生成配图"
          >
            <div className="modal-panel" style={{ width: 'min(48rem, 100%)' }} onClick={(e) => e.stopPropagation()}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <strong>
                  {kindBadgeLabel(previewAsset.kind)} · {previewAsset.aspectRatio} · {previewAsset.model}
                </strong>
                <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => setPreviewAsset(null)}>
                  关闭
                </button>
              </div>
              <img
                src={previewAsset.url}
                alt="配图预览"
                className="studio-lightbox-img"
                style={{ maxHeight: '66vh', width: '100%', objectFit: 'contain' }}
              />
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <span className="muted" style={{ fontSize: 'var(--text-caption)', flex: '1 1 200px' }}>
                  {previewAsset.prompt}
                </span>
                <a href={`${previewAsset.url}?download=1`} className="ui-btn ui-btn-sm ui-btn-primary">
                  <Download size={13} /> 下载原图
                </a>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
