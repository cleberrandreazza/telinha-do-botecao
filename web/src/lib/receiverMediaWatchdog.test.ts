import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initialMediaWatch, stepMediaWatch, type MediaWatchSample } from './receiverMediaWatchdog.ts';

const run = (samples: MediaWatchSample[]) => {
  let state = initialMediaWatch(samples[0]!);
  const fired: number[] = [];
  for (const sample of samples.slice(1)) {
    const out = stepMediaWatch(state, sample);
    state = out.state;
    if (out.reconnect) fired.push(sample.at);
  }
  return fired;
};

test('vídeo e áudio param com o ICE conectado: reconecta depois de 8 s, no máximo a cada 30 s', () => {
  const samples: MediaWatchSample[] = [];
  for (let t = 0; t <= 60_000; t += 2000) {
    const flowing = t <= 10_000;
    samples.push({ at: t, ice: 'connected', videoPackets: flowing ? t : 10_000, audioPackets: flowing ? t / 10 : 1000 });
  }
  assert.deepEqual(run(samples), [18_000, 48_000]);
});

test('tela parada: só o vídeo para, o áudio continua — não reconecta', () => {
  const samples: MediaWatchSample[] = [];
  for (let t = 0; t <= 60_000; t += 2000) samples.push({ at: t, ice: 'connected', videoPackets: 500, audioPackets: t });
  assert.deepEqual(run(samples), []);
});

test('imagem travada: chega vídeo e áudio, mas nenhum quadro sai — reconecta', () => {
  const samples: MediaWatchSample[] = [];
  for (let t = 0; t <= 30_000; t += 2000) {
    samples.push({ at: t, ice: 'connected', videoPackets: t, audioPackets: t, framesDecoded: Math.min(t, 10_000) });
  }
  assert.deepEqual(run(samples), [18_000]);
});

test('tela parada com quadros informados não é imagem travada', () => {
  const samples: MediaWatchSample[] = [];
  for (let t = 0; t <= 60_000; t += 2000) samples.push({ at: t, ice: 'connected', videoPackets: 500, audioPackets: t, framesDecoded: 90 });
  assert.deepEqual(run(samples), []);
});

test('navegador sem contagem de quadros: a trava de imagem não é avaliada', () => {
  const samples: MediaWatchSample[] = [];
  for (let t = 0; t <= 60_000; t += 2000) samples.push({ at: t, ice: 'connected', videoPackets: t, audioPackets: t, framesDecoded: null });
  assert.deepEqual(run(samples), []);
});

test('live sem áudio nenhum não usa o vigia (não há como separar de tela parada)', () => {
  const samples: MediaWatchSample[] = [];
  for (let t = 0; t <= 60_000; t += 2000) samples.push({ at: t, ice: 'connected', videoPackets: t <= 10_000 ? t : 10_000, audioPackets: 0 });
  assert.deepEqual(run(samples), []);
});

test('ICE fora de connected fica com o fluxo de falha de rota, não com o vigia', () => {
  const samples: MediaWatchSample[] = [{ at: 0, ice: 'connected', videoPackets: 0, audioPackets: 0 }, { at: 2000, ice: 'connected', videoPackets: 10, audioPackets: 10 }];
  for (let t = 4000; t <= 40_000; t += 2000) samples.push({ at: t, ice: 'disconnected', videoPackets: 10, audioPackets: 10 });
  assert.deepEqual(run(samples), []);
});
