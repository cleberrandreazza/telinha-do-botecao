import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWatchReporter, probeFromStats, type WatchMessage, type WatchProbe, type WatchReportMessage } from './watchReport.ts';
import type { StatsReportLike } from './diagnostics/types.ts';

type Probe = (sharerId: string) => Promise<WatchProbe | null> | WatchProbe | null;

// Relógio e timers falsos: o tempo passa com advance(), que dispara os timers em ordem e deixa as promessas rodarem.
function harness(probe: Probe) {
  let t = 1_000;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const sent: WatchMessage[] = [];
  const calls: string[] = [];
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const reporter = createWatchReporter({
    send: (msg) => sent.push(msg),
    probe: (sharerId) => {
      calls.push(sharerId);
      return probe(sharerId);
    },
    now: () => t,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: t + ms, fn });
      return id;
    },
    clearTimer: (id) => timers.delete(id as number),
  });
  async function advance(ms: number) {
    const end = t + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | null = null;
      for (const entry of timers) {
        if (entry[1].at <= end && (next === null || entry[1].at < next[1].at)) next = entry;
      }
      if (next === null) break;
      t = next[1].at;
      timers.delete(next[0]);
      next[1].fn();
      await flush();
    }
    t = end;
    await flush();
  }
  return { reporter, sent, calls, timers, advance, flush };
}

const SEM_IMAGEM: WatchProbe = { hasPicture: false, ice: 'checking', localRoute: 'relay', remoteRoute: 'relay', viaRelayPeer: true };
const COM_IMAGEM: WatchProbe = { hasPicture: true, ice: 'connected', localRoute: 'host', remoteRoute: 'srflx', viaRelayPeer: false };

test('imagem que chega numa consulta envia video com o tempo, a rota e encerra', async () => {
  let n = 0;
  const h = harness(() => (++n >= 3 ? COM_IMAGEM : SEM_IMAGEM));
  h.reporter.start('p3');
  await h.flush(); // a primeira consulta sai logo após o start, ainda em t=1000
  await h.advance(5_000);
  assert.deepEqual(h.sent, [{
    type: 'watch-result',
    sharerId: 'p3',
    outcome: 'video',
    elapsedMs: 2_000,
    ice: 'connected',
    localRoute: 'host',
    remoteRoute: 'srflx',
    viaRelayPeer: false,
  }]);
  assert.equal(h.calls.length, 3);
  // só a segunda leitura de 15 s continua agendada
  assert.equal(h.timers.size, 1);
});

test('sem imagem aos 15 s envia sem-video com a última rota conhecida', async () => {
  const h = harness(() => SEM_IMAGEM);
  h.reporter.start('p3');
  await h.advance(15_000);
  assert.deepEqual(h.sent, [{
    type: 'watch-result',
    sharerId: 'p3',
    outcome: 'sem-video',
    elapsedMs: 15_000,
    ice: 'checking',
    localRoute: 'relay',
    remoteRoute: 'relay',
    viaRelayPeer: true,
  }]);
  assert.equal(h.timers.size, 0);
});

test('cancel não envia nada, nem a consulta que termina depois', async () => {
  let resolveProbe: (p: WatchProbe) => void = () => {};
  const h = harness(() => new Promise<WatchProbe>((resolve) => { resolveProbe = resolve; }));
  h.reporter.start('p3');
  h.reporter.cancel('p3');
  resolveProbe(COM_IMAGEM);
  await h.advance(20_000);
  assert.equal(h.sent.length, 0);
  assert.equal(h.timers.size, 0);
});

test('start repetido mantém o relógio da tentativa em curso', async () => {
  const h = harness(() => SEM_IMAGEM);
  h.reporter.start('p3');
  await h.advance(5_000);
  h.reporter.start('p3');
  await h.advance(10_000);
  assert.equal(h.sent.length, 1);
  assert.equal((h.sent[0] as WatchReportMessage).outcome, 'sem-video');
  assert.equal((h.sent[0] as WatchReportMessage).elapsedMs, 15_000);
});

test('cancelar e começar de novo abre um relógio novo', async () => {
  const h = harness(() => COM_IMAGEM);
  h.reporter.start('p3');
  await h.advance(0);
  assert.equal(h.sent.length, 1);
  h.sent.length = 0;
  h.reporter.start('p3');
  await h.advance(0);
  assert.equal(h.sent.length, 1);
  assert.ok(h.sent[0].type === 'watch-result' && h.sent[0].elapsedMs === 0);
});

test('consultas da mesma tentativa não se sobrepõem', async () => {
  const pending: Array<(p: WatchProbe | null) => void> = [];
  const h = harness(() => new Promise<WatchProbe | null>((resolve) => { pending.push(resolve); }));
  h.reporter.start('p3');
  await h.advance(2_500);
  assert.equal(pending.length, 1);
  pending[0](SEM_IMAGEM);
  await h.flush();
  await h.advance(1_000);
  assert.equal(pending.length, 2);
  h.reporter.cancel('p3');
});

test('probe que rejeita ou devolve null conta como sem conexão', async () => {
  let n = 0;
  const h = harness(() => (++n === 1 ? Promise.reject(new Error('getStats falhou')) : null));
  h.reporter.start('p3');
  await h.advance(15_000);
  assert.deepEqual(h.sent, [{
    type: 'watch-result',
    sharerId: 'p3',
    outcome: 'sem-video',
    elapsedMs: 15_000,
    ice: null,
    localRoute: null,
    remoteRoute: null,
    viaRelayPeer: false,
  }]);
});

test('destroy encerra todas as tentativas sem enviar', async () => {
  const h = harness(() => SEM_IMAGEM);
  h.reporter.start('p3');
  h.reporter.start('p4');
  h.reporter.destroy();
  await h.advance(20_000);
  assert.equal(h.sent.length, 0);
  assert.equal(h.timers.size, 0);
});

test('probeFromStats: vídeo com quadro decodificado é imagem e as rotas vêm do par escolhido', () => {
  const reports: StatsReportLike[] = [
    { id: 'T1', type: 'transport', selectedCandidatePairId: 'P1' },
    { id: 'P1', type: 'candidate-pair', localCandidateId: 'L1', remoteCandidateId: 'R1' },
    { id: 'L1', type: 'local-candidate', candidateType: 'host' },
    { id: 'R1', type: 'remote-candidate', candidateType: 'srflx' },
    { id: 'V1', type: 'inbound-rtp', kind: 'video', framesDecoded: 3 },
  ];
  assert.deepEqual(probeFromStats(reports, 'connected', false), {
    hasPicture: true,
    ice: 'connected',
    localRoute: 'host',
    remoteRoute: 'srflx',
    viaRelayPeer: false,
  });
});

test('probeFromStats: zero quadro, áudio ou relatório ausente não contam como imagem', () => {
  const reports: StatsReportLike[] = [
    { id: 'V1', type: 'inbound-rtp', kind: 'video', framesDecoded: 0 },
    { id: 'A1', type: 'inbound-rtp', kind: 'audio', framesDecoded: 50 },
  ];
  assert.equal(probeFromStats(reports, 'checking', true).hasPicture, false);
  const vazio = probeFromStats([], null, false);
  assert.equal(vazio.hasPicture, false);
  assert.equal(vazio.localRoute, null);
  assert.equal(vazio.remoteRoute, null);
});

// ---------- rota medida de novo 15 s depois da imagem ----------

const ROTA_DEPOIS: WatchProbe = { hasPicture: true, ice: 'connected', localRoute: 'host', remoteRoute: 'host', viaRelayPeer: false };
const rotas = (msgs: WatchMessage[]) => msgs.filter((m) => m.type === 'watch-route');

test('15 s depois da imagem envia watch-route com a rota nova', async () => {
  let depois = false;
  const h = harness(() => (depois ? ROTA_DEPOIS : COM_IMAGEM));
  h.reporter.start('p3');
  await h.flush();
  depois = true;
  await h.advance(15_000);
  assert.equal(h.sent.length, 2);
  assert.deepEqual(h.sent[1], {
    type: 'watch-route', sharerId: 'p3', localRoute: 'host', remoteRoute: 'host', viaRelayPeer: false,
  });
  assert.equal(h.timers.size, 0);
});

test('sem-video não agenda a segunda leitura', async () => {
  const h = harness(() => SEM_IMAGEM);
  h.reporter.start('p3');
  await h.advance(15_000);
  await h.advance(15_000);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].type, 'watch-result');
  assert.equal(h.timers.size, 0);
});

test('cancel antes dos 15 s não envia a rota', async () => {
  const h = harness(() => COM_IMAGEM);
  h.reporter.start('p3');
  await h.flush();
  h.reporter.cancel('p3');
  await h.advance(15_000);
  assert.equal(h.sent.length, 1);
  assert.equal(h.timers.size, 0);
});

test('destroy cancela a segunda leitura', async () => {
  const h = harness(() => COM_IMAGEM);
  h.reporter.start('p3');
  await h.flush();
  h.reporter.destroy();
  await h.advance(15_000);
  assert.equal(h.sent.length, 1);
  assert.equal(h.timers.size, 0);
});

test('cancel com a consulta da segunda leitura em voo não envia depois', async () => {
  let depois = false;
  const pendente: { responder?: (p: WatchProbe) => void } = {};
  const h = harness(() => (depois ? new Promise<WatchProbe>((resolve) => { pendente.responder = resolve; }) : COM_IMAGEM));
  h.reporter.start('p3');
  await h.flush();
  depois = true;
  await h.advance(15_000);
  assert.ok(pendente.responder !== undefined);
  h.reporter.cancel('p3');
  pendente.responder?.(ROTA_DEPOIS);
  await h.flush();
  assert.equal(h.sent.length, 1);
});

test('segunda leitura sem imagem, com ice disconnected ou sem rota não envia', async () => {
  for (const depoisDe of [
    { ...ROTA_DEPOIS, hasPicture: false },
    { ...ROTA_DEPOIS, ice: 'disconnected' },
    { ...ROTA_DEPOIS, localRoute: null, remoteRoute: null },
  ]) {
    let depois = false;
    const h = harness(() => (depois ? depoisDe : COM_IMAGEM));
    h.reporter.start('p3');
    await h.flush();
    depois = true;
    await h.advance(15_000);
    assert.equal(rotas(h.sent).length, 0, JSON.stringify(depoisDe));
  }
});

test('start novo cancela a segunda leitura pendente daquele sharer', async () => {
  let modo: 'imagem' | 'nada' | 'depois' = 'imagem';
  const h = harness(() => (modo === 'imagem' ? COM_IMAGEM : modo === 'nada' ? null : ROTA_DEPOIS));
  h.reporter.start('p3');
  await h.flush();
  modo = 'nada';
  h.reporter.start('p3');
  modo = 'depois';
  await h.advance(15_000);
  assert.equal(rotas(h.sent).length, 0);
});

test('probe que rejeita na segunda leitura não quebra nem envia', async () => {
  let depois = false;
  const h = harness(() => {
    if (depois) throw new Error('falhou');
    return COM_IMAGEM;
  });
  h.reporter.start('p3');
  await h.flush();
  depois = true;
  await h.advance(15_000);
  assert.equal(h.sent.length, 1);
});
