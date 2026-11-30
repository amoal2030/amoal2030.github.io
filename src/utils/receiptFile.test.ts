import test from 'node:test';
import assert from 'node:assert/strict';
import { detectMimeFromMagicBytes, estimateDataUrlBytes } from './receiptFile';

test('detectMimeFromMagicBytes identifies valid JPG, PNG, WebP, and PDF signatures', () => {
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  const webp = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  ]);
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e]);

  assert.equal(detectMimeFromMagicBytes(jpg), 'image/jpeg');
  assert.equal(detectMimeFromMagicBytes(png), 'image/png');
  assert.equal(detectMimeFromMagicBytes(webp), 'image/webp');
  assert.equal(detectMimeFromMagicBytes(pdf), 'application/pdf');
});

test('detectMimeFromMagicBytes rejects SVG/HTML/executable spoof payloads', () => {
  const html = new TextEncoder().encode('<script>alert(1)</script>');
  const exe = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03]);
  const empty = new Uint8Array([0x00, 0x01]);

  assert.equal(detectMimeFromMagicBytes(html), null);
  assert.equal(detectMimeFromMagicBytes(exe), null);
  assert.equal(detectMimeFromMagicBytes(empty), null);
});

test('estimateDataUrlBytes estimates decoded binary size accurately', () => {
  const sample = 'data:image/jpeg;base64,' + 'A'.repeat(400);
  assert.equal(estimateDataUrlBytes(sample), 300);
});
