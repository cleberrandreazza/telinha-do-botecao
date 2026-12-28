/**
 * Listas do palco de lives (sem React). Quem entra nelas: quem está transmitindo, não é a pessoa
 * que vê e pode ser assistido daqui (live só do canal fica de fora para quem está em outro canal).
 */

export interface StagePeerLike {
  id: string;
  isSharing: boolean;
}

/** Lives que a pessoa pode abrir agora, na ordem recebida. Inclui as que já estão no palco ou no mini. */
export function liveCandidates<T extends StagePeerLike>(
  peers: readonly T[],
  myPeerId: string,
  canWatch: (peer: T) => boolean,
): T[] {
  return peers.filter((peer) => peer.isSharing && peer.id !== myPeerId && canWatch(peer));
}

/** As candidatas que ainda não estão no palco: o que o menu flutuante oferece. */
export function outsideStage<T extends StagePeerLike>(candidates: readonly T[], watchedIds: readonly string[]): T[] {
  return candidates.filter((peer) => !watchedIds.includes(peer.id));
}
