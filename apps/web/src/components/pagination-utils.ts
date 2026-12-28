export type PageToken = number | 'ellipsis';

export interface ClientPageSlice<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

/**
 * Generates compact page number tokens with ellipses when `totalPages > 7`.
 * Always includes page 1, the last page, and `current ± 1`.
 */
export function computePageRange(currentPage: number, totalPages: number): PageToken[] {
  const safeTotal = Math.max(1, Math.floor(totalPages));
  const safeCurrent = Math.min(Math.max(1, Math.floor(currentPage)), safeTotal);
  if (safeTotal <= 7) {
    return Array.from({ length: safeTotal }, (_, idx) => idx + 1);
  }

  const pages = new Set<number>([1, safeTotal, safeCurrent]);
  for (let delta = -1; delta <= 1; delta += 1) {
    const candidate = safeCurrent + delta;
    if (candidate > 1 && candidate < safeTotal) pages.add(candidate);
  }
  if (safeCurrent <= 3) {
    pages.add(2);
    pages.add(3);
    pages.add(4);
  }
  if (safeCurrent >= safeTotal - 2) {
    pages.add(safeTotal - 1);
    pages.add(safeTotal - 2);
    pages.add(safeTotal - 3);
  }

  const sorted = [...pages].sort((a, b) => a - b);
  const tokens: PageToken[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const value = sorted[i]!;
    const prev = sorted[i - 1];
    if (prev !== undefined && value - prev > 1) {
      tokens.push('ellipsis');
    }
    tokens.push(value);
  }
  return tokens;
}

/**
 * Safely slices an in-memory array for client-side pagination, clamping out-of-range pages.
 */
export function sliceClientPage<T>(
  items: readonly T[],
  requestedPage: number,
  requestedPageSize: number,
): ClientPageSlice<T> {
  const total = items.length;
  const pageSize = Math.max(1, Math.floor(requestedPageSize || 10));
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, Math.floor(requestedPage || 1)), totalPages);
  const start = (page - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    page,
    pageSize,
    total,
    totalPages,
  };
}
