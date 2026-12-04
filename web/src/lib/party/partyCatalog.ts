import type { PartyPlugin, PluginItem } from './plugins';
import { episodeHeading, type SeriesEpisode, type TitleShape } from './titleShape';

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
