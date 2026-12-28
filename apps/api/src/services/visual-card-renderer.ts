import {
  VISUAL_CARD_DIMENSIONS,
  type ImageAspectRatio,
  type VisualCardSlideInput,
  type VisualCardTheme,
} from '@dofwd-company/contracts';
import { Resvg } from '@resvg/resvg-js';

export type BrandFontStyle = 'modern_sans' | 'editorial_serif' | 'tech_mono';

export interface RenderVisualCardOptions {
  slide: VisualCardSlideInput;
  theme: VisualCardTheme;
  aspectRatio: ImageAspectRatio;
  slideIndex: number;
  slideTotal: number;
  brandName?: string;
  brandAccent?: string;
  brandLogoDataUri?: string;
  brandLogoDarkDataUri?: string;
  fontStyle?: BrandFontStyle;
  backgroundDataUri?: string;
  screenshotDataUri?: string;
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
  accentSoft: string;
  accentInk: string;
  overlayColor: string;
  overlayOpacity: number;
  isDark: boolean;
  cardRadius: number;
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
  if (!/^data:image\/(png|jpeg|jpg|webp);base64,[a-zA-Z0-9+/=]+$/.test(trimmed)) {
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

function resolveThemeTokens(theme: VisualCardTheme, brandAccent?: string): ThemeTokens {
  switch (theme) {
    case 'editorial': {
      const accent = brandAccent || '#9f1239';
      return {
        bg: '#f9f5ee',
        bgAlt: '#f1ebe0',
        surface: '#fffdf9',
        surfaceOpacity: 0.94,
        border: '#e5ddd0',
        ink: '#1f1b16',
        muted: '#6b6256',
        accent,
        accentSoft: '#f3e7e9',
        accentInk: '#ffffff',
        overlayColor: '#f9f5ee',
        overlayOpacity: 0.84,
        isDark: false,
        cardRadius: 18,
      };
    }
    case 'swiss': {
      const accent = brandAccent || '#1d4ed8';
      return {
        bg: '#f5f6f8',
        bgAlt: '#e9ecf1',
        surface: '#ffffff',
        surfaceOpacity: 0.98,
        border: '#cfd6e2',
        ink: '#0f172a',
        muted: '#475569',
        accent,
        accentSoft: '#e8eefc',
        accentInk: '#ffffff',
        overlayColor: '#f5f6f8',
        overlayOpacity: 0.86,
        isDark: false,
        cardRadius: 6,
      };
    }
    case 'dark_tech': {
      const accent = brandAccent || '#6366f1';
      return {
        bg: '#0b1120',
        bgAlt: '#131d33',
        surface: '#162138',
        surfaceOpacity: 0.88,
        border: '#263554',
        ink: '#f8fafc',
        muted: '#94a3b8',
        accent,
        accentSoft: '#1e2b4d',
        accentInk: '#ffffff',
        overlayColor: '#0b1120',
        overlayOpacity: 0.72,
        isDark: true,
        cardRadius: 22,
      };
    }
    case 'glass':
    default: {
      const accent = brandAccent || '#4f46e5';
      return {
        bg: '#eef2ff',
        bgAlt: '#f8fafc',
        surface: '#ffffff',
        surfaceOpacity: 0.88,
        border: '#d9e1f2',
        ink: '#0f172a',
        muted: '#526075',
        accent,
        accentSoft: '#e7eafc',
        accentInk: '#ffffff',
        overlayColor: '#f8fafc',
        overlayOpacity: 0.8,
        isDark: false,
        cardRadius: 26,
      };
    }
  }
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
    parts.push(
      `<circle cx="${Math.round(width * 0.85)}" cy="${Math.round(height * 0.14)}" r="${Math.round(Math.min(width, height) * 0.34)}" fill="${tokens.accent}" fill-opacity="0.12" />`,
      `<circle cx="${Math.round(width * 0.12)}" cy="${Math.round(height * 0.88)}" r="${Math.round(Math.min(width, height) * 0.3)}" fill="#06b6d4" fill-opacity="0.10" />`,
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
  isCover: boolean;
  fontFamily: string;
  brandLogo: ResolvedBrandLogo | null;
  tokens: ThemeTokens;
}): string {
  const { width, height, padX, padY, tokens, fontFamily, brandLogo } = opts;
  const pageTag = `${String(opts.slideIndex + 1).padStart(2, '0')} / ${String(opts.slideTotal).padStart(2, '0')}`;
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
      `<text x="${headerLeftX + 20}" y="${padY + 28}" font-family="${fontFamily}" font-size="21" font-weight="600" fill="${tokens.accent}">${escapeXml(label)}</text>`,
    );
  }
  parts.push(
    `<text x="${width - padX}" y="${padY + 29}" font-family="${fontFamily}" font-size="22" font-weight="600" fill="${tokens.muted}" text-anchor="end">${escapeXml(pageTag)}</text>`,
  );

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
        ? `<text x="${width - padX - 48}" y="${boxY + boxH - 42}" font-family="${fontFamily}" font-size="25" font-weight="600" fill="${tokens.accent}" text-anchor="end">— ${escapeXml(slide.quoteAuthor.trim())}</text>`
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
  const bodyTop = contentTop + titleLines.length * titleLH + (slide.subtitle ? 64 : 38);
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
    slide.subtitle
      ? renderTextBlock(wrapCjkLines(slide.subtitle, Math.floor(innerW / 27), 1), {
          x: padX,
          y: contentTop + titleLines.length * titleLH + 38,
          fontSize: 26,
          lineHeight: 36,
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
    const frameH = Math.max(260, contentBottom - bodyTop - 24);
    const frameTop = bodyTop + 8;
    const chromeH = 44;
    const clipId = `dc-shot-${Math.round(Math.random() * 1e9)}`;
    const shotBlock = opts.screenshotDataUri
      ? `<defs><clipPath id="${clipId}"><rect x="${padX + 10}" y="${frameTop + chromeH}" width="${innerW - 20}" height="${frameH - chromeH - 10}" rx="${Math.max(8, tokens.cardRadius - 8)}" /></clipPath></defs>` +
        `<image href="${opts.screenshotDataUri}" x="${padX + 10}" y="${frameTop + chromeH}" width="${innerW - 20}" height="${frameH - chromeH - 10}" preserveAspectRatio="xMidYMid meet" clip-path="url(#${clipId})" />`
      : `<text x="${width / 2}" y="${frameTop + frameH / 2 + 12}" font-family="${fontFamily}" font-size="28" fill="${tokens.muted}" text-anchor="middle">可在右侧选择真实产品截图嵌入展示</text>`;

    return [
      ...headerParts,
      `<rect x="${padX}" y="${frameTop}" width="${innerW}" height="${frameH}" rx="${tokens.cardRadius}" fill="${tokens.surface}" fill-opacity="${tokens.surfaceOpacity}" stroke="${tokens.border}" stroke-width="2.5" />`,
      `<circle cx="${padX + 28}" cy="${frameTop + 22}" r="7" fill="#ef4444" fill-opacity="0.75" />`,
      `<circle cx="${padX + 52}" cy="${frameTop + 22}" r="7" fill="#f59e0b" fill-opacity="0.75" />`,
      `<circle cx="${padX + 76}" cy="${frameTop + 22}" r="7" fill="#10b981" fill-opacity="0.75" />`,
      `<line x1="${padX}" y1="${frameTop + chromeH}" x2="${width - padX}" y2="${frameTop + chromeH}" stroke="${tokens.border}" stroke-width="1.5" />`,
      shotBlock,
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
      `<text x="${padX + 51}" y="${Math.round(y + rowH / 2 + 9)}" font-family="${fontFamily}" font-size="24" font-weight="800" fill="${tokens.accent}" text-anchor="middle">${num}</text>`,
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
