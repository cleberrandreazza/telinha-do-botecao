/**
 * Qualidade do YouTube no mpv: preferência salva e menu. Regras puras, sem React.
 * A altura escolhida vira `height<=N` no yt-dlp; o automático segue a tela (`youtubeMpvMaxHeight`).
 */

import { youtubeMpvMaxHeight } from './youtubeMpv.ts';

/** Chave própria: a preferência do player oficial é outra. */
export const YOUTUBE_MPV_QUALITY_KEY = 'telinha-youtube-mpv-quality';

const MIN_HEIGHT = 144;
const MAX_HEIGHT = 2160;
const HD_HEIGHT = 720;

export interface YouTubeMpvQualityOption {
  id: string;
  label: string;
  hd?: boolean;
}

export interface YouTubeMpvQualityMenu {
  options: YouTubeMpvQualityOption[];
  /** Item marcado: 'default' ou a altura em texto. */
  current: string;
  /** Selo HD: o vídeo que está tocando tem 720p ou mais. */
  hd: boolean;
}

/** 'default' ou altura em texto ('1080'). Qualquer outra coisa vira 'default'. */
export function normalizeYouTubeMpvQuality(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || !/^\d{3,4}$/.test(raw)) return 'default';
  const height = Number(raw);
  return height >= MIN_HEIGHT && height <= MAX_HEIGHT ? String(height) : 'default';
}

/** Preferência salva. Sem acesso ao armazenamento, vale 'default'. */
export function readYouTubeMpvQuality(storage?: Pick<Storage, 'getItem'>): string {
  try {
    return normalizeYouTubeMpvQuality((storage ?? globalThis.localStorage).getItem(YOUTUBE_MPV_QUALITY_KEY));
  } catch {
    return 'default';
  }
}

export function writeYouTubeMpvQuality(choice: string, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? globalThis.localStorage).setItem(YOUTUBE_MPV_QUALITY_KEY, normalizeYouTubeMpvQuality(choice));
  } catch {
    // Sem armazenamento, a escolha vale só nesta sessão.
  }
}

/** Altura pedida ao yt-dlp: a escolhida, ou o automático da tela. */
export function youtubeMpvRequestHeight(choice: string, screenHeightPx: number): number {
  return choice === 'default' ? youtubeMpvMaxHeight(screenHeightPx) : Number(choice);
}

/** Item marcado: a preferência, ou a maior altura que não passa dela; sem nenhuma, o automático. */
function markedChoice(levels: readonly number[], choice: string): string {
  if (choice === 'default') return 'default';
  const wanted = Number(choice);
  if (levels.includes(wanted)) return choice;
  const below = levels.find((level) => level <= wanted);
  return below === undefined ? 'default' : String(below);
}

/**
 * Menu: alturas do vídeo do maior para o menor e o automático no fim.
 * O automático mostra a altura que está tocando, só quando é ele quem está em uso.
 */
export function youtubeMpvQualityMenu(heights: readonly number[], choice: string, playingHeight: number | null): YouTubeMpvQualityMenu {
  const levels = [...new Set(heights)]
    .filter((height) => Number.isInteger(height) && height >= MIN_HEIGHT && height <= MAX_HEIGHT)
    .sort((a, b) => b - a);
  const options: YouTubeMpvQualityOption[] = levels.map((height) => ({ id: String(height), label: `${height}p`, hd: height >= HD_HEIGHT }));
  const automaticLabel = choice === 'default' && playingHeight !== null ? `Automático (${playingHeight}p)` : 'Automático';
  options.push({ id: 'default', label: automaticLabel });
  return {
    options,
    current: markedChoice(levels, choice),
    hd: playingHeight !== null && playingHeight >= HD_HEIGHT,
  };
}

/**
 * Escolha no menu. `null`: já é a qualidade marcada, nada a fazer.
 * `reopen`: a altura pedida ao YouTube muda em relação à que está aberta.
 */
export function youtubeMpvQualityChange(
  current: string,
  next: string,
  openedHeight: number,
  screenHeightPx: number,
): { choice: string; reopen: boolean } | null {
  if (next === current) return null;
  return { choice: next, reopen: youtubeMpvRequestHeight(next, screenHeightPx) !== openedHeight };
}
