import { Check, ChevronsUpDown, LayoutGrid, PanelLeft, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { EnterpriseSummary } from '../api/client';
import { CompanyEmblem } from '../components/BrandMarks';

export function EnterpriseSwitcher({
  enterprises,
  activeEnterprise,
  collapsed,
  onExpand,
  onNavigate,
}: {
  enterprises: EnterpriseSummary[];
  activeEnterprise: EnterpriseSummary;
  collapsed: boolean;
  onExpand: () => void;
  onNavigate?: () => void;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (collapsed) {
    return (
      <div className="shell-brand-expand">
        <span className="shell-brand-expand-mark" aria-hidden="true">
          <CompanyEmblem template={activeEnterprise.template} size={28} logoUrl={activeEnterprise.logoUrl} />
        </span>
        <button
          type="button"
          className="shell-brand-expand-icon"
          title="展开侧栏 (⌘\ / ⌘B)"
          aria-label="展开侧栏"
          onClick={onExpand}
        >
          <PanelLeft size={18} />
        </button>
      </div>
    );
  }

  return (
    <div ref={wrapRef} className="switcher-wrap">
      <button
        type="button"
        className="switcher-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <CompanyEmblem template={activeEnterprise.template} size={24} logoUrl={activeEnterprise.logoUrl} />
        <span className="switcher-name">{activeEnterprise.name}</span>
        <ChevronsUpDown size={14} className="muted" style={{ flex: 'none' }} />
      </button>

      {open && (
        <div className="switcher-menu" role="menu" aria-label="切换 AI 公司">
          <div className="switcher-section-label">我的 AI 公司</div>
          <div className="switcher-list">
            {enterprises.map((ent) => {
              const isCurrent = ent.id === activeEnterprise.id;
              return (
                <button
                  key={ent.id}
                  type="button"
                  role="menuitem"
                  className={`switcher-item ${isCurrent ? 'active' : ''}`}
                  onClick={() => {
                    setOpen(false);
                    onNavigate?.();
                    navigate(`/app/c/${ent.id}`);
                  }}
                >
                  <CompanyEmblem template={ent.template} size={22} logoUrl={ent.logoUrl} />
                  <span className="switcher-name">{ent.name}</span>
                  {isCurrent && <Check size={14} style={{ color: 'var(--brand-primary)', flex: 'none' }} />}
                </button>
              );
            })}
          </div>
          <div className="switcher-divider" />
          <button
            type="button"
            role="menuitem"
            className="switcher-item"
            onClick={() => {
              setOpen(false);
              onNavigate?.();
              navigate('/app/new');
            }}
          >
            <Plus size={15} />
            <span>创办新 AI 公司</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="switcher-item"
            onClick={() => {
              setOpen(false);
              onNavigate?.();
              navigate('/app');
            }}
          >
            <LayoutGrid size={15} />
            <span>返回全部 AI 公司</span>
          </button>
        </div>
      )}
    </div>
  );
}
