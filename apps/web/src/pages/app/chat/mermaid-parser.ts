export type MermaidNodeShape = 'rect' | 'round' | 'diamond' | 'circle' | 'cylinder';

export interface MermaidFlowNode {
  id: string;
  label: string;
  shape: MermaidNodeShape;
  groupId?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MermaidFlowGroup {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MermaidFlowEdge {
  from: string;
  to: string;
  label?: string;
  dashed: boolean;
  thick: boolean;
  path: string;
  labelX?: number;
  labelY?: number;
}

export interface MermaidFlowchartDiagram {
  kind: 'flowchart';
  direction: 'TD' | 'LR';
  width: number;
  height: number;
  groups: MermaidFlowGroup[];
  nodes: MermaidFlowNode[];
  edges: MermaidFlowEdge[];
}

export interface MermaidSequenceDiagram {
  kind: 'sequence';
  width: number;
  height: number;
  participants: Array<{ id: string; label: string; x: number }>;
  lifelineTop: number;
  lifelineBottom: number;
  steps: Array<
    | { kind: 'message'; fromX: number; toX: number; y: number; text: string; dashed: boolean }
    | { kind: 'note'; x: number; y: number; width: number; text: string }
  >;
}

export interface MermaidMindmapDiagram {
  kind: 'mindmap';
  width: number;
  height: number;
  nodes: Array<{ id: string; label: string; depth: number; x: number; y: number; width: number; height: number }>;
  edges: Array<{ path: string; depth: number }>;
}

export interface MermaidErEntity {
  id: string;
  name: string;
  attrs: Array<{ type: string; name: string; key?: string }>;
  x: number;
  y: number;
  width: number;
  height: number;
  headerHeight: number;
}

export interface MermaidErDiagram {
  kind: 'er';
  width: number;
  height: number;
  entities: MermaidErEntity[];
  relations: Array<{ path: string; label: string; labelX: number; labelY: number }>;
}

export type MermaidDiagram =
  | MermaidFlowchartDiagram
  | MermaidSequenceDiagram
  | MermaidMindmapDiagram
  | MermaidErDiagram;

function unquote(raw: string): string {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function estimateTextWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    width += ch.charCodeAt(0) > 255 ? 13.5 : 7.8;
  }
  return Math.max(88, Math.min(260, Math.round(width + 32)));
}

function parseNodeToken(raw: string): { id: string; label?: string; shape?: MermaidNodeShape } | null {
  const s = raw.trim();
  if (!s) return null;
  const patterns: Array<{ re: RegExp; shape: MermaidNodeShape }> = [
    { re: /^([A-Za-z0-9_-]+)\s*\[\((.+)\)\]$/, shape: 'cylinder' },
    { re: /^([A-Za-z0-9_-]+)\s*\(\((.+)\)\)$/, shape: 'circle' },
    { re: /^([A-Za-z0-9_-]+)\s*\{(.+)\}$/, shape: 'diamond' },
    { re: /^([A-Za-z0-9_-]+)\s*\((.+)\)$/, shape: 'round' },
    { re: /^([A-Za-z0-9_-]+)\s*\[(.+)\]$/, shape: 'rect' },
  ];
  for (const p of patterns) {
    const m = p.re.exec(s);
    if (m) {
      return { id: m[1]!, label: unquote(m[2]!), shape: p.shape };
    }
  }
  const bare = /^([A-Za-z0-9_-]+)$/.exec(s);
  if (bare) return { id: bare[1]! };
  return null;
}

function parseFlowchart(lines: string[], direction: 'TD' | 'LR'): MermaidFlowchartDiagram | null {
  const nodeMap = new Map<string, { id: string; label: string; shape: MermaidNodeShape; groupId?: string }>();
  const degree = new Map<string, number>();
  const groupDefs: Array<{ id: string; label: string }> = [];
  const groupStack: string[] = [];
  const rawEdges: Array<{ from: string; to: string; label?: string; dashed: boolean; thick: boolean }> = [];

  const ensureNode = (raw: string): string | null => {
    const parsed = parseNodeToken(raw);
    if (!parsed) return null;
    const existing = nodeMap.get(parsed.id);
    if (!existing) {
      nodeMap.set(parsed.id, {
        id: parsed.id,
        label: parsed.label ?? parsed.id,
        shape: parsed.shape ?? 'rect',
        groupId: groupStack[groupStack.length - 1],
      });
    } else {
      if (parsed.label) existing.label = parsed.label;
      if (parsed.shape) existing.shape = parsed.shape;
      if (!existing.groupId && groupStack.length > 0) {
        existing.groupId = groupStack[groupStack.length - 1];
      }
    }
    return parsed.id;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('%%') || /^(?:classDef|class|style|linkStyle)\s/i.test(line)) continue;
    const subMatch = /^subgraph\s+([A-Za-z0-9_-]+)(?:\s*\[(.+)\]|\s+(.+))?$/i.exec(line);
    if (subMatch) {
      const id = subMatch[1]!;
      const label = unquote(subMatch[2] ?? subMatch[3] ?? id);
      groupDefs.push({ id, label });
      groupStack.push(id);
      continue;
    }
    if (/^end$/i.test(line)) {
      groupStack.pop();
      continue;
    }

    const edgeMatch =
      /^(.+?)\s*(-->|---|-\.->|-\.-|==>)\s*(?:\|([^|]+)\|\s*)?(.+)$/.exec(line);
    if (edgeMatch) {
      const left = ensureNode(edgeMatch[1]!);
      const right = ensureNode(edgeMatch[4]!);
      if (!left || !right) continue;
      rawEdges.push({
        from: left,
        to: right,
        label: edgeMatch[3]?.trim() || undefined,
        dashed: edgeMatch[2]!.startsWith('-.'),
        thick: edgeMatch[2]!.startsWith('=='),
      });
      degree.set(left, (degree.get(left) ?? 0) + 1);
      degree.set(right, (degree.get(right) ?? 0) + 1);
      continue;
    }

    for (const part of line.split('&')) {
      ensureNode(part);
    }
  }

  if (nodeMap.size === 0 || (rawEdges.length === 0 && nodeMap.size < 2)) return null;

  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const id of nodeMap.keys()) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }
  for (const e of rawEdges) {
    if (e.from === e.to) continue;
    adj.get(e.from)!.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }
  const layer = new Map<string, number>();
  const queue = [...nodeMap.keys()].filter((id) => (inDegree.get(id) ?? 0) === 0);
  if (queue.length === 0) queue.push([...nodeMap.keys()][0]!);
  for (const id of queue) layer.set(id, 0);

  const visited = new Map<string, number>();
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const lv = layer.get(cur) ?? 0;
    for (const next of adj.get(cur) ?? []) {
      const cnt = (visited.get(next) ?? 0) + 1;
      visited.set(next, cnt);
      if (cnt > nodeMap.size) continue;
      if ((layer.get(next) ?? -1) < lv + 1) {
        layer.set(next, lv + 1);
        queue.push(next);
      }
    }
  }
  for (const id of nodeMap.keys()) {
    if (!layer.has(id)) layer.set(id, 0);
  }

  const layers = new Map<number, string[]>();
  for (const [id, lv] of layer.entries()) {
    const bucket = layers.get(lv) ?? [];
    bucket.push(id);
    layers.set(lv, bucket);
  }
  const sortedLayers = [...layers.keys()].sort((a, b) => a - b);
  const padding = groupDefs.length > 0 ? 44 : 28;
  const gapX = direction === 'LR' ? 72 : 36;
  const gapY = direction === 'TD' ? 58 : 32;
  const nodeH = 42;

  const placed = new Map<string, MermaidFlowNode>();
  let maxCross = 0;
  const sizedLayers = sortedLayers.map((lv) => {
    const items = (layers.get(lv) ?? []).map((id) => {
      const meta = nodeMap.get(id)!;
      const baseW = estimateTextWidth(meta.label);
      const w = meta.shape === 'diamond' ? Math.max(baseW, 112) : meta.shape === 'circle' ? Math.max(54, Math.min(92, baseW * 0.72)) : baseW;
      const h = meta.shape === 'diamond' ? 54 : meta.shape === 'circle' ? Math.max(54, Math.min(72, w)) : meta.shape === 'cylinder' ? 48 : nodeH;
      return { meta, w, h };
    });
    const span =
      direction === 'TD'
        ? items.reduce((s, it) => s + it.w, 0) + gapX * Math.max(0, items.length - 1)
        : items.reduce((s, it) => s + it.h, 0) + gapY * Math.max(0, items.length - 1);
    const thick = direction === 'TD' ? Math.max(...items.map((it) => it.h)) : Math.max(...items.map((it) => it.w));
    if (span > maxCross) maxCross = span;
    return { lv, items, span, thick };
  });

  let cursor = padding;
  for (const info of sizedLayers) {
    let cross = padding + (maxCross - info.span) / 2;
    for (const { meta, w, h } of info.items) {
      if (direction === 'TD') {
        placed.set(meta.id, { ...meta, x: cross, y: cursor + (info.thick - h) / 2, width: w, height: h });
        cross += w + gapX;
      } else {
        placed.set(meta.id, { ...meta, x: cursor + (info.thick - w) / 2, y: cross, width: w, height: h });
        cross += h + gapY;
      }
    }
    cursor += info.thick + (direction === 'TD' ? gapY : gapX);
  }

  const groups: MermaidFlowGroup[] = [];
  for (const g of groupDefs) {
    const members = [...placed.values()].filter((n) => n.groupId === g.id);
    if (!members.length) continue;
    const minX = Math.min(...members.map((n) => n.x));
    const minY = Math.min(...members.map((n) => n.y));
    const maxX = Math.max(...members.map((n) => n.x + n.width));
    const maxY = Math.max(...members.map((n) => n.y + n.height));
    groups.push({
      id: g.id,
      label: g.label,
      x: Math.round(minX - 18),
      y: Math.round(minY - 30),
      width: Math.round(Math.max(maxX - minX + 36, estimateTextWidth(g.label) + 16)),
      height: Math.round(maxY - minY + 46),
    });
  }

  const width = Math.max(240, Math.round(direction === 'TD' ? maxCross + padding * 2 : cursor - gapX + padding));
  const height = Math.max(120, Math.round(direction === 'TD' ? cursor - gapY + padding : maxCross + padding * 2));

  const edges: MermaidFlowEdge[] = rawEdges.map((edge) => {
    const a = placed.get(edge.from)!;
    const b = placed.get(edge.to)!;
    if (direction === 'TD') {
      const sx = a.x + a.width / 2;
      const sy = a.y + a.height;
      const tx = b.x + b.width / 2;
      const ty = b.y;
      const midY = (sy + ty) / 2;
      return {
        ...edge,
        path: `M ${sx} ${sy} C ${sx} ${midY}, ${tx} ${midY}, ${tx} ${ty}`,
        labelX: (sx + tx) / 2,
        labelY: midY - 6,
      };
    }
    const sx = a.x + a.width;
    const sy = a.y + a.height / 2;
    const tx = b.x;
    const ty = b.y + b.height / 2;
    const midX = (sx + tx) / 2;
    return {
      ...edge,
      path: `M ${sx} ${sy} C ${midX} ${sy}, ${midX} ${ty}, ${tx} ${ty}`,
      labelX: midX,
      labelY: (sy + ty) / 2 - 8,
    };
  });

  return { kind: 'flowchart', direction, width, height, groups, nodes: [...placed.values()], edges };
}

function parseSequence(lines: string[]): MermaidSequenceDiagram | null {
  const participantMap = new Map<string, string>();
  const rawSteps: Array<
    | { kind: 'message'; from: string; to: string; text: string; dashed: boolean }
    | { kind: 'note'; from: string; to: string; text: string }
  > = [];

  const ensure = (id: string, label?: string) => {
    if (!participantMap.has(id)) participantMap.set(id, label?.trim() || id);
    else if (label?.trim()) participantMap.set(id, label.trim());
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('%%')) continue;
    const pMatch = /^(?:participant|actor)\s+([A-Za-z0-9_-]+)(?:\s+as\s+(.+))?$/i.exec(line);
    if (pMatch) {
      ensure(pMatch[1]!, pMatch[2]);
      continue;
    }
    const noteMatch = /^Note\s+(?:over|left of|right of)\s+([A-Za-z0-9_-]+)(?:\s*,\s*([A-Za-z0-9_-]+))?\s*:\s*(.+)$/i.exec(line);
    if (noteMatch) {
      ensure(noteMatch[1]!);
      if (noteMatch[2]) ensure(noteMatch[2]);
      rawSteps.push({ kind: 'note', from: noteMatch[1]!, to: noteMatch[2] ?? noteMatch[1]!, text: noteMatch[3]!.trim() });
      continue;
    }
    const msgMatch = /^([A-Za-z0-9_-]+?)\s*(-->>|->>|-->|->)\s*([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(line);
    if (msgMatch) {
      ensure(msgMatch[1]!);
      ensure(msgMatch[3]!);
      rawSteps.push({
        kind: 'message',
        from: msgMatch[1]!,
        to: msgMatch[3]!,
        dashed: msgMatch[2]!.startsWith('--'),
        text: msgMatch[4]!.trim(),
      });
      continue;
    }
    return null;
  }

  if (participantMap.size < 2 || rawSteps.length === 0) return null;
  const colGap = 156;
  const paddingX = 86;
  const participants = [...participantMap.entries()].map(([id, label], idx) => ({
    id,
    label,
    x: paddingX + idx * colGap,
  }));
  const xById = new Map(participants.map((p) => [p.id, p.x]));
  const lifelineTop = 58;
  let y = lifelineTop + 34;
  const steps = rawSteps.map((step) => {
    if (step.kind === 'message') {
      const entry = {
        kind: 'message' as const,
        fromX: xById.get(step.from)!,
        toX: xById.get(step.to)!,
        y,
        text: step.text,
        dashed: step.dashed,
      };
      y += 46;
      return entry;
    }
    const minX = Math.min(xById.get(step.from)!, xById.get(step.to)!);
    const maxX = Math.max(xById.get(step.from)!, xById.get(step.to)!);
    const noteW = Math.max(120, maxX - minX + 96);
    const entry = { kind: 'note' as const, x: (minX + maxX) / 2 - noteW / 2, y: y - 14, width: noteW, text: step.text };
    y += 42;
    return entry;
  });

  return {
    kind: 'sequence',
    width: Math.max(320, paddingX * 2 + (participants.length - 1) * colGap),
    height: y + 18,
    participants,
    lifelineTop,
    lifelineBottom: y + 4,
    steps,
  };
}

function parseMindmap(lines: string[]): MermaidMindmapDiagram | null {
  type Node = { id: string; label: string; depth: number; indent: number; children: Node[]; width: number; height: number; x: number; y: number };
  const stack: Node[] = [];
  const all: Node[] = [];
  let root: Node | null = null;
  for (const rawLine of lines) {
    const expanded = rawLine.replace(/\t/g, '  ');
    const trimmed = expanded.trim();
    if (!trimmed || trimmed.startsWith('%%')) continue;
    const indent = expanded.length - expanded.trimStart().length;
    const label = unquote(trimmed.replace(/^root\s*/i, '').replace(/^[([{}]+|[)\]}]+$/g, '').trim());
    if (!label) continue;
    const node: Node = { id: `mm-${all.length}`, label, depth: 0, indent, children: [], width: Math.min(200, Math.max(76, estimateTextWidth(label))), height: 34, x: 0, y: 0 };
    while (stack.length && stack[stack.length - 1]!.indent >= indent) stack.pop();
    if (!stack.length) {
      if (!root) root = node;
      else { node.depth = 1; root.children.push(node); }
    } else {
      const parent = stack[stack.length - 1]!;
      node.depth = parent.depth + 1;
      parent.children.push(node);
    }
    stack.push(node);
    all.push(node);
  }
  if (!root || all.length < 2) return null;
  const maxWByDepth = new Map<number, number>();
  for (const n of all) maxWByDepth.set(n.depth, Math.max(maxWByDepth.get(n.depth) ?? 0, n.width));
  const depthX = new Map<number, number>();
  let cx = 24;
  for (let d = 0; d <= Math.max(...all.map((n) => n.depth)); d += 1) {
    depthX.set(d, cx);
    cx += (maxWByDepth.get(d) ?? 100) + 46;
  }
  let leafY = 24;
  const edges: Array<{ path: string; depth: number }> = [];
  const place = (node: Node): number => {
    node.x = depthX.get(node.depth) ?? 24;
    if (!node.children.length) {
      node.y = leafY;
      leafY += node.height + 14;
      return node.y + node.height / 2;
    }
    const centers = node.children.map(place);
    const cy = (centers[0]! + centers[centers.length - 1]!) / 2;
    node.y = cy - node.height / 2;
    for (const child of node.children) {
      const sx = node.x + node.width;
      const sy = node.y + node.height / 2;
      const tx = child.x;
      const ty = child.y + child.height / 2;
      const mx = (sx + tx) / 2;
      edges.push({ path: `M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}`, depth: child.depth });
    }
    return cy;
  };
  place(root);
  return {
    kind: 'mindmap',
    width: Math.max(320, Math.round(cx - 46 + 24)),
    height: Math.max(150, Math.round(leafY - 14 + 24)),
    nodes: all.map(({ id, label, depth, x, y, width, height }) => ({ id, label, depth, x, y, width, height })),
    edges,
  };
}

function parseErDiagram(lines: string[]): MermaidErDiagram | null {
  const entityMap = new Map<string, Array<{ type: string; name: string; key?: string }>>();
  const rels: Array<{ from: string; to: string; label: string }> = [];
  let active: string | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('%%')) continue;
    if (active) {
      if (line === '}') { active = null; continue; }
      const m = /^([A-Za-z0-9_<>[\]]+)\s+([A-Za-z0-9_-]+)(?:\s+(PK|FK|UK))?/i.exec(line);
      if (m) entityMap.get(active)!.push({ type: m[1]!, name: m[2]!, key: m[3]?.toUpperCase() });
      continue;
    }
    const start = /^([A-Za-z0-9_-]+)\s*\{$/.exec(line);
    if (start) { if (!entityMap.has(start[1]!)) entityMap.set(start[1]!, []); active = start[1]!; continue; }
    const rel = /^([A-Za-z0-9_-]+)\s+[|o}{]{2}(?:--|\.\.)[|o}{]{2}\s+([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(line);
    if (rel) {
      if (!entityMap.has(rel[1]!)) entityMap.set(rel[1]!, []);
      if (!entityMap.has(rel[2]!)) entityMap.set(rel[2]!, []);
      rels.push({ from: rel[1]!, to: rel[2]!, label: unquote(rel[3]!) });
      continue;
    }
    return null;
  }
  if (!entityMap.size) return null;
  const entries = [...entityMap.entries()].slice(0, 12);
  const cols = Math.min(entries.length, 3);
  const colW = 190;
  const gapX = 64;
  const gapY = 48;
  const placed = new Map<string, MermaidErEntity>();
  let maxY = 120;
  const entities: MermaidErEntity[] = entries.map(([name, attrs], idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const height = 32 + Math.max(1, attrs.length) * 24 + 8;
    const entity: MermaidErEntity = {
      id: name,
      name,
      attrs,
      x: 24 + col * (colW + gapX),
      y: 24 + row * (130 + gapY),
      width: colW,
      height,
      headerHeight: 32,
    };
    maxY = Math.max(maxY, entity.y + entity.height + 24);
    placed.set(name, entity);
    return entity;
  });
  const relations = rels
    .filter((r) => placed.has(r.from) && placed.has(r.to))
    .map((r) => {
      const a = placed.get(r.from)!;
      const b = placed.get(r.to)!;
      const sx = a.x + a.width / 2;
      const sy = a.y + a.height / 2;
      const tx = b.x + b.width / 2;
      const ty = b.y + b.height / 2;
      return { path: `M ${sx} ${sy} L ${tx} ${ty}`, label: r.label, labelX: (sx + tx) / 2, labelY: (sy + ty) / 2 - 6 };
    });
  return {
    kind: 'er',
    width: Math.max(320, 48 + cols * colW + (cols - 1) * gapX),
    height: Math.max(150, maxY),
    entities,
    relations,
  };
}

export function parseMermaidDiagram(raw: string): MermaidDiagram | null {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && !lines[0]!.trim()) lines.shift();
  if (!lines.length) return null;
  const header = lines[0]!.trim();
  const rest = lines.slice(1);
  const flow = /^(?:flowchart|graph)\s+(TD|TB|LR)$/i.exec(header);
  if (flow) return parseFlowchart(rest, flow[1]!.toUpperCase() === 'LR' ? 'LR' : 'TD');
  if (/^sequenceDiagram$/i.test(header)) return parseSequence(rest);
  if (/^mindmap$/i.test(header)) return parseMindmap(rest);
  if (/^erDiagram$/i.test(header)) return parseErDiagram(rest);
  return null;
}
