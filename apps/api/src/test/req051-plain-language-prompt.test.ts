import assert from 'node:assert/strict';
import test from 'node:test';
import { AI_ROLE_SPECS } from '@dofwd-company/contracts';
import {
  buildCoordinatorPersona,
  buildRolePersona,
  computeStableRoleRevision,
  PERSONA_POLICY_VERSION,
  PLAIN_LANGUAGE_COMMUNICATION_GUIDE,
  SMART_UI_OUTPUT_GUIDE,
} from '../dsh/config.js';

test('REQ-051 coordinator and all 10 AI roles enforce plain-language communication guide', () => {
  const coordinator = buildCoordinatorPersona();
  assert.ok(coordinator.includes(PLAIN_LANGUAGE_COMMUNICATION_GUIDE));
  assert.ok(coordinator.includes(SMART_UI_OUTPUT_GUIDE));
  assert.ok(coordinator.includes('结论先行'));
  assert.ok(coordinator.includes('100% 完整'));
  assert.ok(coordinator.includes('UTC+8'));
  assert.ok(coordinator.includes('html-widget'));
  assert.ok(coordinator.includes('```actions'));
  // Ensure legacy conflicting prose was cleaned up from coordinator prompt
  assert.ok(!coordinator.includes('A03（核算）'));
  assert.ok(!coordinator.includes('L4 长期记忆'));
  assert.ok(!coordinator.includes('Plan A 独立人工审校'));

  assert.equal(AI_ROLE_SPECS.length, 10);
  for (const spec of AI_ROLE_SPECS) {
    const persona = buildRolePersona(spec);
    assert.ok(
      persona.includes(PLAIN_LANGUAGE_COMMUNICATION_GUIDE),
      `missing plain-language guide for ${spec.roleKey}`,
    );
    assert.ok(!persona.includes('L4 长期记忆'), `legacy L4 jargon in ${spec.roleKey}`);
  }
});

test('REQ-051 personaPolicyVersion is included in stable role revision', () => {
  assert.equal(PERSONA_POLICY_VERSION, 'req051-v2');
  const revA = computeStableRoleRevision({
    enterpriseId: 'ent-1',
    gatewayBaseUrl: 'http://127.0.0.1:3202/v1',
    models: [],
  });
  const revB = computeStableRoleRevision({
    enterpriseId: 'ent-1',
    gatewayBaseUrl: 'http://127.0.0.1:3202/v1',
    models: [],
    recentGroupEpisodes: [{ topic: 'ignored dynamic memory', summary: 'x' }],
  });
  assert.equal(revA, revB);
});
