import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sourceCard, sourceResolution, sourceSeeders } from './sourceCard.ts';

test('card de torrent separa qualidade, arquivo e tamanho', () => {
  const card = sourceCard({
    name: 'Torrentio\n4k HDR',
    label: 'The Odyssey 2026 2160p UHD BDRip HEVC HDR DTS-HD.MA.5.1 MUSHROOM\n👤 1920 💾 29.65 GB 📁 EXT',
    url: '',
    type: 'mp4',
    infoHash: 'a'.repeat(40),
  }, 'Torrentio');
  assert.equal(card.provider, 'Torrentio');
  assert.equal(card.quality, '4k HDR');
  assert.deepEqual(card.lines, ['The Odyssey 2026 2160p UHD BDRip HEVC HDR DTS-HD.MA.5.1 MUSHROOM']);
  assert.equal(card.peers, '1920');
  assert.equal(card.size, '29.65 GB');
  assert.equal(card.tag, 'EXT');
});

test('link direto não inventa seeds', () => {
  const card = sourceCard({
    label: '1080p',
    url: 'https://cdn.test/filme.mp4',
    type: 'mp4',
  }, 'Arquivo');
  assert.equal(card.quality, '1080p');
  assert.equal(sourceResolution('4320p HDR'), '8K');
  assert.equal(sourceResolution('4k DV | HDR10+'), '4K');
  assert.equal(sourceResolution('The Odyssey 2026 2160p UHD'), '4K');
  assert.equal(sourceResolution('1080p'), '1080p');
  assert.equal(sourceResolution('720p WEBRip'), '720p');
  assert.equal(sourceResolution('sem resolução'), null);
  assert.equal(card.peers, undefined);
  assert.equal(card.tag, 'MP4');
  assert.equal(sourceSeeders({ label: '👤 80 💾 2.84 GB', url: '', type: 'mp4' }), 80);
  assert.equal(sourceSeeders({ label: '1080p', url: 'https://cdn.test/filme.mp4', type: 'mp4' }), 0);
});

test('linha de bandeiras vira códigos de idioma e sai das linhas do arquivo', () => {
  const card = sourceCard({
    name: 'Torrentio\n1080p',
    label: 'Movie.2024.1080p.WEB-DL\n👤 33 💾 2.1 GB ⚙️ 1337x\nMulti Audio / 🇬🇧 / 🇮🇹 / 🇷🇺',
    url: '',
    type: 'mp4',
    infoHash: 'b'.repeat(40),
  }, 'Torrentio');
  assert.deepEqual(card.lines, ['Movie.2024.1080p.WEB-DL']);
  assert.deepEqual(card.languages, ['Multi', 'EN', 'IT', 'RU']);
  assert.equal(card.tag, '1337x');
});

test('idioma escrito com globo também conta, e sem idioma não há lista', () => {
  const withGlobe = sourceCard({ label: 'Filme.mkv\n🌐 English + Russian', url: 'https://cdn.test/a.mkv', type: 'mp4' }, 'MediaFusion');
  assert.deepEqual(withGlobe.languages, ['English', 'Russian']);
  assert.deepEqual(withGlobe.lines, ['Filme.mkv']);
  const none = sourceCard({ label: '1080p', url: 'https://cdn.test/b.mp4', type: 'mp4' }, 'Arquivo');
  assert.equal(none.languages, undefined);
});
