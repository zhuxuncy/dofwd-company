import type { MemoryTier } from '@dofwd-company/contracts';

const DAY_MS = 24 * 60 * 60 * 1000;

function splitQueryClauses(query: string): string[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  const clauses = new Set<string>();
  for (const part of normalized.split(/[\s,，。；;、：:!?！？"'()（）【】[\]]+/)) {
    if (part.length >= 2) clauses.add(part);
  }
  return [...clauses];
}

function extractCjkBigrams(term: string): string[] {
  const grams = new Set<string>();
  const cjkRuns = term.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i += 1) {
      grams.add(run.slice(i, i + 2));
    }
  }
  return [...grams];
}

/**
 * Extracts Chinese 2-grams alongside whitespace/punctuation-delimited tokens so short Chinese
 * phrases match reliably without requiring an external tokenizer or vector DB.
 */
export function extractSearchTokens(query: string): string[] {
  const tokens = new Set<string>();
  for (const clause of splitQueryClauses(query)) {
    tokens.add(clause);
    for (const gram of extractCjkBigrams(clause)) {
      tokens.add(gram);
    }
  }
  return [...tokens];
}

/**
 * Exponential 30-day half-life decay clamped to [0.15, 1.0] so evergreen rules stay reachable
 * while fresh lessons outrank stale ones.
 */
export function computeDecayMultiplier(
  referenceMs: number,
  nowMs: number,
  halfLifeDays = 30,
): number {
  const ageDays = Math.max(0, (nowMs - referenceMs) / DAY_MS);
  const raw = 0.5 ** (ageDays / halfLifeDays);
  return Math.max(0.15, Math.min(1.0, raw));
}

export interface RankableMemoryItem {
  id: string;
  tier: MemoryTier;
  title: string;
  text: string;
  scope?: string;
  updatedAtMs: number;
  lastAccessedAtMs?: number | null;
}

export function rankMemoriesWithDecay<T extends RankableMemoryItem>(
  items: readonly T[],
  query: string,
  nowMs: number,
  options: { maxChars: number; limit?: number },
): { items: T[]; truncated: boolean } {
  const clauses = splitQueryClauses(query);
  const rawLower = query.trim().toLowerCase();
  const limit = options.limit ?? items.length;

  const scored: Array<{ item: T; score: number }> = [];
  for (const item of items) {
    const titleLower = item.title.toLowerCase();
    const textLower = item.text.toLowerCase();
    const scopeLower = (item.scope ?? '').toLowerCase();

    let matchScore = 1;
    if (clauses.length > 0) {
      let hits = 0;
      let matchedClauses = 0;

      if (clauses.length > 1 && rawLower) {
        if (titleLower.includes(rawLower)) hits += 4;
        if (textLower.includes(rawLower)) hits += 2;
      }

      // Score per independent query clause so overlapping Chinese 2-grams of one term
      // cannot drown out a memory matching more distinct terms.
      for (const clause of clauses) {
        let clauseHit = 0;
        if (titleLower.includes(clause)) clauseHit += 4;
        if (textLower.includes(clause)) clauseHit += 2;
        if (scopeLower.includes(clause)) clauseHit += 1;

        if (clauseHit === 0) {
          const grams = extractCjkBigrams(clause);
          if (grams.length > 0) {
            let titleGramHits = 0;
            let textGramHits = 0;
            let scopeGramHits = 0;
            for (const gram of grams) {
              if (titleLower.includes(gram)) titleGramHits += 1;
              if (textLower.includes(gram)) textGramHits += 1;
              if (scopeLower.includes(gram)) scopeGramHits += 1;
            }
            clauseHit += Math.min(2.5, (titleGramHits / grams.length) * 2.5);
            clauseHit += Math.min(1.5, (textGramHits / grams.length) * 1.5);
            clauseHit += Math.min(0.75, (scopeGramHits / grams.length) * 0.75);
          }
        }

        if (clauseHit > 0) {
          matchedClauses += 1;
          hits += clauseHit;
        }
      }

      if (hits === 0) continue;
      const coverageBoost = 1 + (matchedClauses - 1) * 0.6;
      matchScore = hits * coverageBoost;
    }

    const coreBoost = item.tier === 'core' ? 1.35 : 1.0;
    const decay = computeDecayMultiplier(item.lastAccessedAtMs ?? item.updatedAtMs, nowMs);
    scored.push({ item, score: matchScore * coreBoost * decay });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.item.updatedAtMs - a.item.updatedAtMs;
  });

  const out: T[] = [];
  let usedChars = 0;
  let truncated = false;
  for (const entry of scored) {
    if (out.length >= limit) {
      truncated = true;
      break;
    }
    const cost = entry.item.title.length + entry.item.text.length;
    if (out.length > 0 && usedChars + cost > options.maxChars) {
      truncated = true;
      break;
    }
    out.push(entry.item);
    usedChars += cost;
  }

  return { items: out, truncated };
}

export interface CoreMemoryQuotaRow {
  id: string;
  chars: number;
  lastAccessedAtMs: number | null;
  updatedAtMs: number;
  createdAtMs: number;
}

/**
 * Selects least-recently-used active Core rows to demote to Archive so adding `incomingChars`
 * respects both maxCoreMemories and maxCoreTotalChars without ever deleting user data.
 */
export function selectCoreDemotions(
  activeCoreRows: readonly CoreMemoryQuotaRow[],
  incomingChars: number,
  limits: { maxCoreMemories: number; maxCoreTotalChars: number },
): string[] {
  const ordered = [...activeCoreRows].sort((a, b) => {
    const aRef = a.lastAccessedAtMs ?? a.updatedAtMs;
    const bRef = b.lastAccessedAtMs ?? b.updatedAtMs;
    if (aRef !== bRef) return aRef - bRef;
    return a.createdAtMs - b.createdAtMs;
  });

  let count = ordered.length + 1;
  let totalChars = ordered.reduce((sum, r) => sum + r.chars, 0) + incomingChars;
  const demoteIds: string[] = [];

  for (const row of ordered) {
    if (count <= limits.maxCoreMemories && totalChars <= limits.maxCoreTotalChars) {
      break;
    }
    demoteIds.push(row.id);
    count -= 1;
    totalChars -= row.chars;
  }

  return demoteIds;
}
