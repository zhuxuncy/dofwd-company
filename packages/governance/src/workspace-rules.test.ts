import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildWorkspaceFileObjectKey,
  canManageWorkspaceItem,
  canViewWorkspaceItem,
  isWorkspaceItemAutoReadableByAi,
  assertWorkspaceObjectKeyBelongsToEnterprise,
} from './workspace-service.js';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const USER_C = '33333333-3333-4333-8333-333333333333';
const OWNER = '99999999-9999-4999-8999-999999999999';

test('private human item is only visible to item owner and company owner', () => {
  const item = {
    ownerType: 'human' as const,
    ownerUserId: USER_A,
    ownerRoleKey: null,
    visibility: 'private' as const,
    createdByUserId: USER_A,
  };
  assert.equal(canViewWorkspaceItem(item, [], { userId: USER_A, role: 'member' }), true);
  assert.equal(canViewWorkspaceItem(item, [], { userId: OWNER, role: 'owner' }), true);
  assert.equal(canViewWorkspaceItem(item, [], { userId: USER_B, role: 'admin' }), false);
  assert.equal(canViewWorkspaceItem(item, [], { userId: USER_B, role: 'member' }), false);
});

test('targeted sharing grants access strictly to listed human targets', () => {
  const item = {
    ownerType: 'human' as const,
    ownerUserId: USER_A,
    ownerRoleKey: null,
    visibility: 'shared' as const,
    createdByUserId: USER_A,
  };
  const shares = [
    { targetType: 'human' as const, targetUserId: USER_B, targetRoleKey: null },
    { targetType: 'ai_role' as const, targetUserId: null, targetRoleKey: 'role_a04' as const },
  ];
  assert.equal(canViewWorkspaceItem(item, shares, { userId: USER_B, role: 'member' }), true);
  assert.equal(canViewWorkspaceItem(item, shares, { userId: USER_C, role: 'member' }), false);
  // Shared-with-human cannot mutate/reshare the item
  assert.equal(canManageWorkspaceItem(item, { userId: USER_B, role: 'member' }), false);
  assert.equal(canManageWorkspaceItem(item, { userId: USER_A, role: 'member' }), true);
  assert.equal(canManageWorkspaceItem(item, { userId: OWNER, role: 'owner' }), true);
});

test('reverting visibility to private blocks previously shared targets immediately', () => {
  const item = {
    ownerType: 'human' as const,
    ownerUserId: USER_A,
    ownerRoleKey: null,
    visibility: 'private' as const,
    createdByUserId: USER_A,
  };
  const staleShares = [{ targetType: 'human' as const, targetUserId: USER_B, targetRoleKey: null }];
  assert.equal(canViewWorkspaceItem(item, staleShares, { userId: USER_B, role: 'member' }), false);
});

test('ai_role private deliverable is visible to creator and owner only until shared', () => {
  const item = {
    ownerType: 'ai_role' as const,
    ownerUserId: null,
    ownerRoleKey: 'role_a07' as const,
    visibility: 'private' as const,
    createdByUserId: USER_A,
  };
  assert.equal(canViewWorkspaceItem(item, [], { userId: USER_A, role: 'member' }), true);
  assert.equal(canViewWorkspaceItem(item, [], { userId: OWNER, role: 'owner' }), true);
  assert.equal(canViewWorkspaceItem(item, [], { userId: USER_B, role: 'member' }), false);
  assert.equal(canManageWorkspaceItem(item, { userId: USER_A, role: 'member' }), true);
  assert.equal(canManageWorkspaceItem(item, { userId: USER_B, role: 'admin' }), false);
});

test('enterprise visibility opens read access to all company members', () => {
  const item = {
    ownerType: 'ai_role' as const,
    ownerUserId: null,
    ownerRoleKey: 'role_a04' as const,
    visibility: 'enterprise' as const,
    createdByUserId: USER_A,
  };
  assert.equal(canViewWorkspaceItem(item, [], { userId: USER_C, role: 'member' }), true);
  assert.equal(canManageWorkspaceItem(item, { userId: USER_C, role: 'member' }), false);
});

test('workspace object key generation and enterprise boundary check', () => {
  const key = buildWorkspaceFileObjectKey('ent-1', 'item-1', 'file-1', '../brief 2026.md');
  assert.equal(key.startsWith('enterprises/ent-1/workspaces/item-1/file-1-'), true);
  assert.doesNotThrow(() => assertWorkspaceObjectKeyBelongsToEnterprise(key, 'ent-1'));
  assert.throws(() => assertWorkspaceObjectKeyBelongsToEnterprise(key, 'ent-2'));
  assert.throws(() => assertWorkspaceObjectKeyBelongsToEnterprise('enterprises/ent-1/workspaces/../secret', 'ent-1'));
});

test('isWorkspaceItemAutoReadableByAi enforces dual privacy check in 1v1 and public-only rule in groups', () => {
  const sharedDraftByA = {
    ownerType: 'human' as const,
    ownerUserId: USER_A,
    ownerRoleKey: null,
    visibility: 'shared' as const,
    createdByUserId: USER_A,
  };
  const sharedWithContentAi = [
    { targetType: 'ai_role' as const, targetUserId: null, targetRoleKey: 'role_a04' as const },
  ];

  // 1v1 DM: A (owner of draft) -> content AI: allowed; B -> content AI: BLOCKED; Owner -> allowed; A -> visual AI: blocked
  assert.equal(
    isWorkspaceItemAutoReadableByAi(sharedDraftByA, sharedWithContentAi, {
      roleKey: 'role_a04',
      viewer: { userId: USER_A, role: 'member' },
      isGroupRoom: false,
    }),
    true,
  );
  assert.equal(
    isWorkspaceItemAutoReadableByAi(sharedDraftByA, sharedWithContentAi, {
      roleKey: 'role_a04',
      viewer: { userId: USER_B, role: 'member' },
      isGroupRoom: false,
    }),
    false,
  );
  assert.equal(
    isWorkspaceItemAutoReadableByAi(sharedDraftByA, sharedWithContentAi, {
      roleKey: 'role_a04',
      viewer: { userId: OWNER, role: 'owner' },
      isGroupRoom: false,
    }),
    true,
  );
  assert.equal(
    isWorkspaceItemAutoReadableByAi(sharedDraftByA, sharedWithContentAi, {
      roleKey: 'role_a05',
      viewer: { userId: USER_A, role: 'member' },
      isGroupRoom: false,
    }),
    false,
  );

  // Group chat: shared/private drafts MUST NEVER be auto-injected
  assert.equal(
    isWorkspaceItemAutoReadableByAi(sharedDraftByA, sharedWithContentAi, {
      roleKey: 'role_a04',
      viewer: { userId: USER_A, role: 'member' },
      isGroupRoom: true,
    }),
    false,
  );

  // AI-owned private archive: creator A in 1v1 allowed; B in 1v1 blocked; group blocked
  const aiPrivateArchive = {
    ownerType: 'ai_role' as const,
    ownerUserId: null,
    ownerRoleKey: 'role_a04' as const,
    visibility: 'private' as const,
    createdByUserId: USER_A,
  };
  assert.equal(
    isWorkspaceItemAutoReadableByAi(aiPrivateArchive, [], {
      roleKey: 'role_a04',
      viewer: { userId: USER_A, role: 'member' },
      isGroupRoom: false,
    }),
    true,
  );
  assert.equal(
    isWorkspaceItemAutoReadableByAi(aiPrivateArchive, [], {
      roleKey: 'role_a04',
      viewer: { userId: USER_B, role: 'member' },
      isGroupRoom: false,
    }),
    false,
  );
  assert.equal(
    isWorkspaceItemAutoReadableByAi(aiPrivateArchive, [], {
      roleKey: 'role_a04',
      viewer: { userId: USER_A, role: 'member' },
      isGroupRoom: true,
    }),
    false,
  );

  // Enterprise public item explicitly authorized for role_a04 -> allowed in group & 1v1
  const publicOptedIn = {
    ownerType: 'human' as const,
    ownerUserId: USER_A,
    ownerRoleKey: null,
    visibility: 'enterprise' as const,
    createdByUserId: USER_A,
  };
  assert.equal(
    isWorkspaceItemAutoReadableByAi(publicOptedIn, sharedWithContentAi, {
      roleKey: 'role_a04',
      viewer: { userId: USER_C, role: 'member' },
      isGroupRoom: true,
    }),
    true,
  );
  // Enterprise public item NOT opted-in to any AI role -> NOT auto-injected
  assert.equal(
    isWorkspaceItemAutoReadableByAi(publicOptedIn, [], {
      roleKey: 'role_a04',
      viewer: { userId: USER_C, role: 'member' },
      isGroupRoom: true,
    }),
    false,
  );
});
