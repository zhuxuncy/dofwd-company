import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertChatAttachmentKeyInRoom,
  buildChatAttachmentMetaKey,
  buildChatAttachmentObjectKey,
  classifyChatAttachmentKind,
  isTextExtractableMime,
  MAX_CHAT_ATTACHMENT_BYTES,
  validateChatAttachmentUpload,
} from './chat-attachment-rules.js';

test('validateChatAttachmentUpload accepts images, audio, video, pdf, and text files', () => {
  const img = validateChatAttachmentUpload({ filename: 'banner.png', mimeType: 'image/png', sizeBytes: 1200 });
  assert.equal(img.kind, 'image');
  assert.equal(img.normalizedMime, 'image/png');

  const md = validateChatAttachmentUpload({
    filename: 'brief.md',
    mimeType: 'application/octet-stream',
    sizeBytes: 256,
  });
  assert.equal(md.kind, 'file');
  assert.equal(md.normalizedMime, 'text/markdown');
  assert.equal(isTextExtractableMime(md.normalizedMime), true);

  const audio = validateChatAttachmentUpload({ filename: 'voice.wav', mimeType: 'audio/wav', sizeBytes: 4096 });
  assert.equal(audio.kind, 'audio');
  assert.equal(isTextExtractableMime(audio.normalizedMime), false);

  const video = validateChatAttachmentUpload({ filename: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 8192 });
  assert.equal(video.kind, 'video');
  assert.equal(classifyChatAttachmentKind('video/webm'), 'video');
});

test('validateChatAttachmentUpload rejects executables, empty files, and oversized uploads', () => {
  assert.throws(() =>
    validateChatAttachmentUpload({ filename: 'evil.sh', mimeType: 'application/x-sh', sizeBytes: 12 }),
  );
  assert.throws(() =>
    validateChatAttachmentUpload({ filename: 'empty.txt', mimeType: 'text/plain', sizeBytes: 0 }),
  );
  assert.throws(() =>
    validateChatAttachmentUpload({
      filename: 'big.pdf',
      mimeType: 'application/pdf',
      sizeBytes: MAX_CHAT_ATTACHMENT_BYTES + 1,
    }),
  );
});

test('room-scoped object keys block cross-room or traversal access', () => {
  const key = buildChatAttachmentObjectKey('ent-1', 'room-a', 'file-1', '../secret.png');
  assert.ok(key.startsWith('enterprises/ent-1/chat/room-a/file-1-'));
  assert.ok(!key.includes('..'));
  assert.doesNotThrow(() => assertChatAttachmentKeyInRoom(key, 'ent-1', 'room-a'));
  assert.throws(() => assertChatAttachmentKeyInRoom(key, 'ent-1', 'room-b'));
  assert.throws(() => assertChatAttachmentKeyInRoom(key, 'ent-2', 'room-a'));
  assert.throws(() =>
    assertChatAttachmentKeyInRoom('enterprises/ent-1/chat/room-a/../room-b/x.png', 'ent-1', 'room-a'),
  );
  assert.equal(buildChatAttachmentMetaKey('ent-1', 'room-a', 'file-1'), 'enterprises/ent-1/chat/room-a/file-1.meta.json');
});
