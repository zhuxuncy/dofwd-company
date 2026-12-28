import {
  BookmarkPlus,
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Film,
  Image as ImageIcon,
  Loader2,
  Volume2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { AppPagination, useClientPagination } from '../../../components/AppPagination';
import { MarkdownMessage } from './MarkdownMessage';
import { SandboxedHtmlWidget } from './smart-ui/SandboxedHtmlWidget';

export type FilePreviewKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'markdown'
  | 'csv'
  | 'html'
  | 'pdf'
  | 'text'
  | 'binary';

export interface PreviewTarget {
  id?: string;
  name: string;
  path?: string;
  url?: string;
  inlineText?: string;
  description?: string;
  kind?: FilePreviewKind;
  campaignHref?: string;
  source?: 'deliverable' | 'media' | 'attachment' | 'draft' | 'smart_widget';
}

export function detectFilePreviewKind(nameOrPath: string): FilePreviewKind {
  const ext = (nameOrPath.split('?')[0]?.split('.').pop() ?? '').toLowerCase();
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp'].includes(ext)) return 'image';
  if (['mp4', 'webm', 'mov', 'm4v'].includes(ext)) return 'video';
  if (['mp3', 'wav', 'm4a', 'ogg', 'aac', 'flac'].includes(ext)) return 'audio';
  if (['md', 'markdown', 'mdx'].includes(ext)) return 'markdown';
  if (ext === 'csv') return 'csv';
  if (ext === 'html' || ext === 'htm') return 'html';
  if (ext === 'pdf') return 'pdf';
  if (
    [
      'txt', 'json', 'yml', 'yaml', 'xml', 'log', 'ini', 'toml',
      'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs',
      'java', 'sql', 'css', 'scss', 'sh', 'bash',
    ].includes(ext)
  ) {
    return 'text';
  }
  return 'binary';
}

export function formatPreviewBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function parseCsvRows(raw: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (inQuotes) {
      if (ch === '"' && raw[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

export function previewKindIcon(kind: FilePreviewKind) {
  if (kind === 'image') return ImageIcon;
  if (kind === 'video') return Film;
  if (kind === 'audio') return Volume2;
  if (kind === 'text') return Code2;
  return FileText;
}

export function usePreviewLoader(
  target: PreviewTarget | null,
  onLoadBlob?: (
    path: string,
  ) => Promise<{ status: 'too-large'; bytes: number } | { status: 'ok'; blob: Blob; version: string }>,
) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tooLargeBytes, setTooLargeBytes] = useState<number | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);

  const kind: FilePreviewKind = target
    ? (target.kind ?? (target.inlineText !== undefined ? 'markdown' : detectFilePreviewKind(target.name || target.path || target.url || '')))
    : 'binary';

  useEffect(() => {
    if (!target) return;
    setLoading(false);
    setError(null);
    setTooLargeBytes(null);
    setBlobUrl(null);
    setTextContent(null);

    if (target.inlineText !== undefined) {
      setTextContent(target.inlineText);
      return;
    }

    let revoked = false;
    let localUrl: string | null = null;

    if (target.url) {
      setBlobUrl(target.url);
      if (['markdown', 'csv', 'html', 'text'].includes(kind)) {
        setLoading(true);
        void fetch(target.url)
          .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`读取失败 (${r.status})`))))
          .then((t) => {
            if (!revoked) setTextContent(t);
          })
          .catch((err) => {
            if (!revoked) setError(err instanceof Error ? err.message : '预览加载失败');
          })
          .finally(() => {
            if (!revoked) setLoading(false);
          });
      }
      return () => {
        revoked = true;
      };
    }

    if (target.path && onLoadBlob) {
      setLoading(true);
      void onLoadBlob(target.path)
        .then(async (res) => {
          if (revoked) return;
          if (res.status === 'too-large') {
            setTooLargeBytes(res.bytes);
            return;
          }
          if (['markdown', 'csv', 'html', 'text'].includes(kind)) {
            const text = await res.blob.text();
            if (!revoked) setTextContent(text);
          } else {
            localUrl = URL.createObjectURL(res.blob);
            if (!revoked) setBlobUrl(localUrl);
          }
        })
        .catch((err) => {
          if (!revoked) setError(err instanceof Error ? err.message : '在线预览读取失败');
        })
        .finally(() => {
          if (!revoked) setLoading(false);
        });
    }

    return () => {
      revoked = true;
      if (localUrl) URL.revokeObjectURL(localUrl);
    };
  }, [target?.path, target?.url, target?.inlineText, target?.name, kind]);

  return { kind, loading, error, tooLargeBytes, blobUrl, textContent };
}

function detectHtmlCanvasWidth(html: string): number | null {
  const pattern = /(?:max-)?width\s*:\s*(\d{3,4})px/gi;
  let largest = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    const px = Number(match[1]);
    if (Number.isFinite(px) && px >= 720 && px <= 1800 && px > largest) {
      largest = px;
    }
  }
  return largest > 0 ? largest : null;
}

function HtmlPreviewFrame({ html, title }: { html: string; title: string }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [zoomMode, setZoomMode] = useState<'fit' | '0.5' | '0.75' | '1'>('fit');

  const detectedWidth = useMemo(() => detectHtmlCanvasWidth(html), [html]);

  useEffect(() => {
    setZoomMode('fit');
  }, [html]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => setContainerWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fitScale =
    detectedWidth !== null && containerWidth > 0 && detectedWidth > containerWidth
      ? Math.max(0.25, Math.min(1, (containerWidth - 16) / detectedWidth))
      : 1;
  const activeScale = zoomMode === 'fit' ? fitScale : Number(zoomMode);
  const showControls = detectedWidth !== null || zoomMode !== 'fit';
  const scaled = detectedWidth !== null && activeScale !== 1;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', minHeight: 460 }}>
      {showControls && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
            fontSize: 12,
            color: 'var(--wc-muted, #64748b)',
          }}
        >
          <span>
            {detectedWidth ? `原宽 ${detectedWidth}px` : '自适应宽度'} · 缩放 {Math.round(activeScale * 100)}%
          </span>
          <div className="dsh-preview-switch" role="tablist" aria-label="HTML 预览缩放">
            {(
              [
                ['fit', '适应'],
                ['0.5', '50%'],
                ['0.75', '75%'],
                ['1', '100%'],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                className={zoomMode === mode ? 'active' : ''}
                onClick={() => setZoomMode(mode)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      <div
        ref={containerRef}
        style={{ flex: 1, minHeight: 420, overflow: 'auto', position: 'relative' }}
      >
        {scaled && detectedWidth ? (
          <div
            style={{
              width: Math.ceil(detectedWidth * activeScale),
              minHeight: Math.ceil(900 * activeScale),
              position: 'relative',
            }}
          >
            <iframe
              title={title}
              sandbox=""
              srcDoc={html}
              className="dsh-preview-iframe"
              style={{
                width: detectedWidth,
                height: Math.max(900, Math.round(detectedWidth * 1.4)),
                minHeight: 0,
                transform: `scale(${activeScale})`,
                transformOrigin: 'top left',
                border: '1px solid var(--wc-border)',
              }}
            />
          </div>
        ) : (
          <iframe
            title={title}
            sandbox=""
            srcDoc={html}
            className="dsh-preview-iframe"
            style={
              detectedWidth && zoomMode === '1'
                ? { width: detectedWidth, minHeight: Math.max(900, Math.round(detectedWidth * 1.4)) }
                : undefined
            }
          />
        )}
      </div>
    </div>
  );
}

export function FilePreviewBody({
  target,
  kind,
  loading,
  error,
  tooLargeBytes,
  blobUrl,
  textContent,
  viewMode,
  onDownload,
}: {
  target: PreviewTarget;
  kind: FilePreviewKind;
  loading: boolean;
  error: string | null;
  tooLargeBytes: number | null;
  blobUrl: string | null;
  textContent: string | null;
  viewMode: 'rendered' | 'source';
  onDownload?: (target: PreviewTarget) => Promise<void> | void;
}) {
  const csvRows = useMemo(() => {
    if (kind !== 'csv' || !textContent) return [];
    return parseCsvRows(textContent);
  }, [kind, textContent]);
  const csvBodyRows = useMemo(() => (csvRows.length > 1 ? csvRows.slice(1) : []), [csvRows]);
  const csvPaging = useClientPagination(csvBodyRows, {
    initialPageSize: 20,
    resetKey: target.path ?? target.url ?? target.name,
  });

  if (loading) {
    return (
      <div className="dsh-preview-empty">
        <Loader2 size={18} className="spin" />
        <span>正在加载在线预览…</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="dsh-preview-empty">
        <span style={{ color: 'var(--wc-red)' }}>{error}</span>
        {onDownload && (
          <button type="button" className="ui-btn ui-btn-sm" onClick={() => void onDownload(target)}>
            <Download size={13} /> 直接下载查看
          </button>
        )}
      </div>
    );
  }

  if (tooLargeBytes !== null) {
    return (
      <div className="dsh-preview-empty">
        <span>文件较大（{formatPreviewBytes(tooLargeBytes)}），暂不支持浏览器内联预览。</span>
        {onDownload && (
          <button type="button" className="ui-btn ui-btn-sm ui-btn-primary" onClick={() => void onDownload(target)}>
            <Download size={13} /> 下载到本地查看
          </button>
        )}
      </div>
    );
  }

  return (
    <>
      {kind === 'image' && blobUrl && (
        <div className="dsh-preview-media-center">
          <img src={blobUrl} alt={target.name} className="dsh-preview-img" />
        </div>
      )}

      {kind === 'video' && blobUrl && (
        <div className="dsh-preview-media-center">
          <video controls playsInline src={blobUrl} className="dsh-preview-video" />
        </div>
      )}

      {kind === 'audio' && blobUrl && (
        <div className="dsh-preview-media-center">
          <audio controls src={blobUrl} style={{ width: 'min(480px, 100%)' }} />
        </div>
      )}

      {kind === 'pdf' && blobUrl && (
        <iframe src={blobUrl} title={target.name} className="dsh-preview-iframe" />
      )}

      {kind === 'html' && textContent !== null && (
        viewMode === 'rendered' ? (
          <HtmlPreviewFrame html={textContent} title={target.name} />
        ) : (
          <pre className="dsh-preview-code">{textContent}</pre>
        )
      )}

      {kind === 'markdown' && textContent !== null && (
        viewMode === 'rendered' ? (
          <div className="dsh-preview-md">
            <MarkdownMessage text={textContent} />
            {target.campaignHref && (
              <div style={{ marginTop: 18 }}>
                <Link to={target.campaignHref} className="ui-btn ui-btn-sm">
                  <ExternalLink size={13} /> 在推广与渠道中打开
                </Link>
              </div>
            )}
          </div>
        ) : (
          <pre className="dsh-preview-code">{textContent}</pre>
        )
      )}

      {kind === 'csv' && textContent !== null && (
        viewMode === 'rendered' && csvRows.length > 0 ? (
          <div className="md-table-wrap">
            <table className="md-table">
              <thead>
                <tr>
                  {csvRows[0]!.map((cell, i) => (
                    <th key={i}>{cell}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {csvPaging.pagedItems.map((row, ri) => (
                  <tr key={ri}>
                    {csvRows[0]!.map((_, ci) => (
                      <td key={ci}>{row[ci] ?? ''}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <AppPagination
              compact
              page={csvPaging.page}
              pageSize={csvPaging.pageSize}
              total={csvPaging.total}
              onPageChange={csvPaging.setPage}
            />
          </div>
        ) : (
          <pre className="dsh-preview-code">{textContent}</pre>
        )
      )}

      {kind === 'text' && textContent !== null && (
        <pre className="dsh-preview-code">{textContent}</pre>
      )}

      {kind === 'binary' && (
        <div className="dsh-preview-empty">
          <span>此文件格式暂不支持直接在线预览。</span>
          {onDownload && (
            <button type="button" className="ui-btn ui-btn-sm ui-btn-primary" onClick={() => void onDownload(target)}>
              <Download size={13} /> 下载文件
            </button>
          )}
        </div>
      )}
    </>
  );
}

export function FilePreviewModal({
  target,
  onClose,
  onLoadBlob,
  onDownload,
  onSaveMarkdown,
}: {
  target: PreviewTarget | null;
  onClose: () => void;
  onLoadBlob?: (
    path: string,
  ) => Promise<{ status: 'too-large'; bytes: number } | { status: 'ok'; blob: Blob; version: string }>;
  onDownload?: (target: PreviewTarget) => Promise<void> | void;
  onSaveMarkdown?: (text: string) => Promise<void>;
}) {
  const { kind, loading, error, tooLargeBytes, blobUrl, textContent } = usePreviewLoader(target, onLoadBlob);
  const [viewMode, setViewMode] = useState<'rendered' | 'source'>('rendered');
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setViewMode('rendered');
    setCopied(false);
    setSaved(false);
  }, [target?.path, target?.url, target?.inlineText, target?.name]);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, onClose]);

  if (!target) return null;

  const canToggleSource =
    target.source !== 'smart_widget' &&
    (kind === 'markdown' || kind === 'csv' || kind === 'html') &&
    textContent !== null;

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
    <div
      className="wc-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`预览 ${target.name}`}
      onClick={onClose}
    >
      <div className="dsh-preview-modal" onClick={(e) => e.stopPropagation()}>
        <div className="dsh-preview-head">
          <div className="dsh-preview-title">
            <Eye size={14} style={{ color: 'var(--wc-accent)', flex: 'none' }} />
            <span title={target.path || target.name}>{target.name}</span>
          </div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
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
            {textContent !== null && (
              <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => void copySource()}>
                {copied ? <Check size={13} /> : <Copy size={13} />}
                {copied ? '已复制' : '复制'}
              </button>
            )}
            {textContent !== null && kind === 'markdown' && onSaveMarkdown && (
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost"
                disabled={saved}
                onClick={() => void saveToPrivate()}
              >
                {saved ? <Check size={13} /> : <BookmarkPlus size={13} />}
                {saved ? '已存私有' : '存我的私有'}
              </button>
            )}
            {onDownload && (target.path || target.url) && (
              <button type="button" className="ui-btn ui-btn-sm" onClick={() => void onDownload(target)}>
                <Download size={13} /> 下载
              </button>
            )}
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-ghost ui-btn-icon"
              aria-label="关闭预览"
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="dsh-preview-body">
          {target.source === 'smart_widget' && target.inlineText ? (
            <SandboxedHtmlWidget title={target.name} html={target.inlineText} expanded />
          ) : (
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
          )}
        </div>
      </div>
    </div>
  );
}
