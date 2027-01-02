import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProtocolHandler, isAppUrl, resolveDistPath } from '../protocol.mjs';

function makeDist() {
  const cache = path.join(os.homedir(), '.cache', 'telinha-linux-shell');
  fs.mkdirSync(cache, { recursive: true });
  const base = fs.mkdtempSync(path.join(cache, 'dist-'));
  const dist = path.join(base, 'dist');
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dist, 'index.html'), '<html>ok</html>');
  fs.writeFileSync(path.join(dist, 'assets', 'app.js'), 'console.log(1)');
  fs.writeFileSync(path.join(base, 'segredo.txt'), 'fora');
  return { base, dist };
}

test('resolve caminhos válidos dentro de dist', () => {
  const { base, dist } = makeDist();
  try {
    assert.equal(resolveDistPath(dist, 'telinha-app://tauri.localhost/'), path.join(dist, 'index.html'));
    assert.equal(resolveDistPath(dist, 'telinha-app://tauri.localhost/index.html'), path.join(dist, 'index.html'));
    assert.equal(resolveDistPath(dist, 'telinha-app://tauri.localhost/assets/app.js'), path.join(dist, 'assets', 'app.js'));
    assert.equal(resolveDistPath(dist, 'telinha-app://tauri.localhost/assets/%61pp.js'), path.join(dist, 'assets', 'app.js'));
    assert.equal(resolveDistPath(dist, `telinha-app://tauri.localhost/${encodeURIComponent('../segredo.txt')}`), null);
    assert.equal(resolveDistPath(dist, 'telinha-app://tauri.localhost/../segredo.txt'), null);
    assert.equal(resolveDistPath(dist, 'telinha-app://tauri.localhost/%2e%2e/segredo.txt'), null);
    assert.equal(resolveDistPath(dist, 'telinha-app://tauri.localhost/..%5csegredo.txt'), null);
    assert.equal(resolveDistPath(dist, 'telinha-app://tauri.localhost/nao-existe.html'), null);
    assert.equal(resolveDistPath(dist, 'telinha-app://outro.host/index.html'), null);
    assert.equal(resolveDistPath(dist, 'https://tauri.localhost/index.html'), null);
    assert.equal(resolveDistPath(dist, 'nao-e-url'), null);
    assert.equal(resolveDistPath(dist, `telinha-app://tauri.localhost/%E0%A4%A`), null);
    assert.equal(fs.existsSync(path.join(base, 'segredo.txt')), true);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('handler serve arquivo real e devolve 404 fora ou inexistente', async () => {
  const { base, dist } = makeDist();
  try {
    const handler = createProtocolHandler(dist);
    const ok = await handler(new Request('telinha-app://tauri.localhost/'));
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('content-type'), /text\/html/);
    assert.equal(await ok.text(), '<html>ok</html>');

    const js = await handler(new Request('telinha-app://tauri.localhost/assets/app.js'));
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /javascript/);
    assert.equal(await js.text(), 'console.log(1)');

    for (const url of [
      'telinha-app://tauri.localhost/../segredo.txt',
      'telinha-app://tauri.localhost/%2e%2e/segredo.txt',
      'telinha-app://tauri.localhost/sumido.js',
      'telinha-app://outro.host/index.html',
    ]) {
      const miss = await handler(new Request(url));
      assert.equal(miss.status, 404, url);
      assert.equal(await miss.text(), 'Não encontrado');
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('isAppUrl confere esquema e host', () => {
  assert.equal(isAppUrl('telinha-app://tauri.localhost/index.html'), true);
  assert.equal(isAppUrl('telinha-app://tauri.localhost/x?mock'), true);
  assert.equal(isAppUrl('file:///tmp/x.html'), false);
  assert.equal(isAppUrl('https://tauri.localhost/'), false);
  assert.equal(isAppUrl('telinha-app://outro/index.html'), false);
  assert.equal(isAppUrl('lixo'), false);
});
