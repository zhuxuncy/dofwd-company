import {
  Activity,
  Archive,
  Check,
  CheckSquare,
  ChevronDown,
  Cpu,
  FolderKanban,
  Lock,
  Megaphone,
  MessageSquare,
  Package,
  PanelLeft,
  Pencil,
  Pin,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { motion } from 'motion/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import type {
  EnterpriseSummary,
  TaskThreadSummary,
  UserInfo,
} from '../../../api/client';
import { AnimatedNumber, SPRING_PANEL } from '../../../lib/motion';
import { getVisibleCompanySections } from '../../../lib/permissions';
import { EnterpriseSwitcher } from '../../../shell/EnterpriseSwitcher';

interface ToolboxItem {
  key: string;
  label: string;
  to: string;
  active: boolean;
  icon: typeof Package;
}

type ThreadScopeFilter = 'all' | 'private' | 'team';

const SCOPE_LABELS: Record<ThreadScopeFilter, string> = {
  all: '全部',
  private: '仅自己',
  team: '团队共享',
};

const SCOPE_OPTIONS: ThreadScopeFilter[] = ['all', 'private', 'team'];

export function ChatSidebar({
  user,
  enterprises,
  activeEnterprise,
  threads,
  activeThreadId,
  showingTasks,
  activeSubSegment,
  pendingTasksCount,
  mobileOpen,
  collapsed,
  width,
  dragging,
  creatingThread,
  onToggleCollapse,
  onCloseMobile,
  onCreateThread,
  onSelectThread,
  onRenameThread,
  onTogglePinThread,
  onToggleVisibilityThread,
  onArchiveThread,
  onOpenTasks,
  onOpenPalette,
  onOpenSettings,
}: {
  user: UserInfo;
  enterprises: EnterpriseSummary[];
  activeEnterprise: EnterpriseSummary;
  threads: TaskThreadSummary[];
  activeThreadId: string | null;
  showingTasks: boolean;
  activeSubSegment: string;
  pendingTasksCount: number;
  mobileOpen: boolean;
  collapsed: boolean;
  width: number;
  dragging: boolean;
  creatingThread?: boolean;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
  onCreateThread: () => void;
  onSelectThread: (thread: TaskThreadSummary) => void;
  onRenameThread: (thread: TaskThreadSummary) => void;
  onTogglePinThread: (thread: TaskThreadSummary) => void;
  onToggleVisibilityThread: (thread: TaskThreadSummary) => void;
  onArchiveThread: (thread: TaskThreadSummary) => void;
  onOpenTasks: () => void;
  onOpenPalette: () => void;
  onOpenSettings: () => void;
}) {
  const [filterScope, setFilterScope] = useState<ThreadScopeFilter>('all');
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const scopeWrapRef = useRef<HTMLDivElement>(null);

  const isRail = collapsed && !mobileOpen;

  useEffect(() => {
    if (isRail && scopeMenuOpen) setScopeMenuOpen(false);
  }, [isRail, scopeMenuOpen]);

  useEffect(() => {
    if (!scopeMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (scopeWrapRef.current?.contains(e.target as Node)) return;
      setScopeMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setScopeMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [scopeMenuOpen]);

  const base = `/app/c/${activeEnterprise.id}`;
  const visible = getVisibleCompanySections(activeEnterprise);
  const inToolView = activeSubSegment !== '';
  const isProductActive = activeSubSegment === 'product' || activeSubSegment === 'evidence';
  const isGrowthActive =
    activeSubSegment === 'campaigns' ||
    activeSubSegment === 'projects' ||
    activeSubSegment === 'analytics';
  const isSpacesActive = activeSubSegment === 'spaces';
  const isModelsActive = activeSubSegment === 'models';
  const isGovernanceActive =
    activeSubSegment === 'governance-hub' ||
    activeSubSegment === 'team' ||
    activeSubSegment === 'operations' ||
    activeSubSegment === 'governance' ||
    activeSubSegment === 'audit';

  const toolboxItems = useMemo<ToolboxItem[]>(() => {
    const items: ToolboxItem[] = [
      { key: 'operating', label: '经营总览', to: `${base}/operating`, active: activeSubSegment === 'operating', icon: Activity },
    ];
    if (visible.product) {
      items.push({ key: 'product', label: '知识与产品', to: `${base}/product`, active: isProductActive, icon: Package });
    }
    if (visible.campaigns || visible.analytics) {
      const growthTo = visible.campaigns ? `${base}/campaigns` : `${base}/campaigns?tab=channels`;
      items.push({ key: 'growth', label: '推广与渠道', to: growthTo, active: isGrowthActive, icon: Megaphone });
    }
    if (visible.spaces) {
      items.push({ key: 'spaces', label: '文件与草稿', to: `${base}/spaces`, active: isSpacesActive, icon: FolderKanban });
    }
    items.push({ key: 'models', label: '公司模型', to: `${base}/models`, active: isModelsActive, icon: Cpu });
    if (visible.governanceHub) {
      items.push({ key: 'governance', label: '团队治理', to: `${base}/governance-hub`, active: isGovernanceActive, icon: ShieldCheck });
    }
    return items;
  }, [
    base,
    activeSubSegment,
    visible.product,
    visible.campaigns,
    visible.spaces,
    visible.analytics,
    visible.governanceHub,
    isProductActive,
    isGrowthActive,
    isSpacesActive,
    isModelsActive,
    isGovernanceActive,
  ]);

  const filteredThreads = useMemo(() => {
    if (filterScope === 'all') return threads;
    return threads.filter((t) => t.visibility === filterScope);
  }, [threads, filterScope]);

  const targetWidth = isRail ? 56 : width;

  return (
    <motion.aside
      className={`wc-sidebar ${mobileOpen ? 'is-open' : ''} ${isRail ? 'is-collapsed' : ''} ${dragging ? 'is-dragging' : ''}`}
      aria-label="任务工作台导航"
      initial={false}
      animate={mobileOpen ? undefined : { width: targetWidth }}
      transition={dragging ? { duration: 0 } : SPRING_PANEL}
      style={{ flexBasis: mobileOpen ? undefined : targetWidth }}
    >
      <div className="wc-sidebar-top">
        <div className={`wc-sidebar-brand-bar ${isRail ? 'is-rail' : ''}`}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <EnterpriseSwitcher
              enterprises={enterprises}
              activeEnterprise={activeEnterprise}
              collapsed={isRail}
              onExpand={() => {
                if (isRail) onToggleCollapse();
              }}
              onNavigate={onCloseMobile}
            />
          </div>
          {!mobileOpen && !isRail && (
            <button
              type="button"
              className="wc-icon-toggle"
              title="折叠侧栏 (⌘B)"
              aria-label="折叠侧栏"
              onClick={onToggleCollapse}
            >
              <PanelLeft size={16} />
            </button>
          )}
        </div>

        <button
          type="button"
          className={isRail ? 'wc-rail-btn' : 'ui-btn ui-btn-primary wc-new-chat-btn'}
          disabled={creatingThread}
          title="新建对话"
          aria-label="新建对话"
          onClick={() => {
            onCreateThread();
            onCloseMobile();
          }}
        >
          <Plus size={15} />
          {!isRail && <span>{creatingThread ? '正在新建…' : '新建对话'}</span>}
        </button>

        {isRail ? (
          <button
            type="button"
            className="wc-rail-btn"
            title="快速跳转或搜索 (⌘K)"
            aria-label="快速跳转或搜索"
            onClick={onOpenPalette}
          >
            <Search size={15} />
          </button>
        ) : (
          <button type="button" className="wc-search-btn" onClick={onOpenPalette}>
            <Search size={13} />
            <span style={{ flex: 1, textAlign: 'left' }}>快速跳转或搜索…</span>
            <span className="kbd">⌘K</span>
          </button>
        )}

        <nav className="wc-sidebar-nav-list" aria-label="主导航">
          <button
            type="button"
            className={
              isRail
                ? `wc-rail-btn ${!inToolView && showingTasks ? 'active' : ''}`
                : `wc-nav-item ${!inToolView && showingTasks ? 'active' : ''}`
            }
            title="待我处理"
            aria-label="待我处理"
            onClick={() => {
              onOpenTasks();
              onCloseMobile();
            }}
          >
            <CheckSquare size={15} style={{ flex: 'none' }} />
            {!isRail && (
              <>
                <span className="wc-nav-item-label">待我处理</span>
                {pendingTasksCount > 0 && (
                  <AnimatedNumber value={pendingTasksCount} className="wc-badge-dot is-mention" />
                )}
              </>
            )}
            {isRail && pendingTasksCount > 0 && <span className="wc-rail-dot is-mention" aria-hidden="true" />}
          </button>

          {toolboxItems.map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.key}
                to={item.to}
                title={item.label}
                aria-label={item.label}
                className={
                  isRail
                    ? `wc-rail-btn ${item.active ? 'active' : ''}`
                    : `wc-nav-item ${item.active ? 'active' : ''}`
                }
                onClick={onCloseMobile}
              >
                <Icon size={15} style={{ flex: 'none' }} />
                {!isRail && <span className="wc-nav-item-label">{item.label}</span>}
              </Link>
            );
          })}
        </nav>
      </div>

      <div className="wc-sidebar-scroll">
        {isRail && filteredThreads.length > 0 && <div className="wc-rail-sep" aria-hidden="true" />}

        <div className="wc-section">
          {!isRail && (
            <div className="wc-section-head">
              <span>对话记录</span>
              <div className="wc-scope-wrap" ref={scopeWrapRef}>
                <button
                  type="button"
                  className="wc-scope-trigger"
                  aria-haspopup="listbox"
                  aria-expanded={scopeMenuOpen}
                  aria-label="筛选对话可见范围"
                  onClick={() => setScopeMenuOpen((v) => !v)}
                >
                  <span>{SCOPE_LABELS[filterScope]}</span>
                  <ChevronDown size={12} />
                </button>
                {scopeMenuOpen && (
                  <div className="wc-scope-menu" role="listbox" aria-label="对话可见范围">
                    {SCOPE_OPTIONS.map((scope) => {
                      const selected = filterScope === scope;
                      return (
                        <button
                          key={scope}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          className={`wc-scope-option ${selected ? 'is-selected' : ''}`}
                          onClick={() => {
                            setFilterScope(scope);
                            setScopeMenuOpen(false);
                          }}
                        >
                          <span>{SCOPE_LABELS[scope]}</span>
                          {selected && <Check size={12} />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {filteredThreads.length === 0 && !isRail && (
            <div className="muted" style={{ fontSize: 12, padding: '8px 8px', lineHeight: 1.5 }}>
              {filterScope === 'all'
                ? '暂无对话记录，点击上方「新建对话」开始。'
                : `暂无「${SCOPE_LABELS[filterScope]}」对话。`}
            </div>
          )}

          {filteredThreads.map((thread) => {
            const isActive = !inToolView && !showingTasks && activeThreadId === thread.id;
            const isOwnerOrAdmin =
              activeEnterprise.role === 'owner' ||
              activeEnterprise.role === 'admin' ||
              thread.ownerUserId === user.id;
            return (
              <div key={thread.id} className={`wc-thread-row ${isActive ? 'is-active' : ''}`}>
                <button
                  type="button"
                  title={thread.title}
                  aria-label={thread.title}
                  className={
                    isRail
                      ? `wc-rail-btn ${isActive ? 'active' : ''}`
                      : `wc-nav-item ${isActive ? 'active' : ''}`
                  }
                  style={isRail ? undefined : { flex: 1, minWidth: 0 }}
                  onClick={() => {
                    onSelectThread(thread);
                    onCloseMobile();
                  }}
                >
                  {thread.visibility === 'team' ? (
                    <Users size={14} style={{ flex: 'none' }} />
                  ) : (
                    <MessageSquare size={14} style={{ flex: 'none' }} />
                  )}
                  {!isRail && (
                    <>
                      <span
                        className="wc-nav-item-label"
                        style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      >
                        {thread.pinnedAt ? '· ' : ''}
                        {thread.title}
                      </span>
                      {thread.visibility === 'private' && (
                        <Lock size={11} style={{ flex: 'none', opacity: 0.55 }} aria-label="仅自己" />
                      )}
                    </>
                  )}
                </button>
                {!isRail && isOwnerOrAdmin && (
                  <div className="wc-thread-actions">
                    <button
                      type="button"
                      className="wc-icon-toggle"
                      title={thread.pinnedAt ? '取消置顶' : '置顶'}
                      aria-label={thread.pinnedAt ? '取消置顶' : '置顶'}
                      onClick={(e) => {
                        e.stopPropagation();
                        onTogglePinThread(thread);
                      }}
                    >
                      <Pin size={12} style={{ opacity: thread.pinnedAt ? 1 : 0.45 }} />
                    </button>
                    <button
                      type="button"
                      className="wc-icon-toggle"
                      title="重命名"
                      aria-label="重命名"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRenameThread(thread);
                      }}
                    >
                      <Pencil size={12} />
                    </button>
                    <button
                      type="button"
                      className="wc-icon-toggle"
                      title={thread.visibility === 'team' ? '转为私有' : '共享给团队'}
                      aria-label={thread.visibility === 'team' ? '转为私有' : '共享给团队'}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleVisibilityThread(thread);
                      }}
                    >
                      {thread.visibility === 'team' ? <Lock size={12} /> : <Users size={12} />}
                    </button>
                    <button
                      type="button"
                      className="wc-icon-toggle"
                      title="归档对话"
                      aria-label="归档对话"
                      onClick={(e) => {
                        e.stopPropagation();
                        onArchiveThread(thread);
                      }}
                    >
                      <Archive size={12} />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="wc-sidebar-foot">
        <button
          type="button"
          className={isRail ? 'wc-rail-btn' : 'wc-user-bar'}
          title="打开偏好设置"
          aria-label="打开偏好设置"
          onClick={() => {
            onOpenSettings();
            onCloseMobile();
          }}
        >
          <span className="wc-user-avatar" aria-hidden="true">
            {(user.displayName || user.email || '?').slice(0, 1).toUpperCase()}
          </span>
          {!isRail && (
            <>
              <span className="wc-user-meta">
                <strong>{user.displayName}</strong>
                <span>{user.email}</span>
              </span>
              <Settings size={14} style={{ flex: 'none', opacity: 0.65 }} />
            </>
          )}
        </button>
      </div>
    </motion.aside>
  );
}
