import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_EVIDENCE_FILE_BYTES,
  assertObjectKeyBelongsToEnterprise,
  buildEvidenceObjectKey,
  isEvidenceScopeAffected,
  maskRevokedCitations,
  sanitizeFilename,
  validateEvidenceUpload,
} from './evidence-rules.js';

test('sanitizeFilename strips traversal and illegal chars', () => {
  assert.equal(sanitizeFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFilename('机器人 规格书(v2).pdf'), '机器人_规格书_v2_.pdf');
});

test('buildEvidenceObjectKey and enterprise prefix guard', () => {
  const key = buildEvidenceObjectKey('ent-1', 'item-9', 'file-3', 'spec.pdf');
  assert.equal(key, 'enterprises/ent-1/evidence/item-9/file-3-spec.pdf');
  assert.doesNotThrow(() => assertObjectKeyBelongsToEnterprise(key, 'ent-1'));
  assert.throws(() => assertObjectKeyBelongsToEnterprise(key, 'ent-2'));
  assert.throws(() => assertObjectKeyBelongsToEnterprise('enterprises/ent-1/evidence/../ent-2/a.pdf', 'ent-1'));
});

test('validateEvidenceUpload enforces MIME allowlist and size limit', () => {
  const ok = validateEvidenceUpload({
    filename: 'claim.md',
    mimeType: 'text/markdown; charset=utf-8',
    sizeBytes: 128,
  });
  assert.equal(ok.normalizedMime, 'text/markdown');

  assert.throws(() =>
    validateEvidenceUpload({ filename: 'run.sh', mimeType: 'application/x-sh', sizeBytes: 10 }),
  );
  assert.throws(() =>
    validateEvidenceUpload({ filename: 'empty.txt', mimeType: 'text/plain', sizeBytes: 0 }),
  );
  assert.throws(() =>
    validateEvidenceUpload({
      filename: 'huge.pdf',
      mimeType: 'application/pdf',
      sizeBytes: MAX_EVIDENCE_FILE_BYTES + 1,
    }),
  );
});

test('isEvidenceScopeAffected treats null as cross-project shared', () => {
  assert.equal(isEvidenceScopeAffected(null, 'proj-a'), true);
  assert.equal(isEvidenceScopeAffected('proj-a', 'proj-a'), true);
  assert.equal(isEvidenceScopeAffected('proj-a', 'proj-b'), false);
});

test('maskRevokedCitations masks bracketed and bare codes without touching other text', () => {
  const text = '依据 [EV-ROBOT-01] 与 EV-ROBOT-01，同时参考 EV-ROBOT-010 与 [EV-KEEP]。';
  const masked = maskRevokedCitations(text, ['EV-ROBOT-01']);
  assert.equal(
    masked,
    '依据 [已撤回证据: 已限制引用] 与 [已撤回证据: 已限制引用]，同时参考 EV-ROBOT-010 与 [EV-KEEP]。',
  );
});
