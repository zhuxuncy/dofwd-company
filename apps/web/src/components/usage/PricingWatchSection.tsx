import { AlertTriangle, ExternalLink, RefreshCw, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  apiRequest,
  type ModelPricingCurrency,
  type ModelVendor,
  type PricingChangeAlertRecord,
  type PricingWatchSourceRecord,
  type PricingWatchStateResponse,
  type ReferencePriceRecord,
  type RepricePreviewResponse,
} from '../../api/client';
import { AppPagination, useClientPagination } from '../AppPagination';
import { AppSelect } from '../AppSelect';
import { useToast } from '../ToastProvider';
import { formatMicro, REQUEST_KIND_LABELS } from './UsageFormatting';

export interface RepriceModalDraft {
  vendor: ModelVendor;
  modelPattern: string;
  requestKind: 'chat' | 'image' | 'video' | 'audio';
  currency: ModelPricingCurrency;
  inputPerMillion: string;
  outputPerMillion: string;
  cacheReadPerMillion: string;
  perImage: string;
  perSecond: string;
  effectiveFromLocal: string;
  note: string;
  alertId?: string | null;
}

function defaultEffectiveFromLocal(): string {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 16);
}

const WATCH_STATUS_META: Record<
  PricingWatchSourceRecord['lastStatus'],
  { label: string; cls: string }
> = {
  never: { label: '未巡检', cls: 'badge-muted' },
  ok: { label: '无变动', cls: 'badge-active' },
  changed: { label: '发现变动', cls: 'badge-draft' },
  error: { label: '抓取失败', cls: 'badge-danger' },
};

export function RepriceModal({
  draft,
  onChange,
  onClose,
  onApplied,
}: {
  draft: RepriceModalDraft;
  onChange: (next: RepriceModalDraft) => void;
  onClose: () => void;
  onApplied: () => Promise<void>;
}) {
  const { notify } = useToast();
  const [preview, setPreview] = useState<RepricePreviewResponse | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [applying, setApplying] = useState(false);

  function buildPayload() {
    const effectiveIso = new Date(draft.effectiveFromLocal).toISOString();
    return {
      vendor: draft.vendor,
      modelPattern: draft.modelPattern.trim(),
      requestKind: draft.requestKind,
      currency: draft.currency,
      pricingJson: {
        currency: draft.currency,
        inputPerMillion: Number(draft.inputPerMillion || 0),
        outputPerMillion: Number(draft.outputPerMillion || 0),
        cacheReadPerMillion: draft.cacheReadPerMillion.trim()
          ? Number(draft.cacheReadPerMillion)
          : null,
        perImage: draft.perImage.trim() ? Number(draft.perImage) : null,
        perSecond: draft.perSecond.trim() ? Number(draft.perSecond) : null,
        source: 'official' as const,
      },
      effectiveFrom: effectiveIso,
    };
  }

  async function handlePreview() {
    if (!draft.modelPattern.trim() || !draft.effectiveFromLocal) {
      notify('请填写模型匹配规则与生效时间', 'error');
      return;
    }
    setPreviewing(true);
    try {
      const res = await apiRequest<RepricePreviewResponse>('/api/admin/usage/reprice/preview', {
        method: 'POST',
        body: JSON.stringify(buildPayload()),
      });
      setPreview(res);
    } catch (err) {
      notify(err instanceof Error ? err.message : '预览影响范围失败', 'error');
    } finally {
      setPreviewing(false);
    }
  }

  async function handleApply(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.modelPattern.trim() || !draft.effectiveFromLocal) {
      notify('请填写模型匹配规则与生效时间', 'error');
      return;
    }
    setApplying(true);
    try {
      const res = await apiRequest<{
        affectedUnclosedCount: number;
        lockedPeriodCount: number;
      }>('/api/admin/usage/reprice/apply', {
        method: 'POST',
        body: JSON.stringify({
          ...buildPayload(),
          applyReferenceUpdate: true,
          alertId: draft.alertId ?? null,
          note: draft.note.trim(),
        }),
      });
      notify(
        `调价已生效：修复未封账 ${res.affectedUnclosedCount} 笔，记录已封账跨期补差 ${res.lockedPeriodCount} 笔`,
        'success',
      );
      await onApplied();
      onClose();
    } catch (err) {
      notify(err instanceof Error ? err.message : '执行调价与修账失败', 'error');
    } finally {
      setApplying(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="确认调价并按生效时间修复结算">
      <form className="modal-panel" onSubmit={handleApply} onClick={(e) => e.stopPropagation()} style={{ maxWidth: 720 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0, fontSize: 'var(--text-reading)' }}>确认调价并按生效时间修复结算</h2>
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" aria-label="关闭" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <p className="muted" style={{ margin: 0, fontSize: 'var(--text-caption)' }}>
          仅重算生效时间之后走「官方参考价/未定价」的流水，绝不覆盖手动填过的自定义协议价；已封账月份不篡改旧单，改为记入当月跨期补差。
        </p>

        <div className="models-form-grid" style={{ gap: 10 }}>
          <label className="ui-label">
            厂商
            <AppSelect
              value={draft.vendor}
              onChange={(v) => {
                setPreview(null);
                onChange({ ...draft, vendor: v as ModelVendor });
              }}
              options={[
                { value: 'deepseek', label: 'deepseek' },
                { value: 'qwen', label: 'qwen' },
                { value: 'kimi', label: 'kimi' },
                { value: 'minimax', label: 'minimax' },
                { value: 'openai', label: 'openai' },
                { value: 'anthropic', label: 'anthropic' },
                { value: 'gemini', label: 'gemini' },
                { value: 'custom', label: 'custom' },
              ]}
            />
          </label>
          <label className="ui-label">
            计费类型
            <AppSelect
              value={draft.requestKind}
              onChange={(v) => {
                setPreview(null);
                onChange({ ...draft, requestKind: v as RepriceModalDraft['requestKind'] });
              }}
              options={[
                { value: 'chat', label: '文本（每百万 Token）' },
                { value: 'image', label: '图片（每张）' },
                { value: 'video', label: '视频（每秒）' },
                { value: 'audio', label: '语音' },
              ]}
            />
          </label>
          <label className="ui-label">
            模型 / 通配前缀
            <input
              className="ui-input mono"
              required
              placeholder="如 deepseek-chat / qwen-image-*"
              value={draft.modelPattern}
              onChange={(e) => {
                setPreview(null);
                onChange({ ...draft, modelPattern: e.target.value });
              }}
            />
          </label>
          <label className="ui-label">
            币种
            <AppSelect
              value={draft.currency}
              onChange={(v) => {
                setPreview(null);
                onChange({ ...draft, currency: v as ModelPricingCurrency });
              }}
              options={[
                { value: 'CNY', label: 'CNY（人民币）' },
                { value: 'USD', label: 'USD（美元）' },
              ]}
            />
          </label>
        </div>

        <div className="models-form-grid" style={{ gap: 10 }}>
          {draft.requestKind === 'image' ? (
            <label className="ui-label">
              每张图片新单价
              <input
                className="ui-input mono"
                type="number"
                step="0.0001"
                min="0"
                required
                value={draft.perImage}
                onChange={(e) => {
                  setPreview(null);
                  onChange({ ...draft, perImage: e.target.value });
                }}
              />
            </label>
          ) : draft.requestKind === 'video' ? (
            <label className="ui-label">
              每秒视频新单价
              <input
                className="ui-input mono"
                type="number"
                step="0.0001"
                min="0"
                required
                value={draft.perSecond}
                onChange={(e) => {
                  setPreview(null);
                  onChange({ ...draft, perSecond: e.target.value });
                }}
              />
            </label>
          ) : (
            <>
              <label className="ui-label">
                输入新单价（/百万 Token）
                <input
                  className="ui-input mono"
                  type="number"
                  step="0.0001"
                  min="0"
                  required
                  value={draft.inputPerMillion}
                  onChange={(e) => {
                    setPreview(null);
                    onChange({ ...draft, inputPerMillion: e.target.value });
                  }}
                />
              </label>
              <label className="ui-label">
                输出新单价（/百万 Token）
                <input
                  className="ui-input mono"
                  type="number"
                  step="0.0001"
                  min="0"
                  required
                  value={draft.outputPerMillion}
                  onChange={(e) => {
                    setPreview(null);
                    onChange({ ...draft, outputPerMillion: e.target.value });
                  }}
                />
              </label>
              <label className="ui-label">
                缓存命中新单价（可选）
                <input
                  className="ui-input mono"
                  type="number"
                  step="0.0001"
                  min="0"
                  value={draft.cacheReadPerMillion}
                  onChange={(e) => {
                    setPreview(null);
                    onChange({ ...draft, cacheReadPerMillion: e.target.value });
                  }}
                />
              </label>
            </>
          )}
          <label className="ui-label">
            官方实际生效时间
            <input
              type="datetime-local"
              className="ui-input"
              required
              value={draft.effectiveFromLocal}
              onChange={(e) => {
                setPreview(null);
                onChange({ ...draft, effectiveFromLocal: e.target.value });
              }}
            />
          </label>
        </div>

        <label className="ui-label">
          调价依据/公告备注
          <input
            className="ui-input"
            placeholder="例如：DeepSeek 官方 12/15 公告调整缓存命中价格"
            value={draft.note}
            onChange={(e) => onChange({ ...draft, note: e.target.value })}
          />
        </label>

        {preview && (
          <div className="ui-card-subtle stack" style={{ gap: 8 }}>
            <strong style={{ fontSize: 'var(--text-support)' }}>影响范围预览</strong>
            <div className="models-form-grid" style={{ gap: 10 }}>
              <div>
                <div className="muted" style={{ fontSize: 12 }}>未封账（将直接修复）</div>
                <div className="mono">
                  <strong>{preview.affectedUnclosedCount}</strong> 笔 · 差额{' '}
                  <strong>{formatMicro(preview.unclosedDeltaMicro, preview.currency)}</strong>
                </div>
                {preview.affectedPeriods.length > 0 && (
                  <div className="muted" style={{ fontSize: 11 }}>
                    涉及月份：{preview.affectedPeriods.join(', ')}
                  </div>
                )}
              </div>
              <div>
                <div className="muted" style={{ fontSize: 12 }}>已封账（记跨期补差）</div>
                <div className="mono">
                  <strong>{preview.lockedPeriodCount}</strong> 笔 · 补差{' '}
                  <strong>{formatMicro(preview.lockedDeltaMicro, preview.currency)}</strong>
                </div>
                {preview.lockedPeriods.length > 0 && (
                  <div className="muted" style={{ fontSize: 11 }}>
                    封账月份：{preview.lockedPeriods.join(', ')}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <button type="button" className="ui-btn ui-btn-sm" disabled={previewing} onClick={() => void handlePreview()}>
            {previewing ? '预览中…' : '预览影响范围'}
          </button>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={onClose}>取消</button>
            <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary" disabled={applying}>
              {applying ? '执行中…' : '确认生效并修复结算'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

export function PricingWatchSection({
  prices,
  onOpenReprice,
  onDataChanged,
  refreshSignal,
}: {
  prices: ReferencePriceRecord[];
  onOpenReprice: (draft: RepriceModalDraft) => void;
  onDataChanged: () => Promise<void>;
  refreshSignal: number;
}) {
  const { notify } = useToast();
  const [state, setState] = useState<PricingWatchStateResponse | null>(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const sourcesPaging = useClientPagination(state?.sources ?? [], { initialPageSize: 10 });
  const batchesPaging = useClientPagination(state?.repriceBatches ?? [], { initialPageSize: 10 });

  async function loadWatch() {
    try {
      const res = await apiRequest<PricingWatchStateResponse>('/api/admin/usage/pricing-watch');
      setState(res);
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载定价监控失败', 'error');
    }
  }

  useEffect(() => {
    void loadWatch();
  }, [refreshSignal]);

  async function handleCheck(sourceId?: string) {
    if (sourceId) setCheckingId(sourceId);
    else setCheckingAll(true);
    try {
      const res = await apiRequest<{ checkedCount: number; changedCount: number }>(
        '/api/admin/usage/pricing-watch/check',
        {
          method: 'POST',
          body: JSON.stringify(sourceId ? { sourceId } : {}),
        },
      );
      notify(
        `已完成巡检 ${res.checkedCount} 个源，发现变动 ${res.changedCount} 个`,
        res.changedCount > 0 ? 'info' : 'success',
      );
      await loadWatch();
    } catch (err) {
      notify(err instanceof Error ? err.message : '巡检失败', 'error');
    } finally {
      setCheckingAll(false);
      setCheckingId(null);
    }
  }

  async function handleToggle(src: PricingWatchSourceRecord) {
    try {
      await apiRequest(`/api/admin/usage/pricing-watch/sources/${src.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !src.enabled }),
      });
      notify(src.enabled ? '已暂停该厂商自动巡检' : '已开启该厂商自动巡检', 'success');
      await loadWatch();
    } catch (err) {
      notify(err instanceof Error ? err.message : '切换失败', 'error');
    }
  }

  async function handleDismiss(alert: PricingChangeAlertRecord) {
    try {
      await apiRequest(`/api/admin/usage/pricing-watch/alerts/${alert.id}/dismiss`, {
        method: 'POST',
        body: JSON.stringify({ note: '人工核对无须调价' }),
      });
      notify('已忽略该条调价预警', 'success');
      await loadWatch();
      await onDataChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : '操作失败', 'error');
    }
  }

  function openRepriceFromAlert(alert: PricingChangeAlertRecord) {
    const matchedPrice = prices.find((p) => p.vendor === alert.vendor);
    onOpenReprice({
      vendor: alert.vendor,
      modelPattern: matchedPrice?.modelPattern ?? '',
      requestKind: matchedPrice?.requestKind ?? 'chat',
      currency: matchedPrice?.currency ?? 'CNY',
      inputPerMillion: String(matchedPrice?.pricingJson.inputPerMillion ?? 0),
      outputPerMillion: String(matchedPrice?.pricingJson.outputPerMillion ?? 0),
      cacheReadPerMillion:
        matchedPrice?.pricingJson.cacheReadPerMillion != null
          ? String(matchedPrice.pricingJson.cacheReadPerMillion)
          : '',
      perImage:
        matchedPrice?.pricingJson.perImage != null ? String(matchedPrice.pricingJson.perImage) : '',
      perSecond:
        matchedPrice?.pricingJson.perSecond != null ? String(matchedPrice.pricingJson.perSecond) : '',
      effectiveFromLocal: defaultEffectiveFromLocal(),
      note: `依据官网监控变动预警（${new Date(alert.detectedAt).toLocaleDateString()}）`,
      alertId: alert.id,
    });
  }

  const pendingAlerts = (state?.alerts ?? []).filter((a) => a.status === 'pending');

  return (
    <div className="stack-lg">
      {pendingAlerts.length > 0 && (
        <div className="ui-card stack" style={{ gap: 10, borderColor: '#d97706' }}>
          <div className="row" style={{ gap: 8 }}>
            <AlertTriangle size={16} style={{ color: '#d97706' }} />
            <strong style={{ fontSize: 'var(--text-section)' }}>
              待确认官方定价变动预警（{pendingAlerts.length}）
            </strong>
          </div>
          {pendingAlerts.map((alert) => (
            <div key={alert.id} className="ui-card-subtle stack" style={{ gap: 8 }}>
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <div className="row" style={{ gap: 8 }}>
                  <span className="ui-badge badge-draft">{alert.vendor}</span>
                  <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                    检测时间：{new Date(alert.detectedAt).toLocaleString()}
                  </span>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-primary"
                    onClick={() => openRepriceFromAlert(alert)}
                  >
                    确认调价并回溯修账
                  </button>
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    onClick={() => void handleDismiss(alert)}
                  >
                    忽略
                  </button>
                </div>
              </div>
              <pre
                className="mono"
                style={{
                  margin: 0,
                  padding: 10,
                  fontSize: 12,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  borderRadius: 8,
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                {alert.diffSummary}
              </pre>
            </div>
          ))}
        </div>
      )}

      <div className="ui-card stack" style={{ gap: 12 }}>
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>官方定价变动自动监控</h2>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 'var(--text-caption)' }}>
              Worker 每天自动巡检 7 家官方定价页；检测到变动后只发待确认预警，不自动改价防误算。
            </p>
          </div>
          <button
            type="button"
            className="ui-btn ui-btn-sm"
            disabled={checkingAll}
            onClick={() => void handleCheck()}
          >
            <RefreshCw size={13} /> {checkingAll ? '巡检中…' : '全部巡检'}
          </button>
        </div>

        <div className="studio-table-wrap">
          <table className="studio-table">
            <thead>
              <tr>
                <th>厂商</th>
                <th>官方定价页</th>
                <th>状态</th>
                <th>上次巡检</th>
                <th>自动巡检</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {sourcesPaging.pagedItems.map((src) => {
                const meta = WATCH_STATUS_META[src.lastStatus] ?? WATCH_STATUS_META.never;
                return (
                  <tr key={src.id}>
                    <td><strong>{src.vendor}</strong></td>
                    <td>
                      <a
                        href={src.pricingUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="row"
                        style={{ gap: 4, color: 'var(--brand-primary)', textDecoration: 'none' }}
                      >
                        <span>{src.displayName}</span>
                        <ExternalLink size={12} />
                      </a>
                      {src.lastError && (
                        <div style={{ fontSize: 11, color: 'var(--status-danger)' }}>{src.lastError}</div>
                      )}
                    </td>
                    <td><span className={`ui-badge ${meta.cls}`}>{meta.label}</span></td>
                    <td className="muted">
                      {src.lastCheckedAt ? new Date(src.lastCheckedAt).toLocaleString() : '-'}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm ui-btn-ghost"
                        onClick={() => void handleToggle(src)}
                      >
                        {src.enabled ? `每 ${src.checkIntervalHours}h 开启` : '已暂停'}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm"
                        disabled={checkingId === src.id}
                        onClick={() => void handleCheck(src.id)}
                      >
                        {checkingId === src.id ? '检查中…' : '立即巡检'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <AppPagination
            page={sourcesPaging.page}
            pageSize={sourcesPaging.pageSize}
            total={sourcesPaging.total}
            onPageChange={sourcesPaging.setPage}
            onPageSizeChange={sourcesPaging.setPageSize}
          />
        </div>
      </div>

      {(state?.repriceBatches ?? []).length > 0 && (
        <div className="ui-card stack" style={{ gap: 12 }}>
          <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>最近回溯修账记录</h2>
          <div className="studio-table-wrap">
            <table className="studio-table">
              <thead>
                <tr>
                  <th>生效时间</th>
                  <th>厂商 / 模型</th>
                  <th>未封账修复</th>
                  <th>已封账跨期补差</th>
                  <th>备注</th>
                </tr>
              </thead>
              <tbody>
                {batchesPaging.pagedItems.map((b) => (
                  <tr key={b.id}>
                    <td className="muted">{new Date(b.effectiveFrom).toLocaleString()}</td>
                    <td>
                      <strong>{b.modelPattern}</strong>
                      <div className="muted" style={{ fontSize: 11 }}>{b.vendor} · {REQUEST_KIND_LABELS[b.requestKind] ?? b.requestKind}</div>
                    </td>
                    <td className="mono">
                      {b.affectedUnclosedCount} 笔 / {formatMicro(b.unclosedDeltaMicro, b.currency)}
                    </td>
                    <td className="mono">
                      {b.lockedPeriodCount} 笔 / {formatMicro(b.lockedDeltaMicro, b.currency)}
                    </td>
                    <td className="muted">{b.note || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <AppPagination
              page={batchesPaging.page}
              pageSize={batchesPaging.pageSize}
              total={batchesPaging.total}
              onPageChange={batchesPaging.setPage}
              onPageSizeChange={batchesPaging.setPageSize}
            />
          </div>
        </div>
      )}
    </div>
  );
}
