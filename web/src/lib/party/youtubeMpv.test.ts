import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  YOUTUBE_MPV_KEY,
  YOUTUBE_MPV_OPEN_LIMIT_MS,
  YOUTUBE_MPV_PREPARE_LIMIT_MS,
  YOUTUBE_MPV_PREPARE_RETRY_MS,
  createYouTubeMpvGate,
  youtubeMpvEnabled,
  youtubeMpvFailureCode,
  youtubeMpvMaxHeight,
  youtubeMpvRetryable,
  youtubeMpvSource,
  youtubeMpvVideoId,
} from './youtubeMpv.ts';

const storageWith = (value: string | null) => ({
  getItem: (key: string) => {
    assert.equal(key, YOUTUBE_MPV_KEY);
    return value;
  },
});

const brokenStorage = {
  getItem: (): string | null => {
    throw new Error('armazenamento bloqueado');
  },
};

const ID = 'dQw4w9WgXcQ';
const OTHER = 'aqz-KE-bpKQ';

test('o mpv do YouTube liga por padrao no Windows desktop e so o off desliga', () => {
  assert.equal(youtubeMpvEnabled(true, storageWith(null)), true);
  assert.equal(youtubeMpvEnabled(true, storageWith('on')), true);
  assert.equal(youtubeMpvEnabled(true, storageWith('off')), false);
});

test('fora do Windows desktop o YouTube nunca vai ao mpv', () => {
  assert.equal(youtubeMpvEnabled(false, storageWith(null)), false);
  assert.equal(youtubeMpvEnabled(false, storageWith('on')), false);
});

test('storage bloqueado mantem o padrao (ligado)', () => {
  assert.equal(youtubeMpvEnabled(true, brokenStorage), true);
});

test('o source do YouTube vai e volta pelo id, e outros sources ficam de fora', () => {
  assert.equal(youtubeMpvSource(ID), `youtube:${ID}`);
  assert.equal(youtubeMpvVideoId(`youtube:${ID}`), ID);
  assert.equal(youtubeMpvVideoId('http://127.0.0.1:9000/video.mkv'), null);
  assert.equal(youtubeMpvVideoId('youtube:curto'), null);
  assert.equal(youtubeMpvVideoId('youtube:com espaco!!'), null);
});

test('a altura pedida e o menor degrau que cobre o monitor, entre 1080 e 2160', () => {
  assert.equal(youtubeMpvMaxHeight(768), 1080);
  assert.equal(youtubeMpvMaxHeight(1080), 1080);
  assert.equal(youtubeMpvMaxHeight(1081), 1440);
  assert.equal(youtubeMpvMaxHeight(1440), 1440);
  assert.equal(youtubeMpvMaxHeight(1600), 2160);
  assert.equal(youtubeMpvMaxHeight(4320), 2160);
  assert.equal(youtubeMpvMaxHeight(Number.NaN), 1080);
});

test('o codigo de rejeicao do Rust passa como esta; o resto vira falha', () => {
  assert.equal(youtubeMpvFailureCode('robo'), 'robo');
  assert.equal(youtubeMpvFailureCode('sem-ferramenta'), 'sem-ferramenta');
  assert.equal(youtubeMpvFailureCode(new Error('x')), 'falha');
  assert.equal(youtubeMpvFailureCode(''), 'falha');
});

test('a abertura tem 12 s antes de trocar para o player oficial', () => {
  assert.equal(YOUTUBE_MPV_OPEN_LIMIT_MS, 12_000);
});

test('primeira vez: espera o yt-dlp baixar antes de trocar para o player oficial', () => {
  assert.equal(YOUTUBE_MPV_PREPARE_LIMIT_MS, 90_000);
  assert.equal(YOUTUBE_MPV_PREPARE_RETRY_MS, 1_000);
  assert.equal(youtubeMpvRetryable('baixando'), true);
  assert.equal(youtubeMpvRetryable('tempo'), true);
  for (const code of ['robo', 'limite', 'sem-ferramenta', 'live', 'falha', 'recusado', '']) {
    assert.equal(youtubeMpvRetryable(code), false, code);
  }
});

test('live nunca tenta o mpv', () => {
  const gate = createYouTubeMpvGate(() => 0);
  assert.equal(gate.wantsMpv({ videoId: ID, live: true }), false);
  assert.equal(gate.wantsMpv({ videoId: ID }), true);
});

test('o video que caiu para o oficial nao volta ao mpv nesta execucao; os outros seguem', () => {
  const gate = createYouTubeMpvGate(() => 0);
  gate.failed(ID, 'falha');
  assert.equal(gate.wantsMpv({ videoId: ID }), false);
  assert.equal(gate.wantsMpv({ videoId: OTHER }), true);
});

test('robo ou limite bloqueiam todos os videos por 10 min', () => {
  let clock = 1_000;
  const gate = createYouTubeMpvGate(() => clock);
  gate.failed(ID, 'robo');
  assert.equal(gate.wantsMpv({ videoId: OTHER }), false);
  clock += 9 * 60_000 + 59_999;
  assert.equal(gate.wantsMpv({ videoId: OTHER }), false);
  clock += 1;
  assert.equal(gate.wantsMpv({ videoId: OTHER }), true);

  const limited = createYouTubeMpvGate(() => 0);
  limited.failed(ID, 'limite');
  assert.equal(limited.wantsMpv({ videoId: OTHER }), false);
});

test('sem-ferramenta bloqueia todos os videos por 10 min, como robo e limite', () => {
  let clock = 0;
  const gate = createYouTubeMpvGate(() => clock);
  gate.failed(ID, 'sem-ferramenta');
  assert.equal(gate.wantsMpv({ videoId: OTHER }), false);
  clock += 9 * 60_000 + 59_999;
  assert.equal(gate.wantsMpv({ videoId: OTHER }), false);
  clock += 1;
  assert.equal(gate.wantsMpv({ videoId: OTHER }), true);
});

test('baixando so marca o video que pediu; os outros seguem sem bloqueio', () => {
  const gate = createYouTubeMpvGate(() => 0);
  gate.failed(ID, 'baixando');
  assert.equal(gate.wantsMpv({ videoId: ID }), false);
  assert.equal(gate.wantsMpv({ videoId: OTHER }), true);
});
