import assert from 'node:assert/strict';
import test from 'node:test';
import { parseOpenGraph, previewUrlAllowed } from './link-preview.mjs';

test('previewUrlAllowed aceita https público', () => {
  const url = previewUrlAllowed('https://example.com/path');
  assert.ok(url);
  assert.equal(url.hostname, 'example.com');
});

test('previewUrlAllowed bloqueia esquemas perigosos', () => {
  assert.equal(previewUrlAllowed('file:///etc/passwd'), null);
  assert.equal(previewUrlAllowed('javascript:alert(1)'), null);
});

test('parseOpenGraph lê og tags', () => {
  const html = `<!doctype html><head>
    <meta property="og:title" content="Titulo OG" />
    <meta property="og:description" content="Descricao" />
    <meta property="og:image" content="/img.png" />
    <meta property="og:site_name" content="Site" />
  </head>`;
  const parsed = parseOpenGraph(html, 'https://example.com/page');
  assert.equal(parsed?.title, 'Titulo OG');
  assert.equal(parsed?.description, 'Descricao');
  assert.equal(parsed?.image, 'https://example.com/img.png');
  assert.equal(parsed?.siteName, 'Site');
});