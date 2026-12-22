/** O encode nativo da sala já aberta. Não é uma pessoa a mais na call. */

export function readEncoder(msg) {
  return msg?.encoder === true;
}

/** Quem já está na sala com o mesmo clientId do app. */
export function visibleHost(peers, encoder) {
  if (!encoder?.clientId) return null;
  for (const peer of peers.values()) {
    if (peer.id === encoder.id || peer.encoder) continue;
    if (peer.clientId === encoder.clientId) return peer;
  }
  return null;
}

/** Socket que comprime, quando a pessoa visível é o app desktop. */
export function encoderFor(peers, peerId) {
  for (const peer of peers.values()) {
    if (peer.encoder && peer.encoderHostId === peerId) return peer;
  }
  return null;
}

/**
 * Conexões que são do app da pessoa, não do vídeo: voz da sala, arquivo do chat e
 * watch party. Elas nunca vão para o processo de encode da transmissão nativa.
 */
const APP_PURPOSES = new Set(['room-comms', 'chat-file', 'party-swarm']);

/**
 * Quem recebe um offer/answer/ICE endereçado a `target`. A sinalização do vídeo de quem
 * transmite pelo app vai para o processo de encode; o resto vai para o próprio app.
 */
export function signalDestination(peers, target, purpose, sharerId) {
  if (APP_PURPOSES.has(purpose)) return target;
  // Quem transmite também pode ser nó relay da live de outra pessoa.
  if (purpose === 'native-relay' && sharerId && sharerId !== target.id) return target;
  return encoderFor(peers, target.id) || target;
}

/** Offer e ICE saem com o id de quem os outros veem compartilhando. */
export function relaySpeaker(peer) {
  return peer.encoder && peer.encoderHostId ? peer.encoderHostId : peer.id;
}
