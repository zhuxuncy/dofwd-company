import {
  VISUAL_CARD_DIMENSIONS,
  type ImageAspectRatio,
  type VisualCardItemInput,
  type VisualCardItemTone,
  type VisualCardLayout,
  type VisualCardSlideInput,
  type VisualCardTheme,
} from '@dofwd-company/contracts';
import { withSharedChromiumBrowser } from './chromium-runtime.js';
import {
  resolveBrandVisualPalette,
  sanitizeSvgText,
  type BrandFontStyle,
  type BrandVisualPalette,
} from './visual-card-renderer.js';

export const EDITORIAL_ONLY_LAYOUTS = new Set<VisualCardLayout>([
  'editorial_cover',
  'bento_grid',
  'step_flow',
  'feature_spotlight',
  'promo_poster',
  'news_brief',
  'stat_highlight',
]);

export interface RenderEditorialCardOptions {
  slide: VisualCardSlideInput;
  theme: VisualCardTheme;
  aspectRatio: ImageAspectRatio;
  slideIndex: number;
  slideTotal: number;
  showPageNumber?: boolean;
  pageNumber?: number;
  pageTotal?: number;
  brandName?: string;
  brandAccent?: string;
  brandLogoDataUri?: string;
  brandLogoDarkDataUri?: string;
  fontStyle?: BrandFontStyle;
  backgroundDataUri?: string;
  heroImageDataUri?: string;
}

const FONT_STACKS: Record<BrandFontStyle, string> = {
  modern_sans: 'Inter, "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif',
  editorial_serif: '"Songti SC", "STSong", "Noto Serif CJK SC", Georgia, serif',
  tech_mono: '"PingFang SC", "SF Mono", Menlo, "Noto Sans CJK SC", monospace',
};

const TONE_COLORS: Record<VisualCardItemTone, { bg: string; iconBg: string; fg: string; border: string }> = {
  blue: { bg: '#F4F7FF', iconBg: '#E4ECFF', fg: '#2960DF', border: '#DCE6FF' },
  lavender: { bg: '#F6F4FF', iconBg: '#ECE8FF', fg: '#5B4DF0', border: '#E4DDFF' },
  pink: { bg: '#FDF4F8', iconBg: '#FBE4EE', fg: '#C83E7D', border: '#F6D8E6' },
  mint: { bg: '#F1FBF7', iconBg: '#DBF5EA', fg: '#0D9468', border: '#CFEFE1' },
  neutral: { bg: '#F7F8FA', iconBg: '#ECEEF2', fg: '#35383E', border: '#E6E8EC' },
};

const DARK_TONE_COLORS: Record<VisualCardItemTone, { bg: string; iconBg: string; fg: string; border: string }> = {
  blue: { bg: 'rgba(59,130,246,0.12)', iconBg: 'rgba(59,130,246,0.22)', fg: '#93C5FD', border: 'rgba(96,165,250,0.26)' },
  lavender: { bg: 'rgba(139,92,246,0.12)', iconBg: 'rgba(139,92,246,0.22)', fg: '#C4B5FD', border: 'rgba(167,139,250,0.26)' },
  pink: { bg: 'rgba(236,72,153,0.12)', iconBg: 'rgba(236,72,153,0.22)', fg: '#F9A8D4', border: 'rgba(244,114,182,0.26)' },
  mint: { bg: 'rgba(16,185,129,0.12)', iconBg: 'rgba(16,185,129,0.22)', fg: '#6EE7B7', border: 'rgba(52,211,153,0.26)' },
  neutral: { bg: 'rgba(148,163,184,0.10)', iconBg: 'rgba(148,163,184,0.18)', fg: '#CBD5E1', border: 'rgba(148,163,184,0.24)' },
};

const ICON_CYCLE: readonly string[] = ['sparkles', 'search', 'layers', 'users', 'compass', 'zap'];
const TONE_CYCLE: readonly VisualCardItemTone[] = ['blue', 'lavender', 'mint', 'pink', 'neutral'];

const SVG_ICONS: Record<string, string> = {
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  sparkles: '<path d="M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3Z"/>',
  layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  compass: '<circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  zap: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
  rocket: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09Z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2Z"/>',
  heart: '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>',
  bookmark: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  arrow: '<line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>',
  award: '<circle cx="12" cy="8" r="6"/><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/>',
  wand: '<path d="m15 4-1 1 5 5 1-1a2.12 2.12 0 0 0-3-3l-2-2Z"/><path d="m14 5-9.5 9.5a2.12 2.12 0 0 0 3 3L17 8"/>',
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  chart: '<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>',
  lightbulb: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeImageSrc(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^data:image\/(png|jpeg|jpg|webp);base64,[a-zA-Z0-9+/=]+$/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function renderSvgIcon(name: string | undefined, size: number, color: string): string {
  const key = (name ?? 'sparkles').trim().toLowerCase();
  const body = SVG_ICONS[key] ?? SVG_ICONS.sparkles!;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
}

export function renderHighlightedTitleHtml(title: string, highlightWord?: string): string {
  const cleanTitle = sanitizeSvgText(title);
  const cleanWord = highlightWord ? sanitizeSvgText(highlightWord).trim() : '';
  if (!cleanWord) return escapeHtml(cleanTitle);
  const idx = cleanTitle.indexOf(cleanWord);
  if (idx === -1) return escapeHtml(cleanTitle);
  const before = cleanTitle.slice(0, idx);
  const match = cleanTitle.slice(idx, idx + cleanWord.length);
  const after = cleanTitle.slice(idx + cleanWord.length);
  return `${escapeHtml(before)}<span class="hl-accent">${escapeHtml(match)}</span>${escapeHtml(after)}`;
}

/**
 * Determines whether a slide should be rendered by the Chromium magazine-grade HTML/CSS engine
 * instead of the legacy SVG renderer. `screenshot_showcase` always stays on the Resvg path.
 */
export function shouldUseEditorialRenderer(
  slide: VisualCardSlideInput,
  heroImageDataUri?: string | null,
): boolean {
  if (slide.layout === 'screenshot_showcase') return false;
  if (EDITORIAL_ONLY_LAYOUTS.has(slide.layout)) return true;
  return Boolean(
    heroImageDataUri ||
      (slide.items && slide.items.length > 0) ||
      (slide.highlightWord && slide.highlightWord.trim()) ||
      (slide.tags && slide.tags.length > 0),
  );
}

function resolveToneStyle(
  tone: VisualCardItemTone | undefined,
  idx: number,
  isDark: boolean,
) {
  const key = tone ?? TONE_CYCLE[idx % TONE_CYCLE.length]!;
  return isDark ? DARK_TONE_COLORS[key] : TONE_COLORS[key];
}

function renderTagPills(tags: readonly string[] | undefined, extraClass = ''): string {
  const list = (tags ?? []).map((t) => sanitizeSvgText(t)).filter(Boolean).slice(0, 5);
  if (list.length === 0) return '';
  return `<div class="tag-row ${extraClass}">${list.map((t) => `<span class="tag-pill">${escapeHtml(t)}</span>`).join('')}</div>`;
}

function normalizeItems(slide: VisualCardSlideInput): VisualCardItemInput[] {
  if (slide.items && slide.items.length > 0) {
    return slide.items.slice(0, 6);
  }
  return (slide.bullets ?? []).slice(0, 6).map((line, i) => ({
    title: sanitizeSvgText(line),
    icon: ICON_CYCLE[i % ICON_CYCLE.length],
    tone: TONE_CYCLE[i % TONE_CYCLE.length],
  }));
}

function renderGeometricArtFallback(palette: BrandVisualPalette, tags?: readonly string[]): string {
  const isDark = palette.mode === 'dark';
  const cards = [
    { tone: isDark ? DARK_TONE_COLORS.blue : TONE_COLORS.blue, icon: 'search', label: tags?.[0] || '快速发现', sub: '分类 · 搜索 · 排序' },
    { tone: isDark ? DARK_TONE_COLORS.lavender : TONE_COLORS.lavender, icon: 'sparkles', label: tags?.[1] || '能力一览', sub: '场景清晰 · 一看就懂' },
    { tone: isDark ? DARK_TONE_COLORS.pink : TONE_COLORS.pink, icon: 'users', label: tags?.[2] || '作者主页', sub: '更多公开精选合集' },
  ];
  return `
    <div class="hero-geo-stage">
      <div class="hero-geo-grid">
        ${cards
          .map(
            (c, i) => `
          <div class="geo-tile geo-tile-${i}" style="background:${c.tone.bg};border-color:${c.tone.border};">
            <div class="geo-icon" style="background:${c.tone.iconBg};">${renderSvgIcon(c.icon, 28, c.tone.fg)}</div>
            <div class="geo-label">${escapeHtml(sanitizeSvgText(c.label))}</div>
            <div class="geo-sub">${escapeHtml(c.sub)}</div>
          </div>`,
          )
          .join('')}
      </div>
    </div>
  `;
}

function renderEditorialBody(opts: {
  slide: VisualCardSlideInput;
  palette: BrandVisualPalette;
  heroSrc: string | null;
  compact: boolean;
}): string {
  const { slide, palette, heroSrc, compact } = opts;
  const isDark = palette.mode === 'dark';
  const titleHtml = renderHighlightedTitleHtml(slide.title, slide.highlightWord);
  const subtitleText = slide.subtitle ? sanitizeSvgText(slide.subtitle) : '';
  const items = normalizeItems(slide);

  if (slide.layout === 'editorial_cover' || slide.layout === 'cover') {
    const heroStage = heroSrc
      ? `<div class="hero-stage"><img class="hero-img" src="${heroSrc}" alt="" /></div>`
      : renderGeometricArtFallback(palette, slide.tags);
    return `
      <div class="cover-layout">
        <div class="cover-head">
          <h1 class="cover-title ${compact ? 'is-compact' : ''}">${titleHtml}</h1>
          ${subtitleText ? `<p class="cover-sub">${escapeHtml(subtitleText)}</p>` : ''}
          ${renderTagPills(slide.tags, 'cover-tags')}
        </div>
        ${heroStage}
      </div>
    `;
  }

  if (slide.layout === 'bento_grid') {
    const hasHero = Boolean(heroSrc);
    const displayItems = items.slice(0, hasHero ? 4 : 6);
    const oddWideFirst = !hasHero && displayItems.length >= 3 && displayItems.length % 2 === 1;
    const isSpacious = !hasHero && displayItems.length <= 4;
    const banner = heroSrc
      ? `<div class="bento-banner"><img class="hero-img" src="${heroSrc}" alt="" /></div>`
      : '';
    const ctaText = slide.ctaText ? sanitizeSvgText(slide.ctaText) : '';
    const tiles = displayItems
      .map((item, idx) => {
        const tone = resolveToneStyle(item.tone, idx, isDark);
        const spanClass = oddWideFirst && idx === 0 ? 'bento-span-2' : '';
        const iconSvg = renderSvgIcon(item.icon ?? ICON_CYCLE[idx % ICON_CYCLE.length], isSpacious ? 26 : 24, tone.fg);
        return `
          <div class="bento-card ${spanClass}" style="background:${tone.bg};border-color:${tone.border};">
            <div class="bento-card-top">
              <div class="icon-box" style="background:${tone.iconBg};">${iconSvg}</div>
              ${item.badge ? `<span class="mini-badge" style="color:${tone.fg};background:${tone.iconBg};">${escapeHtml(sanitizeSvgText(item.badge))}</span>` : ''}
            </div>
            <div class="bento-card-copy">
              <div class="bento-title">${escapeHtml(sanitizeSvgText(item.title))}</div>
              ${item.description ? `<div class="bento-desc">${escapeHtml(sanitizeSvgText(item.description))}</div>` : ''}
            </div>
          </div>
        `;
      })
      .join('');
    return `
      <div class="section-layout">
        <div class="section-head">
          <h2 class="section-title">${titleHtml}</h2>
          ${subtitleText ? `<p class="section-sub">${escapeHtml(subtitleText)}</p>` : ''}
        </div>
        ${banner}
        <div class="bento-grid ${isSpacious ? 'is-spacious' : ''}">${tiles}</div>
        ${ctaText ? `<div class="bento-cta-strip"><span>${escapeHtml(ctaText)}</span>${renderSvgIcon('arrow', 22, palette.accentText)}</div>` : ''}
        ${renderTagPills(slide.tags, 'footer-tags')}
      </div>
    `;
  }

  if (slide.layout === 'promo_poster') {
    const ctaBtn = slide.ctaText
      ? sanitizeSvgText(slide.ctaText)
      : slide.bullets?.[0]
        ? sanitizeSvgText(slide.bullets[0])
        : '立即体验';
    const visualStage = heroSrc
      ? `<div class="poster-hero"><img class="hero-img" src="${heroSrc}" alt="" /></div>`
      : `<div class="poster-hero is-brand-art">
          <div class="poster-orb poster-orb-a"></div>
          <div class="poster-orb poster-orb-b"></div>
          <div class="poster-glass-emblem">
            <div class="poster-emblem-icon">${renderSvgIcon(items[0]?.icon ?? 'sparkles', 56, '#ffffff')}</div>
            ${slide.statValue ? `<div class="poster-emblem-stat">${escapeHtml(sanitizeSvgText(slide.statValue))}</div>` : ''}
            ${slide.statLabel ? `<div class="poster-emblem-label">${escapeHtml(sanitizeSvgText(slide.statLabel))}</div>` : ''}
          </div>
        </div>`;
    return `
      <div class="poster-layout">
        ${visualStage}
        <div class="poster-copy">
          <h1 class="poster-title ${compact ? 'is-compact' : ''}">${titleHtml}</h1>
          ${subtitleText ? `<p class="poster-sub">${escapeHtml(subtitleText)}</p>` : ''}
          ${renderTagPills(slide.tags, 'poster-tags')}
          <div class="poster-cta-bar">
            <span class="poster-cta-text">${escapeHtml(ctaBtn)}</span>
            <span class="poster-cta-arrow">${renderSvgIcon('arrow', 24, '#ffffff')}</span>
          </div>
        </div>
      </div>
    `;
  }

  if (slide.layout === 'news_brief') {
    const banner = heroSrc
      ? `<div class="news-banner"><img class="hero-img" src="${heroSrc}" alt="" /></div>`
      : '';
    const newsBadge = slide.statValue ? sanitizeSvgText(slide.statValue) : '';
    const newsItems = items.slice(0, 4);
    const rows = newsItems
      .map((item, idx) => {
        const tone = resolveToneStyle(item.tone, idx, isDark);
        return `
          <div class="news-row" style="border-color:${palette.border};background:${palette.cardSurface};">
            <div class="news-index" style="color:${tone.fg};background:${tone.iconBg};">${String(idx + 1).padStart(2, '0')}</div>
            <div class="news-row-copy">
              <div class="news-row-head">
                <span class="news-row-title">${escapeHtml(sanitizeSvgText(item.title))}</span>
                ${item.badge ? `<span class="mini-badge" style="color:${tone.fg};background:${tone.iconBg};">${escapeHtml(sanitizeSvgText(item.badge))}</span>` : ''}
              </div>
              ${item.description ? `<div class="news-row-desc">${escapeHtml(sanitizeSvgText(item.description))}</div>` : ''}
            </div>
          </div>
        `;
      })
      .join('');
    return `
      <div class="news-layout">
        <div class="news-masthead">
          <div class="news-masthead-line">
            <span class="news-kicker">${escapeHtml(sanitizeSvgText(slide.statLabel || '产品快讯'))}</span>
            ${newsBadge ? `<span class="news-badge">${escapeHtml(newsBadge)}</span>` : ''}
          </div>
          <h1 class="news-title ${compact ? 'is-compact' : ''}">${titleHtml}</h1>
          ${subtitleText ? `<p class="news-lead">${escapeHtml(subtitleText)}</p>` : ''}
        </div>
        ${banner}
        <div class="news-list">${rows}</div>
        ${renderTagPills(slide.tags, 'footer-tags')}
      </div>
    `;
  }

  if (slide.layout === 'stat_highlight') {
    const fallbackStat = items[0]?.badge || items[0]?.title || '重点';
    const statValue = slide.statValue ? sanitizeSvgText(slide.statValue) : sanitizeSvgText(fallbackStat);
    const statLabel = slide.statLabel
      ? sanitizeSvgText(slide.statLabel)
      : subtitleText || '核心数据指标';
    const proofItems = items.slice(0, 3);
    const rows = proofItems
      .map((item, idx) => {
        const tone = resolveToneStyle(item.tone, idx, isDark);
        return `
          <div class="stat-proof-card" style="background:${tone.bg};border-color:${tone.border};">
            <div class="icon-box" style="background:${tone.iconBg};">${renderSvgIcon(item.icon ?? 'chart', 22, tone.fg)}</div>
            <div class="anatomy-copy">
              <div class="anatomy-title">${escapeHtml(sanitizeSvgText(item.title))}</div>
              ${item.description ? `<div class="anatomy-desc">${escapeHtml(sanitizeSvgText(item.description))}</div>` : ''}
            </div>
          </div>
        `;
      })
      .join('');
    return `
      <div class="section-layout stat-layout">
        <div class="section-head">
          <h2 class="section-title">${titleHtml}</h2>
        </div>
        <div class="stat-hero-card">
          <div class="stat-hero-glow"></div>
          <div class="stat-hero-value">${escapeHtml(statValue)}</div>
          <div class="stat-hero-label">${escapeHtml(statLabel)}</div>
          ${subtitleText && slide.statLabel ? `<div class="stat-hero-sub">${escapeHtml(subtitleText)}</div>` : ''}
        </div>
        ${rows ? `<div class="stat-proof-list">${rows}</div>` : ''}
        ${renderTagPills(slide.tags, 'footer-tags')}
      </div>
    `;
  }

  if (slide.layout === 'step_flow') {
    const steps = items.slice(0, heroSrc ? 4 : 5);
    const spot = heroSrc
      ? `<div class="step-spot"><img class="hero-img" src="${heroSrc}" alt="" /></div>`
      : '';
    const timeline = steps
      .map((item, idx) => {
        const tone = resolveToneStyle(item.tone, idx, isDark);
        const isFirst = idx === 0;
        const iconSvg = renderSvgIcon(item.icon ?? ICON_CYCLE[idx % ICON_CYCLE.length], 22, tone.fg);
        return `
          <div class="step-row">
            <div class="step-node ${isFirst ? 'is-primary' : ''}">${String(idx + 1).padStart(2, '0')}</div>
            <div class="step-card" style="background:${palette.cardSurface};border-color:${palette.border};">
              <div class="step-card-head">
                <div class="icon-box-sm" style="background:${tone.iconBg};">${iconSvg}</div>
                <span class="step-title">${escapeHtml(sanitizeSvgText(item.title))}</span>
                ${item.badge ? `<span class="mini-badge" style="color:${tone.fg};background:${tone.iconBg};margin-left:auto;">${escapeHtml(sanitizeSvgText(item.badge))}</span>` : ''}
              </div>
              ${item.description ? `<div class="step-desc">${escapeHtml(sanitizeSvgText(item.description))}</div>` : ''}
            </div>
          </div>
        `;
      })
      .join('');
    return `
      <div class="section-layout">
        <div class="section-head">
          <h2 class="section-title">${titleHtml}</h2>
          ${subtitleText ? `<p class="section-sub">${escapeHtml(subtitleText)}</p>` : ''}
        </div>
        ${spot}
        <div class="step-timeline">${timeline}</div>
        ${renderTagPills(slide.tags, 'footer-tags')}
      </div>
    `;
  }

  if (slide.layout === 'feature_spotlight') {
    const stage = heroSrc
      ? `<div class="spotlight-stage"><img class="hero-img" src="${heroSrc}" alt="" /></div>`
      : `<div class="spotlight-stage is-graphic">
          <div class="spot-orb"></div>
          <div class="spot-icon-wrap">${renderSvgIcon(items[0]?.icon ?? 'sparkles', 44, palette.primaryAccent)}</div>
          ${renderTagPills(slide.tags, 'spot-tags')}
        </div>`;
    const rows = items
      .slice(0, 4)
      .map((item, idx) => {
        const tone = resolveToneStyle(item.tone, idx, isDark);
        return `
          <div class="anatomy-card" style="background:${tone.bg};border-color:${tone.border};">
            <div class="icon-box" style="background:${tone.iconBg};">${renderSvgIcon(item.icon ?? ICON_CYCLE[idx % ICON_CYCLE.length], 24, tone.fg)}</div>
            <div class="anatomy-copy">
              <div class="anatomy-head">
                <span class="anatomy-title">${escapeHtml(sanitizeSvgText(item.title))}</span>
                ${item.badge ? `<span class="mini-badge" style="color:${tone.fg};background:${tone.iconBg};">${escapeHtml(sanitizeSvgText(item.badge))}</span>` : ''}
              </div>
              ${item.description ? `<div class="anatomy-desc">${escapeHtml(sanitizeSvgText(item.description))}</div>` : ''}
            </div>
          </div>
        `;
      })
      .join('');
    return `
      <div class="section-layout">
        <div class="section-head">
          <h2 class="section-title">${titleHtml}</h2>
          ${subtitleText ? `<p class="section-sub">${escapeHtml(subtitleText)}</p>` : ''}
        </div>
        ${stage}
        <div class="anatomy-list">${rows}</div>
      </div>
    `;
  }

  if (slide.layout === 'comparison') {
    const leftItems = (slide.leftItems ?? []).slice(0, 5);
    const rightItems = (slide.rightItems ?? []).slice(0, 5);
    return `
      <div class="section-layout">
        <div class="section-head">
          <h2 class="section-title">${titleHtml}</h2>
          ${subtitleText ? `<p class="section-sub">${escapeHtml(subtitleText)}</p>` : ''}
        </div>
        <div class="cmp-grid">
          <div class="cmp-col is-muted">
            <div class="cmp-head">${escapeHtml(sanitizeSvgText(slide.leftTitle || '旧做法'))}</div>
            ${leftItems.map((it) => `<div class="cmp-item"><span class="cmp-dot"></span><span>${escapeHtml(sanitizeSvgText(it))}</span></div>`).join('')}
          </div>
          <div class="cmp-col is-accent">
            <div class="cmp-head">${escapeHtml(sanitizeSvgText(slide.rightTitle || '新方式'))}</div>
            ${rightItems.map((it) => `<div class="cmp-item">${renderSvgIcon('check', 20, palette.primaryAccent)}<span>${escapeHtml(sanitizeSvgText(it))}</span></div>`).join('')}
          </div>
        </div>
      </div>
    `;
  }

  if (slide.layout === 'quote') {
    return `
      <div class="quote-layout">
        <div class="quote-card">
          <div class="quote-mark">“</div>
          <p class="quote-text">${titleHtml}</p>
          ${slide.quoteAuthor ? `<div class="quote-author">— ${escapeHtml(sanitizeSvgText(slide.quoteAuthor))}</div>` : ''}
        </div>
      </div>
    `;
  }

  if (slide.layout === 'cta') {
    const ctaBtn = slide.ctaText
      ? sanitizeSvgText(slide.ctaText)
      : slide.bullets?.[0]
        ? sanitizeSvgText(slide.bullets[0])
        : '立即体验';
    const supportingItems: VisualCardItemInput[] =
      slide.items && slide.items.length > 0
        ? slide.items.slice(0, 3)
        : (slide.bullets ?? []).slice(1, 4).map((line, i) => ({
            title: sanitizeSvgText(line),
            icon: ICON_CYCLE[i % ICON_CYCLE.length],
            tone: TONE_CYCLE[i % TONE_CYCLE.length],
          }));
    const supportHtml =
      supportingItems.length > 0
        ? `<div class="cta-support-list">
            ${supportingItems
              .map((item, idx) => {
                const tone = resolveToneStyle(item.tone, idx, isDark);
                return `
                  <div class="cta-support-row" style="background:${tone.bg};border-color:${tone.border};">
                    <div class="icon-box-sm" style="background:${tone.iconBg};">${renderSvgIcon(item.icon ?? 'check', 20, tone.fg)}</div>
                    <div class="cta-support-copy">
                      <div class="cta-support-title">${escapeHtml(sanitizeSvgText(item.title))}</div>
                      ${item.description ? `<div class="cta-support-desc">${escapeHtml(sanitizeSvgText(item.description))}</div>` : ''}
                    </div>
                  </div>`;
              })
              .join('')}
          </div>`
        : '';
    return `
      <div class="cta-layout ${supportingItems.length > 0 ? 'has-support' : 'is-solo'}">
        <div class="cta-card">
          <div class="cta-medallion">${renderSvgIcon('rocket', 34, '#ffffff')}</div>
          ${heroSrc ? `<div class="cta-thumb"><img class="hero-img" src="${heroSrc}" alt="" /></div>` : ''}
          <h2 class="cta-title">${titleHtml}</h2>
          ${subtitleText ? `<p class="cta-sub">${escapeHtml(subtitleText)}</p>` : ''}
          <div class="cta-pill">${escapeHtml(ctaBtn)}</div>
        </div>
        ${supportHtml}
        ${renderTagPills(slide.tags, 'cta-tags')}
      </div>
    `;
  }

  // Upgraded editorial bullet_list fallback
  const rows = items.slice(0, 5).map((item, idx) => {
    const tone = resolveToneStyle(item.tone, idx, isDark);
    return `
      <div class="anatomy-card" style="background:${palette.cardSurface};border-color:${palette.border};">
        <div class="icon-box" style="background:${tone.iconBg};">${renderSvgIcon(item.icon ?? ICON_CYCLE[idx % ICON_CYCLE.length], 24, tone.fg)}</div>
        <div class="anatomy-copy">
          <div class="anatomy-title">${escapeHtml(sanitizeSvgText(item.title))}</div>
          ${item.description ? `<div class="anatomy-desc">${escapeHtml(sanitizeSvgText(item.description))}</div>` : ''}
        </div>
      </div>
    `;
  });
  return `
    <div class="section-layout">
      <div class="section-head">
        <h2 class="section-title">${titleHtml}</h2>
        ${subtitleText ? `<p class="section-sub">${escapeHtml(subtitleText)}</p>` : ''}
      </div>
      ${heroSrc ? `<div class="step-spot"><img class="hero-img" src="${heroSrc}" alt="" /></div>` : ''}
      <div class="anatomy-list">${rows.join('')}</div>
    </div>
  `;
}

export function buildEditorialCardHtml(opts: RenderEditorialCardOptions): {
  html: string;
  width: number;
  height: number;
} {
  const { width, height } = VISUAL_CARD_DIMENSIONS[opts.aspectRatio] ?? VISUAL_CARD_DIMENSIONS['3:4'];
  const palette = resolveBrandVisualPalette(opts.theme, opts.brandAccent);
  const isDark = palette.mode === 'dark';
  const compact = height <= 1080;
  const fontStack = FONT_STACKS[opts.fontStyle ?? 'modern_sans'];
  const heroSrc = sanitizeImageSrc(opts.heroImageDataUri);
  const logoSrc = sanitizeImageSrc(
    isDark ? opts.brandLogoDarkDataUri || opts.brandLogoDataUri : opts.brandLogoDataUri || opts.brandLogoDarkDataUri,
  );
  const eyebrow = opts.slide.eyebrow ? sanitizeSvgText(opts.slide.eyebrow) : '';
  const brandName = opts.brandName ? sanitizeSvgText(opts.brandName) : '';
  const footer = opts.slide.footer ? sanitizeSvgText(opts.slide.footer) : '';
  const showPageBadge = Boolean(opts.showPageNumber);
  const resolvedPageNumber = opts.pageNumber ?? opts.slideIndex + 1;
  const resolvedPageTotal = Math.max(resolvedPageNumber, opts.pageTotal ?? Math.max(1, opts.slideTotal));
  const pageBadge = showPageBadge
    ? `${String(resolvedPageNumber).padStart(2, '0')} / ${String(resolvedPageTotal).padStart(2, '0')}`
    : '';

  const bodyHtml = renderEditorialBody({
    slide: opts.slide,
    palette,
    heroSrc,
    compact,
  });

  const html = `<!doctype html>
<html lang="zh-Hans">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    font-family: ${fontStack};
    background: ${palette.canvasBg};
    color: ${palette.textPrimary};
    -webkit-font-smoothing: antialiased;
  }
  .artboard {
    position: relative;
    width: ${width}px;
    height: ${height}px;
    padding: ${compact ? 36 : 44}px;
    display: flex;
    background: ${isDark
      ? `radial-gradient(circle at 88% 12%, ${palette.accentSoft}, transparent 42%), ${palette.canvasBg}`
      : `radial-gradient(circle at 92% 6%, ${palette.accentSoft}, transparent 38%), ${palette.canvasBg}`};
  }
  .stage {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    background: ${palette.panelBg};
    border: 1.5px solid ${palette.border};
    border-radius: 28px;
    padding: ${compact ? '36px 42px 30px' : '46px 50px 36px'};
    box-shadow: ${isDark ? '0 24px 60px rgba(0,0,0,0.42)' : '0 16px 44px rgba(15, 23, 42, 0.06)'};
    overflow: hidden;
  }
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: ${compact ? 22 : 30}px;
    flex: none;
  }
  .eyebrow-pill {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 8px 18px;
    border-radius: 999px;
    background: ${palette.accentSoft};
    color: ${palette.accentText};
    font-size: 20px;
    font-weight: 700;
    letter-spacing: 0.02em;
  }
  .eyebrow-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: ${palette.primaryAccent};
  }
  .page-badge {
    font-size: 20px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: ${palette.textMuted};
  }
  .main-area {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .hl-accent {
    color: ${palette.accentText};
    background: linear-gradient(transparent 70%, ${palette.accentSoft} 70%);
    padding: 0 4px;
    border-radius: 4px;
  }
  .cover-layout {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: ${compact ? 24 : 34}px;
    min-height: 0;
  }
  .cover-head {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .cover-title {
    font-size: 74px;
    font-weight: 900;
    line-height: 1.15;
    letter-spacing: -0.025em;
    color: ${palette.textPrimary};
  }
  .cover-title.is-compact { font-size: 58px; }
  .cover-sub {
    font-size: 29px;
    line-height: 1.48;
    color: ${palette.textBody};
    max-width: 96%;
  }
  .tag-row {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
  }
  .tag-pill {
    display: inline-flex;
    align-items: center;
    padding: 9px 18px;
    border-radius: 999px;
    background: ${palette.cardSurface};
    border: 1.5px solid ${palette.border};
    color: ${palette.textBody};
    font-size: 20px;
    font-weight: 600;
  }
  .hero-stage {
    flex: 1;
    min-height: 260px;
    border-radius: 24px;
    overflow: hidden;
    border: 2px solid ${isDark ? palette.border : '#ffffff'};
    box-shadow: 0 18px 42px rgba(15, 23, 42, 0.08);
    background: ${palette.cardSurface};
  }
  .hero-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .hero-geo-stage {
    flex: 1;
    display: flex;
    align-items: stretch;
    min-height: 260px;
  }
  .hero-geo-grid {
    flex: 1;
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 20px;
  }
  .geo-tile {
    border: 1.5px solid transparent;
    border-radius: 24px;
    padding: 28px;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    gap: 10px;
  }
  .geo-tile-0 { grid-column: span 2; }
  .geo-icon {
    width: 58px;
    height: 58px;
    border-radius: 16px;
    display: grid;
    place-items: center;
    margin-bottom: auto;
  }
  .geo-label { font-size: 30px; font-weight: 800; color: ${palette.textPrimary}; }
  .geo-sub { font-size: 21px; color: ${palette.textMuted}; }

  .section-layout {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: ${compact ? 18 : 24}px;
    min-height: 0;
  }
  .section-head { display: flex; flex-direction: column; gap: 10px; flex: none; }
  .section-title {
    font-size: ${compact ? 42 : 52}px;
    font-weight: 900;
    line-height: 1.2;
    letter-spacing: -0.02em;
    color: ${palette.textPrimary};
  }
  .section-sub { font-size: ${compact ? 22 : 25}px; line-height: 1.45; color: ${palette.textMuted}; }
  .bento-banner {
    height: ${compact ? 180 : 300}px;
    flex: none;
    border-radius: 22px;
    overflow: hidden;
    border: 2px solid ${isDark ? palette.border : '#ffffff'};
    box-shadow: 0 12px 30px rgba(15, 23, 42, 0.06);
  }
  .bento-grid {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: ${compact ? 14 : 20}px;
    align-content: start;
  }
  .bento-grid.is-spacious {
    align-content: stretch;
    grid-auto-rows: 1fr;
    gap: ${compact ? 16 : 24}px;
  }
  .bento-card {
    border: 1.5px solid transparent;
    border-radius: 22px;
    padding: ${compact ? 18 : 24}px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .bento-grid.is-spacious .bento-card {
    padding: ${compact ? 24 : 32}px;
    justify-content: space-between;
  }
  .bento-card-copy { display: flex; flex-direction: column; gap: 10px; }
  .bento-grid.is-spacious .bento-title { font-size: ${compact ? 25 : 30}px; }
  .bento-grid.is-spacious .bento-desc { font-size: ${compact ? 19 : 22}px; line-height: 1.56; }
  .bento-cta-strip {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 18px 24px;
    border-radius: 18px;
    background: ${palette.accentSoft};
    color: ${palette.accentText};
    font-size: 22px;
    font-weight: 800;
  }
  .bento-span-2 { grid-column: span 2; }

  .poster-layout {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: ${compact ? 22 : 30}px;
  }
  .poster-hero {
    flex: 1;
    min-height: 300px;
    border-radius: 26px;
    overflow: hidden;
    border: 2px solid ${isDark ? palette.border : '#ffffff'};
    box-shadow: 0 20px 48px rgba(15, 23, 42, 0.12);
    background: ${palette.cardSurface};
  }
  .poster-hero.is-brand-art {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    background: linear-gradient(145deg, ${palette.primaryAccent}, #1e40af);
    border: none;
  }
  .poster-orb {
    position: absolute;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.16);
    filter: blur(18px);
  }
  .poster-orb-a { width: 320px; height: 320px; top: -70px; right: -40px; }
  .poster-orb-b { width: 220px; height: 220px; bottom: -50px; left: -30px; background: rgba(147, 197, 253, 0.28); }
  .poster-glass-emblem {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 16px;
    padding: 40px 54px;
    border-radius: 28px;
    background: rgba(255, 255, 255, 0.14);
    border: 1.5px solid rgba(255, 255, 255, 0.34);
    color: #ffffff;
    text-align: center;
  }
  .poster-emblem-icon {
    width: 96px;
    height: 96px;
    border-radius: 26px;
    background: rgba(255, 255, 255, 0.18);
    display: grid;
    place-items: center;
  }
  .poster-emblem-stat { font-size: 62px; font-weight: 900; font-variant-numeric: tabular-nums; line-height: 1; }
  .poster-emblem-label { font-size: 24px; font-weight: 600; opacity: 0.92; }
  .poster-copy { flex: none; display: flex; flex-direction: column; gap: 18px; }
  .poster-title {
    font-size: 72px;
    font-weight: 900;
    line-height: 1.14;
    letter-spacing: -0.03em;
    color: ${palette.textPrimary};
  }
  .poster-title.is-compact { font-size: 56px; }
  .poster-sub { font-size: 28px; line-height: 1.45; color: ${palette.textBody}; }
  .poster-cta-bar {
    margin-top: 6px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 20px 28px;
    border-radius: 20px;
    background: ${palette.primaryAccent};
    color: #ffffff;
    font-size: 26px;
    font-weight: 800;
  }
  .poster-cta-arrow { display: grid; place-items: center; }

  .news-layout {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: ${compact ? 18 : 24}px;
  }
  .news-masthead {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding-bottom: 18px;
    border-bottom: 2.5px solid ${palette.textPrimary};
  }
  .news-masthead-line { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .news-kicker { font-size: 20px; font-weight: 800; letter-spacing: 0.08em; color: ${palette.accentText}; text-transform: uppercase; }
  .news-badge {
    padding: 6px 14px;
    border-radius: 999px;
    background: ${palette.textPrimary};
    color: ${isDark ? '#0f172a' : '#ffffff'};
    font-size: 18px;
    font-weight: 800;
    font-variant-numeric: tabular-nums;
  }
  .news-title { font-size: ${compact ? 44 : 56}px; font-weight: 900; line-height: 1.18; letter-spacing: -0.02em; color: ${palette.textPrimary}; }
  .news-lead { font-size: ${compact ? 22 : 25}px; line-height: 1.48; color: ${palette.textBody}; }
  .news-banner {
    height: ${compact ? 170 : 260}px;
    flex: none;
    border-radius: 20px;
    overflow: hidden;
    border: 1.5px solid ${palette.border};
  }
  .news-list { flex: 1; display: flex; flex-direction: column; gap: ${compact ? 12 : 16}px; justify-content: space-evenly; }
  .news-row {
    border: 1.5px solid transparent;
    border-radius: 18px;
    padding: ${compact ? '14px 18px' : '20px 22px'};
    display: flex;
    align-items: flex-start;
    gap: 16px;
  }
  .news-index {
    width: 44px;
    height: 44px;
    border-radius: 12px;
    display: grid;
    place-items: center;
    font-size: 20px;
    font-weight: 900;
    font-variant-numeric: tabular-nums;
    flex: none;
  }
  .news-row-copy { flex: 1; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .news-row-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .news-row-title { font-size: ${compact ? 22 : 26}px; font-weight: 800; color: ${palette.textPrimary}; }
  .news-row-desc { font-size: ${compact ? 18 : 20}px; line-height: 1.46; color: ${palette.textBody}; }

  .stat-layout { justify-content: space-between; }
  .stat-hero-card {
    position: relative;
    overflow: hidden;
    border-radius: 28px;
    padding: ${compact ? '42px 36px' : '64px 48px'};
    background: linear-gradient(145deg, ${palette.accentSoft}, ${palette.cardSurface});
    border: 2px solid ${palette.primaryAccent};
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 14px;
  }
  .stat-hero-glow {
    position: absolute;
    width: 260px;
    height: 260px;
    border-radius: 50%;
    background: ${palette.primaryAccent};
    opacity: 0.1;
    filter: blur(36px);
    top: -60px;
    right: -40px;
  }
  .stat-hero-value {
    position: relative;
    font-size: ${compact ? 84 : 112}px;
    font-weight: 900;
    line-height: 1.05;
    letter-spacing: -0.04em;
    font-variant-numeric: tabular-nums;
    color: ${palette.accentText};
  }
  .stat-hero-label { position: relative; font-size: ${compact ? 26 : 32}px; font-weight: 800; color: ${palette.textPrimary}; }
  .stat-hero-sub { position: relative; font-size: 22px; line-height: 1.48; color: ${palette.textBody}; max-width: 90%; }
  .stat-proof-list { flex: 1; display: flex; flex-direction: column; gap: ${compact ? 12 : 16}px; justify-content: center; }
  .stat-proof-card {
    border: 1.5px solid transparent;
    border-radius: 20px;
    padding: ${compact ? '14px 18px' : '20px 22px'};
    display: flex;
    align-items: center;
    gap: 16px;
  }
  .bento-card-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .icon-box {
    width: 48px;
    height: 48px;
    border-radius: 14px;
    display: grid;
    place-items: center;
    flex: none;
  }
  .icon-box-sm {
    width: 38px;
    height: 38px;
    border-radius: 11px;
    display: grid;
    place-items: center;
    flex: none;
  }
  .mini-badge {
    padding: 5px 12px;
    border-radius: 999px;
    font-size: 16px;
    font-weight: 700;
    flex: none;
  }
  .bento-title { font-size: ${compact ? 22 : 26}px; font-weight: 800; line-height: 1.3; color: ${palette.textPrimary}; }
  .bento-desc { font-size: ${compact ? 18 : 20}px; line-height: 1.48; color: ${palette.textBody}; }

  .step-spot {
    height: ${compact ? 150 : 250}px;
    flex: none;
    border-radius: 20px;
    overflow: hidden;
    border: 2px solid ${isDark ? palette.border : '#ffffff'};
    box-shadow: 0 10px 26px rgba(15, 23, 42, 0.06);
  }
  .step-timeline {
    position: relative;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: ${compact ? 14 : 20}px;
    justify-content: center;
  }
  .step-timeline::before {
    content: "";
    position: absolute;
    left: 27px;
    top: 28px;
    bottom: 28px;
    width: 3px;
    background: ${palette.border};
    border-radius: 2px;
  }
  .step-row {
    position: relative;
    display: flex;
    align-items: center;
    gap: 20px;
  }
  .step-node {
    position: relative;
    z-index: 1;
    width: 56px;
    height: 56px;
    border-radius: 50%;
    flex: none;
    display: grid;
    place-items: center;
    font-size: 21px;
    font-weight: 800;
    background: ${palette.accentSoft};
    color: ${palette.accentText};
    border: 2px solid ${palette.panelBg};
  }
  .step-node.is-primary {
    background: ${palette.primaryAccent};
    color: #ffffff;
    box-shadow: 0 8px 20px rgba(43, 107, 255, 0.28);
  }
  .step-card {
    flex: 1;
    border: 1.5px solid ${palette.border};
    border-radius: 20px;
    padding: ${compact ? '14px 20px' : '20px 24px'};
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .step-card-head { display: flex; align-items: center; gap: 12px; }
  .step-title { font-size: ${compact ? 22 : 25}px; font-weight: 800; color: ${palette.textPrimary}; }
  .step-desc { font-size: ${compact ? 18 : 20}px; line-height: 1.45; color: ${palette.textBody}; padding-left: 50px; }

  .spotlight-stage {
    height: ${compact ? 210 : 380}px;
    flex: none;
    border-radius: 24px;
    overflow: hidden;
    border: 2px solid ${isDark ? palette.border : '#ffffff'};
    box-shadow: 0 14px 34px rgba(15, 23, 42, 0.07);
    background: ${palette.cardSurface};
  }
  .spotlight-stage.is-graphic {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 24px;
    background: linear-gradient(135deg, ${palette.accentSoft}, ${palette.panelBg});
  }
  .spot-orb {
    position: absolute;
    width: 240px;
    height: 240px;
    border-radius: 50%;
    background: ${palette.primaryAccent};
    opacity: 0.09;
    filter: blur(28px);
  }
  .spot-icon-wrap {
    position: relative;
    width: 100px;
    height: 100px;
    border-radius: 28px;
    display: grid;
    place-items: center;
    background: ${isDark ? palette.cardSurface : '#ffffff'};
    box-shadow: 0 16px 36px rgba(43, 107, 255, 0.14);
  }
  .spot-tags { position: relative; justify-content: center; }

  .anatomy-list {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: ${compact ? 12 : 16}px;
    justify-content: center;
  }
  .anatomy-card {
    border: 1.5px solid transparent;
    border-radius: 20px;
    padding: ${compact ? '14px 18px' : '20px 22px'};
    display: flex;
    align-items: center;
    gap: 18px;
  }
  .anatomy-copy { flex: 1; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .anatomy-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .anatomy-title { font-size: ${compact ? 22 : 25}px; font-weight: 800; color: ${palette.textPrimary}; }
  .anatomy-desc { font-size: ${compact ? 18 : 20}px; line-height: 1.45; color: ${palette.textBody}; }

  .cmp-grid { flex: 1; display: grid; grid-template-columns: 1fr 1fr; gap: 22px; }
  .cmp-col {
    border-radius: 22px;
    padding: 26px;
    border: 1.5px solid ${palette.border};
    background: ${palette.cardSurface};
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .cmp-col.is-accent { border-color: ${palette.primaryAccent}; background: ${isDark ? palette.cardSurface : '#F5F8FF'}; }
  .cmp-head { font-size: 27px; font-weight: 800; color: ${palette.textPrimary}; padding-bottom: 12px; border-bottom: 1.5px solid ${palette.border}; }
  .cmp-item { display: flex; align-items: flex-start; gap: 12px; font-size: 22px; line-height: 1.45; color: ${palette.textBody}; }
  .cmp-dot { width: 9px; height: 9px; border-radius: 50%; background: ${palette.textMuted}; margin-top: 11px; flex: none; }

  .quote-layout, .cta-layout { flex: 1; display: flex; flex-direction: column; align-items: stretch; justify-content: center; gap: 22px; }
  .cta-layout.is-solo { justify-content: space-between; }
  .cta-layout.is-solo .cta-card { flex: 1; justify-content: center; }
  .quote-card {
    width: 100%;
    border-radius: 28px;
    padding: 56px 52px;
    background: ${palette.cardSurface};
    border: 1.5px solid ${palette.border};
  }
  .quote-mark { font-size: 96px; line-height: 0.7; color: ${palette.primaryAccent}; font-weight: 900; margin-bottom: 20px; }
  .quote-text { font-size: 44px; font-weight: 800; line-height: 1.38; color: ${palette.textPrimary}; }
  .quote-author { margin-top: 32px; font-size: 24px; font-weight: 700; color: ${palette.accentText}; text-align: right; }

  .cta-card {
    width: 100%;
    border-radius: 28px;
    padding: ${compact ? '40px 38px' : '56px 48px'};
    background: linear-gradient(150deg, ${palette.primaryAccent}, ${isDark ? '#1e3a8a' : '#1d4ed8'});
    color: #ffffff;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 24px;
    box-shadow: 0 20px 44px rgba(43, 107, 255, 0.22);
  }
  .cta-card .hl-accent {
    color: #ffffff;
    background: rgba(255, 255, 255, 0.22);
    border-bottom: 2px solid rgba(255, 255, 255, 0.78);
    padding: 0 8px;
    border-radius: 6px;
  }
  .cta-medallion {
    width: 72px;
    height: 72px;
    border-radius: 22px;
    background: rgba(255, 255, 255, 0.18);
    border: 1.5px solid rgba(255, 255, 255, 0.34);
    display: grid;
    place-items: center;
  }
  .cta-thumb { width: 100%; height: 280px; border-radius: 20px; overflow: hidden; border: 2px solid rgba(255,255,255,0.35); }
  .cta-title { font-size: 54px; font-weight: 900; line-height: 1.24; color: #ffffff; }
  .cta-sub { font-size: 26px; line-height: 1.5; color: rgba(255,255,255,0.92); max-width: 92%; }
  .cta-pill {
    margin-top: 8px;
    padding: 16px 42px;
    border-radius: 999px;
    background: #ffffff;
    color: ${palette.primaryAccent};
    font-size: 25px;
    font-weight: 800;
    box-shadow: 0 10px 24px rgba(15, 23, 42, 0.14);
  }
  .cta-support-list {
    display: flex;
    flex-direction: column;
    gap: 14px;
    flex: 1;
    justify-content: center;
  }
  .cta-support-row {
    border: 1.5px solid transparent;
    border-radius: 20px;
    padding: 18px 22px;
    display: flex;
    align-items: center;
    gap: 16px;
  }
  .cta-support-copy { flex: 1; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .cta-support-title { font-size: 22px; font-weight: 800; color: ${palette.textPrimary}; }
  .cta-support-desc { font-size: 19px; line-height: 1.44; color: ${palette.textBody}; }
  .cta-tags { justify-content: center; }
  .footer-tags { flex: none; margin-top: auto; }
  .footer-bar {
    flex: none;
    margin-top: ${compact ? 18 : 26}px;
    padding-top: 18px;
    border-top: 1.5px solid ${palette.border};
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }
  .brand-lockup { display: flex; align-items: center; gap: 12px; }
  .brand-logo { height: 32px; width: auto; max-width: 120px; object-fit: contain; border-radius: 6px; }
  .brand-name { font-size: 22px; font-weight: 800; color: ${palette.textPrimary}; }
  .footer-note { font-size: 19px; color: ${palette.textMuted}; font-weight: 500; }
</style>
</head>
<body>
  <div class="artboard">
    <div class="stage">
      <div class="topbar">
        ${eyebrow ? `<div class="eyebrow-pill"><span class="eyebrow-dot"></span><span>${escapeHtml(eyebrow)}</span></div>` : '<div></div>'}
        ${pageBadge ? `<div class="page-badge">${pageBadge}</div>` : ''}
      </div>
      <div class="main-area">${bodyHtml}</div>
      <div class="footer-bar">
        <div class="brand-lockup">
          ${logoSrc ? `<img class="brand-logo" src="${logoSrc}" alt="" />` : ''}
          ${brandName ? `<span class="brand-name">${escapeHtml(brandName)}</span>` : ''}
        </div>
        <div class="footer-note">${escapeHtml(footer)}</div>
      </div>
    </div>
  </div>
</body>
</html>`;

  return { html, width, height };
}

/**
 * Renders a magazine-grade HTML/CSS card into an exact-dimension PNG via offline Chromium.
 * Blocks ALL network requests so rendering is deterministic and immune to external hangs.
 */
export async function renderEditorialCardPng(
  opts: RenderEditorialCardOptions,
): Promise<{ buffer: Buffer; width: number; height: number }> {
  const { html, width, height } = buildEditorialCardHtml(opts);
  return withSharedChromiumBrowser(async (browser) => {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    try {
      const page = await context.newPage();
      await page.route('**/*', (route) => route.abort());
      await page.setContent(html, { waitUntil: 'load', timeout: 15_000 });
      await page
        .evaluate(async () => {
          if (document.fonts && document.fonts.ready) {
            await document.fonts.ready;
          }
          const imgs = Array.from(document.querySelectorAll('img'));
          await Promise.all(
            imgs.map((img) =>
              img.complete
                ? Promise.resolve()
                : new Promise<void>((resolve) => {
                    img.addEventListener('load', () => resolve(), { once: true });
                    img.addEventListener('error', () => resolve(), { once: true });
                  }),
            ),
          );
        })
        .catch(() => undefined);
      const buffer = Buffer.from(
        await page.screenshot({
          type: 'png',
          clip: { x: 0, y: 0, width, height },
        }),
      );
      return { buffer, width, height };
    } finally {
      await context.close().catch(() => undefined);
    }
  });
}
