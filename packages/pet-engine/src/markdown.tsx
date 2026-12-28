import type { ReactNode } from 'react';

function renderInline(line: string, keyPrefix: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = regex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      parts.push(line.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(<strong key={`${keyPrefix}-b-${idx}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code key={`${keyPrefix}-c-${idx}`} className="pet-md-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(<em key={`${keyPrefix}-i-${idx}`}>{token.slice(1, -1)}</em>);
    }
    lastIndex = match.index + token.length;
    idx += 1;
  }
  if (lastIndex < line.length) {
    parts.push(line.slice(lastIndex));
  }
  return parts;
}

/**
 * Safe lightweight Markdown renderer for pet notes (no dangerouslySetInnerHTML).
 */
export function PetMarkdownPreview({ content }: { content: string }) {
  const lines = content.split(/\r?\n/);
  const nodes: ReactNode[] = [];
  let inCode = false;
  let codeLines: string[] = [];

  const flushCode = (idx: number) => {
    nodes.push(
      <pre key={`code-${idx}`} className="pet-md-pre">
        <code>{codeLines.join('\n')}</code>
      </pre>,
    );
    codeLines = [];
  };

  lines.forEach((raw, idx) => {
    if (raw.trim().startsWith('```')) {
      if (inCode) {
        flushCode(idx);
        inCode = false;
      } else {
        inCode = true;
      }
      return;
    }
    if (inCode) {
      codeLines.push(raw);
      return;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      nodes.push(<div key={`sp-${idx}`} className="pet-md-spacer" />);
      return;
    }
    if (trimmed.startsWith('### ')) {
      nodes.push(<h4 key={`h3-${idx}`}>{renderInline(trimmed.slice(4), `h3-${idx}`)}</h4>);
    } else if (trimmed.startsWith('## ')) {
      nodes.push(<h3 key={`h2-${idx}`}>{renderInline(trimmed.slice(3), `h2-${idx}`)}</h3>);
    } else if (trimmed.startsWith('# ')) {
      nodes.push(<h2 key={`h1-${idx}`}>{renderInline(trimmed.slice(2), `h1-${idx}`)}</h2>);
    } else if (trimmed.startsWith('- [x] ') || trimmed.startsWith('- [X] ')) {
      nodes.push(
        <div key={`chk-${idx}`} className="pet-md-li">
          <span>☑</span>
          <span style={{ textDecoration: 'line-through', opacity: 0.7 }}>
            {renderInline(trimmed.slice(6), `chk-${idx}`)}
          </span>
        </div>,
      );
    } else if (trimmed.startsWith('- [ ] ')) {
      nodes.push(
        <div key={`unchk-${idx}`} className="pet-md-li">
          <span>☐</span>
          <span>{renderInline(trimmed.slice(6), `unchk-${idx}`)}</span>
        </div>,
      );
    } else if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      nodes.push(
        <div key={`li-${idx}`} className="pet-md-li">
          <span>•</span>
          <span>{renderInline(trimmed.slice(2), `li-${idx}`)}</span>
        </div>,
      );
    } else if (trimmed.startsWith('> ')) {
      nodes.push(<blockquote key={`bq-${idx}`}>{renderInline(trimmed.slice(2), `bq-${idx}`)}</blockquote>);
    } else {
      nodes.push(<p key={`p-${idx}`}>{renderInline(raw, `p-${idx}`)}</p>);
    }
  });

  if (inCode) flushCode(lines.length);
  return <div className="pet-md-body">{nodes}</div>;
}
