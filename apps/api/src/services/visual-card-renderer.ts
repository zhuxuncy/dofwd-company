import {
  VISUAL_CARD_DIMENSIONS,
  type ImageAspectRatio,
  type ScreenshotCropRect,
  type VisualCardSlideInput,
  type VisualCardTheme,
} from '@dofwd-company/contracts';
import { Resvg } from '@resvg/resvg-js';
import { readRasterDimensionsFromDataUri } from './raster-transcode.js';

export type BrandFontStyle = 'modern_sans' | 'editorial_serif' | 'tech_mono';

export interface RenderVisualCardOptions {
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
  screenshotDataUri?: string;
}

export interface BrandVisualPalette {
  theme: VisualCardTheme;
  mode: 'light' | 'dark';
  canvasBg: string;
  panelBg: string;
  cardSurface: string;
  border: string;
  primaryAccent: string;
  accentText: string;
  accentSoft: string;
  textPrimary: string;
  textBody: string;
  textMuted: string;
  promptPaletteLine: string;
}

interface ThemeTokens {
  bg: string;
  bgAlt: string;
  surface: string;
  surfaceOpacity: number;
  border: string;
  ink: string;
  muted: string;
  accent: string;
  accentText: string;
  accentSoft: string;
  accentInk: string;
  overlayColor: string;
  overlayOpacity: number;
  isDark: boolean;
  cardRadius: number;
}

function normalizeHex6(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(trimmed) ? trimmed : null;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.slice(1);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${clamp(r).toString(16).padStart(2, '0')}${clamp(g).toString(16).padStart(2, '0')}${clamp(b).toString(16).padStart(2, '0')}`;
}

function mixHex(hexA: string, hexB: string, weightB: number): string {
  const [ar, ag, ab] = hexToRgb(hexA);
  const [br, bg, bb] = hexToRgb(hexB);
  const w = Math.max(0, Math.min(1, weightB));
  return rgbToHex(ar + (br - ar) * w, ag + (bg - ag) * w, ab + (bb - ab) * w);
}

function darkenHex(hex: string, ratio: number): string {
  return mixHex(hex, '#000000', ratio);
}

/**
 * Single source of truth for brand visual colors shared by card rendering,
 * prompt injection (`formatProductProfileForPrompt`), and `company_get_brand_assets`.
 */
export function resolveBrandVisualPalette(
  theme: VisualCardTheme = 'glass',
  brandAccent?: string,
): BrandVisualPalette {
  const customAccent = normalizeHex6(brandAccent);

  switch (theme) {
    case 'editorial': {
      const primaryAccent = customAccent ?? '#9f1239';
      const accentSoft = customAccent ? mixHex(primaryAccent, '#f9f5ee', 0.88) : '#f3e7e9';
      const accentText = customAccent ? darkenHex(primaryAccent, 0.1) : primaryAccent;
      return {
        theme: 'editorial',
        mode: 'light',
        canvasBg: '#f9f5ee',
        panelBg: '#f1ebe0',
        cardSurface: '#fffdf9',
        border: '#e5ddd0',
        primaryAccent,
        accentText,
        accentSoft,
        textPrimary: '#1f1b16',
        textBody: '#3d362d',
        textMuted: '#6b6256',
        promptPaletteLine: `杂志编辑浅色：暖纸画布 ${'#F9F5EE'}、卡片 ${'#FFFDF9'}（细边 ${'#E5DDD0'}）、主色 ${primaryAccent.toUpperCase()}（强调字 ${accentText.toUpperCase()}、浅底 ${accentSoft.toUpperCase()}）、主文字 #1F1B16、辅助灰 #6B6256。克制留白，严禁深色黑底或霓虹光污染。`,
      };
    }
    case 'swiss': {
      const primaryAccent = customAccent ?? '#1d4ed8';
      const accentSoft = customAccent ? mixHex(primaryAccent, '#ffffff', 0.88) : '#e8eefc';
      const accentText = customAccent ? darkenHex(primaryAccent, 0.1) : primaryAccent;
      return {
        theme: 'swiss',
        mode: 'light',
        canvasBg: '#f5f6f8',
        panelBg: '#e9ecf1',
        cardSurface: '#ffffff',
        border: '#cfd6e2',
        primaryAccent,
        accentText,
        accentSoft,
        textPrimary: '#0f172a',
        textBody: '#334155',
        textMuted: '#475569',
        promptPaletteLine: `瑞士国际栅格浅色：画布 #F5F6F8、纯白卡片 #FFFFFF（细边 #CFD6E2）、主色 ${primaryAccent.toUpperCase()}（强调字 ${accentText.toUpperCase()}、浅底 ${accentSoft.toUpperCase()}）、主文字 #0F172A、辅助灰 #475569。秩序清爽，严禁霓虹光污染。`,
      };
    }
    case 'dark_tech': {
      const primaryAccent = customAccent ?? '#6366f1';
      const accentSoft = '#1e2b4d';
      const accentText = customAccent ? mixHex(primaryAccent, '#ffffff', 0.25) : '#818cf8';
      return {
        theme: 'dark_tech',
        mode: 'dark',
        canvasBg: '#0b1120',
        panelBg: '#131d33',
        cardSurface: '#162138',
        border: '#263554',
        primaryAccent,
        accentText,
        accentSoft,
        textPrimary: '#f8fafc',
        textBody: '#cbd5e1',
        textMuted: '#94a3b8',
        promptPaletteLine: `极客深空主题：背景 #0B1120 到 #131D33、卡片 #162138（描边 #263554）、主色 ${primaryAccent.toUpperCase()}、浅底强调 #1E2B4D、主文字 #F8FAFC、辅助灰 #94A3B8。`,
      };
    }
    case 'glass':
    default: {
      const primaryAccent = customAccent ?? '#2b6bff';
      const isAirumoBlue = primaryAccent === '#2b6bff';
      // Preserve exact AIRumo Clean Light tokens for `#2b6bff`, and harmonize for other tenant accents.
      const accentText = isAirumoBlue ? '#2960df' : darkenHex(primaryAccent, 0.12);
      const accentSoft = isAirumoBlue ? '#eef3ff' : mixHex(primaryAccent, '#ffffff', 0.89);
      return {
        theme: 'glass',
        mode: 'light',
        canvasBg: '#e9eef5',
        panelBg: '#f7f9fc',
        cardSurface: '#f7f7f8',
        border: '#e9e9ea',
        primaryAccent,
        accentText,
        accentSoft,
        textPrimary: '#1f2329',
        textBody: '#35383e',
        textMuted: '#67696d',
        promptPaletteLine: `Clean Light 清爽浅色冷调：外层画布 #E9EEF5、主工作区 #F7F9FC（大圆角）、扁平细边卡片 #F7F7F8（描边 #E9E9EA）、主色 ${primaryAccent.toUpperCase()}（强调文字 ${accentText.toUpperCase()}、柔和浅底 ${accentSoft.toUpperCase()}）、主文字 #1F2329、正文 #35383E、辅助灰 #67696D。克制留白、严禁深色黑底或霓虹光污染。`,
      };
    }
  }
}

function resolveThemeTokens(theme: VisualCardTheme, brandAccent?: string): ThemeTokens {
  const palette = resolveBrandVisualPalette(theme, brandAccent);
  switch (theme) {
    case 'editorial':
      return {
        bg: palette.canvasBg,
        bgAlt: palette.panelBg,
        surface: palette.cardSurface,
        surfaceOpacity: 0.94,
        border: palette.border,
        ink: palette.textPrimary,
        muted: palette.textMuted,
        accent: palette.primaryAccent,
        accentText: palette.accentText,
        accentSoft: palette.accentSoft,
        accentInk: '#ffffff',
        overlayColor: palette.canvasBg,
        overlayOpacity: 0.84,
        isDark: false,
        cardRadius: 18,
      };
    case 'swiss':
      return {
        bg: palette.canvasBg,
        bgAlt: palette.panelBg,
        surface: palette.cardSurface,
        surfaceOpacity: 0.98,
        border: palette.border,
        ink: palette.textPrimary,
        muted: palette.textMuted,
        accent: palette.primaryAccent,
        accentText: palette.accentText,
        accentSoft: palette.accentSoft,
        accentInk: '#ffffff',
        overlayColor: palette.canvasBg,
        overlayOpacity: 0.86,
        isDark: false,
        cardRadius: 6,
      };
    case 'dark_tech':
      return {
        bg: palette.canvasBg,
        bgAlt: palette.panelBg,
        surface: palette.cardSurface,
        surfaceOpacity: 0.88,
        border: palette.border,
        ink: palette.textPrimary,
        muted: palette.textMuted,
        accent: palette.primaryAccent,
        accentText: palette.accentText,
        accentSoft: palette.accentSoft,
        accentInk: '#ffffff',
        overlayColor: palette.canvasBg,
        overlayOpacity: 0.72,
        isDark: true,
        cardRadius: 22,
      };
    case 'glass':
    default:
      return {
        bg: palette.canvasBg,
        bgAlt: palette.panelBg,
        surface: palette.cardSurface,
        surfaceOpacity: 0.98,
        border: palette.border,
        ink: palette.textPrimary,
        muted: palette.textMuted,
        accent: palette.primaryAccent,
        accentText: palette.accentText,
        accentSoft: palette.accentSoft,
        accentInk: '#ffffff',
        overlayColor: palette.panelBg,
        overlayOpacity: 0.86,
        isDark: false,
        cardRadius: 18,
      };
  }
}

const FONT_STACKS: Record<BrandFontStyle, string> = {
  modern_sans: 'PingFang SC, Hiragino Sans GB, Noto Sans CJK SC, sans-serif',
  editorial_serif: 'Songti SC, STSong, Noto Serif CJK SC, Georgia, serif',
  tech_mono: 'PingFang SC, SF Mono, Menlo, monospace',
};

function resolveFontStack(fontStyle?: BrandFontStyle): string {
  if (fontStyle && FONT_STACKS[fontStyle]) {
    return FONT_STACKS[fontStyle];
  }
  return FONT_STACKS.modern_sans;
}

function sanitizeImageDataUri(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  // `@resvg/resvg-js` only renders PNG/JPEG reliably; WebP inputs must be transcoded via `ensureResvgCompatibleRaster` first.
  if (!/^data:image\/(png|jpeg|jpg);base64,[a-zA-Z0-9+/=]+$/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

interface ResolvedBrandLogo {
  dataUri: string;
  backing: 'none' | 'light' | 'dark';
}

function resolveBrandLogo(
  isDarkTheme: boolean,
  brandLogoDataUri?: string,
  brandLogoDarkDataUri?: string,
): ResolvedBrandLogo | null {
  const lightLogo = sanitizeImageDataUri(brandLogoDataUri);
  const darkLogo = sanitizeImageDataUri(brandLogoDarkDataUri);
  if (isDarkTheme) {
    if (darkLogo) return { dataUri: darkLogo, backing: 'none' };
    if (lightLogo) return { dataUri: lightLogo, backing: 'light' };
    return null;
  }
  if (lightLogo) return { dataUri: lightLogo, backing: 'none' };
  if (darkLogo) return { dataUri: darkLogo, backing: 'dark' };
  return null;
}

function renderBrandLogoImage(
  logo: ResolvedBrandLogo,
  x: number,
  y: number,
  size: number,
  clipId: string,
): string {
  const parts: string[] = [];
  let imgX = x;
  let imgY = y;
  let imgSize = size;
  const badgeRadius = Math.max(8, Math.round(size * 0.24));

  if (logo.backing === 'light') {
    // Soft light rounded badge keeps dark-ink primary logos crisp on dark_tech cards.
    parts.push(
      `<rect data-role="logo-light-badge" x="${x}" y="${y}" width="${size}" height="${size}" rx="${badgeRadius}" fill="rgba(255,255,255,0.92)" stroke="#ffffff" stroke-opacity="0.4" stroke-width="1" />`,
    );
    const pad = Math.max(4, Math.round(size * 0.14));
    imgX = x + pad;
    imgY = y + pad;
    imgSize = size - pad * 2;
  } else if (logo.backing === 'dark') {
    parts.push(
      `<rect data-role="logo-dark-badge" x="${x}" y="${y}" width="${size}" height="${size}" rx="${badgeRadius}" fill="rgba(15,23,42,0.88)" />`,
    );
    const pad = Math.max(4, Math.round(size * 0.14));
    imgX = x + pad;
    imgY = y + pad;
    imgSize = size - pad * 2;
  }

  parts.push(
    `<defs><clipPath id="${clipId}"><rect x="${imgX}" y="${imgY}" width="${imgSize}" height="${imgSize}" rx="${Math.max(4, Math.round(imgSize * 0.18))}" /></clipPath></defs>`,
    `<image href="${escapeXml(logo.dataUri)}" x="${imgX}" y="${imgY}" width="${imgSize}" height="${imgSize}" preserveAspectRatio="xMidYMid meet" clip-path="url(#${clipId})" />`,
  );
  return parts.join('\n');
}

const KEYCAP_DIGIT_RE = /([0-9#*])\uFE0F?\u20E3/gu;
const SAFE_SYMBOL_MAP: Array<[RegExp, string]> = [
  [/🔟/gu, '10.'],
  [/[✅✔☑]\uFE0F?/gu, '✓'],
  [/[❌❎]/gu, '×'],
  [/[👉➡]\uFE0F?/gu, '→'],
  [/[👈⬅]\uFE0F?/gu, '←'],
  [/[⭐🌟]/gu, '★'],
  [/[🔹🔸▪▫]\uFE0F?/gu, '·'],
];
const UNSUPPORTED_EMOJI_RE = /[\uFE0E\uFE0F\u200D\u20E3]|\p{Emoji_Modifier}|\p{Extended_Pictographic}/gu;

/**
 * Replaces keycap digits and common emoji pictographs with crisp vector-safe text equivalents
 * and strips codepoints that `@resvg/resvg-js` renders as blank tofu boxes (`□□□`).
 */
export function sanitizeSvgText(raw: string): string {
  if (!raw) return '';
  let out = raw.replace(KEYCAP_DIGIT_RE, '$1.');
  for (const [pattern, replacement] of SAFE_SYMBOL_MAP) {
    out = out.replace(pattern, replacement);
  }
  out = out.replace(UNSUPPORTED_EMOJI_RE, '');
  return out
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .join('\n')
    .trim();
}

export function escapeXml(raw: string): string {
  return sanitizeSvgText(raw)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function charDisplayWidth(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0x20000 && code <= 0x2fffd)
  ) {
    return 1.0;
  }
  if (ch === ' ') return 0.34;
  if (/[A-Z]/.test(ch)) return 0.64;
  if (/[a-z0-9]/.test(ch)) return 0.54;
  return 0.52;
}

const STRONG_BREAK_CHARS = new Set(['。', '！', '？']);
const CLAUSE_SEPARATOR_CHARS = new Set(['·', '；', '，', '、', '—', '–', '：', ':', ';', ',']);

/**
 * Truncates mixed Chinese/English copy to at most `maxChars` code points without
 * splitting ASCII words or leaving dangling punctuation.
 */
export function smartTruncateText(raw: string, maxChars: number): string {
  const normalized = sanitizeSvgText(raw).replace(/\s+/g, ' ').trim();
  if (!normalized || maxChars <= 0) return '';

  const chars = Array.from(normalized);
  if (chars.length <= maxChars) return normalized;

  const isAsciiWordChar = (ch: string | undefined): boolean =>
    Boolean(ch && /^[A-Za-z0-9_-]$/.test(ch));

  const slice = chars.slice(0, maxChars);
  const stripTrailingJunk = (text: string): string =>
    text.replace(/[，、；：,;:·—–\-\s]+$/u, '').trim();

  // Prefer complete Chinese sentence terminators when they retain enough meaning.
  const minSentenceIdx = Math.max(3, Math.floor(maxChars * 0.4));
  for (let i = slice.length - 1; i >= minSentenceIdx; i -= 1) {
    if (STRONG_BREAK_CHARS.has(slice[i]!)) {
      return slice.slice(0, i + 1).join('').trim();
    }
  }

  // Prefer clause separators (e.g. `·`, `，`, `；`), cutting before the separator.
  const minClauseIdx = Math.max(3, Math.floor(maxChars * 0.35));
  for (let i = slice.length - 1; i >= minClauseIdx; i -= 1) {
    if (CLAUSE_SEPARATOR_CHARS.has(slice[i]!)) {
      const candidate = stripTrailingJunk(slice.slice(0, i).join(''));
      if (candidate.length > 0) return candidate;
    }
  }

  // Avoid chopping an ASCII word (e.g. `Web`, `Agent`) across the truncation boundary.
  let end = maxChars;
  if (isAsciiWordChar(chars[end - 1]) && isAsciiWordChar(chars[end])) {
    while (end > 0 && isAsciiWordChar(chars[end - 1])) {
      end -= 1;
    }
  }

  const trimmed = stripTrailingJunk(chars.slice(0, end).join(''));
  if (trimmed.length > 0) return trimmed;
  return stripTrailingJunk(slice.join('')) || slice.join('');
}

export function wrapCjkLines(text: string, maxUnitsPerLine: number, maxLines: number): string[] {
  const normalized = sanitizeSvgText(text.replace(/\r/g, '')).trim();
  if (!normalized) return [];
  const paragraphs = normalized.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    let current = '';
    let width = 0;

    for (const ch of Array.from(trimmed)) {
      const w = charDisplayWidth(ch);
      if (width + w > maxUnitsPerLine && current.length > 0) {
        lines.push(current.trimEnd());
        if (lines.length >= maxLines) {
          const last = lines[maxLines - 1] ?? '';
          lines[maxLines - 1] = last.length > 1 ? `${last.slice(0, -1)}…` : `${last}…`;
          return lines;
        }
        current = ch === ' ' ? '' : ch;
        width = ch === ' ' ? 0 : w;
      } else {
        current += ch;
        width += w;
      }
    }
    if (current.trim().length > 0) {
      lines.push(current.trimEnd());
      if (lines.length >= maxLines) return lines;
    }
  }
  // Avoid awkward 1-character orphan on the final line when wrapping a multi-line headline.
  if (lines.length >= 2) {
    const last = lines[lines.length - 1]!;
    const prev = lines[lines.length - 2]!;
    const lastChars = Array.from(last);
    const prevChars = Array.from(prev);
    if (lastChars.length === 1 && prevChars.length >= 4) {
      lines[lines.length - 2] = prevChars.slice(0, -1).join('').trimEnd();
      lines[lines.length - 1] = `${prevChars[prevChars.length - 1]}${last}`;
    }
  }
  return lines;
}

function renderTextBlock(
  lines: string[],
  opts: {
    x: number;
    y: number;
    fontSize: number;
    lineHeight: number;
    fill: string;
    fontFamily: string;
    fontWeight?: number | string;
    anchor?: 'start' | 'middle' | 'end';
  },
): string {
  if (lines.length === 0) return '';
  const anchor = opts.anchor ?? 'start';
  const weight = opts.fontWeight ?? 400;
  return lines
    .map(
      (line, idx) =>
        `<text x="${opts.x}" y="${Math.round(opts.y + idx * opts.lineHeight)}" font-family="${opts.fontFamily}" font-size="${opts.fontSize}" font-weight="${weight}" fill="${opts.fill}" text-anchor="${anchor}">${escapeXml(line)}</text>`,
    )
    .join('\n');
}

function renderDecorBackground(
  width: number,
  height: number,
  theme: VisualCardTheme,
  tokens: ThemeTokens,
  backgroundDataUri?: string,
): string {
  const parts: string[] = [
    `<defs>`,
    `  <linearGradient id="dc-bg-grad" x1="0%" y1="0%" x2="100%" y2="100%">`,
    `    <stop offset="0%" stop-color="${tokens.bg}" />`,
    `    <stop offset="100%" stop-color="${tokens.bgAlt}" />`,
    `  </linearGradient>`,
    `  <clipPath id="dc-canvas-clip"><rect x="0" y="0" width="${width}" height="${height}" /></clipPath>`,
    `</defs>`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="url(#dc-bg-grad)" />`,
  ];

  if (backgroundDataUri) {
    parts.push(
      `<image href="${backgroundDataUri}" x="0" y="0" width="${width}" height="${height}" preserveAspectRatio="xMidYMid slice" clip-path="url(#dc-canvas-clip)" />`,
      `<rect x="0" y="0" width="${width}" height="${height}" fill="${tokens.overlayColor}" fill-opacity="${tokens.overlayOpacity}" />`,
    );
  } else if (theme === 'glass') {
    // Clean Light hierarchy: `#e9eef5` outer canvas framing a rounded `#f7f9fc` workspace panel.
    const inset = 22;
    parts.push(
      `<rect x="0" y="0" width="${width}" height="${height}" fill="${tokens.bg}" />`,
      `<rect x="${inset}" y="${inset}" width="${width - inset * 2}" height="${height - inset * 2}" rx="24" fill="${tokens.bgAlt}" stroke="${tokens.border}" stroke-width="1.5" />`,
      `<circle cx="${Math.round(width * 0.86)}" cy="${Math.round(height * 0.12)}" r="${Math.round(Math.min(width, height) * 0.28)}" fill="${tokens.accent}" fill-opacity="0.05" />`,
    );
  } else if (theme === 'dark_tech') {
    parts.push(
      `<circle cx="${Math.round(width * 0.84)}" cy="${Math.round(height * 0.18)}" r="${Math.round(Math.min(width, height) * 0.38)}" fill="${tokens.accent}" fill-opacity="0.22" />`,
      `<circle cx="${Math.round(width * 0.16)}" cy="${Math.round(height * 0.85)}" r="${Math.round(Math.min(width, height) * 0.28)}" fill="#0ea5e9" fill-opacity="0.14" />`,
    );
  } else if (theme === 'swiss') {
    // Crisp architectural Swiss grid lines & bold anchor bar
    const step = Math.round(Math.min(width, height) / 10);
    for (let x = step; x < width; x += step) {
      parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="${tokens.border}" stroke-opacity="0.38" stroke-width="1" />`);
    }
    for (let y = step; y < height; y += step) {
      parts.push(`<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="${tokens.border}" stroke-opacity="0.38" stroke-width="1" />`);
    }
    parts.push(`<rect x="0" y="0" width="${width}" height="14" fill="${tokens.accent}" />`);
  } else if (theme === 'editorial') {
    // Refined magazine top/bottom hairline rules
    parts.push(
      `<rect x="52" y="44" width="${width - 104}" height="2" fill="${tokens.ink}" fill-opacity="0.18" />`,
      `<rect x="52" y="${height - 46}" width="${width - 104}" height="2" fill="${tokens.ink}" fill-opacity="0.18" />`,
    );
  }

  return parts.join('\n');
}

function renderHeaderAndFooter(opts: {
  width: number;
  height: number;
  padX: number;
  padY: number;
  eyebrow?: string;
  brandName?: string;
  footer?: string;
  slideIndex: number;
  slideTotal: number;
  showPageNumber?: boolean;
  pageNumber?: number;
  pageTotal?: number;
  isCover: boolean;
  fontFamily: string;
  brandLogo: ResolvedBrandLogo | null;
  tokens: ThemeTokens;
}): string {
  const { width, height, padX, padY, tokens, fontFamily, brandLogo } = opts;
  const resolvedPageNumber = opts.pageNumber ?? opts.slideIndex + 1;
  const resolvedPageTotal = Math.max(resolvedPageNumber, opts.pageTotal ?? Math.max(1, opts.slideTotal));
  const pageTag = opts.showPageNumber
    ? `${String(resolvedPageNumber).padStart(2, '0')} / ${String(resolvedPageTotal).padStart(2, '0')}`
    : '';
  const parts: string[] = [];

  let headerLeftX = padX;
  if (opts.isCover && brandLogo) {
    const headerLogoSize = 44;
    parts.push(
      renderBrandLogoImage(
        brandLogo,
        padX,
        padY - 1,
        headerLogoSize,
        `dc-hdr-logo-${opts.slideIndex}`,
      ),
    );
    headerLeftX = padX + headerLogoSize + 14;
  }

  if (opts.eyebrow?.trim()) {
    const label = opts.eyebrow.trim();
    const estW = Math.round(Array.from(label).reduce((acc, c) => acc + charDisplayWidth(c), 0) * 22 + 38);
    const maxPillW = Math.max(80, width - headerLeftX - padX - 120);
    parts.push(
      `<rect x="${headerLeftX}" y="${padY}" width="${Math.min(estW, maxPillW)}" height="42" rx="21" fill="${tokens.accentSoft}" />`,
      `<text x="${headerLeftX + 20}" y="${padY + 28}" font-family="${fontFamily}" font-size="21" font-weight="600" fill="${tokens.accentText}">${escapeXml(label)}</text>`,
    );
  }
  if (pageTag) {
    parts.push(
      `<text x="${width - padX}" y="${padY + 29}" font-family="${fontFamily}" font-size="22" font-weight="600" fill="${tokens.muted}" text-anchor="end">${escapeXml(pageTag)}</text>`,
    );
  }

  const footY = height - padY + 8;
  const leftFoot = opts.brandName?.trim() || 'dofwd';
  const rightFoot = opts.footer?.trim() || '';
  const footLineY = brandLogo ? footY - 46 : footY - 38;
  parts.push(
    `<line x1="${padX}" y1="${footLineY}" x2="${width - padX}" y2="${footLineY}" stroke="${tokens.border}" stroke-width="1.5" />`,
  );

  let footTextX = padX;
  if (brandLogo) {
    const footLogoSize = 34;
    parts.push(
      renderBrandLogoImage(
        brandLogo,
        padX,
        footY - 26,
        footLogoSize,
        `dc-ftr-logo-${opts.slideIndex}`,
      ),
    );
    footTextX = padX + footLogoSize + 12;
  }

  parts.push(
    `<text x="${footTextX}" y="${footY}" font-family="${fontFamily}" font-size="22" font-weight="600" fill="${tokens.muted}">${escapeXml(leftFoot)}</text>`,
  );
  if (rightFoot) {
    parts.push(
      `<text x="${width - padX}" y="${footY}" font-family="${fontFamily}" font-size="21" font-weight="400" fill="${tokens.muted}" text-anchor="end">${escapeXml(rightFoot)}</text>`,
    );
  }
  return parts.join('\n');
}

function normalizeCropRect(crop?: ScreenshotCropRect | null): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  if (!crop) return { x: 0, y: 0, width: 1, height: 1 };
  const x = Math.min(0.85, Math.max(0, crop.x));
  const y = Math.min(0.85, Math.max(0, crop.y));
  const width = Math.min(1 - x, Math.max(0.15, crop.width));
  const height = Math.min(1 - y, Math.max(0.15, crop.height));
  return { x, y, width, height };
}

function renderCardBody(opts: {
  slide: VisualCardSlideInput;
  width: number;
  height: number;
  padX: number;
  contentTop: number;
  contentBottom: number;
  fontFamily: string;
  tokens: ThemeTokens;
  screenshotDataUri?: string;
}): string {
  const { slide, width, height, padX, contentTop, contentBottom, tokens, fontFamily } = opts;
  const innerW = width - padX * 2;
  const availH = contentBottom - contentTop;
  const compact = height <= 1080;

  if (slide.layout === 'cover') {
    const titleSize = compact ? 60 : 74;
    const titleLH = Math.round(titleSize * 1.26);
    const maxUnits = Math.floor(innerW / (titleSize * 1.01));
    const titleLines = wrapCjkLines(slide.title, Math.max(9, maxUnits), 3);
    const subSize = compact ? 30 : 34;
    const subLines = slide.subtitle
      ? wrapCjkLines(slide.subtitle, Math.floor(innerW / (subSize * 1.03)), 3)
      : [];

    const totalBlockH =
      titleLines.length * titleLH +
      (subLines.length > 0 ? 36 + subLines.length * Math.round(subSize * 1.48) : 0) +
      26;
    const startY = Math.round(contentTop + Math.max(24, (availH - totalBlockH) * 0.44)) + titleSize;

    const parts: string[] = [
      `<rect x="${padX}" y="${startY - titleSize - 32}" width="92" height="10" rx="5" fill="${tokens.accent}" />`,
      renderTextBlock(titleLines, {
        x: padX,
        y: startY,
        fontSize: titleSize,
        lineHeight: titleLH,
        fill: tokens.ink,
        fontFamily,
        fontWeight: 800,
      }),
    ];
    if (subLines.length > 0) {
      parts.push(
        renderTextBlock(subLines, {
          x: padX,
          y: startY + (titleLines.length - 1) * titleLH + 62,
          fontSize: subSize,
          lineHeight: Math.round(subSize * 1.48),
          fill: tokens.muted,
          fontFamily,
          fontWeight: 400,
        }),
      );
    }
    return parts.join('\n');
  }

  if (slide.layout === 'quote') {
    const titleSize = compact ? 44 : 56;
    const titleLH = Math.round(titleSize * 1.38);
    const lines = wrapCjkLines(slide.title, Math.max(10, Math.floor((innerW - 96) / (titleSize * 1.03))), 5);
    const boxH = Math.min(availH - 20, lines.length * titleLH + 170);
    const boxY = Math.round(contentTop + (availH - boxH) / 2);

    return [
      `<rect x="${padX}" y="${boxY}" width="${innerW}" height="${boxH}" rx="${tokens.cardRadius}" fill="${tokens.surface}" fill-opacity="${tokens.surfaceOpacity}" stroke="${tokens.border}" stroke-width="2" />`,
      `<text x="${padX + 46}" y="${boxY + 96}" font-family="${fontFamily}" font-size="112" font-weight="800" fill="${tokens.accent}" fill-opacity="0.32">“</text>`,
      renderTextBlock(lines, {
        x: padX + 52,
        y: boxY + 132,
        fontSize: titleSize,
        lineHeight: titleLH,
        fill: tokens.ink,
        fontFamily,
        fontWeight: 700,
      }),
      slide.quoteAuthor?.trim()
        ? `<text x="${width - padX - 48}" y="${boxY + boxH - 42}" font-family="${fontFamily}" font-size="25" font-weight="600" fill="${tokens.accentText}" text-anchor="end">— ${escapeXml(slide.quoteAuthor.trim())}</text>`
        : '',
    ].join('\n');
  }

  if (slide.layout === 'cta') {
    const titleSize = compact ? 54 : 68;
    const titleLH = Math.round(titleSize * 1.28);
    const lines = wrapCjkLines(slide.title, Math.max(9, Math.floor((innerW - 96) / (titleSize * 1.04))), 3);
    const subLines = slide.subtitle
      ? wrapCjkLines(slide.subtitle, Math.floor((innerW - 104) / 31), 3)
      : [];
    const boxH = Math.min(availH - 16, Math.max(compact ? 380 : 480, lines.length * titleLH + subLines.length * 46 + 210));
    const boxY = Math.round(contentTop + (availH - boxH) / 2);

    return [
      `<rect x="${padX}" y="${boxY}" width="${innerW}" height="${boxH}" rx="${tokens.cardRadius}" fill="${tokens.accent}" />`,
      `<circle cx="${width - padX - 40}" cy="${boxY + 40}" r="140" fill="#ffffff" fill-opacity="0.08" />`,
      renderTextBlock(lines, {
        x: width / 2,
        y: boxY + 118,
        fontSize: titleSize,
        lineHeight: titleLH,
        fill: tokens.accentInk,
        fontFamily,
        fontWeight: 800,
        anchor: 'middle',
      }),
      subLines.length > 0
        ? renderTextBlock(subLines, {
            x: width / 2,
            y: boxY + 118 + lines.length * titleLH + 28,
            fontSize: 30,
            lineHeight: 46,
            fill: '#e2e8f0',
            fontFamily,
            fontWeight: 400,
            anchor: 'middle',
          })
        : '',
      (() => {
        const rawCta = slide.bullets?.[0];
        if (!rawCta) return '';
        const ctaLabel = smartTruncateText(rawCta, 20);
        if (!ctaLabel) return '';
        const maxPillW = Math.max(240, innerW - 72);
        const rawUnits = Array.from(ctaLabel).reduce((acc, c) => acc + charDisplayWidth(c), 0);
        const ctaFontSize = rawUnits > 15 ? 24 : 27;
        const pillW = Math.min(maxPillW, Math.max(280, Math.round(rawUnits * ctaFontSize + 76)));
        const pillX = Math.round(width / 2 - pillW / 2);
        const textY = boxY + boxH - 60 - (ctaFontSize === 24 ? 1 : 0);
        return (
          `<rect data-role="cta-pill" x="${pillX}" y="${boxY + boxH - 102}" width="${pillW}" height="64" rx="32" fill="#ffffff" />` +
          `<text x="${width / 2}" y="${textY}" font-family="${fontFamily}" font-size="${ctaFontSize}" font-weight="700" fill="${tokens.accent}" text-anchor="middle">${escapeXml(ctaLabel)}</text>`
        );
      })(),
    ].join('\n');
  }

  // Shared header title for bullet_list, comparison, screenshot_showcase
  const titleSize = compact ? 44 : 52;
  const titleLH = Math.round(titleSize * 1.28);
  const titleLines = wrapCjkLines(slide.title, Math.max(10, Math.floor(innerW / (titleSize * 1.03))), 2);
  const maxSubLines = slide.layout === 'screenshot_showcase' ? 2 : 1;
  const subLines = slide.subtitle
    ? wrapCjkLines(slide.subtitle, Math.floor(innerW / 27), maxSubLines)
    : [];
  const subLineHeight = 36;
  const bodyTop =
    contentTop +
    titleLines.length * titleLH +
    (subLines.length > 0 ? 28 + subLines.length * subLineHeight : 38);
  const headerParts = [
    renderTextBlock(titleLines, {
      x: padX,
      y: contentTop + titleSize,
      fontSize: titleSize,
      lineHeight: titleLH,
      fill: tokens.ink,
      fontFamily,
      fontWeight: 800,
    }),
    subLines.length > 0
      ? renderTextBlock(subLines, {
          x: padX,
          y: contentTop + titleLines.length * titleLH + 38,
          fontSize: 26,
          lineHeight: subLineHeight,
          fill: tokens.muted,
          fontFamily,
        })
      : '',
  ];

  if (slide.layout === 'comparison') {
    const gap = 28;
    const colW = Math.floor((innerW - gap) / 2);
    const colH = Math.max(240, contentBottom - bodyTop - 16);
    const leftItems = (slide.leftItems ?? []).slice(0, 5);
    const rightItems = (slide.rightItems ?? []).slice(0, 5);
    const itemSize = compact ? 25 : 28;
    const itemLH = Math.round(itemSize * 1.42);

    const renderCol = (x: number, heading: string, items: string[], isHighlight: boolean) => {
      const colParts = [
        `<rect x="${x}" y="${bodyTop}" width="${colW}" height="${colH}" rx="${tokens.cardRadius}" fill="${tokens.surface}" fill-opacity="${tokens.surfaceOpacity}" stroke="${isHighlight ? tokens.accent : tokens.border}" stroke-width="${isHighlight ? 3 : 2}" />`,
        `<rect x="${x}" y="${bodyTop}" width="${colW}" height="68" rx="${tokens.cardRadius}" fill="${isHighlight ? tokens.accent : tokens.accentSoft}" />`,
        `<text x="${x + 28}" y="${bodyTop + 44}" font-family="${fontFamily}" font-size="27" font-weight="700" fill="${isHighlight ? tokens.accentInk : tokens.ink}">${escapeXml(heading)}</text>`,
      ];
      let cursorY = bodyTop + 114;
      for (const item of items) {
        const lines = wrapCjkLines(item, Math.max(6, Math.floor((colW - 64) / (itemSize * 1.05))), 2);
        colParts.push(
          `<circle cx="${x + 30}" cy="${cursorY - 9}" r="6" fill="${isHighlight ? tokens.accent : tokens.muted}" />`,
          renderTextBlock(lines, {
            x: x + 48,
            y: cursorY,
            fontSize: itemSize,
            lineHeight: itemLH,
            fill: tokens.ink,
            fontFamily,
          }),
        );
        cursorY += lines.length * itemLH + (compact ? 18 : 26);
        if (cursorY > bodyTop + colH - 20) break;
      }
      return colParts.join('\n');
    };

    return [
      ...headerParts,
      renderCol(padX, slide.leftTitle || '旧做法痛点', leftItems, false),
      renderCol(padX + colW + gap, slide.rightTitle || '新方案改善', rightItems, true),
    ].join('\n');
  }

  if (slide.layout === 'screenshot_showcase') {
    const availableH = Math.max(260, contentBottom - bodyTop - 16);
    const innerPad = 10;
    const chromeH = 38;
    const maxFrameW = innerW;
    const bulletsGapTop = 20;
    const calloutGap = 12;
    const calloutFontSize = compact ? 22 : 25;
    const calloutLH = Math.round(calloutFontSize * 1.38);
    const minFrameReserve = Math.max(240, Math.round(availableH * 0.52));

    const calloutRows: Array<{ index: number; lines: string[]; rowH: number }> = [];
    let calloutBlockH = 0;
    const rawCallouts = (slide.bullets ?? []).slice(0, 3);
    const calloutMaxUnits = Math.max(10, Math.floor((innerW - 116) / (calloutFontSize * 1.04)));
    for (let idx = 0; idx < rawCallouts.length; idx += 1) {
      const cleanItem = sanitizeSvgText(rawCallouts[idx]!);
      if (!cleanItem) continue;
      const lines = wrapCjkLines(cleanItem, calloutMaxUnits, 2);
      const rowH = lines.length === 1 ? (compact ? 64 : 72) : compact ? 84 : 96;
      const nextH = calloutBlockH + (calloutRows.length > 0 ? calloutGap : 0) + rowH;
      if (availableH - nextH - bulletsGapTop < minFrameReserve) break;
      calloutRows.push({ index: idx, lines, rowH });
      calloutBlockH = nextH;
    }

    const maxFrameH = Math.max(240, availableH - (calloutBlockH > 0 ? calloutBlockH + bulletsGapTop : 0));
    const maxShotW = maxFrameW - innerPad * 2;
    const maxShotH = Math.max(160, maxFrameH - chromeH - innerPad * 2);

    const safeShotUri = sanitizeImageDataUri(opts.screenshotDataUri);
    const imgDims = safeShotUri ? readRasterDimensionsFromDataUri(safeShotUri) : null;
    const crop = normalizeCropRect(slide.screenshotCrop);
    const fitMode = slide.screenshotFit ?? 'adaptive';

    let frameW = maxFrameW;
    let frameH = maxFrameH;
    let shotW = maxShotW;
    let shotH = maxShotH;
    let cropPxW = 0;
    let cropPxH = 0;

    if (imgDims) {
      cropPxW = imgDims.width * crop.width;
      cropPxH = imgDims.height * crop.height;
      const cropAspect = cropPxW / cropPxH;
      if (fitMode === 'contain') {
        frameW = maxFrameW;
        frameH = maxFrameH;
        shotW = maxShotW;
        shotH = maxShotH;
      } else if (fitMode === 'cover') {
        frameW = maxFrameW;
        shotW = maxShotW;
        shotH = Math.min(
          maxShotH,
          Math.max(220, Math.round(maxShotW / Math.max(0.75, Math.min(cropAspect, 2.2)))),
        );
        frameH = shotH + chromeH + innerPad * 2;
      } else {
        // Adaptive default hugs wide desktop screenshots tightly to eliminate top/bottom white bands.
        const fitByWidthH = Math.round(maxShotW / cropAspect);
        if (fitByWidthH <= maxShotH) {
          shotW = maxShotW;
          shotH = Math.max(180, fitByWidthH);
          frameW = maxFrameW;
          frameH = shotH + chromeH + innerPad * 2;
        } else {
          shotH = maxShotH;
          shotW = Math.max(
            Math.round(maxShotW * 0.45),
            Math.min(maxShotW, Math.round(maxShotH * cropAspect)),
          );
          frameW = shotW + innerPad * 2;
          frameH = maxFrameH;
        }
      }
    }

    const frameX = Math.round((width - frameW) / 2);
    const totalBlockH = frameH + (calloutBlockH > 0 ? bulletsGapTop + calloutBlockH : 0);
    const extraY = Math.max(0, availableH - totalBlockH);
    const frameTop = bodyTop + 8 + Math.round(extraY * (calloutBlockH > 0 ? 0.35 : 0.38));

    const shotX = frameX + innerPad;
    const shotY = frameTop + chromeH + innerPad;
    const shotBg = tokens.isDark ? tokens.bgAlt : '#ffffff';
    const shotRadius = Math.max(8, tokens.cardRadius - 8);
    const clipId = `dc-shot-${Math.round(Math.random() * 1e9)}`;

    let shotBlock: string;
    if (!safeShotUri) {
      shotBlock = `<text x="${frameX + frameW / 2}" y="${frameTop + frameH / 2 + 12}" font-family="${fontFamily}" font-size="28" fill="${tokens.muted}" text-anchor="middle">可在右侧选择真实产品截图嵌入展示</text>`;
    } else if (imgDims && fitMode !== 'contain') {
      // Scale & shift the full raster inside `<clipPath>` so focal crop zooms losslessly without redrawing UI text.
      const scale = Math.max(shotW / cropPxW, shotH / cropPxH);
      const renderW = imgDims.width * scale;
      const renderH = imgDims.height * scale;
      const renderX = shotX + shotW / 2 - (crop.x + crop.width / 2) * renderW;
      const renderY = shotY + shotH / 2 - (crop.y + crop.height / 2) * renderH;
      shotBlock =
        `<defs><clipPath id="${clipId}"><rect x="${shotX}" y="${shotY}" width="${shotW}" height="${shotH}" rx="${shotRadius}" /></clipPath></defs>` +
        `<rect x="${shotX}" y="${shotY}" width="${shotW}" height="${shotH}" rx="${shotRadius}" fill="${shotBg}" />` +
        `<image href="${safeShotUri}" x="${renderX.toFixed(2)}" y="${renderY.toFixed(2)}" width="${renderW.toFixed(2)}" height="${renderH.toFixed(2)}" preserveAspectRatio="none" clip-path="url(#${clipId})" />`;
    } else {
      shotBlock =
        `<defs><clipPath id="${clipId}"><rect x="${shotX}" y="${shotY}" width="${shotW}" height="${shotH}" rx="${shotRadius}" /></clipPath></defs>` +
        `<rect x="${shotX}" y="${shotY}" width="${shotW}" height="${shotH}" rx="${shotRadius}" fill="${shotBg}" />` +
        `<image href="${safeShotUri}" x="${shotX}" y="${shotY}" width="${shotW}" height="${shotH}" preserveAspectRatio="xMidYMid meet" clip-path="url(#${clipId})" />`;
    }

    const calloutParts: string[] = [];
    if (calloutRows.length > 0) {
      let cursorY = frameTop + frameH + bulletsGapTop;
      for (const row of calloutRows) {
        const num = String(row.index + 1).padStart(2, '0');
        const textStartY = Math.round(
          cursorY + (row.rowH - (row.lines.length - 1) * calloutLH) / 2 + calloutFontSize * 0.34,
        );
        calloutParts.push(
          `<g data-role="screenshot-callout">` +
            `<rect x="${padX}" y="${cursorY}" width="${innerW}" height="${row.rowH}" rx="${Math.min(16, tokens.cardRadius)}" fill="${tokens.surface}" fill-opacity="${tokens.surfaceOpacity}" stroke="${tokens.border}" stroke-width="2" />` +
            `<rect x="${padX + 20}" y="${Math.round(cursorY + (row.rowH - 42) / 2)}" width="42" height="42" rx="12" fill="${tokens.accentSoft}" />` +
            `<text x="${padX + 41}" y="${Math.round(cursorY + row.rowH / 2 + 8)}" font-family="${fontFamily}" font-size="20" font-weight="800" fill="${tokens.accentText}" text-anchor="middle">${num}</text>` +
            renderTextBlock(row.lines, {
              x: padX + 80,
              y: textStartY,
              fontSize: calloutFontSize,
              lineHeight: calloutLH,
              fill: tokens.ink,
              fontFamily,
              fontWeight: 600,
            }) +
            `</g>`,
        );
        cursorY += row.rowH + calloutGap;
      }
    }

    return [
      ...headerParts,
      `<rect data-role="screenshot-frame" x="${frameX}" y="${frameTop}" width="${frameW}" height="${frameH}" rx="${tokens.cardRadius}" fill="${tokens.surface}" fill-opacity="${tokens.surfaceOpacity}" stroke="${tokens.border}" stroke-width="2.5" />`,
      `<circle cx="${frameX + 24}" cy="${frameTop + 19}" r="6" fill="#ef4444" fill-opacity="0.75" />`,
      `<circle cx="${frameX + 44}" cy="${frameTop + 19}" r="6" fill="#f59e0b" fill-opacity="0.75" />`,
      `<circle cx="${frameX + 64}" cy="${frameTop + 19}" r="6" fill="#10b981" fill-opacity="0.75" />`,
      `<line x1="${frameX}" y1="${frameTop + chromeH}" x2="${frameX + frameW}" y2="${frameTop + chromeH}" stroke="${tokens.border}" stroke-width="1.5" />`,
      shotBlock,
      ...calloutParts,
    ].join('\n');
  }

  // Default: bullet_list
  const bullets = (slide.bullets ?? []).slice(0, 5);
  const rowGap = compact ? 16 : 22;
  const maxCardH = Math.floor((contentBottom - bodyTop - Math.max(0, bullets.length - 1) * rowGap) / Math.max(1, bullets.length));
  const rowH = Math.min(compact ? 168 : 240, Math.max(96, maxCardH));
  const maxLinesPerBullet = rowH >= 200 ? 4 : rowH >= 150 ? 3 : 2;
  const baseBulletSize = compact ? 26 : 30;
  const longBulletSize = compact ? 23 : 26;

  const cards = bullets.map((item, idx) => {
    const y = bodyTop + idx * (rowH + rowGap);
    const num = String(idx + 1).padStart(2, '0');
    const cleanItem = sanitizeSvgText(item);
    const itemUnits = Array.from(cleanItem).reduce((acc, ch) => acc + charDisplayWidth(ch), 0);
    const estLinesAtBase = Math.ceil(itemUnits / Math.max(10, Math.floor((innerW - 140) / (baseBulletSize * 1.04))));
    const bulletSize = estLinesAtBase > maxLinesPerBullet ? longBulletSize : baseBulletSize;
    const bulletLH = Math.round(bulletSize * 1.38);
    const lines = wrapCjkLines(
      cleanItem,
      Math.max(10, Math.floor((innerW - 140) / (bulletSize * 1.04))),
      maxLinesPerBullet,
    );
    const textStartY = Math.round(y + (rowH - (lines.length - 1) * bulletLH) / 2 + bulletSize * 0.34);
    return [
      `<rect x="${padX}" y="${y}" width="${innerW}" height="${rowH}" rx="${tokens.cardRadius}" fill="${tokens.surface}" fill-opacity="${tokens.surfaceOpacity}" stroke="${tokens.border}" stroke-width="2" />`,
      `<rect x="${padX + 24}" y="${Math.round(y + (rowH - 54) / 2)}" width="54" height="54" rx="${Math.min(14, tokens.cardRadius)}" fill="${tokens.accentSoft}" />`,
      `<text x="${padX + 51}" y="${Math.round(y + rowH / 2 + 9)}" font-family="${fontFamily}" font-size="24" font-weight="800" fill="${tokens.accentText}" text-anchor="middle">${num}</text>`,
      renderTextBlock(lines, {
        x: padX + 98,
        y: textStartY,
        fontSize: bulletSize,
        lineHeight: bulletLH,
        fill: tokens.ink,
        fontFamily,
        fontWeight: 600,
      }),
    ].join('\n');
  });

  return [...headerParts, ...cards].join('\n');
}

function sanitizeSlideFields(slide: VisualCardSlideInput): VisualCardSlideInput {
  return {
    ...slide,
    title: sanitizeSvgText(slide.title),
    ...(slide.subtitle !== undefined ? { subtitle: sanitizeSvgText(slide.subtitle) } : {}),
    ...(slide.eyebrow !== undefined ? { eyebrow: sanitizeSvgText(slide.eyebrow) } : {}),
    ...(slide.footer !== undefined ? { footer: sanitizeSvgText(slide.footer) } : {}),
    ...(slide.quoteAuthor !== undefined ? { quoteAuthor: sanitizeSvgText(slide.quoteAuthor) } : {}),
    ...(slide.leftTitle !== undefined ? { leftTitle: sanitizeSvgText(slide.leftTitle) } : {}),
    ...(slide.rightTitle !== undefined ? { rightTitle: sanitizeSvgText(slide.rightTitle) } : {}),
    ...(slide.bullets ? { bullets: slide.bullets.map(sanitizeSvgText).filter(Boolean) } : {}),
    ...(slide.leftItems ? { leftItems: slide.leftItems.map(sanitizeSvgText).filter(Boolean) } : {}),
    ...(slide.rightItems ? { rightItems: slide.rightItems.map(sanitizeSvgText).filter(Boolean) } : {}),
  };
}

export function buildVisualCardSvg(opts: RenderVisualCardOptions): { svg: string; width: number; height: number } {
  const cleanSlide = sanitizeSlideFields(opts.slide);
  const cleanBrandName = opts.brandName !== undefined ? sanitizeSvgText(opts.brandName) : undefined;
  const { width, height } = VISUAL_CARD_DIMENSIONS[opts.aspectRatio] ?? VISUAL_CARD_DIMENSIONS['3:4'];
  const tokens = resolveThemeTokens(opts.theme, opts.brandAccent);
  const fontFamily = resolveFontStack(opts.fontStyle);
  const brandLogo = resolveBrandLogo(tokens.isDark, opts.brandLogoDataUri, opts.brandLogoDarkDataUri);
  const padX = width >= 1400 ? 84 : 68;
  const padY = height <= 900 ? 52 : 68;
  const contentTop = padY + 78;
  const contentBottom = height - padY - (brandLogo ? 70 : 62);

  const svg = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    renderDecorBackground(width, height, opts.theme, tokens, opts.backgroundDataUri),
    renderHeaderAndFooter({
      width,
      height,
      padX,
      padY,
      eyebrow: cleanSlide.eyebrow,
      brandName: cleanBrandName,
      footer: cleanSlide.footer,
      slideIndex: opts.slideIndex,
      slideTotal: opts.slideTotal,
      showPageNumber: opts.showPageNumber,
      pageNumber: opts.pageNumber,
      pageTotal: opts.pageTotal,
      isCover: cleanSlide.layout === 'cover',
      fontFamily,
      brandLogo,
      tokens,
    }),
    renderCardBody({
      slide: cleanSlide,
      width,
      height,
      padX,
      contentTop,
      contentBottom,
      fontFamily,
      tokens,
      screenshotDataUri: opts.screenshotDataUri,
    }),
    `</svg>`,
  ].join('\n');

  return { svg, width, height };
}

export function renderVisualCardPng(opts: RenderVisualCardOptions): {
  buffer: Buffer;
  width: number;
  height: number;
} {
  const { svg, width, height } = buildVisualCardSvg(opts);
  const fontStyle = opts.fontStyle ?? 'modern_sans';
  const defaultFontFamily =
    fontStyle === 'editorial_serif'
      ? 'Songti SC'
      : fontStyle === 'tech_mono'
        ? 'PingFang SC'
        : 'PingFang SC';
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    font: {
      loadSystemFonts: true,
      defaultFontFamily,
      sansSerifFamily: 'PingFang SC',
      serifFamily: 'Songti SC',
      monospaceFamily: 'SF Mono',
    },
  });
  const rendered = resvg.render();
  return { buffer: Buffer.from(rendered.asPng()), width, height };
}
