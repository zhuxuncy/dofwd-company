import assert from 'node:assert/strict';
import test from 'node:test';
import { buildStoreZip, crc32 } from './zip-pack.js';

function parseStoreZip(zip: Buffer): Array<{ name: string; data: Buffer; crc: number; utf8Flag: boolean }> {
  const entries: Array<{ name: string; data: Buffer; crc: number; utf8Flag: boolean }> = [];
  let offset = 0;
  while (offset + 4 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
    const flags = zip.readUInt16LE(offset + 6);
    const method = zip.readUInt16LE(offset + 8);
    assert.equal(method, 0);
    const crc = zip.readUInt32LE(offset + 14);
    const compSize = zip.readUInt32LE(offset + 18);
    const uncompSize = zip.readUInt32LE(offset + 22);
    assert.equal(compSize, uncompSize);
    const nameLen = zip.readUInt16LE(offset + 26);
    const extraLen = zip.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const name = zip.subarray(nameStart, nameStart + nameLen).toString('utf8');
    const data = zip.subarray(dataStart, dataStart + compSize);
    entries.push({ name, data, crc, utf8Flag: (flags & 0x0800) !== 0 });
    offset = dataStart + compSize;
  }
  assert.equal(zip.readUInt32LE(offset), 0x02014b50, 'expected central directory signature');
  return entries;
}

test('crc32 matches standard test vector', () => {
  assert.equal(crc32(Buffer.from('123456789', 'ascii')), 0xcbf43926);
});

test('buildStoreZip writes valid PK\\x03\\x04 archive with UTF-8 Chinese filename and intact binary content', () => {
  const copyText = Buffer.from('标题：测试发布包\n\n正文内容\n#AI效率 #产品更新', 'utf8');
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const zip = buildStoreZip([
    { name: '发布文案.txt', data: copyText },
    { name: '01-card.png', data: fakePng },
  ]);

  // Starts with PK\x03\x04
  assert.deepEqual([...zip.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);

  // EOCD at tail matches 2 entries
  const eocdOffset = zip.length - 22;
  assert.equal(zip.readUInt32LE(eocdOffset), 0x06054b50);
  assert.equal(zip.readUInt16LE(eocdOffset + 8), 2);
  assert.equal(zip.readUInt16LE(eocdOffset + 10), 2);

  // Parsed entries match byte-for-byte with valid CRCs and UTF-8 flag
  const parsed = parseStoreZip(zip);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]!.name, '发布文案.txt');
  assert.equal(parsed[0]!.utf8Flag, true);
  assert.equal(parsed[0]!.crc, crc32(copyText));
  assert.deepEqual(parsed[0]!.data, copyText);
  assert.equal(parsed[1]!.name, '01-card.png');
  assert.equal(parsed[1]!.crc, crc32(fakePng));
  assert.deepEqual(parsed[1]!.data, fakePng);
});
