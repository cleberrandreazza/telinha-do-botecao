/**
 * Sincronização /telinha → app. Funções puras: quem recebe o chamado e com que frequência.
 * Só recebe quem ligou o opt-in no app (inscrição `discord-sync` com a sessão Discord).
 */

export const SYNC_COOLDOWN_MS = 30_000;

/**
 * @param {{ room: { code: string, password?: string|null, discordPrivate?: boolean },
 *           memberIds: Iterable<string>,
 *           subscribers: Array<{ id: string, discordUserId: string, isDesktop: boolean, roomCode: string|null }> }} input
 * @returns {string[]} ids dos peers que devem receber o chamado
 */
export function syncTargets({ room, memberIds, subscribers }) {
  if (!room || room.password || room.discordPrivate) return [];
  const members = new Set(memberIds);
  const byUser = new Map();
  for (const sub of subscribers) {
    if (!members.has(sub.discordUserId) || sub.roomCode === room.code) continue;
    const list = byUser.get(sub.discordUserId) || [];
    list.push(sub);
    byUser.set(sub.discordUserId, list);
  }
  const targets = [];
  for (const list of byUser.values()) {
    // Desktop e web da mesma pessoa abertos juntos: só o desktop recebe.
    const desktop = list.filter((sub) => sub.isDesktop);
    for (const sub of desktop.length ? desktop : list) targets.push(sub.id);
  }
  return targets;
}

/** Evita que /telinha repetido puxe as mesmas pessoas várias vezes seguidas. */
export function allowSyncPush(lastPushByChannel, channelId, now = Date.now(), cooldownMs = SYNC_COOLDOWN_MS) {
  const last = lastPushByChannel.get(channelId);
  if (last !== undefined && now - last < cooldownMs) return false;
  lastPushByChannel.set(channelId, now);
  return true;
}
