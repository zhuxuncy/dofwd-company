import { ChevronDown, RefreshCw, Server } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest } from '../../api/client';

interface SystemResponse {
  health: {
    status: string;
    timestamp: string;
    components: Record<string, { status: string; latencyMs?: number; message?: string }>;
  };
  runtime: {
    nodeVersion: string;
    apiPort: number;
    gatewayPort: number;
    storageBucket: string;
    uptimeSeconds: number;
  };
}

const LABELS: Record<string, { title: string; role: string }> = {
  postgres: { title: 'PostgreSQL 18', role: '12 域唯一权威事实数据库' },
  redis: { title: 'Redis 7', role: '双会话隔离、控制失效广播、BullMQ 队列' },
  storage: { title: 'SeaweedFS S3', role: '私有证据原件与营销素材对象存储' },
  modelGateway: { title: 'Model Gateway', role: '独立大模型密钥托管与推理代理' },
};

export function AdminSystemPage() {
  const [data, setData] = useState<SystemResponse | null>(null);
  const [error, setError] = useState('');
  const [modelsOpen, setModelsOpen] = useState(false);

  async function load() {
    try {
      const res = await apiRequest<SystemResponse>('/api/admin/system');
      setData(res);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '探测系统状态失败');
    }
  }

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="stack-lg">
      <div className="co-hero-row">
        <div>
          <h1 className="co-hero-title">系统运行与中间件</h1>
          <p className="co-hero-sub">实时检测核心中间件连通性与运行摘要（绝不展示密码、密钥或连接串）。</p>
        </div>
        <button type="button" className="ui-btn ui-btn-sm" onClick={() => void load()}>
          <RefreshCw size={14} /> 重新探测
        </button>
      </div>

      {error && <div className="alert-box alert-error">{error}</div>}

      {data && (
        <>
          <div className="grid-2">
            {Object.entries(data.health.components).map(([key, info]) => {
              const meta = LABELS[key] ?? { title: key, role: '' };
              return (
                <div key={key} className="ui-card stack" style={{ gap: 8 }}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <div className="row-nowrap" style={{ gap: 8 }}>
                      <Server size={16} style={{ color: 'var(--brand-primary)' }} />
                      <strong>{meta.title}</strong>
                    </div>
                    <span className={`ui-badge ${info.status === 'ok' ? 'badge-active' : 'badge-danger'}`}>
                      {info.status === 'ok' ? `正常 · ${info.latencyMs ?? 0} ms` : '异常 / 离线'}
                    </span>
                  </div>
                  <div className="secondary" style={{ fontSize: 'var(--text-support)' }}>{meta.role}</div>
                  {info.message && <div className="muted" style={{ fontSize: 'var(--text-caption)' }}>{info.message}</div>}
                </div>
              );
            })}
          </div>

          <div className="metric-strip">
            <div className="metric-cell">
              <span className="metric-label">Node.js 运行时</span>
              <span className="metric-value mono">{data.runtime.nodeVersion}</span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">API / Gateway 端口</span>
              <span className="metric-value mono">
                {data.runtime.apiPort} / {data.runtime.gatewayPort}
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">对象存储私有桶</span>
              <span className="metric-value mono">{data.runtime.storageBucket}</span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">API 已运行时长</span>
              <span className="metric-value">{data.runtime.uptimeSeconds} s</span>
            </div>
          </div>

          <div className="ui-disclosure">
            <button
              type="button"
              className="ui-disclosure-trigger"
              onClick={() => setModelsOpen((v) => !v)}
              aria-expanded={modelsOpen}
            >
              <span>平台级大模型凭据配置（计划于 M2 开放）</span>
              <ChevronDown size={16} style={{ transform: modelsOpen ? 'rotate(180deg)' : undefined }} />
            </button>
            {modelsOpen && (
              <div className="ui-disclosure-body secondary" style={{ paddingTop: 14, fontSize: 'var(--text-support)' }}>
                M2 将在此处开放 DeepSeek / OpenAI / Gemini / Qwen / Ollama 平台级密钥加密登记（由独立 `model-gateway` 使用 AES-256-GCM 封装托管，永不向浏览器回填明文 Key），并提供零费用 Mock 回归模式。
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
