import { Check, Copy } from 'lucide-react';
import { Fragment, useState, type ReactNode } from 'react';
import { parseMarkdownBlocks, splitStreamingSmartFence } from './markdown-blocks';
import { BlockMath, InlineMath } from './MathRenderer';
import { parseMermaidDiagram } from './mermaid-parser';
import { MermaidCard } from './MermaidCard';
import { extractWidgetTitle } from './smart-ui/sandbox-doc';
import { SandboxedHtmlWidget } from './smart-ui/SandboxedHtmlWidget';
import { SmartUiBlockView } from './smart-ui/SmartUiRenderer';
import { parseDeclarativeFenceBlock } from './smart-ui/tool-extractors';
import type { SmartUiAction } from './smart-ui/types';

function unwrapAngleUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('<') && trimmed.endsWith('>') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function isSafeApiPath(value: string): boolean {
  return /^\/api\/[^\s<>\u0000-\u001f]+$/.test(value) && !value.startsWith('//');
}

function safeImageSrc(raw: string): string | null {
  const candidate = unwrapAngleUrl(raw);
  if (!candidate) return null;
  if (isSafeApiPath(candidate)) return candidate;
  if (!/^https?:/i.test(candidate)) return null;
  try {
    const u = new URL(candidate);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

function isSafeInternalHref(value: string): boolean {
  return /^\/(?:api|p|app)\/[^\s<>\u0000-\u001f]+$/.test(value) && !value.startsWith('//');
}

function safeHref(raw: string): string | null {
  const candidate = unwrapAngleUrl(raw);
  if (!candidate) return null;
  if (isSafeInternalHref(candidate)) return candidate;
  if (!/^(?:https?:|mailto:)/i.test(candidate)) return null;
  try {
    const u = new URL(candidate);
    return u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'mailto:' ? u.href : null;
  } catch {
    return null;
  }
}

function CodeFence({
  lang,
  code,
  onSmartAction,
}: {
  lang: string;
  code: string;
  onSmartAction?: (action: SmartUiAction) => void;
}) {
  const [copied, setCopied] = useState(false);

  if (lang === 'html-widget' || lang === 'ui-sandbox') {
    const title = extractWidgetTitle(code);
    return (
      <SandboxedHtmlWidget
        title={title}
        html={code}
        onExpand={
          onSmartAction
            ? () => onSmartAction({ kind: 'open_html_preview', label: '放大预览', title, html: code })
            : undefined
        }
      />
    );
  }

  const declarativeBlock = parseDeclarativeFenceBlock(lang, code);
  if (declarativeBlock) {
    return <SmartUiBlockView block={declarativeBlock} onAction={onSmartAction} />;
  }

  if (lang === 'mermaid') {
    const diagram = parseMermaidDiagram(code);
    if (diagram) {
      return <MermaidCard diagram={diagram} source={code} />;
    }
  }

  async function handleCopy() {
    let ok = false;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(code);
        ok = true;
      } catch {
        ok = false;
      }
    }
    if (!ok && typeof document !== 'undefined') {
      const textarea = document.createElement('textarea');
      textarea.value = code;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.top = '-9999px';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      try {
        textarea.focus();
        textarea.select();
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      } finally {
        document.body.removeChild(textarea);
      }
    }
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  }

  return (
    <div className="md-code-block">
      <div className="md-code-head">
        <span className="md-code-lang">{lang || 'text'}</span>
        <button type="button" className="md-copy-btn" onClick={() => void handleCopy()}>
          {copied ? <Check size={12} /> : <Copy size={12} />}
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre className="md-code-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function looksLikeCurrencyMath(inner: string): boolean {
  const t = inner.trim();
  if (!t) return true;
  // Avoid turning price ranges like "$199 - $299" or standalone "$100" into LaTeX math.
  if (/^\d+(?:[.,]\d+)?(?:\s*(?:[-–—~到至]|\s)\s*\d+(?:[.,]\d+)?)?$/.test(t)) return true;
  if (/^\s|\s$/.test(inner)) return true;
  return false;
}

const IMAGE_TOKEN_RE = /^!\[([^\]]*)\]\(([^)]+)\)$/;

function extractImageOnlyParagraph(text: string): Array<{ alt: string; src: string }> | null {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;
  const images: Array<{ alt: string; src: string }> = [];
  for (const line of lines) {
    const m = IMAGE_TOKEN_RE.exec(line);
    if (!m) return null;
    const src = safeImageSrc(m[2] ?? '');
    if (!src) return null;
    images.push({ alt: (m[1] ?? '').trim(), src });
  }
  return images;
}

/**
 * Pure React inline markdown renderer (no dangerouslySetInnerHTML, zero XSS surface).
 * Handles bold, italic, strikethrough, inline code, images, safe external/API links, inline LaTeX, and @mentions.
 */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern =
    /(`[^`]+`|\\\([^)]+\\\)|\$[^$\n]+\$|\*\*[^*]+\*\*|~~[^~]+~~|\*[^*\n]+\*|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\)|(?:^|(?<=[\s（(【\[：]))@[\u4e00-\u9fa5A-Za-z0-9_-]{1,24})/g;
  let lastIdx = 0;
  let idx = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    const token = match[0];
    if (start > lastIdx) {
      nodes.push(<Fragment key={`${keyPrefix}-t-${idx++}`}>{text.slice(lastIdx, start)}</Fragment>);
    }
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code key={`${keyPrefix}-c-${idx++}`} className="md-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('\\(') && token.endsWith('\\)')) {
      nodes.push(<InlineMath key={`${keyPrefix}-lm-${idx++}`} expr={token.slice(2, -2)} />);
    } else if (token.startsWith('$') && token.endsWith('$')) {
      const inner = token.slice(1, -1);
      if (looksLikeCurrencyMath(inner)) {
        nodes.push(<Fragment key={`${keyPrefix}-cur-${idx++}`}>{token}</Fragment>);
      } else {
        nodes.push(<InlineMath key={`${keyPrefix}-im-${idx++}`} expr={inner} />);
      }
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={`${keyPrefix}-b-${idx++}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      nodes.push(<del key={`${keyPrefix}-d-${idx++}`}>{token.slice(2, -2)}</del>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(<em key={`${keyPrefix}-i-${idx++}`}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith('![')) {
      const m = IMAGE_TOKEN_RE.exec(token);
      const src = m ? safeImageSrc(m[2] ?? '') : null;
      if (m && src) {
        const alt = (m[1] ?? '').trim();
        nodes.push(
          <figure key={`${keyPrefix}-img-${idx++}`} className="md-inline-img-card">
            <a href={src} target="_blank" rel="noreferrer noopener" aria-label={alt || '查看原图'}>
              <img src={src} alt={alt || '图片预览'} loading="lazy" className="md-inline-img" />
            </a>
            {alt && <figcaption className="md-inline-img-cap">{alt}</figcaption>}
          </figure>,
        );
      } else {
        nodes.push(<Fragment key={`${keyPrefix}-imgraw-${idx++}`}>{token}</Fragment>);
      }
    } else if (token.startsWith('[')) {
      const m = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      const href = m ? safeHref(m[2] ?? '') : null;
      if (m && href) {
        nodes.push(
          <a key={`${keyPrefix}-a-${idx++}`} href={href} target="_blank" rel="noreferrer noopener" className="md-link">
            {m[1]}
          </a>,
        );
      } else {
        nodes.push(<Fragment key={`${keyPrefix}-raw-${idx++}`}>{token}</Fragment>);
      }
    } else if (token.startsWith('@')) {
      nodes.push(
        <span key={`${keyPrefix}-m-${idx++}`} className="wc-mention-pill">
          {token}
        </span>,
      );
    } else {
      nodes.push(<Fragment key={`${keyPrefix}-f-${idx++}`}>{token}</Fragment>);
    }
    lastIdx = start + token.length;
  }
  if (lastIdx < text.length) {
    nodes.push(<Fragment key={`${keyPrefix}-end`}>{text.slice(lastIdx)}</Fragment>);
  }
  return nodes;
}

export function MarkdownMessage({
  text,
  streaming = false,
  onSmartAction,
}: {
  text: string;
  streaming?: boolean;
  onSmartAction?: (action: SmartUiAction) => void;
}) {
  const { stableText, pendingLabel } = splitStreamingSmartFence(text, streaming);
  const parsedBlocks = parseMarkdownBlocks(stableText);

  return (
    <div className={`md-prose${streaming ? ' is-streaming' : ''}`}>
      {parsedBlocks.map((block, i) => {
        switch (block.type) {
          case 'block_math':
            return <BlockMath key={`bm-${i}`} expr={block.expr} />;
          case 'code_fence':
            return (
              <CodeFence
                key={`cf-${i}`}
                lang={block.lang}
                code={block.code}
                onSmartAction={onSmartAction}
              />
            );
          case 'hr':
            return <hr key={`hr-${i}`} className="md-hr" />;
          case 'heading': {
            const body = renderInline(block.text, `h-${i}`);
            if (block.level === 1) return <h2 key={`h-${i}`} className="md-h1">{body}</h2>;
            if (block.level === 2) return <h3 key={`h-${i}`} className="md-h2">{body}</h3>;
            if (block.level === 3) return <h4 key={`h-${i}`} className="md-h3">{body}</h4>;
            return <h5 key={`h-${i}`} className="md-h4">{body}</h5>;
          }
          case 'table': {
            const colCount = Math.max(
              block.headers.length,
              ...block.rows.map((r) => r.length),
            );
            const headers = Array.from({ length: colCount }, (_, ci) => block.headers[ci] ?? '');
            return (
              <div key={`tbl-${i}`} className="md-table-wrap">
                <table className="md-table">
                  <thead>
                    <tr>
                      {headers.map((h, hi) => (
                        <th key={hi}>{renderInline(h, `th-${i}-${hi}`)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((r, ri) => (
                      <tr key={ri}>
                        {Array.from({ length: colCount }, (_, ci) => (
                          <td key={ci}>{renderInline(r[ci] ?? '', `td-${i}-${ri}-${ci}`)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          }
          case 'callout':
            return (
              <div key={`co-${i}`} className={`md-callout tone-${block.tone}`}>
                <span className="md-callout-label">{block.label}</span>
                <div>{renderInline(block.text, `co-${i}`)}</div>
              </div>
            );
          case 'blockquote':
            return (
              <blockquote key={`bq-${i}`} className="md-quote">
                {renderInline(block.text, `bq-${i}`)}
              </blockquote>
            );
          case 'unordered_list':
            return (
              <ul key={`ul-${i}`} className="md-list">
                {block.items.map((item, li) =>
                  item.checked !== undefined ? (
                    <li key={li} className="md-check-item">
                      <span className={`md-checkbox ${item.checked ? 'is-checked' : ''}`} aria-hidden="true">
                        {item.checked ? '✓' : ''}
                      </span>
                      <span>{renderInline(item.text, `li-${i}-${li}`)}</span>
                    </li>
                  ) : (
                    <li key={li}>{renderInline(item.text, `li-${i}-${li}`)}</li>
                  ),
                )}
              </ul>
            );
          case 'ordered_list':
            return (
              <ol key={`ol-${i}`} className="md-list is-ordered">
                {block.items.map((item, li) => (
                  <li key={li}>{renderInline(item, `ol-${i}-${li}`)}</li>
                ))}
              </ol>
            );
          case 'paragraph': {
            const imagesOnly = extractImageOnlyParagraph(block.text);
            if (imagesOnly) {
              return (
                <div key={`pimg-${i}`} className="md-img-grid">
                  {imagesOnly.map((img, ii) => (
                    <figure key={`${i}-${ii}`} className="md-inline-img-card">
                      <a href={img.src} target="_blank" rel="noreferrer noopener" aria-label={img.alt || '查看原图'}>
                        <img src={img.src} alt={img.alt || '图片预览'} loading="lazy" className="md-inline-img" />
                      </a>
                      {img.alt && <figcaption className="md-inline-img-cap">{img.alt}</figcaption>}
                    </figure>
                  ))}
                </div>
              );
            }
            return (
              <p key={`p-${i}`} className="md-p">
                {renderInline(block.text, `p-${i}`)}
              </p>
            );
          }
        }
      })}
      {pendingLabel && (
        <div className="md-streaming-skeleton" role="status">
          <span className="md-streaming-dot" />
          <span>{pendingLabel}</span>
        </div>
      )}
    </div>
  );
}
