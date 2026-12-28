import { ChevronLeft, ChevronRight, Download, ExternalLink, X } from 'lucide-react';
import { useEffect } from 'react';

export interface LightboxImageItem {
  url: string;
  label: string;
  downloadUrl?: string;
}

/**
 * In-place image lightbox for artifact preview galleries with keyboard navigation.
 */
export function ArtifactLightbox({
  open,
  images,
  index,
  onChangeIndex,
  onClose,
}: {
  open: boolean;
  images: LightboxImageItem[];
  index: number;
  onChangeIndex: (next: number) => void;
  onClose: () => void;
}) {
  const count = images.length;
  const safeIndex = count > 0 ? ((index % count) + count) % count : 0;
  const current = count > 0 ? images[safeIndex] : null;

  useEffect(() => {
    if (!open || count === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowLeft' && count > 1) {
        e.preventDefault();
        onChangeIndex((safeIndex - 1 + count) % count);
      } else if (e.key === 'ArrowRight' && count > 1) {
        e.preventDefault();
        onChangeIndex((safeIndex + 1) % count);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, count, safeIndex, onChangeIndex, onClose]);

  if (!open || !current) return null;

  const downloadHref = current.downloadUrl ?? `${current.url}?download=1`;

  return (
    <div
      className="tap-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={current.label || '大图预览'}
      onClick={onClose}
    >
      <div className="tap-lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <div className="tap-lightbox-meta">
          <strong className="tap-lightbox-title">{current.label}</strong>
          <span className="tap-lightbox-counter">
            {safeIndex + 1} / {count}
          </span>
        </div>
        <div className="tap-lightbox-actions">
          <a
            href={downloadHref}
            className="tap-lightbox-btn"
            title="下载原图"
            aria-label="下载原图"
          >
            <Download size={15} />
          </a>
          <a
            href={current.url}
            target="_blank"
            rel="noreferrer noopener"
            className="tap-lightbox-btn"
            title="新标签页打开"
            aria-label="新标签页打开"
          >
            <ExternalLink size={15} />
          </a>
          <button
            type="button"
            className="tap-lightbox-btn"
            title="关闭预览 (Esc)"
            aria-label="关闭预览"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>
      </div>

      <div className="tap-lightbox-stage" onClick={(e) => e.stopPropagation()}>
        {count > 1 && (
          <button
            type="button"
            className="tap-lightbox-nav is-prev"
            aria-label="上一张"
            onClick={() => onChangeIndex((safeIndex - 1 + count) % count)}
          >
            <ChevronLeft size={22} />
          </button>
        )}
        <img src={current.url} alt={current.label} className="tap-lightbox-img" />
        {count > 1 && (
          <button
            type="button"
            className="tap-lightbox-nav is-next"
            aria-label="下一张"
            onClick={() => onChangeIndex((safeIndex + 1) % count)}
          >
            <ChevronRight size={22} />
          </button>
        )}
      </div>
    </div>
  );
}
