import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followsRoom, pickSubtitleByAudio, probeWindows, PROBE_WINDOW_SECONDS, retimeCues } from './subtitlePick.ts';

const DURATION = 6000;

/** Falas com começo e duração irregulares, sempre as mesmas para a mesma semente. */
function film(seed: number) {
  let state = seed;
  const random = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  const cues: Array<{ start: number; end: number }> = [];
  for (let at = 20; at < DURATION; at += 1 + random() * 9) {
    const end = at + 1 + random() * 3;
    cues.push({ start: at, end });
    at = end;
  }
  return cues;
}

/** Áudio dos trechos lidos: sílabas durante as falas, silêncio fora delas. */
function hear(cues: Array<{ start: number; end: number }>, windows: number[]) {
  const levels = new Map<number, number>();
  for (const from of windows) {
    for (let bin = from * 10; bin < (from + PROBE_WINDOW_SECONDS) * 10; bin += 1) {
      const speaking = cues.some((cue) => bin / 10 >= cue.start && bin / 10 < cue.end);
      levels.set(bin, speaking && bin % 4 !== 0 ? -20 : -45);
    }
  }
  return levels;
}

test('trechos ficam no miolo do filme; video curto nao tem trecho', () => {
  assert.deepEqual(probeWindows(DURATION), [1200, 1920, 2640, 3360, 4080, 4800]);
  assert.deepEqual(probeWindows(900), []);
  assert.deepEqual(probeWindows(Number.NaN), []);
});

test('entre varias candidatas, fica a do video, com o atraso dela', () => {
  const right = film(7);
  const late = right.map((cue) => ({ start: cue.start - 16.2, end: cue.end - 16.2 }));
  const pick = pickSubtitleByAudio(hear(right, probeWindows(DURATION)), [film(99), late, film(1234)]);
  assert.equal(pick?.index, 1);
  assert.ok(Math.abs((pick?.offset ?? 0) - 16.2) <= 0.3, String(pick?.offset));
  assert.equal(pick?.scale, 1);
});

test('nenhuma e do video, ou pouco audio: sem escolha', () => {
  const levels = hear(film(7), probeWindows(DURATION));
  assert.equal(pickSubtitleByAudio(levels, [film(99), film(1234)]), null);
  assert.equal(pickSubtitleByAudio(new Map([...levels].slice(0, 300)), [film(7)]), null);
  assert.equal(pickSubtitleByAudio(levels, []), null);
});

test('sala: outra legenda, outro atraso ou outra velocidade pedem troca; diferenca minima nao', () => {
  const room = { url: 'https://subs.test/a', offset: 16.2, scale: 1 };
  assert.equal(followsRoom({ ...room, offset: 16.4 }, room), true);
  assert.equal(followsRoom({ ...room, url: 'https://subs.test/b' }, room), false);
  assert.equal(followsRoom({ ...room, offset: 0 }, room), false);
  assert.equal(followsRoom({ ...room, scale: 1.04 }, room), false);
  assert.equal(followsRoom(null, room), false);
});

test('tempos novos: atraso e velocidade aplicados, fala antes do comeco sai', () => {
  const cues = [{ start: 1, end: 2, text: 'a' }, { start: 4, end: 6, text: 'b' }, { start: 100, end: 102, text: 'c' }];
  assert.deepEqual(retimeCues(cues, { offset: -5, scale: 1 }), [{ start: 0, end: 1, text: 'b' }, { start: 95, end: 97, text: 'c' }]);
  assert.deepEqual(retimeCues(cues.slice(2), { offset: 2, scale: 0.5 }), [{ start: 52, end: 53, text: 'c' }]);
});
