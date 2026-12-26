/**
 * O que este navegador consegue usar. A interface esconde o que não funciona aqui, em vez de
 * mostrar um botão que só dá erro: celular não compartilha a tela, e fora de HTTPS o navegador
 * também não entrega microfone nem câmera.
 */
import { detectScreenShareSupport, readScreenShareEnvironment } from './screenShare.ts';

export type DeviceFeature = 'screen' | 'mic' | 'camera' | 'output' | 'keyboard';
export type DeviceSupport = Record<DeviceFeature, boolean>;

export interface DeviceSupportEnvironment {
  screenShare: boolean;
  /** navigator.mediaDevices.getUserMedia é função (só existe em HTTPS ou localhost). */
  hasGetUserMedia: boolean;
  hasEnumerateDevices: boolean;
  /** HTMLMediaElement.setSinkId existe: dá para escolher a saída de som. */
  hasSetSinkId: boolean;
  /** Mouse ou trackpad: sinal de que há teclado para o Push-to-Talk. */
  finePointer: boolean;
}

export function resolveDeviceSupport(env: DeviceSupportEnvironment): DeviceSupport {
  return {
    screen: env.screenShare,
    mic: env.hasGetUserMedia,
    camera: env.hasGetUserMedia,
    output: env.hasSetSinkId && env.hasEnumerateDevices,
    keyboard: env.finePointer,
  };
}

/** Lê o navegador atual. */
export function currentDeviceSupport(): DeviceSupport {
  const media = typeof navigator === 'undefined' ? undefined : (navigator.mediaDevices as MediaDevices | undefined);
  return resolveDeviceSupport({
    screenShare: detectScreenShareSupport(readScreenShareEnvironment()).supported,
    hasGetUserMedia: typeof media?.getUserMedia === 'function',
    hasEnumerateDevices: typeof media?.enumerateDevices === 'function',
    hasSetSinkId: typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype,
    finePointer: typeof window === 'undefined' || !window.matchMedia || window.matchMedia('(any-pointer: fine)').matches,
  });
}
