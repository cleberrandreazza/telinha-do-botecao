import assert from 'node:assert/strict';
import { test } from 'node:test';
import { estimateServerOffset, HeartbeatClock, ServerOffsetFilter, expectedPosition, formatClock, guardCorrectionSeek, planBufferedPlayback, planCorrection } from './partyClock.ts';

test('posição esperada avança com o relógio do servidor só enquanto toca', () => {
  const base = { playing: true, position: 10, serverTs: 1_000 };
  assert.equal(expectedPosition(base, 4_000), 13);
  assert.equal(expectedPosition({ ...base, playbackRate: 1.5 }, 4_000), 14.5);
  assert.equal(expectedPosition({ ...base, playing: false }, 4_000), 10);
  assert.equal(expectedPosition(base, 500), 10);
  assert.equal(expectedPosition(base, 100_000, 60), 60);
});

test('estima o deslocamento do relógio com metade do RTT', () => {
  assert.equal(estimateServerOffset(10_000, 9_000, 100), 1_050);
  assert.equal(estimateServerOffset(10_000, 9_000, null), 1_000);
});

test('deriva pequena ajusta velocidade, grande dá seek, ok não mexe', () => {
  assert.deepEqual(planCorrection(0.05, true, 20, 1), { action: 'none' });
  assert.deepEqual(planCorrection(0.5, true, 20, 1), { action: 'rate', rate: 0.95 });
  assert.deepEqual(planCorrection(-0.5, true, 20, 1), { action: 'rate', rate: 1.05 });
  assert.deepEqual(planCorrection(-0.5, true, 20, 1.05), { action: 'none' });
  assert.deepEqual(planCorrection(3, true, 20, 1), { action: 'seek', to: 20 });
  assert.deepEqual(planCorrection(0.05, true, 20, 1.05), { action: 'rate', rate: 1 });
});

test('pausado: só dá seek se a diferença for audível', () => {
  assert.deepEqual(planCorrection(0.1, false, 30, 1), { action: 'none' });
  assert.deepEqual(planCorrection(0.1, false, 30, 1.5, 1.5), { action: 'none' });
  assert.deepEqual(planCorrection(0.5, true, 30, 1.5, 1.5), { action: 'rate', rate: 1.425 });
  assert.deepEqual(planCorrection(0.5, false, 30, 1), { action: 'seek', to: 30 });
});

test('internet lenta não salta para um ponto perto que ainda não baixou', () => {
  const slow = [{ start: 0, end: 8 }];
  assert.deepEqual(planBufferedPlayback(5 - 9, true, 9, 5, 1, slow, 3600), { action: 'none' });
  assert.deepEqual(planBufferedPlayback(0.2 - 6, true, 6, 0.2, 1, [{ start: 0, end: 0.5 }], 3600), { action: 'wait' });
});

test('longe da sala e sem o trecho dela, pede o trecho em vez de esperar para sempre', () => {
  const slow = [{ start: 0, end: 8 }];
  assert.deepEqual(planBufferedPlayback(5 - 40, true, 40, 5, 1, slow, 3600), { action: 'resync' });
  assert.deepEqual(planBufferedPlayback(0.2 - 40, true, 40, 0.2, 1, [{ start: 0, end: 0.5 }], 3600), { action: 'resync' });
  assert.deepEqual(planBufferedPlayback(0 - 40, false, 40, 0, 1, slow, 3600), { action: 'resync' });
});

test('HLS com menos de 2 s à frente mas readyState 4 já toca (o VHS só baixa mais depois do play)', () => {
  assert.deepEqual(planBufferedPlayback(206.8 - 207, true, 207, 206.8, 1, [{ start: 204, end: 208 }], 3600, 1, 2, 4), { action: 'none' });
});

test('relogio pelo heartbeat: vale a resposta mais rapida', () => {
  const clock = new HeartbeatClock();
  assert.equal(clock.offsetMs, null);
  clock.add(10_000, 5_000, 4_000);
  clock.add(20_000, 15_050, 100);
  assert.equal(clock.offsetMs, 5_000);
  clock.add(30_000, 25_800, 1_600);
  assert.equal(clock.offsetMs, 5_000);
});

test('relogio pelo heartbeat: hora do PC corrigida no meio da sessao recomeca a medida', () => {
  const clock = new HeartbeatClock();
  clock.add(10_000, 10_050, 100);
  clock.add(20_000, 140_100, 200);
  assert.equal(clock.offsetMs, -120_000);
});

test('internet rápida alinha com a sala quando o ponto já está no buffer', () => {
  const fast = [{ start: 0, end: 120 }];
  assert.deepEqual(planBufferedPlayback(10 - 13, true, 13, 10, 1, fast, 3600), { action: 'seek', to: 13 });
  assert.deepEqual(planBufferedPlayback(10 - 10.4, true, 10.4, 10, 1, fast, 3600), { action: 'rate', rate: 1.05 });
  assert.deepEqual(planBufferedPlayback(30 - 30.5, false, 30.5, 30, 1, fast, 3600), { action: 'seek', to: 30.5 });
});

test('formata o relógio', () => {
  assert.equal(formatClock(65), '1:05');
  assert.equal(formatClock(3725), '1:02:05');
  assert.equal(formatClock(NaN), '0:00');
});

test('buffered vazio com readyState alto (MKV no Chromium) nao trava a sala em 0:00', () => {
  // Sala tocando no início: toca daqui, sem esperar um buffer que nunca aparece.
  assert.deepEqual(planBufferedPlayback(0 - 0.2, true, 0.2, 0, 1, [], 7473, 1, 2, 4), { action: 'none' });
  // Sala longe: salta para o ponto da sala (o salto passa a reportar o buffer).
  assert.deepEqual(planBufferedPlayback(0 - 600, true, 600, 0, 1, [], 7473, 1, 2, 4), { action: 'seek', to: 600 });
  // Sem dados de verdade (readyState baixo), continua esperando.
  assert.deepEqual(planBufferedPlayback(0 - 600, true, 600, 0, 1, [], 7473, 1, 2, 1), { action: 'wait' });
});

test('salto de correcao nao entra em perseguicao quando o trecho demora a carregar', () => {
  const base = { playing: true, expected: 600, currentRate: 1, duration: 7473 };
  // Primeiro salto mira à frente pelo tempo medido de carregamento.
  assert.deepEqual(
    guardCorrectionSeek({ action: 'seek', to: 600 }, { ...base, drift: -10, now: 10_000, lastSeekAt: 0, seekLatencyS: 2.6 }),
    { action: 'seek', to: 602.6 },
  );
  // Logo depois de um salto, atraso pequeno acelera em vez de saltar de novo.
  assert.deepEqual(
    guardCorrectionSeek({ action: 'seek', to: 600 }, { ...base, drift: -2.6, now: 12_000, lastSeekAt: 10_000, seekLatencyS: 2.6 }),
    { action: 'rate', rate: 1.1 },
  );
  // Diferença grande (alguém pulou) salta mesmo no intervalo.
  assert.deepEqual(
    guardCorrectionSeek({ action: 'seek', to: 900 }, { ...base, drift: -300, now: 12_000, lastSeekAt: 10_000, seekLatencyS: 0 }),
    { action: 'seek', to: 900 },
  );
  // Pausado não mexe: o salto parado é exato.
  assert.deepEqual(
    guardCorrectionSeek({ action: 'seek', to: 30 }, { ...base, playing: false, drift: -5, now: 12_000, lastSeekAt: 10_000, seekLatencyS: 3 }),
    { action: 'seek', to: 30 },
  );
});

test('relogio da sala: atraso pontual de entrega nao desloca a posicao', () => {
  const filter = new ServerOffsetFilter();
  // Relógio do servidor 1 s à frente; entrega normal leva ~50 ms (RTT 100).
  assert.equal(filter.add(10_000, 9_050, 100), 1_000);
  // Uma mensagem chegou 900 ms atrasada (servidor ocupado): o deslocamento segura.
  assert.equal(filter.add(20_000, 19_950, 100), 1_000);
  assert.equal(filter.add(30_000, 29_050, 100), 1_000);
});

test('relogio da sala: amostras antigas saem da janela', () => {
  const filter = new ServerOffsetFilter(3);
  filter.add(10_000, 9_000, null);
  filter.add(20_000, 19_500, null);
  filter.add(30_000, 29_500, null);
  filter.add(40_000, 39_500, null);
  assert.equal(filter.add(50_000, 49_500, null), 500);
});
