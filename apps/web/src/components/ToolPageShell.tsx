import { motion } from 'motion/react';
import type { ReactNode } from 'react';
import { SPRING_SNAPPY } from '../lib/motion';

export interface ToolPageTabItem {
  id: string;
  label: string;
  count?: number;
  alertCount?: number;
  hint?: string;
}

/**
 * Shared layout shell for toolbox sub-pages (Knowledge & Product, Campaigns, etc.)
 * giving a consistent header, underline tabs with counters, and scrollable workspace area.
 */
export function ToolPageShell({
  title,
  subtitle,
  actions,
  tabs,
  activeTab,
  onTabChange,
  tabsLabel = '页面分组',
  children,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  tabs?: readonly ToolPageTabItem[];
  activeTab?: string;
  onTabChange?: (tabId: string) => void;
  tabsLabel?: string;
  children: ReactNode;
}) {
  return (
    <div className="tp-shell">
      <div className="tp-header">
        <div className="tp-header-main">
          <h1 className="tp-title">{title}</h1>
          {subtitle && <p className="tp-subtitle">{subtitle}</p>}
        </div>
        {actions && <div className="tp-header-actions">{actions}</div>}
      </div>

      {tabs && tabs.length > 0 && onTabChange && (
        <div className="tp-tabs" role="tablist" aria-label={tabsLabel}>
          {tabs.map((tab) => {
            const isActive = tab.id === activeTab;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                title={tab.hint}
                className={`tp-tab ${isActive ? 'active' : ''}`}
                onClick={() => onTabChange(tab.id)}
              >
                <span>{tab.label}</span>
                {typeof tab.count === 'number' && (
                  <span className="tp-tab-count">{tab.count}</span>
                )}
                {typeof tab.alertCount === 'number' && tab.alertCount > 0 && (
                  <span className="tp-tab-alert" title={`${tab.alertCount} 项待处理`}>
                    {tab.alertCount}
                  </span>
                )}
                {isActive && (
                  <motion.span
                    className="tp-tab-indicator"
                    layoutId={`tp-tab-indicator-${tabsLabel}`}
                    transition={SPRING_SNAPPY}
                  />
                )}
              </button>
            );
          })}
        </div>
      )}

      <div className="tp-content">{children}</div>
    </div>
  );
}

export function ToolToolbar({
  left,
  right,
}: {
  left?: ReactNode;
  right?: ReactNode;
}) {
  return (
    <div className="tp-toolbar">
      <div className="tp-toolbar-left">{left}</div>
      {right && <div className="tp-toolbar-right">{right}</div>}
    </div>
  );
}

export function ToolEmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="tp-empty">
      <div className="tp-empty-icon">{icon}</div>
      <strong className="tp-empty-title">{title}</strong>
      {description && <p className="tp-empty-desc">{description}</p>}
      {action && <div className="tp-empty-action">{action}</div>}
    </div>
  );
}
