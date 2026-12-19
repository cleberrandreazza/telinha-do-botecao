import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canStartPartyPlayback } from './partyStart.ts';
import { isYouTubeLiveStyleUrl, isYouTubeUrl, parseYouTubeVideoId, titleExposesYouTubeId, titleFromYouTubeOEmbed, titleNeedsYouTubeLookup, youtubeAtLiveEdge, youtubeBroadcastIsLive, youtubeDisplayTitle, youtubeEmbedHost, youtubeEmbedUrl, youtubeFrameBox, youtubeLiveHead, youtubeLiveShouldTakeEdge, youtubePartySource, youtubePosterUrl, youtubeRoomFollowsLiveEdge, youtubeThumbSources, youtubeVideoIdFromPoster, YOUTUBE_UNTITLED } from './youtube.ts';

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

test('link de live do YouTube não trata VOD, arquivo nem MP4 como ao vivo', () => {
  for (const url of [
    `https://www.youtube.com/live/${ID}`,
    `https://youtube.com/live/${ID}?feature=share`,
    `https://m.youtube.com/live/${ID}`,
    'https://www.youtube.com/@canal/live',
    `https://www.youtube.com/watch?v=${ID}&live=1`,
    `https://www.youtube.com/watch?v=${ID}&feature=live`,
    `https://youtu.be/live/${ID}`,
    `https://youtu.be/${ID}?live=1`,
  ]) {
    assert.equal(isYouTubeLiveStyleUrl(url), true, url);
  }
  for (const url of [
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com/watch?feature=share&v=${ID}`,
    `https://youtu.be/${ID}`,
    `https://youtu.be/${ID}?si=abc`,
    `https://m.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube.com/watch?v=${ID}&live=0`,
    `https://www.youtube.com/watch?v=${ID}&live=false`,
    'https://cdn.test/jogo.mp4',
    'https://example.com/live/jogo.mp4',
  ]) {
    assert.equal(isYouTubeLiveStyleUrl(url), false, url);
  }
  assert.equal(parseYouTubeVideoId(`https://youtu.be/live/${ID}`), ID);
  const live = youtubePartySource(`https://youtube.com/live/${ID}`, 'Jogo');
  assert.equal(live?.live, true);
  assert.equal(live?.videoId, ID);
  assert.equal(live?.url, `https://youtube.com/live/${ID}`);
  assert.equal(youtubePartySource(`https://www.youtube.com/watch?v=${ID}`, 'Jogo')?.live, undefined);
  assert.equal(youtubePartySource(`https://youtu.be/${ID}`)?.live, undefined);
});

test('só quem criou inicia; live do YouTube libera quem está na sessão', () => {
  const vod = {
    createdById: 'ana',
    participants: ['ana', 'bia'],
    source: { kind: 'url' as const, title: 'jogo.mp4', url: 'https://cdn.test/jogo.mp4' },
  };
  assert.equal(canStartPartyPlayback(vod, 'ana'), true);
  assert.equal(canStartPartyPlayback(vod, 'bia'), false);
  assert.equal(canStartPartyPlayback(vod, ''), false);
  const youtube = {
    createdById: 'ana',
    participants: ['ana', 'bia'],
    source: { kind: 'youtube' as const, title: 'Vídeo', videoId: ID },
  };
  assert.equal(canStartPartyPlayback(youtube, 'bia'), false);
  const live = {
    createdById: 'ana',
    participants: ['ana', 'bia'],
    source: { kind: 'youtube' as const, title: 'Ao vivo', videoId: ID, live: true as const },
  };
  assert.equal(canStartPartyPlayback(live, 'bia'), true);
  assert.equal(canStartPartyPlayback(live, 'caio'), false);
  const file = {
    createdById: 'ana',
    participants: ['bia'],
    source: { kind: 'file' as const, title: 'filme.mp4', size: 1, pieceSize: 1, mimeType: 'video/mp4', manifestHash: 'ab' },
  };
  assert.equal(canStartPartyPlayback(file, 'bia'), false);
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

test('iframe do youtube corta titulo e marca sem mudar o tamanho do video', () => {
  // Área mais estreita que 16:9: o vídeo ocupa a largura toda.
  assert.deepEqual(youtubeFrameBox(1360, 860, 80), { left: 0, top: -80, width: 1360, height: 1020 });
  // Área mais larga que 16:9: o iframe fica com a largura do vídeo, centralizado.
  assert.deepEqual(youtubeFrameBox(2000, 900, 80), { left: 200, top: -80, width: 1600, height: 1060 });
  // Em ambos o iframe é mais estreito que 16:9, então o vídeo não cresce: 1360/1020 e 1600/1060 < 16/9.
  assert.deepEqual(youtubeFrameBox(0, 500), { left: 0, top: 0, width: 0, height: 500 });
});
