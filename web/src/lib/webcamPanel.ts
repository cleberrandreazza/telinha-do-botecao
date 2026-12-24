import type { PipPoint, PipSize } from './livePip.ts';

const POSITION_KEY = 'telinha-webcam-pos';
/** Menos que isto é clique, não arraste. */
export const DRAG_THRESHOLD_PX = 4;

/** Mantém o painel das câmeras inteiro dentro do app. */
export function clampInside(point: PipPoint, panel: PipSize, area: PipSize): PipPoint {
  return {
    x: Math.max(0, Math.min(point.x, area.width - panel.width)),
    y: Math.max(0, Math.min(point.y, area.height - panel.height)),
  };
}

export function parseWebcamPosition(raw: string | null): PipPoint | null {
  try {
    const value = JSON.parse(raw ?? 'null') as Partial<PipPoint> | null;
    return Number.isFinite(value?.x) && Number.isFinite(value?.y) ? { x: value!.x!, y: value!.y! } : null;
  } catch {
    return null;
  }
}

export function loadWebcamPosition(): PipPoint | null {
  try {
    return parseWebcamPosition(localStorage.getItem(POSITION_KEY));
  } catch {
    return null;
  }
}

export function saveWebcamPosition(point: PipPoint): void {
  try {
    localStorage.setItem(POSITION_KEY, JSON.stringify(point));
  } catch {
    // sem armazenamento: vale só até fechar
  }
}
