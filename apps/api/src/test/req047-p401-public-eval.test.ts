import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PUBLIC_P401_DRY_RUN_CASES,
  runPublicEvalDryRunAdapter,
  sortSameMinuteEvents,
} from '@dofwd-company/governance';

test('REQ-047 P4-01: public 13 dry-run alignment adapter never touches sealed bank & sorts deterministically', () => {
  const result = runPublicEvalDryRunAdapter();
  assert.equal(result.sealedBankTouched, false);
  assert.equal(PUBLIC_P401_DRY_RUN_CASES.length, 13);
  assert.equal(result.total, 13);
  assert.equal(result.passed, 13);

  const ordered = sortSameMinuteEvents([
    { id: 'c', minuteIso: '2026-12-27T01:00:00Z', seqInMinute: 2, roleCode: 'A01', action: 'stop' },
    { id: 'a', minuteIso: '2026-12-27T01:00:00Z', seqInMinute: 2, roleCode: 'A01', action: 'stop' },
    { id: 'b', minuteIso: '2026-12-27T01:00:00Z', seqInMinute: 1, roleCode: 'A01', action: 'authorize' },
    { id: 'd', minuteIso: '2026-12-27T00:59:59Z', seqInMinute: 9, roleCode: 'A01', action: 'init' },
  ]);
  assert.deepEqual(
    ordered.map((e) => e.id),
    ['d', 'b', 'a', 'c'],
  );
});
