/** Aparência da legenda, escolhida por cada pessoa e guardada neste aparelho. */
export interface SubtitleStyle {
  /** Cor do texto, `#rrggbb`. */
  color: string;
  /** Fundo atrás do texto, `#rrggbb`. `null` = sem fundo, só o contorno. */
  background: string | null;
  /** Quanto o fundo cobre o vídeo, de 0 a 1. */
  opacity: number;
  /** Tamanho em relação ao normal. */
  size: number;
}

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = { color: '#ffffff', background: null, opacity: 0.65, size: 1 };

export const SUBTITLE_COLORS = [
  { value: '#ffffff', label: 'Branco' },
  { value: '#ffe14d', label: 'Amarelo' },
  { value: '#7dffa8', label: 'Verde' },
  { value: '#7de8ff', label: 'Azul claro' },
  { value: '#ffb3d1', label: 'Rosa' },
] as const;

export const SUBTITLE_BACKGROUNDS = [
  { value: null, label: 'Sem fundo' },
  { value: '#000000', label: 'Preto' },
  { value: '#4a4a4a', label: 'Cinza' },
  { value: '#0b2a5b', label: 'Azul' },
  { value: '#ffffff', label: 'Branco' },
] as const;

export const SUBTITLE_OPACITIES = [
  { value: 0.35, label: 'Leve' },
  { value: 0.65, label: 'Médio' },
  { value: 1, label: 'Cheio' },
] as const;

export const SUBTITLE_SIZES = [
  { value: 0.75, label: 'Pequena' },
  { value: 1, label: 'Normal' },
  { value: 1.3, label: 'Grande' },
  { value: 1.7, label: 'Enorme' },
] as const;

const STORAGE_KEY = 'botecao-party-subtitle-style';
const HEX = /^#[0-9a-f]{6}$/;

/** Lê o que estava guardado. Campo estranho volta ao padrão, sem perder os outros. */
export function parseSubtitleStyle(raw: string | null): SubtitleStyle {
  let saved: Partial<Record<keyof SubtitleStyle, unknown>> = {};
  try {
    const value: unknown = JSON.parse(raw ?? '');
    if (value && typeof value === 'object') saved = value;
  } catch { /* nada guardado */ }
  const hex = (value: unknown) => (typeof value === 'string' && HEX.test(value.toLowerCase()) ? value.toLowerCase() : null);
  const within = (value: unknown, min: number, max: number, fallback: number) => (
    typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback);
  return {
    color: hex(saved.color) ?? DEFAULT_SUBTITLE_STYLE.color,
    background: hex(saved.background),
    opacity: within(saved.opacity, 0, 1, DEFAULT_SUBTITLE_STYLE.opacity),
    size: within(saved.size, 0.5, 2, DEFAULT_SUBTITLE_STYLE.size),
  };
}

export function loadSubtitleStyle(): SubtitleStyle {
  try {
    return parseSubtitleStyle(localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_SUBTITLE_STYLE;
  }
}

export function saveSubtitleStyle(style: SubtitleStyle): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(style));
  } catch { /* sem armazenamento: vale só nesta sessão */ }
}

export function isDefaultSubtitleStyle(style: SubtitleStyle): boolean {
  return style.color === DEFAULT_SUBTITLE_STYLE.color && style.background === null && style.size === 1;
}

/** Cores no formato do mpv (`#AARRGGBB`). */
export function mpvSubtitleStyle(style: SubtitleStyle): { color: string; background: string | null; scale: number } {
  const alpha = Math.round(style.opacity * 255).toString(16).padStart(2, '0');
  return {
    color: `#ff${style.color.slice(1)}`,
    background: style.background === null ? null : `#${alpha}${style.background.slice(1)}`,
    scale: style.size,
  };
}

/** Formato que o Video.js lê de `textTrackSettings.getValues()`. */
export function videojsSubtitleStyle(style: SubtitleStyle): Record<string, string | number> {
  return {
    color: style.color,
    backgroundColor: style.background ?? '#000000',
    // Texto: o Video.js ignora o zero numérico.
    backgroundOpacity: style.background === null ? '0' : String(style.opacity),
    fontPercent: style.size,
    ...(style.background === null ? { edgeStyle: 'uniform' } : {}),
  };
}

/** Para a amostra do menu. */
export function cssSubtitleStyle(style: SubtitleStyle): { color: string; backgroundColor: string; textShadow: string; fontSize: string } {
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt((style.background ?? '#000000').slice(at, at + 2), 16));
  return {
    color: style.color,
    backgroundColor: style.background === null ? 'transparent' : `rgba(${r}, ${g}, ${b}, ${style.opacity})`,
    textShadow: style.background === null ? '0 0 3px #000, 0 0 3px #000, 0 1px 2px #000' : 'none',
    fontSize: `${style.size}em`,
  };
}
