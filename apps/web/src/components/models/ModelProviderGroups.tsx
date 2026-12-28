import { DollarSign, Lock, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type {
  ModelPricing,
  ModelPricingCurrency,
  ModelProviderRecord,
  ModelVendor,
  VendorPresetRecord,
} from '../../api/client';
import { AppSelect } from '../AppSelect';
import { ProviderLogo, regionLabel, vendorName } from './ProviderLogo';

function formatPriceLabel(pricing: ModelPricing | null): string {
  if (!pricing) return '未定价';
  const symbol = pricing.currency === 'CNY' ? '¥' : '$';
  return `${pricing.currency} 入 ${symbol}${pricing.inputPerMillion} / 出 ${symbol}${pricing.outputPerMillion}（每百万 Token）`;
}

function formatVideoRefPrice(vendor: ModelVendor, region: string): string {
  if (vendor === 'minimax') {
    return region === 'intl' ? '参考单价 · $0.28 / 6s · 768P' : '参考单价 · ¥2.00 / 6s · 768P';
  }
  if (vendor === 'qwen') {
    return region === 'intl' ? '参考单价 · 按秒计费（以百炼控制台为准）' : '参考单价 · 按秒计费（约 ¥0.3–¥1.0/秒）';
  }
  return '参考单价 · 按秒/按次计费';
}

function PricingEditor({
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
  const [cacheRead, setCacheRead] = useState(
    initial?.cacheReadPerMillion != null ? String(initial.cacheReadPerMillion) : '',
  );
  const [cacheWrite, setCacheWrite] = useState(
    initial?.cacheWritePerMillion != null ? String(initial.cacheWritePerMillion) : '',
  );

  async function handleSave() {
    const inp = Number(inputPrice);
    const out = Number(outputPrice);
    if (!Number.isFinite(inp) || inp < 0 || !Number.isFinite(out) || out < 0) return;
    await onSave({
      currency,
      inputPerMillion: inp,
      outputPerMillion: out,
      cacheReadPerMillion: cacheRead.trim() === '' ? null : Number(cacheRead),
      cacheWritePerMillion: cacheWrite.trim() === '' ? null : Number(cacheWrite),
      source: 'custom',
    });
  }

  return (
    <div className="models-pricing-editor">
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
            placeholder="0.00"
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
            placeholder="0.00"
            value={outputPrice}
            onChange={(e) => setOutputPrice(e.target.value)}
          />
        </label>
        <label className="ui-label">
          缓存读 / 1M
          <input
            className="ui-input"
            type="number"
            min="0"
            step="0.01"
            placeholder="可选"
            value={cacheRead}
            onChange={(e) => setCacheRead(e.target.value)}
          />
        </label>
        <label className="ui-label">
          缓存写 / 1M
          <input
            className="ui-input"
            type="number"
            min="0"
            step="0.01"
            placeholder="可选"
            value={cacheWrite}
            onChange={(e) => setCacheWrite(e.target.value)}
          />
        </label>
      </div>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <button
          type="button"
          className="ui-btn ui-btn-sm ui-btn-ghost"
          disabled={saving}
          onClick={() => void onSave(null)}
        >
          清除定价
        </button>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-primary"
            disabled={saving || inputPrice.trim() === '' || outputPrice.trim() === ''}
            onClick={() => void handleSave()}
          >
            {saving ? '保存中…' : '保存单价'}
          </button>
        </div>
      </div>
    </div>
  );
}

function quickDefaultLabel(item: ModelProviderRecord): string {
  if (item.purposeScope === 'audio') return '设为音频默认';
  if (item.purposeScope === 'video') return '设为视频默认';
  if (item.purposeScope === 'image') return '设为生图默认';
  return '设为对话默认';
}

export function ModelProviderGroups({
  mode,
  vendors,
  items,
  testingId,
  onAddForVendor,
  onEdit,
  onTest,
  onToggleEnabled,
  onSetDefault,
  onSavePricing,
  onDelete,
}: {
  mode: 'enterprise' | 'personal' | 'platform-readonly' | 'admin';
  vendors: VendorPresetRecord[];
  items: ModelProviderRecord[];
  testingId: string | null;
  onAddForVendor?: (vendor: ModelVendor) => void;
  onEdit?: (item: ModelProviderRecord) => void;
  onTest?: (item: ModelProviderRecord) => void;
  onToggleEnabled?: (item: ModelProviderRecord) => void;
  onSetDefault?: (item: ModelProviderRecord) => void;
  onSavePricing?: (item: ModelProviderRecord, pricing: ModelPricing | null) => Promise<void>;
  onDelete?: (item: ModelProviderRecord) => Promise<void>;
}) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [pricingId, setPricingId] = useState<string | null>(null);
  const [savingPricing, setSavingPricing] = useState(false);

  const readonly = mode === 'platform-readonly';

  const grouped = new Map<ModelVendor, ModelProviderRecord[]>();
  for (const item of items) {
    const list = grouped.get(item.vendor) ?? [];
    list.push(item);
    grouped.set(item.vendor, list);
  }

  return (
    <div className="models-groups">
      {[...grouped.entries()].map(([vendor, groupItems]) => (
        <section key={vendor} className="models-provider-group">
          <header className="models-provider-head">
            <div className="models-provider-title">
              <ProviderLogo vendor={vendor} />
              <h3>{vendorName(vendors, vendor)}</h3>
              <span className="models-provider-count">{groupItems.length}</span>
            </div>
            {!readonly && onAddForVendor && (
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost"
                onClick={() => onAddForVendor(vendor)}
              >
                <Plus size={13} /> 添加
              </button>
            )}
          </header>

          <ul className="models-list">
            {groupItems.map((item) => {
              const regionText = regionLabel(item.vendor, item.region);
              const isConfirming = confirmDeleteId === item.id;
              const isEditingPrice = pricingId === item.id;
              const isAudio = item.purposeScope === 'audio';
              const isVideo = item.purposeScope === 'video';
              const isImage = item.purposeScope === 'image';
              const isAdminDefault = isAudio
                ? item.isAudioDefault
                : isVideo
                  ? item.isVideoDefault
                  : isImage
                    ? item.isImageDefault
                    : item.isDefault;

              return (
                <li key={item.id} className="models-item">
                  <div className="models-item-row">
                    <div className="models-item-main">
                      <div className="models-row-heading">
                        <strong>{item.name}</strong>
                        {isImage && <span className="ui-badge badge-brand">图片生成</span>}
                        {isVideo && <span className="ui-badge badge-brand">视频生成</span>}
                        {isAudio && <span className="ui-badge badge-brand">音频/语音</span>}
                        {item.isDefault && (
                          <span className="ui-badge badge-active">
                            {mode === 'admin' || readonly ? '平台默认' : mode === 'enterprise' ? '公司默认' : '个人默认'}
                          </span>
                        )}
                        {item.isImageDefault && (
                          <span className="ui-badge badge-active">生图默认</span>
                        )}
                        {item.isVideoDefault && (
                          <span className="ui-badge badge-active">视频默认</span>
                        )}
                        {item.isAudioDefault && (
                          <span className="ui-badge badge-active">音频默认</span>
                        )}
                        {item.capabilities.reasoning && (
                          <span className="ui-badge badge-muted">深度推理</span>
                        )}
                        {item.capabilities.vision && (
                          <span className="ui-badge badge-muted">图片理解</span>
                        )}
                        <span className={`ui-badge ${item.enabled ? 'badge-active' : 'badge-muted'}`}>
                          {item.enabled ? '已启用' : '已停用'}
                        </span>
                      </div>

                      <div className="models-item-meta">
                        <span className="models-id-pill">{item.defaultModel}</span>
                        {regionText && <span>{regionText}</span>}
                        {!readonly && (
                          <span className="row-nowrap" style={{ gap: 4 }}>
                            <Lock size={12} />
                            {item.keyHint ? `密钥 ${item.keyHint}` : '无需 API Key'}
                          </span>
                        )}
                        {isVideo ? (
                          <span className="models-price-pill">{formatVideoRefPrice(item.vendor, item.region)}</span>
                        ) : (
                          (readonly || mode === 'admin') && (
                            <span
                              className="models-price-pill"
                              data-source={item.pricingJson?.source ?? undefined}
                            >
                              {formatPriceLabel(item.pricingJson)}
                            </span>
                          )
                        )}
                      </div>
                    </div>

                    <div className="models-actions">
                      {onSetDefault && mode !== 'admin' && (
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm"
                          disabled={!item.enabled}
                          onClick={() => onSetDefault(item)}
                        >
                          {quickDefaultLabel(item)}
                        </button>
                      )}
                      {!readonly && mode === 'admin' && onSetDefault && (
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-ghost"
                          disabled={!item.enabled || isAdminDefault}
                          onClick={() => onSetDefault(item)}
                        >
                          {isAudio
                            ? isAdminDefault
                              ? '当前音频默认'
                              : '设为音频默认'
                            : isVideo
                              ? isAdminDefault
                                ? '当前视频默认'
                                : '设为视频默认'
                              : isImage
                                ? isAdminDefault
                                  ? '当前生图默认'
                                  : '设为生图默认'
                                : isAdminDefault
                                  ? '当前平台默认'
                                  : '设为默认'}
                        </button>
                      )}
                      {onTest && (
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm"
                          disabled={testingId === item.id}
                          onClick={() => onTest(item)}
                        >
                          <Play size={13} />{' '}
                          {testingId === item.id
                            ? '测试中…'
                            : isAudio || isVideo || isImage
                              ? '验证目录'
                              : '测连通'}
                        </button>
                      )}
                      {mode === 'admin' && !isVideo && !isAudio && onSavePricing && (
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-ghost"
                          onClick={() => setPricingId(isEditingPrice ? null : item.id)}
                        >
                          <DollarSign size={13} /> 定价
                        </button>
                      )}
                      {!readonly && onEdit && (
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-ghost"
                          aria-label={`编辑 ${item.name}`}
                          onClick={() => onEdit(item)}
                        >
                          <Pencil size={13} />
                        </button>
                      )}
                      {!readonly && onToggleEnabled && (
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-ghost"
                          onClick={() => onToggleEnabled(item)}
                        >
                          {item.enabled ? '停用' : '启用'}
                        </button>
                      )}
                      {!readonly && onDelete && (
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-ghost"
                          aria-label={`删除 ${item.name}`}
                          onClick={() => setConfirmDeleteId(isConfirming ? null : item.id)}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </div>

                  {isEditingPrice && onSavePricing && (
                    <PricingEditor
                      initial={item.pricingJson}
                      saving={savingPricing}
                      onCancel={() => setPricingId(null)}
                      onSave={async (nextPricing) => {
                        setSavingPricing(true);
                        try {
                          await onSavePricing(item, nextPricing);
                          setPricingId(null);
                        } finally {
                          setSavingPricing(false);
                        }
                      }}
                    />
                  )}

                  {isConfirming && onDelete && (
                    <div className="models-confirm">
                      <p>确认删除「{item.name}」？若已关联推理回执请改用「停用」。</p>
                      <div className="row" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-ghost"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-danger"
                          disabled={deletingId === item.id}
                          onClick={async () => {
                            setDeletingId(item.id);
                            try {
                              await onDelete(item);
                              setConfirmDeleteId(null);
                            } finally {
                              setDeletingId(null);
                            }
                          }}
                        >
                          {deletingId === item.id ? '删除中…' : '确认删除'}
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
