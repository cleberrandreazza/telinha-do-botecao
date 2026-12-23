import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  HEADER_BYTES,
  KEYFRAME_FLAG,
  MAX_PACKET_BYTES,
  canPlayEncodedLocally,
  directBitrateCeiling,
  shouldRefreshUplinkCap,
  directSenderIds,
  electionLoad,
  pathForElection,
  relaySignalIsForMe,
  fragmentPayload,
  loadExcludingOwnRelay,
  relayTakenElsewhere,
  planWithDirectFallback,
  relayLinkId,
  canJoinRelayTree,
  electionLoad as relayElectionLoad,
  relayShareEnabled,
  setRelayShareEnabled,
  relayTreeEnabledByBuild,
  failedLinksForSharer,
  sharerOfRelayParent,
  parsePacket,
  supportsEncodedStreams,
  topologyView,
  viewersForRelay,
} from './relayPath.ts';

test('a arvore de relay so liga com a chave de build igual a 1', () => {
  assert.equal(relayTreeEnabledByBuild(undefined), false);
  assert.equal(relayTreeEnabledByBuild(''), false);
  assert.equal(relayTreeEnabledByBuild('0'), false);
  assert.equal(relayTreeEnabledByBuild('1'), true);
});

test('a latencia da eleicao vai para o peer certo, nao para a posicao da lista', () => {
  const last = new Map();
  const reports = [{ peerId: 'p52', rttMs: 150, loss: 0.01 }];
  assert.deepEqual(pathForElection('p52', reports, last), { rttMs: 150, loss: 0.01 });
});

test('folha atras do relay nao ganha latencia otimista', () => {
  const last = new Map();
  const reports = [{ peerId: 'p50', rttMs: 150, loss: 0 }];
  assert.equal(pathForElection('p52', reports, last).rttMs, 150);
  // Ja teve envio direto: vale a medida dela, mesmo depois de sair da lista do host.
  pathForElection('p52', [{ peerId: 'p52', rttMs: 180, loss: 0 }], last);
  assert.equal(pathForElection('p52', reports, last).rttMs, 180);
});

test('sem nenhuma medida, todos entram na eleicao com o mesmo caminho', () => {
  const last = new Map();
  const reports = [{ peerId: 'p50', rttMs: null, loss: null }];
  assert.deepEqual(pathForElection('p50', reports, last), pathForElection('p52', reports, last));
});

test('o teto direto divide o bitrate e não passa de um quarto do piso', () => {
  assert.equal(directBitrateCeiling(8_000_000, 1), 8_000_000);
  assert.equal(directBitrateCeiling(8_000_000, 3), Math.floor(8_000_000 / 3));
  assert.equal(directBitrateCeiling(8_000_000, 8), 2_000_000);
  assert.equal(directBitrateCeiling(0, 4), 0);
});

test('a banda medida da conexão sobe o teto sem nova divisão', () => {
  assert.equal(directBitrateCeiling(8_000_000, 2, 5_850_000), 5_850_000);
  assert.equal(directBitrateCeiling(8_000_000, 2, 30_000_000), 8_000_000);
  assert.equal(directBitrateCeiling(8_000_000, 2, null), 4_000_000);
  // 3 espectadores com ~5,5 Mbps por conexão: não pode cair para 8/3 Mbps.
  assert.equal(directBitrateCeiling(8_000_000, 3, 5_500_000), 5_500_000);
  // medida baixa não derruba o teto abaixo da divisão.
  assert.equal(directBitrateCeiling(8_000_000, 3, 1_000_000), Math.floor(8_000_000 / 3));
});

test('teto novo só entra acima de 20% e depois de 10 s', () => {
  assert.equal(shouldRefreshUplinkCap(undefined, 8_000_000, null), true);
  assert.equal(shouldRefreshUplinkCap(8_000_000, 5_850_000, 10_000), true);
  assert.equal(shouldRefreshUplinkCap(8_000_000, 5_850_000, 9_999), false);
  assert.equal(shouldRefreshUplinkCap(8_000_000, 6_400_000, 10_000), false);
  assert.equal(shouldRefreshUplinkCap(8_000_000, 6_390_000, 10_000), true);
});

test('fragmento cabe no MTU e remonta fora de ordem', () => {
  const payload = new Uint8Array(20_000);
  for (let i = 0; i < payload.length; i += 1) payload[i] = i & 0xff;
  const packets = fragmentPayload(1, KEYFRAME_FLAG, 0x0102, 0x03040506, 0x0708090a, payload);
  assert.ok(packets.length > 1);
  const restored = new Uint8Array(payload.byteLength);
  let offset = 0;
  const reversed = [...packets].reverse();
  const ordered = new Array<Uint8Array>(packets.length);
  for (const packet of reversed) {
    assert.ok(packet.byteLength <= MAX_PACKET_BYTES);
    const parsed = parsePacket(packet);
    if (!parsed) throw new Error('pacote inválido');
    assert.equal(parsed.seqNumber, 0x0102);
    assert.equal(parsed.streamId, 0x0708090a);
    assert.equal(parsed.keyframe, true);
    assert.equal(parsed.fragTotal, packets.length);
    ordered[parsed.fragIdx] = parsed.payload;
  }
  for (const chunk of ordered) {
    restored.set(chunk, offset);
    offset += chunk.byteLength;
  }
  assert.equal(offset, payload.byteLength);
  assert.equal(restored[0], payload[0]);
  assert.equal(restored[payload.length - 1], payload[payload.length - 1]);
  assert.equal(packets[0].byteLength >= HEADER_BYTES, true);
});

test('pacote curto ou maior que o MTU não vira frame', () => {
  assert.equal(parsePacket(new Uint8Array(8)), null);
  assert.equal(parsePacket(new Uint8Array(MAX_PACKET_BYTES + 1)), null);
});

test('espectadores desktop pares e ímpares cabem em dois filhos por relay', () => {
  const plan = {
    primaryRelayId: 'p1',
    secondaryRelayId: 'p2',
    splitEvenOdd: true,
    canLocalNodeRelay: true,
    sharerId: 'host',
  };
  const desktops = ['host', 'p1', 'p2', 'a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(viewersForRelay('p1', plan, desktops, 'host'), ['a', 'c']);
  assert.deepEqual(viewersForRelay('p2', plan, desktops, 'host'), ['b', 'd']);
  assert.deepEqual(directSenderIds(['p1', 'phone', 'a'], plan), ['phone', 'a']);
});

test('sem relay eleito a topologia continua a rota direta', () => {
  assert.equal(topologyView(null, true).text, 'Rota Direta P2P');
  assert.equal(topologyView({
    primaryRelayId: 'p9',
    secondaryRelayId: null,
    splitEvenOdd: false,
    canLocalNodeRelay: false,
  }, false).mode, 'direct');
  const active = topologyView({
    primaryRelayId: 'p9',
    secondaryRelayId: 'p4',
    splitEvenOdd: true,
    canLocalNodeRelay: true,
  }, true);
  assert.equal(active.text, 'Via Nó Relay IA (Zero-Transcoding)');
  assert.equal(active.relayNodeId, 'p9 / p4');
  assert.equal(canPlayEncodedLocally(), false);
  assert.equal(supportsEncodedStreams({}), false);
});

test('quem calcula o plano nao conta como carga o relay da propria live', () => {
  const plan = {
    primaryRelayId: 'p24',
    secondaryRelayId: 'p23',
    splitEvenOdd: false,
    canLocalNodeRelay: true,
    hops: [
      { peerId: 'p24', parentId: 'p10', hop: 1 },
      { peerId: 'p23', parentId: 'p24', hop: 2 },
      { peerId: 'p46', parentId: 'p24', hop: 2 },
      { peerId: 'p22', parentId: 'p23', hop: 3 },
    ],
  };
  // p23 repassa esta live: o anúncio dele não pode tirar a vaga que o próprio plano deu.
  assert.deepEqual(
    loadExcludingOwnRelay({ activeChildren: 1, activeRelayedStreams: 1 }, 'p23', plan),
    { activeChildren: 0, activeRelayedStreams: 0 },
  );
  // Relay de outra live continua contando.
  assert.deepEqual(
    loadExcludingOwnRelay({ activeChildren: 2, activeRelayedStreams: 2 }, 'p24', plan),
    { activeChildren: 1, activeRelayedStreams: 1 },
  );
  // Folha do plano: o anúncio vale inteiro.
  assert.deepEqual(
    loadExcludingOwnRelay({ activeChildren: 1, activeRelayedStreams: 1 }, 'p46', plan),
    { activeChildren: 1, activeRelayedStreams: 1 },
  );
  // Sem plano ou sem anúncio: nada a descontar, nunca negativo.
  assert.deepEqual(
    loadExcludingOwnRelay({ activeChildren: 0, activeRelayedStreams: 0 }, 'p23', plan),
    { activeChildren: 0, activeRelayedStreams: 0 },
  );
  assert.deepEqual(
    loadExcludingOwnRelay({ activeChildren: 1, activeRelayedStreams: 1 }, 'p23', null),
    { activeChildren: 1, activeRelayedStreams: 1 },
  );
});

test('quem anunciou falha no relay passa a receber direto do host', () => {
  const plan = {
    primaryRelayId: 'p26',
    secondaryRelayId: 'p27',
    splitEvenOdd: false,
    canLocalNodeRelay: true,
    hops: [
      { peerId: 'p26', parentId: 'p25', hop: 1 },
      { peerId: 'p27', parentId: 'p26', hop: 2 },
      { peerId: 'p23', parentId: 'p26', hop: 2 },
    ],
  };
  const fixed = planWithDirectFallback(plan, new Set([relayLinkId('p23', 'p26')]), 'p25');
  assert.deepEqual(fixed.hops, [
    { peerId: 'p26', parentId: 'p25', hop: 1 },
    { peerId: 'p27', parentId: 'p26', hop: 2 },
    { peerId: 'p23', parentId: 'p25', hop: 1 },
  ]);
  assert.equal(fixed.primaryRelayId, 'p26');
  // O plano original não muda.
  assert.equal(plan.hops[2].parentId, 'p26');
  // Sem falha, ou quem já é direto: o mesmo plano.
  assert.equal(planWithDirectFallback(plan, new Set(), 'p25'), plan);
  assert.equal(planWithDirectFallback(plan, new Set([relayLinkId('p26', 'p25')]), 'p25'), plan);
});

test('se todos os filhos de um relay cairam para o direto, o relay sai do plano', () => {
  const plan = {
    primaryRelayId: 'p26',
    secondaryRelayId: null,
    splitEvenOdd: false,
    canLocalNodeRelay: true,
    hops: [
      { peerId: 'p26', parentId: 'p25', hop: 1 },
      { peerId: 'p23', parentId: 'p26', hop: 2 },
    ],
  };
  const fixed = planWithDirectFallback(plan, new Set([relayLinkId('p23', 'p26')]), 'p25');
  assert.equal(fixed.primaryRelayId, null);
  assert.equal(fixed.secondaryRelayId, null);
  assert.deepEqual(fixed.hops, [
    { peerId: 'p26', parentId: 'p25', hop: 1 },
    { peerId: 'p23', parentId: 'p25', hop: 1 },
  ]);
});

test('par que falhou com outro pai nao tira o espectador do relay atual', () => {
  const plan = {
    primaryRelayId: 'p8',
    secondaryRelayId: null,
    splitEvenOdd: false,
    canLocalNodeRelay: true,
    hops: [
      { peerId: 'p8', parentId: 'p1', hop: 1 },
      { peerId: 'c', parentId: 'p8', hop: 2 },
    ],
  };
  assert.equal(planWithDirectFallback(plan, new Set([relayLinkId('c', 'p9')]), 'p1'), plan);
});

test('candidato ICE sem destino, como o servidor entrega, vai para o no relay', () => {
  assert.equal(relaySignalIsForMe(undefined, 'p31'), true);
  assert.equal(relaySignalIsForMe('p31', 'p31'), true);
  assert.equal(relaySignalIsForMe('p33', 'p31'), false);
});

test('peer sem carga medida nao concorre a relay', () => {
  assert.deepEqual(electionLoad(undefined, false), { uploadKbps: 0, cpuPercent: 100 });
  assert.deepEqual(electionLoad({ uploadKbps: 0, cpuPercent: 0 }, false), { uploadKbps: 0, cpuPercent: 0 });
  assert.deepEqual(electionLoad({ uploadKbps: 9_000, cpuPercent: 40 }, false), { uploadKbps: 9_000, cpuPercent: 40 });
  assert.deepEqual(electionLoad(undefined, true), { uploadKbps: 20_000, cpuPercent: 15 });
  assert.deepEqual(electionLoad({ uploadKbps: 0, cpuPercent: 100 }, true), { uploadKbps: 20_000, cpuPercent: 20 });
});

test('pares que falharam sao filtrados pela live de quem transmite', () => {
  const announcements: [string, { relayFailedLinks: { sharerId: string; parentId: string }[] }][] = [
    ['c1', { relayFailedLinks: [{ sharerId: 'h', parentId: 'p9' }, { sharerId: 'outra', parentId: 'p8' }] }],
    ['c2', { relayFailedLinks: [] }],
    ['c3', { relayFailedLinks: [{ sharerId: 'h', parentId: 'p7' }] }],
  ];
  assert.deepEqual(
    [...failedLinksForSharer(announcements, 'h')].sort(),
    [relayLinkId('c1', 'p9'), relayLinkId('c3', 'p7')],
  );
});

test('elo que caiu identifica a live que o pai do relay entregava', () => {
  const pending = new Map([['h1', 'p8']]);
  const active = new Map([['h2', 'p9']]);
  assert.equal(sharerOfRelayParent('p9', pending, active), 'h2');
  assert.equal(sharerOfRelayParent('p8', pending, active), 'h1');
  // O próprio host (elo direto) ou um peer qualquer não é pai de relay.
  assert.equal(sharerOfRelayParent('h2', pending, active), null);
  assert.equal(sharerOfRelayParent('p5', pending, active), null);
});

test('app antigo fica fora da arvore; navegador e app novo entram', () => {
  assert.equal(canJoinRelayTree(true, undefined), false);
  assert.equal(canJoinRelayTree(true, 1), false);
  assert.equal(canJoinRelayTree(true, 2), true);
  assert.equal(canJoinRelayTree(false, undefined), true);
});

test('quem desligou o repasse nunca e eleito, nem no QA', () => {
  const load = { uploadKbps: 90_000, cpuPercent: 3, relayOptOut: true };
  assert.deepEqual(relayElectionLoad(load, false), { uploadKbps: 0, cpuPercent: 100 });
  assert.deepEqual(relayElectionLoad(load, true), { uploadKbps: 0, cpuPercent: 100 });
});

test('repasse vem ligado, guarda a escolha e aguenta storage bloqueado', () => {
  const data = new Map<string, string>();
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
  assert.equal(relayShareEnabled(storage), true);
  setRelayShareEnabled(false, storage);
  assert.equal(relayShareEnabled(storage), false);
  setRelayShareEnabled(true, storage);
  assert.equal(relayShareEnabled(storage), true);
  assert.equal(relayShareEnabled({ getItem: () => { throw new Error('bloqueado'); } }), true);
});

test('quem transmite ou ja tem o no em outra live nao repassa esta', () => {
  assert.equal(relayTakenElsewhere(undefined, 'live'), false);
  assert.equal(relayTakenElsewhere({}, 'live'), false);
  assert.equal(relayTakenElsewhere({ relayNodeSharerId: 'live' }, 'live'), false);
  assert.equal(relayTakenElsewhere({ relayNodeSharerId: 'outra' }, 'live'), true);
  assert.equal(relayTakenElsewhere({ isCurrentlyBroadcasting: true, relayNodeSharerId: 'live' }, 'live'), true);
});
