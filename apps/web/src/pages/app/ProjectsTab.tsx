import { ArchiveRestore, Calendar, FolderKanban, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  apiRequest,
  type ControlSnapshot,
  type EnterpriseBudgetResponse,
  type EnterpriseSummary,
  type ProjectRecord,
} from '../../api/client';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ToolEmptyState } from '../../components/ToolPageShell';
import { useToast } from '../../components/ToastProvider';
import { hasPermission } from '../../lib/permissions';

function toDateInputValue(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

export function ProjectsTab({
  enterprise,
  snapshot,
  externalCreateTrigger = 0,
  hideInlineCreateButton = false,
  onRefresh,
}: {
  enterprise: EnterpriseSummary;
  snapshot: ControlSnapshot;
  externalCreateTrigger?: number;
  hideInlineCreateButton?: boolean;
  onRefresh: () => Promise<void>;
}) {
  const { notify } = useToast();
  const canManageProjects = enterprise.role === 'owner' || hasPermission(enterprise, 'budget:manage');
  const [budget, setBudget] = useState<EnterpriseBudgetResponse | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<ProjectRecord | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ProjectRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const seenCreateTriggerRef = useRef(externalCreateTrigger);

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [objective, setObjective] = useState('');
  const [budgetLimit, setBudgetLimit] = useState(10);
  const [targetCount, setTargetCount] = useState(1);
  const [deadline, setDeadline] = useState(() =>
    toDateInputValue(new Date(Date.now() + 30 * 86400_000).toISOString()),
  );
  const [channelsText, setChannelsText] = useState('');
  const [active, setActive] = useState(true);

  async function loadBudget() {
    try {
      const res = await apiRequest<EnterpriseBudgetResponse>(
        `/api/enterprises/${enterprise.id}/budget`,
      );
      setBudget(res);
    } catch {
      setBudget(null);
    }
  }

  useEffect(() => {
    void loadBudget();
  }, [enterprise.id, snapshot.projects.length]);

  useEffect(() => {
    if (externalCreateTrigger !== seenCreateTriggerRef.current) {
      seenCreateTriggerRef.current = externalCreateTrigger;
      openCreate();
    }
  }, [externalCreateTrigger]);

  function openCreate() {
    setEditing(null);
    setCode('');
    setName('');
    setObjective('');
    setBudgetLimit(10);
    setTargetCount(3);
    setDeadline(toDateInputValue(new Date(Date.now() + 30 * 86400_000).toISOString()));
    setChannelsText('wechat, xiaohongshu');
    setActive(true);
    setFormError('');
    setModalOpen(true);
  }

  function openEdit(project: ProjectRecord) {
    setEditing(project);
    setCode(project.code);
    setName(project.name);
    setObjective(project.objective);
    setBudgetLimit(project.budgetLimit);
    setTargetCount(project.targetCount);
    setDeadline(toDateInputValue(project.deadlineAt));
    setChannelsText(project.channelsJson.join(', '));
    setActive(project.active);
    setFormError('');
    setModalOpen(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFormError('');
    const channelsJson = channelsText
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const deadlineAt = new Date(`${deadline}T23:59:59.000Z`).toISOString();

    try {
      if (editing) {
        await apiRequest(`/api/enterprises/${enterprise.id}/projects/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            expectedVersion: editing.version ?? 1,
            name: name.trim(),
            objective: objective.trim(),
            active,
            budgetLimit: Number(budgetLimit),
            targetCount: Number(targetCount),
            deadlineAt,
            channelsJson,
          }),
        });
        notify(`已更新项目 ${name.trim()}`, 'success');
      } else {
        await apiRequest(`/api/enterprises/${enterprise.id}/projects`, {
          method: 'POST',
          body: JSON.stringify({
            code: code.trim().toLowerCase(),
            name: name.trim(),
            objective: objective.trim(),
            active,
            budgetLimit: Number(budgetLimit),
            targetCount: Number(targetCount),
            deadlineAt,
            channelsJson,
          }),
        });
        notify(`已创建项目 ${name.trim()}`, 'success');
      }
      setModalOpen(false);
      await onRefresh();
      await loadBudget();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '保存项目失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleArchiveOrDelete() {
    if (!archiveTarget) return;
    const res = await apiRequest<{ mode: 'deleted' | 'archived'; projectId: string }>(
      `/api/enterprises/${enterprise.id}/projects/${archiveTarget.id}`,
      { method: 'DELETE' },
    );
    notify(
      res.mode === 'deleted'
        ? `已删除空项目「${archiveTarget.name}」`
        : `项目「${archiveTarget.name}」有关联推广活动，已安全归档`,
      'success',
    );
    await onRefresh();
    await loadBudget();
  }

  async function handleUnarchive(project: ProjectRecord) {
    setBusy(true);
    try {
      await apiRequest(`/api/enterprises/${enterprise.id}/projects/${project.id}/unarchive`, {
        method: 'POST',
      });
      notify(`已恢复项目「${project.name}」`, 'success');
      await onRefresh();
      await loadBudget();
    } catch (err) {
      notify(err instanceof Error ? err.message : '恢复项目失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  const displayedProjects = showArchived
    ? snapshot.projects
    : snapshot.projects.filter((p) => !p.archivedAt);
  const budgetByCode = new Map((budget?.projects ?? []).map((p) => [p.projectCode, p]));
  const totalBudget =
    budget?.totals.budgetLimit ?? displayedProjects.reduce((acc, p) => acc + p.budgetLimit, 0);
  const totalRemaining = budget?.totals.remainingUnits ?? totalBudget;
  const totalReconcile = budget?.totals.reconcileUnits ?? 0;
  const uniqueChannels = new Set(displayedProjects.flatMap((p) => p.channelsJson));

  return (
    <div className="stack-lg">
      <div className="tp-stat-bar">
        <div className="tp-stat-group">
          <span className="tp-stat-item">
            推广项目 <strong>{snapshot.projects.length}</strong>
          </span>
          <span className="tp-stat-item">
            规划预算 / 剩余{' '}
            <strong>
              {totalBudget} / {totalRemaining}
            </strong>
          </span>
          <span className="tp-stat-item">
            待对账锁定 <strong>{totalReconcile}</strong>
          </span>
          <span className="tp-stat-item">
            覆盖渠道 <strong>{uniqueChannels.size}</strong>
          </span>
        </div>
        <span className="muted" style={{ fontSize: 12 }}>
          乐观锁版本控制 · 按 taskKey 幂等预占防超支
        </span>
      </div>

      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <label className="row" style={{ gap: 6, fontSize: 12.5, color: 'var(--fg-secondary)', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={showArchived}
            style={{ width: 'auto' }}
            onChange={(e) => setShowArchived(e.target.checked)}
          />
          显示已归档项目
        </label>
        {!hideInlineCreateButton && (
          <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" onClick={openCreate}>
            <Plus size={14} /> 新建项目
          </button>
        )}
      </div>

      {displayedProjects.length === 0 ? (
        <ToolEmptyState
          icon={<FolderKanban size={26} />}
          title="暂无推广项目"
          description="点击「新建项目」创建首个推广范围与预算上限。"
          action={
            <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" onClick={openCreate}>
              <Plus size={14} /> 新建项目
            </button>
          }
        />
      ) : (
        <div className="grid-2">
          {displayedProjects.map((p) => {
            const b = budgetByCode.get(p.code);
            const committed = b?.committedUnits ?? 0;
            const limit = Math.max(p.budgetLimit, 1);
            const pct = Math.min(100, Math.round((committed / limit) * 100));
            const isArchived = Boolean(p.archivedAt);
            return (
              <div key={p.id} className="ui-card stack" style={{ gap: 12, opacity: isArchived ? 0.72 : 1 }}>
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div style={{ minWidth: 0, flex: '1 1 12rem' }}>
                    <div className="row" style={{ gap: 6 }}>
                      <span style={{ fontWeight: 650, fontSize: 'var(--text-reading)' }}>{p.name}</span>
                      {isArchived ? (
                        <span className="ui-badge badge-muted">已归档</span>
                      ) : (
                        <span className={`ui-badge ${p.active ? 'badge-active' : 'badge-muted'}`}>
                          {p.active ? '启用' : '暂停'}
                        </span>
                      )}
                    </div>
                    <div className="muted mono" style={{ fontSize: 'var(--text-caption)' }}>
                      {p.code} · v{p.version ?? 1}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 4, flex: 'none' }}>
                    {isArchived && canManageProjects ? (
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm"
                        disabled={busy}
                        onClick={() => void handleUnarchive(p)}
                      >
                        <ArchiveRestore size={13} /> 恢复
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm ui-btn-ghost"
                          onClick={() => openEdit(p)}
                        >
                          <Pencil size={13} /> 编辑
                        </button>
                        {canManageProjects && (
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm ui-btn-ghost"
                            style={{ color: 'var(--status-danger)' }}
                            onClick={() => setArchiveTarget(p)}
                          >
                            <Trash2 size={13} /> 归档/删除
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <p className="secondary" style={{ margin: 0, fontSize: 'var(--text-support)' }}>
                  {p.objective}
                </p>

                <div className="ui-card-subtle stack" style={{ gap: 6 }}>
                  <div className="row" style={{ justifyContent: 'space-between', fontSize: 'var(--text-caption)' }}>
                    <span>
                      预算占用 <strong>{committed}</strong> / {p.budgetLimit}（目标 {p.targetCount}）
                    </span>
                    <span className="muted">剩余 {b?.remainingUnits ?? p.budgetLimit}</span>
                  </div>
                  <div
                    style={{
                      width: '100%',
                      height: 6,
                      borderRadius: 999,
                      background: 'var(--border-subtle)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${pct}%`,
                        height: '100%',
                        borderRadius: 999,
                        background:
                          (b?.reconcileUnits ?? 0) > 0 ? 'var(--status-warn)' : 'var(--brand-primary)',
                        transition: 'width 200ms ease',
                      }}
                    />
                  </div>
                  <div className="muted" style={{ fontSize: 'var(--text-mini)' }}>
                    已预占 {b?.reservedUnits ?? 0} · 已结算 {b?.settledUnits ?? 0} · 待对账 {b?.reconcileUnits ?? 0}
                  </div>
                </div>

                <div className="row" style={{ justifyContent: 'space-between', paddingTop: 2 }}>
                  <div className="row" style={{ gap: 5, flexWrap: 'wrap' }}>
                    {p.channelsJson.map((ch) => (
                      <span key={ch} className="ui-badge badge-brand">
                        {ch}
                      </span>
                    ))}
                  </div>
                  <span className="muted row-nowrap" style={{ fontSize: 'var(--text-caption)', gap: 4 }}>
                    <Calendar size={13} />
                    {new Date(p.deadlineAt).toLocaleDateString('zh-CN')}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {modalOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setModalOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label={editing ? '编辑推广项目' : '新建推广项目'}
        >
          <form
            className="modal-panel is-structured"
            style={{ width: 'min(42rem, calc(100vw - 2rem))' }}
            onSubmit={handleSave}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h2 style={{ margin: 0, fontSize: 'var(--text-title)' }}>
                {editing ? `编辑项目：${editing.name}` : '新建推广项目'}
              </h2>
              <button
                type="button"
                className="ui-btn ui-btn-ghost ui-btn-icon"
                aria-label="关闭弹窗"
                onClick={() => setModalOpen(false)}
              >
                <X size={18} />
              </button>
            </div>

            <div className="modal-body">
              {formError && <div className="alert-box alert-error">{formError}</div>}
              <div className="grid-2">
                <label className="ui-label">
                  项目代码
                  <input
                    className="ui-input mono"
                    required
                    disabled={Boolean(editing)}
                    placeholder="robot-demo-q2"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                  />
                </label>
                <label className="ui-label">
                  项目名称
                  <input
                    className="ui-input"
                    required
                    placeholder="巡检机器人 Q2 推广"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
              </div>
              <label className="ui-label">
                推广目标
                <textarea
                  className="ui-textarea"
                  rows={3}
                  required
                  placeholder="例如：面向工业园区获取 20 条有效试用线索"
                  value={objective}
                  onChange={(e) => setObjective(e.target.value)}
                />
              </label>
              <div className="grid-3">
                <label className="ui-label">
                  预算上限
                  <input
                    className="ui-input"
                    type="number"
                    min={1}
                    required
                    value={budgetLimit}
                    onChange={(e) => setBudgetLimit(Number(e.target.value))}
                  />
                </label>
                <label className="ui-label">
                  目标数
                  <input
                    className="ui-input"
                    type="number"
                    min={1}
                    required
                    value={targetCount}
                    onChange={(e) => setTargetCount(Number(e.target.value))}
                  />
                </label>
                <label className="ui-label">
                  截止日期
                  <input
                    className="ui-input"
                    type="date"
                    required
                    value={deadline}
                    onChange={(e) => setDeadline(e.target.value)}
                  />
                </label>
              </div>
              <label className="ui-label">
                渠道标识（逗号分隔）
                <input
                  className="ui-input"
                  placeholder="wechat, xiaohongshu, zhihu"
                  value={channelsText}
                  onChange={(e) => setChannelsText(e.target.value)}
                />
              </label>
              <label className="row" style={{ fontSize: 'var(--text-caption)', color: 'var(--fg-secondary)' }}>
                <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
                项目当前处于启用状态
              </label>
            </div>

            <div className="modal-footer">
              <button type="button" className="ui-btn ui-btn-sm" onClick={() => setModalOpen(false)}>
                取消
              </button>
              <button type="submit" className="ui-btn ui-btn-sm ui-btn-primary" disabled={busy}>
                {busy ? '保存中…' : editing ? '保存修改' : '创建项目'}
              </button>
            </div>
          </form>
        </div>
      )}
      <ConfirmDialog
        open={Boolean(archiveTarget)}
        title={`归档或删除项目「${archiveTarget?.name ?? ''}」`}
        description="若该项目下没有任何推广活动，将直接彻底删除；若已有关联推广活动，将自动转为安全归档以保留历史记录，随时可勾选「显示已归档项目」恢复。"
        confirmLabel="确认执行"
        danger
        onClose={() => setArchiveTarget(null)}
        onConfirm={handleArchiveOrDelete}
      />
    </div>
  );
}
