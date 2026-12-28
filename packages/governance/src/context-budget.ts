import { DomainError } from '@dofwd-company/contracts';

const DEFAULT_DIGEST_MAX_CHARS = 2600;
const DEFAULT_SLICE_MAX_CHARS = 8000;
const DEFAULT_SLICE_HARD_MAX_CHARS = 16000;
const DEFAULT_TOTAL_BUDGET_CHARS = 12000;
const DEFAULT_MAX_FULL_SKILLS = 3;
const INDEX_DESCRIPTION_MAX_CHARS = 90;
const MAX_REGEX_PATTERN_LENGTH = 120;
const DEFAULT_GREP_MAX_MATCHES = 8;
const MAX_GREP_SNIPPETS_PER_BLOCK = 3;
const DEFAULT_GREP_SNIPPET_RADIUS = 120;

const HEADING_OUTLINE_RE = /^#{1,3}\s+\S/;
const GUARDRAIL_HEADING_RE =
  /^#{1,4}\s+.*(?:待补|缺口|风险|禁区|合规|红线|守门|边界|自检|清单|验收|止损|注意|限制|开放|未决|open|gap|guard|checklist|risk|constraint|limit)/i;
const TABLE_ROW_RE = /^\s*\|.+\|\s*$/;
const FACT_BULLET_RE =
  /^\s*(?:[-*+]|\d+\.)\s+.*(?:\d+(?:\.\d+)?%|\b(?:L[1-4]|EV[-_]?\d+|E\d+|ROI|CNY|USD|UTM)\b|证据|编号|指标|数据|同比|环比|转化|曝光|点击|留资|预算|成本|\[[^\]]+\])/i;
const CHECKLIST_LINE_RE = /^\s*[-*+]\s+\[[ xX]\]/;
const SPLIT_PUNCT_RE = /[\s,，。；;、：:!?！？"'()（）【】[\]{}<>《》|/~`]+/;
const CJK_RUN_RE = /[\u4e00-\u9fff]{2,}/g;
const ASCII_TOKEN_RE = /[a-z0-9][a-z0-9._-]{1,}/gi;

export interface StructuredTextDigest {
  digest: string;
  headings: string[];
  totalChars: number;
  truncated: boolean;
}

export interface TextSliceResult {
  offsetChars: number;
  nextOffsetChars: number | null;
  totalChars: number;
  hasMore: boolean;
  text: string;
}

export interface GrepTextBlockInput {
  id: string;
  scope: string;
  title: string;
  text: string;
}

export interface GrepTextOptions {
  query: string;
  regex?: boolean;
  maxMatches?: number;
  snippetRadius?: number;
}

export interface GrepSnippet {
  line: number;
  text: string;
}

export interface GrepTextBlockMatch {
  id: string;
  scope: string;
  title: string;
  matchCount: number;
  matchMode: 'exact' | 'regex' | 'fuzzy_2gram';
  snippets: GrepSnippet[];
}

export interface SelectableSkill {
  skillKey: string;
  name: string;
  description: string;
  instructions: string;
  roleKey?: string;
}

export interface SkillRoutingContext {
  roleKey: string;
  query: string;
  channel?: string | null;
  contentFormat?: string | null;
  mediaMode?: 'graphic' | 'video' | null;
  maxFullSkills?: number;
  pinnedSkillKeys?: readonly string[];
}

export interface SkillIndexEntry {
  skillKey: string;
  name: string;
  description: string;
}

export interface SkillSelectionResult<T extends SelectableSkill> {
  fullSkills: T[];
  indexOnlySkills: SkillIndexEntry[];
}

export interface BudgetSectionInput {
  key: string;
  weight: number;
  content: string;
  required?: boolean;
  maxChars?: number;
}

export interface BudgetSectionResult {
  text: string;
  totalChars: number;
  truncated: boolean;
}

export interface AllocatedContextBudget {
  totalChars: number;
  budgetChars: number;
  truncatedKeys: string[];
  sections: Record<string, BudgetSectionResult>;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function truncateLineSafely(line: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (line.length <= maxChars) return line;
  if (maxChars === 1) return '…';
  const target = maxChars - 1;
  const slice = line.slice(0, target);
  // Prefer a sentence, clause, or whitespace boundary in the latter half to avoid awkward cuts.
  const minBoundary = Math.floor(target * 0.5);
  for (let i = slice.length - 1; i >= minBoundary; i -= 1) {
    if (/[。！？；，、\s.!?;,]/.test(slice[i]!)) {
      return `${slice.slice(0, i + 1).trimEnd()}…`;
    }
  }
  return `${slice.trimEnd()}…`;
}

function collectLinesWithinBudget(
  lines: readonly string[],
  budget: number,
  allowSingleLineTrim: boolean,
  fillRemainingOnOverlong = false,
): string[] {
  if (budget <= 0 || lines.length === 0) return [];
  const picked: string[] = [];
  let used = 0;

  for (const line of lines) {
    const sep = picked.length > 0 ? 1 : 0;
    const cost = sep + line.length;
    if (used + cost <= budget) {
      picked.push(line);
      used += cost;
      continue;
    }
    const remaining = budget - used - sep;
    if (
      (allowSingleLineTrim && picked.length === 0 && remaining >= 8) ||
      (fillRemainingOnOverlong && remaining >= 48)
    ) {
      picked.push(truncateLineSafely(line, remaining));
    }
    break;
  }
  return picked;
}

function extractHeadingLines(lines: readonly string[]): { headings: string[]; indices: number[] } {
  const headings: string[] = [];
  const indices: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (HEADING_OUTLINE_RE.test(trimmed)) {
      headings.push(trimmed);
      indices.push(i);
    }
  }
  return { headings, indices };
}

function findTrailingGuardrailStart(lines: readonly string[]): number {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const trimmed = lines[i]!.trim();
    if (GUARDRAIL_HEADING_RE.test(trimmed)) {
      return i;
    }
  }
  for (let i = 0; i < lines.length; i += 1) {
    if (CHECKLIST_LINE_RE.test(lines[i]!)) {
      return i;
    }
  }
  // Keep 1-2 line plain inputs entirely in `opening` instead of splitting them into trailing guardrails.
  if (lines.length <= 2) {
    return lines.length;
  }
  return Math.max(0, lines.length - Math.min(8, Math.ceil(lines.length * 0.2)));
}

function joinSegmentsWithBudget(segments: readonly string[], maxChars: number): string {
  const nonEmpty = segments.map((s) => s.trim()).filter(Boolean);
  if (nonEmpty.length === 0) return '';
  let joined = nonEmpty.join('\n\n');
  if (joined.length <= maxChars) return joined;

  // Fallback: drop trailing lines until strictly within maxChars without cutting mid-line.
  const allLines = joined.split('\n');
  while (allLines.length > 1 && allLines.join('\n').length > maxChars) {
    allLines.pop();
  }
  joined = allLines.join('\n');
  return joined.length <= maxChars ? joined : truncateLineSafely(joined, maxChars);
}

/**
 * Deterministically compresses structured markdown/text while preserving heading outline,
 * opening conclusions, key table/metric fact rows, and trailing guardrails/checklists.
 */
export function summarizeStructuredText(
  text: string,
  maxChars = DEFAULT_DIGEST_MAX_CHARS,
): StructuredTextDigest {
  const totalChars = text.length;
  const safeMax = Math.max(1, Number.isFinite(maxChars) ? Math.floor(maxChars) : DEFAULT_DIGEST_MAX_CHARS);
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const { headings } = extractHeadingLines(lines);

  if (totalChars <= safeMax) {
    return { digest: text, headings, totalChars, truncated: false };
  }

  if (safeMax < 48) {
    return {
      digest: truncateLineSafely(text.trim(), safeMax),
      headings,
      totalChars,
      truncated: true,
    };
  }

  const trailingStart = findTrailingGuardrailStart(lines);
  const trailingIndices = new Set<number>();
  const trailingCandidates: string[] = [];
  for (let i = trailingStart; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) continue;
    trailingIndices.add(i);
    trailingCandidates.push(lines[i]!.trimEnd());
  }

  const factCandidates: Array<{ index: number; line: string }> = [];
  for (let i = 0; i < trailingStart; i += 1) {
    const line = lines[i]!.trimEnd();
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (TABLE_ROW_RE.test(trimmed) || FACT_BULLET_RE.test(trimmed)) {
      factCandidates.push({ index: i, line });
    }
  }

  // Reserve overhead only for section markers & separators that will actually be emitted.
  const markerOverhead =
    (headings.length > 0 ? 10 : 0) +
    (factCandidates.length > 0 ? 16 : 0) +
    (trailingCandidates.length > 0 ? 14 : 0);
  const usableBudget =
    markerOverhead === 0
      ? safeMax
      : Math.max(safeMax - markerOverhead, Math.floor(safeMax * 0.85));

  const headingBudget = headings.length > 0 ? Math.floor(usableBudget * 0.25) : 0;
  const pickedHeadings = collectLinesWithinBudget(headings, headingBudget, true);
  const headingChars = pickedHeadings.length > 0 ? pickedHeadings.join('\n').length : 0;

  const remainingAfterHeadings = Math.max(0, usableBudget - headingChars);
  const factsBudgetBase = factCandidates.length > 0 ? Math.floor(remainingAfterHeadings * 0.2) : 0;
  const trailingBudgetBase =
    trailingCandidates.length > 0
      ? Math.max(0, remainingAfterHeadings - Math.floor(remainingAfterHeadings * 0.55) - factsBudgetBase)
      : 0;
  const openingBudgetBase = Math.max(0, remainingAfterHeadings - factsBudgetBase - trailingBudgetBase);

  const pickedTrailing = collectLinesWithinBudget(trailingCandidates, trailingBudgetBase, true, true);
  const trailingChars = pickedTrailing.length > 0 ? pickedTrailing.join('\n').length : 0;
  const trailingSlack = Math.max(0, trailingBudgetBase - trailingChars);

  const factsBudget = factsBudgetBase + Math.floor(trailingSlack * 0.35);
  const pickedFactLines = collectLinesWithinBudget(
    factCandidates.map((f) => f.line),
    factsBudget,
    true,
  );
  const pickedFactSet = new Set(pickedFactLines);
  const factChars = pickedFactLines.length > 0 ? pickedFactLines.join('\n').length : 0;
  const factsSlack = Math.max(0, factsBudget - factChars);

  const openingBudget = Math.max(
    0,
    openingBudgetBase + (trailingSlack - Math.floor(trailingSlack * 0.35)) + factsSlack,
  );
  const openingCandidates: string[] = [];
  const pickedHeadingSet = new Set(pickedHeadings);
  for (let i = 0; i < trailingStart; i += 1) {
    const line = lines[i]!.trimEnd();
    const trimmed = line.trim();
    if (!trimmed || trailingIndices.has(i) || pickedFactSet.has(line) || pickedHeadingSet.has(trimmed)) continue;
    openingCandidates.push(line);
  }
  const pickedOpening = collectLinesWithinBudget(openingCandidates, openingBudget, true, true);

  const segments: string[] = [];
  if (pickedHeadings.length > 0) {
    segments.push(`[大纲]\n${pickedHeadings.join('\n')}`);
  }
  if (pickedOpening.length > 0) {
    segments.push(pickedOpening.join('\n'));
  }
  if (pickedFactLines.length > 0) {
    segments.push(`[关键表格与事实]\n${pickedFactLines.join('\n')}`);
  }
  if (pickedTrailing.length > 0) {
    segments.push(`[守门与待办]\n${pickedTrailing.join('\n')}`);
  }

  const digest = joinSegmentsWithBudget(segments, safeMax);
  return {
    digest,
    headings,
    totalChars,
    truncated: true,
  };
}

/**
 * Slices a document cleanly for paginated on-demand reading with safe bounds clamping.
 */
export function readTextSlice(
  text: string,
  offsetChars = 0,
  maxChars = DEFAULT_SLICE_MAX_CHARS,
  hardMaxChars = DEFAULT_SLICE_HARD_MAX_CHARS,
): TextSliceResult {
  const totalChars = text.length;
  const safeHardMax =
    Number.isFinite(hardMaxChars) && hardMaxChars >= 1
      ? Math.floor(hardMaxChars)
      : DEFAULT_SLICE_HARD_MAX_CHARS;
  const clampedMax = clampInt(maxChars, 1, safeHardMax);
  const clampedOffset = clampInt(offsetChars, 0, totalChars);
  const end = Math.min(totalChars, clampedOffset + clampedMax);
  const hasMore = end < totalChars;

  return {
    offsetChars: clampedOffset,
    nextOffsetChars: hasMore ? end : null,
    totalChars,
    hasMore,
    text: text.slice(clampedOffset, end),
  };
}

/**
 * Extracts normalized ASCII word tokens and Chinese 2-grams without external tokenizers.
 */
export function extractCjkSearchTerms(query: string): string[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];

  const terms = new Set<string>();
  const clauses = normalized.split(SPLIT_PUNCT_RE).filter(Boolean);
  for (const clause of clauses) {
    const asciiMatches = clause.match(ASCII_TOKEN_RE) ?? [];
    for (const token of asciiMatches) {
      terms.add(token);
    }

    CJK_RUN_RE.lastIndex = 0;
    const cjkRuns = clause.match(CJK_RUN_RE) ?? [];
    for (const run of cjkRuns) {
      if (run.length <= 6) {
        terms.add(run);
      }
      for (let i = 0; i < run.length - 1; i += 1) {
        terms.add(run.slice(i, i + 2));
      }
    }
  }

  if (terms.size === 0 && normalized.length >= 1) {
    terms.add(normalized);
  }
  return [...terms];
}

/**
 * Scores relevance of `text` to `query` in [0, 1] using exact match first, then ASCII tokens
 * and Chinese 2-gram fallback.
 */
export function scoreTextRelevance(query: string, text: string): number {
  const q = query.trim().toLowerCase();
  const t = text.trim().toLowerCase();
  if (!q || !t) return 0;

  const exactPos = t.indexOf(q);
  if (exactPos !== -1) {
    const positionBonus = exactPos < 80 ? 0.1 : exactPos < 240 ? 0.05 : 0;
    const lengthBonus = Math.min(0.05, q.length / Math.max(20, t.length));
    return Math.min(1, Number((0.85 + positionBonus + lengthBonus).toFixed(4)));
  }

  const terms = extractCjkSearchTerms(q);
  if (terms.length === 0) return 0;

  let hitCount = 0;
  let bigramTotal = 0;
  let bigramHits = 0;
  let tokenTotal = 0;
  let tokenHits = 0;

  for (const term of terms) {
    const isBigram = term.length === 2 && /[\u4e00-\u9fff]{2}/.test(term);
    const matched = t.includes(term);
    if (matched) hitCount += 1;
    if (isBigram) {
      bigramTotal += 1;
      if (matched) bigramHits += 1;
    } else {
      tokenTotal += 1;
      if (matched) tokenHits += 1;
    }
  }

  if (hitCount === 0) return 0;

  const tokenRatio = tokenTotal > 0 ? tokenHits / tokenTotal : 0;
  const bigramRatio = bigramTotal > 0 ? bigramHits / bigramTotal : 0;

  let rawScore = 0;
  if (tokenTotal > 0 && bigramTotal > 0) {
    rawScore = tokenRatio * 0.45 + bigramRatio * 0.35;
  } else if (tokenTotal > 0) {
    rawScore = tokenRatio * 0.75;
  } else {
    rawScore = bigramRatio * 0.72;
  }

  // Keep partial/fallback matches strictly below exact substring matches (0.85+).
  return Math.min(0.82, Math.max(0, Number(rawScore.toFixed(4))));
}

function readQuantifierEnd(pattern: string, start: number): number {
  const ch = pattern[start];
  if (ch === '+' || ch === '*') {
    return pattern[start + 1] === '?' ? start + 2 : start + 1;
  }
  if (ch === '{') {
    const closeIdx = pattern.indexOf('}', start + 1);
    if (closeIdx === -1) return -1;
    const body = pattern.slice(start + 1, closeIdx);
    if (!/^\d+(?:,\d*)?$/.test(body)) return -1;
    // Treat {0,1} or {1} as non-repeating; anything with max > 1 or unbounded is repeating.
    if (body === '1' || body === '0,1') return -1;
    return pattern[closeIdx + 1] === '?' ? closeIdx + 2 : closeIdx + 1;
  }
  return -1;
}

/**
 * Rejects regex patterns that risk catastrophic backtracking (e.g. `(.+)+`, `(a*)*`, `(a{2,})+`).
 */
function hasNestedQuantifier(pattern: string): boolean {
  const stack: Array<{ hasQuantifier: boolean }> = [];
  let inCharClass = false;

  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (inCharClass) {
      if (ch === ']') inCharClass = false;
      continue;
    }
    if (ch === '[') {
      inCharClass = true;
      continue;
    }
    if (ch === '(') {
      stack.push({ hasQuantifier: false });
      continue;
    }
    if (ch === ')') {
      const closed = stack.pop();
      if (!closed) continue;
      const quantEnd = readQuantifierEnd(pattern, i + 1);
      if (quantEnd !== -1) {
        if (closed.hasQuantifier) return true;
        if (stack.length > 0) stack[stack.length - 1]!.hasQuantifier = true;
        i = quantEnd - 1;
      } else if (closed.hasQuantifier && stack.length > 0) {
        stack[stack.length - 1]!.hasQuantifier = true;
      }
      continue;
    }
    const quantEnd = readQuantifierEnd(pattern, i);
    if (quantEnd !== -1) {
      if (stack.length > 0) stack[stack.length - 1]!.hasQuantifier = true;
      i = quantEnd - 1;
    }
  }
  return false;
}

function compileSafeRegex(pattern: string): RegExp {
  if (pattern.length > MAX_REGEX_PATTERN_LENGTH) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `正则表达式长度不能超过 ${MAX_REGEX_PATTERN_LENGTH} 个字符`,
      { operation: 'context.grep', field: 'query' },
    );
  }
  if (hasNestedQuantifier(pattern)) {
    throw new DomainError(
      'VALIDATION_ERROR',
      '正则表达式包含潜在 ReDoS 风险的嵌套量词，请改用更简洁的表达式或字面量检索',
      { operation: 'context.grep', field: 'query' },
    );
  }
  try {
    return new RegExp(pattern, 'gi');
  } catch (err) {
    throw new DomainError('VALIDATION_ERROR', '正则表达式语法无效', {
      operation: 'context.grep',
      field: 'query',
      cause: err,
    });
  }
}

function buildSnippet(line: string, matchStart: number, matchLen: number, radius: number): string {
  const start = Math.max(0, matchStart - radius);
  const end = Math.min(line.length, matchStart + Math.max(1, matchLen) + radius);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < line.length ? '…' : '';
  return `${prefix}${line.slice(start, end).trim()}${suffix}`;
}

function grepWithRegex<T extends GrepTextBlockInput>(
  blocks: readonly T[],
  regex: RegExp,
  snippetRadius: number,
): GrepTextBlockMatch[] {
  const results: GrepTextBlockMatch[] = [];
  for (const block of blocks) {
    let matchCount = 0;
    const snippets: GrepSnippet[] = [];

    regex.lastIndex = 0;
    const titleMatch = regex.exec(block.title);
    if (titleMatch) {
      matchCount += 1;
      snippets.push({
        line: 0,
        text: buildSnippet(block.title, titleMatch.index, titleMatch[0].length, snippetRadius),
      });
    }

    const lines = block.text.replace(/\r\n/g, '\n').split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i]!;
      regex.lastIndex = 0;
      let hit = regex.exec(lineText);
      let lineFirstHit: RegExpExecArray | null = null;
      while (hit) {
        if (!lineFirstHit) lineFirstHit = hit;
        matchCount += 1;
        // Prevent infinite loops on zero-width matches such as `^` or `a*`.
        if (hit[0].length === 0) regex.lastIndex += 1;
        hit = regex.exec(lineText);
      }
      if (lineFirstHit && snippets.length < MAX_GREP_SNIPPETS_PER_BLOCK) {
        snippets.push({
          line: i + 1,
          text: buildSnippet(lineText, lineFirstHit.index, lineFirstHit[0].length, snippetRadius),
        });
      }
    }

    if (matchCount > 0) {
      results.push({
        id: block.id,
        scope: block.scope,
        title: block.title,
        matchCount,
        matchMode: 'regex',
        snippets,
      });
    }
  }
  return results;
}

function grepWithLiteral<T extends GrepTextBlockInput>(
  blocks: readonly T[],
  needleLower: string,
  snippetRadius: number,
): GrepTextBlockMatch[] {
  const results: GrepTextBlockMatch[] = [];
  for (const block of blocks) {
    let matchCount = 0;
    const snippets: GrepSnippet[] = [];

    const titleIdx = block.title.toLowerCase().indexOf(needleLower);
    if (titleIdx !== -1) {
      matchCount += 1;
      snippets.push({
        line: 0,
        text: buildSnippet(block.title, titleIdx, needleLower.length, snippetRadius),
      });
    }

    const lines = block.text.replace(/\r\n/g, '\n').split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i]!;
      const lower = lineText.toLowerCase();
      let pos = lower.indexOf(needleLower);
      if (pos === -1) continue;

      const firstPos = pos;
      while (pos !== -1) {
        matchCount += 1;
        pos = lower.indexOf(needleLower, pos + needleLower.length);
      }
      if (snippets.length < MAX_GREP_SNIPPETS_PER_BLOCK) {
        snippets.push({
          line: i + 1,
          text: buildSnippet(lineText, firstPos, needleLower.length, snippetRadius),
        });
      }
    }

    if (matchCount > 0) {
      results.push({
        id: block.id,
        scope: block.scope,
        title: block.title,
        matchCount,
        matchMode: 'exact',
        snippets,
      });
    }
  }
  return results;
}

function grepWithCjkFallback<T extends GrepTextBlockInput>(
  blocks: readonly T[],
  query: string,
  snippetRadius: number,
): Array<GrepTextBlockMatch & { distinctTerms: number }> {
  const rawTerms = extractCjkSearchTerms(query);
  // Prefer compact 2-grams and ASCII word tokens so phrasing variations match reliably.
  const terms = rawTerms.filter((t) => t.length <= 2 || /^[a-z0-9._-]+$/.test(t));
  const activeTerms = terms.length > 0 ? terms : rawTerms;
  if (activeTerms.length === 0) return [];

  const results: Array<GrepTextBlockMatch & { distinctTerms: number }> = [];
  for (const block of blocks) {
    const matchedTerms = new Set<string>();
    let matchCount = 0;
    const snippets: GrepSnippet[] = [];

    const titleLower = block.title.toLowerCase();
    for (const term of activeTerms) {
      const idx = titleLower.indexOf(term);
      if (idx !== -1) {
        matchedTerms.add(term);
        matchCount += 1;
        if (snippets.length === 0) {
          snippets.push({
            line: 0,
            text: buildSnippet(block.title, idx, term.length, snippetRadius),
          });
        }
      }
    }

    const lines = block.text.replace(/\r\n/g, '\n').split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i]!;
      const lower = lineText.toLowerCase();
      let firstHitPos = -1;
      let firstHitLen = 0;
      for (const term of activeTerms) {
        const idx = lower.indexOf(term);
        if (idx === -1) continue;
        matchedTerms.add(term);
        matchCount += 1;
        if (firstHitPos === -1) {
          firstHitPos = idx;
          firstHitLen = term.length;
        }
      }
      if (firstHitPos !== -1 && snippets.length < MAX_GREP_SNIPPETS_PER_BLOCK) {
        snippets.push({
          line: i + 1,
          text: buildSnippet(lineText, firstHitPos, firstHitLen, snippetRadius),
        });
      }
    }

    if (matchCount > 0) {
      results.push({
        id: block.id,
        scope: block.scope,
        title: block.title,
        matchCount,
        matchMode: 'fuzzy_2gram',
        snippets,
        distinctTerms: matchedTerms.size,
      });
    }
  }
  return results;
}

/**
 * Searches text blocks with literal substring grep (default), safe ReDoS-guarded regex,
 * or graceful Chinese 2-gram fallback when literal grep returns zero hits.
 */
export function grepTextBlocks<T extends GrepTextBlockInput>(
  blocks: readonly T[],
  opts: GrepTextOptions,
): GrepTextBlockMatch[] {
  const query = opts.query.trim();
  if (!query || blocks.length === 0) return [];

  const maxMatches = clampInt(opts.maxMatches ?? DEFAULT_GREP_MAX_MATCHES, 1, 50);
  const snippetRadius = clampInt(opts.snippetRadius ?? DEFAULT_GREP_SNIPPET_RADIUS, 20, 400);

  if (opts.regex) {
    const safeRegex = compileSafeRegex(query);
    return grepWithRegex(blocks, safeRegex, snippetRadius)
      .sort((a, b) => b.matchCount - a.matchCount)
      .slice(0, maxMatches);
  }

  const exactMatches = grepWithLiteral(blocks, query.toLowerCase(), snippetRadius);
  if (exactMatches.length > 0) {
    return exactMatches.sort((a, b) => b.matchCount - a.matchCount).slice(0, maxMatches);
  }

  return grepWithCjkFallback(blocks, query, snippetRadius)
    .sort((a, b) => {
      if (b.distinctTerms !== a.distinctTerms) return b.distinctTerms - a.distinctTerms;
      return b.matchCount - a.matchCount;
    })
    .slice(0, maxMatches)
    .map(({ distinctTerms: _unused, ...match }) => match);
}

const CHANNEL_AFFINITY: ReadonlyArray<{ pattern: RegExp; boosts: Record<string, number> }> = [
  {
    pattern: /xiaohongshu|小红书|xhs/i,
    boosts: {
      'content.xiaohongshu_note': 6,
      'content.social_card_design': 4,
      'content.humanize_polish': 2,
      'content.compliance_self_check': 2,
      'visual.multi_ratio_adapt': 1.5,
    },
  },
  {
    pattern: /zhihu|知乎/i,
    boosts: {
      'content.zhihu_answer': 6,
      'content.humanize_polish': 2,
      'content.compliance_self_check': 2,
      'visual.cover_composition': 1.5,
    },
  },
  {
    pattern: /wechat|公众号|微信/i,
    boosts: {
      'content.wechat_article': 6,
      'content.humanize_polish': 2,
      'content.compliance_self_check': 2,
      'visual.cover_composition': 1.5,
    },
  },
  {
    pattern: /jike|即刻|twitter|\bx\b|社群|short_post|thread/i,
    boosts: {
      'content.short_post': 6,
      'content.humanize_polish': 2,
      'content.compliance_self_check': 2,
    },
  },
  {
    pattern: /douyin|抖音|shipinhao|视频号|bilibili|b站|youtube/i,
    boosts: {
      'content.short_video_script': 6,
      'content.video_production': 5,
      'visual.multi_ratio_adapt': 2,
      'content.compliance_self_check': 2,
    },
  },
  {
    pattern: /landing|落地页|\bweb\b/i,
    boosts: {
      'content.landing_page_copy': 6,
      'content.compliance_self_check': 2,
    },
  },
];

const QUERY_INTENT_AFFINITY: ReadonlyArray<{ pattern: RegExp; boosts: Record<string, number> }> = [
  { pattern: /小红书|种草/i, boosts: { 'content.xiaohongshu_note': 6 } },
  {
    pattern: /卡片|轮播|封面图|图文|海报|排版|card|carousel/i,
    boosts: { 'content.social_card_design': 5, 'visual.cover_composition': 1.5 },
  },
  {
    pattern: /视频|口播|分镜|成片|配音|剪辑|mp4|video/i,
    boosts: { 'content.short_video_script': 4, 'content.video_production': 4 },
  },
  { pattern: /知乎|答疑|评测/i, boosts: { 'content.zhihu_answer': 6 } },
  { pattern: /公众号|长文/i, boosts: { 'content.wechat_article': 6 } },
  { pattern: /即刻|朋友圈|短帖|thread|推特/i, boosts: { 'content.short_post': 6 } },
  { pattern: /落地页|landing|首屏|cta/i, boosts: { 'content.landing_page_copy': 6 } },
  {
    pattern: /去\s?ai|润色|口语|自然|人味|humaniz/i,
    boosts: { 'content.humanize_polish': 5 },
  },
  {
    pattern: /合规|违禁|禁区|审核|红线|绝对化|compliance/i,
    boosts: { 'content.compliance_self_check': 5 },
  },
  {
    pattern: /比例|尺寸|适配|faststart|3:4|16:9|9:16|4:3/i,
    boosts: { 'visual.multi_ratio_adapt': 5 },
  },
  {
    pattern: /生图|构图|提示词|主视觉|prompt/i,
    boosts: { 'visual.cover_composition': 5 },
  },
  { pattern: /品牌|系列感|配色|视觉规范|一致/i, boosts: { 'visual.brand_consistency': 4 } },
  { pattern: /定位|痛点|受众|jtbd/i, boosts: { 'positioning.jtbd_audience': 5 } },
  { pattern: /目标|战役|拆解|规划/i, boosts: { 'positioning.goal_breakdown': 5 } },
  { pattern: /证据|核查|卖点|依据/i, boosts: { 'positioning.evidence_check': 5 } },
  { pattern: /竞品|对比|差异/i, boosts: { 'positioning.competitor_diff': 5 } },
  { pattern: /节奏|排期|分发|外链|utm/i, boosts: { 'growth.channel_pacing': 5 } },
  { pattern: /止损|预算|放量/i, boosts: { 'growth.stoploss_budget': 5 } },
  { pattern: /漏斗|ab\s?实验|实验|转化/i, boosts: { 'growth.funnel_ab_test': 5 } },
  { pattern: /roi|复盘|同龄|周报|成本/i, boosts: { 'analytics.roi_cost_review': 5 } },
  { pattern: /异常|排查|骤降|归因/i, boosts: { 'analytics.anomaly_diagnosis': 5 } },
  { pattern: /经验|沉淀|打法|l4/i, boosts: { 'analytics.lesson_extraction': 5 } },
];

function addBoosts(scores: Map<string, number>, boosts: Record<string, number>): void {
  for (const [key, delta] of Object.entries(boosts)) {
    scores.set(key, (scores.get(key) ?? 0) + delta);
  }
}

function buildAffinityScores(ctx: SkillRoutingContext): Map<string, number> {
  const boosts = new Map<string, number>();
  const channel = ctx.channel ?? '';
  const format = ctx.contentFormat ?? '';

  if (channel) {
    for (const rule of CHANNEL_AFFINITY) {
      if (rule.pattern.test(channel)) addBoosts(boosts, rule.boosts);
    }
  }

  if (ctx.mediaMode === 'graphic') {
    addBoosts(boosts, {
      'content.social_card_design': 5,
      'visual.cover_composition': 2.5,
      'visual.multi_ratio_adapt': 1.5,
      'content.video_production': -3,
      'content.short_video_script': -2,
    });
  } else if (ctx.mediaMode === 'video') {
    addBoosts(boosts, {
      'content.short_video_script': 5,
      'content.video_production': 5,
      'visual.multi_ratio_adapt': 1.5,
      'content.social_card_design': -2,
    });
  }

  if (format) {
    if (/card|卡片|图文|carousel|轮播|poster|海报/i.test(format)) {
      addBoosts(boosts, { 'content.social_card_design': 4, 'visual.cover_composition': 1.5 });
    }
    if (/video|视频|口播|short_video|mp4/i.test(format)) {
      addBoosts(boosts, { 'content.short_video_script': 4, 'content.video_production': 4 });
    }
    if (/landing|落地页/i.test(format)) addBoosts(boosts, { 'content.landing_page_copy': 4 });
    if (/article|长文/i.test(format)) addBoosts(boosts, { 'content.wechat_article': 3 });
    if (/thread|短帖/i.test(format)) addBoosts(boosts, { 'content.short_post': 3 });
  }

  if (ctx.query) {
    for (const rule of QUERY_INTENT_AFFINITY) {
      if (rule.pattern.test(ctx.query)) addBoosts(boosts, rule.boosts);
    }
  }

  return boosts;
}

function formatIndexDescription(description: string): string {
  const compact = description.replace(/\s+/g, ' ').trim();
  if (compact.length <= INDEX_DESCRIPTION_MAX_CHARS) return compact;
  return `${compact.slice(0, INDEX_DESCRIPTION_MAX_CHARS - 1).trimEnd()}…`;
}

/**
 * Progressively discloses skills: injects only the Top `maxFullSkills` (default 3) plus any
 * explicitly pinned skills in full, and compacts all remaining skills into 1-line index entries.
 */
export function selectOnDemandSkills<T extends SelectableSkill>(
  skills: readonly T[],
  ctx: SkillRoutingContext,
): SkillSelectionResult<T> {
  if (skills.length === 0) {
    return { fullSkills: [], indexOnlySkills: [] };
  }

  const maxFullSkills = clampInt(ctx.maxFullSkills ?? DEFAULT_MAX_FULL_SKILLS, 1, skills.length);
  const pinnedSet = new Set(ctx.pinnedSkillKeys ?? []);
  const affinityScores = buildAffinityScores(ctx);
  const queryLower = ctx.query.trim().toLowerCase();

  const ranked = skills.map((skill, index) => {
    let score = affinityScores.get(skill.skillKey) ?? 0;
    if (skill.roleKey && skill.roleKey === ctx.roleKey) score += 0.5;
    if (queryLower) {
      if (
        queryLower.includes(skill.skillKey.toLowerCase()) ||
        (skill.name.length >= 2 && queryLower.includes(skill.name.toLowerCase()))
      ) {
        score += 10;
      }
      score += scoreTextRelevance(ctx.query, `${skill.name} ${skill.description}`) * 4;
    }
    return { skill, score, index, pinned: pinnedSet.has(skill.skillKey) };
  });

  const pinnedEntries = ranked
    .filter((entry) => entry.pinned)
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));

  const unpinnedEntries = ranked
    .filter((entry) => !entry.pinned)
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));

  const fullSkills: T[] = pinnedEntries.map((entry) => entry.skill);
  const remainingSlots = Math.max(0, maxFullSkills - fullSkills.length);
  const pickedUnpinned = unpinnedEntries.slice(0, remainingSlots);
  for (const entry of pickedUnpinned) {
    fullSkills.push(entry.skill);
  }

  const indexOnlySkills: SkillIndexEntry[] = unpinnedEntries
    .slice(remainingSlots)
    .map(({ skill }) => ({
      skillKey: skill.skillKey,
      name: skill.name,
      description: formatIndexDescription(skill.description),
    }));

  return { fullSkills, indexOnlySkills };
}

/**
 * Allocates proportional character budgets by weight, iteratively redistributing unused slack
 * from short/empty sections to overflowing sections (respecting per-section `maxChars`), and
 * compresses still-overflowing sections using `summarizeStructuredText`.
 */
export function allocateContextBudget(
  sections: ReadonlyArray<BudgetSectionInput>,
  totalBudgetChars = DEFAULT_TOTAL_BUDGET_CHARS,
): AllocatedContextBudget {
  const budgetChars = Math.max(
    0,
    Number.isFinite(totalBudgetChars) ? Math.floor(totalBudgetChars) : DEFAULT_TOTAL_BUDGET_CHARS,
  );
  const resultSections: Record<string, BudgetSectionResult> = {};
  const truncatedKeys: string[] = [];

  if (sections.length === 0) {
    return { totalChars: 0, budgetChars, truncatedKeys, sections: resultSections };
  }

  const demandMap = new Map<string, number>();
  const allocMap = new Map<string, number>();
  for (const section of sections) {
    const cap =
      typeof section.maxChars === 'number' && Number.isFinite(section.maxChars)
        ? Math.max(0, Math.floor(section.maxChars))
        : section.content.length;
    demandMap.set(section.key, Math.min(section.content.length, cap));
    allocMap.set(section.key, 0);
  }

  let remainingBudget = budgetChars;
  let active = sections.filter((s) => (demandMap.get(s.key) ?? 0) > 0);

  // Reserve a modest floor for required sections so tight budgets do not starve critical context.
  for (const section of active) {
    if (!section.required || remainingBudget <= 0) continue;
    const demand = demandMap.get(section.key) ?? 0;
    const floor = Math.min(demand, Math.max(120, Math.floor(budgetChars * 0.05)), remainingBudget);
    allocMap.set(section.key, floor);
    remainingBudget -= floor;
  }

  active = active.filter((s) => (allocMap.get(s.key) ?? 0) < (demandMap.get(s.key) ?? 0));

  // Iteratively lock sections that fit within their proportional share so freed slack
  // flows back into `remainingBudget` and is redistributed by weight across all overflowing items.
  for (let pass = 0; pass < sections.length + 1 && remainingBudget > 0 && active.length > 0; pass += 1) {
    const positiveWeightSum = active.reduce((sum, s) => sum + (s.weight > 0 ? s.weight : 0), 0);
    const useUniformWeight = positiveWeightSum <= 0;
    const weightTotal = useUniformWeight ? active.length : positiveWeightSum;

    let freedAny = false;
    const nextActive: BudgetSectionInput[] = [];
    const plannedShares = active.map((section) => {
      const weight = useUniformWeight ? 1 : section.weight > 0 ? section.weight : 0;
      return Math.floor((remainingBudget * weight) / weightTotal);
    });

    for (let i = 0; i < active.length; i += 1) {
      const section = active[i]!;
      const current = allocMap.get(section.key) ?? 0;
      const demand = demandMap.get(section.key) ?? 0;
      const need = demand - current;
      if (plannedShares[i]! >= need) {
        allocMap.set(section.key, demand);
        remainingBudget = Math.max(0, remainingBudget - need);
        freedAny = true;
      } else {
        nextActive.push(section);
      }
    }

    if (!freedAny) {
      let distributed = 0;
      for (let i = 0; i < active.length; i += 1) {
        const section = active[i]!;
        const grant = plannedShares[i]!;
        if (grant <= 0) continue;
        allocMap.set(section.key, (allocMap.get(section.key) ?? 0) + grant);
        distributed += grant;
      }
      remainingBudget = Math.max(0, remainingBudget - distributed);
      break;
    }

    active = nextActive;
  }

  // Distribute any tiny integer-division remainder by descending weight without exceeding demand.
  if (remainingBudget > 0 && active.length > 0) {
    const byWeight = [...active].sort((a, b) => b.weight - a.weight);
    while (remainingBudget > 0) {
      let progressed = false;
      for (const section of byWeight) {
        if (remainingBudget <= 0) break;
        const current = allocMap.get(section.key) ?? 0;
        const demand = demandMap.get(section.key) ?? 0;
        if (current >= demand) continue;
        allocMap.set(section.key, current + 1);
        remainingBudget -= 1;
        progressed = true;
      }
      if (!progressed) break;
    }
  }

  let totalChars = 0;
  for (const section of sections) {
    const originalLen = section.content.length;
    const allocated = allocMap.get(section.key) ?? 0;
    if (originalLen <= allocated) {
      resultSections[section.key] = {
        text: section.content,
        totalChars: originalLen,
        truncated: false,
      };
      totalChars += originalLen;
      continue;
    }

    truncatedKeys.push(section.key);
    if (allocated <= 0) {
      resultSections[section.key] = { text: '', totalChars: originalLen, truncated: true };
      continue;
    }
    const digested = summarizeStructuredText(section.content, allocated);
    resultSections[section.key] = {
      text: digested.digest,
      totalChars: originalLen,
      truncated: true,
    };
    totalChars += digested.digest.length;
  }

  return { totalChars, budgetChars, truncatedKeys, sections: resultSections };
}
