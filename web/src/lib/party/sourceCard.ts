import type { PluginSource } from './plugins.ts';

export const SOURCE_RESOLUTIONS = ['8K', '4K', '1440p', '1080p', '720p', '480p', '360p'] as const;
export type SourceResolution = (typeof SOURCE_RESOLUTIONS)[number];

const RESOLUTION_RULES: Array<{ id: SourceResolution; pattern: RegExp }> = [
  { id: '8K', pattern: /\b(?:4320p|8k)\b/i },
  { id: '4K', pattern: /\b(?:2160p|4k)\b/i },
  { id: '1440p', pattern: /\b1440p\b/i },
  { id: '1080p', pattern: /\b1080p\b/i },
  { id: '720p', pattern: /\b720p\b/i },
  { id: '480p', pattern: /\b(?:480p|576p)\b/i },
  { id: '360p', pattern: /\b360p\b/i },
];

/** Resolução do anúncio, da mais alta para a mais baixa. Sem número, fica de fora do filtro. */
export function sourceResolution(text: string): SourceResolution | null {
  for (const rule of RESOLUTION_RULES) {
    if (rule.pattern.test(text)) return rule.id;
  }
  return null;
}

export interface SourceCardView {
  provider: string;
  quality: string;
  lines: string[];
  peers?: string;
  size?: string;
  tag?: string;
  /** Idiomas do áudio, como `['Multi', 'EN', 'IT']`. */
  languages?: string[];
}

function splitLines(value: string): string[] {
  return value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function same(a: string, b: string): boolean {
  return a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;
}

/** Tira o nome do addon do começo da linha e devolve a qualidade. */
function qualityFromName(name: string, provider: string): string {
  const parts: string[] = [];
  for (const line of splitLines(name)) {
    if (same(line, provider)) continue;
    const lower = line.toLocaleLowerCase();
    const prefix = provider.toLocaleLowerCase();
    if (lower.startsWith(prefix)) {
      const rest = line.slice(provider.length).replace(/^[\s|:–-]+/, '').trim();
      if (rest) parts.push(rest);
      continue;
    }
    parts.push(line);
  }
  return parts.join(' | ');
}

function isStatLine(line: string): boolean {
  return /[👤💾📁⚙️]/.test(line);
}

function qualityFromRelease(release: string): string {
  const match = /\b(2160p|1080p|720p|480p|4k)\b/i.exec(release);
  if (!match) return '';
  const resolution = /2160p|4k/i.test(match[1]) ? '4K' : match[1].toLowerCase();
  const tags = ['DV', 'HDR10+', 'HDR10', 'HDR'].filter((tag) => new RegExp(`\\b${tag.replace('+', '\\+')}\\b`, 'i').test(release));
  return [resolution, ...tags].join(' ');
}

function kindLabel(source: PluginSource): string {
  if (source.ytId) return 'YouTube';
  if (source.infoHash) return 'Torrent';
  if (source.type === 'hls') return 'HLS';
  return source.type.toUpperCase();
}

function fileTag(source: PluginSource): string {
  const match = /\.(mkv|mp4|webm|avi|m4v)\b/i.exec(`${source.filename ?? ''} ${source.url}`);
  return match ? match[1].toUpperCase() : '';
}

function formatBytes(value: number | undefined): string {
  if (!value || value <= 0) return '';
  const gb = value / (1024 ** 3);
  if (gb >= 1) return `${gb >= 10 ? gb.toFixed(1) : gb.toFixed(2)} GB`;
  return `${Math.max(1, Math.round(value / (1024 ** 2)))} MB`;
}

function parseStats(text: string): { peers?: string; size?: string; tag?: string } {
  const peers = /👤\s*([\d.]+)/.exec(text)?.[1];
  const size = /💾\s*([\d.]+\s*(?:GB|MB|TB))/i.exec(text)?.[1]?.replace(/\s+/g, ' ');
  const file = /📁\s*([A-Za-z0-9.+-]+)/.exec(text)?.[1];
  const tracker = /⚙️\s*(\S+)/.exec(text)?.[1];
  const tag = file ? file.toUpperCase() : tracker;
  return {
    ...(peers ? { peers } : {}),
    ...(size ? { size } : {}),
    ...(tag ? { tag } : {}),
  };
}

/** Quantidade de seeders anunciada na fonte. Sem número, fica no fim da lista. */
export function sourceSeeders(source: PluginSource): number {
  const match = /👤\s*([\d.]+)/.exec(`${source.name ?? ''}\n${source.label}`);
  const value = match ? Number(match[1]) : 0;
  return Number.isFinite(value) ? value : 0;
}

const FLAG = /[\u{1F1E6}-\u{1F1FF}]{2}/gu;
const HAS_FLAG = /[\u{1F1E6}-\u{1F1FF}]{2}/u;
/** País da bandeira → idioma mais provável. O resto fica com o código do país. */
const FLAG_LANGUAGE: Record<string, string> = {
  GB: 'EN', US: 'EN', BR: 'PT', PT: 'PT', ES: 'ES', MX: 'ES', AR: 'ES', FR: 'FR', IT: 'IT', DE: 'DE',
  RU: 'RU', UA: 'UK', JP: 'JA', KR: 'KO', CN: 'ZH', TW: 'ZH', IN: 'HI', NL: 'NL', PL: 'PL', TR: 'TR',
  SE: 'SV', DK: 'DA', NO: 'NO', FI: 'FI', GR: 'EL', CZ: 'CS', HU: 'HU', RO: 'RO', IL: 'HE', SA: 'AR',
};

function flagCode(flag: string): string {
  const country = [...flag].map((char) => String.fromCharCode((char.codePointAt(0) ?? 0) - 0x1F1E6 + 65)).join('');
  return FLAG_LANGUAGE[country] ?? country;
}

function isLanguageLine(line: string): boolean {
  return /^\s*(?:🌐|🗣)/u.test(line) || (HAS_FLAG.test(line) && line.replace(FLAG, '').replace(/multi(?:\s*audio)?|dual(?:\s*audio)?|[\s/|,+-]/giu, '') === '');
}

/** `Multi Audio / 🇬🇧 / 🇮🇹` vira `['Multi', 'EN', 'IT']`; `🌐 English + Russian` vira `['English', 'Russian']`. */
function languagesFrom(lines: string[]): string[] {
  const found: string[] = [];
  const add = (value: string) => {
    const clean = value.trim();
    if (clean && !found.includes(clean)) found.push(clean);
  };
  for (const line of lines) {
    if (/^\s*(?:🌐|🗣)/u.test(line)) {
      line.replace(/^\s*(?:🌐|🗣)\uFE0F?\s*/u, '').split(/\s*[+/|,]\s*/).forEach(add);
      continue;
    }
    if (/\bmulti\b/i.test(line)) add('Multi');
    else if (/\bdual\b/i.test(line)) add('Dual');
    for (const flag of line.match(FLAG) ?? []) add(flagCode(flag));
  }
  return found;
}

/** Separa qualidade, nome do arquivo e a linha de seeds/tamanho. */
export function sourceCard(source: PluginSource, provider: string): SourceCardView {
  const quality = qualityFromName(source.name ?? '', provider);
  const release: string[] = [];
  const stats: string[] = [];
  const spoken: string[] = [];
  for (const line of splitLines(source.label)) {
    if (same(line, provider) || (quality && same(line, quality))) continue;
    if (isLanguageLine(line)) spoken.push(line);
    else if (isStatLine(line)) {
      stats.push(line);
      if (HAS_FLAG.test(line)) spoken.push(line.replace(/^[^\u{1F1E6}-\u{1F1FF}]*/u, ''));
    } else release.push(line);
  }
  const languages = languagesFrom(spoken);
  const parsed = parseStats(stats.join(' '));
  const size = parsed.size || formatBytes(source.videoSize);
  const tag = parsed.tag || fileTag(source);
  const resolved = quality || qualityFromRelease(release.join(' ')) || kindLabel(source);
  return {
    provider: provider || 'Fonte',
    quality: resolved,
    lines: release.filter((line) => !same(line, resolved)).slice(0, 2),
    ...(parsed.peers ? { peers: parsed.peers } : {}),
    ...(size ? { size } : {}),
    ...(tag ? { tag } : {}),
    ...(languages.length ? { languages } : {}),
  };
}
