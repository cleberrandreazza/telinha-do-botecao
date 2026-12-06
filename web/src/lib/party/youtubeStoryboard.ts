import { invoke } from '@tauri-apps/api/core';
import { getSignalingHttpOrigin, isTauriDesktop } from '../utils.ts';

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const SHEET_HOST = 'i.ytimg.com';
const SPEC_MARK = '"playerStoryboardSpecRenderer"';
/** Largura do quadro no tooltip. O nível mais perto deste tamanho é o que aparece. */
const TARGET_FRAME_WIDTH = 160;
const MAX_DISPLAY_WIDTH = 168;

export interface StoryboardLevel {
  width: number;
  height: number;
  count: number;
  columns: number;
  rows: number;
  /** Milissegundos entre quadros. Zero pede `duração / quantidade`. */
  intervalMs: number;
  name: string;
  sigh: string;
}

export interface StoryboardSpec {
  baseUrl: string;
  levels: StoryboardLevel[];
}

export interface StoryboardCrop {
  sheetUrl: string;
  width: number;
  height: number;
  backgroundPosition: string;
  backgroundSize: string;
}

const cachedSpecs = new Map<string, string>();
const pendingSpecs = new Map<string, Promise<string | null>>();

function fill(template: string, token: string, value: string): string {
  return template.split(token).join(value);
}

function boundedInt(raw: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) return null;
  return value;
}

function decodeSpec(raw: string): string | null {
  if (!raw || raw.length > 8000) return null;
  try {
    const spec = JSON.parse(`"${raw}"`) as unknown;
    return typeof spec === 'string' ? spec : null;
  } catch {
    return null;
  }
}

/**
 * Tira o `spec` de `playerStoryboardSpecRenderer` do HTML da watch page.
 * O renderer de live tem outro nome e não entra aqui.
 */
export function extractStoryboardSpec(html: string): string | null {
  if (typeof html !== 'string' || html.length === 0) return null;
  let from = 0;
  while (from < html.length) {
    const at = html.indexOf(SPEC_MARK, from);
    if (at < 0) return null;
    const slice = html.slice(at, at + SPEC_MARK.length + 8000);
    const match = /"spec"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(slice);
    if (match?.[1]) {
      const spec = decodeSpec(match[1]);
      if (spec?.includes('|') && spec.startsWith('https://i.ytimg.com/sb/')) return spec;
    }
    from = at + SPEC_MARK.length;
  }
  return null;
}

function readSigh(fields: string[]): string {
  const eighth = fields[7] ?? '';
  if (/[A-Za-z$]/.test(eighth) && /^[A-Za-z0-9_$=-]{1,256}$/.test(eighth)) return eighth;
  const last = fields[fields.length - 1] ?? '';
  if (last !== eighth && /^[A-Za-z0-9_$=-]{8,256}$/.test(last) && /[A-Za-z$]/.test(last)) return last;
  return '';
}

/** `urlBase|largura#altura#quadros#colunas#linhas#intervaloMs#nome#sigh|...` */
export function parseStoryboardSpec(spec: string): StoryboardSpec | null {
  if (typeof spec !== 'string' || spec.length === 0 || spec.length > 8000) return null;
  const parts = spec.split('|');
  if (parts.length < 2) return null;
  const baseUrl = parts[0]?.trim() ?? '';
  if (!baseUrl.startsWith('https://i.ytimg.com/sb/')) return null;
  const levels: StoryboardLevel[] = [];
  for (const part of parts.slice(1)) {
    const fields = part.split('#');
    if (fields.length < 8) continue;
    const width = boundedInt(fields[0] ?? '', 1, 2000);
    const height = boundedInt(fields[1] ?? '', 1, 2000);
    const count = boundedInt(fields[2] ?? '', 1, 200_000);
    const columns = boundedInt(fields[3] ?? '', 1, 50);
    const rows = boundedInt(fields[4] ?? '', 1, 50);
    const intervalMs = boundedInt(fields[5] ?? '', 0, 3_600_000);
    const name = fields[6] ?? '';
    if (
      width == null
      || height == null
      || count == null
      || columns == null
      || rows == null
      || intervalMs == null
      || !/^[A-Za-z0-9_$-]{1,40}$/.test(name)
    ) continue;
    levels.push({
      width,
      height,
      count,
      columns,
      rows,
      intervalMs,
      name,
      sigh: readSigh(fields),
    });
  }
  if (levels.length === 0) return null;
  return { baseUrl, levels };
}

/** Nível cuja largura fica mais perto de 160 px. Empate fica com o menor. */
export function storyboardLevelIndex(spec: StoryboardSpec): number {
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  spec.levels.forEach((level, index) => {
    const distance = Math.abs(level.width - TARGET_FRAME_WIDTH);
    const narrowerTie = distance === bestDistance && level.width < spec.levels[best].width;
    if (distance < bestDistance || narrowerTie) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
}

export function storyboardSheetUrl(
  spec: StoryboardSpec,
  levelIndex: number,
  sheetIndex: number,
): string | null {
  const level = spec.levels[levelIndex];
  if (!level || !Number.isInteger(sheetIndex) || sheetIndex < 0 || sheetIndex > 100_000) return null;
  let url = fill(fill(spec.baseUrl, '$L', String(levelIndex)), '$N', level.name);
  url = fill(url, '$M', String(sheetIndex));
  if (level.sigh && !/[?&]sigh=/.test(url)) {
    url += `${url.includes('?') ? '&' : '?'}sigh=${level.sigh}`;
  }
  if (/[\s"'()\\]/.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== SHEET_HOST) return null;
    if (!parsed.pathname.startsWith('/sb/')) return null;
  } catch {
    return null;
  }
  return url;
}

/**
 * Quadro da sprite sheet para um instante. O corte é CSS:
 * `backgroundPosition` negativo e `backgroundSize` da folha inteira.
 */
export function storyboardFrameAt(
  spec: StoryboardSpec,
  timeSeconds: number,
  durationSeconds: number,
): StoryboardCrop | null {
  if (!Number.isFinite(timeSeconds) || timeSeconds < 0) return null;
  const levelIndex = storyboardLevelIndex(spec);
  const level = spec.levels[levelIndex];
  if (!level) return null;
  const interval = level.intervalMs > 0
    ? level.intervalMs / 1000
    : (Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds / level.count : 0);
  if (!Number.isFinite(interval) || interval <= 0) return null;
  const frame = Math.min(level.count - 1, Math.max(0, Math.floor(timeSeconds / interval)));
  const perSheet = level.columns * level.rows;
  if (perSheet <= 0) return null;
  const sheet = Math.floor(frame / perSheet);
  const inSheet = frame % perSheet;
  const column = inSheet % level.columns;
  const row = Math.floor(inSheet / level.columns);
  const sheetUrl = storyboardSheetUrl(spec, levelIndex, sheet);
  if (!sheetUrl) return null;
  const scale = level.width > MAX_DISPLAY_WIDTH ? MAX_DISPLAY_WIDTH / level.width : 1;
  const width = Math.round(level.width * scale);
  const height = Math.round(level.height * scale);
  return {
    sheetUrl,
    width,
    height,
    backgroundPosition: `${Math.round(-column * level.width * scale)}px ${Math.round(-row * level.height * scale)}px`,
    backgroundSize: `${Math.round(level.columns * level.width * scale)}px ${Math.round(level.rows * level.height * scale)}px`,
  };
}

async function fetchStoryboardSpec(videoId: string): Promise<string | null> {
  if (isTauriDesktop()) {
    const spec = await invoke<string | null>('youtube_storyboard_spec', { videoId });
    return typeof spec === 'string' ? spec : null;
  }
  const response = await fetch(`${getSignalingHttpOrigin()}/api/youtube-storyboard?v=${encodeURIComponent(videoId)}`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return null;
  const body = await response.json() as { spec?: unknown };
  return typeof body.spec === 'string' ? body.spec : null;
}

/** Spec assinado do vídeo. Falha vira null e a barra mostra só o relógio. */
export function loadYouTubeStoryboard(videoId: string): Promise<string | null> {
  if (!VIDEO_ID.test(videoId)) return Promise.resolve(null);
  const cached = cachedSpecs.get(videoId);
  if (cached) return Promise.resolve(cached);
  const pending = pendingSpecs.get(videoId);
  if (pending) return pending;
  const job = fetchStoryboardSpec(videoId)
    .then((spec) => {
      const clean = spec && parseStoryboardSpec(spec) ? spec : null;
      if (clean) cachedSpecs.set(videoId, clean);
      return clean;
    })
    .catch(() => null)
    .finally(() => {
      pendingSpecs.delete(videoId);
    });
  pendingSpecs.set(videoId, job);
  return job;
}
