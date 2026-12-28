import { useId, useState } from 'react';

const CHART_COLORS = ['#5340a8', '#0d9488', '#2563eb', '#d97706', '#db2777', '#059669'];

export function formatCompactCnNumber(value: number): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  const abs = Math.abs(n);
  if (abs >= 100_000_000) return `${(n / 100_000_000).toFixed(1).replace(/\.0$/, '')}亿`;
  if (abs >= 10_000) return `${(n / 10_000).toFixed(1).replace(/\.0$/, '')}万`;
  return Math.round(n).toLocaleString('zh-CN');
}

export interface TrendSeriesDatum {
  key: string;
  label: string;
  color?: string;
  unit?: string;
  values: number[];
}

export interface BarChartDatum {
  label: string;
  value: number;
  hint?: string;
  color?: string;
}

export function HorizontalBarChart({
  title,
  items,
  unit = '',
  formatValue,
  emptyText = '暂无可视化数据',
}: {
  title?: string;
  items: BarChartDatum[];
  unit?: string;
  formatValue?: (v: number) => string;
  emptyText?: string;
}) {
  const maxVal = Math.max(0, ...items.map((i) => i.value));
  const fmt = (v: number) => (formatValue ? formatValue(v) : `${v.toLocaleString('zh-CN')}${unit ? ` ${unit}` : ''}`);

  return (
    <div className="mc-chart">
      {title && <div className="mc-title">{title}</div>}
      {items.length === 0 || maxVal === 0 ? (
        <div className="mc-empty">{emptyText}</div>
      ) : (
        <div className="mc-bar-list">
          {items.map((item, idx) => {
            const pct = maxVal > 0 ? Math.max(3, Math.round((item.value / maxVal) * 100)) : 0;
            const color = item.color ?? CHART_COLORS[idx % CHART_COLORS.length]!;
            return (
              <div key={`${item.label}-${idx}`} className="mc-bar-row">
                <div className="mc-bar-meta">
                  <span className="mc-bar-label" title={item.label}>
                    {item.label}
                  </span>
                  <span className="mc-bar-val">
                    {fmt(item.value)}
                    {item.hint && <span className="mc-funnel-rate">{item.hint}</span>}
                  </span>
                </div>
                <div className="mc-bar-track" role="img" aria-label={`${item.label}: ${fmt(item.value)}`}>
                  <div className="mc-bar-fill" style={{ width: `${pct}%`, background: color }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export interface FunnelStepDatum {
  label: string;
  value: number;
  rateLabel?: string;
  color?: string;
}

export function ConversionFunnelChart({
  title,
  steps,
}: {
  title?: string;
  steps: FunnelStepDatum[];
}) {
  const maxVal = Math.max(1, ...steps.map((s) => s.value));
  const hasAny = steps.some((s) => s.value > 0);

  return (
    <div className="mc-chart">
      {title && <div className="mc-title">{title}</div>}
      {!hasAny ? (
        <div className="mc-empty">暂无转化数据，发布并回填指标后自动生成漏斗</div>
      ) : (
        <div className="mc-funnel-list">
          {steps.map((step, idx) => {
            const pct = Math.max(step.value > 0 ? 5 : 0, Math.round((step.value / maxVal) * 100));
            const color = step.color ?? CHART_COLORS[idx % CHART_COLORS.length]!;
            return (
              <div key={step.label} className="mc-funnel-row">
                <span className="mc-funnel-label">{step.label}</span>
                <div className="mc-funnel-track">
                  <div className="mc-funnel-fill" style={{ width: `${pct}%`, background: color }} />
                </div>
                <span className="mc-funnel-stat">
                  {step.value.toLocaleString('zh-CN')}
                  {step.rateLabel && <span className="mc-funnel-rate">{step.rateLabel}</span>}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function StackedShareBar({
  title,
  segments,
}: {
  title?: string;
  segments: BarChartDatum[];
}) {
  const positive = segments.filter((s) => s.value > 0);
  const total = positive.reduce((sum, s) => sum + s.value, 0);

  return (
    <div className="mc-chart">
      {title && <div className="mc-title">{title}</div>}
      {total <= 0 ? (
        <div className="mc-empty">暂无占比数据</div>
      ) : (
        <>
          <div className="mc-share-track">
            {positive.map((seg, idx) => {
              const pct = Math.max(1, (seg.value / total) * 100);
              const color = seg.color ?? CHART_COLORS[idx % CHART_COLORS.length]!;
              return (
                <div
                  key={`${seg.label}-${idx}`}
                  title={`${seg.label}: ${Math.round((seg.value / total) * 100)}%`}
                  style={{ width: `${pct}%`, background: color, height: '100%' }}
                />
              );
            })}
          </div>
          <div className="mc-share-legend">
            {positive.map((seg, idx) => {
              const color = seg.color ?? CHART_COLORS[idx % CHART_COLORS.length]!;
              const pct = Math.round((seg.value / total) * 100);
              return (
                <span key={`${seg.label}-${idx}`} className="mc-share-item">
                  <span className="mc-share-dot" style={{ background: color }} />
                  <span>{seg.label}</span>
                  <strong className="mono">{pct}%</strong>
                </span>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Zero-dependency responsive SVG trend line/area chart with multi-series pills,
 * Chinese compact Y-axis ticks, X-axis thinning, and hover/focus crosshair tooltip.
 */
export function TrendLineChart({
  title,
  dates,
  series,
  defaultSeriesKey,
  emptyText = '暂无趋势数据',
}: {
  title?: string;
  dates: string[];
  series: TrendSeriesDatum[];
  defaultSeriesKey?: string;
  emptyText?: string;
}) {
  const gradId = `mc-trend-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const validSeries = series.filter((s) => s.values.length > 0);
  const [selectedKey, setSelectedKey] = useState<string>(
    defaultSeriesKey ?? validSeries[0]?.key ?? '',
  );
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const activeSeries =
    validSeries.find((s) => s.key === selectedKey) ?? validSeries[0] ?? null;

  const pointCount = activeSeries ? Math.min(dates.length, activeSeries.values.length) : 0;
  if (!activeSeries || pointCount === 0) {
    return (
      <div className="mc-chart">
        {title && <div className="mc-title">{title}</div>}
        <div className="mc-empty">{emptyText}</div>
      </div>
    );
  }

  const seriesIdx = validSeries.findIndex((s) => s.key === activeSeries.key);
  const strokeColor = activeSeries.color ?? CHART_COLORS[Math.max(0, seriesIdx) % CHART_COLORS.length]!;
  const values = activeSeries.values.slice(0, pointCount).map((v) => (Number.isFinite(v) && v >= 0 ? v : 0));
  const labels = dates.slice(0, pointCount);

  const rawMax = Math.max(0, ...values);
  const maxVal = rawMax > 0 ? rawMax : 1;
  const viewW = 560;
  const viewH = 186;
  const padL = 48;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const plotW = viewW - padL - padR;
  const plotH = viewH - padT - padB;

  const points = values.map((val, idx) => {
    const x = pointCount === 1 ? padL + plotW / 2 : padL + (idx / (pointCount - 1)) * plotW;
    const y = padT + plotH - (val / maxVal) * plotH;
    return { x, y, val, label: labels[idx] ?? '' };
  });

  const linePath = points
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');
  const areaPath =
    points.length > 1
      ? `${linePath} L ${points[points.length - 1]!.x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${points[0]!.x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
      : '';

  const tickStep = Math.max(1, Math.ceil(pointCount / 6));
  const yTicks = [0, 0.5, 1].map((ratio) => ({
    y: padT + plotH - ratio * plotH,
    label: formatCompactCnNumber(ratio * maxVal),
  }));

  const safeHover = hoverIdx !== null && hoverIdx >= 0 && hoverIdx < points.length ? hoverIdx : null;
  const activePoint = safeHover !== null ? points[safeHover]! : null;
  const unitSuffix = activeSeries.unit ? ` ${activeSeries.unit}` : '';
  const hitWidth = pointCount > 1 ? plotW / (pointCount - 1) : plotW;

  const shortDate = (raw: string) => {
    const m = raw.match(/^\d{4}-(\d{2}-\d{2})$/);
    return m ? m[1]! : raw.slice(0, 10);
  };

  return (
    <div className="mc-chart">
      <div className="mc-trend-head">
        <div className="mc-trend-title-wrap">
          {title && <div className="mc-title">{title}</div>}
          {activePoint ? (
            <span className="mc-trend-readout" aria-live="polite">
              <span>{activePoint.label}</span>
              <strong style={{ color: strokeColor }}>
                {activePoint.val.toLocaleString('zh-CN')}
                {unitSuffix}
              </strong>
            </span>
          ) : (
            <span className="mc-trend-readout muted">
              最新：{labels[labels.length - 1]} ·{' '}
              <strong>
                {values[values.length - 1]!.toLocaleString('zh-CN')}
                {unitSuffix}
              </strong>
            </span>
          )}
        </div>

        {validSeries.length > 1 && (
          <div className="mc-trend-pills" role="tablist" aria-label="切换趋势指标">
            {validSeries.map((s) => {
              const selected = s.key === activeSeries.key;
              return (
                <button
                  key={s.key}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={`mc-trend-pill ${selected ? 'is-active' : ''}`}
                  onClick={() => {
                    setSelectedKey(s.key);
                    setHoverIdx(null);
                  }}
                >
                  {s.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="mc-trend-svg-wrap" onMouseLeave={() => setHoverIdx(null)}>
        <svg
          viewBox={`0 0 ${viewW} ${viewH}`}
          className="mc-trend-svg"
          role="img"
          aria-label={`${title ?? activeSeries.label}趋势图`}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={strokeColor} stopOpacity="0.22" />
              <stop offset="100%" stopColor={strokeColor} stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {yTicks.map((t, idx) => (
            <g key={idx}>
              <line
                x1={padL}
                x2={viewW - padR}
                y1={t.y}
                y2={t.y}
                className="mc-trend-grid"
              />
              <text x={padL - 8} y={t.y + 4} textAnchor="end" className="mc-trend-axis">
                {rawMax === 0 && idx > 0 ? '' : t.label}
              </text>
            </g>
          ))}

          {areaPath && <path d={areaPath} fill={`url(#${gradId})`} />}
          {points.length > 1 && (
            <path
              d={linePath}
              fill="none"
              stroke={strokeColor}
              strokeWidth="2.2"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )}

          {activePoint && (
            <line
              x1={activePoint.x}
              x2={activePoint.x}
              y1={padT}
              y2={padT + plotH}
              className="mc-trend-crosshair"
            />
          )}

          {points.map((p, idx) => {
            const isHovered = safeHover === idx;
            const showDot = points.length <= 16 || isHovered || idx === points.length - 1;
            const showXLabel = idx === 0 || idx === points.length - 1 || idx % tickStep === 0;
            return (
              <g key={`${p.label}-${idx}`}>
                {showDot && (
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={isHovered ? 4.5 : points.length === 1 ? 5 : 2.6}
                    fill={strokeColor}
                    className="mc-trend-dot"
                  />
                )}
                {showXLabel && (
                  <text
                    x={p.x}
                    y={viewH - 8}
                    textAnchor={
                      idx === 0 && points.length > 1
                        ? 'start'
                        : idx === points.length - 1 && points.length > 1
                          ? 'end'
                          : 'middle'
                    }
                    className="mc-trend-axis"
                  >
                    {shortDate(p.label)}
                  </text>
                )}
                <rect
                  x={Math.max(padL, p.x - hitWidth / 2)}
                  y={padT}
                  width={Math.max(12, hitWidth)}
                  height={plotH + 10}
                  fill="transparent"
                  tabIndex={0}
                  aria-label={`${p.label} ${activeSeries.label} ${p.val}${unitSuffix}`}
                  onMouseEnter={() => setHoverIdx(idx)}
                  onFocus={() => setHoverIdx(idx)}
                />
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
