import { motion } from 'motion/react';
import { useId, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { ChevronRight, CircleCheck, Clock3, Eye, Newspaper, TriangleAlert } from 'lucide-react';
import { DetailDrawer } from '../components/DetailDrawer';
import { SPRING_SNAPPY } from '../lib/motion';
import '../styles/tokens.css';
import './system.css';

export const kinds = {
  decision: { name: '待决策', icon: DiamondCheck },
  issue: { name: '问题', icon: TriangleAlert },
  result: { name: '成果', icon: CircleCheck },
  review: { name: '待审阅', icon: Eye },
  brief: { name: '简报', icon: Newspaper },
} as const;
export type Kind = keyof typeof kinds;

export function Status({ kind, children }: { kind: Kind; children?: ReactNode }) {
  const Icon = kinds[kind].icon;
  return (
    <span className="df-status" data-kind={kind}>
      <Icon size={14} aria-hidden />
      {children ?? kinds[kind].name}
    </span>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'plain' | 'danger';
  size?: 'sm' | 'md';
};
/**
 * Maps directly onto platform-native Liquid Glass `.ui-btn` primitives so
 * buttons match size, pill radius, theme accent, and spring press physics
 * across the entire app.
 */
export function Button({
  variant = 'secondary',
  size = 'sm',
  className = '',
  ...props
}: ButtonProps) {
  const variantCls =
    variant === 'primary'
      ? 'ui-btn-primary'
      : variant === 'plain'
        ? 'ui-btn-ghost'
        : variant === 'danger'
          ? 'ui-btn-danger'
          : 'ui-btn-secondary';
  const sizeCls = size === 'sm' ? 'ui-btn-sm' : '';
  return (
    <button
      type="button"
      className={['ui-btn', sizeCls, variantCls, className].filter(Boolean).join(' ')}
      {...props}
    />
  );
}

export function Segments<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
}) {
  const groupId = useId();
  return (
    <div className="df-segments" role="group" aria-label={label}>
      {options.map(({ id, label: text }, i) => {
        const active = id === value;
        return (
          <button
            type="button"
            key={id}
            className={`df-segments-btn ${active ? 'is-active' : ''}`}
            aria-pressed={active}
            onKeyDown={(e) => {
              if (!['ArrowRight', 'ArrowLeft'].includes(e.key)) return;
              e.preventDefault();
              const offset = e.key === 'ArrowRight' ? 1 : -1;
              const next = (i + options.length + offset) % options.length;
              e.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
              onChange(options[next]!.id);
            }}
            onClick={() => onChange(id)}
          >
            {active && (
              <motion.span
                layoutId={`df-seg-pill-${groupId}`}
                className="df-segments-thumb"
                transition={SPRING_SNAPPY}
                aria-hidden
              />
            )}
            <span className="df-segments-label">{text}</span>
          </button>
        );
      })}
    </div>
  );
}

export interface Decision {
  id: string;
  revision: number;
  subject: string;
  question: string;
  reason: string;
  proposal: string;
  waiting: string;
  deadline: string;
}
export function DecisionCard({
  item,
  selector,
  children,
}: {
  item: Decision;
  selector?: ReactNode;
  children: ReactNode;
}) {
  const title = useId();
  return (
    <article className="df-panel df-decision" aria-labelledby={title}>
      <div className="df-row">
        <Status kind="decision">待决策 · V{item.revision}</Status>
        <span className="df-caption">
          <Clock3 size={13} aria-hidden />
          {item.deadline}
        </span>
      </div>
      {selector}
      <div>
        <div className="df-caption">{item.subject}</div>
        <h2 id={title}>{item.question}</h2>
      </div>
      <dl className="df-facts">
        {[
          ['决策原因', item.reason],
          ['建议方案', item.proposal],
          ['等待影响', item.waiting],
        ].map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <div className="df-row df-actions">{children}</div>
    </article>
  );
}

export function RecordRow({
  kind,
  title,
  description,
  value,
  onOpen,
}: {
  kind: Kind;
  title: string;
  description: string;
  value: string;
  onOpen: () => void;
}) {
  return (
    <button type="button" className="df-record" onClick={onOpen}>
      <span className="df-record-copy">
        <strong className="df-record-title">{title}</strong>
        <span className="df-caption">{description}</span>
      </span>
      <Status kind={kind}>{value}</Status>
      <ChevronRight size={15} className="df-record-chevron" aria-hidden />
    </button>
  );
}

export function Metric({
  title,
  actual,
  target,
  unit,
  source,
  comparison,
}: {
  title: string;
  actual: number | null;
  target: number | null;
  unit: string;
  source: string;
  comparison?: string;
}) {
  const valid =
    actual != null &&
    target != null &&
    Number.isFinite(actual) &&
    Number.isFinite(target) &&
    target > 0 &&
    actual >= 0;
  const percent = valid ? Math.round((100 * actual) / target) : null;
  return (
    <section className="df-panel-subtle df-metric">
      <div className="df-row">
        <strong className="df-metric-title">{title}</strong>
        <span className="df-metric-value">{percent === null ? '待核实' : `${percent}%`}</span>
      </div>
      {percent != null && (
        <progress aria-label={`${title}目标完成率`} max={100} value={Math.min(percent, 100)} />
      )}
      <div className="df-metric-detail">
        {valid
          ? `${actual.toLocaleString('zh-CN')} / ${target.toLocaleString('zh-CN')} ${unit}`
          : '数据或目标缺失，暂不计算'}
      </div>
      <div className="df-caption">
        {source}
        {valid && comparison ? ` · ${comparison}` : ''}
      </div>
    </section>
  );
}

export type ApprovalMode = 'wait' | 'auto';
/**
 * REQ-067 compliant custom radio card group (zero native <input> elements).
 * Starts unselected (mode === null) so governance rules never silently default approval rights.
 */
export function ApprovalChoice({
  mode,
  onChange,
}: {
  mode: ApprovalMode | null;
  onChange: (m: ApprovalMode) => void;
}) {
  const legendId = useId();
  const options: Array<{ id: ApprovalMode; title: string; hint: string }> = [
    {
      id: 'wait',
      title: '等待我批准',
      hint: '只暂停正式发布，内部准备继续。',
    },
    {
      id: 'auto',
      title: '不新增审批',
      hint: '按已有权限继续，其他强制审批仍然有效。',
    },
  ];
  return (
    <div className="df-choice" role="radiogroup" aria-labelledby={legendId}>
      <div id={legendId} className="df-choice-legend">
        会后需要等你批准吗？
      </div>
      {options.map((opt, idx) => {
        const selected = mode === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={selected}
            className="df-choice-option"
            data-selected={selected ? 'true' : 'false'}
            onClick={() => onChange(opt.id)}
            onKeyDown={(e) => {
              if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft'].includes(e.key)) return;
              e.preventDefault();
              const next = options[(idx + 1) % options.length]!;
              onChange(next.id);
              const groupEl = e.currentTarget.parentElement;
              const radios = groupEl?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
              radios?.[(idx + 1) % options.length]?.focus();
            }}
          >
            <span className="df-choice-dot" aria-hidden>
              {selected && (
                <motion.span
                  className="df-choice-dot-inner"
                  initial={{ scale: 0.4, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={SPRING_SNAPPY}
                />
              )}
            </span>
            <span className="df-choice-copy">
              <strong>{opt.title}</strong>
              <span className="df-caption">{opt.hint}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function Feedback({
  state,
  title,
  children,
}: {
  state: 'empty' | 'loading' | 'error' | 'stale' | 'locked';
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="df-feedback" data-state={state} role={state === 'error' ? 'alert' : 'status'}>
      <strong>{title}</strong>
      {children}
    </div>
  );
}

/**
 * Wraps platform-native `DetailDrawer` for spring slide-in/out animations,
 * frosted backdrop, Esc dismissal, and consistent chrome across the app.
 */
export function RecordSheet({
  open = true,
  title,
  subtitle,
  children,
  onClose,
}: {
  open?: boolean;
  title: string;
  subtitle?: string;
  children: ReactNode;
  onClose: () => void;
}) {
  return (
    <DetailDrawer open={open} title={title} subtitle={subtitle} onClose={onClose}>
      <div className="df-ui df-stack">{children}</div>
    </DetailDrawer>
  );
}

function DiamondCheck({ size }: { size: number }) {
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="4" y="4" width="16" height="16" rx="3" transform="rotate(45 12 12)" />
      <path d="M8 12l3 3 5-6" />
    </svg>
  );
}

export function Trend({
  title,
  series,
  unit,
  ceiling,
}: {
  title: string;
  series: readonly { label: string; value: number }[];
  unit: string;
  ceiling: number;
}) {
  if (
    !series.length ||
    !Number.isFinite(ceiling) ||
    ceiling <= 0 ||
    series.some((p) => !Number.isFinite(p.value) || p.value < 0 || p.value > ceiling)
  ) {
    return <Feedback state="empty" title="趋势数据待核实" />;
  }
  return (
    <figure className="df-trend">
      <figcaption>
        {title} · {unit}
      </figcaption>
      <ul>
        {series.map((p) => (
          <li key={p.label}>
            <span className="df-caption">{p.label}</span>
            <progress aria-label={`${p.label} ${unit}`} max={ceiling} value={p.value} />
            <strong>{p.value}</strong>
          </li>
        ))}
      </ul>
    </figure>
  );
}
