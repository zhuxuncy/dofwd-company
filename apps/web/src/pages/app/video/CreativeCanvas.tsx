import {
  Film,
  LayoutGrid,
  Mic,
  Save,
  Scissors,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '../../../components/ToastProvider';
import { updateVideoProjectMeta, videoMediaFileUrl } from './api';
import {
  buildAutoTidyLayout,
  buildSequenceEdges,
  CANVAS_NODE_H,
  CANVAS_NODE_W,
  resolveCanvasNodes,
  type CanvasNodePos,
} from './canvas-utils';
import type { VideoProjectDetail } from './types';

export function CreativeCanvas({
  enterpriseId,
  project,
  onProjectChange,
  onJumpToShot,
  onJumpToPrecision,
}: {
  enterpriseId: string;
  project: VideoProjectDetail;
  onProjectChange: (next: VideoProjectDetail) => void;
  onJumpToShot: (slot: string) => void;
  onJumpToPrecision: () => void;
}) {
  const { notify } = useToast();
  const fps = project.plan.fps || 24;

  const orderedShots = useMemo(() => {
    const byId = new Map(project.plan.shots.map((s) => [s.id, s]));
    const list = [];
    for (const c of project.timeline?.clips ?? []) {
      const s = byId.get(c.shotId);
      if (s) list.push(s);
    }
    for (const s of project.plan.shots) {
      if (!list.some((x) => x.id === s.id)) list.push(s);
    }
    return list;
  }, [project.plan.shots, project.timeline]);

  const [positions, setPositions] = useState<Record<string, CanvasNodePos>>(() =>
    resolveCanvasNodes(orderedShots, project.plan.canvas),
  );
  const [zoom, setZoom] = useState(project.plan.canvas?.zoom ?? 1);
  const [selectedSlot, setSelectedSlot] = useState<string>(orderedShots[0]?.slot ?? '');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const dragRef = useRef<{
    slot: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
  } | null>(null);

  useEffect(() => {
    setPositions(resolveCanvasNodes(orderedShots, project.plan.canvas));
    setDirty(false);
  }, [project.id, orderedShots.length]);

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = (e.clientX - d.startClientX) / zoom;
      const dy = (e.clientY - d.startClientY) / zoom;
      setPositions((prev) => ({
        ...prev,
        [d.slot]: {
          x: Math.max(12, Math.round(d.origX + dx)),
          y: Math.max(12, Math.round(d.origY + dy)),
        },
      }));
      setDirty(true);
    };
    const onPointerUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [zoom]);

  const visualFileBySlot = useMemo(() => {
    const map = new Map<string, VideoProjectDetail['files'][number]>();
    for (const f of project.files) {
      if (!f.dialogue) map.set(f.slot, f);
    }
    return map;
  }, [project.files]);

  const dialogueCountBySlot = useMemo(() => {
    const map = new Map<string, number>();
    for (const f of project.files) {
      if (f.dialogue && f.dialogue.adopted !== false) {
        map.set(f.dialogue.slot, (map.get(f.dialogue.slot) ?? 0) + 1);
      }
    }
    return map;
  }, [project.files]);

  const edges = useMemo(
    () => buildSequenceEdges(orderedShots, positions),
    [orderedShots, positions],
  );

  const canvasBounds = useMemo(() => {
    let maxX = 820;
    let maxY = 420;
    for (const pos of Object.values(positions)) {
      maxX = Math.max(maxX, pos.x + CANVAS_NODE_W + 64);
      maxY = Math.max(maxY, pos.y + CANVAS_NODE_H + 64);
    }
    return { width: maxX, height: maxY };
  }, [positions]);

  function handleAutoTidy() {
    setPositions(buildAutoTidyLayout(orderedShots, 3));
    setDirty(true);
  }

  async function saveLayout() {
    setSaving(true);
    try {
      const next = await updateVideoProjectMeta(enterpriseId, project.id, {
        canvas: { nodes: positions, zoom },
        expectedRevision: project.revision,
      });
      onProjectChange(next);
      setDirty(false);
      notify('画布排布已保存', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存画布失败', 'error');
    } finally {
      setSaving(false);
    }
  }

  const activeShot = orderedShots.find((s) => s.slot === selectedSlot) ?? orderedShots[0] ?? null;
  const activeFile = activeShot ? visualFileBySlot.get(activeShot.slot) : undefined;

  return (
    <div className="vs-canvas-root">
      {/* Toolbar */}
      <div className="vs-precision-toolbar">
        <div className="row wrap" style={{ gap: 6 }}>
          <strong style={{ fontSize: 12.5 }}>节点创作画布</strong>
          <span className="vs-meta-inline">拖拽排布分镜 · 双向联动精剪台</span>
        </div>
        <div className="row wrap" style={{ gap: 4 }}>
          <button
            type="button"
            className="wc-icon-toggle"
            aria-label="缩小画布"
            onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.15).toFixed(2))))}
          >
            <ZoomOut size={13} />
          </button>
          <span className="vs-shot-timing">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="wc-icon-toggle"
            aria-label="放大画布"
            onClick={() => setZoom((z) => Math.min(1.5, Number((z + 0.15).toFixed(2))))}
          >
            <ZoomIn size={13} />
          </button>
          <button type="button" className="ui-btn ui-btn-sm" onClick={handleAutoTidy}>
            <LayoutGrid size={12} /> 自动整理
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-primary"
            disabled={!dirty || saving}
            onClick={() => void saveLayout()}
          >
            <Save size={12} /> {saving ? '保存中…' : dirty ? '保存排布' : '已保存'}
          </button>
        </div>
      </div>

      {/* Zoomable Interactive Node Plane */}
      <div className="vs-canvas-viewport">
        <div
          className="vs-canvas-plane"
          style={{
            width: canvasBounds.width * zoom,
            height: canvasBounds.height * zoom,
          }}
        >
          <div
            className="vs-canvas-inner"
            style={{
              width: canvasBounds.width,
              height: canvasBounds.height,
              transform: `scale(${zoom})`,
              transformOrigin: '0 0',
            }}
          >
            <svg
              className="vs-canvas-edges"
              width={canvasBounds.width}
              height={canvasBounds.height}
            >
              {edges.map((edge) => (
                <path
                  key={edge.id}
                  d={edge.d}
                  fill="none"
                  stroke="var(--border-strong)"
                  strokeWidth={2}
                  strokeDasharray="4 3"
                />
              ))}
            </svg>

            {orderedShots.map((shot) => {
              const pos = positions[shot.slot] ?? { x: 32, y: 32 };
              const file = visualFileBySlot.get(shot.slot);
              const dlgCount = dialogueCountBySlot.get(shot.slot) ?? 0;
              const isSelected = shot.slot === activeShot?.slot;
              const sec = Number((shot.frames / fps).toFixed(1));

              return (
                <div
                  key={shot.id}
                  className={`vs-canvas-node ${isSelected ? 'is-selected' : ''}`}
                  style={{
                    left: pos.x,
                    top: pos.y,
                    width: CANVAS_NODE_W,
                    height: CANVAS_NODE_H,
                  }}
                  onPointerDown={(e) => {
                    setSelectedSlot(shot.slot);
                    dragRef.current = {
                      slot: shot.slot,
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      origX: pos.x,
                      origY: pos.y,
                    };
                  }}
                >
                  <div className="vs-canvas-node-head">
                    <span className="vs-slot-pill">{shot.slot}</span>
                    <span className="vs-shot-timing">{sec}s</span>
                    {dlgCount > 0 && (
                      <span className="vs-pill-ok" title="已配对白">
                        <Mic size={10} /> {dlgCount}
                      </span>
                    )}
                  </div>
                  <div className="vs-canvas-node-media">
                    {file ? (
                      file.mimeType.startsWith('video/') ? (
                        <video
                          src={videoMediaFileUrl(enterpriseId, file.fileId)}
                          muted
                          playsInline
                          preload="metadata"
                        />
                      ) : (
                        <img
                          src={videoMediaFileUrl(enterpriseId, file.fileId)}
                          alt={file.name}
                          draggable={false}
                        />
                      )
                    ) : (
                      <div className="vs-canvas-node-empty">
                        <Film size={16} />
                        <span>待配画面</span>
                      </div>
                    )}
                  </div>
                  <div className="vs-canvas-node-text" title={shot.text}>
                    {shot.text}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Selected Node Quick Inspector Footer */}
      {activeShot && (
        <div className="vs-card vs-card-muted">
          <div className="row between wrap" style={{ gap: 8 }}>
            <div className="row" style={{ gap: 8, minWidth: 0, flex: 1 }}>
              <span className="vs-slot-pill">{activeShot.slot}</span>
              <span style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {activeShot.text}
              </span>
              {activeFile && (
                <span className="secondary" style={{ fontSize: 11.5 }}>
                  · {activeFile.name}
                </span>
              )}
            </div>
            <div className="row wrap" style={{ gap: 6 }}>
              <button
                type="button"
                className="ui-btn ui-btn-sm"
                onClick={() => onJumpToShot(activeShot.slot)}
              >
                <Film size={12} /> 跳到分镜编辑
              </button>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-primary"
                onClick={onJumpToPrecision}
              >
                <Scissors size={12} /> 进入五轨精剪
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
