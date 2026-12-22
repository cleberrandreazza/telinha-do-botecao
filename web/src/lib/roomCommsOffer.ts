/**
 * Guardas da negociação de offer/answer da malha de voz e câmera da sala.
 *
 * Uma offer nova para o mesmo par não pode ser atropelada pelo trabalho
 * assíncrono da anterior, e uma offer sobreposta não pode derrubar a conexão
 * que este lado já mantém como iniciador determinístico.
 */

/** Próxima epoch de offer do par. A maior sempre representa a offer atual. */
export function nextOfferEpoch(current: number | undefined): number {
  return (current ?? 0) + 1;
}

/** A epoch ainda é a atual? Uma offer mais nova invalida a antiga. */
export function isCurrentOfferEpoch(current: number | undefined, epoch: number): boolean {
  return current === epoch;
}

export interface OfferOperationState {
  /** O manager foi destruído (sala desmontada). */
  destroyed: boolean;
  /** O par ainda está na sala: quem saiu invalida o trabalho pendente. */
  peerInRoom: boolean;
  /** A epoch da offer ainda é a atual do par. */
  epochCurrent: boolean;
  /**
   * A operação ainda é dona da `PeerRtc` atual do par. Antes de a conexão ser
   * criada não há o que disputar: a antiga será trocada pela offer nova.
   */
  ownsConnection: boolean;
}

/**
 * O trabalho assíncrono desta offer ainda pode tocar na conexão do par?
 * Verificado depois de cada `await` de `acceptOffer`.
 */
export function isCurrentOfferOperation(state: OfferOperationState): boolean {
  return !state.destroyed && state.peerInRoom && state.epochCurrent && state.ownsConnection;
}

export interface OverlappingOfferState {
  /** Este lado é quem inicia a negociação (`shouldInitiate`). */
  isInitiator: boolean;
  /** Já existe uma `RTCPeerConnection` para o par. */
  hasConnection: boolean;
  /** Há uma conexão sendo criada para o par. */
  connecting: boolean;
  connectionState: RTCPeerConnectionState | null;
}

/**
 * Offer sobreposta que deve ser ignorada para não corromper a conexão atual.
 * Só vale para o iniciador determinístico: quem responde precisa aceitar a
 * offer para (re)estabelecer o par, inclusive no navegador.
 */
export function shouldIgnoreOverlappingOffer(state: OverlappingOfferState): boolean {
  if (!state.isInitiator) return false;
  if (state.connecting) return true;
  if (!state.hasConnection) return false;
  return state.connectionState !== 'failed' && state.connectionState !== 'closed';
}

interface KindTransceiver<S> {
  receiver: { track: { kind: string } };
  sender: S;
}

/**
 * Sender já negociado desta mídia, ou `null` se a conexão ainda não tem um.
 *
 * Quem responde nunca cria transceiver por conta própria: um criado antes de a offer ser
 * aplicada não casa com ela e fica morto na frente do verdadeiro. A câmera e a voz iam para
 * ele, e a câmera do outro lado era lida dele: ninguém via ninguém naquele par.
 */
export function senderForKind<S extends { track: { kind: string } | null }>(
  transceivers: readonly KindTransceiver<S>[],
  kind: 'audio' | 'video',
): S | null {
  return transceivers.find((t) => t.receiver.track.kind === kind || t.sender.track?.kind === kind)?.sender ?? null;
}
