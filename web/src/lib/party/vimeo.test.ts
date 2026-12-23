import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isVimeoUrl, mergeVimeoQualities, parseVimeoVideo, posterFromVimeoOEmbed, titleFromVimeoOEmbed, titleNeedsVimeoLookup, vimeoEmbedUrl, vimeoErrorIsFatal, vimeoPartySource, vimeoPlayingQuality, vimeoQualityIsHd, vimeoQualityMenu, VIMEO_UNTITLED } from './vimeo.ts';

const ID = '123456789';
const HASH = 'Abcd1234ef';

test('parseVimeoVideo aceita os links comuns de vídeo', () => {
  const cases: Array<[string, string]> = [
    [`https://vimeo.com/${ID}`, ''],
    [`https://www.vimeo.com/${ID}`, ''],
    [`http://vimeo.com/${ID}/`, ''],
    [`https://vimeo.com/${ID}?share=copy`, ''],
    [`https://vimeo.com/${ID}/${HASH}`, HASH],
    [`https://vimeo.com/${ID}?h=${HASH}`, HASH],
    [`https://player.vimeo.com/video/${ID}`, ''],
    [`https://player.vimeo.com/video/${ID}?h=${HASH}`, HASH],
    [`https://vimeo.com/channels/staffpicks/${ID}`, ''],
    [`https://vimeo.com/channels/staffpicks/${ID}/${HASH}`, HASH],
    [`https://vimeo.com/groups/shortfilms/videos/${ID}`, ''],
    [`https://vimeo.com/showcase/987654/video/${ID}`, ''],
    [`https://vimeo.com/album/987654/video/${ID}`, ''],
    [`https://vimeo.com/ondemand/the-film/${ID}`, ''],
    [`https://vimeo.com/video/${ID}`, ''],
  ];
  for (const [url, hash] of cases) {
    assert.deepEqual(parseVimeoVideo(url), { videoId: ID, hash }, url);
  }
});

test('parseVimeoVideo recusa páginas sem o vídeo, IDs inválidos e domínios falsos', () => {
  for (const url of [
    'https://vimeo.com/channels/staffpicks',
    'https://vimeo.com/showcase/987654',
    'https://vimeo.com/ondemand/the-film',
    'https://vimeo.com/ondemand/123456789',
    `https://vimeo.com/${ID}/not-a-hash`,
    'https://vimeo.com/12345',
    'https://vimeo.com/1234567890123',
    `https://vimeo.com.evil.test/${ID}`,
    'https://example.com/123456789',
    'javascript:alert(1)',
    `https://www.youtube.com/watch?v=dQw4w9WgXcQ`,
    'https://player.vimeo.com/123456789',
  ]) {
    assert.equal(parseVimeoVideo(url), null, url);
  }
});

test('identifica domínio Vimeo mesmo quando o link não é um vídeo', () => {
  assert.equal(isVimeoUrl('https://vimeo.com/showcase/987654'), true);
  assert.equal(isVimeoUrl('https://player.vimeo.com/video/123456789'), true);
  assert.equal(isVimeoUrl('https://example.com/123456789'), false);
  assert.equal(isVimeoUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), false);
});

test('cria fonte limpa sem guardar o link inteiro', () => {
  assert.deepEqual(vimeoPartySource(`https://vimeo.com/${ID}/${HASH}?fl=pl&fe=sh`, ' Trailer '), {
    kind: 'vimeo',
    title: 'Trailer',
    videoId: ID,
    hash: HASH,
  });
  const plain = vimeoPartySource(`https://player.vimeo.com/video/${ID}`);
  assert.deepEqual(plain, { kind: 'vimeo', title: VIMEO_UNTITLED, videoId: ID });
  assert.equal('hash' in (plain ?? {}), false);
  assert.equal(titleNeedsVimeoLookup(VIMEO_UNTITLED), true);
  assert.equal(titleNeedsVimeoLookup('Trailer'), false);
});

test('o embed esconde o chrome do Vimeo e leva o hash só quando existe', () => {
  const embed = new URL(vimeoEmbedUrl(ID, HASH));
  assert.equal(embed.origin + embed.pathname, `https://player.vimeo.com/video/${ID}`);
  assert.equal(embed.searchParams.get('h'), HASH);
  assert.equal(embed.searchParams.get('title'), '0');
  assert.equal(embed.searchParams.get('byline'), '0');
  assert.equal(embed.searchParams.get('portrait'), '0');
  assert.equal(embed.searchParams.get('badge'), '0');
  assert.equal(embed.searchParams.get('controls'), '0');
  const pub = new URL(vimeoEmbedUrl(ID));
  assert.equal(pub.searchParams.get('h'), null);
  assert.equal(vimeoEmbedUrl('abc'), '');
});

test('oEmbed entrega título e quadro, e descarta o resto', () => {
  assert.equal(titleFromVimeoOEmbed({ title: '  Noite  ' }), 'Noite');
  assert.equal(titleFromVimeoOEmbed({}), VIMEO_UNTITLED);
  assert.equal(posterFromVimeoOEmbed({ thumbnail_url: 'https://i.vimeocdn.com/video/1_640.jpg' }), 'https://i.vimeocdn.com/video/1_640.jpg');
  assert.equal(posterFromVimeoOEmbed({ thumbnail_url: 'javascript:alert(1)' }), '');
});

test('o menu de qualidade do Vimeo lista do maior para o menor e marca HD a partir de 720p', () => {
  const menu = vimeoQualityMenu([
    { id: 'auto', label: 'Auto', active: true },
    { id: '360p', label: '360p' },
    { id: '1080p', label: '1080p' },
    { id: '720p', label: '720p' },
    { id: '1080p', label: '1080p' },
    { id: '4k', label: '4K' },
  ]);
  assert.deepEqual(menu.map((level) => level.id), ['4k', '1080p', '720p', '360p']);
  assert.equal(vimeoQualityIsHd('4k'), true);
  assert.equal(vimeoQualityIsHd('720p'), true);
  assert.equal(vimeoQualityIsHd('540p'), false);
  assert.equal(vimeoQualityIsHd('auto'), false);
  assert.equal(vimeoPlayingQuality([
    { id: 'auto', label: 'Auto', active: true },
    { id: '1080p', label: '1080p', active: true },
  ], 'auto'), '1080p');
  assert.equal(vimeoPlayingQuality([{ id: 'auto', label: 'Auto', active: true }], '720p'), '720p');
  assert.equal(vimeoPlayingQuality([{ id: 'auto', label: 'Auto', active: true }], 'auto'), '');
});

test('qualidade informada pelo player vale mais que o active de uma lista antiga', () => {
  const stale = [{ id: '1080p', label: '1080p', active: true }, { id: '360p', label: '360p' }];
  assert.equal(vimeoPlayingQuality(stale, '360p'), '360p');
  assert.equal(vimeoPlayingQuality(stale, 'auto'), '1080p');
});

test('uma leitura vazia depois do play não apaga as qualidades já listadas', () => {
  const first = [
    { id: 'auto', label: 'Auto', active: true },
    { id: '720p', label: '720p', active: false },
    { id: '360p', label: '360p', active: false },
  ];
  assert.deepEqual(mergeVimeoQualities(first, []), first);
  assert.deepEqual(mergeVimeoQualities(first, [{ id: 'auto', label: 'Auto', active: true }]), first);
  assert.deepEqual(mergeVimeoQualities(first, [
    { id: 'auto', label: 'Auto', active: false },
    { id: '360p', label: '360p', active: true },
  ]).find((level) => level.active)?.id, '360p');
});

test('recusa de comando do Vimeo nao e erro do video', () => {
  assert.equal(vimeoErrorIsFatal({ name: 'Error', message: 'Setting the quality is not enabled for this video.', method: 'setQuality' }), false);
  assert.equal(vimeoErrorIsFatal({ name: 'PlaybackError', message: 'An error occurred during playback.' }), true);
  assert.equal(vimeoErrorIsFatal({ name: 'PrivacyError', method: 'ready' }), true);
});
