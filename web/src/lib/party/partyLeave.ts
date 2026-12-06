/** Canal em que a pessoa está sentada no momento de sair da sessão. */
export interface SessionVoiceSeat {
  id: string;
  kind: 'voice' | 'party' | 'away';
  partyId?: string | null;
}

/**
 * O que fazer com o assento de voz ao sair só desta pessoa.
 * `move` com `channelId` null pede Ausente (não havia canal antes).
 */
export type SessionLeaveVoice =
  | { action: 'stay' }
  | { action: 'move'; channelId: string | null };

/**
 * Sai do canal de voz só quando a sessão tem canal próprio (kind party) e a
 * entrada é que colocou a pessoa lá. "Só o canal" num canal de voz normal,
 * ou quem já estava no canal do evento, fica no lugar.
 * Se o aviso do servidor ainda não chegou, o assento local continua sendo o
 * de antes: mesmo assim devolve, para o pedido passar depois do puxão.
 */
export function voiceSeatAfterSessionLeave(input: {
  sessionId: string;
  current: SessionVoiceSeat | null;
  /** Canal no instante da entrada, antes do servidor puxar. null = nenhum. */
  seatBeforeJoin: string | null;
  /** Canal kind party desta sessão, se ele existe. */
  eventChannelId: string | null;
}): SessionLeaveVoice {
  const { sessionId, current, seatBeforeJoin, eventChannelId } = input;
  if (!eventChannelId || seatBeforeJoin === eventChannelId) return { action: 'stay' };
  if (current?.kind === 'party' && current.partyId !== sessionId) return { action: 'stay' };
  // Outro canal, escolhido na mão: não arrasta de volta.
  if (current && current.id !== eventChannelId && current.id !== seatBeforeJoin) {
    return { action: 'stay' };
  }
  return { action: 'move', channelId: seatBeforeJoin };
}
