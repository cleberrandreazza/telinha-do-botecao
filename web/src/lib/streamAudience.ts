import type { PeerInfo } from './types';

/** Quem está assistindo a live de `sharerId` (mock + você neste cliente). */
export function collectStreamViewers(
  peers: PeerInfo[],
  sharerId: string,
  myPeerId: string,
  myWatchedSharerIds: string[],
): PeerInfo[] {
  const ids = new Set<string>();
  for (const peer of peers) {
    if (peer.id === sharerId) continue;
    if (peer.watchingSharerId === sharerId) ids.add(peer.id);
  }
  if (myWatchedSharerIds.includes(sharerId)) ids.add(myPeerId);

  return peers
    .filter((peer) => ids.has(peer.id))
    .sort((a, b) => a.nickname.localeCompare(b.nickname, 'pt-BR', { sensitivity: 'base' }));
}