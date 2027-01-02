import { ChevronsRight, Maximize2, Minimize2, Sparkles } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';

export function OperatingSplitInspector({
  title,
  headerLeft,
  ratio,
  open,
  isNarrow,
  isWide,
  onToggleWide,
  onResizeRatio,
  onCollapse,
  children,
}: {
  title: string;
  headerLeft?: ReactNode;
  ratio: number | null;
  open: boolean;
  isNarrow: boolean;
  isWide: boolean;
  onToggleWide: () => void;
  onResizeRatio: (nextRatio: number) => void;
  onCollapse: () => void;
  children: ReactNode;
}) {
  const paneRef = useRef<HTMLElement | null>(null);
  const dragRef = useRef<{ startX: number; startWidth: number; containerWidth: number } | null>(
    null,
  );

  const showWide = isWide && !isNarrow;

  useEffect(() => {
    if (!showWide) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onToggleWide();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showWide, onToggleWide]);

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (showWide || isNarrow) return;
    const pane = paneRef.current;
    const parent = pane?.parentElement;
    if (!pane || !parent || parent.clientWidth <= 0) return;

    e.preventDefault();
    dragRef.current = {
      startX: e.clientX,
      startWidth: pane.getBoundingClientRect().width,
      containerWidth: parent.clientWidth,
    };
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMove = (ev: PointerEvent) => {
      if (!dragRef.current) return;
      const delta = dragRef.current.startX - ev.clientX;
      const nextWidth = dragRef.current.startWidth + delta;
      const nextRatio = (nextWidth / dragRef.current.containerWidth) * 100;
      onResizeRatio(nextRatio);
    };
    const onUp = () => {
      dragRef.current = null;
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  if (!open) {
    return null;
  }

  const showBackdrop = showWide || isNarrow;

  return (
    <>
      {showBackdrop && (
        <div
          className="ohq-inspector-backdrop"
          onClick={() => {
            if (showWide) onToggleWide();
            else onCollapse();
          }}
        />
      )}

      {!isNarrow && !showWide && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="拖拽调整右侧成品区比例"
          className="ohq-split-resizer"
          onPointerDown={handlePointerDown}
        />
      )}

      <aside
        ref={paneRef}
        className={[
          'ohq-inspector-pane df-ui',
          showWide ? 'is-wide' : '',
          isNarrow ? 'is-drawer' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        style={!isNarrow && !showWide && ratio !== null ? { flexBasis: `${ratio}%` } : undefined}
        aria-label={title}
      >
        <div className="ohq-inspector-head">
          <div className="ohq-inspector-head-left">
            {headerLeft ?? (
              <span className="ohq-inspector-title">
                <Sparkles size={14} style={{ color: 'var(--brand-primary)' }} />
                {title}
              </span>
            )}
          </div>

          <div className="ohq-inspector-head-right">
            {!isNarrow && (
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost ohq-inspector-wide-btn"
                onClick={onToggleWide}
                title={showWide ? '还原分栏宽度 (Esc)' : '宽屏精读模式'}
                aria-label={showWide ? '还原分栏宽度' : '宽屏精读模式'}
              >
                {showWide ? (
                  <>
                    <Minimize2 size={13} /> 还原
                  </>
                ) : (
                  <>
                    <Maximize2 size={13} /> 宽屏
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-ghost ohq-inspector-collapse-btn"
              onClick={onCollapse}
              aria-label="收起成品区"
              title="收起成品区"
            >
              <ChevronsRight size={16} />
            </button>
          </div>
        </div>

        <div className="ohq-inspector-body">{children}</div>
      </aside>
    </>
  );
}
