import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  announcedPeer,
  publicPeer,
  relayLinkRole,
  relayPurpose,
  relaySharerId,
  telemetryTargets,
  webViewerLimit,
  summarizePlan,
  relayTreeAllowed,
  summarizeTelemetry,
} from './relay-protocol.mjs';

test('peer antigo continua sem virar relay desktop', () => {
  const peer = { id: 'p1', nickname: 'Ana', isSharing: true };
  assert.deepEqual(publicPeer(peer), {
    id: 'p1',
    nickname: 'Ana',
    isSharing: true,
    isDesktop: false,
    micMuted: true,
    camOn: false,
    speaking: false,
    watchingSharerId: null,
    voiceChannelId: null,
    streamAudience: 'room',
  });
  assert.deepEqual(announcedPeer(peer), {
    id: 'p1',
    nickname: 'Ana',
    isDesktop: false,
    watchingSharerId: null,
    voiceChannelId: null,
  });
});

test('só a foto do CDN do Discord acompanha o peer', () => {
  const photo = 'https://cdn.discordapp.com/avatars/1576204543526703144/a1b2c3d4.png?size=64';
  const peer = { id: 'p1', nickname: 'zk', isSharing: false, isDesktop: true, avatarUrl: photo };
  assert.equal(publicPeer(peer).avatarUrl, photo);
  assert.equal(announcedPeer(peer).avatarUrl, photo);
  assert.equal(publicPeer({ ...peer, avatarUrl: 'https://example.com/a.png' }).avatarUrl, undefined);
});

test('data URL JPEG ou WebP de avatar passam com tamanho limitado', () => {
  const data = 'data:image/jpeg;base64,abcd';
  const peer = { id: 'p1', nickname: 'Ana', isSharing: false, avatarUrl: data };
  assert.equal(publicPeer(peer).avatarUrl, data);
  assert.equal(publicPeer({ ...peer, avatarUrl: 'data:image/png;base64,x' }).avatarUrl, undefined);
  assert.equal(publicPeer({ ...peer, avatarUrl: `data:image/webp;base64,${'a'.repeat(40_000)}` }).avatarUrl, undefined);
});

test('telemetria resumida aceita o resumo e recusa lixo', () => {
  assert.equal(summarizeTelemetry(null), null);
  assert.equal(summarizeTelemetry({ rttMs: 12 }), null);
  assert.deepEqual(summarizeTelemetry({
    rttMs: 12,
    jitterMs: 4,
    loss: 0.01,
    uploadKbps: 8000,
    cpuPercent: 20,
    activeChildren: 9,
    isDesktop: true,
    extra: 'ignorado',
  }), {
    rttMs: 12,
    jitterMs: 4,
    loss: 0.01,
    uploadKbps: 8000,
    cpuPercent: 20,
    activeChildren: 3,
    isDesktop: true,
    isCurrentlyBroadcasting: false,
    activeRelayedStreams: 0,
  });
  assert.equal(summarizeTelemetry({
    rttMs: 1,
    jitterMs: 1,
    loss: 0,
    uploadKbps: 1,
    cpuPercent: 1,
    isCurrentlyBroadcasting: true,
    activeRelayedStreams: 2,
  }).activeRelayedStreams, 2);
  const load = { rttMs: 1, jitterMs: 1, loss: 0, uploadKbps: 1, cpuPercent: 1 };
  assert.equal(summarizeTelemetry({ ...load, loopGapMs: 140 }).loopGapMs, 140);
  assert.equal('loopGapMs' in summarizeTelemetry({ ...load, loopGapMs: null }), false);
});

test('plano de rota só liga a divisão par/ímpar com dois nós', () => {
  assert.deepEqual(summarizePlan({
    primaryRelayId: 'p2',
    secondaryRelayId: 'p3',
    splitEvenOdd: true,
    canLocalNodeRelay: false,
  }), {
    streamId: 0,
    primaryRelayId: 'p2',
    secondaryRelayId: 'p3',
    splitEvenOdd: true,
    canLocalNodeRelay: false,
    hops: [],
  });
  assert.equal(summarizePlan({ splitEvenOdd: true }).splitEvenOdd, false);
  assert.equal(relayLinkRole('relay'), 'relay');
  assert.equal(relayLinkRole('outro'), null);
  assert.equal(relayPurpose('relay-fanout'), 'relay-fanout');
  assert.equal(relayPurpose('room-comms'), 'room-comms');
  assert.equal(relayPurpose('native-relay'), 'native-relay');
  assert.equal(relayPurpose('party-swarm'), 'party-swarm');
  assert.equal(relayPurpose('stream'), null);
  assert.deepEqual(
    summarizePlan({
      primaryRelayId: 'p2',
      hops: [{ peerId: 'p3', parentId: 'p2', hop: 2 }, { hop: 1 }],
    }).hops,
    [{ peerId: 'p3', parentId: 'p2', hop: 2 }],
  );
});

test('plano gigante é cortado antes de ir para a sala toda', () => {
  const hops = Array.from({ length: 20_000 }, (_, index) => ({ peerId: `p${index + 2}`, parentId: 'p1', hop: 1 }));
  assert.equal(summarizePlan({ hops }).hops.length, 512);
});

test('sharerId segue o mesmo limite de peer id', () => {
  assert.equal(relaySharerId(' host01 '), 'host01');
  assert.equal(relaySharerId(''), null);
  assert.equal(relaySharerId('x'.repeat(65)), null);
  assert.equal(relaySharerId(null), null);
});

test('telemetria repassa os pares de relay que falharam', () => {
  const base = { rttMs: 1, jitterMs: 1, loss: 0, uploadKbps: 1, cpuPercent: 1 };
  assert.deepEqual(
    summarizeTelemetry({
      ...base,
      relayFailedLinks: [{ sharerId: 'p1', parentId: 'p2' }, { sharerId: 'p1', parentId: 'p2' }, { sharerId: 'p1' }, 'x'],
    }).relayFailedLinks,
    [{ sharerId: 'p1', parentId: 'p2' }],
  );
  const many = Array.from({ length: 9 }, (_, index) => ({ sharerId: 'p1', parentId: `p${index + 10}` }));
  assert.equal(summarizeTelemetry({ ...base, relayFailedLinks: many }).relayFailedLinks.length, 8);
  // Sem falha o campo nem aparece: o resumo antigo continua igual.
  assert.equal('relayFailedLinks' in summarizeTelemetry({ ...base, relayFailedLinks: 'x' }), false);
  assert.equal('relayFailedLinks' in summarizeTelemetry({ ...base, relayFailedLinks: [] }), false);
});

test('telemetria repassa as lives cujo relay ficou pronto', () => {
  const base = { rttMs: 1, jitterMs: 1, loss: 0, uploadKbps: 1, cpuPercent: 1 };
  assert.deepEqual(
    summarizeTelemetry({ ...base, relayReadyLinks: [{ sharerId: 'p1', parentId: 'p2' }, { sharerId: 'p1' }, 3] }).relayReadyLinks,
    [{ sharerId: 'p1', parentId: 'p2' }],
  );
  assert.equal('relayReadyLinks' in summarizeTelemetry({ ...base }), false);
  assert.deepEqual(summarizeTelemetry({ ...base, relayVideoSharerIds: ['p1', 'p1', 3] }).relayVideoSharerIds, ['p1']);
  assert.equal('relayVideoSharerIds' in summarizeTelemetry({ ...base }), false);
  assert.equal(summarizeTelemetry({ ...base, relayNodeSharerId: 'p1' }).relayNodeSharerId, 'p1');
  assert.equal('relayNodeSharerId' in summarizeTelemetry({ ...base, relayNodeSharerId: 7 }), false);
});

test('o limite de navegadores é 2 mais as vagas que o app anuncia', () => {
  assert.equal(webViewerLimit({}, 2, 0), 2);
  assert.equal(webViewerLimit({ webTreeSlots: 0 }, 2, 4), 2);
  for (const [desktops, slots, limit] of [[1, 3, 5], [2, 6, 8], [4, 10, 12], [8, 18, 20]]) {
    assert.equal(webViewerLimit({ webTreeSlots: slots }, 2, desktops), limit);
  }
});

test('número de vagas torto, ausente ou impossível não abre a live', () => {
  for (const bad of [undefined, null, '10', -1, 2.5, 49, 1e9, NaN, Infinity, {}, []]) {
    assert.equal(webViewerLimit({ webTreeSlots: bad }, 2, 8), 2, String(bad));
  }
  assert.equal(webViewerLimit({ webTreeSlots: 48 }, 2, 0), 2, 'sem ninguém no app não há quem repasse');
  assert.equal(webViewerLimit({ webTreeSlots: 48 }, 2, 1), 5, 'uma pessoa no app repassa no máximo 3');
});

test('telemetria só vai para quem transmite, nunca para quem a enviou', () => {
  const peers = [
    { id: 'a', isSharing: true },
    { id: 'b', isSharing: false },
    { id: 'c', isSharing: true },
    { id: 'enc', encoder: true, isSharing: true },
  ];
  assert.deepEqual(telemetryTargets(peers, 'a').map((peer) => peer.id), ['c']);
  assert.deepEqual(telemetryTargets(peers, 'b').map((peer) => peer.id), ['a', 'c']);
});

test('RELAY_TREE=off desliga a árvore; qualquer outro valor a deixa ligada', () => {
  assert.equal(relayTreeAllowed({}), true);
  assert.equal(relayTreeAllowed({ RELAY_TREE: '1' }), true);
  assert.equal(relayTreeAllowed({ RELAY_TREE: ' OFF ' }), false);
});

test('a telemetria leva a versão do relay e a escolha de não repassar', () => {
  const base = { rttMs: 1, jitterMs: 1, loss: 0, uploadKbps: 1, cpuPercent: 1 };
  assert.equal('relayProtocol' in summarizeTelemetry(base), false);
  const full = summarizeTelemetry({ ...base, relayProtocol: 2, relayOptOut: true });
  assert.equal(full.relayProtocol, 2);
  assert.equal(full.relayOptOut, true);
});
