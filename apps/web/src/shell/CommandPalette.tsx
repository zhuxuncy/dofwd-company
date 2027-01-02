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
          { key: 'operating', label: `${activeEnterprise.name} · AI 公司`, hint: '自主经营工作台、成品审阅与回填', run: () => navigate(`/app/c/${activeEnterprise.id}/operating`) },
          { key: 'works', label: `${activeEnterprise.name} · 作品与资料`, hint: '推广作品、渠道效果、调研文档与产品库', run: () => navigate(`/app/c/${activeEnterprise.id}/works`) },
          { key: 'channels', label: `${activeEnterprise.name} · 渠道与效果`, hint: '创作者渠道同步与真实复盘', run: () => navigate(`/app/c/${activeEnterprise.id}/works?tab=channels`) },
          { key: 'docs', label: `${activeEnterprise.name} · 调研与文档`, hint: '草稿、调研报告与附件归档', run: () => navigate(`/app/c/${activeEnterprise.id}/works?tab=docs`) },
          { key: 'admin', label: `${activeEnterprise.name} · 公司管理`, hint: '公司章程、AI 员工、成员与模型', run: () => navigate(`/app/c/${activeEnterprise.id}/company-admin`) },
          { key: 'models', label: `${activeEnterprise.name} · 模型配置`, hint: '6 用途模型池', run: () => navigate(`/app/c/${activeEnterprise.id}/company-admin?tab=models`) },
          { key: 'chat', label: `${activeEnterprise.name} · 临时对话`, hint: '新建单次问答 / 改稿', run: () => navigate(`/app/c/${activeEnterprise.id}`) },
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
        run: () => navigate(`/app/c/${ent.id}/operating`),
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
