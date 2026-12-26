/**
 * Canal de áudio das conexões de quem transmite.
 *
 * `replaceTrack` só alcança um canal que já foi negociado. Por isso a conexão
 * nasce sempre com um canal de áudio, vazio quando a fonte não tem som: ao
 * trocar para uma fonte com áudio, ele começa a sair sem renegociar.
 */

/** Partes da conexão usadas aqui (é o que o teste precisa). */
export type AudioTransceiverHost = Pick<RTCPeerConnection, 'getTransceivers' | 'addTransceiver'>;

/**
 * Senders de áudio, inclusive os que estão sem faixa. `sender.track` é `null`
 * nesses, então o tipo vem do `receiver`, que sempre tem uma.
 */
export function audioSendersOf(pc: Pick<RTCPeerConnection, 'getTransceivers'>): RTCRtpSender[] {
  return pc.getTransceivers()
    .filter((item) => item.receiver.track.kind === 'audio')
    .map((item) => item.sender);
}

/**
 * Reserva o canal de áudio quando a fonte não trouxe som. `sendrecv` como no
 * `addTrack`: o WebKit entrega `event.streams` vazio com `sendonly`.
 */
export function reserveAudioSender(pc: AudioTransceiverHost, stream: MediaStream): void {
  if (audioSendersOf(pc).length > 0) return;
  pc.addTransceiver('audio', { direction: 'sendrecv', streams: [stream] });
}
