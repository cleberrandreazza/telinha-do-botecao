/**
 * Plugins de fonte da watch party: catálogos de onde a sala escolhe o vídeo.
 * O código de cada plugin vem no app; só o id circula pela sala. Cada pessoa
 * guarda no próprio PC quais plugins tem ativos.
 */

export interface PluginItem {
  id: string;
  title: string;
  year?: number;
}

export interface ResolvedSource {
  url: string;
  title: string;
}

type FetchLike = (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

export interface PartyPlugin {
  id: string;
  name: string;
  description: string;
  search(query: string, fetchFn?: FetchLike): Promise<PluginItem[]>;
  resolve(item: PluginItem, fetchFn?: FetchLike): Promise<ResolvedSource>;
}

const ARCHIVE = 'https://archive.org';
const defaultFetch: FetchLike = (url) => fetch(url);

/** Tira aspas e operadores da busca livre para montar uma consulta segura do Archive. */
export function archiveQuery(text: string): string {
  const words = text
    .replace(/["\\()\[\]{}:^~*?!+/&|-]/g, ' ')
    .split(/\s+/)
    .filter((word) => word && !/^(AND|OR|NOT|TO)$/.test(word))
    .slice(0, 8);
  const base = 'collection:feature_films AND mediatype:movies';
  if (words.length === 0) return base;
  return `${base} AND title:(${words.join(' AND ')})`;
}

export function archiveSearchUrl(text: string, rows = 24): string {
  const params = new URLSearchParams();
  params.set('q', archiveQuery(text));
  for (const field of ['identifier', 'title', 'year']) params.append('fl[]', field);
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

/** Escolhe o arquivo que o WebView2 toca: H.264 em MP4 primeiro, depois WebM. */
export function pickArchiveFile(files: ArchiveFile[]): ArchiveFile | null {
  const size = (file: ArchiveFile) => Number(file.size) || 0;
  const largest = (list: ArchiveFile[]) => list.sort((a, b) => size(b) - size(a))[0] ?? null;
  const named = files.filter((file) => typeof file.name === 'string');
  const mp4 = named.filter((file) => /\.(mp4|m4v)$/i.test(file.name!) && /^(h\.264|mpeg4)$/i.test(file.format ?? ''));
  const h264 = mp4.filter((file) => /^h\.264$/i.test(file.format ?? ''));
  return largest(h264) ?? largest(mp4) ?? largest(named.filter((file) => /\.webm$/i.test(file.name!))) ?? null;
}

export function archiveDownloadUrl(identifier: string, fileName: string): string {
  return `${ARCHIVE}/download/${encodeURIComponent(identifier)}/${fileName.split('/').map(encodeURIComponent).join('/')}`;
}

export const ARCHIVE_PLUGIN: PartyPlugin = {
  id: 'archive-org',
  name: 'Internet Archive',
  description: 'Filmes de domínio público e de acervo livre (coleção feature_films do archive.org).',
  async search(query, fetchFn = defaultFetch) {
    const response = await fetchFn(archiveSearchUrl(query));
    if (!response.ok) throw new Error('O Internet Archive não respondeu.');
    const body = (await response.json()) as { response?: { docs?: Array<Record<string, unknown>> } };
    const docs = body.response?.docs ?? [];
    return docs
      .filter((doc) => typeof doc.identifier === 'string')
      .map((doc) => {
        const rawTitle = Array.isArray(doc.title) ? doc.title[0] : doc.title;
        const year = Number(Array.isArray(doc.year) ? doc.year[0] : doc.year);
        return {
          id: doc.identifier as string,
          title: typeof rawTitle === 'string' && rawTitle ? rawTitle : (doc.identifier as string),
          ...(Number.isInteger(year) && year > 1800 ? { year } : {}),
        };
      });
  },
  async resolve(item, fetchFn = defaultFetch) {
    const response = await fetchFn(`${ARCHIVE}/metadata/${encodeURIComponent(item.id)}`);
    if (!response.ok) throw new Error('Não consegui ler os dados do filme.');
    const body = (await response.json()) as { files?: ArchiveFile[] };
    const file = pickArchiveFile(body.files ?? []);
    if (!file?.name) throw new Error('Esse filme não tem um arquivo que toque aqui (MP4 ou WebM).');
    return { url: archiveDownloadUrl(item.id, file.name), title: item.year ? `${item.title} (${item.year})` : item.title };
  },
};

export const PARTY_PLUGINS: readonly PartyPlugin[] = [ARCHIVE_PLUGIN];

export function findPlugin(id: string): PartyPlugin | null {
  return PARTY_PLUGINS.find((plugin) => plugin.id === id) ?? null;
}

// ── Plugins ativos neste PC ──────────────────────────────

export const INSTALLED_PLUGINS_KEY = 'botecao-party-plugins';

export function normalizeInstalled(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((id): id is string => typeof id === 'string' && findPlugin(id) !== null))];
}

export function loadInstalledPlugins(storage: Pick<Storage, 'getItem'> | null = safeStorage()): string[] {
  try {
    const raw = storage?.getItem(INSTALLED_PLUGINS_KEY);
    return raw ? normalizeInstalled(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export function saveInstalledPlugins(ids: string[], storage: Pick<Storage, 'setItem'> | null = safeStorage()) {
  try {
    storage?.setItem(INSTALLED_PLUGINS_KEY, JSON.stringify(normalizeInstalled(ids)));
  } catch {
    // sem armazenamento: vale só nesta sessão
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
