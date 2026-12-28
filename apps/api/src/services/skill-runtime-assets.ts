import { getOfficialRuntimeSkillAssets } from '@dofwd-company/agent-runtime';
import type { RuntimeSkillAsset, SkillDefinition } from '@dofwd-company/contracts';
import type { AppDatabase } from '@dofwd-company/db';
import { listCustomSkillFilesForSkills } from '@dofwd-company/governance';
import type { StorageService } from './s3.js';

/**
 * Loads `references/` and `templates/` text assets for active official & custom skills.
 * `scripts/` are strictly excluded so untrusted code is never injected into LLM prompts.
 */
export async function loadRuntimeSkillAssets(input: {
  db: AppDatabase;
  storage?: StorageService;
  enterpriseId: string;
  activeSkills: readonly SkillDefinition[];
}): Promise<RuntimeSkillAsset[]> {
  const officialKeys = input.activeSkills
    .filter((s) => s.source === 'platform')
    .map((s) => s.skillKey);
  const assets: RuntimeSkillAsset[] = getOfficialRuntimeSkillAssets(officialKeys);

  const customSkills = input.activeSkills.filter((s) => s.source === 'custom');
  if (customSkills.length > 0 && input.storage) {
    const skillKeyById = new Map(customSkills.map((s) => [s.id, s.skillKey]));
    const fileRows = await listCustomSkillFilesForSkills(
      input.db,
      input.enterpriseId,
      customSkills.map((s) => s.id),
    );
    const safeRows = fileRows.filter(
      (row) => row.category === 'reference' || row.category === 'template',
    );
    await Promise.all(
      safeRows.map(async (row) => {
        const skillKey = skillKeyById.get(row.customSkillId);
        if (!skillKey) return;
        try {
          const { buffer } = await input.storage!.getObjectBuffer(row.objectKey);
          if (buffer.includes(0x00)) return;
          assets.push({
            skillKey,
            category: row.category as 'reference' | 'template',
            relativePath: row.relativePath,
            content: buffer.toString('utf8'),
          });
        } catch {
          // Best-effort asset loading: missing S3 object should not hard-fail campaign generation.
        }
      }),
    );
  }

  return assets;
}
