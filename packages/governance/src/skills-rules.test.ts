import assert from 'node:assert/strict';
import test from 'node:test';
import { OFFICIAL_SKILLS } from '@dofwd-company/contracts';
import { mergeRoleSkills, selectEffectiveSkills } from './skills-service.js';

test('mergeRoleSkills keeps official defaults and applies enterprise overrides plus custom skills', () => {
  const merged = mergeRoleSkills(
    OFFICIAL_SKILLS,
    [
      { skillKey: 'content.xiaohongshu_note', enabled: false },
      { skillKey: 'positioning.competitor_diff', enabled: true },
    ],
    [
      {
        id: 'custom-1',
        roleKey: 'role_a04',
        skillKey: 'custom.content.airumo_tone',
        name: 'AIRumo 口语规范',
        triggerHint: '面向开发者',
        instructions: '避免晦涩术语，用真实场景举例',
        outputFormat: '短段落',
        guardChecklistJson: ['不得虚构功能'],
        version: 2,
        enabled: true,
      },
    ],
  );

  assert.equal(merged.length, OFFICIAL_SKILLS.length + 1);
  const xhs = merged.find((s) => s.skillKey === 'content.xiaohongshu_note');
  const diff = merged.find((s) => s.skillKey === 'positioning.competitor_diff');
  const custom = merged.find((s) => s.skillKey === 'custom.content.airumo_tone');

  assert.equal(xhs?.enabled, false);
  assert.equal(diff?.enabled, true);
  assert.equal(custom?.source, 'custom');
  assert.equal(custom?.version, 2);
});

test('selectEffectiveSkills honors campaign-level override strictly within the requested role', () => {
  const merged = mergeRoleSkills(OFFICIAL_SKILLS, [], []);
  const defaults = selectEffectiveSkills(merged, 'role_a04');
  assert.ok(defaults.some((s) => s.skillKey === 'content.xiaohongshu_note'));

  // Override activates only matching keys for role_a04 and ignores keys from other roles or unknown keys
  const overridden = selectEffectiveSkills(merged, 'role_a04', [
    'content.zhihu_answer',
    'positioning.goal_breakdown',
    'unknown.foreign_skill',
  ]);
  assert.deepEqual(
    overridden.map((s) => s.skillKey),
    ['content.zhihu_answer'],
  );

  // Original array remains untouched
  assert.equal(merged.find((s) => s.skillKey === 'content.xiaohongshu_note')?.enabled, true);
});
