import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeEndOf, nativeStartPosition, noteNativeSeekLanded, planNativeMpvSync, type NativeSyncInput } from './nativeMpvSync.ts';

const base: NativeSyncInput = {
  playing: true,
  ended: false,
  timePos: 100,
  duration: 7_200,
  buffering: false,
  paused: false,
  expected: 100,
  now: 100_000,
  lastSeekAt: 0,
  lastSeekTarget: null,
  seekLatencyS: 0,
  currentSpeed: 1,
  baseRate: 1,
};

test('mpv alinhado com a sala nao faz nada', () => {
  assert.deepEqual(planNativeMpvSync(base), { pause: null, seek: null, speed: null });
});

test('sala pausada: quem entrou atrasado vai para a posicao da sala', () => {
  const plan = planNativeMpvSync({ ...base, playing: false, paused: true, timePos: 0, expected: 2_700 });
  assert.deepEqual(plan, { pause: null, seek: 2_700, speed: null });
});

test('sala pausada: nao repete o mesmo seek enquanto o mpv ainda nao chegou', () => {
  const plan = planNativeMpvSync({
    ...base, playing: false, paused: true, timePos: 0, expected: 2_700, lastSeekAt: 99_000, lastSeekTarget: 2_700,
  });
  assert.equal(plan.seek, null);
});

test('sala pausada e mpv tocando: pausa', () => {
  const plan = planNativeMpvSync({ ...base, playing: false, paused: false });
  assert.equal(plan.pause, true);
});

test('sala tocando e mpv pausado: solta o pause', () => {
  const plan = planNativeMpvSync({ ...base, paused: true });
  assert.equal(plan.pause, false);
});

test('deriva pequena tocando: acelera ou freia de leve, sem seek', () => {
  assert.deepEqual(planNativeMpvSync({ ...base, timePos: 99.4 }), { pause: null, seek: null, speed: 1.05 });
  assert.deepEqual(planNativeMpvSync({ ...base, timePos: 100.6 }), { pause: null, seek: null, speed: 0.95 });
});

test('alinhado de novo: volta a velocidade da sala', () => {
  assert.deepEqual(planNativeMpvSync({ ...base, currentSpeed: 1.05, timePos: 100.05 }), { pause: null, seek: null, speed: 1 });
});

test('deriva grande tocando: seek mirando a frente pelo tempo medido de carregar', () => {
  const plan = planNativeMpvSync({ ...base, timePos: 50, seekLatencyS: 2 });
  assert.equal(plan.seek, 102);
});

test('logo depois de um seek nao persegue a sala: acelera', () => {
  const plan = planNativeMpvSync({ ...base, timePos: 97, lastSeekAt: 98_000, lastSeekTarget: 100 });
  assert.equal(plan.seek, null);
  assert.equal(plan.speed, 1.1);
});

test('carregando (torrent sem dados) nao corrige posicao', () => {
  const plan = planNativeMpvSync({ ...base, buffering: true, timePos: 10 });
  assert.equal(plan.seek, null);
  assert.equal(plan.speed, null);
});

test('arquivo ainda abrindo (sem duracao): so cuida do pause', () => {
  const plan = planNativeMpvSync({ ...base, duration: null, timePos: null, paused: true });
  assert.deepEqual(plan, { pause: false, seek: null, speed: null });
});

test('sessao terminada: pausa e nao busca', () => {
  const plan = planNativeMpvSync({ ...base, ended: true, timePos: 7_200, expected: 7_000 });
  assert.deepEqual(plan, { pause: true, seek: null, speed: null });
});

test('seek alem do fim fica no fim', () => {
  const plan = planNativeMpvSync({ ...base, timePos: 10, expected: 7_199, seekLatencyS: 4 });
  assert.equal(plan.seek, 7_200);
});

test('mede quanto o seek levou quando o mpv volta a tocar no ponto', () => {
  assert.equal(noteNativeSeekLanded({ startedAt: 1_000, target: 50 }, { timePos: 50.2, buffering: false }, 3_000, 0), 2);
  assert.equal(noteNativeSeekLanded({ startedAt: 1_000, target: 50 }, { timePos: 50.2, buffering: false }, 3_000, 4), 3);
  assert.equal(noteNativeSeekLanded({ startedAt: 1_000, target: 50 }, { timePos: 10, buffering: false }, 3_000, 0), null);
  assert.equal(noteNativeSeekLanded({ startedAt: 1_000, target: 50 }, { timePos: 50.2, buffering: true }, 3_000, 0), null);
});

test('abre ja no ponto da sala, com folga se ela esta tocando', () => {
  assert.equal(nativeStartPosition({ playing: true, ended: false, expected: 600, baseRate: 1 }), 602);
  assert.equal(nativeStartPosition({ playing: false, ended: false, expected: 600, baseRate: 1 }), 600);
  assert.equal(nativeStartPosition({ playing: true, ended: false, expected: 0.4, baseRate: 1 }), null);
  assert.equal(nativeStartPosition({ playing: false, ended: true, expected: 7_200, baseRate: 1 }), null);
});

test('chegou antes da sala: espera parado, sem saltar de volta', () => {
  const ahead = { ...base, timePos: 112, lastSeekAt: 90_000, lastSeekTarget: 112 };
  assert.deepEqual(planNativeMpvSync(ahead), { pause: true, seek: null, speed: null });
  assert.deepEqual(planNativeMpvSync({ ...ahead, paused: true }), { pause: null, seek: null, speed: null });
  assert.deepEqual(planNativeMpvSync({ ...ahead, paused: true, expected: 111.9 }), { pause: false, seek: null, speed: null });
});

test('seek ainda carregando: so repete se a sala mudou de ponto', () => {
  const loading = { ...base, buffering: true, timePos: 100, lastSeekTarget: 100, lastSeekAt: 80_000 };
  assert.equal(planNativeMpvSync({ ...loading, expected: 119 }).seek, null);
  assert.equal(planNativeMpvSync({ ...loading, expected: 900 }).seek, 900);
  assert.equal(planNativeMpvSync({ ...loading, expected: 20 }).seek, 20);
});

test('sala pausada: seek demorado nao e repetido enquanto carrega', () => {
  const plan = planNativeMpvSync({ ...base, playing: false, paused: true, buffering: true, timePos: 0, expected: 2_700, lastSeekAt: 40_000, lastSeekTarget: 2_700 });
  assert.equal(plan.seek, null);
});

test('ponto da sala ja baixado: salta na hora e sem folga', () => {
  const plan = planNativeMpvSync({ ...base, timePos: 94, cacheEnd: 160, seekLatencyS: 6, lastSeekAt: 99_000, lastSeekTarget: 94 });
  assert.equal(plan.seek, 100);
});

test('leitura cortada no meio do filme nao e fim', () => {
  // Caso real: torrent parado por 120 s aos 10 min de um filme de 107 min.
  assert.equal(nativeEndOf({ eof_reached: true, time_pos: 600, duration: 6_442 }, 601), 'cut');
  assert.equal(nativeEndOf({ eof_reached: false, time_pos: 600, duration: 6_442 }, 601), 'none');
});

test('fim de verdade continua valendo', () => {
  assert.equal(nativeEndOf({ eof_reached: true, time_pos: 6_441.9, duration: 6_442 }, 6_442), 'ended');
  // Vídeo que acaba alguns segundos antes da duração declarada.
  assert.equal(nativeEndOf({ eof_reached: true, time_pos: 6_400, duration: 6_442 }, 6_400), 'ended');
  // Duração declarada muito maior que o conteúdo: vale quando a sala chega ao fim.
  assert.equal(nativeEndOf({ eof_reached: true, time_pos: 6_000, duration: 6_442 }, 6_442), 'ended');
  assert.equal(nativeEndOf({ eof_reached: true, time_pos: 30, duration: null }, 30), 'ended');
});

test('o mpv pula o tempo para o fim quando a fonte falha: nao e o fim do filme', () => {
  const jumped = { eof_reached: true, time_pos: 7_200, duration: 7_200 };
  assert.equal(nativeEndOf(jumped, 2_702, 2_700), 'cut');
  assert.equal(nativeEndOf({ eof_reached: true, time_pos: null, duration: null }, 0, null), 'cut');
  // Seek ainda a caminho: não há posição tocada, vale só o ponto da sala.
  assert.equal(nativeEndOf(jumped, 2_702, null), 'cut');
  assert.equal(nativeEndOf(jumped, 2_702, 7_199), 'ended');
  assert.equal(nativeEndOf(jumped, 7_195, null), 'ended');
});
