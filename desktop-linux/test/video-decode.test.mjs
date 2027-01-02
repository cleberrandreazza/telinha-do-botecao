import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gpuVendors, videoDecodeEnv } from '../video-decode.mjs';

const only = (...dirs) => (file) => dirs.some((dir) => file === `${dir}/nvidia_drv_video.so`);
const base = { vendors: ['0x10de'], bundledDir: '/app/va', env: {}, exists: only('/app/va') };

test('NVIDIA usa o driver que vem com o app', () => {
  assert.deepEqual(videoDecodeEnv(base), { LIBVA_DRIVER_NAME: 'nvidia', LIBVA_DRIVERS_PATH: '/app/va' });
});

test('sem driver, com outra placa ou com escolha da pessoa, nada muda', () => {
  assert.deepEqual(videoDecodeEnv({ ...base, exists: () => false }), {});
  assert.deepEqual(videoDecodeEnv({ ...base, vendors: ['0x8086', '0x10de'] }), {});
  assert.deepEqual(videoDecodeEnv({ ...base, vendors: [] }), {});
  assert.deepEqual(videoDecodeEnv({ ...base, env: { LIBVA_DRIVER_NAME: 'x' } }), {});
});

test('vale a placa do monitor, não a integrada sem nada ligado', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'telinha-drm-'));
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), `${text}\n`);
  };
  try {
    put('card0/device/vendor', '0x1002');
    put('card0-HDMI-A-1/status', 'disconnected');
    put('card1/device/vendor', '0x10de');
    put('card1-DP-1/status', 'connected');
    assert.deepEqual(gpuVendors(root), ['0x10de']);
    put('card0-HDMI-A-1/status', 'connected');
    assert.deepEqual(gpuVendors(root), ['0x1002', '0x10de']);
    assert.deepEqual(gpuVendors(path.join(root, 'nada')), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
