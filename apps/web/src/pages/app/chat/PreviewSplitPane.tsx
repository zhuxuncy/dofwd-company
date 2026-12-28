import {
  BookmarkPlus,
  Check,
  Copy,
  Download,
  Maximize2,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { AppSelect } from '../../../components/AppSelect';
import { SPRING_PANEL } from '../../../lib/motion';
import {
  detectFilePreviewKind,
  FilePreviewBody,
  previewKindIcon,
  usePreviewLoader,
  type PreviewTarget,
} from './FilePreviewModal';

/**
 * Codex / Claude Code style collapsible right-hand split preview pane.
 * Stays closed by default so the center chat stage keeps maximum breathing room,
 * and slides open with spring physics whenever the user previews any file, media,
 * deliverable, attachment, or draft card.
 */
export function PreviewSplitPane({
  open,
  target,
  items,
  width,
  dragging,
  isCompact,
  resizeHandleProps,
  onSelectItem,
  onLoadBlob,
  onDownload,
  onSaveMarkdown,
  onFullscreen,
  onClose,
  customNode,
}: {
  open: boolean;
  target: PreviewTarget | null;
  items: PreviewTarget[];
  width: number;
  dragging: boolean;
  isCompact: boolean;
  resizeHandleProps: React.HTMLAttributes<HTMLDivElement>;
  onSelectItem: (item: PreviewTarget) => void;
  onLoadBlob?: (
    path: string,
  ) => Promise<{ status: 'too-large'; bytes: number } | { status: 'ok'; blob: Blob; version: string }>;
  onDownload?: (target: PreviewTarget) => Promise<void> | void;
  onSaveMarkdown?: (text: string) => Promise<void>;
  onFullscreen: (target: PreviewTarget) => void;
  onClose: () => void;
  customNode?: React.ReactNode;
}) {
  const { kind, loading, error, tooLargeBytes, blobUrl, textContent } = usePreviewLoader(
    open ? target : null,
    onLoadBlob,
  );
  const [viewMode, setViewMode] = useState<'rendered' | 'source'>('rendered');
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setViewMode('rendered');
    setCopied(false);
    setSaved(false);
  }, [target?.path, target?.url, target?.inlineText, target?.name]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.wc-lightbox')) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const activeKey = target ? (target.id ?? target.path ?? target.url ?? target.name) : '';
  const canToggleSource =
    (kind === 'markdown' || kind === 'csv' || kind === 'html') && textContent !== null;
  const HeaderIcon = target ? previewKindIcon(target.kind ?? detectFilePreviewKind(target.name || target.path || '')) : null;

  async function copySource() {
    if (!textContent) return;
    try {
      await navigator.clipboard.writeText(textContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard failures in restricted contexts.
    }
  }

  async function saveToPrivate() {
    if (!textContent || !onSaveMarkdown) return;
    await onSaveMarkdown(textContent);
    setSaved(true);
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.aside
          key="preview-split-pane"
          className={`wc-preview-pane ${isCompact ? 'is-compact' : ''} ${dragging ? 'is-dragging' : ''}`}
          aria-label="文件在线预览分栏"
          initial={isCompact ? { x: '100%', opacity: 0.9, width: '100%' } : { width: 0, opacity: 0 }}
          animate={isCompact ? { x: 0, opacity: 1, width: '100%' } : { width, opacity: 1 }}
          exit={isCompact ? { x: '100%', opacity: 0.9, width: '100%' } : { width: 0, opacity: 0 }}
          transition={dragging ? { duration: 0 } : SPRING_PANEL}
          style={isCompact ? { width: '100%', maxWidth: '100%' } : { flexBasis: width }}
        >
          {!isCompact && (
            <div className="wc-resize-handle is-right-pane" {...resizeHandleProps} />
          )}

          <div className="wc-preview-inner">
            {customNode ? (
              customNode
            ) : (
            <>
            <div className="wc-preview-head">
              <div className="wc-preview-title-wrap">
                {HeaderIcon && <HeaderIcon size={14} className="wc-preview-title-icon" />}
                {items.length > 1 ? (
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <AppSelect
                      size="sm"
                      aria-label="切换本会话产出文件"
                      value={activeKey}
                      onChange={(val) => {
                        const found = items.find(
                          (it) => (it.id ?? it.path ?? it.url ?? it.name) === val,
                        );
                        if (found) onSelectItem(found);
                      }}
                      options={items.map((it) => ({
                        value: it.id ?? it.path ?? it.url ?? it.name,
                        label: it.name,
                      }))}
                    />
                  </div>
                ) : (
                  <strong className="wc-preview-title" title={target?.path || target?.name}>
                    {target?.name ?? '文件预览'}
                  </strong>
                )}
              </div>

              <div className="wc-preview-actions">
                {canToggleSource && (
                  <div className="dsh-preview-switch" role="tablist">
                    <button
                      type="button"
                      className={viewMode === 'rendered' ? 'active' : ''}
                      onClick={() => setViewMode('rendered')}
                    >
                      预览
                    </button>
                    <button
                      type="button"
                      className={viewMode === 'source' ? 'active' : ''}
                      onClick={() => setViewMode('source')}
                    >
                      源码
                    </button>
                  </div>
                )}
                {target && (
                  <button
                    type="button"
                    className="wc-icon-toggle"
                    title="全屏放大预览"
                    aria-label="全屏放大预览"
                    onClick={() => onFullscreen(target)}
                  >
                    <Maximize2 size={14} />
                  </button>
                )}
                <button
                  type="button"
                  className="wc-icon-toggle"
                  title="关闭预览 (Esc)"
                  aria-label="关闭预览分栏"
                  onClick={onClose}
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            {target && (textContent !== null || (onDownload && (target.path || target.url))) && (
              <div className="wc-preview-subbar">
                {target.description && (
                  <span className="wc-preview-desc" title={target.description}>
                    {target.description}
                  </span>
                )}
                <div className="wc-preview-subactions">
                  {textContent !== null && (
                    <button type="button" className="wc-preview-chip-btn" onClick={() => void copySource()}>
                      {copied ? <Check size={12} /> : <Copy size={12} />}
                      {copied ? '已复制' : '复制'}
                    </button>
                  )}
                  {textContent !== null && kind === 'markdown' && onSaveMarkdown && (
                    <button
                      type="button"
                      className="wc-preview-chip-btn"
                      disabled={saved}
                      onClick={() => void saveToPrivate()}
                    >
                      {saved ? <Check size={12} /> : <BookmarkPlus size={12} />}
                      {saved ? '已存私有' : '存私有'}
                    </button>
                  )}
                  {onDownload && (target.path || target.url) && (
                    <button
                      type="button"
                      className="wc-preview-chip-btn"
                      onClick={() => void onDownload(target)}
                    >
                      <Download size={12} /> 下载
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="wc-preview-body">
              {target ? (
                <FilePreviewBody
                  target={target}
                  kind={kind}
                  loading={loading}
                  error={error}
                  tooLargeBytes={tooLargeBytes}
                  blobUrl={blobUrl}
                  textContent={textContent}
                  viewMode={viewMode}
                  onDownload={onDownload}
                />
              ) : (
                <div className="dsh-preview-empty">
                  <span>点击对话中的文件、图片、视频或稿件卡，即可在此在线预览。</span>
                </div>
              )}
            </div>
            </>
            )}
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
