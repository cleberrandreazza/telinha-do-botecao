import type { PeerInfo } from './types';

/** Live marcada para o canal só abre para quem está nesse mesmo canal. */
export function viewerCanWatchStream(
  sharer: Pick<PeerInfo, 'streamAudience' | 'voiceChannelId'>,
  viewerChannelId: string | null | undefined,
): boolean {
  if (sharer.streamAudience !== 'channel') return true;
  const channel = sharer.voiceChannelId || null;
  return Boolean(channel) && channel === (viewerChannelId || null);
}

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