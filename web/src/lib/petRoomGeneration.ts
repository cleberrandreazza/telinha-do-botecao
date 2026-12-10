/**
 * Geração de sala para os eventos transitórios do PET.
 *
 * `petRoomGenerationRef.current` sobe quando uma sala nova é confirmada. Um
 * callback assíncrono que lê esse valor só na hora de executar carimba o evento
 * com a sala errada (uma resposta atrasada da sala A depois da sala B). O
 * bilhete congela a geração no momento em que a operação/listener nasceu.
 */
export interface PetRoomGenerationSource {
  current: number;
}

/** Bilhete imutável: guarda a geração da sala que originou o callback. */
export interface PetRoomGenerationTicket {
  readonly generation: number;
}

/**
 * Congela a geração atual. O bilhete devolvido nunca acompanha mudanças
 * posteriores da fonte.
 */
export function capturePetRoomGeneration(source: PetRoomGenerationSource): PetRoomGenerationTicket {
  return { generation: source.current };
}

/**
 * Payload do evento `telinha-pet-sad`, ou `null` quando não existe bilhete.
 * Sem origem provada o chamador não deve emitir: um payload sem `generation`
 * seria aceito pelo PET como sendo da sala atual.
 */
export function petSadPayload(
  ticket: PetRoomGenerationTicket | null | undefined,
): { generation: number } | null {
  return ticket ? { generation: ticket.generation } : null;
}
