import { FlaskConical, Server } from 'lucide-react';
import anthropic from '../../assets/providers/anthropic.svg';
import deepseek from '../../assets/providers/deepseek.svg';
import gemini from '../../assets/providers/gemini.svg';
import kimi from '../../assets/providers/kimi.svg';
import minimax from '../../assets/providers/minimax.svg';
import openai from '../../assets/providers/openai.svg';
import qwen from '../../assets/providers/qwen.svg';
import type { ModelRegion, ModelVendor, VendorPresetRecord } from '../../api/client';

const LOGOS: Partial<Record<ModelVendor, string>> = {
  deepseek,
  qwen,
  openai,
  kimi,
  minimax,
  anthropic,
  gemini,
};

export const VENDOR_LABELS: Record<ModelVendor, string> = {
  deepseek: 'DeepSeek',
  qwen: 'Qwen 通义千问',
  openai: 'OpenAI',
  kimi: 'Kimi 月之暗面',
  minimax: 'MiniMax',
  anthropic: 'Anthropic Claude',
  gemini: 'Google Gemini',
  custom: '自定义兼容端点',
  synthetic_mock: '合成模拟 (零费用)',
};

export function regionLabel(vendor: ModelVendor, region: ModelRegion): string {
  if (region === 'intl') return '国际站';
  if (region === 'cn') return vendor === 'qwen' ? '北京站' : '中国站';
  return '';
}

export function vendorName(vendors: VendorPresetRecord[] | undefined, id: ModelVendor): string {
  return vendors?.find((v) => v.id === id)?.name ?? VENDOR_LABELS[id] ?? id;
}

export function ProviderLogo({
  vendor,
  compact = false,
}: {
  vendor: ModelVendor;
  compact?: boolean;
}) {
  const src = LOGOS[vendor];
  const imgSize = compact ? 14 : 18;
  return (
    <span className={`model-provider-logo-badge ${compact ? 'is-compact' : ''}`} aria-hidden="true">
      {src ? (
        <img className="model-provider-logo-img" src={src} alt="" width={imgSize} height={imgSize} />
      ) : vendor === 'synthetic_mock' ? (
        <FlaskConical size={imgSize} />
      ) : (
        <Server size={imgSize} />
      )}
    </span>
  );
}
