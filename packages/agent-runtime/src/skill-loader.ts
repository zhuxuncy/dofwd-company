import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OFFICIAL_SKILLS,
  SKILL_CATEGORY_DIR_MAP,
  SKILL_DIR_CATEGORY_MAP,
  getSkillFileMimeType,
  parseSkillMarkdown,
  skillKeyToDirName,
  validateSkillFileRelativePath,
  type AiRoleKey,
  type OfficialSkillSeed,
  type RuntimeSkillAsset,
  type SkillFileCategory,
  type SkillPackageFile,
} from '@dofwd-company/contracts';

export interface LoadedOfficialSkillPackage extends OfficialSkillSeed {
  dirName: string;
  skillMd: string;
  files: SkillPackageFile[];
  fileContents: Record<string, string>;
}

const DEFAULT_SKILLS_ROOT = fileURLToPath(new URL('../skills', import.meta.url));
let cachedPackages: LoadedOfficialSkillPackage[] | null = null;
let cachedPackageMap: Map<string, LoadedOfficialSkillPackage> | null = null;

function collectCategoryFiles(
  skillDir: string,
  dirName: string,
  category: SkillFileCategory,
  skillKey: string,
): { files: SkillPackageFile[]; contents: Record<string, string> } {
  const categoryDirName = SKILL_CATEGORY_DIR_MAP[category];
  const categoryRoot = path.join(skillDir, categoryDirName);
  if (!existsSync(categoryRoot) || !statSync(categoryRoot).isDirectory()) {
    return { files: [], contents: {} };
  }

  const files: SkillPackageFile[] = [];
  const contents: Record<string, string> = {};

  function walk(currentDir: string) {
    const entries = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;

      const relFromCategory = path.relative(categoryRoot, fullPath).split(path.sep).join('/');
      const validated = validateSkillFileRelativePath(category, relFromCategory);
      const buffer = readFileSync(fullPath);
      const sha256 = createHash('sha256').update(buffer).digest('hex');
      const textContent = buffer.toString('utf8');

      files.push({
        id: `official:${skillKey}:${validated.relativePath}`,
        category,
        relativePath: validated.relativePath,
        filename: validated.filename,
        mimeType: getSkillFileMimeType(validated.extension),
        sizeBytes: buffer.length,
        sha256,
        executionPolicy: 'disabled_untrusted',
      });
      contents[validated.relativePath] = textContent;
    }
  }

  walk(categoryRoot);
  return { files, contents };
}

/**
 * Loads and validates all official standard Agent Skill directory packages from disk.
 * Expected layout: `{skillsRoot}/{skill-dir}/SKILL.md` + optional `references/`, `templates/`, `scripts/`.
 */
export function loadOfficialSkillPackages(
  options?: { skillsRoot?: string; bypassCache?: boolean },
): LoadedOfficialSkillPackage[] {
  const useDefaultRoot = !options?.skillsRoot;
  if (useDefaultRoot && !options?.bypassCache && cachedPackages) {
    return cachedPackages;
  }

  const skillsRoot = options?.skillsRoot ?? DEFAULT_SKILLS_ROOT;
  if (!existsSync(skillsRoot)) {
    throw new Error(`官方技能包目录不存在：${skillsRoot}`);
  }

  const seedByKey = new Map(OFFICIAL_SKILLS.map((s) => [s.skillKey, s]));
  const subdirs = readdirSync(skillsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name));

  const loadedByKey = new Map<string, LoadedOfficialSkillPackage>();

  for (const dir of subdirs) {
    const skillDir = path.join(skillsRoot, dir.name);
    const skillMdPath = path.join(skillDir, 'SKILL.md');
    if (!existsSync(skillMdPath)) {
      throw new Error(`官方技能目录缺少 SKILL.md：${dir.name}`);
    }

    const rawSkillMd = readFileSync(skillMdPath, 'utf8');
    const parsed = parseSkillMarkdown(rawSkillMd);
    if (!parsed.skillKey || !parsed.roleKey) {
      throw new Error(`官方技能 ${dir.name}/SKILL.md 必须声明 skill_key 与 role`);
    }

    const seed = seedByKey.get(parsed.skillKey);
    if (!seed) {
      continue;
    }
    if (parsed.roleKey !== seed.roleKey) {
      throw new Error(
        `官方技能 ${parsed.skillKey} 的 role（${parsed.roleKey}）与契约目录（${seed.roleKey}）不一致`,
      );
    }

    const files: SkillPackageFile[] = [];
    const fileContents: Record<string, string> = {};
    for (const [subDir, category] of Object.entries(SKILL_DIR_CATEGORY_MAP)) {
      void subDir;
      const collected = collectCategoryFiles(skillDir, dir.name, category, parsed.skillKey);
      files.push(...collected.files);
      Object.assign(fileContents, collected.contents);
    }

    loadedByKey.set(parsed.skillKey, {
      skillKey: parsed.skillKey,
      roleKey: parsed.roleKey as AiRoleKey,
      name: parsed.name,
      triggerHint: parsed.triggerHint,
      instructions: parsed.instructions,
      outputFormat: parsed.outputFormat,
      guardChecklist: parsed.guardChecklist,
      defaultEnabled: parsed.defaultEnabled,
      version: parsed.version,
      dirName: dir.name,
      skillMd: rawSkillMd,
      files,
      fileContents,
    });
  }

  // Keep deterministic catalog order aligned with OFFICIAL_SKILLS and fail fast if any skill is missing.
  const ordered: LoadedOfficialSkillPackage[] = [];
  for (const seed of OFFICIAL_SKILLS) {
    const pkg = loadedByKey.get(seed.skillKey);
    if (!pkg) {
      throw new Error(
        `缺少官方标准技能包目录：${skillKeyToDirName(seed.skillKey)}/SKILL.md（${seed.skillKey}）`,
      );
    }
    ordered.push(pkg);
  }

  if (useDefaultRoot) {
    cachedPackages = ordered;
    cachedPackageMap = new Map(ordered.map((p) => [p.skillKey, p]));
  }
  return ordered;
}

export function getOfficialSkillPackage(skillKey: string): LoadedOfficialSkillPackage | null {
  if (!cachedPackageMap) {
    loadOfficialSkillPackages();
  }
  return cachedPackageMap?.get(skillKey) ?? null;
}

/**
 * Safely reads a single text file inside an official skill package.
 * Rejects path traversal and files outside `references/`, `templates/`, or `scripts/`.
 */
export function readOfficialSkillFileContent(
  skillKey: string,
  relativePath: string,
): { file: SkillPackageFile; content: string } | null {
  const pkg = getOfficialSkillPackage(skillKey);
  if (!pkg) return null;

  const trimmed = relativePath.trim();
  if (!trimmed || trimmed.includes('..') || trimmed.includes('\\') || trimmed.startsWith('/')) {
    return null;
  }

  const file = pkg.files.find((f) => f.relativePath === trimmed);
  if (!file) return null;

  const content = pkg.fileContents[file.relativePath];
  if (content === undefined) return null;

  return { file, content };
}

/**
 * Extracts `references/` and `templates/` runtime assets for active official skills.
 * `scripts/` are intentionally excluded so untrusted/unapproved script code is never injected.
 */
export function getOfficialRuntimeSkillAssets(skillKeys: readonly string[]): RuntimeSkillAsset[] {
  const assets: RuntimeSkillAsset[] = [];
  for (const key of skillKeys) {
    const pkg = getOfficialSkillPackage(key);
    if (!pkg) continue;
    for (const file of pkg.files) {
      if (file.category !== 'reference' && file.category !== 'template') continue;
      const content = pkg.fileContents[file.relativePath];
      if (content) {
        assets.push({
          skillKey: pkg.skillKey,
          category: file.category,
          relativePath: file.relativePath,
          content,
        });
      }
    }
  }
  return assets;
}
