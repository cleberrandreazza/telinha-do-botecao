/**
 * Miniaturas da linha do tempo do Vimeo, como o storyboard do YouTube.
 * O Vimeo guarda uma sprite (`thumb_preview` do config do player) com os quadros
 * espalhados pela duração. A página de embed não libera CORS: o servidor de sinalização
 * busca (`/api/vimeo-storyboard`) e o corte do quadro é CSS.
 */
import { getSignalingHttpOrigin } from '../utils.ts';
import type { StoryboardCrop } from './youtubeStoryboard.ts';

export interface VimeoThumbPreview {
  url: string;
  width: number;
  height: number;
  frameWidth: number;
  frameHeight: number;
  columns: number;
  frames: number;
}

const VIDEO_ID = /^[0-9]{6,12}$/;
const HASH = /^[A-Za-z0-9]{8,32}$/;
/** Mesma largura máxima do tooltip do YouTube. */
const MAX_DISPLAY_WIDTH = 168;

function boundedInt(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : null;
}

/** Valida a resposta do servidor. Sprite fora da CDN do Vimeo não entra. */
export function readVimeoPreview(body: unknown): VimeoThumbPreview | null {
  const raw = body && typeof body === 'object' ? (body as { preview?: unknown }).preview : null;
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.url !== 'string' || item.url.length > 2048 || /[\s"'()\\]/.test(item.url)) return null;
  try {
    const url = new URL(item.url);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.vimeocdn.com')) return null;
  } catch {
    return null;
  }
  const width = boundedInt(item.width, 1, 20_000);
  const height = boundedInt(item.height, 1, 20_000);
  const frameWidth = boundedInt(item.frameWidth, 1, 2_000);
  const frameHeight = boundedInt(item.frameHeight, 1, 2_000);
  const columns = boundedInt(item.columns, 1, 100);
  const frames = boundedInt(item.frames, 1, 10_000);
  if (!width || !height || !frameWidth || !frameHeight || !columns || !frames) return null;
  return { url: item.url, width, height, frameWidth, frameHeight, columns, frames };
}

/** Quadro da sprite para um instante. Os quadros cobrem a duração inteira por igual. */
export function vimeoFrameAt(preview: VimeoThumbPreview, timeSeconds: number, durationSeconds: number): StoryboardCrop | null {
  if (!Number.isFinite(timeSeconds) || timeSeconds < 0) return null;
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;
  const frame = Math.min(preview.frames - 1, Math.max(0, Math.floor((timeSeconds / durationSeconds) * preview.frames)));
  const column = frame % preview.columns;
  const row = Math.floor(frame / preview.columns);
  const scale = preview.frameWidth > MAX_DISPLAY_WIDTH ? MAX_DISPLAY_WIDTH / preview.frameWidth : 1;
  const rows = Math.ceil(preview.frames / preview.columns);
  return {
    sheetUrl: preview.url,
    width: Math.round(preview.frameWidth * scale),
    height: Math.round(preview.frameHeight * scale),
    backgroundPosition: `${Math.round(-column * preview.frameWidth * scale)}px ${Math.round(-row * preview.frameHeight * scale)}px`,
    backgroundSize: `${Math.round(preview.columns * preview.frameWidth * scale)}px ${Math.round(rows * preview.frameHeight * scale)}px`,
  };
}

const cached = new Map<string, VimeoThumbPreview>();
const pending = new Map<string, Promise<VimeoThumbPreview | null>>();

/** Sprite do vídeo. Falha vira null e a barra mostra só o relógio, como no YouTube. */
export function loadVimeoStoryboard(videoId: string, hash = ''): Promise<VimeoThumbPreview | null> {
  if (!VIDEO_ID.test(videoId) || (hash && !HASH.test(hash))) return Promise.resolve(null);
  const key = `${videoId}:${hash}`;
  const hit = cached.get(key);
  if (hit) return Promise.resolve(hit);
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;
  const query = `id=${encodeURIComponent(videoId)}${hash ? `&h=${encodeURIComponent(hash)}` : ''}`;
  const job = fetch(`${getSignalingHttpOrigin()}/api/vimeo-storyboard?${query}`, { signal: AbortSignal.timeout(5000) })
    .then(async (response) => (response.ok ? readVimeoPreview(await response.json()) : null))
    .then((preview) => {
      if (preview) cached.set(key, preview);
      return preview;
    })
    .catch(() => null)
    .finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}
