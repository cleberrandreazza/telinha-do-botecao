/** Em destaque fica a live com mais gente assistindo; as outras vão abaixo, sem repetir a do destaque. */
export function splitLiveLobby<T extends { viewerCount: number; peer: { id: string; nickname: string } }>(
  lives: T[],
): { featured: T | null; rest: T[] } {
  if (lives.length === 0) return { featured: null, rest: [] };
  const sorted = [...lives].sort((a, b) =>
    b.viewerCount - a.viewerCount || a.peer.nickname.localeCompare(b.peer.nickname) || a.peer.id.localeCompare(b.peer.id));
  const [featured, ...rest] = sorted;
  return { featured: featured ?? null, rest };
}
