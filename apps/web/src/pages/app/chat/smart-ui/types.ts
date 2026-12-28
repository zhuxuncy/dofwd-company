export type SmartUiTone = 'positive' | 'warn' | 'danger' | 'neutral';
export type SmartUiBadgeTone = 'active' | 'warn' | 'danger' | 'muted';
export type SmartUiTrustTone = 'verified' | 'pending' | 'example' | 'risk';

export type SmartUiAction =
  | { kind: 'prompt'; label: string; prompt: string; tone?: 'primary' | 'default' }
  | { kind: 'navigate'; label: string; href: string; tone?: 'primary' | 'default' }
  | {
      kind: 'open_workbench';
      label: string;
      tab?: 'deliverable' | 'video' | 'file';
      tone?: 'primary' | 'default';
    }
  | { kind: 'open_html_preview'; label: string; title: string; html: string };

export interface SmartUiKpiBlock {
  type: 'kpi';
  title?: string;
  items: Array<{ label: string; value: string; note?: string; tone?: SmartUiTone }>;
}

export interface SmartUiTrendBlock {
  type: 'trend';
  title?: string;
  dates: string[];
  series: Array<{
    key: string;
    label: string;
    color?: string;
    unit?: string;
    values: number[];
  }>;
}

export interface SmartUiBarBlock {
  type: 'bar';
  title?: string;
  unit?: string;
  items: Array<{ label: string; value: number; hint?: string; color?: string }>;
}

export interface SmartUiFunnelBlock {
  type: 'funnel';
  title?: string;
  steps: Array<{ label: string; value: number; rateLabel?: string; color?: string }>;
}

export interface SmartUiShareBlock {
  type: 'share';
  title?: string;
  segments: Array<{ label: string; value: number; hint?: string; color?: string }>;
}

export interface SmartUiRankingItem {
  rank?: number;
  title: string;
  platform?: string;
  meta?: string;
  url?: string | null;
  coverUrl?: string | null;
  stats: Array<{ label: string; value: string }>;
}

export interface SmartUiRankingBlock {
  type: 'ranking';
  title?: string;
  subtitle?: string;
  defaultVisible?: number;
  items: SmartUiRankingItem[];
}

export interface SmartUiPreviewCardBlock {
  type: 'preview_card';
  title: string;
  platform?: string;
  statusLabel?: string;
  statusTone?: SmartUiBadgeTone;
  coverUrl?: string | null;
  summary?: string;
  tags?: string[];
  checks?: Array<{ label: string; tone: 'active' | 'warn' | 'danger' }>;
  actions?: SmartUiAction[];
}

export interface SmartUiCompareBlock {
  type: 'compare';
  title?: string;
  leftLabel?: string;
  rightLabel?: string;
  rows: Array<{
    label: string;
    before: string;
    after: string;
    badge?: string;
    badgeTone?: SmartUiTrustTone;
  }>;
}

export interface SmartUiProgressListBlock {
  type: 'progress_list';
  title?: string;
  items: Array<{
    label: string;
    valueText: string;
    percent: number;
    tone?: 'active' | 'warn' | 'danger';
    hint?: string;
  }>;
}

export interface SmartUiAlertListBlock {
  type: 'alert_list';
  title?: string;
  items: Array<{
    label: string;
    detail?: string;
    badge?: string;
    tone?: SmartUiBadgeTone;
    action?: SmartUiAction;
  }>;
}

export interface SmartUiActionsBlock {
  type: 'actions';
  title?: string;
  items: SmartUiAction[];
}

export type SmartUiBlock =
  | SmartUiKpiBlock
  | SmartUiTrendBlock
  | SmartUiBarBlock
  | SmartUiFunnelBlock
  | SmartUiShareBlock
  | SmartUiRankingBlock
  | SmartUiPreviewCardBlock
  | SmartUiCompareBlock
  | SmartUiProgressListBlock
  | SmartUiAlertListBlock
  | SmartUiActionsBlock;

export interface ToolSmartUiBundle {
  id: string;
  badge: string;
  title: string;
  subtitle?: string;
  compact?: boolean;
  primaryBlocks: SmartUiBlock[];
  detailBlocks: SmartUiBlock[];
  actions: SmartUiAction[];
}

/**
 * Only allows internal `/app/...` SPA routes (strictly rejects `//`, absolute URLs,
 * `javascript:`, and ASCII control characters).
 */
export function isSafeInternalAppHref(raw: string): boolean {
  const value = raw.trim();
  if (!value.startsWith('/app/')) return false;
  if (value.startsWith('//')) return false;
  if (/[\s<>\u0000-\u001f]/.test(value)) return false;
  return true;
}

/**
 * Only allows `http://` and `https://` links for external content references.
 */
export function isSafeExternalHttpHref(raw: string): boolean {
  const value = raw.trim();
  if (!value) return false;
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Allows internal `/api/...` media paths or safe `http(s)://` image URLs.
 */
export function isSafeImageMediaUrl(raw: string): boolean {
  const value = raw.trim();
  if (!value) return false;
  if (/^\/api\/[^\s<>\u0000-\u001f]+$/.test(value) && !value.startsWith('//')) {
    return true;
  }
  return isSafeExternalHttpHref(value);
}
