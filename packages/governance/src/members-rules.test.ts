import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canGrantPermissions,
  ENTERPRISE_PERMISSIONS,
  hasEnterprisePermission,
  isSafeInternalRedirect,
  resolveEffectivePermissions,
} from '@dofwd-company/contracts';

test('resolveEffectivePermissions grants owner all 7 permissions regardless of stored array', () => {
  const perms = resolveEffectivePermissions('owner', []);
  assert.deepEqual(perms, [...ENTERPRISE_PERMISSIONS]);
});

test('resolveEffectivePermissions respects explicit empty/custom permissions and falls back for legacy null', () => {
  assert.deepEqual(resolveEffectivePermissions('member', []), []);
  assert.deepEqual(resolveEffectivePermissions('member', ['analytics:view', 'invalid:perm']), ['analytics:view']);
  assert.deepEqual(resolveEffectivePermissions('admin', null), [...ENTERPRISE_PERMISSIONS]);
  assert.deepEqual(resolveEffectivePermissions('member', null), ['product:edit', 'campaign:create', 'analytics:view']);
  assert.equal(hasEnterprisePermission('member', ['analytics:view'], 'campaign:create'), false);
  assert.equal(hasEnterprisePermission('member', ['analytics:view'], 'analytics:view'), true);
});

test('canGrantPermissions prevents non-owners from granting unowned permissions', () => {
  assert.equal(canGrantPermissions('owner', [], ['budget:manage', 'governance:stop']), true);
  assert.equal(canGrantPermissions('member', ['members:manage', 'analytics:view'], ['analytics:view']), true);
  assert.equal(canGrantPermissions('member', ['members:manage', 'analytics:view'], ['budget:manage']), false);
});

test('isSafeInternalRedirect allows single-slash paths and rejects external/protocol-relative targets', () => {
  assert.equal(isSafeInternalRedirect('/invite/abc123'), true);
  assert.equal(isSafeInternalRedirect('/app/settings/models'), true);
  assert.equal(isSafeInternalRedirect('//evil.example/phish'), false);
  assert.equal(isSafeInternalRedirect('https://evil.example'), false);
  assert.equal(isSafeInternalRedirect('/\\evil'), false);
  assert.equal(isSafeInternalRedirect(''), false);
});
