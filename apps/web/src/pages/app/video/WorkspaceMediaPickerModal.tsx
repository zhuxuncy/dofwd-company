import { Film, Image as ImageIcon, Music, Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { searchVideoWorkspaceMedia, videoMediaFileUrl } from './api';
import type { WorkspaceMediaItem } from './types';

export function WorkspaceMediaPickerModal({
  open,
  enterpriseId,
  kind,
  title = '从公司工作空间选择素材',
  onClose,
  onSelect,
}: {
  open: boolean;
  enterpriseId: string;
  kind?: 'image' | 'video' | 'audio';
  title?: string;
  onClose: () => void;
  onSelect: (item: WorkspaceMediaItem) => void;
}) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<WorkspaceMediaItem[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    void searchVideoWorkspaceMedia(enterpriseId, { query: query.trim() || undefined, kind, limit: 40 })
      .then((list) => {
        if (active) setItems(list);
      })
      .catch(() => {
        if (active) setItems([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, enterpriseId, kind, query]);

  if (!open) return null;

  return createPortal(
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel is-structured"
        style={{ width: 'min(640px, 94vw)', maxHeight: '82vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header row between" style={{ alignItems: 'center' }}>
          <strong style={{ fontSize: 15 }}>{title}</strong>
          <button type="button" className="wc-icon-toggle" aria-label="关闭" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body stack" style={{ gap: 12, padding: '16px 20px 20px', minHeight: 160, flex: '1 1 auto', overflowY: 'auto' }}>
          <div className="tp-search" style={{ width: '100%', maxWidth: 'none', flex: 'none' }}>
            <Search size={14} className="tp-search-icon" />
            <input
              id="video-media-picker-search"
              name="mediaQuery"
              type="text"
              className="ui-input"
              placeholder="搜索文件名、活动素材或录屏…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          {loading ? (
            <div className="secondary" style={{ fontSize: 13, padding: '24px 16px', textAlign: 'center' }}>
              加载媒体素材中…
            </div>
          ) : items.length === 0 ? (
            <div className="secondary" style={{ fontSize: 13, padding: '28px 16px', textAlign: 'center' }}>
              暂无匹配的{kind === 'image' ? '图片' : kind === 'video' ? '视频' : kind === 'audio' ? '音频' : '媒体'}素材，可先在「文件与草稿」上传或直接 AI 生成。
            </div>
          ) : (
            <div className="tp-list">
              {items.map((item) => {
                const isImg = item.mimeType.startsWith('image/');
                const isVid = item.mimeType.startsWith('video/');
                const isCampaignAsset = item.workspaceItemId.startsWith('campaign-asset:');
                const url = videoMediaFileUrl(enterpriseId, item.fileId);
                return (
                  <button
                    key={item.fileId}
                    type="button"
                    className="tp-row"
                    style={{ textAlign: 'left', width: '100%', cursor: 'pointer', gap: 10, padding: '9px 12px', border: 0, background: 'transparent' }}
                    onClick={() => {
                      onSelect(item);
                      onClose();
                    }}
                  >
                    <div
                      style={{
                        width: 52,
                        height: 40,
                        borderRadius: 7,
                        overflow: 'hidden',
                        background: 'var(--bg-subtle, #f1f5f9)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {isImg ? (
                        <img src={url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      ) : isVid ? (
                        <Film size={16} />
                      ) : item.mimeType.startsWith('audio/') ? (
                        <Music size={16} />
                      ) : (
                        <ImageIcon size={16} />
                      )}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 500, wordBreak: 'break-word' }}>{item.filename}</div>
                      <div className="secondary" style={{ fontSize: 11.5, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                        <span>{item.title} · {(item.sizeBytes / 1024).toFixed(0)} KB</span>
                        {isCampaignAsset && <span className="ui-badge badge-brand">活动素材</span>}
                      </div>
                    </div>
                    <span className="ui-btn ui-btn-sm">选用</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
