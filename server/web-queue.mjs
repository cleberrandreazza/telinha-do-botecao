/**
 * Fila de quem quer assistir pelo navegador e não achou vaga. A ordem é a de chegada. Quando
 * abre uma vaga, ela fica guardada para o próximo por alguns segundos: é o tempo de o
 * navegador dele pedir a live de novo. Quem está no app não passa por aqui.
 */

/** Tempo que a vaga oferecida espera por quem foi chamado. */
export const WEB_SEAT_HOLD_MS = 10_000;

const waitingOf = (sharer) => (Array.isArray(sharer?.webQueue) ? sharer.webQueue : []);
const held = (entry, now) => entry.heldUntil !== null && entry.heldUntil > now;

/**
 * `viewerId` pode entrar agora? `taken` são os navegadores que já assistem. Sem vaga, ou com
 * gente na frente, a pessoa vai para o fim da fila; quem já esperava mantém o lugar.
 */
export function claimWebSeat(sharer, viewerId, { taken, limit, now }) {
  const queue = waitingOf(sharer);
  const at = queue.findIndex((entry) => entry.id === viewerId);
  const mine = at >= 0 ? queue[at] : null;
  const ahead = (at >= 0 ? queue.slice(0, at) : queue).filter((entry) => !held(entry, now)).length;
  const reserved = queue.filter((entry) => entry !== mine && held(entry, now)).length;
  const called = mine !== null && held(mine, now);
  const free = limit - taken - reserved;
  if (called ? free > 0 : free > ahead) {
    leaveWebQueue(sharer, viewerId);
    return true;
  }
  if (!mine) sharer.webQueue = [...queue, { id: viewerId, heldUntil: null }];
  // A vaga sumiu antes de a pessoa chegar: ela volta a esperar no mesmo lugar.
  else mine.heldUntil = null;
  return false;
}

export function leaveWebQueue(sharer, viewerId) {
  if (sharer) sharer.webQueue = waitingOf(sharer).filter((entry) => entry.id !== viewerId);
}

/**
 * Quem chamar agora. Sai da fila quem não pode mais assistir (`canWatch`) e quem foi chamado e
 * não apareceu a tempo.
 */
export function callWebQueue(sharer, { taken, limit, now, canWatch }) {
  sharer.webQueue = waitingOf(sharer).filter(
    (entry) => canWatch(entry.id) && (entry.heldUntil === null || held(entry, now)),
  );
  const reserved = sharer.webQueue.filter((entry) => held(entry, now)).length;
  const called = sharer.webQueue
    .filter((entry) => !held(entry, now))
    .slice(0, Math.max(0, limit - taken - reserved));
  for (const entry of called) entry.heldUntil = now + WEB_SEAT_HOLD_MS;
  return called.map((entry) => entry.id);
}
