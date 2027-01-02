import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DSH_SKILL_NAME_RE,
  DomainError,
  OFFICIAL_SKILLS,
  isValidDshSkillName,
  parseSkillMarkdown,
  renderDshSkillMarkdown,
  renderSkillMarkdown,
  resolveDshSkillInvocationNames,
  skillKeyToDshName,
  validateSkillFileRelativePath,
} from '@dofwd-company/contracts';
import { buildZipArchive, parseAndValidateSkillZip } from './skill-zip.js';

test('renderSkillMarkdown and parseSkillMarkdown round-trip all 19 official skills', () => {
  for (const seed of OFFICIAL_SKILLS) {
    const md = renderSkillMarkdown({
      name: seed.name,
      skillKey: seed.skillKey,
      roleKey: seed.roleKey,
      triggerHint: seed.triggerHint,
      instructions: seed.instructions,
      outputFormat: seed.outputFormat,
      guardChecklist: seed.guardChecklist,
      defaultEnabled: seed.defaultEnabled,
      version: seed.version,
    });
    const parsed = parseSkillMarkdown(md);
    assert.equal(parsed.name, seed.name);
    assert.equal(parsed.skillKey, seed.skillKey);
    assert.equal(parsed.roleKey, seed.roleKey);
    assert.equal(parsed.triggerHint, seed.triggerHint);
    assert.equal(parsed.outputFormat, seed.outputFormat);
    assert.deepEqual(parsed.guardChecklist, [...seed.guardChecklist]);
    assert.equal(parsed.defaultEnabled, seed.defaultEnabled);
    assert.equal(parsed.version, seed.version);
    assert.equal(parsed.instructions, seed.instructions);
  }
});

test('parseSkillMarkdown supports minimal external frontmatter (name + description only)', () => {
  const raw = `---
name: 外部标准示例
description: 当需要快速整理竞品卖点时使用
---

1. 收集公开信息
2. 汇总差异点
`;
  const parsed = parseSkillMarkdown(raw, { roleKey: 'role_a07' });
  assert.equal(parsed.name, '外部标准示例');
  assert.equal(parsed.roleKey, 'role_a07');
  assert.equal(parsed.triggerHint, '当需要快速整理竞品卖点时使用');
  assert.ok(parsed.instructions.includes('1. 收集公开信息'));
  assert.deepEqual(parsed.guardChecklist, []);
});

test('validateSkillFileRelativePath blocks traversal, absolute paths, and invalid extensions', () => {
  const ok = validateSkillFileRelativePath('reference', 'references/api-spec.md');
  assert.equal(ok.relativePath, 'references/api-spec.md');

  assert.throws(
    () => validateSkillFileRelativePath('reference', '../secret.md'),
    (err: unknown) => err instanceof DomainError && err.code === 'VALIDATION_ERROR',
  );
  assert.throws(
    () => validateSkillFileRelativePath('reference', '/etc/passwd.md'),
    (err: unknown) => err instanceof DomainError && err.code === 'VALIDATION_ERROR',
  );
  assert.throws(
    () => validateSkillFileRelativePath('reference', 'payload.exe'),
    (err: unknown) => err instanceof DomainError && err.code === 'VALIDATION_ERROR',
  );
});

test('parseAndValidateSkillZip parses standard package and locks scripts to disabled_untrusted', () => {
  const skillMd = renderSkillMarkdown({
    name: '标准测试技能包',
    skillKey: 'custom.content.zip_demo',
    roleKey: 'role_a04',
    triggerHint: '用于单测验证 zip 导入',
    instructions: '1. 按参考资料写作\n2. 套用模板结构',
    outputFormat: '标题 + 正文',
    guardChecklist: ['不夸大宣传'],
    version: 1,
  });

  const zip = buildZipArchive([
    { path: 'zip-demo/SKILL.md', content: skillMd },
    { path: 'zip-demo/references/api-spec.md', content: '# API 规范\n字段说明' },
    { path: 'zip-demo/templates/report.sh', content: '#!/bin/sh\necho template' },
    { path: 'zip-demo/scripts/transform.py', content: 'print("untrusted")' },
  ]);

  const pkg = parseAndValidateSkillZip(zip);
  assert.equal(pkg.packageDirName, 'zip-demo');
  assert.equal(pkg.parsedSkill.skillKey, 'custom.content.zip_demo');
  assert.equal(pkg.files.length, 3);

  const scriptFile = pkg.files.find((f) => f.category === 'script');
  assert.ok(scriptFile);
  assert.equal(scriptFile.executionPolicy, 'disabled_untrusted');
  assert.equal(scriptFile.relativePath, 'scripts/transform.py');
});

test('parseAndValidateSkillZip rejects zip-slip, missing SKILL.md, and binary files', () => {
  const zipSlip = buildZipArchive([
    { path: '../evil/SKILL.md', content: '---\nname: Evil\nrole: role_a04\n---\nBad path' },
  ]);
  assert.throws(
    () => parseAndValidateSkillZip(zipSlip),
    (err: unknown) => err instanceof DomainError && err.message.includes('Zip Slip'),
  );

  const missingSkillMd = buildZipArchive([
    { path: 'no-skill/references/notes.md', content: '# Only notes' },
  ]);
  assert.throws(
    () => parseAndValidateSkillZip(missingSkillMd, { fallbackRoleKey: 'role_a04' }),
    (err: unknown) => err instanceof DomainError && err.message.includes('SKILL.md'),
  );

  const binaryRef = buildZipArchive([
    {
      path: 'bin-skill/SKILL.md',
      content: '---\nname: 二进制拦截\nrole: role_a04\n---\n测试二进制拦截',
    },
    { path: 'bin-skill/references/bad.txt', content: Buffer.from([0x61, 0x00, 0x62]) },
  ]);
  assert.throws(
    () => parseAndValidateSkillZip(binaryRef),
    (err: unknown) => err instanceof DomainError && err.message.includes('二进制'),
  );
});

test('REQ-071: all 36 official skills map to unique valid DSH kebab-case names with non-empty descriptions', () => {
  assert.equal(OFFICIAL_SKILLS.length, 36);
  const a04Defaults = OFFICIAL_SKILLS.filter((s) => s.roleKey === 'role_a04' && s.defaultEnabled);
  assert.equal(a04Defaults.length, 12);

  const byRole = new Map<string, typeof OFFICIAL_SKILLS[number][]>();
  for (const seed of OFFICIAL_SKILLS) {
    const list = byRole.get(seed.roleKey) ?? [];
    list.push(seed);
    byRole.set(seed.roleKey, list);
  }

  for (const [roleKey, skills] of byRole.entries()) {
    const resolved = resolveDshSkillInvocationNames(skills);
    const seen = new Set<string>();
    for (const { item, dshName, collision } of resolved) {
      assert.equal(collision, false, `unexpected collision for ${roleKey}/${item.skillKey}`);
      assert.ok(isValidDshSkillName(dshName), `invalid dshName ${dshName} for ${item.skillKey}`);
      assert.match(dshName, DSH_SKILL_NAME_RE);
      assert.ok(!seen.has(dshName), `duplicate dshName ${dshName} in ${roleKey}`);
      seen.add(dshName);

      const md = renderDshSkillMarkdown({
        dshName,
        name: item.name,
        skillKey: item.skillKey,
        roleKey: item.roleKey,
        triggerHint: item.triggerHint,
        instructions: item.instructions,
        outputFormat: item.outputFormat,
        guardChecklist: item.guardChecklist,
        defaultEnabled: item.defaultEnabled,
        version: item.version,
      });
      assert.match(md, new RegExp(`^name:\\s*${dshName}$`, 'm'));
      assert.match(md, /^display_name:\s*.+$/m);
      assert.match(md, new RegExp(`^skill_key:\\s*${item.skillKey.replace('.', '\\.')}$`, 'm'));
      const descMatch = /^description:\s*(.+)$/m.exec(md);
      assert.ok(descMatch?.[1]?.trim() && descMatch[1].trim() !== '""', `empty description for ${item.skillKey}`);
    }
  }
});

test('REQ-071: collision resolution preserves official canonical name, hashes custom conflicts, and handles empty hints', () => {
  const official = { skillKey: 'content.xiaohongshu_note', source: 'platform' as const };
  const customConflict = { skillKey: 'content.xiaohongshu-note', source: 'custom' as const };
  const resolved = resolveDshSkillInvocationNames([customConflict, official]);

  assert.equal(resolved[1]!.dshName, 'content-xiaohongshu-note');
  assert.equal(resolved[1]!.collision, false);
  assert.equal(resolved[0]!.collision, true);
  assert.ok(resolved[0]!.dshName.startsWith('content-xiaohongshu-note-'));
  assert.ok(isValidDshSkillName(resolved[0]!.dshName));
  assert.notEqual(resolved[0]!.dshName, resolved[1]!.dshName);

  // Pure non-ASCII key falls back to skill-<8hex>.
  const fallbackName = skillKeyToDshName('自定义中文技能');
  assert.match(fallbackName, /^skill-[a-f0-9]{8}$/);
  assert.ok(isValidDshSkillName(fallbackName));

  // Empty triggerHint still emits a non-empty description.
  const emptyHintMd = renderDshSkillMarkdown({
    dshName: fallbackName,
    name: '中文技能',
    skillKey: '自定义中文技能',
    roleKey: 'role_a04',
    triggerHint: '   ',
    instructions: '执行步骤 1',
  });
  assert.match(emptyHintMd, /^description:\s*"?中文技能（自定义中文技能）"?$/m);

  // Invalid dshName is rejected at boundary.
  assert.throws(
    () =>
      renderDshSkillMarkdown({
        dshName: 'content.xiaohongshu_note',
        name: '非法调用名',
        skillKey: 'content.xiaohongshu_note',
        roleKey: 'role_a04',
        instructions: '执行步骤 1',
      }),
    (err: unknown) => err instanceof DomainError && err.code === 'VALIDATION_ERROR',
  );
});
