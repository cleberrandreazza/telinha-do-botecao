/**
 * Prontidão dos participantes da watch party.
 *
 * O player de cada cliente avisa o servidor quando o vídeo carregou (`ready`),
 * quando está carregando (`pending`) e quando saiu do player (nada). O servidor
 * devolve as listas no estado da sessão; a sala só sai do pause quando ninguém
 * está carregando. Quem chega com o vídeo já iniciado vai para `readyLateIds`: aparece
 * carregando, mas não segura a sala. Servidor antigo não manda as listas e a espera fica aberta.
 */

type ReadyState = {
  readyPendingIds?: string[];
} | null | undefined;

/** Ids de quem está no player e ainda não carregou. */
export function partyPendingReadyIds(party: ReadyState): string[] {
  return Array.isArray(party?.readyPendingIds) ? party.readyPendingIds : [];
}

/** Ninguém está carregando: pode dar play. */
export function partyEveryoneReady(party: ReadyState): boolean {
  return partyPendingReadyIds(party).length === 0;
}

/** Texto do play travado enquanto o vídeo não carrega para todos. */
export function partyReadyWaitLabel(party: ReadyState): string | null {
  const count = partyPendingReadyIds(party).length;
  if (count === 0) return null;
  return count === 1
    ? 'Aguardando 1 participante carregar o vídeo…'
    : `Aguardando ${count} participantes carregarem o vídeo…`;
}

type ReadyLists = {
  readyPeerIds?: string[];
  readyPendingIds?: string[];
  readyLateIds?: string[];
} | null | undefined;

/**
 * O estado que o servidor mostra para mim bate com o do meu player?
 * `false` quando um aviso se perdeu: o player reenvia.
 */
export function partyReadyAgrees(party: ReadyLists, myPeerId: string, ready: boolean | null): boolean {
  if (!myPeerId) return true;
  const pending = Boolean(party?.readyPendingIds?.includes(myPeerId) || party?.readyLateIds?.includes(myPeerId));
  // Só o "carregando" trava a sala: é ele que não pode se perder.
  return ready === false ? pending : !pending;
}
