import assert from 'node:assert/strict';
import test from 'node:test';
import { buildStoreZip, computeCrc32, sanitizeZipFilename } from './zipExport';

test('computeCrc32 matches standard IEEE 802.3 check vector', () => {
  const bytes = new TextEncoder().encode('123456789');
  assert.equal(computeCrc32(bytes), 0xcbf43926);
});

test('buildStoreZip produces valid ZIP signatures, UTF-8 filenames, and exact payloads', () => {
  const payloadA = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02, 0x03]);
  const payloadB = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x09, 0x08]);

  const zip = buildStoreZip([
    { filename: '01-封面.png', data: payloadA, modifiedAt: new Date(2026, 4, 1, 12, 30, 0) },
    { filename: '02-细节页.jpg', data: payloadB, modifiedAt: new Date(2026, 4, 1, 12, 30, 0) },
  ]);

  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // Local file header signature at byte 0
  assert.equal(view.getUint32(0, true), 0x04034b50);
  // UTF-8 flag bit 11 set
  assert.equal(view.getUint16(6, true), 0x0800);
  // STORE method (0)
  assert.equal(view.getUint16(8, true), 0);
  // CRC32 matches payloadA
  assert.equal(view.getUint32(14, true), computeCrc32(payloadA));
  assert.equal(view.getUint32(18, true), payloadA.length);

  // EOCD at the end (last 22 bytes)
  const eocdOffset = zip.length - 22;
  assert.equal(view.getUint32(eocdOffset, true), 0x06054b50);
  assert.equal(view.getUint16(eocdOffset + 8, true), 2);
  assert.equal(view.getUint16(eocdOffset + 10, true), 2);

  // Central directory starts at offset specified by EOCD
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  assert.equal(view.getUint32(cdOffset, true), 0x02014b50);
});

test('sanitizeZipFilename removes path traversal and illegal characters', () => {
  assert.equal(sanitizeZipFilename('../../evil/name:test*.png'), '._._evil_name_test_.png');
  assert.equal(sanitizeZipFilename('   ', 'fallback.zip'), 'fallback.zip');
});
