import type { AiRoleKey } from './agent-skills.js';
import { AI_ROLE_KEYS } from './agent-skills.js';
import { DomainError } from './errors.js';

export const SKILL_FILE_CATEGORIES = ['reference', 'template', 'script'] as const;
export type SkillFileCategory = (typeof SKILL_FILE_CATEGORIES)[number];

export const SKILL_SCRIPT_EXECUTION_POLICIES = [
  'disabled_untrusted',
  'allowlisted_builtin',
] as const;
export type SkillScriptExecutionPolicy = (typeof SKILL_SCRIPT_EXECUTION_POLICIES)[number];

export const SKILL_PACKAGE_LIMITS = {
  maxZipBytes: 2 * 1024 * 1024,
  maxUnpackedBytes: 2 * 1024 * 1024,
  maxFiles: 30,
  maxSingleFileBytes: 512 * 1024,
  maxSkillMdBytes: 128 * 1024,
} as const;

export const SKILL_CATEGORY_DIR_MAP: Record<SkillFileCategory, string> = {
  reference: 'references',
  template: 'templates',
  script: 'scripts',
};

export const SKILL_DIR_CATEGORY_MAP: Record<string, SkillFileCategory> = {
  references: 'reference',
  templates: 'template',
  scripts: 'script',
};

export const ALLOWED_SKILL_FILE_EXTENSIONS: Record<SkillFileCategory, readonly string[]> = {
  reference: ['.md', '.txt', '.json', '.yaml', '.yml', '.csv'],
  template: ['.md', '.txt', '.json', '.yaml', '.yml', '.sh', '.html', '.xml'],
  script: ['.js', '.mjs', '.cjs', '.ts', '.py', '.sh', '.rb'],
};

const EXT_MIME_MAP: Record<string, string> = {
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.sh': 'text/x-shellscript; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.ts': 'text/typescript; charset=utf-8',
  '.py': 'text/x-python; charset=utf-8',
  '.rb': 'text/x-ruby; charset=utf-8',
};

export interface SkillPackageFile {
  id: string;
  category: SkillFileCategory;
  relativePath: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  executionPolicy: SkillScriptExecutionPolicy;
  createdAt?: string;
}

export interface RuntimeSkillAsset {
  skillKey: string;
  category: 'reference' | 'template';
  relativePath: string;
  content: string;
}

export interface ParsedSkillMarkdown {
  name: string;
  skillKey?: string;
  roleKey?: AiRoleKey;
  triggerHint: string;
  instructions: string;
  outputFormat: string;
  guardChecklist: string[];
  defaultEnabled: boolean;
  version: number;
  rawMarkdown: string;
}

export interface RenderSkillMarkdownInput {
  name: string;
  skillKey: string;
  roleKey: AiRoleKey;
  triggerHint?: string;
  instructions: string;
  outputFormat?: string;
  guardChecklist?: readonly string[];
  defaultEnabled?: boolean;
  version?: number;
}

export interface RenderDshSkillMarkdownInput extends RenderSkillMarkdownInput {
  dshName: string;
}

export const DSH_SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_DSH_SKILL_NAME_LENGTH = 64;

/**
 * Validates whether a skill invocation name complies with DSH's kebab-case grammar.
 */
export function isValidDshSkillName(name: string): boolean {
  return name.length > 0 && name.length <= MAX_DSH_SKILL_NAME_LENGTH && DSH_SKILL_NAME_RE.test(name);
}

/**
 * Pure JS deterministic FNV-1a 32-bit hash formatted as 8 lowercase hex chars.
 * Kept dependency-free because `@dofwd-company/contracts` is shared with the browser.
 */
function fnv1aHex8(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Maps a business skillKey (e.g. `content.xiaohongshu_note`) to a DSH-compatible
 * lowercase kebab-case invocation name (`content-xiaohongshu-note`).
 */
export function skillKeyToDshName(skillKey: string): string {
  const cleaned = skillKey
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned) {
    return `skill-${fnv1aHex8(skillKey)}`;
  }
  if (cleaned.length <= MAX_DSH_SKILL_NAME_LENGTH) {
    return cleaned;
  }
  const truncated = cleaned.slice(0, MAX_DSH_SKILL_NAME_LENGTH).replace(/-+$/g, '');
  return truncated || `skill-${fnv1aHex8(skillKey)}`;
}

export interface ResolvedDshSkillInvocationName<T extends { skillKey: string; source?: string }> {
  item: T;
  dshName: string;
  baseSlug: string;
  collision: boolean;
}

/**
 * Assigns unique, deterministic DSH invocation names within a role skill set.
 * Official skills (`source !== 'custom'`) claim their canonical slug before custom skills,
 * preventing custom entries from shadowing built-in tool names.
 */
export function resolveDshSkillInvocationNames<T extends { skillKey: string; source?: string }>(
  skills: readonly T[],
): Array<ResolvedDshSkillInvocationName<T>> {
  const ordered = skills
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const aCustom = a.item.source === 'custom' ? 1 : 0;
      const bCustom = b.item.source === 'custom' ? 1 : 0;
      if (aCustom !== bCustom) return aCustom - bCustom;
      if (a.item.skillKey !== b.item.skillKey) {
        return a.item.skillKey < b.item.skillKey ? -1 : 1;
      }
      return a.index - b.index;
    });

  const used = new Set<string>();
  const resolved = new Array<ResolvedDshSkillInvocationName<T>>(skills.length);

  for (const entry of ordered) {
    const baseSlug = skillKeyToDshName(entry.item.skillKey);
    let dshName = baseSlug;
    let collision = false;

    if (used.has(baseSlug)) {
      collision = true;
      const prefix =
        baseSlug.slice(0, MAX_DSH_SKILL_NAME_LENGTH - 9).replace(/-+$/g, '') || 'skill';
      const hashedBase = `${prefix}-${fnv1aHex8(entry.item.skillKey)}`;
      dshName = hashedBase;
      let counter = 2;
      while (used.has(dshName)) {
        const suffix = `-${counter}`;
        const numberedPrefix =
          hashedBase.slice(0, MAX_DSH_SKILL_NAME_LENGTH - suffix.length).replace(/-+$/g, '') ||
          'skill';
        dshName = `${numberedPrefix}${suffix}`;
        counter += 1;
      }
    }

    used.add(dshName);
    resolved[entry.index] = { item: entry.item, dshName, baseSlug, collision };
  }

  return resolved;
}

export function getSkillFileMimeType(extension: string): string {
  return EXT_MIME_MAP[extension.toLowerCase()] ?? 'text/plain; charset=utf-8';
}

/**
 * Converts a skillKey (e.g. `content.xiaohongshu_note`) into a safe kebab-case folder name.
 */
export function skillKeyToDirName(skillKey: string): string {
  const cleaned = skillKey
    .trim()
    .toLowerCase()
    .replace(/[._\s]+/g, '-')
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned || 'custom-skill';
}

function getFileExtension(name: string): string {
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx <= 0) return '';
  return name.slice(dotIdx).toLowerCase();
}

/**
 * Validates and normalizes a skill package attachment path under its category directory.
 * Blocks path traversal (`..`), absolute paths, backslashes, NUL bytes, and disallowed extensions.
 */
export function validateSkillFileRelativePath(
  category: SkillFileCategory,
  rawName: string,
): { relativePath: string; filename: string; extension: string; mimeType: string } {
  const trimmed = rawName.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\\')) {
    throw new DomainError('VALIDATION_ERROR', `非法文件路径：${rawName}`, {
      operation: 'skill.file.validate',
      field: 'filename',
    });
  }
  if (trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new DomainError('VALIDATION_ERROR', `技能文件路径不得使用绝对路径：${rawName}`, {
      operation: 'skill.file.validate',
      field: 'filename',
    });
  }

  const expectedDir = SKILL_CATEGORY_DIR_MAP[category];
  const segments = trimmed.split('/').filter((s) => s.length > 0 && s !== '.');
  if (segments.some((s) => s === '..')) {
    throw new DomainError('VALIDATION_ERROR', `技能文件路径不得包含 ".." 穿越：${rawName}`, {
      operation: 'skill.file.validate',
      field: 'filename',
    });
  }

  const normalizedSegments = segments[0] === expectedDir ? segments.slice(1) : segments;
  if (normalizedSegments.length === 0 || normalizedSegments.length > 4) {
    throw new DomainError('VALIDATION_ERROR', `技能文件路径层级不合法：${rawName}`, {
      operation: 'skill.file.validate',
      field: 'filename',
    });
  }

  const filename = normalizedSegments[normalizedSegments.length - 1]!;
  if (filename.startsWith('.') || filename.length > 120) {
    throw new DomainError('VALIDATION_ERROR', `技能文件名不合法（不得为隐藏文件或超过 120 字符）：${filename}`, {
      operation: 'skill.file.validate',
      field: 'filename',
    });
  }

  for (const seg of normalizedSegments) {
    if (seg.includes(':') || /[\x00-\x1f\x7f]/.test(seg)) {
      throw new DomainError('VALIDATION_ERROR', `技能文件路径包含非法字符：${seg}`, {
        operation: 'skill.file.validate',
        field: 'filename',
      });
    }
  }

  const extension = getFileExtension(filename);
  const allowedExts = ALLOWED_SKILL_FILE_EXTENSIONS[category];
  if (!extension || !allowedExts.includes(extension)) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `${expectedDir}/ 目录不支持文件类型「${extension || '无后缀'}」，仅允许：${allowedExts.join('、')}`,
      { operation: 'skill.file.validate', field: 'filename' },
    );
  }

  return {
    relativePath: `${expectedDir}/${normalizedSegments.join('/')}`,
    filename,
    extension,
    mimeType: getSkillFileMimeType(extension),
  };
}

function unquoteYamlScalar(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

function parseInlineYamlArray(raw: string): string[] {
  const inner = raw.trim().slice(1, -1).trim();
  if (!inner) return [];
  const items: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < inner.length) {
        current += ch + inner[i + 1]!;
        i += 1;
        continue;
      }
      if (ch === "'" && quote === "'" && inner[i + 1] === "'") {
        current += "''";
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ',') {
      const cleaned = unquoteYamlScalar(current);
      if (cleaned) items.push(cleaned);
      current = '';
      continue;
    }
    current += ch;
  }
  const last = unquoteYamlScalar(current);
  if (last) items.push(last);
  return items;
}

function parseFrontmatterBlock(yamlText: string): Record<string, string | string[]> {
  const map: Record<string, string | string[]> = {};
  const lines = yamlText.split(/\r?\n/);
  let currentListKey: string | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (currentListKey && /^\s*-\s+/.test(rawLine)) {
      const itemText = rawLine.replace(/^\s*-\s+/, '').trim();
      const list = map[currentListKey];
      if (Array.isArray(list)) {
        const val = unquoteYamlScalar(itemText);
        if (val) list.push(val);
      }
      continue;
    }

    currentListKey = null;
    const match = rawLine.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    const rest = match[2]!.trim();

    if (rest === '') {
      map[key] = [];
      currentListKey = key;
      continue;
    }
    if (rest.startsWith('[') && rest.endsWith(']')) {
      map[key] = parseInlineYamlArray(rest);
      continue;
    }
    map[key] = unquoteYamlScalar(rest);
  }

  return map;
}

function isAiRoleKey(value: string): value is AiRoleKey {
  return (AI_ROLE_KEYS as readonly string[]).includes(value);
}

/**
 * Parses a standard Agent Skill `SKILL.md` document (YAML frontmatter + Markdown body).
 * Compatible with minimal external `SKILL.md` containing only `name` + `description`.
 */
export function parseSkillMarkdown(
  rawMd: string,
  fallback?: { roleKey?: AiRoleKey; skillKey?: string },
): ParsedSkillMarkdown {
  const byteLength = new TextEncoder().encode(rawMd).length;
  if (byteLength > SKILL_PACKAGE_LIMITS.maxSkillMdBytes) {
    throw new DomainError('VALIDATION_ERROR', 'SKILL.md 文件过大（上限 128KB）', {
      operation: 'skill.markdown.parse',
      field: 'skillMd',
    });
  }

  const normalized = rawMd.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const fmMatch = normalized.match(/^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/);
  if (!fmMatch) {
    throw new DomainError(
      'VALIDATION_ERROR',
      'SKILL.md 缺少合法的 YAML frontmatter（需以 --- 开头并成对闭合）',
      { operation: 'skill.markdown.parse', field: 'skillMd' },
    );
  }

  const fm = parseFrontmatterBlock(fmMatch[1]!);
  const body = (fmMatch[2] ?? '').trim();

  const rawName = typeof fm.name === 'string' ? fm.name.trim() : '';
  if (!rawName || rawName.length < 2) {
    throw new DomainError('VALIDATION_ERROR', 'SKILL.md frontmatter 缺少有效的 name 字段（至少 2 个字符）', {
      operation: 'skill.markdown.parse',
      field: 'name',
    });
  }
  if (!body || body.length < 4) {
    throw new DomainError('VALIDATION_ERROR', 'SKILL.md 正文不能为空（至少 4 个字符的执行说明）', {
      operation: 'skill.markdown.parse',
      field: 'instructions',
    });
  }

  const rawRole = typeof fm.role === 'string' ? fm.role.trim() : typeof fm.role_key === 'string' ? fm.role_key.trim() : '';
  let roleKey: AiRoleKey | undefined;
  if (rawRole) {
    if (!isAiRoleKey(rawRole)) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `SKILL.md frontmatter 中的 role 不合法：${rawRole}（可选：${AI_ROLE_KEYS.join(', ')}）`,
        { operation: 'skill.markdown.parse', field: 'role' },
      );
    }
    roleKey = rawRole;
  } else {
    roleKey = fallback?.roleKey;
  }

  const rawSkillKey =
    typeof fm.skill_key === 'string' && fm.skill_key.trim()
      ? fm.skill_key.trim().toLowerCase()
      : fallback?.skillKey;

  const rawDescription =
    typeof fm.description === 'string'
      ? fm.description.trim()
      : typeof fm.trigger_hint === 'string'
        ? fm.trigger_hint.trim()
        : '';

  const outputFormat = typeof fm.output_format === 'string' ? fm.output_format.trim() : '';

  const rawGuards = fm.guards ?? fm.guard_checklist;
  const guardChecklist = Array.isArray(rawGuards)
    ? rawGuards.map((g) => g.trim()).filter(Boolean).slice(0, 12)
    : typeof rawGuards === 'string' && rawGuards.trim()
      ? [rawGuards.trim()]
      : [];

  let defaultEnabled = true;
  if (typeof fm.default_enabled === 'string') {
    const low = fm.default_enabled.toLowerCase();
    if (low === 'false' || low === '0' || low === 'no') defaultEnabled = false;
  }

  let version = 1;
  if (typeof fm.version === 'string' && fm.version.trim()) {
    const parsedVer = Number.parseInt(fm.version.trim(), 10);
    if (Number.isFinite(parsedVer) && parsedVer >= 1) version = parsedVer;
  }

  return {
    name: rawName.slice(0, 64),
    skillKey: rawSkillKey,
    roleKey,
    triggerHint: rawDescription.slice(0, 300),
    instructions: body.slice(0, 8000),
    outputFormat: outputFormat.slice(0, 500),
    guardChecklist,
    defaultEnabled,
    version,
    rawMarkdown: normalized,
  };
}

function formatYamlScalar(value: string): string {
  const clean = value.replace(/\r?\n/g, ' ').trim();
  if (!clean) return '""';
  const needsQuotes =
    /^[\s"'#&*!|>%@`\[\]{}:,?-]/.test(clean) ||
    /[:#]\s/.test(clean) ||
    /^(true|false|null|yes|no|on|off|\d+(\.\d+)?)$/i.test(clean);
  if (needsQuotes) {
    return JSON.stringify(clean);
  }
  return clean;
}

/**
 * Renders structured skill metadata and instructions into a standard `SKILL.md` file.
 */
export function renderSkillMarkdown(input: RenderSkillMarkdownInput): string {
  const lines: string[] = [
    '---',
    `name: ${formatYamlScalar(input.name)}`,
    `skill_key: ${formatYamlScalar(input.skillKey)}`,
    `role: ${input.roleKey}`,
    `description: ${formatYamlScalar(input.triggerHint ?? '')}`,
    `default_enabled: ${input.defaultEnabled === false ? 'false' : 'true'}`,
    `version: ${input.version ?? 1}`,
  ];

  if (input.outputFormat?.trim()) {
    lines.push(`output_format: ${formatYamlScalar(input.outputFormat)}`);
  }

  const guards = (input.guardChecklist ?? []).map((g) => g.trim()).filter(Boolean);
  if (guards.length > 0) {
    lines.push('guards:');
    for (const guard of guards) {
      lines.push(`  - ${formatYamlScalar(guard)}`);
    }
  } else {
    lines.push('guards: []');
  }

  lines.push('---', '', input.instructions.trim(), '');
  return lines.join('\n');
}

/**
 * Renders a DSH-compatible `SKILL.md` for `@deepseek-ai/dsh-skill-filesystem`.
 * Uses the validated kebab-case `dshName` as `name`, keeps `display_name` and `skill_key`
 * for traceability, and guarantees a non-empty `description` so DSH never drops the file.
 */
export function renderDshSkillMarkdown(input: RenderDshSkillMarkdownInput): string {
  if (!isValidDshSkillName(input.dshName)) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `DSH 技能调用名不合法：${input.dshName}（仅允许小写字母、数字和分段连字符，最长 ${MAX_DSH_SKILL_NAME_LENGTH} 字符）`,
      { operation: 'skill.dsh.render', field: 'dshName' },
    );
  }

  const displayName = input.name.trim();
  const hint = (input.triggerHint ?? '').trim();
  const dshDescription = hint
    ? displayName && !hint.startsWith(displayName)
      ? `${displayName}：${hint}`
      : hint
    : displayName
      ? `${displayName}（${input.skillKey}）`
      : input.skillKey;

  const lines: string[] = [
    '---',
    `name: ${input.dshName}`,
    `display_name: ${formatYamlScalar(displayName || input.dshName)}`,
    `skill_key: ${formatYamlScalar(input.skillKey)}`,
    `role: ${input.roleKey}`,
    `description: ${formatYamlScalar(dshDescription)}`,
    `default_enabled: ${input.defaultEnabled === false ? 'false' : 'true'}`,
    `version: ${input.version ?? 1}`,
  ];

  if (input.outputFormat?.trim()) {
    lines.push(`output_format: ${formatYamlScalar(input.outputFormat)}`);
  }

  const guards = (input.guardChecklist ?? []).map((g) => g.trim()).filter(Boolean);
  if (guards.length > 0) {
    lines.push('guards:');
    for (const guard of guards) {
      lines.push(`  - ${formatYamlScalar(guard)}`);
    }
  } else {
    lines.push('guards: []');
  }

  lines.push('---', '', input.instructions.trim(), '');
  return lines.join('\n');
}
