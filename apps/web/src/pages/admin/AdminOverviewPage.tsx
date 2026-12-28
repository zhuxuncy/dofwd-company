import { ArrowRight, RefreshCw, Server } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { apiRequest, type AuditLogRecord } from '../../api/client';

interface OverviewResponse {
  health: {
    status: string;
    components: Record<string, { status: string; latencyMs?: number; message?: string }>;
  };
  stats: {
    enterprises: { total: number; active: number; suspended: number };
    users: { total: number; active: number; disabled: number };
    admins: { total: number; active: number };
    activeStops: number;
    auditTotal: number;
  };
  recentEnterprises: Array<{ id: string; name: string; slug: string; template: string; status: string; createdAt: string }>;
  recentAudits: AuditLogRecord[];
}

const COMPONENT_LABELS: Record<string, string> = {
  postgres: 'PostgreSQL 18',
  redis: 'Redis 7',
  storage: 'SeaweedFS S3',
  modelGateway: 'Model Gateway',
};

export function AdminOverviewPage() {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [error, setError] = useState('');

  async function load() {
    try {
      const res = await apiRequest<OverviewResponse>('/api/admin/overview');
      setData(res);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载平台总览失败');
    }
  }

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="stack-lg">
      <div className="co-hero-row">
        <div>
          <h1 className="co-hero-title">平台运行总览</h1>
          <p className="co-hero-sub">实时掌握全平台企业、用户、管理员账号、紧急停派与基础设施状态。</p>
        </div>
        <button type="button" className="ui-btn ui-btn-sm" onClick={() => void load()}>
          <RefreshCw size={14} /> 刷新数据
        </button>
      </div>

      {error && <div className="alert-box alert-error">{error}</div>}

      {data && (
        <>
          <div className="metric-strip">
            <div className="metric-cell">
              <span className="metric-label">已登记企业</span>
              <span className="metric-value">{data.stats.enterprises.total}</span>
              <span className="metric-hint">
                正常 {data.stats.enterprises.active} · 暂停 {data.stats.enterprises.suspended}
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">注册用户</span>
              <span className="metric-value">{data.stats.users.total}</span>
              <span className="metric-hint">
                正常 {data.stats.users.active} · 禁用 {data.stats.users.disabled}
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">平台管理员</span>
              <span className="metric-value">{data.stats.admins.total}</span>
              <span className="metric-hint">启用中 {data.stats.admins.active}</span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">活跃停派限制</span>
              <span className="metric-value" style={{ color: data.stats.activeStops > 0 ? 'var(--status-danger)' : undefined }}>
                {data.stats.activeStops}
              </span>
              <span className="metric-hint">跨企业控制面实时汇总</span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">不可变审计记录</span>
              <span className="metric-value">{data.stats.auditTotal}</span>
              <span className="metric-hint">平台 + 企业全量追踪</span>
            </div>
          </div>

          <div className="grid-3">
            {Object.entries(data.health.components).map(([key, info]) => (
              <div key={key} className="ui-card stack" style={{ gap: 8 }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="row-nowrap" style={{ gap: 7, fontWeight: 600 }}>
                    <Server size={15} style={{ color: 'var(--brand-primary)' }} />
                    {COMPONENT_LABELS[key] ?? key}
                  </span>
                  <span className={`ui-badge ${info.status === 'ok' ? 'badge-active' : 'badge-danger'}`}>
                    {info.status === 'ok' ? `${info.latencyMs ?? 0} ms` : '离线/异常'}
                  </span>
                </div>
                <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>
                  {info.status === 'ok' ? '连通正常，健康探针通过' : info.message ?? '无法连接'}
                </span>
              </div>
            ))}
          </div>

          <div className="grid-2-asym">
            <div className="ui-card stack" style={{ gap: 10 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>近期审计动态</h2>
                <Link to="/admin/audit" className="co-back-link">
                  全部审计 <ArrowRight size={13} />
                </Link>
              </div>
              <div className="ui-table-wrap">
                <table className="ui-table">
                  <thead>
                    <tr>
                      <th>时间</th>
                      <th>范围</th>
                      <th>动作</th>
                      <th>结果</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recentAudits.map((log) => (
                      <tr key={log.id}>
                        <td className="muted">{new Date(log.createdAt).toLocaleString('zh-CN')}</td>
                        <td><span className="ui-badge badge-muted">{log.scope === 'platform' ? '平台' : '企业'}</span></td>
                        <td className="mono">{log.action}</td>
                        <td>
                          <span className={`ui-badge ${log.outcome === 'allowed' ? 'badge-active' : 'badge-danger'}`}>
                            {log.outcome === 'allowed' ? '允许' : log.outcome}
                          </span>
                        </td>
                      </tr>
                    ))}
                    {data.recentAudits.length === 0 && (
                      <tr><td colSpan={4} className="muted" style={{ textAlign: 'center', padding: 18 }}>暂无审计记录</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="ui-card stack" style={{ gap: 10 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <h2 style={{ margin: 0, fontSize: 'var(--text-section)' }}>最新企业</h2>
                <Link to="/admin/enterprises" className="co-back-link">
                  全部企业 <ArrowRight size={13} />
                </Link>
              </div>
              <div className="stack" style={{ gap: 8 }}>
                {data.recentEnterprises.map((ent) => (
                  <div key={ent.id} className="ui-card-subtle row" style={{ justifyContent: 'space-between' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600 }}>{ent.name}</div>
                      <div className="muted mono">{ent.slug}</div>
                    </div>
                    <span className={`ui-badge ${ent.status === 'active' ? 'badge-active' : 'badge-danger'}`}>
                      {ent.status === 'active' ? '正常' : '已暂停'}
                    </span>
                  </div>
                ))}
                {data.recentEnterprises.length === 0 && (
                  <p className="muted" style={{ margin: 0, padding: 12, textAlign: 'center' }}>暂无已登记企业</p>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
