/**
 * YouTube no libmpv (Windows desktop): regras puras, sem React nem Tauri.
 * Quando não dá (live, bloqueio, demora), a sala troca para o player oficial sem tela de erro.
 */

import type { YouTubeCaption } from './youtubeCaptions.ts';

/** Chave do localStorage. Ligado por padrão; só o valor `off` desliga. */
export const YOUTUBE_MPV_KEY = 'telinha-youtube-mpv';

/** Sem imagem neste tempo (desde a abertura), o player oficial assume. */
export const YOUTUBE_MPV_OPEN_LIMIT_MS = 12_000;

/**
 * Primeira vez no YouTube: o `yt-dlp` é baixado em segundo plano e a primeira espera
 * pode passar de 20 s. O player nativo espera até este prazo antes de cair no oficial.
 */
export const YOUTUBE_MPV_PREPARE_LIMIT_MS = 90_000;

/** Intervalo entre as tentativas enquanto o `yt-dlp` baixa ou demora para responder. */
export const YOUTUBE_MPV_PREPARE_RETRY_MS = 1_000;

/** Depois de bloqueio ('robo', 'limite' ou 'sem-ferramenta'), nenhum vídeo tenta o mpv por este tempo. */
const BLOCK_MS = 10 * 60_000;

const HEIGHT_STEPS = [720, 1080, 1440, 2160] as const;
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

/** Resposta de `youtube_mpv_resolve`. O endereço da mídia fica no Rust, nunca aqui. */
export interface YouTubeMpvResolved {
  live: boolean;
  height: number | null;
  fps: number | null;
  codec: string;
  /** O vídeo tem som. */
  audio: boolean;
  captions: YouTubeCaption[];
  /** Alturas disponíveis, do maior para o menor. Vazio na live. */
  heights: number[];
}

/** Só no Windows desktop, e só sem a chave em `off`. */
export function youtubeMpvEnabled(
  windowsDesktop: boolean,
  storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage,
): boolean {
  if (!windowsDesktop) return false;
  try {
    return storage?.getItem(YOUTUBE_MPV_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** Source que o NativeMpvPartyPlayer recebe: `youtube:<id>`. */
export function youtubeMpvSource(videoId: string): string {
  return `youtube:${videoId}`;
}

/** Id do vídeo, ou `null` quando o source não é do YouTube. */
export function youtubeMpvVideoId(src: string): string | null {
  if (!src.startsWith('youtube:')) return null;
  const id = src.slice('youtube:'.length);
  return YOUTUBE_ID.test(id) ? id : null;
}

/**
 * Altura pedida ao YouTube: o menor degrau que cobre a altura física do monitor,
 * nunca abaixo de 1080 nem acima de 2160.
 */
export function youtubeMpvMaxHeight(screenHeightPx: number): number {
  const wanted = Number.isFinite(screenHeightPx) ? screenHeightPx : 0;
  return HEIGHT_STEPS.find((step) => step >= wanted && step >= 1080) ?? 2160;
}

/** Código de rejeição do Rust. Qualquer coisa fora da lista vira `falha`. */
export function youtubeMpvFailureCode(reason: unknown): string {
  return typeof reason === 'string' && reason.length > 0 && reason.length <= 20 ? reason : 'falha';
}

/**
 * Falha passageira: ainda vale esperar e pedir de novo em vez de trocar para o player oficial.
 * `baixando` = o `yt-dlp` continua baixando em segundo plano; `tempo` = ele estourou o prazo desta vez.
 */
export function youtubeMpvRetryable(code: string): boolean {
  return code === 'baixando' || code === 'tempo';
}

export interface YouTubeMpvGate {
  /** Vale tentar o mpv para este vídeo agora? */
  wantsMpv(source: { videoId: string; live?: true }): boolean;
  /** Registra a troca para o player oficial e o motivo. */
  failed(videoId: string, reason: string): void;
}

/** Decide quando tentar o mpv. Fica num único objeto por execução do app. */
export function createYouTubeMpvGate(now: () => number): YouTubeMpvGate {
  let blockedUntil = 0;
  const fellBack = new Set<string>();
  return {
    wantsMpv(source) {
      if (source.live === true) return false;
      if (fellBack.has(source.videoId)) return false;
      return now() >= blockedUntil;
    },
    failed(videoId, reason) {
      fellBack.add(videoId);
      // 'baixando' só marca este vídeo; os outros seguem sem bloqueio.
      if (reason === 'sem-ferramenta' || reason === 'robo' || reason === 'limite') blockedUntil = now() + BLOCK_MS;
    },
  };
}
