/**
 * OpenSubtitles e o Stremio devolvem códigos (`pt`, `pob`, `fre`), não o nome
 * da língua. A lista do player usa o nome e não fica só com o primeiro código.
 */

export interface SubtitleTrack {
  url: string;
  lang: string;
  label?: string;
}

const PER_LANGUAGE = 6;
const MAX_SUBTITLES = 80;

const NAMES: Record<string, string> = {
  pob: 'Português (Brasil)',
  pt: 'Português (Portugal)',
  en: 'Inglês',
  es: 'Espanhol',
  fr: 'Francês',
  de: 'Alemão',
  it: 'Italiano',
  nl: 'Holandês',
  pl: 'Polonês',
  ru: 'Russo',
  he: 'Hebraico',
  hr: 'Croata',
  hu: 'Húngaro',
  mk: 'Macedônio',
  ro: 'Romeno',
  sl: 'Esloveno',
  ar: 'Árabe',
  zh: 'Chinês',
  ja: 'Japonês',
  ko: 'Coreano',
  tr: 'Turco',
  sv: 'Sueco',
  da: 'Dinamarquês',
  fi: 'Finlandês',
  no: 'Norueguês',
  el: 'Grego',
  cs: 'Tcheco',
  bg: 'Búlgaro',
  uk: 'Ucraniano',
  id: 'Indonésio',
  hi: 'Hindi',
  th: 'Tailandês',
  vi: 'Vietnamita',
  ca: 'Catalão',
  sr: 'Sérvio',
  sk: 'Eslovaco',
  et: 'Estoniano',
  lv: 'Letão',
  lt: 'Lituano',
  fa: 'Persa',
};

/** Agrupa `pt-BR`/`pob` e `pt-PT`/`por` no mesmo idioma. */
export function subtitleLanguageKey(lang: string): string {
  const code = lang.trim().toLowerCase().replace(/_/g, '-');
  if (code === 'pt-br' || code === 'pob' || code === 'pb') return 'pob';
  if (code === 'pt' || code === 'pt-pt' || code === 'por') return 'pt';
  if (code === 'en' || code === 'eng') return 'en';
  if (code === 'es' || code === 'spa') return 'es';
  if (code === 'fr' || code === 'fre' || code === 'fra') return 'fr';
  if (code === 'de' || code === 'ger' || code === 'deu') return 'de';
  if (code === 'it' || code === 'ita') return 'it';
  if (code === 'nl' || code === 'dut' || code === 'nld') return 'nl';
  if (code === 'pl' || code === 'pol') return 'pl';
  if (code === 'ru' || code === 'rus') return 'ru';
  if (code === 'he' || code === 'heb') return 'he';
  if (code === 'hr' || code === 'hrv' || code === 'scr') return 'hr';
  if (code === 'hu' || code === 'hun') return 'hu';
  if (code === 'mk' || code === 'mac' || code === 'mkd') return 'mk';
  if (code === 'ro' || code === 'rum' || code === 'ron') return 'ro';
  if (code === 'sl' || code === 'slv') return 'sl';
  if (code === 'ar' || code === 'ara') return 'ar';
  if (code === 'zh' || code === 'chi' || code === 'zho') return 'zh';
  if (code === 'ja' || code === 'jpn') return 'ja';
  if (code === 'ko' || code === 'kor') return 'ko';
  if (code === 'tr' || code === 'tur') return 'tr';
  if (code === 'sv' || code === 'swe') return 'sv';
  if (code === 'da' || code === 'dan') return 'da';
  if (code === 'fi' || code === 'fin') return 'fi';
  if (code === 'no' || code === 'nor') return 'no';
  if (code === 'el' || code === 'gre' || code === 'ell') return 'el';
  if (code === 'cs' || code === 'cze' || code === 'ces') return 'cs';
  if (code === 'bg' || code === 'bul') return 'bg';
  if (code === 'uk' || code === 'ukr') return 'uk';
  if (code === 'id' || code === 'ind') return 'id';
  if (code === 'hi' || code === 'hin') return 'hi';
  if (code === 'th' || code === 'tha') return 'th';
  if (code === 'vi' || code === 'vie') return 'vi';
  if (code === 'ca' || code === 'cat') return 'ca';
  if (code === 'sr' || code === 'srp') return 'sr';
  if (code === 'sk' || code === 'slo' || code === 'slk') return 'sk';
  if (code === 'et' || code === 'est') return 'et';
  if (code === 'lv' || code === 'lav') return 'lv';
  if (code === 'lt' || code === 'lit') return 'lt';
  if (code === 'fa' || code === 'per' || code === 'fas') return 'fa';
  return code;
}

export function subtitleLanguageName(lang: string): string {
  const key = subtitleLanguageKey(lang);
  if (!key || key === 'und') return 'Legenda';
  return NAMES[key] ?? lang.trim();
}

function displayName(lang: string, label?: string): string {
  // Nome que já passou por aqui traz o " · 2" da numeração: tira antes de numerar de novo,
  // senão vira "Português (Brasil) · 2 · 2".
  const given = (label ?? '').replace(/(?:\s·\s\d+)+$/u, '').trim();
  const code = lang.trim();
  if (given && given.toLowerCase() !== code.toLowerCase() && given.length > 3) return given.slice(0, 40);
  return subtitleLanguageName(code);
}

/**
 * Guarda várias línguas. O corte antigo ficava nos primeiros `pt`/`pob` e
 * escondia o resto do addon.
 */
export function presentSubtitles<T extends SubtitleTrack>(items: T[]): Array<T & { label: string }> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    if (!item.url) continue;
    const key = subtitleLanguageKey(item.lang || 'und');
    const group = groups.get(key) ?? [];
    if (group.length < PER_LANGUAGE) group.push(item);
    groups.set(key, group);
  }
  const preferred = ['pob', 'pt', 'en'];
  const keys = [...groups.keys()].sort((a, b) => {
    const ai = preferred.indexOf(a);
    const bi = preferred.indexOf(b);
    if (ai !== -1 || bi !== -1) return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
    return subtitleLanguageName(a).localeCompare(subtitleLanguageName(b), 'pt');
  });
  const balanced: T[] = [];
  for (let slot = 0; slot < PER_LANGUAGE && balanced.length < MAX_SUBTITLES; slot += 1) {
    for (const key of keys) {
      const item = groups.get(key)?.[slot];
      if (!item) continue;
      balanced.push(item);
      if (balanced.length >= MAX_SUBTITLES) break;
    }
  }
  const seen = new Map<string, number>();
  return balanced.map((item) => {
    const name = displayName(item.lang, item.label);
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    const label = (count === 1 ? name : `${name} · ${count}`).slice(0, 40);
    return { ...item, label };
  });
}

/**
 * Das legendas baixadas (OpenSubtitles e outros addons), só pt-BR e inglês entram no menu.
 * As do próprio arquivo passam todas.
 */
export function listedSubtitles<T extends SubtitleTrack & { embedded?: string }>(items: readonly T[]): T[] {
  return items.flatMap((item) => {
    if (item.embedded !== undefined || subtitleLanguageKey(item.lang) === 'en') return [item];
    // Marcada só `pt`, mas com "Brasil" no nome: fica junto das pt-BR.
    return isBrazilianPortuguese(item.lang, item.label) ? [{ ...item, lang: 'pob' }] : [];
  });
}

export interface SubtitleGroup<T> {
  key: string;
  name: string;
  tracks: Array<{ index: number; track: T & { label: string } }>;
}

/** Agrupa a lista já apresentada. `index` continua o da lista plana do player. */
export function groupPresentedSubtitles<T extends SubtitleTrack>(items: Array<T & { label: string }>): SubtitleGroup<T>[] {
  const groups: SubtitleGroup<T>[] = [];
  items.forEach((track, index) => {
    const key = subtitleLanguageKey(track.lang || 'und');
    let group = groups.find((item) => item.key === key);
    if (!group) {
      group = { key, name: subtitleLanguageName(track.lang), tracks: [] };
      groups.push(group);
    }
    group.tracks.push({ index, track });
  });
  return groups;
}

/**
 * O que o cartão da opção mostra: de onde a legenda vem, em vez de repetir o idioma.
 * Faixa do arquivo → "No arquivo do vídeo" + detalhe; baixada → "Baixada · <addon>";
 * YouTube e Vimeo → o nome que o site dá à legenda;
 * traduzida neste PC → "Tradução automática" + de onde veio o inglês.
 */
export function subtitleOptionText(track: { origin?: string; embedded?: string; siteLabel?: string; translated?: string }): { title: string; detail: string } {
  if (track.siteLabel) return { title: track.siteLabel, detail: '' };
  if (track.translated !== undefined) return { title: 'Tradução automática', detail: track.translated };
  if (track.embedded !== undefined) return { title: 'No arquivo do vídeo', detail: track.embedded };
  const origin = track.origin?.trim();
  return { title: origin ? `Baixada · ${origin}` : 'Baixada', detail: '' };
}

/** Aviso curto quando a legenda escolhida não carregou. O vídeo continua. */
export function subtitleFailureNotice(track: { label?: string; lang?: string } | undefined): string {
  const name = track?.label?.trim() || (track?.lang ? subtitleLanguageName(track.lang) : '');
  return name
    ? `Não consegui carregar a legenda ${name}. Escolha outra da lista.`
    : 'Não consegui carregar essa legenda. Escolha outra da lista.';
}

/**
 * Português do Brasil: pelo código (`pob`, `pt-BR`, `pb`) ou, numa faixa marcada só `pt`/`por`,
 * pelo nome ("Brasil", "Brazilian", "PT-BR"). `pt` sozinho pode ser de Portugal: não conta.
 */
export function isBrazilianPortuguese(lang: string, label?: string): boolean {
  const key = subtitleLanguageKey(lang || '');
  if (key === 'pob') return true;
  return key === 'pt' && /bra[sz]il|pt[-_ ]?br\b/i.test(label ?? '');
}

/**
 * Legenda que entra sozinha: a 1ª pt-BR da lista (as embutidas vêm antes das baixadas).
 * Sem pt-BR, nenhuma (-1): não cai para inglês nem outra língua.
 */
export function preferredSubtitleIndex(options: ReadonlyArray<{ lang: string; label?: string }>): number {
  return options.findIndex((option) => isBrazilianPortuguese(option.lang, option.label));
}
