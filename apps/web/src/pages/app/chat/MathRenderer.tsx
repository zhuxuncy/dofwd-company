import { Check, Copy } from 'lucide-react';
import { Fragment, useState, type ReactNode } from 'react';

const LATEX_SYMBOLS: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
  zeta: 'ζ', eta: 'η', theta: 'θ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ',
  pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', varphi: 'φ', chi: 'χ',
  psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  sum: '∑', prod: '∏', int: '∫', iint: '∬', partial: '∂', nabla: '∇',
  pm: '±', mp: '∓', times: '×', div: '÷', cdot: '·', ast: '∗',
  le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈',
  equiv: '≡', sim: '∼', propto: '∝', infty: '∞',
  in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', cup: '∪', cap: '∩',
  forall: '∀', exists: '∃', land: '∧', lor: '∨', neg: '¬',
  rightarrow: '→', to: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐',
  leftrightarrow: '↔', Leftrightarrow: '⇔', mapsto: '↦',
  ldots: '…', cdots: '⋯', dots: '…', quad: ' ', qquad: '  ',
  '%': '%', '{': '{', '}': '}', ',': ' ', ';': ' ',
};

function readGroup(src: string, start: number): { content: string; end: number } {
  if (src[start] === '{') {
    let depth = 0;
    for (let i = start; i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          return { content: src.slice(start + 1, i), end: i + 1 };
        }
      }
    }
    return { content: src.slice(start + 1), end: src.length };
  }
  if (src[start] === '\\') {
    const m = /^\\[a-zA-Z]+/.exec(src.slice(start));
    if (m) return { content: m[0], end: start + m[0].length };
  }
  return { content: src[start] ?? '', end: start + 1 };
}

/**
 * Pure-React XSS-safe LaTeX subset renderer (zero dangerouslySetInnerHTML, zero heavy deps).
 * Covers fractions, roots, superscripts/subscripts, text/bold wrappers, Greek letters & math operators.
 */
function parseMathNodes(src: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '\\') {
      const cmdMatch = /^\\([a-zA-Z]+|.)/.exec(src.slice(i));
      if (!cmdMatch) {
        i += 1;
        continue;
      }
      const cmd = cmdMatch[1]!;
      i += cmdMatch[0].length;
      if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
        while (src[i] === ' ') i += 1;
        const num = readGroup(src, i);
        i = num.end;
        while (src[i] === ' ') i += 1;
        const den = readGroup(src, i);
        i = den.end;
        nodes.push(
          <span key={`${keyPrefix}-f-${k++}`} className="md-math-frac">
            <span className="md-math-num">{parseMathNodes(num.content, `${keyPrefix}-fn-${k}`)}</span>
            <span className="md-math-den">{parseMathNodes(den.content, `${keyPrefix}-fd-${k}`)}</span>
          </span>,
        );
      } else if (cmd === 'sqrt') {
        while (src[i] === ' ') i += 1;
        const inner = readGroup(src, i);
        i = inner.end;
        nodes.push(
          <span key={`${keyPrefix}-r-${k++}`} className="md-math-sqrt">
            <span className="md-math-rad">√</span>
            <span className="md-math-radicand">{parseMathNodes(inner.content, `${keyPrefix}-ri-${k}`)}</span>
          </span>,
        );
      } else if (cmd === 'text' || cmd === 'mathrm') {
        while (src[i] === ' ') i += 1;
        const inner = readGroup(src, i);
        i = inner.end;
        nodes.push(<span key={`${keyPrefix}-tx-${k++}`} className="md-math-text">{inner.content}</span>);
      } else if (cmd === 'mathbf' || cmd === 'textbf') {
        while (src[i] === ' ') i += 1;
        const inner = readGroup(src, i);
        i = inner.end;
        nodes.push(<strong key={`${keyPrefix}-mb-${k++}`}>{parseMathNodes(inner.content, `${keyPrefix}-mb-${k}`)}</strong>);
      } else if (cmd === 'left' || cmd === 'right') {
        continue;
      } else if (Object.hasOwn(LATEX_SYMBOLS, cmd)) {
        nodes.push(<Fragment key={`${keyPrefix}-s-${k++}`}>{LATEX_SYMBOLS[cmd]}</Fragment>);
      } else {
        nodes.push(<Fragment key={`${keyPrefix}-u-${k++}`}>{cmd}</Fragment>);
      }
      continue;
    }

    if (ch === '^' || ch === '_') {
      const group = readGroup(src, i + 1);
      i = group.end;
      const Tag = ch === '^' ? 'sup' : 'sub';
      nodes.push(<Tag key={`${keyPrefix}-${ch}-${k++}`}>{parseMathNodes(group.content, `${keyPrefix}-g-${k}`)}</Tag>);
      continue;
    }

    if (ch === '{' || ch === '}') {
      i += 1;
      continue;
    }

    let j = i;
    while (j < src.length && !'\\^_{}'.includes(src[j]!)) j += 1;
    nodes.push(<Fragment key={`${keyPrefix}-p-${k++}`}>{src.slice(i, j)}</Fragment>);
    i = j;
  }
  return nodes;
}

export function InlineMath({ expr }: { expr: string }) {
  return <span className="md-math-inline">{parseMathNodes(expr.trim(), 'im')}</span>;
}

export function BlockMath({ expr }: { expr: string }) {
  const [copied, setCopied] = useState(false);
  async function copyLatex() {
    try {
      await navigator.clipboard.writeText(expr.trim());
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard failure.
    }
  }
  return (
    <div className="md-math-block">
      <div className="md-math-expr">{parseMathNodes(expr.trim(), 'bm')}</div>
      <button type="button" className="md-copy-btn md-math-copy" onClick={() => void copyLatex()} title="复制 LaTeX">
        {copied ? <Check size={11} /> : <Copy size={11} />}
      </button>
    </div>
  );
}
