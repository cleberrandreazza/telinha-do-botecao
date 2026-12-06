/** Preferências locais do player do YouTube. O vídeo continua sincronizado pela sala. */

export const CAPTION_SIZES = [
  { value: -1, label: 'Pequeno' },
  { value: 0, label: 'Normal' },
  { value: 1, label: 'Grande' },
  { value: 3, label: 'Muito grande' },
] as const;

const QUALITY_LABEL: Record<string, string> = {
  tiny: '144p',
  small: '240p',
  medium: '360p',
  large: '480p',
  hd720: '720p',
  hd1080: '1080p',
  hd1440: '1440p',
  hd2160: '4K',
  highres: 'Alta',
};

export const CAPTION_VISUAL_LABEL: Record<string, string> = {
  backgroundOpacity: 'Opacidade do fundo',
  textOpacity: 'Opacidade do texto',
  windowOpacity: 'Opacidade da janela',
  color: 'Cor do texto',
  background: 'Cor do fundo',
  windowColor: 'Cor da janela',
  edgeStyle: 'Borda do texto',
  fontFamily: 'Fonte',
};

const SKIPPED_CAPTION_OPTIONS = new Set(['fontSize', 'track', 'tracklist', 'reload']);

export interface CaptionTrackChoice {
  languageCode: string;
  label: string;
}

export interface CaptionVisualChoice {
  id: string;
  label: string;
  kind: 'range' | 'color' | 'text';
  value: number | string;
  min?: number;
  max?: number;
  step?: number;
}

/** Do menor para o maior. O YouTube devolve a lista ao contrário. */
const QUALITY_ORDER = ['tiny', 'small', 'medium', 'large', 'hd720', 'hd1080', 'hd1440', 'hd2160', 'highres'] as const;

export function qualityLabel(level: string): string {
  return QUALITY_LABEL[level] ?? level;
}

/** 720p para cima. O selo HD segue a qualidade que o vídeo está tocando, não o rótulo do menu. */
export function qualityIsHd(level: string | null | undefined): boolean {
  if (!level) return false;
  const rank = QUALITY_ORDER.indexOf(level as (typeof QUALITY_ORDER)[number]);
  return rank >= QUALITY_ORDER.indexOf('hd720');
}

/**
 * Faixa que o player aceita. Automático abre do menor ao maior nível disponível.
 * Uma escolha fixa trava os dois lados no mesmo nível: `setPlaybackQuality` sozinho o YouTube ignora.
 */
/** Maior primeiro, como a lista de qualidade do YouTube. */
export function qualityMenuLevels(available: readonly string[]): string[] {
  return [...QUALITY_ORDER].reverse().filter((level) => available.includes(level));
}

export function youtubeQualityBounds(choice: string, available: readonly string[]): { min: string; max: string } {
  const ordered = QUALITY_ORDER.filter((level) => available.includes(level));
  if (!ordered.length) return { min: 'small', max: 'highres' };
  if (!choice || choice === 'default' || choice === 'auto' || !ordered.includes(choice as (typeof QUALITY_ORDER)[number])) {
    return { min: ordered[0], max: ordered[ordered.length - 1] };
  }
  return { min: choice, max: choice };
}

export function normalizeCaptionTracks(raw: unknown): CaptionTrackChoice[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const tracks: CaptionTrackChoice[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const languageCode = typeof record.languageCode === 'string' ? record.languageCode.trim() : '';
    if (!languageCode || seen.has(languageCode)) continue;
    seen.add(languageCode);
    const label = [record.displayName, record.languageName, record.name].find((value) => typeof value === 'string' && value.trim());
    tracks.push({ languageCode, label: typeof label === 'string' ? label.trim() : languageCode });
  }
  return tracks;
}

export function captionVisualChoices(names: unknown, readValue: (name: string) => unknown): CaptionVisualChoice[] {
  if (!Array.isArray(names)) return [];
  const choices: CaptionVisualChoice[] = [];
  for (const name of names) {
    if (typeof name !== 'string' || SKIPPED_CAPTION_OPTIONS.has(name) || !CAPTION_VISUAL_LABEL[name]) continue;
    let value: unknown;
    try {
      value = readValue(name);
    } catch {
      continue;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      const max = value <= 1 ? 1 : 100;
      choices.push({
        id: name,
        label: CAPTION_VISUAL_LABEL[name],
        kind: 'range',
        value,
        min: 0,
        max,
        step: max === 1 ? 0.05 : 1,
      });
      continue;
    }
    if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)) {
      choices.push({ id: name, label: CAPTION_VISUAL_LABEL[name], kind: 'color', value });
      continue;
    }
    if (typeof value === 'string' && value.trim()) {
      choices.push({ id: name, label: CAPTION_VISUAL_LABEL[name], kind: 'text', value });
    }
  }
  return choices;
}
