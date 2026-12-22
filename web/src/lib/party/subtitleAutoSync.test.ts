import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import {
  createSpeechTimeline,
  createSubtitleTracker,
  createSubtitleLocker,
  findSubtitleOffset,
  parseSubtitleCues,
  speechBins,
  voiceBandDb,
  type SpeechTimeline,
  type SubtitleCueTime,
} from './subtitleAutoSync.ts';

function must<T>(value: T | null): T {
  if (value === null) throw new Error("resultado nulo");
  return value as T;
}

function prng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function makeCues(seed: number, until = 400): SubtitleCueTime[] {
  const random = prng(seed);
  const cues: SubtitleCueTime[] = [];
  let t = 1;
  while (t < until) {
    const length = 1.2 + random() * 3;
    cues.push({ start: t, end: t + length });
    t += length + 0.4 + random() * 4;
  }
  return cues;
}

const covered = (cues: SubtitleCueTime[], t: number) => cues.some((cue) => t >= cue.start && t < cue.end);

/** Voz sobe e desce (sílabas e pausas curtas); fundo é ruído contínuo. */
const level = (voice: boolean, random: () => number) =>
  voice ? (random() < 0.3 ? -34 : -20) + (random() - 0.5) * 4 : -44 + (random() - 0.5) * 4;

/** Áudio simulado: voz onde a legenda (deslocada por `shift`) marca, com ruído e erros. */
function listen(cues: SubtitleCueTime[], shift: number, from: number, to: number, seed = 7, scale = 1) {
  const random = prng(seed);
  const timeline = createSpeechTimeline();
  for (let t = from; t < to; t += 0.05) {
    let voice = covered(cues, (t - shift) / scale);
    if (random() < 0.08) voice = !voice;
    timeline.addSample(t, level(voice, random));
  }
  return timeline;
}

test('parser le SRT com BOM e virgula', () => {
  const srt = '\uFEFF1\r\n00:00:01,500 --> 00:00:03,250\r\nOla\r\n\r\n2\r\n00:01:02,000 --> 00:01:04,000\r\n<i>Oi</i>\r\n';
  assert.deepEqual(parseSubtitleCues(srt), [{ start: 1.5, end: 3.25 }, { start: 62, end: 64 }]);
});

test('parser le VTT com minutos curtos e ajustes de posicao', () => {
  const vtt = 'WEBVTT\n\n00:05.000 --> 00:07.500 align:start\nA\n\n01:00:00.000 --> 01:00:01.000\nB\n';
  assert.deepEqual(parseSubtitleCues(vtt), [{ start: 5, end: 7.5 }, { start: 3600, end: 3601 }]);
});

test('parser ignora cues invalidos', () => {
  assert.deepEqual(parseSubtitleCues('00:00:05,000 --> 00:00:04,000\nlixo --> nada\n'), []);
});

test('acha legenda atrasada +2,3 s', () => {
  const cues = makeCues(1);
  const result = must(findSubtitleOffset(speechBins(listen(cues, 2.3, 60, 150).levels()), cues));
  assert.ok(Math.abs(result.offset - 2.3) <= 0.1, `offset ${result.offset}`);
  assert.equal(result.scale, 1);
  assert.equal(result.confident, true);
});

test('acha legenda adiantada -7 s', () => {
  const cues = makeCues(2);
  const result = must(findSubtitleOffset(speechBins(listen(cues, -7, 100, 190, 11).levels()), cues));
  assert.ok(Math.abs(result.offset + 7) <= 0.1, `offset ${result.offset}`);
  assert.equal(result.confident, true);
});

test('legenda de outro filme nao da confianca', () => {
  for (const [audioSeed, otherSeed] of [[3, 99], [3, 98], [3, 97], [6, 50], [8, 51]]) {
    const result = must(findSubtitleOffset(speechBins(listen(makeCues(audioSeed), 0, 60, 150).levels()), makeCues(otherSeed)));
    assert.equal(result.confident, false, `seeds ${audioSeed}/${otherSeed}`);
  }
});

test('poucas falas na janela nao da confianca', () => {
  const cues = makeCues(4).slice(0, 3);
  const result = must(findSubtitleOffset(speechBins(listen(cues, 1, 0, 40).levels()), cues));
  assert.equal(result.confident, false);
});

test('seek para tras e pausa nao duplicam caixas', () => {
  const timeline = createSpeechTimeline();
  for (let t = 10; t < 20; t += 0.05) timeline.addSample(t, -30);
  for (let t = 10; t < 20; t += 0.05) timeline.addSample(t, -30);
  for (let i = 0; i < 50; i += 1) timeline.addSample(15, -30);
  assert.equal(timeline.heardSeconds(), 10);
});

test('nivel ausente nao vira silencio', () => {
  const timeline = createSpeechTimeline();
  timeline.addSample(1, null);
  timeline.addSample(2, Number.NEGATIVE_INFINITY);
  assert.equal(timeline.heardSeconds(), 0);
  assert.equal(findSubtitleOffset(speechBins(timeline.levels()), makeCues(5)), null);
});

test('nivel da faixa da voz ignora graves e agudos', () => {
  // 48 kHz, fft 2048: caixa de 23,4 Hz. Só a faixa 300–3400 Hz conta.
  const spectrum = new Array(1024).fill(-100);
  for (let i = 0; i < 12; i += 1) spectrum[i] = 0;
  for (let i = 200; i < 1024; i += 1) spectrum[i] = 0;
  const quiet = voiceBandDb(spectrum, 48000, 2048);
  assert.ok(quiet !== null && Math.abs(quiet + 100) < 0.01);
  for (let i = 13; i <= 145; i += 1) spectrum[i] = -20;
  const loud = voiceBandDb(spectrum, 48000, 2048);
  assert.ok(loud !== null && Math.abs(loud + 20) < 0.01);
});

test('espectro todo em silencio digital vira nulo', () => {
  assert.equal(voiceBandDb(new Array(1024).fill(Number.NEGATIVE_INFINITY), 48000, 2048), null);
});

test('legenda feita para 25 fps num arquivo 23,976 acha a escala', () => {
  const scale = 25 / 23.976;
  const cues = makeCues(12, 900);
  // Ouvido aos 10 min: sem a escala, a legenda ja estaria ~25 s fora e escorregando.
  const result = must(findSubtitleOffset(speechBins(listen(cues, 0.4, 600, 690, 5, scale).levels()), cues));
  assert.ok(Math.abs(result.scale - scale) < 1e-9, `scale ${result.scale}`);
  assert.ok(Math.abs(result.offset - 0.4) <= 0.1, `offset ${result.offset}`);
  assert.equal(result.confident, true);
});

test('legenda de 23,976 num arquivo 25 acha a escala inversa', () => {
  const scale = 23.976 / 25;
  const cues = makeCues(13, 900);
  const result = must(findSubtitleOffset(speechBins(listen(cues, -1.2, 500, 590, 9, scale).levels()), cues));
  assert.ok(Math.abs(result.scale - scale) < 1e-9, `scale ${result.scale}`);
  assert.ok(Math.abs(result.offset + 1.2) <= 0.1, `offset ${result.offset}`);
  assert.equal(result.confident, true);
});

/** Escuta contínua com deslocamento que muda ao longo do filme. */
function listenInto(timeline: SpeechTimeline, cues: SubtitleCueTime[], shiftAt: (t: number) => number, from: number, to: number, seed: number) {
  const random = prng(seed);
  for (let t = from; t < to; t += 0.05) {
    let voice = covered(cues, t - shiftAt(t));
    if (random() < 0.08) voice = !voice;
    timeline.addSample(t, level(voice, random));
  }
}

/** Tenta travar a cada 3 s ouvidos, como o hook; devolve quando travou. */
function lockTime(audio: SubtitleCueTime[], subs: SubtitleCueTime[], shift: number, seed: number, until = 60) {
  const timeline = createSpeechTimeline();
  const locker = createSubtitleLocker();
  for (let heard = 15; heard <= until; heard += 3) {
    listenInto(timeline, audio, () => shift, 200 + heard - 3 * (heard > 15 ? 1 : 5), 200 + heard, seed + heard);
    const result = locker.attempt(timeline, subs);
    if (result) return { heard, result };
  }
  return null;
}

test('trava rapido (mediana ate 36 s de fala), sempre no ajuste certo', () => {
  const times: number[] = [];
  for (let seed = 1; seed <= 20; seed += 1) {
    const cues = makeCues(seed, 600);
    const lock = lockTime(cues, cues, 4.2, seed);
    if (!lock) throw new Error(`seed ${seed} nao travou`);
    assert.ok(lock.heard <= 60, `seed ${seed} demorou ${lock.heard}s`);
    assert.ok(Math.abs(lock.result.offset - 4.2) <= 0.15, `seed ${seed} offset ${lock.result.offset}`);
    times.push(lock.heard);
  }
  times.sort((x, y) => x - y);
  assert.ok(times[times.length >> 1] <= 36, `mediana ${times[times.length >> 1]}s`);
});

test('nao trava cedo antes de 15 s', () => {
  const cues = makeCues(2, 600);
  assert.equal(createSubtitleLocker().attempt(listen(cues, 1, 200, 210, 2), cues), null);
});

test('legenda de outro filme quase nunca trava', () => {
  let locks = 0;
  for (let seed = 1; seed <= 20; seed += 1) {
    if (lockTime(makeCues(seed, 600), makeCues(seed + 500, 600), 0, seed)) locks += 1;
  }
  assert.ok(locks <= 1, `${locks} de 20 travaram`);
});

test('busca em duas etapas da o mesmo vencedor da busca completa', () => {
  for (const [seed, shift] of [[41, 2.3], [42, -11.7], [43, 37.4]]) {
    const cues = makeCues(seed, 600);
    const bins = speechBins(listen(cues, shift, 150, 240, seed).levels());
    const fast = must(findSubtitleOffset(bins, cues, { coarse: true }));
    const full = must(findSubtitleOffset(bins, cues, { coarse: false }));
    assert.equal(fast.offset, full.offset, `seed ${seed}`);
    assert.equal(fast.scale, full.scale, `seed ${seed}`);
  }
});

test('janela dos ultimos segundos ouvidos segue a ordem de escuta, nao o filme', () => {
  const timeline = createSpeechTimeline();
  for (let t = 500; t < 520; t += 0.1) timeline.addSample(t, -30);
  for (let t = 100; t < 110; t += 0.1) timeline.addSample(t, -30);
  const recent = [...timeline.levels(10).keys()];
  assert.ok(recent.every((bin) => bin >= 1000 && bin < 1100), 'so a escuta mais recente');
  assert.equal(timeline.levels().size, 300);
});

test('acompanhamento pega mudanca brusca de +3 s com duas estimativas', () => {
  const cues = makeCues(51, 900);
  const timeline = createSpeechTimeline();
  const tracker = createSubtitleTracker({ offset: 0, scale: 1 });
  listenInto(timeline, cues, () => 0, 100, 220, 1);
  assert.equal(tracker.update(timeline, cues, false), null);
  listenInto(timeline, cues, () => 3, 220, 340, 2);
  assert.equal(tracker.update(timeline, cues, false), null, '1a estimativa so fica pendente');
  listenInto(timeline, cues, () => 3, 340, 350, 3);
  const next = tracker.update(timeline, cues, false);
  assert.ok(next && Math.abs(next.offset - 3) <= 0.1, `next ${JSON.stringify(next)}`);
});

test('acompanhamento segue deriva lenta', () => {
  const cues = makeCues(52, 1300);
  const timeline = createSpeechTimeline();
  const drift = (t: number) => 0.1 * (t / 60);
  const tracker = createSubtitleTracker({ offset: 0, scale: 1 });
  for (let t = 0; t < 1200; t += 10) {
    listenInto(timeline, cues, drift, t, t + 10, t + 7);
    tracker.update(timeline, cues, false);
  }
  const applied = tracker.applied();
  assert.ok(Math.abs(applied.offset - drift(1200)) <= 0.6, `applied ${applied.offset} esperado ~${drift(1200)}`);
});

test('acompanhamento nao oscila com ruido', () => {
  const cues = makeCues(53, 900);
  const timeline = createSpeechTimeline();
  const tracker = createSubtitleTracker({ offset: 1.5, scale: 1 });
  let changes = 0;
  for (let t = 100; t < 700; t += 10) {
    listenInto(timeline, cues, () => 1.5, t, t + 10, t);
    if (tracker.update(timeline, cues, t % 60 === 0)) changes += 1;
  }
  assert.equal(changes, 0);
});

// Áudio real (fixture: níveis em dB e tempos das falas, sem texto). A regra antiga, calibrada
// só em simulação, nunca travava aqui; a música alta derrubava o detector de piso global.
const real = JSON.parse(readFileSync(new URL('./fixtures/subtitleAutoSyncRealAudio.json', import.meta.url), 'utf8')) as {
  levels: Array<number | null>;
  synced: Array<[number, number]>;
  pal: Array<[number, number]>;
};
const realCues = (pairs: Array<[number, number]>, shift = 0) => pairs.map(([start, end]) => ({ start: start + shift, end: end + shift }));

/** Ouve o filme real a partir de `from` (s), tentando travar a cada 3 s como o hook. */
function realLock(cues: SubtitleCueTime[], from = 0) {
  const timeline = createSpeechTimeline();
  const locker = createSubtitleLocker();
  let next = 15;
  for (let i = Math.round(from * 10); i < real.levels.length; i += 1) {
    timeline.addSample(i / 10, real.levels[i]);
    const heard = timeline.heardSeconds();
    if (heard < next) continue;
    next = heard + 3;
    const result = locker.attempt(timeline, cues);
    if (result) return { heard, result };
  }
  return null;
}

test('audio real: legenda sincronizada trava em +0 s em ate 150 s', () => {
  const lock = must(realLock(realCues(real.synced)));
  assert.ok(lock.heard <= 150, `demorou ${lock.heard}s`);
  assert.ok(Math.abs(lock.result.offset) <= 0.3, `offset ${lock.result.offset}`);
  assert.equal(lock.result.scale, 1);
});

test('audio real: legenda de 25 fps trava com a escala e +3 s em ate 150 s', () => {
  const lock = must(realLock(realCues(real.pal)));
  assert.ok(lock.heard <= 150, `demorou ${lock.heard}s`);
  assert.ok(Math.abs(lock.result.scale - 25 / 23.976) < 0.002, `escala ${lock.result.scale}`);
  assert.ok(Math.abs(lock.result.offset - 3.1) <= 0.5, `offset ${lock.result.offset}`);
});

test('audio real: legenda fora do filme nunca trava', () => {
  for (const cues of [realCues(real.synced, 300), realCues(real.pal, 300), realCues(real.pal, -400).filter((cue) => cue.start > 0)]) {
    assert.equal(realLock(cues), null);
  }
});

test('audio real: musica alta do casamento nao derruba o resultado', () => {
  const bins = speechBins(new Map(real.levels.flatMap((value, i) => (value === null ? [] : [[i, value] as [number, number]]))));
  const result = must(findSubtitleOffset(bins, realCues(real.synced)));
  assert.ok(result.confident);
  assert.ok(Math.abs(result.offset) <= 0.3 && result.scale === 1, `${result.offset}@${result.scale}`);
});

test('escuta acumulada trava de uma vez ao ligar a chave', () => {
  const timeline = createSpeechTimeline();
  real.levels.forEach((value, i) => timeline.addSample(i / 10, value));
  const result = must(createSubtitleLocker().attempt(timeline, realCues(real.pal)));
  assert.ok(Math.abs(result.offset - 3.1) <= 0.5);
});

// 2º filme real, medido pelo mpv do app com o mesmo filtro (abre com ~5 min quase sem falas).
const real2 = JSON.parse(readFileSync(new URL('./fixtures/subtitleAutoSyncRealAudio2.json', import.meta.url), 'utf8')) as {
  levels: Array<number | null>;
  subtitles: Array<{ cues: Array<[number, number]>; offset: number; scale: number }>;
};

/** Como a leitura adiantada: lotes de ~25 s de filme, uma tentativa por lote. */
function scanLock(levels: Array<number | null>, cues: SubtitleCueTime[], limitSeconds = 600) {
  const timeline = createSpeechTimeline();
  const locker = createSubtitleLocker();
  for (let i = 0; i < Math.min(levels.length, limitSeconds * 10); i += 1) {
    timeline.addSample(i / 10, levels[i]);
    if ((i + 1) % 250 !== 0) continue;
    const result = locker.attempt(timeline, cues);
    if (result) return { heard: timeline.heardSeconds(), result };
  }
  return null;
}

test('audio real 2: leitura adiantada de 15 min trava as 4 legendas no ajuste certo', () => {
  for (const [index, subtitle] of real2.subtitles.entries()) {
    const lock = scanLock(real2.levels, realCues(subtitle.cues), 900);
    if (!lock) throw new Error(`legenda ${index} nao travou em 15 min`);
    assert.ok(Math.abs(lock.result.offset - subtitle.offset) <= 0.8, `legenda ${index}: ${lock.result.offset}`);
    assert.ok(Math.abs(lock.result.scale - subtitle.scale) < 0.003, `legenda ${index}: escala ${lock.result.scale}`);
  }
});

test('audio real 2: legenda fora do filme nunca trava', () => {
  for (const subtitle of real2.subtitles) {
    for (const shift of [300, -300]) {
      const cues = realCues(subtitle.cues, shift).filter((cue) => cue.start > 0);
      assert.equal(scanLock(real2.levels, cues, 1000), null, `deslocada ${shift}`);
    }
  }
});

test('audio real 1: leitura adiantada trava a legenda de 25 fps', () => {
  const lock = must(scanLock(real.levels, realCues(real.pal)));
  assert.ok(Math.abs(lock.result.offset - 3.1) <= 0.5 && Math.abs(lock.result.scale - 25 / 23.976) < 0.002);
});
