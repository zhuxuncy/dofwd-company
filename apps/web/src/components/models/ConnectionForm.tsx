import { Activity, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  apiRequest,
  type ModelConnectionRecord,
  type ModelRegion,
  type ModelVendor,
  type VendorPresetRecord,
} from '../../api/client';
import { ProviderLogo, regionLabel } from './ProviderLogo';

export function ConnectionForm({
  scope,
  enterpriseId,
  vendors,
  editing,
  initialVendor,
  onCancel,
  onSaved,
}: {
  scope: 'enterprise' | 'platform';
  enterpriseId?: string;
  vendors: VendorPresetRecord[];
  editing: ModelConnectionRecord | null;
  initialVendor?: ModelVendor;
  onCancel: () => void;
  onSaved: (message: string, connection: ModelConnectionRecord) => Promise<void> | void;
}) {
  const defaultVendor = editing?.vendor ?? initialVendor ?? 'qwen';
  const [vendor, setVendor] = useState<ModelVendor>(defaultVendor);
  const preset = vendors.find((v) => v.id === vendor) ?? vendors[0];
  const [region, setRegion] = useState<ModelRegion>(
    editing?.region ?? preset?.regions[0] ?? 'default',
  );
  const [name, setName] = useState(editing?.name ?? '');
  const [baseUrl, setBaseUrl] = useState(
    editing?.baseUrl ?? preset?.baseUrls[editing?.region ?? preset?.regions[0] ?? 'default'] ?? '',
  );
  const [showBaseUrl, setShowBaseUrl] = useState(
    Boolean(editing && editing.vendor === 'custom') || vendor === 'custom',
  );
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [probing, setProbing] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (editing) return;
    const nextPreset = vendors.find((v) => v.id === vendor);
    if (!nextPreset) return;
    const nextRegion = nextPreset.regions.includes(region) ? region : (nextPreset.regions[0] ?? 'default');
    setRegion(nextRegion);
    setBaseUrl(nextPreset.baseUrls[nextRegion] ?? nextPreset.baseUrls.default ?? '');
    if (nextPreset.requiresBaseUrl) setShowBaseUrl(true);
    setNotice(null);
  }, [vendor]);

  function handleRegionChange(nextRegion: ModelRegion) {
    setRegion(nextRegion);
    const nextPreset = vendors.find((v) => v.id === vendor);
    if (nextPreset && nextPreset.baseUrls[nextRegion]) {
      setBaseUrl(nextPreset.baseUrls[nextRegion] ?? '');
    }
  }

  const endpointBase =
    scope === 'platform'
      ? '/api/admin/models/connections'
      : `/api/enterprises/${enterpriseId}/models/connections`;

  async function handleProbe() {
    setProbing(true);
    setNotice(null);
    try {
      const res = await apiRequest<{ ok: boolean; latencyMs: number; message: string; models: string[] }>(
        `${endpointBase}/probe`,
        {
          method: 'POST',
          body: JSON.stringify({
            connectionId: editing?.id,
            vendor,
            region,
            baseUrl: baseUrl.trim() || undefined,
            apiKey: apiKey.trim() || undefined,
          }),
        },
      );
      setNotice({
        kind: res.ok ? 'success' : 'error',
        text: `${res.message}（${res.latencyMs}ms）`,
      });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : '连通性测试失败' });
    } finally {
      setProbing(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setNotice(null);
    const displayName =
      name.trim() ||
      (() => {
        const site = regionLabel(vendor, region);
        return site ? `${preset?.name ?? vendor}（${site}）` : (preset?.name ?? vendor);
      })();

    if (!editing && preset?.requiresApiKey && !apiKey.trim()) {
      setNotice({ kind: 'error', text: '请填写该供应商的 API Key' });
      return;
    }
    if (preset?.requiresBaseUrl && !baseUrl.trim()) {
      setNotice({ kind: 'error', text: '请填写兼容接口的 Base URL' });
      return;
    }

    setSaving(true);
    try {
      if (editing) {
        const res = await apiRequest<{ connection: ModelConnectionRecord }>(
          `${endpointBase}/${editing.id}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              vendor,
              region,
              name: displayName,
              baseUrl: baseUrl.trim(),
              apiKey: apiKey.trim() || undefined,
            }),
          },
        );
        await onSaved(
          apiKey.trim()
            ? `已更新供应商「${displayName}」并同步密钥到旗下所有模型`
            : `已更新供应商「${displayName}」`,
          res.connection,
        );
      } else {
        const res = await apiRequest<{ connection: ModelConnectionRecord }>(endpointBase, {
          method: 'POST',
          body: JSON.stringify({
            vendor,
            region,
            name: displayName,
            baseUrl: baseUrl.trim(),
            apiKey: apiKey.trim() || undefined,
            enabled: true,
          }),
        });
        await onSaved(
          res.connection.discoveredModelsJson.length > 0
            ? `已添加供应商「${displayName}」，自动发现 ${res.connection.discoveredModelsJson.length} 个模型，请前往「默认模型」按需选型`
            : `已添加供应商「${displayName}」，请前往「默认模型」按需选型`,
          res.connection,
        );
      }
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : '保存供应商失败' });
    } finally {
      setSaving(false);
    }
  }

  const regions = preset?.regions ?? ['default'];
  const showRegions = regions.length > 1;

  return (
    <form className="models-form-card stack" onSubmit={(e) => void handleSubmit(e)}>
      <div className="models-form-head">
        <div>
          <strong style={{ fontSize: 15 }}>
            {editing ? `编辑供应商 · ${editing.name}` : scope === 'platform' ? '添加平台供应商' : '添加公司供应商'}
          </strong>
          <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
            只需填写一次 API Key。保存后即可在「默认模型」中按能力搜索并选用该供应商下的任意模型。
          </div>
        </div>
        <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={onCancel} aria-label="关闭表单">
          <X size={15} />
        </button>
      </div>

      {!editing && (
        <div className="stack" style={{ gap: 6 }}>
          <span className="ui-label">选择供应商</span>
          <div className="model-vendor-picker" role="group" aria-label="选择供应商">
            {vendors.map((v) => (
              <button
                key={v.id}
                type="button"
                className="model-vendor-pill"
                aria-pressed={vendor === v.id}
                onClick={() => setVendor(v.id)}
              >
                <ProviderLogo vendor={v.id} compact />
                <span>{v.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="models-form-grid">
        <label className="ui-label">
          连接名称（可选，默认使用厂商名）
          <input
            className="ui-input"
            type="text"
            placeholder={
              regionLabel(vendor, region)
                ? `${preset?.name ?? vendor}（${regionLabel(vendor, region)}）`
                : (preset?.name ?? vendor)
            }
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
          />
        </label>

        {showRegions ? (
          <div className="ui-label">
            服务站点
            <div className="row" style={{ gap: 8, marginTop: 4 }}>
              {regions.map((r) => (
                <button
                  key={r}
                  type="button"
                  className={`ui-btn ui-btn-sm ${region === r ? 'ui-btn-primary' : 'ui-btn-ghost'}`}
                  aria-pressed={region === r}
                  onClick={() => handleRegionChange(r)}
                >
                  {regionLabel(vendor, r) || r}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div />
        )}

        {vendor !== 'synthetic_mock' && (
          <label className="ui-label" style={{ gridColumn: '1 / -1' }}>
            API Key {editing && editing.keyHint ? `（留空保持当前密钥 ${editing.keyHint}）` : ''}
            <input
              className="ui-input mono"
              type="password"
              autoComplete="new-password"
              placeholder={
                editing
                  ? '输入新 Key 可一键同步更新旗下所有模型'
                  : preset?.requiresApiKey
                    ? '粘贴供应商 API Key（加密托管在独立模型网关）'
                    : '可选'
              }
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              maxLength={400}
            />
          </label>
        )}

        {vendor !== 'synthetic_mock' && (showBaseUrl || preset?.requiresBaseUrl) ? (
          <label className="ui-label" style={{ gridColumn: '1 / -1' }}>
            接口地址（Base URL）
            <input
              className="ui-input mono"
              type="url"
              placeholder="https://api.example.com/v1"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              maxLength={300}
            />
          </label>
        ) : vendor !== 'synthetic_mock' ? (
          <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 10, fontSize: 12 }}>
            <span className="muted mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              默认端点：{baseUrl || '自动'}
            </span>
            <button
              type="button"
              className="ui-btn ui-btn-ghost ui-btn-sm"
              style={{ flex: 'none' }}
              onClick={() => setShowBaseUrl(true)}
            >
              自定义端点
            </button>
          </div>
        ) : null}
      </div>

      {notice && (
        <div
          role="status"
          className={`alert-box ${notice.kind === 'error' ? 'alert-error' : ''}`}
          style={
            notice.kind === 'success'
              ? { color: 'var(--status-success, #0f7b6b)', borderColor: 'color-mix(in srgb, var(--status-success, #0f7b6b) 35%, transparent)' }
              : undefined
          }
        >
          {notice.text}
        </div>
      )}

      <div className="models-form-foot">
        <button
          type="button"
          className="ui-btn ui-btn-ghost ui-btn-sm"
          disabled={probing || saving}
          onClick={() => void handleProbe()}
        >
          <Activity size={14} /> {probing ? '测试中…' : '测试连接'}
        </button>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={onCancel}>
            取消
          </button>
          <button type="submit" className="ui-btn ui-btn-primary ui-btn-sm" disabled={saving || probing}>
            {saving ? '保存中…' : editing ? '保存修改' : '保存供应商'}
          </button>
        </div>
      </div>
    </form>
  );
}
