import assert from 'node:assert/strict';
import { test } from 'node:test';
import { streamPreviewCaptureNeeded } from './streamPreview.ts';

test('streamPreviewCaptureNeeded só quando há outro que não assiste', () => {
  const room = new Set(['me', 'ana', 'beto']);
  const noneWatching = new Set<string>();
  assert.equal(streamPreviewCaptureNeeded('me', room, noneWatching), true);

  const allWatching = new Set(['ana', 'beto']);
  assert.equal(streamPreviewCaptureNeeded('me', room, allWatching), false);

  const partial = new Set(['ana']);
  assert.equal(streamPreviewCaptureNeeded('me', room, partial), true);
});

test('streamPreviewCaptureNeeded não captura sozinho na sala', () => {
  assert.equal(streamPreviewCaptureNeeded('me', new Set(['me']), new Set()), false);
});