import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isYouTubeUrl, parseYouTubeVideoId, titleExposesYouTubeId, titleFromYouTubeOEmbed, titleNeedsYouTubeLookup, youtubeAtLiveEdge, youtubeBroadcastIsLive, youtubeDisplayTitle, youtubeEmbedHost, youtubeEmbedUrl, youtubeLiveHead, youtubeLiveShouldTakeEdge, youtubePartySource, youtubePosterUrl, youtubeRoomFollowsLiveEdge, youtubeThumbSources, youtubeVideoIdFromPoster, YOUTUBE_UNTITLED } from './youtube.ts';

const ID = 'dQw4w9WgXcQ';

test('parseYouTubeVideoId aceita formatos conhecidos de vídeo', () => {
  for (const url of [
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com/watch?feature=share&v=${ID}`,
    `https://youtu.be/${ID}?si=abc`,
    `https://m.youtube.com/shorts/${ID}`,
    `https://youtube.com/live/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
  ]) {
    assert.equal(parseYouTubeVideoId(url), ID, url);
  }
});

test('parseYouTubeVideoId recusa playlists, IDs inválidos e domínios falsos', () => {
  for (const url of [
    'https://youtube.com/playlist?list=PL123',
    `https://youtube.com/watch?v=${ID}x`,
    `https://youtube.com.evil.test/watch?v=${ID}`,
    'javascript:alert(1)',
    'https://youtu.be/',
    `https://vimeo.com/${ID}`,
  ]) {
    assert.equal(parseYouTubeVideoId(url), null, url);
  }
});

test('identifica domínio YouTube mesmo quando o link é playlist', () => {
  assert.equal(isYouTubeUrl('https://www.youtube.com/playlist?list=PL123'), true);
  assert.equal(isYouTubeUrl('https://example.com/video'), false);
});

test('cria fonte limpa sem guardar o link inteiro', () => {
  assert.deepEqual(youtubePartySource(`https://youtu.be/${ID}?si=secret`, ' Trailer '), {
    kind: 'youtube',
    title: 'Trailer',
    videoId: ID,
  });
});

test('título automático não inclui o ID do vídeo', () => {
  const source = youtubePartySource(`https://youtu.be/${ID}`);
  assert.equal(source?.title, YOUTUBE_UNTITLED);
  assert.equal(source?.title.includes(ID), false);
  assert.equal(youtubePartySource(`https://youtu.be/${ID}`, `YouTube · ${ID}`)?.title, YOUTUBE_UNTITLED);
  assert.equal(titleExposesYouTubeId(`YouTube · ${ID}`, ID), true);
  assert.equal(titleExposesYouTubeId('Never Gonna Give You Up', ID), false);
  assert.equal(titleNeedsYouTubeLookup(YOUTUBE_UNTITLED, ID), true);
  assert.equal(titleNeedsYouTubeLookup('Never Gonna Give You Up', ID), false);
});

test('cada lugar pede o quadro no tamanho que o YouTube publica', () => {
  assert.equal(youtubePosterUrl(ID), `https://i.ytimg.com/vi/${ID}/hq720.jpg`);
  assert.equal(youtubePosterUrl('curto'), null);
  assert.equal(youtubeVideoIdFromPoster(`https://i.ytimg.com/vi/${ID}/hqdefault.jpg`), ID);
  assert.equal(youtubeVideoIdFromPoster(`https://img.youtube.com/vi/${ID}/mqdefault.jpg`), ID);
  assert.equal(youtubeVideoIdFromPoster('data:image/jpeg;base64,abc'), null);
  assert.deepEqual(youtubeThumbSources(`https://i.ytimg.com/vi/${ID}/hqdefault.jpg`, ID, 'hero'), [
    `https://i.ytimg.com/vi/${ID}/maxresdefault.jpg`,
    `https://i.ytimg.com/vi/${ID}/hq720.jpg`,
    `https://i.ytimg.com/vi/${ID}/sddefault.jpg`,
    `https://i.ytimg.com/vi/${ID}/hqdefault.jpg`,
  ]);
  assert.deepEqual(youtubeThumbSources(undefined, ID, 'card'), [
    `https://i.ytimg.com/vi/${ID}/maxresdefault.jpg`,
    `https://i.ytimg.com/vi/${ID}/hq720.jpg`,
    `https://i.ytimg.com/vi/${ID}/sddefault.jpg`,
    `https://i.ytimg.com/vi/${ID}/hqdefault.jpg`,
  ]);
  assert.deepEqual(youtubeThumbSources('https://cdn.test/capa.jpg', ID, 'hero'), ['https://cdn.test/capa.jpg']);
});

test('o app pede o embed ao YouTube com origem e referenciador', () => {
  assert.equal(youtubeEmbedHost(false), 'https://www.youtube-nocookie.com');
  assert.equal(youtubeEmbedHost(true), 'https://www.youtube.com');
  const web = new URL(youtubeEmbedUrl(ID, { origin: 'http://localhost:3000', pageUrl: 'http://localhost:3000/', desktop: false }));
  assert.equal(web.hostname, 'www.youtube-nocookie.com');
  assert.equal(web.searchParams.get('origin'), 'http://localhost:3000');
  assert.equal(web.searchParams.get('widget_referrer'), null);
  const app = new URL(youtubeEmbedUrl(ID, { origin: 'http://localhost:3000', pageUrl: 'http://localhost:3000/', desktop: true }));
  assert.equal(app.hostname, 'www.youtube.com');
  assert.equal(app.searchParams.get('origin'), 'http://localhost:3000');
  assert.equal(app.searchParams.get('widget_referrer'), 'http://localhost:3000/');
  assert.equal(app.searchParams.get('controls'), '0');
  assert.equal(app.pathname.includes(ID), true);
  assert.equal(app.searchParams.get('enablejsapi'), '1');
});

test('live do YouTube abre na borda e a etiqueta só fica ativa quando está sincronizada', () => {
  assert.equal(youtubeBroadcastIsLive({ isLive: true }), true);
  assert.equal(youtubeBroadcastIsLive({ isLive: 1 }), true);
  assert.equal(youtubeBroadcastIsLive({ isLive: false }), false);
  assert.equal(youtubeBroadcastIsLive(null), false);
  assert.equal(youtubeAtLiveEdge(8480, 8490), true);
  assert.equal(youtubeAtLiveEdge(4947, 8490), false);
  assert.equal(youtubeRoomFollowsLiveEdge(8488, 8490), true);
  assert.equal(youtubeLiveShouldTakeEdge({ live: true, booted: false, duration: 8490, position: 0, expected: 4947 }), true);
  assert.equal(youtubeLiveShouldTakeEdge({ live: true, booted: false, duration: 8490, position: 1800, expected: 1800 }), false);
  assert.equal(youtubeLiveShouldTakeEdge({ live: true, booted: true, duration: 8490, position: 0, expected: 4947 }), false);
  assert.equal(youtubeLiveShouldTakeEdge({ live: false, booted: false, duration: 200, position: 0, expected: 0 }), false);
});

test('oEmbed vira o título e o ID fica de fora da tela', () => {
  assert.equal(titleFromYouTubeOEmbed({ title: ' Never Gonna Give You Up ' }, ID), 'Never Gonna Give You Up');
  assert.equal(titleFromYouTubeOEmbed({ title: `YouTube · ${ID}` }, ID), YOUTUBE_UNTITLED);
  assert.equal(youtubeDisplayTitle(`YouTube · ${ID}`, ID), YOUTUBE_UNTITLED);
  assert.equal(youtubeDisplayTitle('Trailer', ID), 'Trailer');
});

test('live: corrige a posição só fora do carregamento e com intervalo entre pulos', async () => {
  const { youtubeLiveMayReseek, YOUTUBE_LIVE_RESEEK_COOLDOWN_MS } = await import('./youtube.ts');
  assert.equal(youtubeLiveMayReseek({ buffering: true, sinceLastSeekMs: 60_000 }), false);
  assert.equal(youtubeLiveMayReseek({ buffering: false, sinceLastSeekMs: 500 }), false);
  assert.equal(youtubeLiveMayReseek({ buffering: false, sinceLastSeekMs: YOUTUBE_LIVE_RESEEK_COOLDOWN_MS }), true);
});

test('live: o pulo para a borda fica um pouco antes do fim', async () => {
  const { youtubeLiveEdgeTarget, youtubeAtLiveEdge, YOUTUBE_LIVE_EDGE_MARGIN_S } = await import('./youtube.ts');
  assert.equal(youtubeLiveEdgeTarget(1000), 1000 - YOUTUBE_LIVE_EDGE_MARGIN_S);
  assert.equal(youtubeLiveEdgeTarget(2), 0);
  // Quem cai ali ainda conta como ao vivo: não dispara outro pulo.
  assert.equal(youtubeAtLiveEdge(youtubeLiveEdgeTarget(1000), 1000), true);
});

test('volume do YouTube: slider vezes o volume de saída, e zero silencia de verdade', async () => {
  const { youtubeAudioLevel } = await import('./youtube.ts');
  assert.deepEqual(youtubeAudioLevel(0.8, 1, false), { percent: 80, mute: false });
  assert.deepEqual(youtubeAudioLevel(0.8, 0.5, false), { percent: 40, mute: false });
  assert.deepEqual(youtubeAudioLevel(1, 2, false), { percent: 100, mute: false });
  assert.deepEqual(youtubeAudioLevel(0, 1, false), { percent: 0, mute: true });
  assert.deepEqual(youtubeAudioLevel(0.6, 0, false), { percent: 0, mute: true });
  assert.deepEqual(youtubeAudioLevel(0.6, 1, true), { percent: 60, mute: true });
});

test('ponto ao vivo vem do progressState, não da duração adiantada do YouTube', () => {
  assert.equal(youtubeLiveHead({ seekableEnd: 12836.38 }, 16408.5), 12836.38);
  assert.equal(youtubeLiveHead({ seekableEnd: 0 }, 16408.5), 16408.5);
  assert.equal(youtubeLiveHead(undefined, 900), 900);
  assert.equal(youtubeLiveHead({ seekableEnd: Number.NaN }, 900), 900);
  // Com a borda certa, quem está no ponto ao vivo conta como sincronizado.
  assert.equal(youtubeAtLiveEdge(12832.33, youtubeLiveHead({ seekableEnd: 12836.38 }, 16408.5)), true);
  assert.equal(youtubeAtLiveEdge(12528, youtubeLiveHead({ seekableEnd: 12828.38 }, 16408.5)), false);
});
