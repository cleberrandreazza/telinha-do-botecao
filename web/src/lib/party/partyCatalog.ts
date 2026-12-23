import type { PartyPlugin, PluginItem, PluginSource } from './plugins.ts';
import { episodeHeading, type SeriesEpisode, type TitleShape } from './titleShape.ts';

/** Ficha que esta pessoa abriu. Não circula pela sala: episódios e fontes ficam no addon local. */
export interface PartyCatalogContext {
  plugin: PartyPlugin;
  item: PluginItem;
  shape: TitleShape | null;
  episodeId: string | null;
}

const contexts = new Map<string, PartyCatalogContext>();
let staged: PartyCatalogContext | null = null;

export function stagePartyCatalog(context: PartyCatalogContext): void {
  staged = context;
}

export function bindPartyCatalog(partyId: string): void {
  if (!staged) return;
  contexts.set(partyId, staged);
  staged = null;
}

export function partyCatalog(partyId: string): PartyCatalogContext | null {
  return contexts.get(partyId) ?? null;
}

/** Fontes enfileiradas a partir de uma ficha, por sessão e identidade da fonte. */
const queued = new Map<string, PartyCatalogContext>();
/** Último item da fila visto em cada sessão (`null`: o vídeo não veio da fila). */
const lastQueueItem = new Map<string, string | null>();

interface SourceIdentity {
  kind?: string;
  infoHash?: string;
  fileIdx?: number;
  url?: string;
  videoId?: string;
  ytId?: string;
}

/**
 * A mesma fonte antes da fila (fonte do addon) e depois (fonte que o servidor
 * devolve): torrent + arquivo, vídeo do YouTube/Vimeo ou URL.
 */
export function partySourceKey(source: SourceIdentity): string {
  const hash = (source.infoHash ?? '').toLowerCase();
  if (/^[0-9a-f]{40}$/.test(hash)) return `bt:${hash}:${Number.isInteger(source.fileIdx) ? source.fileIdx : 0}`;
  const video = source.videoId || source.ytId;
  if (video) return `${source.kind === 'vimeo' ? 'vimeo' : 'yt'}:${video}`;
  if (!source.url) return '';
  try {
    return `url:${new URL(source.url).toString()}`;
  } catch {
    return '';
  }
}

/** A fonte com o idioma original da ficha, para todos começarem no áudio original. */
export function withOriginalLang(source: PluginSource, shape: TitleShape | null | undefined): PluginSource {
  return shape?.language ? { ...source, originalLang: shape.language } : source;
}

/** Guarda a ficha de quem pôs a fonte na fila, para ela voltar quando o item tocar. */
export function rememberQueuedCatalog(partyId: string, source: SourceIdentity, context: PartyCatalogContext): void {
  const key = partySourceKey(source);
  if (key) queued.set(`${partyId}|${key}`, context);
}

/**
 * Chamar a cada estado da sessão. Quando um item da fila entra, a ficha passa a
 * ser a dele; sem ficha conhecida, a do filme anterior sai (episódios e fontes
 * do título errado). Troca de fonte fora da fila mantém a ficha.
 */
export function syncPartyCatalog(partyId: string, queueItemId: string | null | undefined, source: SourceIdentity): void {
  const current = queueItemId ?? null;
  const seen = lastQueueItem.has(partyId);
  const previous = lastQueueItem.get(partyId) ?? null;
  lastQueueItem.set(partyId, current);
  if (!current || (seen && previous === current)) return;
  const key = `${partyId}|${partySourceKey(source)}`;
  const context = queued.get(key);
  if (context) {
    contexts.set(partyId, context);
    queued.delete(key);
  } else if (seen) {
    contexts.delete(partyId);
  }
}

export function setPartyEpisode(partyId: string, episodeId: string): void {
  const current = contexts.get(partyId);
  if (!current) return;
  contexts.set(partyId, { ...current, episodeId });
}

/** Item do episódio, com o id que os addons de stream esperam. */
export function episodeItem(item: PluginItem, episode: SeriesEpisode): PluginItem {
  if (!item.stremio) return item;
  return {
    ...item,
    title: `${item.title} — ${episodeHeading(episode)}`,
    description: episode.overview || item.description,
    stremio: { ...item.stremio, id: episode.id },
  };
}
