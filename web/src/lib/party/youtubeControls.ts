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
  /** Idioma da legenda original, quando o texto é traduzido pelo próprio YouTube. */
  translatedFrom?: string;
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
 * O YouTube embutido ignora `setPlaybackQuality` e escolhe o nível pelo tamanho do iframe.
 * Altura do vídeo em que cada nível aparece, medida no Chrome. Pequeno, ele entrega 480p ou,
 * se o vídeo não tem 480p, o nível logo abaixo. Menos que isso e mais que 1080p não saem,
 * então ficam fora do menu.
 */
const RENDER_HEIGHT: Record<string, number> = { large: 360, hd720: 720, hd1080: 1080 };

/** Maior primeiro, como a lista de qualidade do YouTube. */
export function qualityMenuLevels(available: readonly string[]): string[] {
  const levels = [...QUALITY_ORDER].reverse().filter((level) => available.includes(level));
  const lowest = levels.find((level) => youtubeQualityChoice(level) === 'large');
  return levels.filter((level) => level === lowest || level === 'hd720' || level === 'hd1080');
}

/** Preferência salva por versões antigas cai no nível mais perto que o embutido entrega. */
export function youtubeQualityChoice(stored: string): string {
  const rank = QUALITY_ORDER.indexOf(stored as (typeof QUALITY_ORDER)[number]);
  if (rank < 0) return 'default';
  if (rank <= QUALITY_ORDER.indexOf('large')) return 'large';
  return rank >= QUALITY_ORDER.indexOf('hd1080') ? 'hd1080' : stored;
}

/** Altura em que o iframe desenha o vídeo. 0 = tamanho da tela (automático). */
export function youtubeRenderHeight(choice: string): number {
  return RENDER_HEIGHT[youtubeQualityChoice(choice)] ?? 0;
}

/** Item marcado no menu: quem escolheu 480p vê 360p marcado num vídeo que só vai até aí. */
export function youtubeMenuCurrent(choice: string, menu: readonly string[]): string {
  const wanted = youtubeQualityChoice(choice);
  return menu.find((level) => youtubeQualityChoice(level) === wanted) ?? 'default';
}

/**
 * Legendas do vídeo. A automática não vem em `tracklist`: o YouTube só a informa como faixa atual
 * (`track`). Se o idioma também tem legenda escrita, a escrita vale.
 */
export function normalizeCaptionTracks(tracklist: unknown, current?: unknown): CaptionTrackChoice[] {
  const raw = [...(Array.isArray(tracklist) ? tracklist : []), current];
  const seen = new Set<string>();
  const tracks: CaptionTrackChoice[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const languageCode = typeof record.languageCode === 'string' ? record.languageCode.trim() : '';
    if (!languageCode || seen.has(languageCode)) continue;
    seen.add(languageCode);
    if (record.kind === 'asr') {
      tracks.push({ languageCode, label: 'Legenda automática' });
      continue;
    }
    const label = [record.displayName, record.languageName, record.name].find((value) => typeof value === 'string' && value.trim());
    tracks.push({ languageCode, label: typeof label === 'string' ? label.trim() : languageCode });
  }
  return tracks;
}

const isPortuguese = (code: string) => /^pt(-|$)/i.test(code);

/**
 * Sem legenda em português, oferece a tradução automática do YouTube a partir da primeira do vídeo.
 * O código `pt` do YouTube é o português do Brasil.
 */
export function withPortugueseCaption(tracks: CaptionTrackChoice[], translationLanguages: unknown): CaptionTrackChoice[] {
  const source = tracks[0];
  if (!source || tracks.some((track) => isPortuguese(track.languageCode)) || !Array.isArray(translationLanguages)) return tracks;
  if (!translationLanguages.some((item) => item?.languageCode === 'pt')) return tracks;
  return [{ languageCode: 'pt-BR', label: 'Tradução automática', translatedFrom: source.languageCode }, ...tracks];
}

/** Legenda guardada como preferência. Quem escolheu português aceita qualquer português do vídeo. */
export function captionTrackFor(tracks: readonly CaptionTrackChoice[], wanted: string): CaptionTrackChoice | undefined {
  if (!wanted) return undefined;
  return tracks.find((track) => track.languageCode === wanted)
    ?? (isPortuguese(wanted) ? tracks.find((track) => isPortuguese(track.languageCode)) : undefined);
}

/** Valor de `setOption('captions', 'track')`. Vazio desliga a legenda. */
export function captionTrackOption(track: CaptionTrackChoice | undefined): Record<string, unknown> {
  if (!track) return {};
  if (!track.translatedFrom) return { languageCode: track.languageCode };
  return { languageCode: track.translatedFrom, translationLanguage: { languageCode: 'pt', languageName: 'Portuguese' } };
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
