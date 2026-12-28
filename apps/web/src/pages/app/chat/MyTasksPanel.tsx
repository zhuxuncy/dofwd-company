import {
  ArrowRight,
  Check,
  Compass,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import type {
  AssignableMemberRecord,
  ChatAiRoleSummary,
  MemberTaskPriority,
  MemberTaskQueueResponse,
  MemberTaskRecord,
  MemberTaskStatus,
  UnifiedInboxCategory,
  UnifiedInboxItem,
  UnifiedInboxResponse,
} from '../../../api/client';
import { AppSelect } from '../../../components/AppSelect';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { ToolEmptyState, ToolPageShell, type ToolPageTabItem } from '../../../components/ToolPageShell';

const CATEGORY_META: Record<
  UnifiedInboxCategory,
  { label: string; icon: typeof Compass; badgeCls: string; emptyDesc: string }
> = {
  pending_confirm: {
    label: '待确认',
    icon: Compass,
    badgeCls: 'badge-brand',
    emptyDesc: '定位、分镜、正式过账与 L3 治理确认请求会自动汇总在此。',
  },
  pending_review: {
    label: '待我审校',
    icon: ShieldCheck,
    badgeCls: 'badge-draft',
    emptyDesc: '待独立人工审校或质检签收的交付物会汇总在此。',
  },
  pending_publish: {
    label: '待我外发与回填',
    icon: Send,
    badgeCls: 'badge-active',
    emptyDesc: '已过审待外发及发布后待回填数据的活动会汇总在此。',
  },
  assigned_task: {
    label: '普通派单',
    icon: Check,
    badgeCls: 'badge-muted',
    emptyDesc: '团队成员派发给你的协作事项会汇总在此，可随时编辑或标记完成。',
  },
};

export interface MemberTaskPatchInput {
  title?: string;
  description?: string;
  priority?: MemberTaskPriority;
  assigneeType?: 'human' | 'ai_role';
  assigneeUserId?: string | null;
  assigneeRoleKey?: string | null;
}

export function MyTasksPanel({
  enterpriseId,
  queue,
  inbox,
  members = [],
  aiRoles = [],
  initialTab = 'pending_confirm',
  onRefresh,
  onOpenCreateTask,
  onJumpToItem,
  onUpdateTaskStatus,
  onUpdateTask,
  onDeleteTask,
}: {
  enterpriseId: string;
  queue: MemberTaskQueueResponse | null;
  inbox: UnifiedInboxResponse | null;
  members?: AssignableMemberRecord[];
  aiRoles?: ChatAiRoleSummary[];
  initialTab?: UnifiedInboxCategory | 'assigned_to_me' | 'review_by_me' | 'assigned_by_me' | 'needs_reassign';
  onRefresh: () => Promise<void>;
  onOpenCreateTask: () => void;
  onJumpToItem?: (item: UnifiedInboxItem) => void;
  onUpdateTaskStatus: (taskId: string, status: MemberTaskStatus) => Promise<void>;
  onUpdateTask?: (taskId: string, patch: MemberTaskPatchInput) => Promise<void>;
  onDeleteTask?: (taskId: string) => Promise<void>;
}) {
  const mappedInitial: UnifiedInboxCategory =
    initialTab === 'pending_confirm' ||
    initialTab === 'pending_review' ||
    initialTab === 'pending_publish' ||
    initialTab === 'assigned_task'
      ? initialTab
      : initialTab === 'review_by_me'
        ? 'pending_review'
        : 'assigned_task';

  const [tab, setTab] = useState<UnifiedInboxCategory>(mappedInitial);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editPriority, setEditPriority] = useState<MemberTaskPriority>('normal');
  const [editAssigneeValue, setEditAssigneeValue] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; title: string } | null>(null);
  const base = `/app/c/${enterpriseId}`;

  const taskById = useMemo(() => {
    const map = new Map<string, MemberTaskRecord>();
    for (const t of queue?.assignedToMe.tasks ?? []) map.set(t.id, t);
    for (const t of queue?.assignedByMe.tasks ?? []) map.set(t.id, t);
    return map;
  }, [queue]);

  const counts = inbox?.counts ?? {
    pendingConfirm: 0,
    pendingReview: queue?.counts.reviewByMe ?? 0,
    pendingPublish: 0,
    assignedTask: queue?.counts.assignedToMe ?? 0,
    totalPending: queue?.counts.totalPending ?? 0,
  };

  const bucketItems: UnifiedInboxItem[] = (() => {
    if (inbox) {
      if (tab === 'pending_confirm') return inbox.buckets.pendingConfirm;
      if (tab === 'pending_review') return inbox.buckets.pendingReview;
      if (tab === 'pending_publish') return inbox.buckets.pendingPublish;
      return inbox.buckets.assignedTask;
    }
    if (tab === 'pending_review') {
      return (queue?.reviewByMe.campaigns ?? []).map((c) => ({
        id: `camp:${c.id}`,
        category: 'pending_review',
        title: c.title,
        subtitle: `推广活动 · 渠道 ${c.channel}`,
        campaignId: c.id,
        status: c.status,
        createdAt: c.updatedAt,
      }));
    }
    if (tab === 'assigned_task') {
      return (queue?.assignedToMe.tasks ?? []).map((t) => ({
        id: `task:${t.id}`,
        category: 'assigned_task',
        title: t.title,
        subtitle: `来自：${t.assignerName}`,
        taskId: t.id,
        roomId: t.sourceRoomId,
        messageId: t.sourceMessageId,
        status: t.status,
        createdAt: t.createdAt,
      }));
    }
    return [];
  })();

  async function markTaskDone(taskId: string) {
    setBusyId(taskId);
    try {
      await onUpdateTaskStatus(taskId, 'done');
    } finally {
      setBusyId(null);
    }
  }

  function startEditTask(item: UnifiedInboxItem) {
    if (!item.taskId) return;
    const record = taskById.get(item.taskId);
    setEditingTaskId(item.taskId);
    setEditTitle(record?.title ?? item.title);
    setEditDesc(record?.description ?? '');
    setEditPriority((record?.priority ?? item.priority ?? 'normal') as MemberTaskPriority);
    if (record?.assigneeType === 'ai_role' && record.assigneeRoleKey) {
      setEditAssigneeValue(`ai:${record.assigneeRoleKey}`);
    } else if (record?.assigneeUserId) {
      setEditAssigneeValue(`human:${record.assigneeUserId}`);
    } else if (aiRoles[0]) {
      setEditAssigneeValue(`ai:${aiRoles[0].roleKey}`);
    } else if (members[0]) {
      setEditAssigneeValue(`human:${members[0].userId}`);
    } else {
      setEditAssigneeValue('');
    }
  }

  async function saveEditTask(e: React.FormEvent, taskId: string) {
    e.preventDefault();
    if (!onUpdateTask || !editTitle.trim()) return;
    setBusyId(taskId);
    try {
      const patch: MemberTaskPatchInput = {
        title: editTitle.trim(),
        description: editDesc.trim(),
        priority: editPriority,
      };
      if (editAssigneeValue.startsWith('ai:')) {
        patch.assigneeType = 'ai_role';
        patch.assigneeRoleKey = editAssigneeValue.slice(3);
        patch.assigneeUserId = null;
      } else if (editAssigneeValue.startsWith('human:')) {
        patch.assigneeType = 'human';
        patch.assigneeUserId = editAssigneeValue.slice(6);
        patch.assigneeRoleKey = null;
      }
      await onUpdateTask(taskId, patch);
      setEditingTaskId(null);
    } finally {
      setBusyId(null);
    }
  }

  const ActiveIcon = CATEGORY_META[tab].icon;
  const tabs: ToolPageTabItem[] = [
    { id: 'pending_confirm', label: '待确认', count: counts.pendingConfirm },
    { id: 'pending_review', label: '待我审校', count: counts.pendingReview },
    { id: 'pending_publish', label: '待我外发与回填', count: counts.pendingPublish },
    { id: 'assigned_task', label: '普通派单', count: counts.assignedTask },
  ];

  return (
    <ToolPageShell
      title={counts.totalPending > 0 ? `待我处理（${counts.totalPending}）` : '待我处理'}
      subtitle="统一聚合定位/分镜确认、待我审校、待我外发与回填、以及普通派单；点选直接进入对应任务线程原地处理。"
      tabs={tabs}
      activeTab={tab}
      onTabChange={(next) => setTab(next as UnifiedInboxCategory)}
      tabsLabel="待我处理分类"
      actions={
        <>
          <button
            type="button"
            className="ui-btn ui-btn-secondary"
            onClick={() => void onRefresh()}
          >
            <RefreshCw size={14} /> 刷新
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-primary"
            onClick={onOpenCreateTask}
          >
            <Plus size={14} /> 派发任务
          </button>
        </>
      }
    >
      {bucketItems.length === 0 ? (
        <ToolEmptyState
          icon={<ActiveIcon size={24} />}
          title={`当前「${CATEGORY_META[tab].label}」暂无待处理事项`}
          description={CATEGORY_META[tab].emptyDesc}
          action={
            tab === 'assigned_task' ? (
              <button
                type="button"
                className="ui-btn ui-btn-primary"
                onClick={onOpenCreateTask}
              >
                <Plus size={14} /> 派发任务
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="stack" style={{ gap: 10 }}>
          {bucketItems.map((item) => {
            const meta = CATEGORY_META[item.category];
            const Icon = meta.icon;
            const hasChatTarget = Boolean(item.roomId && onJumpToItem);
            return (
              <div
                key={item.id}
                className="wc-inbox-row"
                onClick={() => {
                  if (hasChatTarget && onJumpToItem) onJumpToItem(item);
                }}
              >
                <div className="wc-task-row-head">
                  <div style={{ minWidth: 0 }}>
                    <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                      <Icon size={14} style={{ color: 'var(--wc-accent)', flex: 'none' }} />
                      <strong style={{ fontSize: 13.5 }}>{item.title}</strong>
                    </div>
                    {item.subtitle && (
                      <div style={{ fontSize: 12, color: 'var(--wc-fg-2)', marginTop: 3 }}>
                        {item.subtitle}
                      </div>
                    )}
                  </div>
                  <span className={`ui-badge ${meta.badgeCls}`}>{meta.label}</span>
                </div>

                <div className="wc-card-actions" onClick={(e) => e.stopPropagation()}>
                  {hasChatTarget && onJumpToItem ? (
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm ui-btn-primary"
                      onClick={() => onJumpToItem(item)}
                    >
                      进入任务线程 <ArrowRight size={13} />
                    </button>
                  ) : item.campaignId ? (
                    <Link to={`${base}/campaigns`} className="ui-btn ui-btn-sm ui-btn-secondary">
                      打开推广活动 <ArrowRight size={13} />
                    </Link>
                  ) : null}
                  {item.category === 'assigned_task' && item.taskId && (
                    <>
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm ui-btn-secondary"
                        disabled={busyId === item.taskId}
                        onClick={() => void markTaskDone(item.taskId!)}
                      >
                        <Check size={13} /> 标记完成
                      </button>
                      {onUpdateTask && (
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-ghost"
                          disabled={busyId === item.taskId}
                          onClick={() =>
                            editingTaskId === item.taskId
                              ? setEditingTaskId(null)
                              : startEditTask(item)
                          }
                        >
                          <Pencil size={13} /> {editingTaskId === item.taskId ? '收起' : '编辑'}
                        </button>
                      )}
                      {onDeleteTask && (
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-ghost"
                          style={{ color: 'var(--status-danger)' }}
                          disabled={busyId === item.taskId}
                          onClick={() => setDeleteTarget({ id: item.taskId!, title: item.title })}
                        >
                          <Trash2 size={13} /> 删除
                        </button>
                      )}
                    </>
                  )}
                </div>

                {item.category === 'assigned_task' && item.taskId && editingTaskId === item.taskId && onUpdateTask && (
                  <form
                    className="ui-card-subtle stack"
                    style={{ gap: 8, marginTop: 8 }}
                    onClick={(e) => e.stopPropagation()}
                    onSubmit={(e) => void saveEditTask(e, item.taskId!)}
                  >
                    <input
                      className="ui-input"
                      required
                      placeholder="任务标题"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                    />
                    <textarea
                      className="ui-textarea"
                      rows={2}
                      placeholder="任务说明（可选）"
                      value={editDesc}
                      onChange={(e) => setEditDesc(e.target.value)}
                    />
                    <div className="grid-2" style={{ gap: 8 }}>
                      <AppSelect
                        value={editPriority}
                        onChange={(v) => setEditPriority(v as MemberTaskPriority)}
                        options={[
                          { value: 'normal', label: '优先级：普通' },
                          { value: 'high', label: '优先级：优先' },
                          { value: 'urgent', label: '优先级：紧急' },
                        ]}
                      />
                      {(aiRoles.length > 0 || members.length > 0) && (
                        <AppSelect
                          value={editAssigneeValue}
                          onChange={setEditAssigneeValue}
                          groups={[
                            ...(aiRoles.length > 0
                              ? [
                                  {
                                    label: 'AI 员工',
                                    options: aiRoles.map((r) => ({
                                      value: `ai:${r.roleKey}`,
                                      label: `AI · ${r.name}`,
                                    })),
                                  },
                                ]
                              : []),
                            ...(members.length > 0
                              ? [
                                  {
                                    label: '真人同事',
                                    options: members.map((m) => ({
                                      value: `human:${m.userId}`,
                                      label: m.displayName,
                                    })),
                                  },
                                ]
                              : []),
                          ]}
                        />
                      )}
                    </div>
                    <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm ui-btn-ghost"
                        disabled={busyId === item.taskId}
                        onClick={() => setEditingTaskId(null)}
                      >
                        取消
                      </button>
                      <button
                        type="submit"
                        className="ui-btn ui-btn-sm ui-btn-primary"
                        disabled={busyId === item.taskId}
                      >
                        {busyId === item.taskId ? '保存中…' : '保存任务'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除协作任务"
        description={`确定删除任务「${deleteTarget?.title ?? ''}」吗？删除后将从双方待办列表中移除。`}
        confirmLabel="确认删除"
        danger
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget || !onDeleteTask) return;
          await onDeleteTask(deleteTarget.id);
        }}
      />
    </ToolPageShell>
  );
}
