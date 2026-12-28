import assert from 'node:assert/strict';
import test from 'node:test';
import {
  adminAuditQuerySchema,
  adminListQuerySchema,
  auditQuerySchema,
  buildPaginationMeta,
  channelContentsQuerySchema,
} from '@dofwd-company/contracts';

test('REQ-052 buildPaginationMeta clamps pages and handles zero total', () => {
  assert.deepEqual(buildPaginationMeta(1, 20, 0), {
    page: 1,
    pageSize: 20,
    total: 0,
    totalPages: 1,
  });
  assert.deepEqual(buildPaginationMeta(1, 20, 40), {
    page: 1,
    pageSize: 20,
    total: 40,
    totalPages: 2,
  });
  assert.deepEqual(buildPaginationMeta(9, 20, 45), {
    page: 3,
    pageSize: 20,
    total: 45,
    totalPages: 3,
  });
  assert.deepEqual(buildPaginationMeta(-2, 0, 15), {
    page: 1,
    pageSize: 1,
    total: 15,
    totalPages: 15,
  });
});

test('REQ-052 query schemas stay backward compatible and enforce bounds', () => {
  const legacyAudit = auditQuerySchema.parse({});
  assert.equal(legacyAudit.page, 1);
  assert.equal(legacyAudit.limit, 50);
  assert.equal(legacyAudit.pageSize, undefined);

  const pagedAudit = adminAuditQuerySchema.parse({ page: '3', pageSize: '50', scope: 'platform' });
  assert.equal(pagedAudit.page, 3);
  assert.equal(pagedAudit.pageSize, 50);
  assert.equal(pagedAudit.scope, 'platform');

  const adminList = adminListQuerySchema.parse({ page: '2', pageSize: '20', q: 'airumo', status: 'active' });
  assert.equal(adminList.page, 2);
  assert.equal(adminList.q, 'airumo');

  const chContents = channelContentsQuerySchema.parse({ page: '2', pageSize: '25', platform: 'xiaohongshu' });
  assert.equal(chContents.page, 2);
  assert.equal(chContents.pageSize, 25);
  assert.equal(chContents.platform, 'xiaohongshu');

  assert.throws(() => channelContentsQuerySchema.parse({ pageSize: 500 }));
});
