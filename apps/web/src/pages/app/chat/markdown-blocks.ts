export interface MarkdownTableBlock {
  type: 'table';
  headers: string[];
  rows: string[][];
}

export interface MarkdownListItem {
  text: string;
  checked?: boolean;
}

export type MarkdownBlock =
  | { type: 'block_math'; expr: string }
  | { type: 'code_fence'; lang: string; code: string }
  | { type: 'hr' }
  | { type: 'heading'; level: number; text: string }
  | MarkdownTableBlock
  | { type: 'callout'; tone: string; label: string; text: string }
  | { type: 'blockquote'; text: string }
  | { type: 'unordered_list'; items: MarkdownListItem[] }
  | { type: 'ordered_list'; items: string[] }
  | { type: 'paragraph'; text: string };

const SMART_FENCE_LANGS = new Set([
  'mermaid',
  'chart',
  'chart-json',
  'kpi',
  'metrics',
  'trend',
  'funnel',
  'ranking',
  'preview-card',
  'compare',
  'actions',
  'html-widget',
  'ui-sandbox',
]);

export function matchHeading(trimmed: string): { level: number; text: string } | null {
  const match = /^(#{1,6})\s+(.+)$/.exec(trimmed);
  if (!match) return null;
  return { level: match[1]!.length, text: match[2]! };
}

export function matchFenceOpen(trimmed: string): { lang: string; info: string } | null {
  const match = /^```(.*)$/.exec(trimmed);
  if (!match) return null;
  const info = (match[1] ?? '').trim();
  const lang = (info.split(/\s+/)[0] ?? '').toLowerCase();
  return { lang, info };
}

export function isHorizontalRule(trimmed: string): boolean {
  return /^(?:---+|\*\*\*+|___+)$/.test(trimmed);
}

export function isBlockMathOpen(trimmed: string): boolean {
  return trimmed.startsWith('$$') || trimmed.startsWith('\\[');
}

export function isBlockquote(trimmed: string): boolean {
  return trimmed.startsWith('>');
}

export function isUnorderedList(trimmed: string): boolean {
  return /^[-*+]\s+/.test(trimmed);
}

export function isOrderedList(trimmed: string): boolean {
  return /^\d+\.\s+/.test(trimmed);
}

export function isTableSeparator(line: string): boolean {
  return /^\|?[\s:-]+\|[\s|:-]+\|?$/.test(line.trim());
}

export function isTableStart(lines: string[], index: number): boolean {
  const line = lines[index] ?? '';
  if (!line.includes('|') || index + 1 >= lines.length) return false;
  return isTableSeparator(lines[index + 1] ?? '');
}

export function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isBlockStart(lines: string[], index: number): boolean {
  const trimmed = (lines[index] ?? '').trim();
  if (!trimmed) return true;
  return (
    isBlockMathOpen(trimmed) ||
    matchFenceOpen(trimmed) !== null ||
    isHorizontalRule(trimmed) ||
    matchHeading(trimmed) !== null ||
    isTableStart(lines, index) ||
    isBlockquote(trimmed) ||
    isUnorderedList(trimmed) ||
    isOrderedList(trimmed)
  );
}

/**
 * Splits an unclosed trailing smart fence (`mermaid`, `chart`, `kpi`, `$$`) while streaming
 * so raw partial JSON/SVG/LaTeX never flashes in the chat bubble before the block completes.
 */
export function splitStreamingSmartFence(
  text: string,
  streaming: boolean,
): { stableText: string; pendingLabel: string | null } {
  if (!streaming || !text) return { stableText: text, pendingLabel: null };
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let openLang: string | null = null;
  let openLine = -1;
  let inBlockMath = false;
  let mathStartLine = -1;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? '').trim();
    if (!inBlockMath && openLang === null) {
      const fence = matchFenceOpen(trimmed);
      if (fence) {
        openLang = fence.lang;
        openLine = i;
        continue;
      }
      if (trimmed === '$$') {
        inBlockMath = true;
        mathStartLine = i;
        continue;
      }
    } else if (openLang !== null) {
      if (trimmed.startsWith('```')) {
        openLang = null;
        openLine = -1;
      }
    } else if (inBlockMath) {
      if (trimmed === '$$') {
        inBlockMath = false;
        mathStartLine = -1;
      }
    }
  }

  if (inBlockMath && mathStartLine >= 0) {
    return {
      stableText: lines.slice(0, mathStartLine).join('\n').trimEnd(),
      pendingLabel: '正在排版数学公式…',
    };
  }
  if (openLine >= 0 && openLang && SMART_FENCE_LANGS.has(openLang)) {
    const label =
      openLang === 'mermaid'
        ? '正在绘制流程图…'
        : openLang === 'kpi' || openLang === 'metrics'
          ? '正在生成指标卡…'
          : openLang === 'trend'
            ? '正在生成趋势图…'
            : openLang === 'funnel'
              ? '正在生成漏斗图…'
              : openLang === 'ranking'
                ? '正在整理内容排行榜…'
                : openLang === 'preview-card'
                  ? '正在排版预览卡片…'
                  : openLang === 'compare'
                    ? '正在生成对比卡片…'
                    : openLang === 'actions'
                      ? '正在准备快捷操作…'
                      : openLang === 'html-widget' || openLang === 'ui-sandbox'
                        ? '正在构建离线交互预览…'
                        : '正在生成图表…';
    return {
      stableText: lines.slice(0, openLine).join('\n').trimEnd(),
      pendingLabel: label,
    };
  }
  return { stableText: text, pendingLabel: null };
}

/**
 * Pure, guaranteed-terminating Markdown block parser.
 * Paragraph collection shares the exact same start predicates as the main loop,
 * and a final forward-progress guard guarantees every iteration advances `i`.
 */
export function parseMarkdownBlocks(text: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const prevI = i;
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Block math: $$ ... $$ or \[ ... \]
    if (trimmed.startsWith('$$')) {
      if (trimmed.length > 4 && trimmed.endsWith('$$')) {
        blocks.push({ type: 'block_math', expr: trimmed.slice(2, -2) });
        i += 1;
        continue;
      }
      const mathBuf: string[] = [];
      if (trimmed.length > 2) mathBuf.push(trimmed.slice(2));
      i += 1;
      while (i < lines.length) {
        const cur = (lines[i] ?? '').trim();
        if (cur === '$$') {
          i += 1;
          break;
        }
        if (cur.endsWith('$$')) {
          mathBuf.push(cur.slice(0, -2));
          i += 1;
          break;
        }
        mathBuf.push(lines[i] ?? '');
        i += 1;
      }
      blocks.push({ type: 'block_math', expr: mathBuf.join('\n') });
      continue;
    }

    if (trimmed.startsWith('\\[')) {
      if (trimmed.length > 4 && trimmed.endsWith('\\]')) {
        blocks.push({ type: 'block_math', expr: trimmed.slice(2, -2) });
        i += 1;
        continue;
      }
      const mathBuf: string[] = [];
      if (trimmed.length > 2) mathBuf.push(trimmed.slice(2));
      i += 1;
      while (i < lines.length) {
        const cur = (lines[i] ?? '').trim();
        if (cur === '\\]') {
          i += 1;
          break;
        }
        if (cur.endsWith('\\]')) {
          mathBuf.push(cur.slice(0, -2));
          i += 1;
          break;
        }
        mathBuf.push(lines[i] ?? '');
        i += 1;
      }
      blocks.push({ type: 'block_math', expr: mathBuf.join('\n') });
      continue;
    }

    // Fenced code / smart blocks
    const fence = matchFenceOpen(trimmed);
    if (fence) {
      const buf: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith('```')) {
        buf.push(lines[i] ?? '');
        i += 1;
      }
      if (i < lines.length) i += 1; // skip closing ```
      blocks.push({ type: 'code_fence', lang: fence.lang, code: buf.join('\n') });
      continue;
    }

    // Horizontal rule
    if (isHorizontalRule(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Headings (# .. ######)
    const heading = matchHeading(trimmed);
    if (heading) {
      blocks.push({ type: 'heading', level: heading.level, text: heading.text });
      i += 1;
      continue;
    }

    // Markdown tables
    if (isTableStart(lines, i)) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? '').includes('|') && (lines[i] ?? '').trim()) {
        rows.push(splitTableRow(lines[i]!));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Blockquotes & GitHub-style callouts
    if (isBlockquote(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && isBlockquote((lines[i] ?? '').trim())) {
        quoteLines.push((lines[i] ?? '').trim().replace(/^>\s?/, ''));
        i += 1;
      }
      const first = quoteLines[0] ?? '';
      const callout = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i.exec(first);
      if (callout) {
        blocks.push({
          type: 'callout',
          tone: callout[1]!.toLowerCase(),
          label: callout[1]!.toUpperCase(),
          text: quoteLines.slice(1).join(' '),
        });
      } else {
        blocks.push({ type: 'blockquote', text: quoteLines.join('\n') });
      }
      continue;
    }

    // Unordered & checklist lists
    if (isUnorderedList(trimmed)) {
      const items: MarkdownListItem[] = [];
      while (i < lines.length && isUnorderedList((lines[i] ?? '').trim())) {
        const rawItem = (lines[i] ?? '').trim().replace(/^[-*+]\s+/, '');
        const check = /^\[(x|X| )\]\s+(.+)$/.exec(rawItem);
        if (check) {
          items.push({ text: check[2]!, checked: check[1]!.toLowerCase() === 'x' });
        } else {
          items.push({ text: rawItem });
        }
        i += 1;
      }
      blocks.push({ type: 'unordered_list', items });
      continue;
    }

    // Ordered lists
    if (isOrderedList(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && isOrderedList((lines[i] ?? '').trim())) {
        items.push((lines[i] ?? '').trim().replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'ordered_list', items });
      continue;
    }

    // Paragraph (preserve soft line breaks inside a paragraph)
    const paraLines: string[] = [];
    while (i < lines.length && !isBlockStart(lines, i)) {
      paraLines.push(lines[i]!);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
    }

    // Invariant guard: guarantee forward progress on any malformed or partial token line.
    if (i === prevI) {
      blocks.push({ type: 'paragraph', text: line });
      i += 1;
    }
  }

  return blocks;
}
