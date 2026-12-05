// Expulsão da sala e da sessão (watch party). Só o dono expulsa; com tempo, a pessoa fica
// bloqueada pelo clientId (o mesmo navegador/app), que sobrevive a F5 e reconexão.

/** Prazos oferecidos. 0 = só expulsa (pode voltar na hora). */
export const KICK_MINUTES = [0, 5, 30, 60, 1440];

export function sanitizeKickMinutes(value) {
  const n = Number(value ?? 0);
  return KICK_MINUTES.includes(n) ? n : null;
}

/** Chave do bloqueio: o clientId quando existe; sem ele, o id da conexão. */
export function banKey(peer) {
  return peer?.clientId || peer?.id || '';
}

/** Registra o bloqueio. `bans` é um Map chave → horário em que libera. */
export function addBan(bans, peer, minutes, now) {
  const key = banKey(peer);
  if (!bans || !key || !(minutes > 0)) return;
  bans.set(key, now + minutes * 60_000);
}

/** Tempo que falta (ms) para a pessoa poder voltar; 0 se livre. Limpa os vencidos. */
export function banRemainingMs(bans, peer, now) {
  if (!bans?.size) return 0;
  for (const [key, until] of bans) if (until <= now) bans.delete(key);
  const key = banKey(peer);
  return key ? Math.max(0, (bans.get(key) ?? 0) - now) : 0;
}

export function formatBanWait(ms) {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.ceil(minutes / 60);
  return hours === 1 ? '1 hora' : `${hours} horas`;
}

/** Bloqueios por sessão da sala: partyId → Map. */
export function partyBans(room, partyId) {
  if (!room.partyBans) room.partyBans = new Map();
  let bans = room.partyBans.get(partyId);
  if (!bans) {
    bans = new Map();
    room.partyBans.set(partyId, bans);
  }
  return bans;
}
