/** Um comando de "assistir" vindo do PET. A sequência identifica a entrega. */
export interface PetWatchRequest {
  seq: number;
  peerId: string;
}

export type WatchedStageTransition = 'open' | 'keep' | 'close-pet' | 'back-to-lives';

/**
 * O que a mudança na quantidade de lives abertas faz com o palco.
 * - Abrir a primeira live entra no palco.
 * - Fechar uma live entre várias mantém o palco.
 * - Fechar a última live de um watch iniciado pelo PET devolve o controle ao
 *   PET (a janela fecha pela transição existente), sem trocar para as Lives.
 * - Fechar a última live fora do PET mantém o comportamento antigo: volta às Lives.
 */
export function watchedStageTransition(
  previousCount: number,
  nextCount: number,
  petWatchActive: boolean,
): WatchedStageTransition {
  if (nextCount > previousCount) return 'open';
  if (nextCount !== 0 || previousCount === 0) return 'keep';
  return petWatchActive ? 'close-pet' : 'back-to-lives';
}

/** O pedido de watch ainda é o atual? Sequência e peer precisam bater. */
export function matchesPetWatchRequest(current: PetWatchRequest | null, attempted: PetWatchRequest): boolean {
  return current !== null && current.seq === attempted.seq && current.peerId === attempted.peerId;
}

/**
 * Um pedido atrasado (sequência menor) não pode sobrescrever o mais novo.
 * A revelação da janela é assíncrona, então o evento de um pedido antigo pode
 * chegar depois do pedido seguinte.
 */
export function isStalePetWatchSeq(seq: number, latest: number): boolean {
  return seq < latest;
}

/**
 * Com outra live já no palco, um novo watch do PET entra na grade em vez de
 * ser ignorado: a live atual continua tocando.
 */
export function petWatchAppendsToStage(onStage: boolean, alreadyWatched: boolean): boolean {
  return onStage && !alreadyWatched;
}

/**
 * Só fecha a ação do PET se o watch que não pôde ser aberto ainda for o atual.
 * Um pedido mais novo (ou outra ação do PET) não pode ser limpo pelo antigo.
 */
export function shouldClosePendingPetWatch(
  currentAction: string | null,
  current: PetWatchRequest | null,
  attempted: PetWatchRequest,
): boolean {
  return currentAction === 'watch' && matchesPetWatchRequest(current, attempted);
}

/**
 * Repetir o fechamento durante a saída não reinicia a transição.
 * A saída é só da UI do PET: a janela principal não é escondida nem redimensionada.
 */
export function startsPetExit(action: string | null, closing: boolean): boolean {
  return Boolean(action) && !closing;
}

/** A saída antiga não finaliza nem limpa o PET se uma ação mais nova abriu no meio. */
export function petExitIsCurrent(requestVersion: number, currentVersion: number, closing: boolean): boolean {
  return requestVersion === currentVersion && closing;
}

export type RewatchAction = 'keep' | 'reconnect' | 'request';

/**
 * Pedir de novo uma live que já está no palco (Pet, lista ou painel Pessoas).
 * Com vídeo chegando não se mexe na conexão: refazê-la deixava a tela preta. Só refaz quando a
 * faixa existe mas parou de receber, e só pede quando não há faixa viva.
 */
export function rewatchAction(videoTracks: readonly { readyState: string; muted: boolean }[]): RewatchAction {
  const live = videoTracks.filter((track) => track.readyState === 'live');
  if (live.length === 0) return 'request';
  return live.some((track) => !track.muted) ? 'keep' : 'reconnect';
}
