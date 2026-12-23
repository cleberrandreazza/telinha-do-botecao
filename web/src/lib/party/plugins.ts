/**
 * Plugins de fonte da watch party: catálogos de onde a pessoa escolhe o vídeo.
 * Ficam só no computador de quem instalou (não circulam pela sala).
 *
 * Formato próprio, simples e sem torrent: um manifest e um catálogo JSON cujas
 * fontes são links diretos de vídeo (MP4 ou WebM).
 *
 *   manifest: { "schema": 1, "id": "meu-acervo", "name": "Meu acervo", "description": "…",
 *               "catalog": "https://host/catalogo.json?q={query}" }
 *   catálogo: { "items": [ { "id", "title", "year?", "poster?", "description?", "genres?": [],
 *               "runtime?": minutos, "sources": [ { "label", "url", "type": "mp4" | "webm" } ] } ] }
 *
 * Também aceita manifest de addon Stremio (resources, catalogs, config). Ver `stremio/`.
 * Um stream pode trazer infoHash, fileIdx e legendas .vtt. O torrent em si não é baixado aqui.
 */

import { createStremioPartyPlugin } from './stremio/partyPlugin.ts';
import type { TitleShape } from './titleShape.ts';
import type { StremioInstalled, StremioManifest } from './stremio/types.ts';
import { splitAddonManifestUrl } from './stremio/transport.ts';
import { configFromFields, defaultAddonConfig, looksLikeStremioManifest, parseStremioManifest } from './stremio/validate.ts';

export interface PluginSubtitle {
  url: string;
  lang: string;
  label?: string;
  /** Nome do addon que mandou a legenda. */
  origin?: string;
  /** Achada pelo hash do arquivo. */
  matched?: true;
}

export interface PluginSource {
  label: string;
  /** Nome curto do addon, em geral a qualidade na segunda linha (`Torrentio\\n4k HDR`). */
  name?: string;
  url: string;
  type: 'mp4' | 'webm' | 'hls';
  /** BTIH de 40 hex, quando o addon devolve um stream torrent. */
  infoHash?: string;
  fileIdx?: number;
  /** ID do vídeo/episódio Stremio usado para buscar legendas. */
  subtitleVideoId?: string;
  /** Metadados usados por addons de legenda como OpenSubtitles v3. */
  videoHash?: string;
  videoSize?: number;
  filename?: string;
  /** ID de vídeo do YouTube vindo de addons Stremio. */
  ytId?: string;
  subtitles?: PluginSubtitle[];
  /** Idioma original do título, pela ficha. O player começa nesse áudio. */
  originalLang?: string;
}

export interface PluginItem {
  id: string;
  title: string;
  year?: number;
  poster?: string;
  /** Imagem larga da ficha, quando o catálogo já a envia. */
  background?: string;
  logo?: string;
  description?: string;
  genres?: string[];
  runtime?: number;
  /** Ausente quando o plugin só sabe as fontes ao abrir o detalhe (`sources`). */
  sources?: PluginSource[];
  /** Preenchido quando o item veio de um addon Stremio (tipo + id do manifesto). */
  stremio?: { type: string; id: string };
}

export interface PartyCatalogQuery {
  query?: string;
  skip?: number;
  genre?: string;
}

/** Um catálogo listável dentro de um plugin (addon Stremio tem vários). */
export interface PartyCatalog {
  key: string;
  name: string;
  supportsSearch: boolean;
  supportsSkip: boolean;
  genres: string[];
  load(input?: PartyCatalogQuery, fetchFn?: FetchLike): Promise<PluginItem[]>;
}

export interface FetchResult {
  ok: boolean;
  json(): Promise<unknown>;
}
export type FetchLike = (url: string) => Promise<FetchResult>;

export interface PartyPlugin {
  id: string;
  name: string;
  description: string;
  /** Quando existe, a nova sessão mostra uma fileira por catálogo. */
  catalogs?: PartyCatalog[];
  search(query: string, fetchFn?: FetchLike): Promise<PluginItem[]>;
  sources(item: PluginItem, fetchFn?: FetchLike): Promise<PluginSource[]>;
  /** Ficha completa. Série traz os episódios; filme não. */
  title?(item: PluginItem, fetchFn?: FetchLike): Promise<TitleShape | null>;
}

const defaultFetch: FetchLike = (url) => fetch(url);

// ── Validação do formato próprio ─────────────────────────

function cleanString(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '';
}

/** Só http(s), nunca magnet, torrent, javascript: ou file:. */
export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

export interface PluginManifest {
  id: string;
  name: string;
  description: string;
  catalog: string;
}

export function parseManifest(raw: unknown): PluginManifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  if (m.schema !== 1) return null;
  const id = cleanString(m.id, 40);
  const name = cleanString(m.name, 60);
  const catalog = safeHttpUrl(typeof m.catalog === 'string' ? m.catalog.replace('{query}', 'x') : '');
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || !name || !catalog || typeof m.catalog !== 'string') return null;
  return { id, name, description: cleanString(m.description, 200), catalog: m.catalog.trim() };
}

export function parseSources(raw: unknown): PluginSource[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginSource[] = [];
  for (const entry of raw.slice(0, 12)) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const url = safeHttpUrl(e.url);
    if (!url || (e.type !== 'mp4' && e.type !== 'webm')) continue;
    out.push({ label: cleanString(e.label, 80) || e.type.toUpperCase(), url, type: e.type });
  }
  return out;
}

export function parseCatalog(raw: unknown): PluginItem[] {
  const items = raw && typeof raw === 'object' ? (raw as { items?: unknown }).items : null;
  if (!Array.isArray(items)) return [];
  const out: PluginItem[] = [];
  for (const entry of items.slice(0, 200)) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const id = cleanString(e.id, 120);
    const title = cleanString(e.title, 160);
    const sources = parseSources(e.sources);
    if (!id || !title || sources.length === 0) continue;
    const year = Number(e.year);
    const runtime = Number(e.runtime);
    const poster = safeHttpUrl(e.poster);
    const description = cleanString(e.description, 600);
    const genres = Array.isArray(e.genres)
      ? e.genres.map((g) => cleanString(g, 30)).filter(Boolean).slice(0, 6)
      : [];
    out.push({
      id,
      title,
      sources,
      ...(Number.isInteger(year) && year > 1800 ? { year } : {}),
      ...(Number.isFinite(runtime) && runtime > 0 ? { runtime: Math.round(runtime) } : {}),
      ...(poster ? { poster } : {}),
      ...(description ? { description } : {}),
      ...(genres.length ? { genres } : {}),
    });
  }
  return out;
}

export function remoteCatalogUrl(template: string, query: string): string {
  if (template.includes('{query}')) return template.replace('{query}', encodeURIComponent(query));
  const url = new URL(template);
  if (query) url.searchParams.set('q', query);
  return url.toString();
}

export function createRemotePlugin(manifest: PluginManifest): PartyPlugin {
  return {
    id: manifest.id,
    name: manifest.name,
    description: manifest.description,
    async search(query, fetchFn = defaultFetch) {
      const response = await fetchFn(remoteCatalogUrl(manifest.catalog, query.trim()));
      if (!response.ok) throw new Error(`${manifest.name} não respondeu.`);
      return parseCatalog(await response.json());
    },
    async sources(item) {
      return item.sources ?? [];
    },
  };
}

// ── Internet Archive (incluso) ───────────────────────────

const ARCHIVE = 'https://archive.org';

/** Tira aspas e operadores da busca livre para montar uma consulta segura do Archive. */
export function archiveQuery(text: string): string {
  const words = text
    .replace(/["\\()\[\]{}:^~*?!+/&|-]/g, ' ')
    .split(/\s+/)
    .filter((word) => word && !/^(AND|OR|NOT|TO)$/.test(word))
    .slice(0, 8);
  const base = 'collection:feature_films AND mediatype:movies AND (format:"h.264" OR format:MPEG4 OR format:WebM)';
  if (words.length === 0) return base;
  return `${base} AND title:(${words.join(' AND ')})`;
}

export function archiveSearchUrl(text: string, rows = 24): string {
  const params = new URLSearchParams();
  params.set('q', archiveQuery(text));
  for (const field of ['identifier', 'title', 'year', 'description', 'subject', 'runtime']) params.append('fl[]', field);
  params.set('rows', String(rows));
  params.set('output', 'json');
  if (!text.trim()) params.append('sort[]', 'downloads desc');
  return `${ARCHIVE}/advancedsearch.php?${params.toString()}`;
}

interface ArchiveFile {
  name?: string;
  format?: string;
  size?: string;
}

function mb(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

export function archiveDownloadUrl(identifier: string, fileName: string): string {
  return `${ARCHIVE}/download/${encodeURIComponent(identifier)}/${fileName.split('/').map(encodeURIComponent).join('/')}`;
}

/** Fontes que o WebView2 toca: H.264 em MP4 primeiro, depois outros MP4 e WebM. */
export function archiveSources(identifier: string, files: ArchiveFile[]): PluginSource[] {
  const size = (file: ArchiveFile) => Number(file.size) || 0;
  const named = files.filter((file) => typeof file.name === 'string');
  const pick = (test: (file: ArchiveFile) => boolean) => named.filter(test).sort((a, b) => size(b) - size(a))[0];
  const out: PluginSource[] = [];
  const add = (file: ArchiveFile | undefined, label: string, type: 'mp4' | 'webm') => {
    if (!file?.name) return;
    const url = archiveDownloadUrl(identifier, file.name);
    if (out.some((source) => source.url === url)) return;
    out.push({ label: size(file) ? `${label} · ${mb(size(file))}` : label, url, type });
  };
  add(pick((f) => /\.(mp4|m4v)$/i.test(f.name!) && /^h\.264$/i.test(f.format ?? '')), 'MP4 · H.264', 'mp4');
  add(pick((f) => /\.(mp4|m4v)$/i.test(f.name!) && /^mpeg4$/i.test(f.format ?? '')), 'MP4', 'mp4');
  add(pick((f) => /\.webm$/i.test(f.name!)), 'WebM', 'webm');
  return out;
}

function first(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

export const ARCHIVE_PLUGIN: PartyPlugin = {
  id: 'archive-org',
  name: 'Internet Archive',
  description: 'Filmes de domínio público e de acervo livre (coleção feature_films do archive.org).',
  async search(query, fetchFn = defaultFetch) {
    const response = await fetchFn(archiveSearchUrl(query));
    if (!response.ok) throw new Error('O Internet Archive não respondeu.');
    const body = (await response.json()) as { response?: { docs?: Array<Record<string, unknown>> } };
    return (body.response?.docs ?? [])
      .filter((doc) => typeof doc.identifier === 'string')
      .map((doc): PluginItem => {
        const id = doc.identifier as string;
        const rawTitle = first(doc.title);
        const year = Number(first(doc.year));
        const description = cleanString(first(doc.description), 600).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        const genres = Array.isArray(doc.subject) ? (doc.subject as unknown[]).map((g) => cleanString(g, 30)).filter(Boolean).slice(0, 4) : [];
        return {
          id,
          title: typeof rawTitle === 'string' && rawTitle ? rawTitle : id,
          poster: `${ARCHIVE}/services/img/${encodeURIComponent(id)}`,
          ...(Number.isInteger(year) && year > 1800 ? { year } : {}),
          ...(description ? { description } : {}),
          ...(genres.length ? { genres } : {}),
        };
      });
  },
  async sources(item, fetchFn = defaultFetch) {
    const response = await fetchFn(`${ARCHIVE}/metadata/${encodeURIComponent(item.id)}`);
    if (!response.ok) throw new Error('Não consegui ler os dados do filme.');
    const body = (await response.json()) as { files?: ArchiveFile[] };
    const sources = archiveSources(item.id, body.files ?? []);
    if (sources.length === 0) throw new Error('Esse filme não tem um arquivo que toque aqui (MP4 ou WebM).');
    return sources;
  },
};

// ── Plugins instalados neste PC ──────────────────────────

export type InstalledPlugin =
  | { kind: 'builtin'; id: string }
  | { kind: 'remote'; url: string; manifest: PluginManifest }
  | StremioInstalled;

export const INSTALLED_PLUGINS_KEY = 'botecao-party-plugins-v2';
export const PARTY_PLUGINS_CHANGED_EVENT = 'botecao-party-plugins-changed';
export const DEFAULT_INSTALLED: InstalledPlugin[] = [];
export const ARCHIVE_INSTALLED: InstalledPlugin = { kind: 'builtin', id: 'archive-org' };

export function normalizeInstalled(raw: unknown): InstalledPlugin[] {
  if (!Array.isArray(raw)) return [...DEFAULT_INSTALLED];
  const out: InstalledPlugin[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    if (e.kind === 'builtin') continue;
    if (e.kind === 'remote') {
      const url = safeHttpUrl(e.url);
      const manifest = parseManifest({ schema: 1, ...(e.manifest as object) });
      if (url && manifest) out.push({ kind: 'remote', url, manifest });
    }
    if (e.kind === 'stremio') {
      const url = safeHttpUrl(e.url);
      const manifest = parseStremioManifest(e.manifest);
      if (url && manifest) out.push({ kind: 'stremio', manifest, ...stremioSaved(url, manifest, e.config) });
    }
  }
  const unique = out.filter((p, i) => out.findIndex((q) => pluginKey(q) === pluginKey(p)) === i);
  return unique;
}

function configRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') out[key] = item;
  }
  return out;
}

/**
 * A URL instalada pode trazer a config no caminho (base64 ou JSON).
 * Se o valor salvo ainda é o default do manifest, vale o que estava no link.
 */
function stremioSaved(url: string, manifest: StremioManifest, stored: unknown): { url: string; config: Record<string, string> } {
  let located: ReturnType<typeof splitAddonManifestUrl> | null = null;
  try {
    located = splitAddonManifestUrl(url);
  } catch {
    located = null;
  }
  const fromUrl = located?.config ?? {};
  const saved = configRecord(stored);
  const defaults = defaultAddonConfig(manifest.config);
  const merged: Record<string, string> = { ...defaults, ...saved };
  for (const [key, value] of Object.entries(fromUrl)) {
    if (!saved[key] || saved[key] === defaults[key]) merged[key] = value;
  }
  try {
    return { url: located?.manifestUrl ?? url, config: configFromFields(manifest.config, merged) };
  } catch {
    return { url: located?.manifestUrl ?? url, config: { ...defaults, ...saved } };
  }
}

export function pluginKey(plugin: InstalledPlugin): string {
  if (plugin.kind === 'builtin') return `builtin:${plugin.id}`;
  if (plugin.kind === 'stremio') return `stremio:${plugin.manifest.id}`;
  return `remote:${plugin.manifest.id}`;
}

export function pluginTitle(plugin: InstalledPlugin): string {
  if (plugin.kind === 'builtin') return 'Internet Archive';
  return plugin.manifest.name;
}

export function toPlugin(installed: InstalledPlugin): PartyPlugin {
  if (installed.kind === 'builtin') return ARCHIVE_PLUGIN;
  if (installed.kind === 'stremio') return createStremioPartyPlugin(installed);
  return createRemotePlugin(installed.manifest);
}

function stremioInstalled(url: string, manifest: StremioManifest, fromUrl: Record<string, string> | null): StremioInstalled {
  const merged = { ...defaultAddonConfig(manifest.config), ...(fromUrl ?? {}) };
  try {
    return { kind: 'stremio', url, manifest, config: configFromFields(manifest.config, merged) };
  } catch {
    return { kind: 'stremio', url, manifest, config: merged };
  }
}

/** Baixa e valida o manifest (Telinha schema 1 ou addon Stremio). */
export async function fetchManifest(url: string, fetchFn: FetchLike = defaultFetch): Promise<InstalledPlugin> {
  const safe = safeHttpUrl(url);
  if (!safe) throw new Error('Esse endereço não parece válido.');
  const response = await fetchFn(safe);
  if (!response.ok) throw new Error('Não consegui abrir o manifest.');
  const raw = await response.json().catch(() => null);
  const telinha = parseManifest(raw);
  if (telinha) return { kind: 'remote', url: safe, manifest: telinha };
  if (looksLikeStremioManifest(raw)) {
    const manifest = parseStremioManifest(raw);
    if (!manifest) throw new Error('Esse manifest parece um addon Stremio, mas faltam id, versão, nome, resources ou types.');
    const located = splitAddonManifestUrl(safe);
    return stremioInstalled(located.manifestUrl, manifest, located.config);
  }
  throw new Error('Esse manifest não segue o formato do Telinha (schema 1) nem o de um addon Stremio.');
}

/** Atualiza a configuração de um addon Stremio já instalado. */
export function withStremioConfig(plugin: StremioInstalled, values: Record<string, string>): StremioInstalled {
  return { ...plugin, config: configFromFields(plugin.manifest.config, values) };
}

export function loadInstalledPlugins(storage: Pick<Storage, 'getItem'> | null = safeStorage()): InstalledPlugin[] {
  try {
    const raw = storage?.getItem(INSTALLED_PLUGINS_KEY);
    return raw ? normalizeInstalled(JSON.parse(raw)) : [...DEFAULT_INSTALLED];
  } catch {
    return [...DEFAULT_INSTALLED];
  }
}

export function saveInstalledPlugins(list: InstalledPlugin[], storage: Pick<Storage, 'setItem'> | null = safeStorage()) {
  try {
    storage?.setItem(INSTALLED_PLUGINS_KEY, JSON.stringify(normalizeInstalled(list)));
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(PARTY_PLUGINS_CHANGED_EVENT));
  } catch {
    // sem armazenamento: vale só nesta sessão
  }
}

/**
 * Addons que o app traz de fábrica: catálogo e detalhes (Nuvio, em português), fontes
 * (Torrentio) e legendas (OpenSubtitles). Cada um entra uma vez só: fica marcado em
 * `DEFAULT_ADDONS_SEEDED_KEY`, então quem remover não recebe de novo, e quem já tinha
 * o mesmo addon instalado não ganha duplicata.
 */
export const DEFAULT_ADDON_URLS = [
  'https://catalog.nuvio.tv/%7B%22language%22%3A%22pt-BR%22%2C%22region%22%3A%22US%22%7D/manifest.json',
  'https://torrentio.strem.fun/manifest.json',
  'https://opensubtitles-v3.strem.io/manifest.json',
] as const;
export const DEFAULT_ADDONS_SEEDED_KEY = 'botecao-party-default-addons';
/** O Cinemeta entrou de fábrica num build que não chegou a sair; quem o recebeu assim perde ele. */
const RETIRED_DEFAULT_ADDONS = [{ url: 'https://v3-cinemeta.strem.io/manifest.json', id: 'com.linvo.cinemeta' }];

type SeedStorage = Pick<Storage, 'getItem' | 'setItem'>;

function readSeeded(storage: SeedStorage): string[] {
  try {
    const raw = JSON.parse(storage.getItem(DEFAULT_ADDONS_SEEDED_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

/** Instala os addons de fábrica que ainda não passaram por este PC. Sem rede, tenta na próxima abertura. */
export async function seedDefaultAddons(
  fetchFn: FetchLike = defaultFetch,
  storage: SeedStorage | null = safeStorage(),
): Promise<number> {
  if (!storage) return 0;
  const seeded = readSeeded(storage);
  const retired = RETIRED_DEFAULT_ADDONS.filter((item) => seeded.includes(item.url));
  if (retired.length) {
    const ids = new Set(retired.map((item) => item.id));
    const kept = loadInstalledPlugins(storage).filter((plugin) => !(plugin.kind === 'stremio' && ids.has(plugin.manifest.id)));
    saveInstalledPlugins(kept, storage);
    const urls = new Set(retired.map((item) => item.url));
    const remaining = seeded.filter((url) => !urls.has(url));
    seeded.length = 0;
    seeded.push(...remaining);
    try {
      storage.setItem(DEFAULT_ADDONS_SEEDED_KEY, JSON.stringify(seeded));
    } catch {
      // tenta de novo na próxima abertura
    }
  }
  const pending = DEFAULT_ADDON_URLS.filter((url) => !seeded.includes(url));
  if (!pending.length) return 0;
  const fetched = await Promise.all(pending.map(async (url) => {
    try {
      return { url, plugin: await fetchManifest(url, fetchFn) };
    } catch {
      return { url, plugin: null };
    }
  }));
  // Lê de novo depois da rede: a pessoa pode ter mexido nos addons enquanto baixava.
  const installed = loadInstalledPlugins(storage);
  const keys = new Set(installed.map(pluginKey));
  let added = 0;
  for (const { url, plugin } of fetched) {
    if (!plugin) continue;
    seeded.push(url);
    if (keys.has(pluginKey(plugin))) continue;
    keys.add(pluginKey(plugin));
    installed.push(plugin);
    added += 1;
  }
  if (added) saveInstalledPlugins(installed, storage);
  try {
    storage.setItem(DEFAULT_ADDONS_SEEDED_KEY, JSON.stringify(seeded));
  } catch {
    // sem armazenamento: tenta de novo na próxima abertura
  }
  return added;
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
