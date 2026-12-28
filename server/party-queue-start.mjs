/**
 * Começo do vídeo que veio da fila.
 *
 * O relógio da sala só anda depois que carregou para quem estava no player. Antes, ele andava
 * desde a troca e todo mundo entrava com alguns segundos já passados.
 *
 * `party.queueStart` existe só enquanto a sala espera e não vai para os clientes:
 * - `at`: hora da troca;
 * - `awaiting`: quem estava no player antes da troca e ainda não falou do vídeo novo.
 */

/** Quanto (ms) esperar quem ainda não falou nada: o app busca o endereço do vídeo antes de abrir o player. */
export const QUEUE_START_SILENT_MS = 15_000;
/** Quanto (ms) alguém carregando pode segurar quem já carregou. */
export const QUEUE_START_LIMIT_MS = 30_000;
export const QUEUE_START_CHECK_MS = 250;

/** Desligado, o próximo da fila carrega e espera o play. Ausente vale como ligado. */
export function queueAutoplays(party) {
  return party?.queueAutoplay !== false;
}

/** Campos do estado logo depois da troca. `party` é o de antes, com as listas de quem estava no player. */
export function queueStartFields(party, source, { now, autoplay, waits }) {
  if (!autoplay) return { playing: false, started: false, queueStart: null };
  // Live não espera, e o mesmo vídeo de novo não recarrega: ninguém avisaria nada.
  if (!waits || JSON.stringify(source) === JSON.stringify(party.source)) {
    return { playing: true, started: true, queueStart: null };
  }
  const awaiting = [...new Set([
    ...(party.readyPeerIds ?? []),
    ...(party.readyPendingIds ?? []),
    ...(party.readyLateIds ?? []),
  ])];
  return { playing: false, started: false, queueStart: { at: now, awaiting } };
}

/** A pessoa falou do vídeo novo. Sair do player (`null`) não conta: ele fecha e abre de novo na troca. */
export function heardFromPlayer(party, peerId, ready) {
  if (!party?.queueStart || ready === null || !party.queueStart.awaiting.includes(peerId)) return party;
  const awaiting = party.queueStart.awaiting.filter((id) => id !== peerId);
  return { ...party, queueStart: { ...party.queueStart, awaiting } };
}

export function queueStartDue(party, now) {
  if (!party?.queueStart || party.playing) return false;
  const inside = new Set(party.participants);
  const count = (ids) => (ids ?? []).filter((id) => inside.has(id)).length;
  const age = now - party.queueStart.at;
  const ready = count(party.readyPeerIds);
  if (count(party.readyPendingIds) > 0) return ready > 0 && age >= QUEUE_START_LIMIT_MS;
  if (age >= QUEUE_START_SILENT_MS) return true;
  return ready > 0 && count(party.queueStart.awaiting) === 0;
}

/** Toca. Quem ainda carrega deixa de segurar a sala e entra no ponto dela. */
export function startQueued(party, now) {
  return {
    ...party,
    seq: party.seq + 1,
    playing: true,
    started: true,
    serverTs: now,
    queueStart: null,
    readyPendingIds: [],
    readyLateIds: [...new Set([...(party.readyLateIds ?? []), ...(party.readyPendingIds ?? [])])],
  };
}
