import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  PanelRightOpen,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useState } from 'react';
import {
  ConversionFunnelChart,
  HorizontalBarChart,
  StackedShareBar,
  TrendLineChart,
} from '../../../../components/charts/MiniCharts';
import {
  isSafeExternalHttpHref,
  type SmartUiAction,
  type SmartUiBlock,
  type SmartUiTrustTone,
  type ToolSmartUiBundle,
} from './types';

const TRUST_TONE_CLASS: Record<SmartUiTrustTone, string> = {
  verified: 'su-trust-verified',
  pending: 'su-trust-pending',
  example: 'su-trust-example',
  risk: 'su-trust-risk',
};

function ActionChip({
  action,
  onAction,
}: {
  action: SmartUiAction;
  onAction?: (action: SmartUiAction) => void;
}) {
  const Icon =
    action.kind === 'navigate'
      ? ExternalLink
      : action.kind === 'open_workbench'
        ? PanelRightOpen
        : action.kind === 'prompt'
          ? Sparkles
          : ArrowRight;

  const isPrimary = action.kind !== 'open_html_preview' && action.tone === 'primary';

  return (
    <button
      type="button"
      className={`su-action-btn ${isPrimary ? 'is-primary' : ''}`}
      onClick={() => onAction?.(action)}
    >
      <Icon size={12} />
      <span>{action.label}</span>
    </button>
  );
}

function RankingView({
  block,
}: {
  block: Extract<SmartUiBlock, { type: 'ranking' }>;
}) {
  const initialLimit = block.defaultVisible ?? 5;
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? block.items : block.items.slice(0, initialLimit);
  const hasMore = block.items.length > initialLimit;

  return (
    <div className="su-section">
      {(block.title || block.subtitle) && (
        <div className="su-section-head">
          {block.title && <div className="mc-title">{block.title}</div>}
          {block.subtitle && <span className="su-section-sub">{block.subtitle}</span>}
        </div>
      )}
      <div className="su-rank-list">
        {visible.map((item, idx) => (
          <div key={`${item.title}-${idx}`} className="su-rank-row">
            <span className={`su-rank-num ${idx < 3 ? 'is-top' : ''}`}>
              {item.rank ?? idx + 1}
            </span>
            {item.coverUrl && (
              <img src={item.coverUrl} alt="" className="su-rank-thumb" loading="lazy" />
            )}
            <div className="su-rank-body">
              <div className="su-rank-title-line">
                {item.url && isSafeExternalHttpHref(item.url) ? (
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="su-rank-title-link"
                    title={item.title}
                  >
                    {item.title} <ExternalLink size={11} />
                  </a>
                ) : (
                  <span className="su-rank-title" title={item.title}>
                    {item.title}
                  </span>
                )}
              </div>
              <div className="su-rank-meta">
                {item.platform && <span className="su-pill-muted">{item.platform}</span>}
                {item.meta && <span className="su-rank-date">{item.meta}</span>}
                <div className="su-rank-stats">
                  {item.stats.map((st, sIdx) => (
                    <span key={`${st.label}-${sIdx}`} className="su-rank-stat">
                      {st.label} <strong>{st.value}</strong>
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>
      {hasMore && (
        <button
          type="button"
          className="su-expand-link"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? (
            <>
              <ChevronUp size={13} /> 收起榜单
            </>
          ) : (
            <>
              <ChevronDown size={13} /> 展开全部 {block.items.length} 条
            </>
          )}
        </button>
      )}
    </div>
  );
}

export function SmartUiBlockView({
  block,
  onAction,
  embedded = false,
}: {
  block: SmartUiBlock;
  onAction?: (action: SmartUiAction) => void;
  embedded?: boolean;
}) {
  const wrap = (node: React.ReactNode) =>
    embedded ? <>{node}</> : <div className="md-smart-card">{node}</div>;

  switch (block.type) {
    case 'kpi':
      return wrap(
        <div className="su-section">
          {block.title && <div className="mc-title">{block.title}</div>}
          <div className="md-kpi-grid">
            {block.items.map((it, idx) => (
              <div
                key={`${it.label}-${idx}`}
                className={`md-kpi-cell ${it.tone ? `su-kpi-${it.tone}` : ''}`}
              >
                <span className="md-kpi-label">{it.label}</span>
                <strong className="md-kpi-value">{it.value}</strong>
                {it.note && <span className="md-kpi-note">{it.note}</span>}
              </div>
            ))}
          </div>
        </div>,
      );

    case 'trend':
      return wrap(
        <TrendLineChart
          title={block.title}
          dates={block.dates}
          series={block.series}
        />,
      );

    case 'bar':
      return wrap(
        <HorizontalBarChart
          title={block.title}
          unit={block.unit}
          items={block.items}
        />,
      );

    case 'funnel':
      return wrap(<ConversionFunnelChart title={block.title} steps={block.steps} />);

    case 'share':
      return wrap(<StackedShareBar title={block.title} segments={block.segments} />);

    case 'ranking':
      return wrap(<RankingView block={block} />);

    case 'preview_card':
      return wrap(
        <div className="su-preview-card">
          {block.coverUrl && (
            <img src={block.coverUrl} alt="" className="su-preview-cover" loading="lazy" />
          )}
          <div className="su-preview-body">
            <div className="su-preview-head">
              <strong className="su-preview-title">{block.title}</strong>
              <div className="su-preview-badges">
                {block.platform && <span className="su-pill-muted">{block.platform}</span>}
                {block.statusLabel && (
                  <span className={`ui-badge badge-${block.statusTone ?? 'muted'}`}>
                    {block.statusLabel}
                  </span>
                )}
              </div>
            </div>
            {block.summary && <p className="su-preview-summary">{block.summary}</p>}
            {block.tags && block.tags.length > 0 && (
              <div className="su-tag-row">
                {block.tags.map((tag, i) => (
                  <span key={`${tag}-${i}`} className="su-tag-chip">
                    #{tag}
                  </span>
                ))}
              </div>
            )}
            {block.checks && block.checks.length > 0 && (
              <div className="su-tag-row">
                {block.checks.map((ck, i) => (
                  <span key={`${ck.label}-${i}`} className={`ui-badge badge-${ck.tone}`}>
                    {ck.label}
                  </span>
                ))}
              </div>
            )}
            {block.actions && block.actions.length > 0 && onAction && (
              <div className="su-action-bar">
                {block.actions.map((act, i) => (
                  <ActionChip key={`${act.label}-${i}`} action={act} onAction={onAction} />
                ))}
              </div>
            )}
          </div>
        </div>,
      );

    case 'compare':
      return wrap(
        <div className="su-section">
          {block.title && <div className="mc-title">{block.title}</div>}
          <div className="su-compare-list">
            {block.rows.map((row, idx) => (
              <div key={`${row.label}-${idx}`} className="su-compare-row">
                <div className="su-compare-head">
                  <strong>{row.label}</strong>
                  {row.badge && (
                    <span
                      className={`su-trust-badge ${row.badgeTone ? TRUST_TONE_CLASS[row.badgeTone] : ''}`}
                    >
                      {row.badge}
                    </span>
                  )}
                </div>
                <div className="su-compare-cols">
                  <div className="su-compare-cell is-before">
                    <span className="su-compare-col-label">{block.leftLabel ?? '改前'}</span>
                    <div className="su-compare-val">{row.before}</div>
                  </div>
                  <div className="su-compare-cell is-after">
                    <span className="su-compare-col-label">{block.rightLabel ?? '改后'}</span>
                    <div className="su-compare-val">{row.after}</div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>,
      );

    case 'progress_list':
      return wrap(
        <div className="su-section">
          {block.title && <div className="mc-title">{block.title}</div>}
          <div className="su-progress-list">
            {block.items.map((item, idx) => (
              <div key={`${item.label}-${idx}`} className="su-progress-item">
                <div className="su-progress-meta">
                  <span className="su-progress-label">{item.label}</span>
                  <span className="su-progress-val">{item.valueText}</span>
                </div>
                <div className="su-progress-track">
                  <div
                    className={`su-progress-fill is-${item.tone ?? 'active'}`}
                    style={{ width: `${Math.max(2, Math.min(100, item.percent))}%` }}
                  />
                </div>
                {item.hint && <span className="su-progress-hint">{item.hint}</span>}
              </div>
            ))}
          </div>
        </div>,
      );

    case 'alert_list':
      return wrap(
        <div className="su-section">
          {block.title && <div className="mc-title">{block.title}</div>}
          <div className="su-alert-list">
            {block.items.map((item, idx) => (
              <div key={`${item.label}-${idx}`} className="su-alert-row">
                <div className="su-alert-copy">
                  <div className="su-alert-title-line">
                    {item.badge && (
                      <span className={`ui-badge badge-${item.tone ?? 'muted'}`}>
                        {item.badge}
                      </span>
                    )}
                    <span className="su-alert-label">{item.label}</span>
                  </div>
                  {item.detail && <div className="su-alert-detail">{item.detail}</div>}
                </div>
                {item.action && onAction && (
                  <ActionChip action={item.action} onAction={onAction} />
                )}
              </div>
            ))}
          </div>
        </div>,
      );

    case 'actions':
      return (
        <div className="su-action-bar-wrap">
          {block.title && <span className="su-action-title">{block.title}</span>}
          <div className="su-action-bar">
            {block.items.map((act, idx) => (
              <ActionChip key={`${act.label}-${idx}`} action={act} onAction={onAction} />
            ))}
          </div>
        </div>
      );
  }
}

/**
 * Renders a Track-1 authoritative tool bundle card directly above the assistant prose.
 * Primary KPIs/trends stay visible immediately while detailed rankings/funnels are collapsible.
 */
export function ToolSmartUiBundleCard({
  bundle,
  onAction,
}: {
  bundle: ToolSmartUiBundle;
  onAction?: (action: SmartUiAction) => void;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const hasBody = bundle.primaryBlocks.length > 0 || bundle.detailBlocks.length > 0;

  return (
    <section
      className={`su-bundle-card ${bundle.compact ? 'is-compact' : ''}`}
      aria-label={bundle.title}
    >
      <header className="su-bundle-head">
        <div className="su-bundle-title-wrap">
          <strong className="su-bundle-title">{bundle.title}</strong>
          <span className="su-auth-pill">
            <ShieldCheck size={11} /> {bundle.badge}
          </span>
          {bundle.subtitle && <span className="su-bundle-sub">{bundle.subtitle}</span>}
        </div>
        {bundle.detailBlocks.length > 0 && (
          <button
            type="button"
            className="su-inline-btn"
            onClick={() => setDetailsOpen((v) => !v)}
          >
            {detailsOpen ? (
              <>
                <ChevronUp size={12} /> 收起明细
              </>
            ) : (
              <>
                <ChevronDown size={12} /> 展开明细
              </>
            )}
          </button>
        )}
      </header>

      {hasBody && (
        <div className="su-bundle-body">
          {bundle.primaryBlocks.map((block, idx) => (
            <SmartUiBlockView
              key={`${bundle.id}-p-${idx}`}
              block={block}
              onAction={onAction}
              embedded
            />
          ))}
          {detailsOpen && bundle.detailBlocks.length > 0 && (
            <div className="su-bundle-details">
              {bundle.detailBlocks.map((block, idx) => (
                <SmartUiBlockView
                  key={`${bundle.id}-d-${idx}`}
                  block={block}
                  onAction={onAction}
                  embedded
                />
              ))}
            </div>
          )}
        </div>
      )}

      {bundle.actions.length > 0 && onAction && (
        <footer className="su-bundle-foot">
          <div className="su-action-bar">
            {bundle.actions.map((act, idx) => (
              <ActionChip key={`${act.label}-${idx}`} action={act} onAction={onAction} />
            ))}
          </div>
        </footer>
      )}
    </section>
  );
}
