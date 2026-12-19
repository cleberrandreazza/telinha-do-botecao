/**
 * Moldura da janela principal.
 *
 * A Home e a Room usam a barra nativa do Windows; as telas modais e do PET
 * desenham a própria barra e precisam da janela sem moldura. O estado desejado
 * vem da tela atual, mas a chamada ao processo nativo é assíncrona: uma resposta
 * atrasada de um pedido antigo não pode sobrescrever o pedido mais novo.
 *
 * Três estados são mantidos separados:
 * - `actual`: a última moldura aplicada com sucesso no processo nativo;
 * - `desired`: o pedido mais novo da tela atual;
 * - `published`: o que a UI pode afirmar. Só é `true`/`false` quando
 *   `actual === desired` e nenhuma chamada está em andamento; caso contrário é
 *   `null` (desconhecido), e a UI usa a barra própria como reserva.
 *
 * O laço sempre compara `desired` com `actual`, nunca com o valor publicado:
 * uma resposta atrasada que foi bem-sucedida atualiza `actual` e dispara a
 * reconciliação com o pedido mais novo em vez de ser descartada.
 *
 * Falhas são tentadas de novo com os atrasos curtos iniciais e depois com um
 * backoff longo limitado, enquanto o desejo não mudar. Um pedido mais novo
 * interrompe a espera imediatamente; nenhuma chamada nativa roda em paralelo.
 */

/** Último estado confirmado para a UI; `null` = desconhecido ou fora de sincronia. */
export type MainWindowChromeApplied = boolean | null;

export interface MainWindowChromeController {
  /** Pede a moldura nativa ligada/desligada. Repetir o estado confirmado é no-op. */
  request(decorated: boolean): void;
  /** Último estado publicado; `null` enquanto o pedido está pendente, falhou ou diverge. */
  applied(): MainWindowChromeApplied;
  /** Avisa a cada mudança do estado publicado. Devolve o cancelamento. */
  subscribe(listener: (applied: MainWindowChromeApplied) => void): () => void;
}

export interface MainWindowChromeOptions {
  /** Aplica a moldura no processo nativo. */
  apply: (decorated: boolean) => Promise<void>;
  /** Atrasos curtos das primeiras tentativas. */
  retryDelaysMs?: readonly number[];
  /** Backoff conservador depois das tentativas curtas; o último valor se repete. */
  retryBackoffMs?: readonly number[];
  /** Espera injetável para os testes não dependerem de relógio real. */
  wait?: (ms: number) => Promise<void>;
}

const DEFAULT_RETRY_DELAYS_MS = [150, 600] as const;
// Cobre a maioria das falhas transitórias sem martelar o processo nativo: o
// teto se repete a cada nova tentativa enquanto o desejo continuar o mesmo.
const DEFAULT_RETRY_BACKOFF_MS = [2000, 5000, 10000] as const;

export function createMainWindowChrome({
  apply,
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  retryBackoffMs = DEFAULT_RETRY_BACKOFF_MS,
  wait = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
}: MainWindowChromeOptions): MainWindowChromeController {
  /** Última moldura aplicada com sucesso no processo nativo. */
  let actual: boolean | null = null;
  /** Pedido mais novo da tela atual. */
  let desired: boolean | null = null;
  /** Alvo da chamada nativa em andamento; `null` quando nenhuma está pendente. */
  let pending: boolean | null = null;
  /** Valor entregue à UI; só afirma algo quando `actual === desired` e nada está pendente. */
  let published: MainWindowChromeApplied = null;
  /** Um laço já está falando com o processo nativo: os outros pedidos só o atualizam. */
  let running = false;
  /** Acorda a espera de nova tentativa quando chega um pedido mais novo. */
  let supersede: (() => void) | null = null;
  const listeners = new Set<(value: MainWindowChromeApplied) => void>();

  const publish = (value: MainWindowChromeApplied) => {
    if (value === published) return;
    published = value;
    for (const listener of listeners) listener(value);
  };

  /**
   * A UI só recebe um valor quando ele é o estado real, o desejado e não há
   * chamada em andamento que ainda possa mudar o estado nativo.
   */
  const settle = () => {
    publish(pending === null && actual !== null && actual === desired ? actual : null);
  };

  /** Espera cancelável: um pedido mais novo interrompe a tentativa antiga na hora. */
  const waitRetry = async (ms: number) => {
    let cancel!: () => void;
    const superseded = new Promise<void>((resolve) => { cancel = resolve; });
    supersede = cancel;
    try {
      await Promise.race([wait(ms), superseded]);
    } finally {
      if (supersede === cancel) supersede = null;
    }
  };

  const delayFor = (attempt: number): number => {
    if (attempt < retryDelaysMs.length) return retryDelaysMs[attempt];
    const backoffIndex = attempt - retryDelaysMs.length;
    if (retryBackoffMs.length === 0) {
      // Sem backoff configurado: mantém o último atraso curto em vez de girar sem espera.
      return retryDelaysMs[retryDelaysMs.length - 1] ?? 1000;
    }
    return retryBackoffMs[Math.min(backoffIndex, retryBackoffMs.length - 1)];
  };

  const pump = async () => {
    if (running) return;
    running = true;
    try {
      while (desired !== null && actual !== desired) {
        const target = desired;
        let attempt = 0;
        for (;;) {
          // Chegou um pedido mais novo durante a espera: nunca insiste no alvo obsoleto.
          if (desired !== target) break;
          pending = target;
          try {
            await apply(target);
            // A moldura mudou de verdade, mesmo que outro pedido tenha chegado
            // enquanto esta resposta esperava. Registra antes de decidir: o laço
            // externo reconcilia com o desejo mais novo.
            actual = target;
            pending = null;
            settle();
            break;
          } catch {
            pending = null;
            if (desired !== target) {
              // A falha já não interessa: o laço externo cuida do pedido mais novo.
              settle();
              break;
            }
            // Estado real desconhecido ou divergente: a UI cai na barra própria.
            publish(null);
            await waitRetry(delayFor(attempt));
            attempt += 1;
          }
        }
      }
    } finally {
      running = false;
    }
  };

  return {
    request(decorated) {
      // Repetir o mesmo pedido não cancela um backoff em andamento; só um
      // desejo realmente novo interrompe a espera da tentativa antiga.
      const changed = decorated !== desired;
      desired = decorated;
      if (changed) {
        supersede?.();
        supersede = null;
      }
      settle();
      void pump();
    },
    applied: () => published,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
