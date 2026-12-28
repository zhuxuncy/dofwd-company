import { Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';

const ROW_WIDTHS = ['72%', '56%', '84%', '64%', '48%', '78%'] as const;

export function PageLoadingScreen({
  label = '正在加载…',
  subtitle,
  fullscreen = false,
}: {
  label?: string;
  subtitle?: string;
  fullscreen?: boolean;
}) {
  return (
    <div
      className={`app-page-loader ${fullscreen ? 'is-fullscreen' : ''}`}
      role="status"
      aria-live="polite"
    >
      <div className="app-loader-orb" aria-hidden="true">
        <Loader2 size={20} className="app-spin" />
      </div>
      <div className="app-loader-label">{label}</div>
      {subtitle && <div className="app-loader-sub">{subtitle}</div>}
    </div>
  );
}

export function InlineLoader({
  label = '正在加载…',
  size = 14,
}: {
  label?: string;
  size?: number;
}) {
  return (
    <span className="app-inline-loader" role="status" aria-live="polite">
      <Loader2 size={size} className="app-spin" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function TableSkeleton({
  rows = 5,
  cols = 5,
  compact = false,
  label = '正在加载数据…',
}: {
  rows?: number;
  cols?: number;
  compact?: boolean;
  label?: string;
}) {
  const safeRows = Math.max(1, Math.min(12, rows));
  const safeCols = Math.max(2, Math.min(10, cols));

  const body = (
    <div className="app-skel-table" role="status" aria-live="polite" aria-label={label}>
      <div
        className="app-skel-table-head"
        style={{ gridTemplateColumns: `repeat(${safeCols}, minmax(0, 1fr))` }}
      >
        {Array.from({ length: safeCols }).map((_, ci) => (
          <span
            key={`h-${ci}`}
            className="app-skel-line ui-shimmer"
            style={{ width: ci === 0 ? '60%' : '48%', height: 10 }}
          />
        ))}
      </div>
      {Array.from({ length: safeRows }).map((_, ri) => (
        <div
          key={`r-${ri}`}
          className="app-skel-table-row"
          style={{ gridTemplateColumns: `repeat(${safeCols}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: safeCols }).map((_, ci) => (
            <span
              key={`c-${ri}-${ci}`}
              className="app-skel-line ui-shimmer"
              style={{
                width:
                  ci === 0
                    ? ROW_WIDTHS[ri % ROW_WIDTHS.length]
                    : ROW_WIDTHS[(ri + ci + 2) % ROW_WIDTHS.length],
              }}
            />
          ))}
        </div>
      ))}
    </div>
  );

  return compact ? body : <div className="ui-card" style={{ padding: '8px 14px' }}>{body}</div>;
}

/**
 * Wraps an already-loaded table so subsequent page/filter fetches display a subtle
 * top progress bar and dim the table smoothly without flashing blank or shifting height.
 */
export function RefreshingTableFrame({
  loading,
  children,
  className = '',
}: {
  loading: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`app-refresh-frame ${className}`}>
      {loading && <div className="app-refresh-bar" aria-hidden="true" />}
      <div className={`app-refresh-content ${loading ? 'is-loading' : ''}`} aria-busy={loading}>
        {children}
      </div>
    </div>
  );
}

export function CardGridSkeleton({
  count = 3,
  columns = 2,
  label = '正在加载内容…',
}: {
  count?: number;
  columns?: 1 | 2 | 3;
  label?: string;
}) {
  const safeCount = Math.max(1, Math.min(9, count));
  return (
    <div
      className={`app-skel-grid cols-${columns}`}
      role="status"
      aria-live="polite"
      aria-label={label}
    >
      {Array.from({ length: safeCount }).map((_, idx) => (
        <div key={idx} className="app-skel-card">
          <div className="app-skel-card-head">
            <span
              className="app-skel-line ui-shimmer"
              style={{ width: idx % 2 === 0 ? '54%' : '62%', height: 14 }}
            />
            <span className="app-skel-pill ui-shimmer" />
          </div>
          <span className="app-skel-line ui-shimmer" style={{ width: '92%' }} />
          <span className="app-skel-line ui-shimmer" style={{ width: idx % 2 === 0 ? '70%' : '80%' }} />
          <div className="app-skel-card-foot">
            <span className="app-skel-line ui-shimmer" style={{ width: '28%', height: 10 }} />
            <span className="app-skel-line ui-shimmer" style={{ width: '20%', height: 10 }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function DashboardSkeleton({
  kpis = 4,
  showChart = true,
  rows = 5,
  label = '正在汇总数据…',
}: {
  kpis?: number;
  showChart?: boolean;
  rows?: number;
  label?: string;
}) {
  return (
    <div className="stack-lg" role="status" aria-live="polite" aria-label={label}>
      <div
        className="app-skel-kpi-row"
        style={{ gridTemplateColumns: `repeat(auto-fit, minmax(150px, 1fr))` }}
      >
        {Array.from({ length: kpis }).map((_, idx) => (
          <div key={idx} className="app-skel-card" style={{ gap: 10, padding: '14px 16px' }}>
            <span className="app-skel-line ui-shimmer" style={{ width: '44%', height: 11 }} />
            <span className="app-skel-line ui-shimmer" style={{ width: '58%', height: 22 }} />
          </div>
        ))}
      </div>
      {showChart && <div className="app-skel-chart ui-shimmer" />}
      <TableSkeleton rows={rows} cols={5} label={label} />
    </div>
  );
}
