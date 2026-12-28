import type { CurrencyBudgetProgress, ModelPricingCurrency } from '../../api/client';

export const REQUEST_KIND_LABELS: Record<string, string> = {
  chat: '日常对话',
  reasoning: '深度推理',
  vision: '图片理解',
  image: '图片生成',
  video: '视频生成',
  audio: '语音处理',
};

export const SCOPE_LABELS: Record<string, string> = {
  platform: '平台模型',
  personal: '个人自带',
  enterprise: '企业专属',
};

export const PRICING_SOURCE_LABELS: Record<string, string> = {
  custom: '自定义单价',
  reference: '官方参考价',
  free_mock: '零费用模拟',
  unpriced: '未定价',
};

export const USAGE_RANGE_OPTIONS = [
  { key: '7d', label: '近 7 天' },
  { key: '30d', label: '近 30 天' },
  { key: 'month', label: '本月' },
  { key: 'all', label: '全部' },
] as const;

export function formatMicro(micro: number, currency: ModelPricingCurrency): string {
  const value = micro / 1_000_000;
  const symbol = currency === 'CNY' ? '¥' : '$';
  if (value === 0) return `${symbol}0.00`;
  if (Math.abs(value) < 0.01) return `${symbol}${value.toFixed(4)}`;
  return `${symbol}${value.toFixed(2)}`;
}

export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(tokens);
}

export function parseYuanToMicro(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 1_000_000);
}

export function microToInput(micro: number | null | undefined): string {
  if (micro === null || micro === undefined) return '';
  return String(Number((micro / 1_000_000).toFixed(4)));
}

export function downloadCsvFile(url: string, fallbackName: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = fallbackName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export function BudgetBar({
  label,
  progress,
}: {
  label: string;
  progress: CurrencyBudgetProgress;
}) {
  const pct = Math.min(100, Math.round(progress.ratio * 100));
  const tone =
    progress.state === 'exceeded'
      ? 'usage-bar-danger'
      : progress.state === 'warn'
        ? 'usage-bar-warn'
        : 'usage-bar-ok';
  const hasLimit = progress.capMicro !== null || progress.warnMicro !== null;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row" style={{ justifyContent: 'space-between', fontSize: 'var(--text-caption)' }}>
        <span className="secondary">{label}</span>
        <span className="mono">
          <strong>{formatMicro(progress.spentMicro, progress.currency)}</strong>
          {progress.capMicro !== null
            ? ` / 上限 ${formatMicro(progress.capMicro, progress.currency)}`
            : progress.warnMicro !== null
              ? ` / 预警 ${formatMicro(progress.warnMicro, progress.currency)}`
              : ' · 不限额'}
        </span>
      </div>
      {hasLimit && (
        <div className="usage-bar-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div className={`usage-bar-fill ${tone}`} style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}
