import type { ClientMessage } from './types.ts';
import { RECEIVER_PATH_STALL_MS } from './receiverIceStall.ts';
import { selectNetwork } from './diagnostics/ice.ts';
import { readNumber, readString } from './diagnostics/read.ts';
import type { StatsReportLike } from './diagnostics/types.ts';

/**
 * Aviso do espectador ao servidor: a imagem da live chegou ou não, uma vez por tentativa.
 * Só entra o que a lista fechada do servidor aceita: nada de IP, porta, apelido ou SDP.
 */
export type WatchReportMessage = Extract<ClientMessage, { type: 'watch-result' }>;
/** Segunda leitura de rota, 15 s depois da imagem. */
export type WatchRouteMessage = Extract<ClientMessage, { type: 'watch-route' }>;
export type WatchMessage = WatchReportMessage | WatchRouteMessage;

/** Estado da conexão receptora no instante da consulta. `null` no resto: a conexão ainda não existe. */
export interface WatchProbe {
  hasPicture: boolean;
  ice: string | null;
  localRoute: string | null;
  remoteRoute: string | null;
  viaRelayPeer: boolean;
}

export interface WatchReporterDeps {
  send: (msg: WatchMessage) => void;
  probe: (sharerId: string) => Promise<WatchProbe | null> | WatchProbe | null;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
}

interface Attempt {
  sharerId: string;
  startedAt: number;
  inFlight: boolean;
  done: boolean;
  last: WatchProbe;
  tickTimer: unknown;
  deadlineTimer: unknown;
}

const POLL_MS = 1_000;
// Rota medida de novo depois da imagem: o caminho pode ter passado do TURN para o direto.
export const ROUTE_RECHECK_MS = 15_000;

const NO_CONNECTION: WatchProbe = {
  hasPicture: false,
  ice: null,
  localRoute: null,
  remoteRoute: null,
  viaRelayPeer: false,
};

/**
 * Lê o `getStats()` da conexão que recebe a live. Imagem = algum vídeo recebido com quadro decodificado
 * (uma conexão que já tocava também conta: é o esperado, o app oferece a live antes do pedido).
 * Rotas = candidatos do par que está selecionado.
 */
export function probeFromStats(reports: StatsReportLike[], ice: string | null, viaRelayPeer: boolean): WatchProbe {
  const network = selectNetwork(reports);
  const hasPicture = reports.some((report) => (
    report.type === 'inbound-rtp'
    && readString(report, 'kind') === 'video'
    && (readNumber(report, 'framesDecoded') ?? 0) > 0
  ));
  return {
    hasPicture,
    ice,
    localRoute: network.localCandidateType,
    remoteRoute: network.remoteCandidateType,
    viaRelayPeer,
  };
}

export function createWatchReporter(deps: WatchReporterDeps) {
  const attempts = new Map<string, Attempt>();
  // Segunda leitura pendente por sharer. `cancelled` impede o envio se a consulta já estiver em voo.
  const rechecks = new Map<string, { timer: unknown; cancelled: boolean }>();

  // Fecha a tentativa uma vez. Com `outcome`, envia o aviso; sem ele, só encerra.
  function close(attempt: Attempt, outcome: WatchReportMessage['outcome'] | null) {
    if (attempt.done) return;
    attempt.done = true;
    deps.clearTimer(attempt.tickTimer);
    deps.clearTimer(attempt.deadlineTimer);
    if (attempts.get(attempt.sharerId) === attempt) attempts.delete(attempt.sharerId);
    if (!outcome) return;
    if (outcome === 'video') scheduleRecheck(attempt.sharerId);
    try {
      deps.send({
        type: 'watch-result',
        sharerId: attempt.sharerId,
        outcome,
        elapsedMs: Math.max(0, Math.round(deps.now() - attempt.startedAt)),
        ice: attempt.last.ice,
        localRoute: attempt.last.localRoute,
        remoteRoute: attempt.last.remoteRoute,
        viaRelayPeer: attempt.last.viaRelayPeer,
      });
    } catch {
      // Aviso de diagnóstico: falha de envio não pode derrubar a tela de quem assiste.
    }
  }

  // Uma única segunda leitura: mede a rota de novo ROUTE_RECHECK_MS depois da imagem.
  function scheduleRecheck(sharerId: string) {
    const pending = { timer: null as unknown, cancelled: false };
    rechecks.set(sharerId, pending);
    pending.timer = deps.setTimer(() => runRecheck(sharerId, pending), ROUTE_RECHECK_MS);
  }

  function runRecheck(sharerId: string, pending: { cancelled: boolean }) {
    if (pending.cancelled || rechecks.get(sharerId) !== pending) return;
    Promise.resolve()
      .then(() => deps.probe(sharerId))
      .catch(() => null)
      .then((result) => {
        // A entrada fica até a consulta acabar, para que cancel pegue a consulta em voo.
        if (rechecks.get(sharerId) === pending) rechecks.delete(sharerId);
        if (pending.cancelled || !result?.hasPicture) return;
        if (result.ice !== 'connected' && result.ice !== 'completed') return;
        if (result.localRoute === null && result.remoteRoute === null) return;
        try {
          deps.send({
            type: 'watch-route',
            sharerId,
            localRoute: result.localRoute,
            remoteRoute: result.remoteRoute,
            viaRelayPeer: result.viaRelayPeer,
          });
        } catch {
          // Aviso de diagnóstico: falha de envio não pode derrubar a tela de quem assiste.
        }
      })
      .catch(() => undefined);
  }

  function cancelRecheck(sharerId: string) {
    const pending = rechecks.get(sharerId);
    if (!pending) return;
    pending.cancelled = true;
    deps.clearTimer(pending.timer);
    rechecks.delete(sharerId);
  }

  // Uma consulta por vez: se a anterior ainda não respondeu, o próximo tique só agenda.
  function poll(attempt: Attempt) {
    if (attempt.done || attempt.inFlight) return;
    attempt.inFlight = true;
    Promise.resolve()
      .then(() => deps.probe(attempt.sharerId))
      .catch(() => null)
      .then((result) => {
        attempt.inFlight = false;
        if (attempt.done || attempts.get(attempt.sharerId) !== attempt) return;
        if (result) attempt.last = result;
        if (result?.hasPicture) close(attempt, 'video');
      });
  }

  function tick(attempt: Attempt) {
    if (attempt.done) return;
    attempt.tickTimer = deps.setTimer(() => tick(attempt), POLL_MS);
    poll(attempt);
  }

  /** Começa a contar para a live de `sharerId`. Se já há tentativa em curso, mantém o relógio dela. */
  function start(sharerId: string) {
    if (attempts.has(sharerId)) return;
    cancelRecheck(sharerId);
    const attempt: Attempt = {
      sharerId,
      startedAt: deps.now(),
      inFlight: false,
      done: false,
      last: NO_CONNECTION,
      tickTimer: null,
      deadlineTimer: null,
    };
    attempts.set(sharerId, attempt);
    attempt.deadlineTimer = deps.setTimer(() => close(attempt, 'sem-video'), RECEIVER_PATH_STALL_MS);
    tick(attempt);
  }

  /** A pessoa saiu da live: encerra sem enviar nada. */
  function cancel(sharerId: string) {
    const attempt = attempts.get(sharerId);
    if (attempt) close(attempt, null);
    cancelRecheck(sharerId);
  }

  function destroy() {
    for (const attempt of [...attempts.values()]) close(attempt, null);
    for (const sharerId of [...rechecks.keys()]) cancelRecheck(sharerId);
  }

  return { start, cancel, destroy };
}
