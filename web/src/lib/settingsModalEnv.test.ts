import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NATIVE_BETA_RESOLUTIONS, normalizeSettingsForSave } from './settingsModalEnv.ts';
import type { AudioMode } from './diagnostics/audio.ts';

test('normalizeSettingsForSave ajusta preset da transmissão nativa', () => {
  const next = normalizeSettingsForSave(
    {
      resolution: '2160p',
      fps: 60,
      audioMode: 'source' as AudioMode,
      nativeStream: true,
    },
    true,
  );
  assert.equal(next.fps, 30);
  assert.equal(next.resolution, '1080p');
  assert.equal(next.audioMode, 'system');
  assert.deepEqual(NATIVE_BETA_RESOLUTIONS, ['1080p', '720p']);
});

test('normalizeSettingsForSave mantém fps 60 na web', () => {
  const next = normalizeSettingsForSave(
    {
      resolution: '2160p',
      fps: 60,
      audioMode: 'source',
      nativeStream: false,
    },
    false,
  );
  assert.equal(next.fps, 60);
  assert.equal(next.resolution, '2160p');
});