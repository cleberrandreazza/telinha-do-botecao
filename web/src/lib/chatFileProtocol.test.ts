import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeChatFileControl, parseChatFileControl } from './chatFileProtocol.ts';

test('parseChatFileControl lê file-request', () => {
  const raw = encodeChatFileControl({ type: 'file-request', fileId: 'abc' });
  assert.deepEqual(parseChatFileControl(raw), { type: 'file-request', fileId: 'abc' });
});

test('parseChatFileControl lê file-meta', () => {
  const raw = encodeChatFileControl({
    type: 'file-meta',
    fileId: 'abc',
    name: 'doc.pdf',
    size: 1000,
    mimeType: 'application/pdf',
  });
  assert.deepEqual(parseChatFileControl(raw), {
    type: 'file-meta',
    fileId: 'abc',
    name: 'doc.pdf',
    size: 1000,
    mimeType: 'application/pdf',
  });
});