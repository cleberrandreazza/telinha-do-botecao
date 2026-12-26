/**
 * Números da live que passa pelo mpv. O `<video>` recebe só um quadro de vida (64×64, ~15 fps),
 * então as estatísticas do receptor leem o que o mpv mostra, não esse quadro.
 * Regras puras: sem React nem Tauri.
 */
import { liveMpvHasPicture, type LiveMpvStatus } from './liveMpv.ts';
import type { MetricSample } from './diagnostics/types.ts';

/** Status mais velho que isto não vale: a live pode ter voltado para o `<video>`. */
export const LIVE_MPV_STATS_MAX_AGE_MS = 2_000;

interface NoteEntry {
  status: LiveMpvStatus | null;
  at: number;
}

const latest = new Map<string, NoteEntry>();

/** Guarda o último status do mpv desta live. `null` apaga (parou, falhou ou desmontou). */
export function noteLiveMpvStatus(sharerId: string, status: LiveMpvStatus | null, now: number): void {
  if (status === null) latest.delete(sharerId);
  else latest.set(sharerId, { status, at: now });
}

/**
 * Troca os números de quadro, fps e descartes da amostra do receptor pelos do mpv.
 * Bytes, perda, RTT e jitter continuam os do elo local. Sem status recente com imagem,
 * devolve a própria amostra (mesma referência).
 * `peerId` null: elo local do nó de repasse, que não leva o id de quem transmite. O mpv mostra
 * uma live por vez, então vale o status mais novo.
 */
export function applyLiveMpvStats(peerId: string | null, sample: MetricSample, now: number): MetricSample {
  const entry = peerId === null
    ? [...latest.values()].reduce<NoteEntry | undefined>((best, item) => (!best || item.at > best.at ? item : best), undefined)
    : latest.get(peerId);
  if (!entry?.status || now - entry.at > LIVE_MPV_STATS_MAX_AGE_MS) return sample;
  if (sample.role !== 'receiver' || !sample.inbound) return sample;
  if (!liveMpvHasPicture(entry.status)) return sample;
  const mpv = entry.status;
  const fps = mpv.fps > 0 ? mpv.fps : null;
  const playback = sample.playback;
  return {
    ...sample,
    inbound: {
      ...sample.inbound,
      frameWidth: mpv.width,
      frameHeight: mpv.height,
      reportedFps: fps,
      receivedFps: fps,
      decodedFps: fps,
      // Contagem acumulada do mpv: vira o equivalente de framesDropped. Sem taxa, droppedFps fica null.
      framesDropped: mpv.dropped,
      droppedFps: null,
      // O elo local só leva o quadro de vida: vale o que chegou ao mpv.
      bitrate: mpv.bitrate > 0 ? mpv.bitrate : null,
    },
    playback: playback && playback.api !== 'none' ? { ...playback, presentedFps: fps, droppedFps: null } : playback,
  };
}
