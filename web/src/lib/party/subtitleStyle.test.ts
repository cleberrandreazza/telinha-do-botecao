import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_SUBTITLE_STYLE, cssSubtitleStyle, isDefaultSubtitleStyle, mpvSubtitleStyle, parseSubtitleStyle, videojsSubtitleStyle } from './subtitleStyle.ts';

test('aparencia guardada: vazio, quebrado ou fora do limite volta ao padrao campo a campo', () => {
  assert.deepEqual(parseSubtitleStyle(null), DEFAULT_SUBTITLE_STYLE);
  assert.deepEqual(parseSubtitleStyle('{x'), DEFAULT_SUBTITLE_STYLE);
  assert.deepEqual(parseSubtitleStyle('null'), DEFAULT_SUBTITLE_STYLE);
  assert.deepEqual(
    parseSubtitleStyle(JSON.stringify({ color: '#FFE14D', background: 'red', opacity: 9, size: 40 })),
    { color: '#ffe14d', background: null, opacity: 1, size: 2 },
  );
});

test('padrao continua padrao mesmo com outra opacidade guardada e sem fundo', () => {
  assert.equal(isDefaultSubtitleStyle({ ...DEFAULT_SUBTITLE_STYLE, opacity: 1 }), true);
  assert.equal(isDefaultSubtitleStyle({ ...DEFAULT_SUBTITLE_STYLE, size: 1.3 }), false);
});

test('mpv recebe alfa antes da cor, e sem fundo vai nulo', () => {
  assert.deepEqual(mpvSubtitleStyle({ color: '#ffe14d', background: '#000000', opacity: 0.65, size: 1.3 }), { color: '#ffffe14d', background: '#a6000000', scale: 1.3 });
  assert.equal(mpvSubtitleStyle({ ...DEFAULT_SUBTITLE_STYLE, background: '#4a4a4a', opacity: 0 }).background, '#004a4a4a');
  assert.equal(mpvSubtitleStyle(DEFAULT_SUBTITLE_STYLE).background, null);
});

test('navegador: sem fundo fica transparente com contorno', () => {
  assert.deepEqual(videojsSubtitleStyle(DEFAULT_SUBTITLE_STYLE), { color: '#ffffff', backgroundColor: '#000000', backgroundOpacity: '0', fontPercent: 1, edgeStyle: 'uniform' });
  assert.equal(videojsSubtitleStyle({ ...DEFAULT_SUBTITLE_STYLE, background: '#0b2a5b' }).edgeStyle, undefined);
  assert.equal(cssSubtitleStyle({ ...DEFAULT_SUBTITLE_STYLE, background: '#0b2a5b', opacity: 1 }).backgroundColor, 'rgba(11, 42, 91, 1)');
});
