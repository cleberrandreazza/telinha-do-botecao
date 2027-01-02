import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  audioRoute,
  audioShouldPlay,
  convertedAudioUrl,
  isConvertibleSource,
  quietWait,
  reopenStep,
  syncAction,
  type SyncAction,
  holdMs,
  leadFromLatency,
  playablePosition,
} from './convertedAudio.ts';

function rateOf(action: SyncAction): number {
  if (action.kind === 'reopen') throw new Error('era para ajustar a velocidade, não reabrir');
  return action.rate;
}

const tracks = [{ codec: 'AAC' }, { codec: 'E-AC3' }, { codec: 'Opus' }, { codec: 'TrueHD' }];

test('AC3, E-AC3, DTS e TrueHD pedem áudio convertido; o resto fica nativo', () => {
  assert.deepEqual(audioRoute([{ codec: 'AC3' }, { codec: 'DTS' }, { codec: 'AAC' }], 0), { kind: 'converted', track: 0 });
  assert.deepEqual(audioRoute([{ codec: 'AC3' }, { codec: 'DTS' }, { codec: 'AAC' }], 1), { kind: 'converted', track: 1 });
  assert.deepEqual(audioRoute([{ codec: 'AC3' }, { codec: 'DTS' }, { codec: 'AAC' }], 2), { kind: 'native' });
  assert.deepEqual(audioRoute([{ codec: 'Opus' }], 0), { kind: 'native' });
  assert.deepEqual(audioRoute([{ codec: '' }], 0), { kind: 'native' });
});

test('troca de faixa nos dois sentidos: tocável vira convertida e volta', () => {
  assert.equal(audioRoute(tracks, 0).kind, 'native');
  assert.deepEqual(audioRoute(tracks, 1), { kind: 'converted', track: 1 });
  assert.equal(audioRoute(tracks, 2).kind, 'native');
  assert.deepEqual(audioRoute(tracks, 3), { kind: 'converted', track: 3 });
  assert.equal(audioRoute(tracks, 0).kind, 'native');
});

test('índice fora da lista fica nativo (sem codec conhecido)', () => {
  assert.deepEqual(audioRoute(tracks, 9), { kind: 'native' });
  assert.deepEqual(audioRoute([], 0), { kind: 'native' });
});

test('a fonte convertida é só o gateway local com /m/', () => {
  assert.equal(isConvertibleSource('http://127.0.0.1:4123/m/abc'), true);
  assert.equal(isConvertibleSource('http://127.0.0.1:4123/a/abc'), false);
  assert.equal(isConvertibleSource('https://exemplo.com/m/abc'), false);
  assert.equal(isConvertibleSource('blob:http://x/1'), false);
  assert.equal(isConvertibleSource(''), false);
});

test('URL do áudio troca /m/ por /a/ e leva faixa e início', () => {
  const url = new URL(convertedAudioUrl('http://127.0.0.1:4123/m/tok123', 2, 754.5));
  assert.equal(url.origin, 'http://127.0.0.1:4123');
  assert.equal(url.pathname, '/a/tok123');
  assert.equal(url.searchParams.get('track'), '2');
  assert.equal(url.searchParams.get('start'), '754.500');
  assert.equal(new URL(convertedAudioUrl('http://127.0.0.1:4123/m/t', 0, -3)).searchParams.get('start'), '0.000');
});

test('sincronia perfeita não mexe: mantém a velocidade do vídeo', () => {
  assert.deepEqual(syncAction(100, 100, 1), { kind: 'keep', rate: 1 });
  assert.deepEqual(syncAction(100.03, 100, 1.25), { kind: 'keep', rate: 1.25 });
});

test('desvio pequeno corrige pela velocidade, no máximo 4%', () => {
  const behind = syncAction(100.1, 100, 1);
  assert.equal(behind.kind, 'adjust');
  assert.ok(Math.abs(rateOf(behind) - 1.025) < 1e-9, `taxa ${rateOf(behind)}`);
  const ahead = syncAction(100, 100.1, 1);
  assert.equal(ahead.kind, 'adjust');
  assert.ok(Math.abs(rateOf(ahead) - 0.975) < 1e-9, `taxa ${rateOf(ahead)}`);
  const limit = syncAction(100.34, 100, 1);
  assert.equal(limit.kind, 'adjust');
  assert.ok(Math.abs(rateOf(limit) - 1.04) < 1e-9, `limite ${rateOf(limit)}`);
  assert.ok(Math.abs(rateOf(syncAction(99.66, 100, 1)) - 0.96) < 1e-9);
});

test('desvio grande reabre nos dois sentidos', () => {
  assert.deepEqual(syncAction(100.5, 100, 1), { kind: 'reopen' });
  assert.deepEqual(syncAction(100, 100.5, 1), { kind: 'reopen' });
});

test('velocidade 1,25x: a correção é proporcional à do vídeo', () => {
  const action = syncAction(200.1, 200, 1.25);
  assert.equal(action.kind, 'adjust');
  assert.ok(Math.abs(rateOf(action) - 1.25 * 1.025) < 1e-9, `taxa ${rateOf(action)}`);
});

test('salto: saltos seguidos esperam a fila quieta', () => {
  assert.equal(quietWait(1000, 1000), 250);
  assert.equal(quietWait(1000, 1100), 150);
  assert.equal(quietWait(1000, 1250), 0);
  assert.equal(quietWait(1000, 1400), 0);
});

test('pausa, fim e espera de dados param o áudio', () => {
  assert.equal(audioShouldPlay(false, false, false), true);
  assert.equal(audioShouldPlay(true, false, false), false);
  assert.equal(audioShouldPlay(false, true, false), false);
  assert.equal(audioShouldPlay(false, false, true), false);
});

test('reabertura: espera crescente e desiste no limite', () => {
  let count = 0;
  const waits: number[] = [];
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const step = reopenStep(count, 0, 1000 + attempt);
    assert.equal(step.giveUp, false);
    if (step.giveUp) break;
    waits.push(step.wait);
    count = step.count;
  }
  assert.deepEqual(waits, [0, 500, 1000, 2000, 4000]);
  assert.deepEqual(reopenStep(count, 0, 1005), { giveUp: true });
});

test('reabertura: depois de um tempo de calma a conta zera', () => {
  assert.deepEqual(reopenStep(5, 0, 60_000), { giveUp: false, wait: 0, count: 1 });
  assert.deepEqual(reopenStep(2, 10_000, 20_000), { giveUp: false, wait: 1000, count: 3 });
});

test('o audio espera o video chegar ao ponto pedido', () => {
  assert.equal(holdMs(10, 11, 1), 1000);
  assert.equal(holdMs(10, 11, 2), 500);
  assert.equal(holdMs(12, 11, 1), 0);
});

test('a folga da proxima abertura segue a demora medida, com limites', () => {
  assert.equal(leadFromLatency(0), 0.3);
  assert.ok(Math.abs(leadFromLatency(1000) - 1.65) < 1e-9);
  assert.equal(leadFromLatency(60_000), 8);
});

test('a lista do navegador pula as faixas que ele nao toca', () => {
  const tracks = [{ codec: 'AAC' }, { codec: 'AC3' }, { codec: 'AAC' }];
  assert.equal(playablePosition(tracks, 2, 2), 1);
  assert.equal(playablePosition(tracks, 0, 2), 0);
  assert.equal(playablePosition(tracks, 1, 2), null);
  assert.equal(playablePosition(tracks, 2, 3), null);
  assert.equal(playablePosition([], 0, 0), null);
});
