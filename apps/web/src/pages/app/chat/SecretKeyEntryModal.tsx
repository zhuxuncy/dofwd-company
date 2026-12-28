import { KeyRound, Lock, X } from 'lucide-react';
import { useState } from 'react';
import { apiRequest } from '../../../api/client';
import { AppSelect } from '../../../components/AppSelect';
import { useToast } from '../../../components/ToastProvider';

const VENDOR_OPTIONS = [
  { value: 'deepseek', label: 'DeepSeek', defaultModel: 'deepseek-chat' },
  { value: 'openai', label: 'OpenAI', defaultModel: 'gpt-4o-mini' },
  { value: 'anthropic', label: 'Anthropic', defaultModel: 'claude-3-5-sonnet-latest' },
  { value: 'gemini', label: 'Google Gemini', defaultModel: 'gemini-2.5-flash' },
  { value: 'qwen', label: '通义千问 (Qwen)', defaultModel: 'qwen-plus' },
  { value: 'kimi', label: 'Moonshot Kimi', defaultModel: 'moonshot-v1-8k' },
  { value: 'openai_compatible', label: 'OpenAI 兼容接口', defaultModel: '' },
];

/**
 * Secure inline modal for entering model provider API keys directly into `apps/model-gateway`.
 * Plaintext keys NEVER enter LLM chat history, MCP arguments, or container disks.
 */
export function SecretKeyEntryModal({
  open,
  enterpriseId,
  initialVendor = 'deepseek',
  initialPurposeScope = 'all',
  title = '安全录入模型 API Key',
  onClose,
  onSaved,
}: {
  open: boolean;
  enterpriseId: string;
  initialVendor?: string;
  initialPurposeScope?: string;
  title?: string;
  onClose: () => void;
  onSaved: (summary: string) => Promise<void>;
}) {
  const { notify } = useToast();
  const preset = VENDOR_OPTIONS.find((v) => v.value === initialVendor) ?? VENDOR_OPTIONS[0]!;
  const [vendor, setVendor] = useState(preset.value);
  const [name, setName] = useState(`${preset.label} 公司密钥`);
  const [defaultModel, setDefaultModel] = useState(preset.defaultModel);
  const [purposeScope, setPurposeScope] = useState(initialPurposeScope || 'all');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!apiKey.trim()) {
      setError('请输入有效的 API Key');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/enterprises/${enterpriseId}/models/providers`, {
        method: 'POST',
        body: JSON.stringify({
          vendor,
          name: name.trim() || `${vendor} 模型`,
          defaultModel: defaultModel.trim() || undefined,
          purposeScope,
          baseUrl: baseUrl.trim() || undefined,
          apiKey: apiKey.trim(),
          enabled: true,
          isDefault: false,
        }),
      });
      await apiRequest(`/api/enterprises/${enterpriseId}/dsh/sync`, {
        method: 'POST',
        body: '{}',
      }).catch(() => undefined);
      setApiKey('');
      const summary = `已通过安全弹窗启用「${name.trim() || vendor}」（${vendor}），公司模型池已刷新`;
      notify(summary, 'success');
      await onSaved(summary);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存密钥失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="modal-card" style={{ width: 'min(480px, calc(100vw - 32px))' }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <div className="row" style={{ gap: 8 }}>
            <KeyRound size={16} style={{ color: 'var(--wc-accent)' }} />
            <h3 style={{ margin: 0, fontSize: 16 }}>{title}</h3>
          </div>
          <button type="button" className="wc-icon-toggle" aria-label="关闭" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div
          className="alert-box"
          style={{ fontSize: 12, marginBottom: 12, display: 'flex', alignItems: 'center', gap: 6 }}
        >
          <Lock size={13} style={{ flex: 'none' }} />
          <span>密钥由浏览器直连模型网关加密存储，绝不经过 AI 对话上下文或容器磁盘。</span>
        </div>

        <form className="stack" style={{ gap: 10 }} onSubmit={(e) => void handleSubmit(e)}>
          <div className="stack" style={{ gap: 4, fontSize: 12.5 }}>
            <span>厂商</span>
            <AppSelect
              value={vendor}
              aria-label="厂商"
              onChange={(next) => {
                setVendor(next);
                const match = VENDOR_OPTIONS.find((v) => v.value === next);
                if (match) {
                  setName(`${match.label} 公司密钥`);
                  setDefaultModel(match.defaultModel);
                }
              }}
              options={VENDOR_OPTIONS.map((v) => ({ value: v.value, label: v.label }))}
            />
          </div>

          <label className="stack" style={{ gap: 4, fontSize: 12.5 }}>
            <span>显示名称</span>
            <input className="ui-input" value={name} onChange={(e) => setName(e.target.value)} />
          </label>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(180px, 100%), 1fr))',
              gap: 10,
            }}
          >
            <label className="stack" style={{ gap: 4, fontSize: 12.5 }}>
              <span>默认模型名</span>
              <input
                className="ui-input"
                value={defaultModel}
                onChange={(e) => setDefaultModel(e.target.value)}
                placeholder="例如 deepseek-chat"
              />
            </label>
            <div className="stack" style={{ gap: 4, fontSize: 12.5 }}>
              <span>用途范围</span>
              <AppSelect
                value={purposeScope}
                aria-label="用途范围"
                onChange={setPurposeScope}
                options={[
                  { value: 'all', label: '通用（全部）' },
                  { value: 'chat', label: '对话' },
                  { value: 'reasoning', label: '推理' },
                  { value: 'vision', label: '视觉理解' },
                  { value: 'image', label: '生图' },
                  { value: 'video', label: '生视频' },
                  { value: 'audio', label: '语音' },
                ]}
              />
            </div>
          </div>

          {vendor === 'openai_compatible' && (
            <label className="stack" style={{ gap: 4, fontSize: 12.5 }}>
              <span>Base URL</span>
              <input
                className="ui-input"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.example.com/v1"
              />
            </label>
          )}

          <label className="stack" style={{ gap: 4, fontSize: 12.5 }}>
            <span>API Key（加密直传网关）</span>
            <input
              type="password"
              autoComplete="off"
              className="ui-input"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="sk-…"
            />
          </label>

          {error && <div className="alert-box alert-error">{error}</div>}

          <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
            <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary" disabled={busy}>
              {busy ? '正在加密保存…' : '加密保存并刷新模型池'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
