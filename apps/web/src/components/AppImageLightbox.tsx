import { ChevronLeft, ChevronRight, Download, Maximize2, Minimize2, X } from 'lucide-react';
import { useEffect, useState } from 'react';

export interface LightboxImageItem {
  id?: string;
  url: string;
  title?: string;
  downloadUrl?: string;
}

/**
 * Full-screen in-app image lightbox to avoid jumping out to raw S3/object-storage URLs.
 * Supports keyboard navigation (Esc / ArrowLeft / ArrowRight), zoom toggle, and direct download.
 */
export function AppImageLightbox({
  items,
  index,
  onIndexChange,
  onClose,
}: {
  items: LightboxImageItem[];
  index: number | null;
  onIndexChange: (nextIndex: number) => void;
  onClose: () => void;
}) {
  const [actualSize, setActualSize] = useState(false);

  const isOpen = index !== null && index >= 0 && index < items.length;
  const activeItem = isOpen ? items[index]! : null;
  const hasMultiple = items.length > 1;

  useEffect(() => {
    setActualSize(false);
  }, [index]);

  useEffect(() => {
    if (!isOpen || index === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowLeft' && hasMultiple) {
        e.preventDefault();
        onIndexChange((index - 1 + items.length) % items.length);
      } else if (e.key === 'ArrowRight' && hasMultiple) {
        e.preventDefault();
        onIndexChange((index + 1) % items.length);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasMultiple, index, isOpen, items.length, onClose, onIndexChange]);

  if (!isOpen || index === null || !activeItem) return null;

  const downloadUrl =
    activeItem.downloadUrl ??
    (activeItem.url.includes('?') ? `${activeItem.url}&download=1` : `${activeItem.url}?download=1`);

  return (
    <div
      className="app-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="图片全图预览"
      onClick={onClose}
    >
      <div className="app-lightbox-topbar" onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ gap: 10, alignItems: 'center', minWidth: 0 }}>
          <span className="app-lightbox-counter">
            {index + 1} / {items.length}
          </span>
          {activeItem.title && (
            <span className="app-lightbox-title" title={activeItem.title}>
              {activeItem.title}
            </span>
          )}
        </div>
        <div className="row" style={{ gap: 6, flex: 'none' }}>
          <button
            type="button"
            className="app-lightbox-btn"
            title={actualSize ? '适应屏幕' : '查看原尺寸'}
            onClick={() => setActualSize((v) => !v)}
          >
            {actualSize ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            <span>{actualSize ? '适应屏幕' : '原尺寸'}</span>
          </button>
          <a
            href={downloadUrl}
            download
            className="app-lightbox-btn"
            title="下载原图"
          >
            <Download size={15} />
            <span>下载原图</span>
          </a>
          <button
            type="button"
            className="app-lightbox-btn is-icon"
            aria-label="关闭预览"
            title="关闭（Esc）"
            onClick={onClose}
          >
            <X size={17} />
          </button>
        </div>
      </div>

      <div className="app-lightbox-stage" onClick={(e) => e.stopPropagation()}>
        {hasMultiple && (
          <button
            type="button"
            className="app-lightbox-nav is-prev"
            aria-label="上一张"
            onClick={() => onIndexChange((index - 1 + items.length) % items.length)}
          >
            <ChevronLeft size={22} />
          </button>
        )}

        <div className={`app-lightbox-img-wrap ${actualSize ? 'is-actual' : ''}`}>
          <img
            src={activeItem.url}
            alt={activeItem.title || `图片 ${index + 1}`}
            className={`app-lightbox-img ${actualSize ? 'is-actual' : ''}`}
            onClick={() => setActualSize((v) => !v)}
          />
        </div>

        {hasMultiple && (
          <button
            type="button"
            className="app-lightbox-nav is-next"
            aria-label="下一张"
            onClick={() => onIndexChange((index + 1) % items.length)}
          >
            <ChevronRight size={22} />
          </button>
        )}
      </div>
    </div>
  );
}
