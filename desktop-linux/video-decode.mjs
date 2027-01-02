// Decodificação de vídeo pela placa. HEVC só existe assim no Chromium: sem ela o filme toca só o som.
import fs from 'node:fs';
import path from 'node:path';

const NVIDIA = '0x10de';
const DRIVER = 'nvidia_drv_video.so';
/** Onde as distribuições guardam os drivers VA-API; a libva olha na ordem. */
const SYSTEM_DIRS = ['/usr/lib/x86_64-linux-gnu/dri', '/usr/lib64/dri', '/usr/lib/dri'];

/**
 * Fabricantes das placas com monitor ligado. Um PC com vídeo integrado no processador tem duas
 * placas, mas quem desenha a tela é a do monitor.
 */
export function gpuVendors(root = '/sys/class/drm') {
  try {
    const names = fs.readdirSync(root);
    const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8').trim();
    return names
      .filter((card) => /^card\d+$/.test(card)
        && names.some((name) => name.startsWith(`${card}-`) && read(name, 'status') === 'connected'))
      .map((card) => read(card, 'device/vendor'));
  } catch {
    return [];
  }
}

/**
 * A NVIDIA não traz VA-API: o app leva um driver que liga a libva ao decodificador da placa.
 * Com monitor também em outra placa, a escolha continua sendo do sistema.
 */
export function videoDecodeEnv({ vendors, bundledDir, env, exists = fs.existsSync }) {
  if (!vendors.length || vendors.some((vendor) => vendor !== NVIDIA)) return {};
  if (env.LIBVA_DRIVER_NAME || env.LIBVA_DRIVERS_PATH) return {};
  const dirs = [bundledDir, ...SYSTEM_DIRS].filter((dir) => exists(path.join(dir, DRIVER)));
  return dirs.length ? { LIBVA_DRIVER_NAME: 'nvidia', LIBVA_DRIVERS_PATH: dirs.join(':') } : {};
}
