import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alignSubtitleCues } from './subtitleReference.ts';

/** Falas em intervalos irregulares, como num filme (sorteio fixo). */
function film(count: number, seed = 7): Array<{ start: number; end: number }> {
  let value = seed;
  let at = 30;
  return Array.from({ length: count }, () => {
    value = (value * 48271) % 2147483647;
    at += 1.5 + (value % 9000) / 1000;
    return { start: at, end: at + 1.4 };
  });
}

test('acha o atraso entre a legenda baixada e a do arquivo', () => {
  const reference = film(400);
  const fit = alignSubtitleCues(reference, reference.map((cue) => ({ start: cue.start - 12.3, end: cue.end - 12.3 })));
  assert.equal(fit?.confident, true);
  assert.equal(fit?.scale, 1);
  assert.ok(Math.abs(fit!.offset - 12.3) < 0.05);
});

test('acha a velocidade de uma legenda feita para PAL, com falas a mais e a menos', () => {
  const reference = film(400);
  const scale = 25 / 23.976;
  const other = reference.filter((_, index) => index % 5 !== 0).map((cue, index) => {
    const jitter = ((index * 37) % 20) / 100 - 0.1;
    return { start: (cue.start + jitter - 9.9) / scale, end: (cue.end + jitter - 9.9) / scale };
  });
  const fit = alignSubtitleCues(reference, other);
  assert.equal(fit?.confident, true);
  assert.ok(Math.abs(fit!.scale - scale) < 1e-6);
  assert.ok(Math.abs(fit!.offset - 9.9) < 0.15);
});

test('legenda de outro filme nao passa por sincronizada', () => {
  assert.equal(alignSubtitleCues(film(400), film(400, 99))?.confident, false);
  assert.equal(alignSubtitleCues(film(10), film(400)), null);
});
