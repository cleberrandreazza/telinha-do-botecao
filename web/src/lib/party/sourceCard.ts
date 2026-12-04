import type { PluginSource } from './plugins.ts';

export interface SourceCardView {
  provider: string;
  quality: string;
  lines: string[];
  peers?: string;
  size?: string;
  tag?: string;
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

/** Separa qualidade, nome do arquivo e a linha de seeds/tamanho. */
export function sourceCard(source: PluginSource, provider: string): SourceCardView {
  const quality = qualityFromName(source.name ?? '', provider);
  const release: string[] = [];
  const stats: string[] = [];
  for (const line of splitLines(source.label)) {
    if (same(line, provider) || (quality && same(line, quality))) continue;
    if (isStatLine(line)) stats.push(line);
    else release.push(line);
  }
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
  };
}
