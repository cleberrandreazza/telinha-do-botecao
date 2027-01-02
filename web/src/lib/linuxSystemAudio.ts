// Som do PC no app Linux. O processo principal do Electron liga um nó virtual do PipeWire
// (desktop-linux/system-audio.mjs) que recebe o som de fora do app. Aqui a faixa dele entra
// na mesma MediaStream do getDisplayMedia, sem filtros de microfone.
import { isLinuxDesktop } from './utils.ts';

export const SYSTEM_AUDIO_LABEL = 'Telinha - som do PC';
const DEVICE_WAIT_MS = 3000;

/** Capturas cuja faixa de áudio veio do nó do som do PC, e não da superfície escolhida. */
const systemAudioStreams = new WeakSet<MediaStream>();

export function hasSystemAudio(stream: MediaStream): boolean {
  return systemAudioStreams.has(stream);
}

type Bridge = {
  retain: () => Promise<{ ok: boolean; error?: string }>;
  release: () => Promise<unknown>;
};

type DeviceLike = { kind: string; label: string; deviceId: string };

/** Id do dispositivo pelo rótulo. Sem o rótulo (falta de permissão) não há como escolher. */
export function findSystemAudioDeviceId(devices: DeviceLike[]): string | null {
  return devices.find((device) => device.kind === 'audioinput' && device.label.includes(SYSTEM_AUDIO_LABEL))?.deviceId ?? null;
}

/** Sem filtros de voz e em estéreo: o som do PC é música e jogo, não fala. */
export function systemAudioConstraints(deviceId: string): MediaTrackConstraints {
  return {
    deviceId: { exact: deviceId },
    channelCount: 2,
    sampleRate: 48000,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  };
}

function bridge(): Bridge | null {
  return (window as unknown as { __telinha_system_audio?: Bridge }).__telinha_system_audio ?? null;
}

/** O nó aparece na lista de dispositivos um pouco depois de criado. */
async function waitForDeviceId(): Promise<string> {
  const end = Date.now() + DEVICE_WAIT_MS;
  while (Date.now() < end) {
    const id = findSystemAudioDeviceId(await navigator.mediaDevices.enumerateDevices());
    if (id) return id;
    await new Promise((resolve) => { setTimeout(resolve, 200); });
  }
  throw new Error('dispositivo do som do PC não apareceu (sem permissão de áudio?)');
}

async function openSystemAudioTrack(): Promise<MediaStreamTrack> {
  const deviceId = await waitForDeviceId();
  const mic = await navigator.mediaDevices.getUserMedia({ audio: systemAudioConstraints(deviceId) });
  const track = mic.getAudioTracks()[0];
  if (!track) throw new Error('o dispositivo não entregou áudio');
  return track;
}

/**
 * getDisplayMedia que, no app Linux e com áudio pedido, acrescenta a faixa do som do PC.
 * Qualquer falha fica só no console e a captura segue com vídeo.
 */
export async function getDisplayMediaWithSystemAudio(options: Record<string, unknown>): Promise<MediaStream> {
  const stream = await navigator.mediaDevices.getDisplayMedia(options as DisplayMediaStreamOptions);
  if (!options.audio || !isLinuxDesktop() || stream.getAudioTracks().length > 0) return stream;
  const api = bridge();
  if (!api) {
    console.warn('[telinha] som do PC: ponte ausente, compartilhando só o vídeo');
    return stream;
  }
  const reply = await api.retain().catch((error: unknown) => ({ ok: false, error: String(error) }));
  if (!reply.ok) {
    console.warn('[telinha] som do PC indisponível, compartilhando só o vídeo:', reply.error);
    return stream;
  }
  let audio: MediaStreamTrack;
  try {
    audio = await openSystemAudioTrack();
  } catch (error) {
    console.warn('[telinha] som do PC indisponível, compartilhando só o vídeo:', error);
    void api.release();
    return stream;
  }
  stream.addTrack(audio);
  systemAudioStreams.add(stream);
  const video = stream.getVideoTracks()[0];
  let released = false;
  let watch: ReturnType<typeof setInterval> | undefined;
  // `track.stop()` no app não dispara `ended`: por isso a checagem periódica do estado.
  const finish = () => {
    if (released) return;
    released = true;
    clearInterval(watch);
    audio.stop();
    void api.release();
  };
  video?.addEventListener('ended', finish);
  audio.addEventListener('ended', finish);
  watch = setInterval(() => {
    if (!video || video.readyState === 'ended') finish();
  }, 1000);
  return stream;
}
