import {
  Activity,
  ChevronDown,
  ChevronRight,
  DollarSign,
  KeyRound,
  Pencil,
  Power,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import type {
  ModelConnectionRecord,
  ModelPricing,
  ModelPricingCurrency,
  ModelProviderRecord,
  ModelReasoningMode,
  VendorPresetRecord,
} from '../../api/client';
import { AppSelect } from '../AppSelect';
import { ProviderLogo, regionLabel, vendorName } from './ProviderLogo';

const REASONING_MODE_OPTIONS: Array<{ value: ModelReasoningMode; label: string }> = [
  { value: 'auto', label: '自动识别' },
  { value: 'none', label: '不开启推理' },
  { value: 'toggle', label: '开关控制' },
  { value: 'levels', label: '多档位推理' },
  { value: 'always', label: '始终开启推理' },
];

const PURPOSE_LABEL: Record<string, string> = {
  chat: '文本',
  image: '生图',
  video: '视频',
  audio: '语音',
};

function formatPriceLabel(pricing: ModelPricing | null): string {
  if (!pricing) return '默认参考价';
  const symbol = pricing.currency === 'CNY' ? '¥' : '$';
  return `${pricing.currency} 入 ${symbol}${pricing.inputPerMillion} / 出 ${symbol}${pricing.outputPerMillion} / 1M`;
}

function ChildPricingEditor({
  initial,
  saving,
  onSave,
  onCancel,
}: {
  initial: ModelPricing | null;
  saving: boolean;
  onSave: (pricing: ModelPricing | null) => Promise<void>;
  onCancel: () => void;
}) {
  const [currency, setCurrency] = useState<ModelPricingCurrency>(initial?.currency ?? 'CNY');
  const [inputPrice, setInputPrice] = useState(initial ? String(initial.inputPerMillion) : '');
  const [outputPrice, setOutputPrice] = useState(initial ? String(initial.outputPerMillion) : '');

  async function submit() {
    const inp = Number(inputPrice);
    const out = Number(outputPrice);
    if (!Number.isFinite(inp) || inp < 0 || !Number.isFinite(out) || out < 0) return;
    await onSave({
      currency,
      inputPerMillion: inp,
      outputPerMillion: out,
      source: 'custom',
    });
  }

  return (
    <div className="models-pricing-editor" style={{ marginTop: 4 }}>
      <div className="models-pricing-grid">
        <label className="ui-label">
          币种
          <AppSelect
            value={currency}
            onChange={(v) => setCurrency(v as ModelPricingCurrency)}
            options={[
              { value: 'CNY', label: 'CNY (¥)' },
              { value: 'USD', label: 'USD ($)' },
            ]}
          />
        </label>
        <label className="ui-label">
          输入 / 1M Token
          <input
            className="ui-input"
            type="number"
            min="0"
            step="0.01"
            value={inputPrice}
            onChange={(e) => setInputPrice(e.target.value)}
          />
        </label>
        <label className="ui-label">
          输出 / 1M Token
          <input
            className="ui-input"
            type="number"
            min="0"
            step="0.01"
            value={outputPrice}
            onChange={(e) => setOutputPrice(e.target.value)}
          />
        </label>
      </div>
      <div className="row" style={{ gap: 8, justifyContent: 'flex-end', marginTop: 8 }}>
        {initial && (
          <button
            type="button"
            className="ui-btn ui-btn-ghost ui-btn-sm"
            disabled={saving}
            onClick={() => void onSave(null)}
          >
            恢复默认价
          </button>
        )}
        <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className="ui-btn ui-btn-primary ui-btn-sm"
          disabled={saving || inputPrice.trim() === '' || outputPrice.trim() === ''}
          onClick={() => void submit()}
        >
          {saving ? '保存中…' : '保存单价'}
        </button>
      </div>
    </div>
  );
}

export function ConnectionList({
  connections,
  models,
  vendors,
  readOnly = false,
  testingId,
  syncingId,
  onTest,
  onSyncModels,
  onEdit,
  onToggle,
  onDelete,
  onUpdateModelPricing,
  onUpdateModelReasoning,
}: {
  connections: ModelConnectionRecord[];
  models: ModelProviderRecord[];
  vendors: VendorPresetRecord[];
  readOnly?: boolean;
  testingId?: string | null;
  syncingId?: string | null;
  onTest?: (conn: ModelConnectionRecord) => void;
  onSyncModels?: (conn: ModelConnectionRecord) => void;
  onEdit?: (conn: ModelConnectionRecord) => void;
  onToggle?: (conn: ModelConnectionRecord) => void;
  onDelete?: (conn: ModelConnectionRecord) => void;
  onUpdateModelPricing?: (model: ModelProviderRecord, pricing: ModelPricing | null) => Promise<void>;
  onUpdateModelReasoning?: (model: ModelProviderRecord, mode: ModelReasoningMode) => Promise<void>;
}) {
  const [expandedConnIds, setExpandedConnIds] = useState<Record<string, boolean>>({});
  const [editingPriceId, setEditingPriceId] = useState<string | null>(null);
  const [savingPrice, setSavingPrice] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  return (
    <div className="model-conn-grid">
      {connections.map((conn) => {
        const childModels = models.filter((m) => m.connectionId === conn.id);
        const isExpanded = Boolean(expandedConnIds[conn.id]);
        const site = regionLabel(conn.vendor, conn.region);
        const discoveredCount = conn.discoveredModelsJson?.length ?? 0;

        return (
          <article key={conn.id} className="model-conn-card" data-disabled={conn.enabled ? undefined : 'true'}>
            <div className="model-conn-head">
              <div className="model-conn-identity">
                <ProviderLogo vendor={conn.vendor} />
                <div style={{ minWidth: 0, flex: '1 1 auto' }}>
                  <h3 className="model-conn-title" title={conn.name}>
                    {conn.name}
                  </h3>
                  <div className="model-conn-meta">
                    <span>{vendorName(vendors, conn.vendor)}</span>
                    {site && <span>· {site}</span>}
                    {!readOnly && conn.keyHint && (
                      <span className="row-nowrap" style={{ gap: 3 }}>
                        <KeyRound size={11} />
                        <span className="mono">{conn.keyHint}</span>
                      </span>
                    )}
                    {!readOnly && !conn.hasApiKey && conn.vendor !== 'synthetic_mock' && (
                      <span style={{ color: 'var(--status-warn)' }}>未设密钥</span>
                    )}
                  </div>
                </div>
              </div>
              <span className={`ui-badge ${conn.enabled ? 'badge-active' : 'badge-muted'}`}>
                {conn.enabled ? '已启用' : '已停用'}
              </span>
            </div>

            <div className="model-conn-status-row">
              <span>已发现 {discoveredCount} 个模型</span>
              {childModels.length > 0 && <span>· 已选用 {childModels.length} 个</span>}
              {conn.lastTestOk === true && (
                <span style={{ color: 'var(--status-success, #0f7b6b)' }}>· 最近测试通过</span>
              )}
              {conn.lastTestOk === false && (
                <span style={{ color: 'var(--status-danger)' }} title={conn.lastTestMessage ?? undefined}>
                  · 最近测试未通过
                </span>
              )}
            </div>

            {childModels.length > 0 && (
              <div className="stack" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="model-conn-drawer-toggle"
                  aria-expanded={isExpanded}
                  onClick={() =>
                    setExpandedConnIds((prev) => ({ ...prev, [conn.id]: !isExpanded }))
                  }
                >
                  <span>已选用模型与单价（{childModels.length}）</span>
                  {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>

                {isExpanded && (
                  <div className="model-conn-child-list">
                    {childModels.map((m) => (
                      <div key={m.id} className="model-conn-child-row">
                        <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                          <div className="row-nowrap" style={{ gap: 6, minWidth: 0 }}>
                            <span className="ui-badge badge-muted">{PURPOSE_LABEL[m.purposeScope] ?? m.purposeScope}</span>
                            <code className="mono" style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {m.defaultModel}
                            </code>
                          </div>
                          {!readOnly && onUpdateModelPricing && m.purposeScope !== 'video' && (
                            <button
                              type="button"
                              className="ui-btn ui-btn-ghost ui-btn-sm"
                              onClick={() => setEditingPriceId(editingPriceId === m.id ? null : m.id)}
                            >
                              <DollarSign size={12} /> {formatPriceLabel(m.pricingJson)}
                            </button>
                          )}
                          {(readOnly || !onUpdateModelPricing || m.purposeScope === 'video') && (
                            <span className="muted" style={{ fontSize: 11.5 }}>
                              {m.purposeScope === 'video' ? '按秒计费' : formatPriceLabel(m.pricingJson)}
                            </span>
                          )}
                        </div>

                        {!readOnly && m.purposeScope === 'chat' && onUpdateModelReasoning && (
                          <div className="row" style={{ alignItems: 'center', gap: 8 }}>
                            <span className="muted" style={{ fontSize: 11.5, flex: 'none' }}>推理模式</span>
                            <div style={{ width: 150, maxWidth: '100%' }}>
                              <AppSelect
                                value={m.reasoningMode}
                                onChange={(v) => void onUpdateModelReasoning(m, v as ModelReasoningMode)}
                                options={REASONING_MODE_OPTIONS}
                              />
                            </div>
                          </div>
                        )}

                        {!readOnly && editingPriceId === m.id && onUpdateModelPricing && (
                          <ChildPricingEditor
                            initial={m.pricingJson}
                            saving={savingPrice}
                            onCancel={() => setEditingPriceId(null)}
                            onSave={async (pricing) => {
                              setSavingPrice(true);
                              try {
                                await onUpdateModelPricing(m, pricing);
                                setEditingPriceId(null);
                              } finally {
                                setSavingPrice(false);
                              }
                            }}
                          />
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {!readOnly && confirmDeleteId === conn.id ? (
              <div
                className="model-conn-actions"
                style={{
                  flexDirection: 'column',
                  alignItems: 'stretch',
                  gap: 8,
                  padding: 10,
                  borderRadius: 10,
                  border: '1px solid color-mix(in srgb, var(--status-danger) 35%, transparent)',
                  background: 'color-mix(in srgb, var(--status-danger) 6%, transparent)',
                }}
              >
                <span style={{ fontSize: 12, color: 'var(--status-danger)', lineHeight: 1.5 }}>
                  删除后将清除加密 API Key 并从列表移除（历史消费账单会保留）。
                </span>
                <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="ui-btn ui-btn-ghost ui-btn-sm"
                    onClick={() => setConfirmDeleteId(null)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm"
                    style={{
                      background: 'var(--status-danger)',
                      color: '#fff',
                      borderColor: 'var(--status-danger)',
                    }}
                    onClick={() => {
                      setConfirmDeleteId(null);
                      onDelete?.(conn);
                    }}
                  >
                    确认删除
                  </button>
                </div>
              </div>
            ) : !readOnly && (
              <div className="model-conn-actions">
                <button
                  type="button"
                  className="ui-btn ui-btn-ghost ui-btn-sm"
                  disabled={testingId === conn.id}
                  onClick={() => onTest?.(conn)}
                >
                  <Activity size={13} /> {testingId === conn.id ? '测试中…' : '测试连接'}
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-ghost ui-btn-sm"
                  disabled={syncingId === conn.id}
                  onClick={() => onSyncModels?.(conn)}
                >
                  <RefreshCw size={13} /> {syncingId === conn.id ? '刷新中…' : '刷新模型'}
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-ghost ui-btn-sm"
                  onClick={() => onEdit?.(conn)}
                >
                  <Pencil size={13} /> 编辑
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-ghost ui-btn-sm"
                  onClick={() => onToggle?.(conn)}
                >
                  <Power size={13} /> {conn.enabled ? '停用' : '启用'}
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-ghost ui-btn-sm"
                  style={{ color: 'var(--status-danger)' }}
                  onClick={() => setConfirmDeleteId(conn.id)}
                >
                  <Trash2 size={13} /> 删除
                </button>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
