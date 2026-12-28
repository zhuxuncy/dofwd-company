import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DomainError,
  OFFICIAL_SKILLS,
  parseSkillMarkdown,
  renderSkillMarkdown,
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
