import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  hasValidFrames,
  openRelayWatch,
  RELAY_COOLDOWN_MS,
  RelayCooldowns,
  relayIsSilent,
  relayNodeParent,
  relayReadyThrough,
  relaySignalTarget,
  stepRelayWatch,
  viewerHoldsVideo,
} from './relayWatch.ts';

test('o relay so assume com quinze quadros validos', () => {
  let watch = openRelayWatch(0);
  watch = stepRelayWatch(watch, { at: 500, frames: 10, bytes: 1000 });
  assert.equal(hasValidFrames(watch), false);
  watch = stepRelayWatch(watch, { at: 1000, frames: 14, bytes: 2000 });
  assert.equal(hasValidFrames(watch), false);
  watch = stepRelayWatch(watch, { at: 1500, frames: 15, bytes: 3000 });
  assert.equal(hasValidFrames(watch), true);
});

test('depois de voltar ao direto a contagem recomeca do quadro atual', () => {
  const before = stepRelayWatch(openRelayWatch(0), { at: 500, frames: 900, bytes: 1 });
  let again = openRelayWatch(1000, before.frames);
  assert.equal(hasValidFrames(again), false);
  again = stepRelayWatch(again, { at: 1500, frames: 914, bytes: 2 });
  assert.equal(hasValidFrames(again), false);
  again = stepRelayWatch(again, { at: 2000, frames: 915, bytes: 3 });
  assert.equal(hasValidFrames(again), true);
});

test('contador que volta a zero e uma conexao nova e nao conta quadros negativos', () => {
  const old = openRelayWatch(0, 900);
  const watch = stepRelayWatch(old, { at: 500, frames: 3, bytes: 10 });
  assert.equal(watch.base, 0);
  assert.equal(watch.framesAt, 500);
});

test('sem nenhum pacote o pai e dado como mudo em dois segundos', () => {
  let watch = stepRelayWatch(openRelayWatch(0), { at: 100, frames: 30, bytes: 1000 });
  watch = stepRelayWatch(watch, { at: 2000, frames: 30, bytes: 1000 });
  assert.equal(relayIsSilent(watch, 2000), false);
  assert.equal(relayIsSilent(watch, 2100), true);
});

test('pai novo tem tres segundos para o primeiro quadro', () => {
  const watch = stepRelayWatch(openRelayWatch(0), { at: 1000, frames: 0, bytes: 500 });
  assert.equal(relayIsSilent(watch, 2999), false);
  assert.equal(relayIsSilent(watch, 3000), true);
});

test('pai novo tem oito segundos enquanto o caminho antigo ainda entrega', () => {
  const novo = stepRelayWatch(openRelayWatch(0), { at: 1000, frames: 0, bytes: 500 });
  assert.equal(relayIsSilent(novo, 7999, true), false);
  assert.equal(relayIsSilent(novo, 8000, true), true);
  // Quem ja entregava e parou nao ganha prazo maior.
  const parado = stepRelayWatch(openRelayWatch(0), { at: 100, frames: 30, bytes: 1000 });
  assert.equal(relayIsSilent(parado, 2100, true), true);
});

test('pronto pelo pai antigo nao vale para o pai que o plano acabou de dar', () => {
  const links = [{ sharerId: 'live', parentId: 'antigo' }];
  assert.equal(relayReadyThrough(links, 'live', 'antigo'), true);
  assert.equal(relayReadyThrough(links, 'live', 'novo'), false);
  assert.equal(relayReadyThrough(links, 'outra', 'antigo'), false);
  assert.equal(relayReadyThrough(undefined, 'live', 'antigo'), false);
  assert.equal(relayReadyThrough(links, 'live', undefined), false);
});

test('pai que responde sem video espera mais: quem parou foi alguem acima dele', () => {
  let watch = stepRelayWatch(openRelayWatch(0), { at: 0, frames: 30, bytes: 1000 });
  watch = stepRelayWatch(watch, { at: 2000, frames: 30, bytes: 1100 });
  assert.equal(relayIsSilent(watch, 2200), false);
  watch = stepRelayWatch(watch, { at: 3400, frames: 30, bytes: 1200 });
  assert.equal(relayIsSilent(watch, 3500), true);
});

test('pai que falhou descansa um minuto e depois volta a valer', () => {
  const cooldowns = new RelayCooldowns();
  cooldowns.add('live', 'pai', 1000);
  assert.equal(cooldowns.active('live', 'pai', 1000 + RELAY_COOLDOWN_MS - 1), true);
  assert.equal(cooldowns.active('live', 'outro', 1000), false);
  assert.equal(cooldowns.active('outra', 'pai', 1000), false);
  assert.deepEqual(cooldowns.links(1000), [{ sharerId: 'live', parentId: 'pai' }]);
  assert.equal(cooldowns.active('live', 'pai', 1000 + RELAY_COOLDOWN_MS), false);
  assert.deepEqual(cooldowns.links(1000 + RELAY_COOLDOWN_MS), []);
});

test('falhar de novo renova o descanso e a live encerrada limpa os dela', () => {
  const cooldowns = new RelayCooldowns();
  cooldowns.add('live', 'pai', 0);
  cooldowns.add('live', 'pai', 50_000);
  cooldowns.add('outra', 'pai', 0);
  assert.equal(cooldowns.active('live', 'pai', 70_000), true);
  cooldowns.clear('live');
  assert.equal(cooldowns.active('live', 'pai', 50_001), false);
  assert.equal(cooldowns.active('outra', 'pai', 1), true);
});

test('offer de um pai do segundo nivel vai para o no, nao para a tela', () => {
  const node = { desktop: true, nodes: new Map([['live', 'pai|a,b']]) };
  assert.equal(relaySignalTarget(node, { from: 'pai', sharerId: 'live' }), 'node');
  // A offer pode chegar antes do plano: o Rust guarda ate o no abrir.
  assert.equal(relaySignalTarget({ desktop: true, nodes: new Map() }, { from: 'pai', sharerId: 'live' }), 'node');
});

test('navegador e desktop que ja e no de outra live recebem o relay na propria tela', () => {
  assert.equal(relaySignalTarget({ desktop: false, nodes: new Map() }, { from: 'pai', sharerId: 'live' }), 'screen');
  const busy = { desktop: true, nodes: new Map([['outra', 'x|']]) };
  assert.equal(relaySignalTarget(busy, { from: 'pai', sharerId: 'live' }), 'screen');
});

test('offer direta do host so e do no quando o host e o pai dele', () => {
  const trunk = { desktop: true, nodes: new Map([['live', 'live|a']]) };
  assert.equal(relaySignalTarget(trunk, { from: 'live' }), 'node');
  // Atras de outro pai, a offer do host e o socorro direto da tela.
  const deep = { desktop: true, nodes: new Map([['live', 'pai|']]) };
  assert.equal(relaySignalTarget(deep, { from: 'live' }), 'screen');
  assert.equal(relaySignalTarget({ desktop: true, nodes: new Map() }, { from: 'live' }), 'screen');
});

test('le o pai da configuracao do no', () => {
  assert.equal(relayNodeParent('pai|a,b'), 'pai');
  assert.equal(relayNodeParent('pai|'), 'pai');
  assert.equal(relayNodeParent(undefined), null);
});

test('so repassa quem ja tem a live: direto medido ou video chegando pela arvore', () => {
  const reports = [{ peerId: 'a', rttMs: 12 }, { peerId: 'b', rttMs: null }];
  assert.equal(viewerHoldsVideo('a', 'live', reports, undefined), true);
  assert.equal(viewerHoldsVideo('b', 'live', reports, undefined), false);
  // Trocando de pai sem corte: ainda nao esta "pronto" no novo, mas nunca ficou sem video.
  assert.equal(viewerHoldsVideo('c', 'live', reports, { relayVideoSharerIds: ['live'] }), true);
  assert.equal(viewerHoldsVideo('c', 'live', reports, { relayVideoSharerIds: ['outra'] }), false);
  // Ja retransmite outra live: nao recebe filhos desta.
  assert.equal(viewerHoldsVideo('a', 'live', reports, { relayVideoSharerIds: [], otherRelays: 1 }), false);
});
