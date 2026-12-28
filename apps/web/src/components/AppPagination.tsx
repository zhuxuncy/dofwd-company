import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { AppSelect } from './AppSelect';
import { computePageRange, sliceClientPage } from './pagination-utils';

const DEFAULT_PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;

export function AppPagination({
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
  compact = false,
  disabled = false,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  pageSizeOptions?: readonly number[];
  compact?: boolean;
  disabled?: boolean;
}) {
  if (total <= 0) return null;

  const safePageSize = Math.max(1, Math.floor(pageSize));
  const totalPages = Math.max(1, Math.ceil(total / safePageSize));
  const safePage = Math.min(Math.max(1, Math.floor(page)), totalPages);
  const tokens = computePageRange(safePage, totalPages);

  return (
    <div
      className={`app-pagination ${compact ? 'is-compact' : ''}`}
      role="navigation"
      aria-label="分页导航"
    >
      <div className="app-pagination-info">
        <span>
          共 <strong>{total.toLocaleString('zh-CN')}</strong> 条
        </span>
        <span className="app-pagination-sep" aria-hidden="true">·</span>
        <span>
          第 {safePage} / {totalPages} 页
        </span>
      </div>

      <div className="app-pagination-controls">
        {onPageSizeChange && !compact && (
          <div className="app-pagination-size">
            <AppSelect
              size="sm"
              aria-label="每页显示条数"
              value={String(safePageSize)}
              disabled={disabled}
              onChange={(val) => {
                const nextSize = Number(val);
                if (Number.isFinite(nextSize) && nextSize > 0) {
                  onPageSizeChange(nextSize);
                }
              }}
              options={pageSizeOptions.map((n) => ({
                value: String(n),
                label: `${n} 条/页`,
              }))}
            />
          </div>
        )}

        <div className="app-pagination-pages">
          <button
            type="button"
            className="app-page-btn"
            disabled={disabled || safePage <= 1}
            aria-label="上一页"
            onClick={() => onPageChange(safePage - 1)}
          >
            <ChevronLeft size={14} />
          </button>

          {!compact &&
            tokens.map((tok, idx) =>
              tok === 'ellipsis' ? (
                <span key={`e-${idx}`} className="app-page-ellipsis" aria-hidden="true">
                  …
                </span>
              ) : (
                <button
                  key={tok}
                  type="button"
                  className={`app-page-btn ${tok === safePage ? 'is-active' : ''}`}
                  disabled={disabled}
                  aria-current={tok === safePage ? 'page' : undefined}
                  onClick={() => onPageChange(tok)}
                >
                  {tok}
                </button>
              ),
            )}

          <button
            type="button"
            className="app-page-btn"
            disabled={disabled || safePage >= totalPages}
            aria-label="下一页"
            onClick={() => onPageChange(safePage + 1)}
          >
            <ChevronRight size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Reusable client-side pagination hook that resets to page 1 whenever `resetKey` changes.
 */
export function useClientPagination<T>(
  items: readonly T[],
  options?: { initialPageSize?: number; resetKey?: string | number },
) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSizeState] = useState(options?.initialPageSize ?? 10);
  const resetKey = options?.resetKey;

  useEffect(() => {
    setPage(1);
  }, [resetKey]);

  const slice = useMemo(
    () => sliceClientPage(items, page, pageSize),
    [items, page, pageSize],
  );

  const setPageSize = (nextSize: number) => {
    setPageSizeState(nextSize);
    setPage(1);
  };

  return {
    pagedItems: slice.items,
    page: slice.page,
    pageSize: slice.pageSize,
    total: slice.total,
    totalPages: slice.totalPages,
    setPage,
    setPageSize,
  };
}
