import { Check, Lightbulb, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  createOperatingBacklogApi,
  deleteOperatingBacklogApi,
  listOperatingBacklogApi,
  updateOperatingBacklogApi,
  type OperatingBacklogItemView,
  type OperatingBacklogPriority,
  type OperatingBacklogStatus,
} from '../../../api/client';
import { AppSelect } from '../../../components/AppSelect';
import { AppInput } from '../../../components/form';
import { useToast } from '../../../components/ToastProvider';
import { Segments } from '../../../design-system';

export function OperatingCoordinatorInspector({
  enterpriseId,
  boundGoalId,
  canManage,
  onOpenNewGoal,
  onBacklogChanged,
}: {
  enterpriseId: string;
  boundGoalId: string | null;
  canManage: boolean;
  onOpenNewGoal: () => void;
  onBacklogChanged: (goalId: string) => void;
}) {
  const { notify } = useToast();

  const [backlogFilter, setBacklogFilter] = useState<OperatingBacklogStatus>('queued');
  const [backlogItems, setBacklogItems] = useState<OperatingBacklogItemView[]>([]);
  const [backlogTitle, setBacklogTitle] = useState('');
  const [backlogPriority, setBacklogPriority] = useState<OperatingBacklogPriority>('normal');
  const [backlogBusy, setBacklogBusy] = useState(false);

  const loadBacklog = useCallback(async () => {
    if (!boundGoalId) {
      setBacklogItems([]);
      return;
    }
    try {
      const res = await listOperatingBacklogApi(enterpriseId, boundGoalId);
      setBacklogItems(res.items);
    } catch {
      // Silent refresh error
    }
  }, [enterpriseId, boundGoalId]);

  useEffect(() => {
    void loadBacklog();
  }, [loadBacklog]);

  async function handleAddBacklog(e: React.FormEvent) {
    e.preventDefault();
    if (!boundGoalId || backlogTitle.trim().length < 2) return;
    setBacklogBusy(true);
    try {
      await createOperatingBacklogApi(enterpriseId, boundGoalId, {
        title: backlogTitle.trim(),
        notes: '',
        channel: null,
        priority: backlogPriority,
      });
      setBacklogTitle('');
      setBacklogPriority('normal');
      notify('已贴上选题灵感', 'success');
      await loadBacklog();
      onBacklogChanged(boundGoalId);
    } catch (err) {
      notify(err instanceof Error ? err.message : '添加选题失败', 'error');
    } finally {
      setBacklogBusy(false);
    }
  }

  if (!boundGoalId) {
    return (
      <div className="ohq-artifact-empty">
        <Lightbulb size={22} className="muted" />
        <strong>先创建一个事项</strong>
        <p className="muted">创建事项后，可随时把灵感点子贴进选题板，供下一轮自动采纳。</p>
        {canManage && (
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-primary"
            onClick={onOpenNewGoal}
          >
            <Plus size={12} /> 新建事项
          </button>
        )}
      </div>
    );
  }

  const visibleBacklog = backlogItems.filter((i) => i.status === backlogFilter);

  return (
    <div className="ohq-artifact-content">
      {canManage && (
        <form
          className="row"
          style={{ gap: 6, flexWrap: 'nowrap' }}
          onSubmit={(e) => void handleAddBacklog(e)}
        >
          <AppSelect
            size="sm"
            fitContent
            value={backlogPriority}
            onChange={(v) => setBacklogPriority(v as OperatingBacklogPriority)}
            options={[
              { value: 'high', label: '高优' },
              { value: 'normal', label: '普通' },
              { value: 'low', label: '备选' },
            ]}
            aria-label="选题优先级"
          />
          <AppInput
            size="sm"
            value={backlogTitle}
            onValueChange={setBacklogTitle}
            placeholder="想到点子直接回车贴上…"
            style={{ flex: 1 }}
            maxLength={160}
            disabled={backlogBusy}
          />
          <button
            type="submit"
            className="ui-btn ui-btn-sm ui-btn-primary"
            disabled={backlogBusy || backlogTitle.trim().length < 2}
            aria-label="添加选题"
          >
            <Plus size={13} />
          </button>
        </form>
      )}

      <Segments
        label="筛选选题状态"
        options={[
          {
            id: 'queued',
            label: `待采纳 (${backlogItems.filter((i) => i.status === 'queued').length})`,
          },
          {
            id: 'consumed',
            label: `已采纳 (${backlogItems.filter((i) => i.status === 'consumed').length})`,
          },
          {
            id: 'archived',
            label: `已归档 (${backlogItems.filter((i) => i.status === 'archived').length})`,
          },
        ]}
        value={backlogFilter}
        onChange={setBacklogFilter}
      />

      {visibleBacklog.length === 0 ? (
        <div className="ohq-artifact-empty" style={{ padding: '28px 16px' }}>
          <Lightbulb size={20} className="muted" />
          <p className="muted">当前暂无该状态选题，在上方输入点子即可随手贴上。</p>
        </div>
      ) : (
        <div className="ohq-timeline">
          {visibleBacklog.map((item) => (
            <div key={item.id} className="ohq-pub-row">
              <span style={{ flex: 1, fontSize: 13, lineHeight: 1.5 }}>
                {item.priority === 'high' ? '★ ' : ''}
                {item.title}
              </span>
              {canManage && (
                <span className="row" style={{ gap: 2, flex: 'none' }}>
                  {item.status === 'queued' && (
                    <button
                      type="button"
                      className="ui-btn ui-btn-xs ui-btn-ghost"
                      title="标为已采纳"
                      aria-label="标为已采纳"
                      onClick={() => {
                        void updateOperatingBacklogApi(enterpriseId, item.id, {
                          status: 'consumed',
                        }).then(async () => {
                          await loadBacklog();
                          onBacklogChanged(boundGoalId);
                        });
                      }}
                    >
                      <Check size={13} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="ui-btn ui-btn-xs ui-btn-ghost"
                    title="删除选题"
                    aria-label="删除选题"
                    style={{ color: 'var(--status-danger)' }}
                    onClick={() => {
                      void deleteOperatingBacklogApi(enterpriseId, item.id).then(async () => {
                        await loadBacklog();
                        onBacklogChanged(boundGoalId);
                      });
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
