import {
  Archive,
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  FolderKanban,
  Lock,
  MessageSquare,
  PanelLeft,
  Pencil,
  Pin,
  Plus,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { motion } from 'motion/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import type {
  EnterpriseSummary,
  OperatingGoalSummary,
  TaskThreadSummary,
  UserInfo,
} from '../../../api/client';
import { AnimatedNumber, SPRING_PANEL } from '../../../lib/motion';
import { getVisibleCompanySections } from '../../../lib/permissions';
import { EnterpriseSwitcher } from '../../../shell/EnterpriseSwitcher';
import { computeGoalStatusIndicator } from '../operating-hub/hq-helpers';

interface ToolboxItem {
  key: string;
  label: string;
  to: string;
  active: boolean;
  badgeCount?: number;
  icon: typeof Building2;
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
  operatingGoals,
  activeOperatingGoalId,
  pendingPublishCount,
  threads,
  activeThreadId,
  activeSubSegment,
  pendingTasksCount,
  canStop,
  mobileOpen,
  collapsed,
  width,
  dragging,
  creatingThread,
  onToggleCollapse,
  onCloseMobile,
  onCreateOperatingGoal,
  onCreateThread,
  onSelectThread,
  onRenameThread,
  onTogglePinThread,
  onToggleVisibilityThread,
  onArchiveThread,
  onOpenEmergency,
  onOpenPalette,
  onOpenSettings,
}: {
  user: UserInfo;
  enterprises: EnterpriseSummary[];
  activeEnterprise: EnterpriseSummary;
  operatingGoals: OperatingGoalSummary[];
  activeOperatingGoalId: string | null;
  pendingPublishCount: number;
  threads: TaskThreadSummary[];
  activeThreadId: string | null;
  activeSubSegment: string;
  pendingTasksCount: number;
  canStop: boolean;
  mobileOpen: boolean;
  collapsed: boolean;
  width: number;
  dragging: boolean;
  creatingThread?: boolean;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
  onCreateOperatingGoal: () => void;
  onCreateThread: () => void;
  onSelectThread: (thread: TaskThreadSummary) => void;
  onRenameThread: (thread: TaskThreadSummary) => void;
  onTogglePinThread: (thread: TaskThreadSummary) => void;
  onToggleVisibilityThread: (thread: TaskThreadSummary) => void;
  onArchiveThread: (thread: TaskThreadSummary) => void;
  onOpenEmergency: () => void;
  onOpenPalette: () => void;
  onOpenSettings: () => void;
}) {
  const [filterScope, setFilterScope] = useState<ThreadScopeFilter>('all');
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const [chatsExpanded, setChatsExpanded] = useState(activeSubSegment === '');
  const scopeWrapRef = useRef<HTMLDivElement>(null);

  const isRail = collapsed && !mobileOpen;
  const canCreateGoal = activeEnterprise.role === 'owner' || activeEnterprise.role === 'admin';

  useEffect(() => {
    if (activeSubSegment === '') setChatsExpanded(true);
  }, [activeSubSegment]);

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
  const isWorksActive =
    activeSubSegment === 'works' ||
    activeSubSegment === 'campaigns' ||
    activeSubSegment === 'analytics' ||
    activeSubSegment === 'spaces' ||
    activeSubSegment === 'product' ||
    activeSubSegment === 'evidence';
  const isAdminActive =
    activeSubSegment === 'company-admin' ||
    activeSubSegment === 'governance-hub' ||
    activeSubSegment === 'models' ||
    activeSubSegment === 'team' ||
    activeSubSegment === 'operations' ||
    activeSubSegment === 'governance' ||
    activeSubSegment === 'projects' ||
    activeSubSegment === 'audit';

  const toolboxItems = useMemo<ToolboxItem[]>(() => {
    const items: ToolboxItem[] = [
      {
        key: 'operating',
        label: 'AI 公司',
        to: `${base}/operating`,
        active: activeSubSegment === 'operating',
        badgeCount: pendingTasksCount,
        icon: Building2,
      },
    ];
    if (visible.campaigns || visible.analytics || visible.spaces || visible.product) {
      items.push({
        key: 'works',
        label: '作品与资料',
        to: `${base}/works`,
        active: isWorksActive,
        icon: FolderKanban,
      });
    }
    items.push({
      key: 'company-admin',
      label: '公司管理',
      to: `${base}/company-admin`,
      active: isAdminActive,
      icon: ShieldCheck,
    });
    return items;
  }, [
    base,
    activeSubSegment,
    pendingTasksCount,
    visible.campaigns,
    visible.analytics,
    visible.spaces,
    visible.product,
    isWorksActive,
    isAdminActive,
  ]);

  const filteredThreads = useMemo(() => {
    if (filterScope === 'all') return threads;
    return threads.filter((t) => t.visibility === filterScope);
  }, [threads, filterScope]);

  const activeGoals = useMemo(
    () => operatingGoals.filter((g) => g.status !== 'archived'),
    [operatingGoals],
  );

  const effectiveGoalId = useMemo(() => {
    if (activeSubSegment !== 'operating') return null;
    if (activeOperatingGoalId) return activeOperatingGoalId;
    const awaiting = activeGoals.find(
      (g) => g.status === 'active' && (g.nodeCounts.awaitingHuman > 0 || g.nextActionState === 'awaiting_human'),
    );
    return awaiting?.id ?? activeGoals.find((g) => g.status === 'active')?.id ?? activeGoals[0]?.id ?? null;
  }, [activeSubSegment, activeOperatingGoalId, activeGoals]);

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
          disabled={!canCreateGoal && creatingThread}
          title={canCreateGoal ? '下达新事项给 AI 公司' : '新建临时对话'}
          aria-label={canCreateGoal ? '下达新事项' : '新建临时对话'}
          onClick={() => {
            if (canCreateGoal) {
              onCreateOperatingGoal();
            } else {
              onCreateThread();
            }
            onCloseMobile();
          }}
        >
          <Plus size={15} />
          {!isRail && <span>{canCreateGoal ? '下达新事项' : creatingThread ? '正在新建…' : '新建对话'}</span>}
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
          {toolboxItems.map((item) => {
            const Icon = item.icon;
            const count = item.badgeCount ?? 0;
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
                {!isRail && (
                  <>
                    <span className="wc-nav-item-label">{item.label}</span>
                    {count > 0 && (
                      <AnimatedNumber value={count} className="wc-badge-dot is-mention" />
                    )}
                  </>
                )}
                {isRail && count > 0 && <span className="wc-rail-dot is-mention" aria-hidden="true" />}
              </Link>
            );
          })}
        </nav>
      </div>

      <div className="wc-sidebar-scroll">
        {/* Primary Codex-style OPC Initiatives List */}
        {!isRail && (
          <div className="wc-section">
            <div className="wc-section-head">
              <span>进行中事项</span>
              {activeGoals.length > 0 && (
                <span className="muted" style={{ fontSize: 11, fontWeight: 500 }}>
                  {activeGoals.length}
                </span>
              )}
            </div>

            {activeGoals.length === 0 ? (
              <div className="muted" style={{ fontSize: 12, padding: '6px 8px', lineHeight: 1.5 }}>
                暂无运转事项，点击上方「下达新事项」开局。
              </div>
            ) : (
              activeGoals.map((goal, idx) => {
                const isSelected = effectiveGoalId === goal.id;
                const ind = computeGoalStatusIndicator(
                  goal,
                  idx === 0 ? pendingPublishCount : 0,
                );
                return (
                  <Link
                    key={goal.id}
                    to={`${base}/operating/${goal.id}`}
                    className={`wc-goal-item ${isSelected ? 'active' : ''}`}
                    title={`${goal.title} · ${ind.shortLabel}`}
                    onClick={onCloseMobile}
                  >
                    <span className={`wc-goal-dot is-${ind.tone}`} aria-hidden="true" />
                    <span className="wc-goal-meta">
                      <span className="wc-goal-title">{goal.title}</span>
                      <span className="wc-goal-sub">{ind.shortLabel}</span>
                    </span>
                  </Link>
                );
              })
            )}
          </div>
        )}

        {isRail && filteredThreads.length > 0 && <div className="wc-rail-sep" aria-hidden="true" />}

        {/* Secondary Collapsible Ad-Hoc Chats Section */}
        <div className="wc-section">
          {!isRail && (
            <div className="wc-section-head">
              <button
                type="button"
                className="wc-collapse-head-btn"
                aria-expanded={chatsExpanded}
                onClick={() => setChatsExpanded((v) => !v)}
              >
                {chatsExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <span>临时对话 ({filteredThreads.length})</span>
              </button>

              <div className="row" style={{ gap: 4 }}>
                {chatsExpanded && (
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
                )}
                <button
                  type="button"
                  className="wc-icon-toggle"
                  disabled={creatingThread}
                  title="新建临时对话（随手问 / 拖附件）"
                  aria-label="新建临时对话"
                  onClick={() => {
                    setChatsExpanded(true);
                    onCreateThread();
                    onCloseMobile();
                  }}
                >
                  <Plus size={13} />
                </button>
              </div>
            </div>
          )}

          {(isRail || chatsExpanded) && (
            <>
              {filteredThreads.length === 0 && !isRail && (
                <div className="muted" style={{ fontSize: 12, padding: '6px 8px', lineHeight: 1.5 }}>
                  暂无临时对话，点右侧 + 可随手问答或拖文件。
                </div>
              )}

              {filteredThreads.map((thread) => {
                const isActive = !inToolView && activeThreadId === thread.id;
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
            </>
          )}
        </div>
      </div>

      <div className="wc-sidebar-foot" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {canStop && (
          <button
            type="button"
            className={isRail ? 'wc-rail-btn' : 'wc-nav-item'}
            style={{ color: 'var(--status-danger)' }}
            title="独立紧急停派 / 人工接管 (⌘.)"
            aria-label="独立紧急停派"
            onClick={() => {
              onOpenEmergency();
              onCloseMobile();
            }}
          >
            <ShieldAlert size={14} style={{ flex: 'none' }} />
            {!isRail && (
              <>
                <span className="wc-nav-item-label">紧急停派</span>
                <span className="kbd" style={{ fontSize: 11 }}>⌘.</span>
              </>
            )}
          </button>
        )}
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
