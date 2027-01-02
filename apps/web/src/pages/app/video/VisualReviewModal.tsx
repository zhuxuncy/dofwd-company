import { AlertTriangle, CheckCircle2, Eye, RefreshCw, Sparkles, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { VideoProjectDetail } from './types';
import {
  buildVisualReviewScopeKey,
  runVisualContinuityReview,
  type VisualContinuityReport,
} from './visual-review';

export function VisualReviewModal({
  open,
  enterpriseId,
  project,
  report,
  onReportChange,
  onJumpToShot,
  onClose,
}: {
  open: boolean;
  enterpriseId: string;
  project: VideoProjectDetail;
  report: VisualContinuityReport | null;
  onReportChange: (next: VisualContinuityReport) => void;
  onJumpToShot: (slot: string) => void;
  onClose: () => void;
}) {
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: project.plan.shots.length });
  const currentScopeKey = buildVisualReviewScopeKey(project);
  const isStale = Boolean(report && report.scopeKey !== currentScopeKey);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  async function runCheck() {
    setRunning(true);
    setProgress({ done: 0, total: project.plan.shots.length });
    try {
      const next = await runVisualContinuityReview(enterpriseId, project, (done, total) => {
        setProgress({ done, total });
      });
      onReportChange(next);
    } finally {
      setRunning(false);
    }
  }

  useEffect(() => {
    if (open && (!report || report.scopeKey !== currentScopeKey) && !running) {
      void runCheck();
    }
  }, [open]);

  if (!open) return null;

  const jumpCount = report?.cuts.filter((c) => c.severity === 'jump').length ?? 0;
  const warnCount = report?.cuts.filter((c) => c.severity === 'warn').length ?? 0;
  const missingCount = report?.shots.filter((s) => s.issue === 'missing').length ?? 0;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-dialog vs-review-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="画面衔接审查"
      >
        <div className="row between wrap" style={{ gap: 8 }}>
          <div className="row" style={{ gap: 8 }}>
            <Eye size={15} style={{ color: 'var(--brand-primary)' }} />
            <strong style={{ fontSize: 14 }}>画面衔接审查</strong>
            <span className="vs-meta-inline">本地采样 · 0 模型费用</span>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <button
              type="button"
              className="ui-btn ui-btn-sm"
              disabled={running}
              onClick={() => void runCheck()}
            >
              <RefreshCw size={12} className={running ? 'app-spin-icon' : ''} />
              {running ? `采样中 (${progress.done}/${progress.total})` : '重新检查'}
            </button>
            <button
              type="button"
              className="wc-icon-toggle"
              aria-label="关闭画面衔接审查"
              onClick={onClose}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="secondary" style={{ fontSize: 12, lineHeight: 1.5 }}>
          逐镜采样相邻镜头的尾帧与下一镜首帧，对比色温/色调跳变与明暗变化，帮你快速发现跳切问题。
        </div>

        {isStale && (
          <div className="vs-banner-warn">
            <AlertTriangle size={14} />
            <span>分镜素材或时间线已更新（当前 v{project.revision}），建议点击右上角「重新检查」。</span>
          </div>
        )}

        {running && !report && (
          <div className="vs-card vs-card-muted" style={{ alignItems: 'center', padding: 24 }}>
            <span className="secondary" style={{ fontSize: 12.5 }}>
              正在本地解码采样分镜首尾帧（{progress.done}/{progress.total}）…
            </span>
          </div>
        )}

        {report && (
          <div className="stack" style={{ gap: 10 }}>
            <div className="vs-review-summary">
              <span>共 {report.shots.length} 镜 · {report.cuts.length} 处切镜</span>
              {jumpCount > 0 ? (
                <span className="vs-pill-jump">{jumpCount} 处跳变需关注</span>
              ) : (
                <span className="vs-pill-ok">
                  <CheckCircle2 size={12} /> 无严重跳切
                </span>
              )}
              {warnCount > 0 && <span className="vs-pill-warn">{warnCount} 处轻度提示</span>}
              {missingCount > 0 && <span className="vs-pill-muted">{missingCount} 镜未配画面</span>}
            </div>

            {report.cuts.length === 0 ? (
              <div className="vs-card vs-card-muted">
                <span className="secondary" style={{ fontSize: 12.5 }}>
                  当前仅 1 个镜头，暂无相邻切镜需要比对。
                </span>
              </div>
            ) : (
              <div className="vs-review-list">
                {report.cuts.map((cut) => {
                  const fromRgb = cut.fromFrame
                    ? `rgb(${cut.fromFrame.rgb[0]}, ${cut.fromFrame.rgb[1]}, ${cut.fromFrame.rgb[2]})`
                    : 'var(--bg-hover)';
                  const toRgb = cut.toFrame
                    ? `rgb(${cut.toFrame.rgb[0]}, ${cut.toFrame.rgb[1]}, ${cut.toFrame.rgb[2]})`
                    : 'var(--bg-hover)';
                  return (
                    <div
                      key={`${cut.fromSlot}-${cut.toSlot}`}
                      className={`vs-review-cut is-${cut.severity}`}
                    >
                      <div className="row between wrap" style={{ gap: 8 }}>
                        <div className="row" style={{ gap: 6 }}>
                          <span className="vs-slot-pill">{cut.fromSlot} 尾帧</span>
                          <span className="secondary">→</span>
                          <span className="vs-slot-pill">{cut.toSlot} 首帧</span>
                          {cut.fromFrame && cut.toFrame && (
                            <span className="vs-shot-timing">
                              色调差 {cut.colorDeltaPercent}% · 明暗差 {cut.brightnessDeltaPercent}%
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          className="ui-btn ui-btn-sm"
                          onClick={() => {
                            onJumpToShot(cut.toSlot);
                            onClose();
                          }}
                        >
                          <Sparkles size={12} /> 对照画面 ({cut.toSlot})
                        </button>
                      </div>

                      <div className="vs-review-frames">
                        <div className="vs-review-thumb-wrap">
                          {cut.fromFrame?.dataUrl ? (
                            <img src={cut.fromFrame.dataUrl} alt={`${cut.fromSlot} 尾帧`} />
                          ) : (
                            <span className="vs-review-swatch" style={{ background: fromRgb }} />
                          )}
                          <span className="vs-review-swatch-dot" style={{ background: fromRgb }} title={fromRgb} />
                        </div>
                        <div className="vs-review-thumb-wrap">
                          {cut.toFrame?.dataUrl ? (
                            <img src={cut.toFrame.dataUrl} alt={`${cut.toSlot} 首帧`} />
                          ) : (
                            <span className="vs-review-swatch" style={{ background: toRgb }} />
                          )}
                          <span className="vs-review-swatch-dot" style={{ background: toRgb }} title={toRgb} />
                        </div>
                        <div className="vs-review-advice">{cut.advice}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
