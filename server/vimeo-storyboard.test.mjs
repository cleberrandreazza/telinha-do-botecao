import assert from 'node:assert/strict';
import { test } from 'node:test';
import { embedReferer, extractVimeoConfig, parseVimeoThumbPreview, vimeoEmbedUrl } from './vimeo-storyboard.mjs';

const sample = {
  request: {
    thumb_preview: {
      url: 'https://videoapi-sprites.vimeocdn.com/video-sprites/image/abc.0.webp?ClientID=sulu&Expires=1&Signature=x',
      height: 2880,
      width: 4260,
      frame_height: 240,
      frame_width: 426,
      columns: 10,
      frames: 120,
    },
  },
};

test('lê a sprite de miniaturas do config do Vimeo', () => {
  assert.deepEqual(parseVimeoThumbPreview(sample), {
    url: sample.request.thumb_preview.url,
    width: 4260,
    height: 2880,
    frameWidth: 426,
    frameHeight: 240,
    columns: 10,
    frames: 120,
  });
});

test('recusa sprite fora da CDN do Vimeo ou com medidas inválidas', () => {
  const other = structuredClone(sample);
  other.request.thumb_preview.url = 'https://evil.example/a.webp';
  assert.equal(parseVimeoThumbPreview(other), null);
  const broken = structuredClone(sample);
  broken.request.thumb_preview.columns = 0;
  assert.equal(parseVimeoThumbPreview(broken), null);
  assert.equal(parseVimeoThumbPreview({}), null);
});

test('URL do embed só com id numérico e hash de vídeo não listado', () => {
  assert.equal(vimeoEmbedUrl('76979871'), 'https://player.vimeo.com/video/76979871?dnt=1');
  assert.equal(vimeoEmbedUrl('76979871', 'abcdef1234'), 'https://player.vimeo.com/video/76979871?dnt=1&h=abcdef1234');
  assert.equal(vimeoEmbedUrl('../x'), null);
  assert.equal(vimeoEmbedUrl('76979871', 'a&b=c'), null);
});

test('tira o config de dentro da página de embed', () => {
  const html = `<html><script>window.playerConfig = ${JSON.stringify(sample)}</script><script>outro()</script></html>`;
  assert.equal(parseVimeoThumbPreview(extractVimeoConfig(html))?.frames, 120);
  assert.equal(extractVimeoConfig('<html>Sorry</html>'), null);
  assert.equal(extractVimeoConfig('<script>window.playerConfig = {quebrado</script>'), null);
  assert.equal(extractVimeoConfig(undefined), null);
});

test('referer só com a origem do site que embute', () => {
  assert.equal(embedReferer('http://localhost:3000'), 'http://localhost:3000/');
  assert.equal(embedReferer('null'), '');
  assert.equal(embedReferer('https://a.b/c?d'), '');
  assert.equal(embedReferer(undefined), '');
});
