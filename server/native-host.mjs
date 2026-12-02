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

/** Offer e ICE saem com o id de quem os outros veem compartilhando. */
export function relaySpeaker(peer) {
  return peer.encoder && peer.encoderHostId ? peer.encoderHostId : peer.id;
}
