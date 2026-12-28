import { Code2, Download, Maximize2, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import type { MermaidDiagram } from './mermaid-parser';

function MermaidSvg({ diagram, markerId }: { diagram: MermaidDiagram; markerId: string }) {
  if (diagram.kind === 'mindmap') {
    return (
      <svg className="md-mermaid-svg" viewBox={`0 0 ${diagram.width} ${diagram.height}`} width={diagram.width} height={diagram.height} role="img" aria-label="思维导图">
        {diagram.edges.map((e, i) => (
          <path key={i} d={e.path} fill="none" stroke="var(--wc-accent)" strokeWidth={e.depth === 1 ? 2 : 1.4} opacity={0.78} />
        ))}
        {diagram.nodes.map((n) => (
          <g key={n.id}>
            <rect
              x={n.x}
              y={n.y}
              width={n.width}
              height={n.height}
              rx={n.depth === 0 ? 17 : 10}
              className={n.depth === 0 ? 'md-mm-root' : n.depth === 1 ? 'md-mm-branch' : 'md-mm-node'}
            />
            <text
              x={n.x + n.width / 2}
              y={n.y + n.height / 2 + 4}
              textAnchor="middle"
              className={n.depth === 0 ? 'md-mm-root-text' : 'md-mm-text'}
            >
              {n.label}
            </text>
          </g>
        ))}
      </svg>
    );
  }

  if (diagram.kind === 'er') {
    return (
      <svg className="md-mermaid-svg" viewBox={`0 0 ${diagram.width} ${diagram.height}`} width={diagram.width} height={diagram.height} role="img" aria-label="关系图">
        {diagram.relations.map((r, i) => (
          <g key={i}>
            <path d={r.path} fill="none" stroke="var(--wc-accent)" strokeWidth={1.5} />
            {r.label && <text x={r.labelX} y={r.labelY} textAnchor="middle" className="md-mm-edge-label">{r.label}</text>}
          </g>
        ))}
        {diagram.entities.map((ent) => (
          <g key={ent.id}>
            <rect x={ent.x} y={ent.y} width={ent.width} height={ent.height} rx={10} className="md-mm-node" />
            <text x={ent.x + ent.width / 2} y={ent.y + 20} textAnchor="middle" className="md-mm-er-title">{ent.name}</text>
            {ent.attrs.map((a, idx) => (
              <g key={idx}>
                <line x1={ent.x + 1} y1={ent.y + ent.headerHeight + idx * 24} x2={ent.x + ent.width - 1} y2={ent.y + ent.headerHeight + idx * 24} stroke="var(--wc-border)" />
                <text x={ent.x + 10} y={ent.y + ent.headerHeight + idx * 24 + 16} className="md-mm-edge-label">{`${a.type} ${a.name}`}</text>
                {a.key && <text x={ent.x + ent.width - 10} y={ent.y + ent.headerHeight + idx * 24 + 16} textAnchor="end" className="md-mm-er-key">{a.key}</text>}
              </g>
            ))}
          </g>
        ))}
      </svg>
    );
  }

  if (diagram.kind === 'sequence') {
    return (
      <svg className="md-mermaid-svg" viewBox={`0 0 ${diagram.width} ${diagram.height}`} width={diagram.width} height={diagram.height} role="img" aria-label="时序图">
        <defs>
          <marker id={markerId} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
            <path d="M 0 1 L 7 4 L 0 7 Z" fill="var(--wc-accent)" />
          </marker>
        </defs>
        {diagram.participants.map((p) => (
          <g key={p.id}>
            <line x1={p.x} y1={diagram.lifelineTop} x2={p.x} y2={diagram.lifelineBottom} stroke="var(--wc-border-strong)" strokeDasharray="4 4" />
            <rect x={p.x - 58} y={16} width={116} height={36} rx={10} className="md-mm-node" />
            <text x={p.x} y={39} textAnchor="middle" className="md-mm-text">{p.label}</text>
          </g>
        ))}
        {diagram.steps.map((s, i) =>
          s.kind === 'note' ? (
            <g key={i}>
              <rect x={s.x} y={s.y} width={s.width} height={28} rx={7} className="md-mm-note" />
              <text x={s.x + s.width / 2} y={s.y + 18} textAnchor="middle" className="md-mm-edge-label">{s.text}</text>
            </g>
          ) : (
            <g key={i}>
              <line
                x1={s.fromX}
                y1={s.y}
                x2={s.toX}
                y2={s.y}
                stroke="var(--wc-accent)"
                strokeWidth={1.6}
                strokeDasharray={s.dashed ? '5 4' : undefined}
                markerEnd={`url(#${markerId})`}
              />
              <text x={(s.fromX + s.toX) / 2} y={s.y - 7} textAnchor="middle" className="md-mm-edge-label">{s.text}</text>
            </g>
          ),
        )}
      </svg>
    );
  }

  return (
    <svg className="md-mermaid-svg" viewBox={`0 0 ${diagram.width} ${diagram.height}`} width={diagram.width} height={diagram.height} role="img" aria-label="流程图">
      <defs>
        <marker id={markerId} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
          <path d="M 0 1 L 7 4 L 0 7 Z" fill="var(--wc-accent)" />
        </marker>
      </defs>
      {diagram.groups.map((g) => (
        <g key={g.id}>
          <rect x={g.x} y={g.y} width={g.width} height={g.height} rx={12} className="md-mm-group" />
          <text x={g.x + 12} y={g.y + 19} className="md-mm-edge-label">{g.label}</text>
        </g>
      ))}
      {diagram.edges.map((e, i) => (
        <g key={i}>
          <path
            d={e.path}
            fill="none"
            stroke="var(--wc-accent)"
            strokeWidth={e.thick ? 2.4 : 1.6}
            strokeDasharray={e.dashed ? '5 4' : undefined}
            markerEnd={`url(#${markerId})`}
          />
          {e.label && e.labelX !== undefined && e.labelY !== undefined && (
            <text x={e.labelX} y={e.labelY} textAnchor="middle" className="md-mm-edge-label">{e.label}</text>
          )}
        </g>
      ))}
      {diagram.nodes.map((n) => {
        const cx = n.x + n.width / 2;
        const cy = n.y + n.height / 2;
        return (
          <g key={n.id}>
            {n.shape === 'diamond' ? (
              <polygon points={`${cx},${n.y} ${n.x + n.width},${cy} ${cx},${n.y + n.height} ${n.x},${cy}`} className="md-mm-node" />
            ) : n.shape === 'circle' ? (
              <ellipse cx={cx} cy={cy} rx={n.width / 2} ry={n.height / 2} className="md-mm-node" />
            ) : n.shape === 'cylinder' ? (
              <g>
                <path d={`M ${n.x} ${n.y + 8} v ${n.height - 16} a ${n.width / 2} 8 0 0 0 ${n.width} 0 v ${-(n.height - 16)}`} className="md-mm-node" />
                <ellipse cx={cx} cy={n.y + 8} rx={n.width / 2} ry={8} className="md-mm-node" />
              </g>
            ) : (
              <rect x={n.x} y={n.y} width={n.width} height={n.height} rx={n.shape === 'round' ? n.height / 2 : 10} className="md-mm-node" />
            )}
            <text x={cx} y={cy + (n.shape === 'cylinder' ? 7 : 4)} textAnchor="middle" className="md-mm-text">{n.label}</text>
          </g>
        );
      })}
    </svg>
  );
}

export function MermaidCard({ diagram, source }: { diagram: MermaidDiagram; source: string }) {
  const markerId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [showSource, setShowSource] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);
  const canvasRef = useRef<HTMLDivElement>(null);

  const title =
    diagram.kind === 'sequence'
      ? '时序图'
      : diagram.kind === 'mindmap'
        ? '思维导图'
        : diagram.kind === 'er'
          ? '关系图'
          : '流程图';

  function downloadSvg() {
    const svg = canvasRef.current?.querySelector('svg');
    if (!svg) return;
    const blob = new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n${svg.outerHTML}`], {
      type: 'image/svg+xml;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `diagram-${diagram.kind}.svg`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <section className="md-mermaid-card" aria-label={title}>
        <header className="md-mermaid-head">
          <strong>{title}</strong>
          <div className="md-mermaid-tools">
            <button type="button" className="md-copy-btn" onClick={() => setShowSource((v) => !v)}>
              <Code2 size={12} /> {showSource ? '图形' : '源码'}
            </button>
            <button type="button" className="md-copy-btn" onClick={downloadSvg}>
              <Download size={12} /> SVG
            </button>
            <button type="button" className="md-copy-btn" onClick={() => setZoomOpen(true)}>
              <Maximize2 size={12} /> 放大
            </button>
          </div>
        </header>
        {showSource ? (
          <pre className="md-code-pre">
            <code>{source}</code>
          </pre>
        ) : (
          <div className="md-mermaid-canvas" ref={canvasRef}>
            <MermaidSvg diagram={diagram} markerId={markerId} />
          </div>
        )}
      </section>

      {zoomOpen && (
        <div className="wc-lightbox" role="dialog" aria-modal="true" onClick={() => setZoomOpen(false)}>
          <div className="wc-lightbox-panel" onClick={(e) => e.stopPropagation()}>
            <div className="wc-lightbox-head">
              <span style={{ fontSize: 13, fontWeight: 600 }}>{title} · 放大预览</span>
              <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost ui-btn-icon" aria-label="关闭" onClick={() => setZoomOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="md-mermaid-canvas is-zoom">
              <MermaidSvg diagram={diagram} markerId={`${markerId}-zoom`} />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
