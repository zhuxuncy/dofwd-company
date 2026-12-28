import { Check, Film, Quote, X } from 'lucide-react';
import { useState } from 'react';
import { useToast } from '../../../components/ToastProvider';
import {
  generateShotCandidateApi,
  startVideoRenderApi,
  synthesizeProjectSpeechApi,
  transcribeProjectAudioApi,
} from './api';
import type { PreparedVideoAction } from './types';

export function VideoActionTray({
  enterpriseId,
  quotedShot,
  preparedActions,
  onClearQuote,
  onDismissPrepared,
  onOpenProject,
  onRefreshProject,
}: {
  enterpriseId: string;
  quotedShot: { slot: string; text: string } | null;
  preparedActions: PreparedVideoAction[];
  onClearQuote: () => void;
  onDismissPrepared: (preparedId: string) => void;
  onOpenProject: (projectId: string) => void;
  onRefreshProject: (projectId: string) => void;
}) {
  const { notify } = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);

  if (!quotedShot && preparedActions.length === 0) return null;

  async function confirmPrepared(action: PreparedVideoAction) {
    setBusyId(action.preparedId);
    try {
      if (action.operation === 'render') {
        await startVideoRenderApi(enterpriseId, action.projectId);
        notify('已确认并提交 FFmpeg 制片合成', 'success');
      } else if (action.operation === 'shot_image' || action.operation === 'shot_video') {
        await generateShotCandidateApi(enterpriseId, action.projectId, {
          shotId: action.shotId || action.slot || 'S01',
          kind: action.operation === 'shot_video' ? 'video' : 'image',
          prompt: action.prompt || action.text || '产品推广镜头画面',
        });
        notify('已完成镜头候选生成，请在右侧工作台对比采用', 'success');
      } else if (action.operation === 'transcribe' && action.key) {
        await transcribeProjectAudioApi(enterpriseId, action.projectId, {
          key: action.key,
          modelId: action.modelId,
        });
        notify('已完成录音转写校对', 'success');
      } else if (action.operation === 'voice' || action.operation === 'dialogue' || action.operation === 'dubbing') {
        await synthesizeProjectSpeechApi(enterpriseId, action.projectId, {
          operation: action.operation,
          modelId: action.modelId || 'macos-speech',
          voiceId: action.voiceId,
          text: action.text || '',
          slot: action.slot,
          speaker: action.speaker,
          offsetFrames: action.offsetFrames,
          delivery: action.delivery,
          autoAdopt: true,
        });
        notify('已完成配音合成并同步至项目', 'success');
      }
      onDismissPrepared(action.preparedId);
      onRefreshProject(action.projectId);
      onOpenProject(action.projectId);
    } catch (err) {
      notify(err instanceof Error ? err.message : '确认执行失败', 'error');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="vs-action-tray">
      {quotedShot && (
        <div className="vs-action-tray-row">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
            <Quote size={12} style={{ color: 'var(--brand)', flexShrink: 0 }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              已引用 <strong>{quotedShot.slot}</strong>：{quotedShot.text}
            </span>
          </span>
          <button type="button" className="wc-icon-toggle" aria-label="移除引用" onClick={onClearQuote}>
            <X size={13} />
          </button>
        </div>
      )}

      {preparedActions.map((act) => (
        <div key={act.preparedId} className="vs-action-tray-row">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
            <Film size={12} style={{ color: 'var(--brand)', flexShrink: 0 }} />
            <span>
              待确认操作：<strong>{act.operation}</strong>
              {act.slot ? `（${act.slot}）` : ''}
              {act.modelId ? ` · ${act.modelId}` : ''}
            </span>
          </span>
          <div className="row" style={{ gap: 6 }}>
            <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => onOpenProject(act.projectId)}>
              查看工作台
            </button>
            <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => onDismissPrepared(act.preparedId)}>
              忽略
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-primary"
              disabled={busyId === act.preparedId}
              onClick={() => void confirmPrepared(act)}
            >
              <Check size={12} /> {busyId === act.preparedId ? '执行中…' : '确认执行'}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
