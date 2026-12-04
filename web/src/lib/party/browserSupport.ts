import type { PartySource } from './partyTypes';

/** Aviso mostrado no navegador quando a sessão só toca no app desktop. */
export const DESKTOP_ONLY_PARTY_MESSAGE = 'Esta sessão usa torrent e só abre no app desktop.';

/**
 * Sessão que o navegador não consegue tocar: fonte torrent sem link direto. Só o app desktop
 * tem o motor BitTorrent; no navegador a pessoa entraria e daria erro, então o acesso é bloqueado.
 */
export function partyDesktopOnly(source: PartySource): boolean {
  return source.kind === 'stream' && !source.url && /^[0-9a-f]{40}$/i.test(source.infoHash ?? '');
}

/** true quando esta sessão está fechada para quem usa o navegador. */
export function partyBlockedHere(source: PartySource, desktop: boolean): boolean {
  return !desktop && partyDesktopOnly(source);
}

/** Mesma regra para uma fonte de addon antes de virar sessão (escolha de fonte). */
export function pluginSourceDesktopOnly(source: { url?: string; infoHash?: string; ytId?: string }): boolean {
  return !source.url && !source.ytId && /^[0-9a-f]{40}$/i.test(source.infoHash ?? '');
}
