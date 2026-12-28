import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decidePlaybackEnd, endedReportSeq, roomNearPlaybackEnd } from './playbackEnd.ts';

test('reporta o fim com o seq antigo e reenvia uma vez quando a sala alcanca o novo seq', () => {
  // ENDED antes do eco do seek: a sala ainda estava no seq 5.
  assert.equal(endedReportSeq({ roomSeq: 5, roomEnded: false, lastEndedSeq: null }), 5);
  // Eco do party-control chegou: seq 6, ainda playing=true.
  assert.equal(endedReportSeq({ roomSeq: 6, roomEnded: false, lastEndedSeq: 5 }), 6);
  // Ja reenviou para o 6: nao repete no mesmo seq.
  assert.equal(endedReportSeq({ roomSeq: 6, roomEnded: false, lastEndedSeq: 6 }), null);
});

test('nao reporta fim quando a sala ja marcou ended', () => {
  assert.equal(endedReportSeq({ roomSeq: 6, roomEnded: true, lastEndedSeq: 5 }), null);
  assert.equal(endedReportSeq({ roomSeq: 6, roomEnded: true, lastEndedSeq: null }), null);
});

test('so considera perto do fim dentro da margem e nunca no comeco de video curto', () => {
  assert.equal(roomNearPlaybackEnd(99, 100), true);
  assert.equal(roomNearPlaybackEnd(50, 100), false);
  // Video de 1 s: posicao 0 e o comeco (replay), nao o fim.
  assert.equal(roomNearPlaybackEnd(0, 1), false);
  assert.equal(roomNearPlaybackEnd(0.9, 1), true);
  assert.equal(roomNearPlaybackEnd(10, 0), false);
});

test('ENDED com a sala ainda tocando no fim segura e reenvia com o novo seq', () => {
  assert.deepEqual(
    decidePlaybackEnd({
      playerEnded: true,
      roomPlaying: true,
      roomEnded: false,
      roomSeq: 7,
      lastEndedSeq: 6,
      roomPosition: 100,
      duration: 100,
    }),
    { holdPlayer: true, reportSeq: 7 },
  );
});

test('eco do "Ver de novo" perto do inicio nao segura nem encerra a sessao', () => {
  assert.deepEqual(
    decidePlaybackEnd({
      playerEnded: true,
      roomPlaying: true,
      roomEnded: false,
      roomSeq: 7,
      lastEndedSeq: 6,
      roomPosition: 0.1,
      duration: 100,
    }),
    { holdPlayer: false, reportSeq: null },
  );
});

test('seek para o ultimo segundo com a sala pausada reenvia o fim no eco', () => {
  assert.deepEqual(
    decidePlaybackEnd({
      playerEnded: true,
      roomPlaying: false,
      roomEnded: false,
      roomSeq: 7,
      lastEndedSeq: 6,
      roomPosition: 99.2,
      duration: 100,
    }),
    { holdPlayer: false, reportSeq: 7 },
  );
});

test('pausa normal longe do fim nao reenvia nada', () => {
  assert.deepEqual(
    decidePlaybackEnd({
      playerEnded: true,
      roomPlaying: false,
      roomEnded: false,
      roomSeq: 7,
      lastEndedSeq: null,
      roomPosition: 30,
      duration: 100,
    }),
    { holdPlayer: false, reportSeq: null },
  );
});

test('player tocando nao segura nem reenvia', () => {
  assert.deepEqual(
    decidePlaybackEnd({
      playerEnded: false,
      roomPlaying: true,
      roomEnded: false,
      roomSeq: 7,
      lastEndedSeq: null,
      roomPosition: 100,
      duration: 100,
    }),
    { holdPlayer: false, reportSeq: null },
  );
});
