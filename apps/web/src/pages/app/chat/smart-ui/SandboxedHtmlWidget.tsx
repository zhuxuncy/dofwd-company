import { Maximize2, ShieldCheck } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { buildSandboxedHtmlDoc, SANDBOX_WIDGET_MSG_TYPE } from './sandbox-doc';

/**
 * Offline-safe interactive HTML sandbox widget (`sandbox="allow-scripts"` WITHOUT
 * `allow-same-origin`, `allow-top-navigation`, or `allow-popups`).
 * Zero cookies, zero auth context, and strict `default-src 'none'` CSP.
 */
export function SandboxedHtmlWidget({
  title,
  html,
  expanded = false,
  onExpand,
}: {
  title: string;
  html: string;
  expanded?: boolean;
  onExpand?: () => void;
}) {
  const widgetId = `sw-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [viewMode, setViewMode] = useState<'preview' | 'source'>('preview');
  const [height, setHeight] = useState(expanded ? 560 : 320);

  const srcDoc = useMemo(() => buildSandboxedHtmlDoc(html, widgetId), [html, widgetId]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as { type?: unknown; widgetId?: unknown; height?: unknown } | null;
      if (!data || data.type !== SANDBOX_WIDGET_MSG_TYPE || data.widgetId !== widgetId) return;
      const rawH = Number(data.height);
      if (!Number.isFinite(rawH) || rawH <= 0) return;
      const maxH = expanded ? 1200 : 720;
      setHeight(Math.max(160, Math.min(maxH, Math.ceil(rawH))));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [widgetId, expanded]);

  return (
    <div className={`su-sandbox-card ${expanded ? 'is-expanded' : ''}`}>
      <div className="su-sandbox-head">
        <div className="su-sandbox-title-wrap">
          <strong className="su-sandbox-title" title={title}>
            {title}
          </strong>
          <span className="su-sandbox-badge">
            <ShieldCheck size={12} /> 离线安全沙箱
          </span>
        </div>
        <div className="su-sandbox-actions">
          <div className="dsh-preview-switch" role="tablist" aria-label="切换预览或源码">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'preview'}
              className={viewMode === 'preview' ? 'active' : ''}
              onClick={() => setViewMode('preview')}
            >
              预览
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'source'}
              className={viewMode === 'source' ? 'active' : ''}
              onClick={() => setViewMode('source')}
            >
              源码
            </button>
          </div>
          {!expanded && onExpand && (
            <button
              type="button"
              className="su-inline-btn"
              title="放大到右侧预览"
              onClick={onExpand}
            >
              <Maximize2 size={12} /> 放大预览
            </button>
          )}
        </div>
      </div>

      {viewMode === 'preview' ? (
        <iframe
          ref={iframeRef}
          title={title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={srcDoc}
          className="su-sandbox-iframe"
          style={expanded ? { height: '100%', minHeight: 520 } : { height }}
        />
      ) : (
        <pre className="su-sandbox-source">
          <code>{html}</code>
        </pre>
      )}
    </div>
  );
}
