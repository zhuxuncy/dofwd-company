import { Building2, Cpu, Plus, Search, Settings, ShieldAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import type { EnterpriseSummary } from '../api/client';
import { getVisibleCompanySections, hasPermission } from '../lib/permissions';

interface PaletteAction {
  key: string;
  label: string;
  hint: string;
  run: () => void;
}

export function CommandPalette({
  open,
  enterprises,
  activeEnterprise,
  onOpenSettings,
  onOpenEmergency,
  onClose,
}: {
  open: boolean;
  enterprises: EnterpriseSummary[];
  activeEnterprise: EnterpriseSummary | null;
  onOpenSettings: () => void;
  onOpenEmergency: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const navigate = useNavigate();

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  if (!open) return null;

  const visible = activeEnterprise ? getVisibleCompanySections(activeEnterprise) : null;
  const canStop = activeEnterprise ? hasPermission(activeEnterprise, 'governance:stop') : false;
  const actions: PaletteAction[] = [
    { key: 'hub', label: '全部 AI 公司', hint: '大厅', run: () => navigate('/app') },
    { key: 'new', label: '创办新 AI 公司', hint: '向导', run: () => navigate('/app/new') },
    ...(activeEnterprise && visible
      ? [
          { key: 'chat', label: `${activeEnterprise.name} · 任务工作台`, hint: 'Task Threads', run: () => navigate(`/app/c/${activeEnterprise.id}`) },
          { key: 'overview', label: `${activeEnterprise.name} · 概览`, hint: '当前公司', run: () => navigate(`/app/c/${activeEnterprise.id}/overview`) },
          { key: 'operating', label: `${activeEnterprise.name} · 经营总览`, hint: '目标授权、S07 复查与 S08 交接', run: () => navigate(`/app/c/${activeEnterprise.id}/operating`) },
          ...(visible.product
            ? [{ key: 'product', label: `${activeEnterprise.name} · 知识与产品`, hint: '档案、证据、知识与记忆', run: () => navigate(`/app/c/${activeEnterprise.id}/product`) }]
            : []),
          ...(visible.campaigns || visible.analytics
            ? [{ key: 'growth', label: `${activeEnterprise.name} · 推广与渠道`, hint: '发布审稿、渠道同步与复盘', run: () => navigate(`/app/c/${activeEnterprise.id}/campaigns`) }]
            : []),
          ...(visible.analytics
            ? [{ key: 'channels', label: `${activeEnterprise.name} · 渠道账号`, hint: '5 大创作者平台同步', run: () => navigate(`/app/c/${activeEnterprise.id}/campaigns?tab=channels`) }]
            : []),
          ...(visible.spaces
            ? [{ key: 'spaces', label: `${activeEnterprise.name} · 文件与草稿`, hint: '个人草稿、素材与 AI 归档', run: () => navigate(`/app/c/${activeEnterprise.id}/spaces`) }]
            : []),
          { key: 'models', label: `${activeEnterprise.name} · 公司模型配置`, hint: '6用途模型池', run: () => navigate(`/app/c/${activeEnterprise.id}/models`) },
          ...(visible.governanceHub
            ? [{ key: 'govhub', label: `${activeEnterprise.name} · 团队与治理`, hint: '成员/预算/审计', run: () => navigate(`/app/c/${activeEnterprise.id}/governance-hub`) }]
            : []),
          ...(canStop
            ? [{ key: 'stop', label: '独立紧急停派 / 人工接管', hint: '⌘.', run: onOpenEmergency }]
            : []),
        ]
      : []),
    ...enterprises
      .filter((e) => e.id !== activeEnterprise?.id)
      .map((ent) => ({
        key: `ent-${ent.id}`,
        label: `切换 AI 公司：${ent.name}`,
        hint: ent.slug,
        run: () => navigate(`/app/c/${ent.id}`),
      })),
    { key: 'settings', label: '偏好设置（外观 / 强调色 / 安全）', hint: '设置', run: onOpenSettings },
  ];

  const q = query.trim().toLowerCase();
  const filtered = q ? actions.filter((a) => a.label.toLowerCase().includes(q) || a.hint.toLowerCase().includes(q)) : actions;

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="快速跳转">
      <div className="modal-panel modal-sm" style={{ padding: 14, gap: 10 }} onClick={(e) => e.stopPropagation()}>
        <div className="row-nowrap" style={{ padding: '4px 8px' }}>
          <Search size={16} className="muted" />
          <input
            autoFocus
            style={{
              flex: 1,
              border: 0,
              background: 'transparent',
              color: 'var(--fg-primary)',
              fontSize: 'var(--text-reading)',
              outline: 'none',
            }}
            placeholder="搜索 AI 公司、模块或快捷操作…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <span className="kbd">Esc</span>
        </div>
        <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 8, maxHeight: 'min(48dvh, 24rem)', overflowY: 'auto' }}>
          {filtered.map((item) => (
            <button
              key={item.key}
              type="button"
              className="shell-nav-link"
              style={{ justifyContent: 'space-between', paddingInline: 12 }}
              onClick={() => {
                onClose();
                item.run();
              }}
            >
              <span className="row-nowrap">
                {item.key === 'stop' ? (
                  <ShieldAlert size={15} style={{ color: 'var(--status-danger)' }} />
                ) : item.key === 'models' ? (
                  <Cpu size={15} />
                ) : item.key === 'settings' ? (
                  <Settings size={15} />
                ) : item.key === 'new' ? (
                  <Plus size={15} />
                ) : (
                  <Building2 size={15} />
                )}
                <span>{item.label}</span>
              </span>
              <span className="muted" style={{ fontSize: 'var(--text-caption)' }}>{item.hint}</span>
            </button>
          ))}
          {filtered.length === 0 && (
            <p className="muted" style={{ margin: 0, padding: '14px 12px', textAlign: 'center' }}>未找到匹配入口</p>
          )}
        </div>
      </div>
    </div>
  );
}
