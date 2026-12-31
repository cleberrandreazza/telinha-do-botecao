// Testes da contagem de conexões: sem rede, com fetch falso e pausa injetada (nada espera de verdade).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLine, summarize, fetchEntries, mergeDays, renderMarkdown, dayKey,
} from './connection-report.mjs';
import { createConnectionLog } from '../server/connection-log.mjs';

const SERVICE_URL = 'https://telinha-do-botecao.onrender.com';
const DIA = '2026-12-28T15:00:00Z';

/** Linha no formato exato de server/connection-log.mjs (sufixo de aviso incluso quando dado). */
function linha({ v = 'v1', s = 's1', etapa = 'sinais-completos', sufixo = '' } = {}) {
  return `[conexao] espectador=${v}(site 1.0.0) transmissor=${s}(app 0.1.27) etapa=${etapa}`
    + ` pedidos=1 offer=+1ms answer=+2ms rotas-transmissor=host rotas-espectador=host tempo=900ms${sufixo}`;
}

const ok = (rota = 'host/host', extra = '') => ` video=ok rota=${rota} ice=connected imagem=800ms${extra}`;
const nao = (ice, extra = '') => ` video=nao rota=host/host ice=${ice} esperou=15000ms${extra}`;

const entrada = (message, { timestamp = DIA, instance = 'i1', id } = {}) => ({
  message, timestamp, instance, ...(id !== undefined ? { id } : {}),
});

function diaUnico(entries) {
  const days = summarize(entries);
  assert.deepEqual(Object.keys(days), ['2026-12-28']);
  return days['2026-12-28'];
}

const sum = (day) => day.direto + day.turn + day.repasse + day.rede + day.semImagem
  + day.semResposta + day.semInformacao;

// ---------- parseLine ----------

test('parseLine ignora mensagem que não é do diário', () => {
  assert.equal(parseLine('outra coisa qualquer'), null);
  assert.equal(parseLine(undefined), null);
});

test('parseLine lê ids, etapa, vídeo, rota, ice e repasse sem os rótulos', () => {
  const parsed = parseLine(linha({ sufixo: ok('host/relay', ' via=repasse') }));
  assert.deepEqual(parsed, {
    viewer: 'v1', sharer: 's1', etapa: 'sinais-completos', video: 'ok',
    rota: 'host/relay', ice: 'connected', repasse: true, ipv6Espectador: null, transmissorApp: true, rotaDepois: null,
  });
});

test('parseLine não confunde rotas-transmissor com rota', () => {
  const parsed = parseLine(linha());
  assert.equal(parsed.rota, null);
  assert.equal(parsed.video, null);
});

// ---------- summarize: resultados ----------

test('cada resultado cai na coluna certa e a soma bate com pares', () => {
  const entries = [
    entrada(linha({ v: 'a', sufixo: ok('host/host') })),
    entrada(linha({ v: 'b', sufixo: ok('host/relay') })),
    entrada(linha({ v: 'c', sufixo: ok('host/host', ' via=repasse') })),
    entrada(linha({ v: 'd', sufixo: nao('failed') })),
    entrada(linha({ v: 'e', sufixo: nao('connected') })),
    entrada(linha({ v: 'f', sufixo: nao('-') })),
    entrada(linha({ v: 'g' })),
  ];
  const day = diaUnico(entries);
  assert.equal(day.pares, 7);
  assert.equal(day.direto, 1);
  assert.equal(day.turn, 1);
  assert.equal(day.repasse, 1);
  assert.equal(day.rede, 1);
  assert.equal(day.semImagem, 1);
  assert.equal(day.semResposta, 1);
  assert.equal(day.semInformacao, 1);
  assert.equal(day.abriuDepoisDeFalhar, 0);
  assert.equal(sum(day), day.pares);
});

test('só video=nao vale o último: ice connected vira semImagem mesmo depois de checking', () => {
  const day = diaUnico([
    entrada(linha({ sufixo: nao('checking') })),
    entrada(linha({ sufixo: nao('connected') }), { timestamp: '2026-12-28T15:00:05Z' }),
  ]);
  assert.equal(day.semImagem, 1);
  assert.equal(day.rede, 0);
});

test('ice new ou desconhecido vira semResposta', () => {
  assert.equal(diaUnico([entrada(linha({ sufixo: nao('new') }))]).semResposta, 1);
  assert.equal(diaUnico([entrada(linha({ sufixo: nao('estranho') }))]).semResposta, 1);
});

test('tentativa só com etapa e sem video= vira semInformacao', () => {
  const day = diaUnico([entrada(linha({ etapa: 'sem-answer' }))]);
  assert.equal(day.semInformacao, 1);
  assert.equal(day.pares, 1);
});

// ---------- summarize: repetidos e reabertura ----------

test('aviso-tardio e linhas repetidas do mesmo par não contam em dobro', () => {
  const day = diaUnico([
    entrada(linha({ sufixo: ok() }), { id: 'L1' }),
    entrada(linha({ etapa: 'aviso-tardio', sufixo: ok() }), { id: 'L2', timestamp: '2026-12-28T15:00:03Z' }),
    entrada(linha({ sufixo: ok() }), { id: 'L1' }),
    entrada(linha({ sufixo: ok() }), { timestamp: '2026-12-28T15:00:09Z' }),
    entrada(linha({ sufixo: ok() }), { timestamp: '2026-12-28T15:00:09Z' }),
  ]);
  assert.equal(day.pares, 1);
  assert.equal(day.direto, 1);
  assert.equal(day.abriuDepoisDeFalhar, 0);
});

test('falhar e depois abrir conta direto e soma em abriuDepoisDeFalhar', () => {
  const day = diaUnico([
    entrada(linha({ sufixo: nao('failed') })),
    entrada(linha({ sufixo: ok() }), { timestamp: '2026-12-28T15:01:00Z' }),
  ]);
  assert.equal(day.pares, 1);
  assert.equal(day.direto, 1);
  assert.equal(day.rede, 0);
  assert.equal(day.abriuDepoisDeFalhar, 1);
});

test('mesma dupla em instances diferentes conta duas vezes', () => {
  const day = diaUnico([
    entrada(linha({ sufixo: ok() }), { instance: 'a' }),
    entrada(linha({ sufixo: ok() }), { instance: 'b' }),
  ]);
  assert.equal(day.pares, 2);
  assert.equal(day.direto, 2);
});

test('virada do dia usa o dia de São Paulo, não UTC', () => {
  const days = summarize([
    entrada(linha({ sufixo: ok() }), { timestamp: '2026-12-28T02:30:00Z' }), // 27/12 23:30 em SP
    entrada(linha({ sufixo: ok() }), { timestamp: '2026-12-28T03:30:00Z' }), // 28/12 00:30 em SP
  ]);
  assert.equal(days['2026-12-27'].pares, 1);
  assert.equal(days['2026-12-28'].pares, 1);
  assert.equal(dayKey(new Date('2026-12-28T02:30:00Z')), '2026-12-27');
});

test('linha gerada por createConnectionLog entra no resumo com o formato atual', () => {
  const linhas = [];
  let agora = Date.parse(DIA);
  const log = createConnectionLog({
    write: (message) => linhas.push(message),
    now: () => agora,
    setTimer: () => null,
    clearTimer: () => {},
  });
  const viewer = { id: 'v1', kind: 'site', version: '1.0.0' };
  const sharer = { id: 's1', kind: 'app', version: '0.1.27' };
  log.requested({ linkId: 'L1', viewer, sharer });
  log.signal({ type: 'offer', linkId: 'L1', fromId: 's1', toId: 'v1' });
  agora += 500;
  log.signal({ type: 'answer', linkId: 'L1', fromId: 'v1', toId: 's1' });
  log.reported({
    viewer, sharer, outcome: 'video', localRoute: 'host', remoteRoute: 'relay', ice: 'connected', elapsedMs: 800,
  });
  const viewer2 = { id: 'v2', kind: 'site', version: '1.0.0' };
  log.reported({
    viewer: viewer2, sharer, outcome: 'sem-video', localRoute: 'host', remoteRoute: 'host', ice: 'failed', elapsedMs: 15000,
  });

  assert.equal(linhas.length, 2);
  assert.equal(parseLine(linhas[0]).video, 'ok');
  const day = diaUnico(linhas.map((message) => entrada(message)));
  assert.equal(day.pares, 2);
  assert.equal(day.turn, 1);
  assert.equal(day.rede, 1);
});

// ---------- IPv6 no TURN (issue #94) ----------

/** Linha do diário com os campos de IPv6; `rotaTransmissor` = 'app 0.1.27' ou 'site'. */
function linhaIpv6({ v = 'v1', s = 's1', rotaTransmissor = 'app 0.1.27', ipv6 = null, sufixo = '' } = {}) {
  const campo = ipv6 === null ? '' : ` ipv6-transmissor=- ipv6-espectador=${ipv6}`;
  return `[conexao] espectador=${v}(site 1.0.0) transmissor=${s}(${rotaTransmissor}) etapa=sinais-completos`
    + ` pedidos=1 offer=+1ms answer=+2ms rotas-transmissor=host rotas-espectador=host${campo} tempo=900ms${sufixo}`;
}

const avisoTurn = (v = 'v1', s = 's1') => `[conexao] espectador=${v}(site 1.0.0) transmissor=${s}(app 0.1.27)`
  + ' etapa=aviso-tardio video=ok rota=host/relay ice=connected imagem=800ms';

test('parseLine lê ipv6-espectador e se o transmissor é app', () => {
  assert.equal(parseLine(linhaIpv6({ ipv6: 'sim' })).ipv6Espectador, 'sim');
  assert.equal(parseLine(linhaIpv6({ ipv6: 'nao' })).ipv6Espectador, 'nao');
  assert.equal(parseLine(linhaIpv6({ ipv6: 'talvez' })).ipv6Espectador, null);
  assert.equal(parseLine(linhaIpv6({ ipv6: null })).ipv6Espectador, null);
  assert.equal(parseLine(linhaIpv6({ rotaTransmissor: 'site' })).transmissorApp, false);
  assert.equal(parseLine(linhaIpv6({ rotaTransmissor: 'app' })).transmissorApp, true);
});

test('TURN de transmissor app separa IPv6 sim, nao e sem informação', () => {
  const day = diaUnico([
    entrada(linhaIpv6({ v: 'a', ipv6: 'sim' }) + ok('host/relay')),
    entrada(linhaIpv6({ v: 'b', ipv6: 'nao' }) + ok('host/relay')),
    entrada(linhaIpv6({ v: 'c', ipv6: null }) + ok('host/relay')),
  ]);
  assert.equal(day.turn, 3);
  assert.equal(day.turnIpv6Sim, 1);
  assert.equal(day.turnIpv6Nao, 1);
});

test('transmissor pelo site não entra nas colunas de IPv6', () => {
  const day = diaUnico([entrada(linhaIpv6({ v: 'a', rotaTransmissor: 'site', ipv6: 'sim' }) + ok('host/relay'))]);
  assert.equal(day.turn, 1);
  assert.equal(day.turnIpv6Sim, 0);
  assert.equal(day.turnIpv6Nao, 0);
});

test('IPv6 numa linha e video=ok num aviso-tardio do mesmo par contam como TURN com IPv6', () => {
  const day = diaUnico([
    entrada(linhaIpv6({ v: 'a', ipv6: 'sim' })),
    entrada(avisoTurn('a'), { timestamp: '2026-12-28T15:00:05Z' }),
  ]);
  assert.equal(day.pares, 1);
  assert.equal(day.turn, 1);
  assert.equal(day.turnIpv6Sim, 1);
  assert.equal(day.turnIpv6Nao, 0);
});

test('linha gerada por createConnectionLog com IPv6 chega ao resumo ponta a ponta', () => {
  const linhas = [];
  let agora = Date.parse(DIA);
  const log = createConnectionLog({
    write: (message) => linhas.push(message),
    now: () => agora,
    setTimer: () => null,
    clearTimer: () => {},
  });
  const sharer = { id: 's1', kind: 'app', version: '0.1.27' };
  const viewerA = { id: 'va', kind: 'site', version: '1.0.0' };
  const viewerB = { id: 'vb', kind: 'site', version: '1.0.0' };
  log.requested({ linkId: 'LA', viewer: viewerA, sharer });
  log.signal({ type: 'answer', linkId: 'LA', fromId: 'va', candidate: 'candidate:1 1 udp 2 2001:db8::1 9 typ host' });
  agora += 300;
  log.reported({
    viewer: viewerA, sharer, outcome: 'video', localRoute: 'host', remoteRoute: 'relay', ice: 'connected', elapsedMs: 800,
  });
  log.requested({ linkId: 'LB', viewer: viewerB, sharer });
  log.signal({ type: 'answer', linkId: 'LB', fromId: 'vb', candidate: 'candidate:5 1 udp 6 203.0.113.9 9 typ srflx raddr 0.0.0.0' });
  log.reported({
    viewer: viewerB, sharer, outcome: 'video', localRoute: 'srflx', remoteRoute: 'relay', ice: 'connected', elapsedMs: 900,
  });

  const texto = linhas.join('\n');
  assert.ok(!texto.includes('2001:db8') && !texto.includes('203.0.113'));
  const day = diaUnico(linhas.map((message, i) => entrada(message, { id: i + 1 })));
  assert.equal(day.turn, 2);
  assert.equal(day.turnIpv6Sim, 1);
  assert.equal(day.turnIpv6Nao, 1);
});

test('histórico antigo sem os campos de IPv6 é aceito e aparece como n/d', () => {
  const merged = mergeDays(
    { version: 1, days: { '2026-12-20': totais(5, { turn: 2 }) } },
    { '2026-12-28': comIpv6(totais(2, { turn: 1 }), 1, 0) },
    ['2026-12-28'],
  );
  assert.deepEqual(merged.days['2026-12-20'], totais(5, { turn: 2 }));
  const md = renderMarkdown(merged.days, '2026-12-29');
  const antigo = md.split('\n').find((l) => l.startsWith('| 2026-12-20 |'));
  const novo = md.split('\n').find((l) => l.startsWith('| 2026-12-28 |'));
  assert.match(antigo, / \| n\/d \| n\/d \|$/);
  // 2026-12-28 é dia coberto pela coleta: nasce com zeros, não com n/d.
  assert.match(novo, / \| 1 \| 0 \| 0 \| 0 \| 0 \| 0 \| 0 \|$/);
  assert.match(md.split('\n').find((l) => l.startsWith('| **Total** |')), / \| 1 \| 0 \| 0 \| 0 \| 0 \| 0 \| 0 \|$/);

  const soAntigo = renderMarkdown({ '2026-12-20': totais(5, { turn: 2 }) }, '2026-12-29');
  assert.match(soAntigo.split('\n').find((l) => l.startsWith('| **Total** |')), / \| n\/d \| n\/d \|$/);
});

test('valor negativo ou não inteiro de IPv6 é recusado sem gravar', () => {
  assert.throws(() => mergeDays({ version: 1, days: { '2026-12-28': { ...totais(1), turnIpv6Sim: -1 } } }, {}, []), /inválido/);
  assert.throws(() => mergeDays({ version: 1, days: { '2026-12-28': { ...totais(1), turnIpv6Nao: 1.5 } } }, {}, []), /inválido/);
});

test('colunas de IPv6 ficam no fim e a frase usa N e X', () => {
  const md = renderMarkdown({
    '2026-12-27': { ...totais(4, { turn: 4 }), turnIpv6Sim: 3, turnIpv6Nao: 1 },
  }, '2026-12-28');
  assert.match(md, /\| Abriu após falhar \| TURN com IPv6 \| TURN sem IPv6 \|/);
  assert.match(md, /Dos 4 pares do app no TURN com IPv6 conhecido, 75\.0% têm espectador com IPv6\./);
  assert.match(md, /só contam transmissões do app/);
  const vazio = renderMarkdown({ '2026-12-27': totais(3, { semInformacao: 3 }) }, '2026-12-28');
  assert.match(vazio, /Dos 0 pares do app no TURN com IPv6 conhecido, n\/d têm espectador com IPv6\./);
});

// ---------- falha de rede mesmo com outro resultado final ----------

const tardio = (v, sufixo) => `[conexao] espectador=${v}(site 1.0.0) transmissor=s1(app 0.1.27) etapa=aviso-tardio${sufixo}`;

test('checking e depois ice=- vira semResposta e conta falha de rede', () => {
  const day = diaUnico([
    entrada(linhaIpv6({ v: 'a', sufixo: nao('checking') })),
    entrada(tardio('a', nao('-'))),
  ]);
  assert.equal(day.semResposta, 1);
  assert.equal(day.rede, 0);
  assert.equal(day.algumaFalhaRede, 1);
});

test('falha de rede e depois video=ok vira direto e conta falha de rede', () => {
  const day = diaUnico([
    entrada(linhaIpv6({ v: 'a', sufixo: nao('checking') })),
    entrada(tardio('a', ok('srflx/srflx'))),
  ]);
  assert.equal(day.direto, 1);
  assert.equal(day.algumaFalhaRede, 1);
});

test('só ice=- não conta como falha de rede', () => {
  const day = diaUnico([entrada(linhaIpv6({ v: 'a', sufixo: nao('-') }))]);
  assert.equal(day.semResposta, 1);
  assert.equal(day.algumaFalhaRede, 0);
});

test('duas falhas de rede do mesmo par contam uma vez', () => {
  const day = diaUnico([
    entrada(linhaIpv6({ v: 'a', sufixo: nao('checking') })),
    entrada(tardio('a', nao('failed'))),
  ]);
  assert.equal(day.pares, 1);
  assert.equal(day.rede, 1);
  assert.equal(day.algumaFalhaRede, 1);
});

test('falha de rede com IPv6 sim, nao e desconhecido', () => {
  const day = diaUnico([
    entrada(linhaIpv6({ v: 'a', ipv6: 'sim', sufixo: nao('checking') })),
    entrada(linhaIpv6({ v: 'b', ipv6: 'nao', sufixo: nao('checking') })),
    entrada(linhaIpv6({ v: 'c', ipv6: null, sufixo: nao('checking') })),
  ]);
  assert.equal(day.algumaFalhaRede, 3);
  assert.equal(day.falhaRedeIpv6Sim, 1);
  assert.equal(day.falhaRedeIpv6Nao, 1);
});

test('transmissor pelo site conta em algumaFalhaRede mas não nas colunas de IPv6', () => {
  const day = diaUnico([
    entrada(linhaIpv6({ v: 'a', rotaTransmissor: 'site', ipv6: 'sim', sufixo: nao('checking') })),
  ]);
  assert.equal(day.algumaFalhaRede, 1);
  assert.equal(day.falhaRedeIpv6Sim, 0);
  assert.equal(day.falhaRedeIpv6Nao, 0);
});

test('sequência real: checking com IPv6, depois ice=-, depois video=ok continua contando a falha', () => {
  const day = diaUnico([
    entrada(linhaIpv6({ v: 'a', ipv6: 'sim', sufixo: nao('checking') })),
    entrada(tardio('a', ' video=nao rota=-/- ice=- esperou=20000ms')),
    entrada(tardio('a', ok('srflx/srflx'))),
  ]);
  assert.equal(day.pares, 1);
  assert.equal(day.direto, 1);
  assert.equal(sum(day), day.pares);
  assert.equal(day.algumaFalhaRede, 1);
  assert.equal(day.falhaRedeIpv6Sim, 1);
  assert.equal(day.falhaRedeIpv6Nao, 0);
});

test('histórico só com os campos de TURN IPv6 continua válido e mostra n/d nas colunas novas', () => {
  const merged = mergeDays({
    version: 1,
    days: { '2026-12-20': { ...totais(5), turnIpv6Sim: 2, turnIpv6Nao: 1 } },
  }, {}, []);
  assert.equal(merged.version, 1);
  const md = renderMarkdown(merged.days, '2026-12-29');
  const linhaDia = md.split('\n').find((l) => l.startsWith('| 2026-12-20 |'));
  const linhaTotal = md.split('\n').find((l) => l.startsWith('| **Total** |'));
  assert.match(linhaDia, / \| 2 \| 1 \| n\/d \| n\/d \| n\/d \| n\/d \| n\/d \|$/);
  assert.match(linhaTotal, / \| 2 \| 1 \| n\/d \| n\/d \| n\/d \| n\/d \| n\/d \|$/);
});

test('valor negativo ou não inteiro de falha de rede é recusado', () => {
  assert.throws(() => mergeDays({ version: 1, days: { '2026-12-28': { ...totais(1), algumaFalhaRede: -1 } } }, {}, []), /inválido/);
  assert.throws(() => mergeDays({ version: 1, days: { '2026-12-28': { ...totais(1), falhaRedeIpv6Sim: 1.5 } } }, {}, []), /inválido/);
});

test('colunas de falha, frase e legenda da falha de rede', () => {
  const md = renderMarkdown({
    '2026-12-27': { ...totais(4), algumaFalhaRede: 3, falhaRedeIpv6Sim: 1, falhaRedeIpv6Nao: 2 },
  }, '2026-12-28');
  assert.match(md, /\| TURN sem IPv6 \| Alguma falha de rede \| Falha com IPv6 \| Falha sem IPv6 \|/);
  assert.match(md, /Dos 3 pares do app com falha de rede e IPv6 conhecido, 33\.3% têm espectador com IPv6\./);
  assert.match(md, /conta também quem abriu depois ou terminou com outro resultado, por isso não entra na soma/);
});

// ---------- fetchEntries ----------

const jsonResp = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: new Headers(headers),
  json: async () => body,
});

function fakeRender(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const parsed = new URL(String(url));
    calls.push({ url: parsed, init });
    return handler(parsed, calls);
  };
  return { fetchImpl, calls };
}

const servicoAlvo = (cursor) => ({
  service: { id: 'srv-alvo', ownerId: 'dono-alvo', serviceDetails: { url: SERVICE_URL } },
  cursor,
});

const pagina100 = () => Array.from({ length: 100 }, (_, i) => ({
  service: { id: `outro-${i}`, ownerId: 'outro-dono', serviceDetails: { url: `https://outro-${i}.example` } },
  cursor: `c${i}`,
}));

const logsBody = (logs, extra = {}) => ({ hasMore: false, logs, ...extra });

const START = new Date('2026-12-23T03:00:00.000Z');
const END = new Date('2026-12-28T12:00:00.000Z');

test('fetchEntries segue o cursor dos serviços e a paginação dos logs sem repetir linha', async () => {
  const sleeps = [];
  const sleep = async (ms) => { sleeps.push(ms); };
  const { fetchImpl, calls } = fakeRender((url) => {
    if (url.pathname === '/v1/services') {
      return jsonResp(200, url.searchParams.get('cursor') === 'c99'
        ? [servicoAlvo('cfim')]
        : pagina100());
    }
    if (url.searchParams.get('startTime') === START.toISOString()) {
      return jsonResp(200, logsBody([
        { id: 'l1', message: linha(), timestamp: '2026-12-24T10:00:00Z', labels: [{ name: 'instance', value: 'i1' }] },
        { id: 'l2', message: linha(), timestamp: '2026-12-24T10:00:01Z', labels: [{ name: 'instance', value: 'i1' }] },
      ], { hasMore: true, nextStartTime: '2026-12-24T10:00:01Z', nextEndTime: END.toISOString() }));
    }
    return jsonResp(200, logsBody([
      { id: 'l2', message: linha(), timestamp: '2026-12-24T10:00:01Z', labels: [{ name: 'instance', value: 'i1' }] },
      { id: 'l3', message: linha({ etapa: 'aviso-tardio' }), timestamp: '2026-12-24T10:00:02Z', labels: [] },
    ]));
  });

  const entries = await fetchEntries({ key: 'chave-de-teste', start: START, end: END, fetchImpl, sleep });
  assert.equal(entries.length, 3);
  assert.deepEqual(entries.map((e) => e.id), ['l1', 'l2', 'l3']);
  assert.equal(entries[0].instance, 'i1');
  assert.equal(entries[2].instance, '?');

  const logCalls = calls.filter((c) => c.url.pathname === '/v1/logs');
  assert.equal(logCalls.length, 2);
  assert.equal(logCalls[0].url.searchParams.get('text'), 'conexao');
  assert.equal(logCalls[0].url.searchParams.get('resource'), 'srv-alvo');
  assert.equal(logCalls[0].url.searchParams.get('ownerId'), 'dono-alvo');
  assert.equal(logCalls[0].init.headers.Authorization, 'Bearer chave-de-teste');
  assert.equal(logCalls[1].url.searchParams.get('startTime'), '2026-12-24T10:00:01Z');
  assert.ok(sleeps.every((ms) => ms === 2100), 'pausa de 2,1 s entre chamadas');
  assert.ok(sleeps.length >= 3);
});

test('fetchEntries tenta de novo em 429 respeitando Retry-After', async () => {
  const sleeps = [];
  const { fetchImpl, calls } = fakeRender((url, todas) => {
    if (url.pathname === '/v1/services') return jsonResp(200, [servicoAlvo('x')]);
    const logCalls = todas.filter((c) => c.url.pathname === '/v1/logs').length;
    if (logCalls === 1) return jsonResp(429, {}, { 'retry-after': '3' });
    return jsonResp(200, logsBody([]));
  });
  await fetchEntries({
    key: 'k', start: START, end: END, fetchImpl, sleep: async (ms) => { sleeps.push(ms); },
  });
  assert.equal(calls.filter((c) => c.url.pathname === '/v1/logs').length, 2);
  assert.ok(sleeps.includes(3000));
});

test('fetchEntries desiste depois de 3 novas tentativas em 5xx e não mostra o corpo', async () => {
  const { fetchImpl, calls } = fakeRender((url) => {
    if (url.pathname === '/v1/services') return jsonResp(200, [servicoAlvo('x')]);
    return jsonResp(500, { erro: 'segredo-no-corpo' });
  });
  await assert.rejects(
    fetchEntries({ key: 'chave-secreta-abc', start: START, end: END, fetchImpl, sleep: async () => {} }),
    (error) => {
      assert.match(error.message, /HTTP 500/);
      assert.doesNotMatch(error.message, /segredo-no-corpo|chave-secreta-abc/);
      return true;
    },
  );
  assert.equal(calls.filter((c) => c.url.pathname === '/v1/logs').length, 4);
});

test('teto de 300 páginas é erro e não devolve coleta parcial', async () => {
  const base = Date.parse('2026-12-23T03:00:00Z');
  const { fetchImpl, calls } = fakeRender((url, todas) => {
    if (url.pathname === '/v1/services') return jsonResp(200, [servicoAlvo('x')]);
    const n = todas.filter((c) => c.url.pathname === '/v1/logs').length;
    return jsonResp(200, logsBody([], {
      hasMore: true,
      nextStartTime: new Date(base + n * 60_000).toISOString(),
      nextEndTime: END.toISOString(),
    }));
  });
  await assert.rejects(
    fetchEntries({ key: 'k', start: START, end: END, fetchImpl, sleep: async () => {} }),
    /300 páginas/,
  );
  assert.equal(calls.filter((c) => c.url.pathname === '/v1/logs').length, 300);
});

test('paginação que não avança o tempo é erro, não laço', async () => {
  const { fetchImpl } = fakeRender((url) => {
    if (url.pathname === '/v1/services') return jsonResp(200, [servicoAlvo('x')]);
    return jsonResp(200, logsBody([], { hasMore: true, nextStartTime: START.toISOString(), nextEndTime: END.toISOString() }));
  });
  await assert.rejects(
    fetchEntries({ key: 'k', start: START, end: END, fetchImpl, sleep: async () => {} }),
    /não avançou/,
  );
});

test('serviço não encontrado é erro claro', async () => {
  const { fetchImpl, calls } = fakeRender(() => jsonResp(200, []));
  await assert.rejects(
    fetchEntries({ key: 'k', start: START, end: END, fetchImpl, sleep: async () => {} }),
    /não encontrado/,
  );
  assert.equal(calls.length, 1);
});

test('falha de rede não vaza a mensagem do erro original nem a chave', async () => {
  const fetchImpl = async () => { throw new TypeError('falhou com chave-secreta-xyz'); };
  await assert.rejects(
    fetchEntries({ key: 'chave-secreta-xyz', start: START, end: END, fetchImpl, sleep: async () => {} }),
    (error) => {
      assert.doesNotMatch(error.message, /chave-secreta-xyz/);
      return true;
    },
  );
});

// ---------- mergeDays ----------

// Dia novo da coleta traz os campos opcionais (IPv6 e falha de rede) zerados.
const comIpv6 = (t, sim = 0, nao = 0) => ({
  ...t,
  turnIpv6Sim: sim, turnIpv6Nao: nao, algumaFalhaRede: 0, falhaRedeIpv6Sim: 0, falhaRedeIpv6Nao: 0,
  turnVirouDireto: 0, turnFicou: 0,
});

// Totais coerentes: sem `direto` explícito, direto recebe o que sobra dos outros resultados.
const totais = (pares, extra = {}) => {
  const t = {
    pares, direto: 0, turn: 0, repasse: 0, rede: 0, semImagem: 0, semResposta: 0,
    semInformacao: 0, abriuDepoisDeFalhar: 0, ...extra,
  };
  if (!('direto' in extra)) {
    t.direto = pares - (t.turn + t.repasse + t.rede + t.semImagem + t.semResposta + t.semInformacao);
  }
  return t;
};

test('mergeDays preserva dia antigo e troca o dia coberto, zerando o que a coleta não viu', () => {
  const saved = {
    version: 1,
    days: { '2026-12-20': totais(5), '2026-12-27': totais(9), '2026-12-26': totais(4) },
  };
  const fresh = { '2026-12-28': totais(3) };
  const merged = mergeDays(saved, fresh, ['2026-12-27', '2026-12-28']);
  assert.deepEqual(merged.days['2026-12-20'], totais(5));
  assert.deepEqual(merged.days['2026-12-26'], totais(4));
  assert.deepEqual(merged.days['2026-12-27'], comIpv6(totais(0)));
  assert.deepEqual(merged.days['2026-12-28'], comIpv6(totais(3)));
});

test('mergeDays sem histórico salvo começa do que a coleta trouxe', () => {
  const merged = mergeDays(null, {}, ['2026-12-28']);
  assert.deepEqual(merged, { version: 1, days: { '2026-12-28': comIpv6(totais(0)) } });
});

test('mergeDays recusa histórico salvo inválido sem apagar nada', () => {
  assert.throws(() => mergeDays({ version: 2, days: {} }, {}, []), /inválido/);
  assert.throws(() => mergeDays({ version: 1, days: { '28/12': totais(1) } }, {}, []), /inválido/);
  assert.throws(() => mergeDays({ version: 1, days: { '2026-12-28': { pares: -1 } } }, {}, []), /inválido/);
});

// ---------- renderMarkdown ----------

test('renderMarkdown mostra dias do mais novo ao mais antigo, total e parcial sem ids', () => {
  const md = renderMarkdown({
    '2026-12-26': totais(2, { turn: 1 }),
    '2026-12-28': totais(4, { rede: 1, semInformacao: 1, abriuDepoisDeFalhar: 1 }),
  }, '2026-12-28');
  assert.match(md, /2026-12-28 \(parcial\)/);
  assert.ok(md.indexOf('2026-12-28') < md.indexOf('2026-12-26'));
  assert.match(md, /\*\*Total\*\*/);
  assert.match(md, /Porcentagens sobre os 5 pares com informação \(de 6\)/);
  assert.doesNotMatch(md, /espectador=|transmissor=|\bv1\b|\bs1\b|NaN|Infinity/);
});

test('renderMarkdown sem divisão por zero quando nada tem informação', () => {
  const md = renderMarkdown({ '2026-12-27': totais(3, { semInformacao: 3, direto: 0 }) }, '2026-12-28');
  assert.match(md, /direto n\/d, TURN n\/d, falha de rede n\/d/);
  assert.doesNotMatch(md, /NaN/);
});

test('renderMarkdown sem nenhum dia avisa e não quebra', () => {
  assert.match(renderMarkdown({}, '2026-12-28'), /Ainda não há dados/);
});

// ---------- rota medida de novo 15 s depois da imagem ----------

const rotaDepois = (rota, { v = 'a', via = '' } = {}) => `[conexao] espectador=${v}(site 1.0.0) transmissor=s1(app 0.1.27)`
  + ` etapa=rota-depois rota-depois=${rota}${via}`;

test('parseLine lê rota-depois e via, e linha comum fica com null', () => {
  assert.equal(parseLine(rotaDepois('host/relay')).rotaDepois, 'host/relay');
  assert.equal(parseLine(rotaDepois('host/host', { via: ' via=repasse' })).repasse, true);
  assert.equal(parseLine(linhaIpv6({ ipv6: 'sim' })).rotaDepois, null);
});

test('linha rota-depois não muda o resultado do par', () => {
  const day = diaUnico([
    entrada(linhaIpv6({ v: 'a' }) + ok('host/relay')),
    entrada(rotaDepois('host/host')),
  ]);
  assert.equal(day.pares, 1);
  assert.equal(day.turn, 1);
  assert.equal(sum(day), day.pares);
});

test('grupo só com rota-depois não vira par', () => {
  assert.deepEqual(summarize([entrada(rotaDepois('host/relay'))]), {});
});

test('TURN que virou direto conta em turnVirouDireto', () => {
  const day = diaUnico([
    entrada(linhaIpv6({ v: 'a' }) + ok('host/relay')),
    entrada(rotaDepois('host/host')),
  ]);
  assert.equal(day.turnVirouDireto, 1);
  assert.equal(day.turnFicou, 0);
});

test('TURN que continua em relay conta em turnFicou', () => {
  const day = diaUnico([
    entrada(linhaIpv6({ v: 'a' }) + ok('host/relay')),
    entrada(rotaDepois('host/relay')),
  ]);
  assert.equal(day.turnVirouDireto, 0);
  assert.equal(day.turnFicou, 1);
});

test('TURN sem medição de novo fica fora das duas colunas', () => {
  const day = diaUnico([entrada(linhaIpv6({ v: 'a' }) + ok('host/relay'))]);
  assert.equal(day.turn, 1);
  assert.equal(day.turnVirouDireto, 0);
  assert.equal(day.turnFicou, 0);
});

test('via=repasse ou parte - na medição não conta nas duas colunas', () => {
  const day = diaUnico([
    entrada(linhaIpv6({ v: 'a' }) + ok('host/relay')),
    entrada(rotaDepois('host/host', { via: ' via=repasse' })),
    entrada(rotaDepois('-/relay')),
  ]);
  assert.equal(day.turnVirouDireto, 0);
  assert.equal(day.turnFicou, 0);
});

test('par que já era direto não entra nas colunas de TURN', () => {
  const day = diaUnico([
    entrada(linhaIpv6({ v: 'a' }) + ok('host/host')),
    entrada(rotaDepois('host/relay')),
  ]);
  assert.equal(day.direto, 1);
  assert.equal(day.turnFicou, 0);
});

test('vale a última medição de rota-depois do grupo', () => {
  const day = diaUnico([
    entrada(linhaIpv6({ v: 'a' }) + ok('host/relay')),
    entrada(rotaDepois('host/relay')),
    entrada(rotaDepois('host/host')),
  ]);
  assert.equal(day.turnVirouDireto, 1);
  assert.equal(day.turnFicou, 0);
});

test('histórico antigo sem as colunas de rota aparece como n/d', () => {
  const md = renderMarkdown({ '2026-12-20': totais(5, { turn: 2 }) }, '2026-12-29');
  const linhaDia = md.split('\n').find((l) => l.startsWith('| 2026-12-20 |'));
  assert.match(linhaDia, / \| n\/d \| n\/d \| n\/d \| n\/d \| n\/d \| n\/d \| n\/d \|$/);
  assert.match(md, /\| TURN virou direto \| TURN ficou \|/);
});

test('valor negativo nas colunas de rota é recusado', () => {
  assert.throws(() => mergeDays({ version: 1, days: { '2026-12-28': { ...totais(1), turnVirouDireto: -1 } } }, {}, []), /inválido/);
});

test('frase e legenda das colunas de rota depois de 15 s', () => {
  const md = renderMarkdown({
    '2026-12-27': { ...totais(4, { turn: 4 }), turnVirouDireto: 1, turnFicou: 3 },
  }, '2026-12-28');
  assert.match(md, /Dos 4 pares no TURN medidos de novo após 15 s, 25\.0% passaram para rota direta\./);
  assert.match(md, /\*\*TURN virou direto\*\* e \*\*TURN ficou\*\*/);
});

test('ponta a ponta: createConnectionLog e rota-depois viram as colunas certas', () => {
  const linhas = [];
  let agora = Date.parse(DIA);
  const log = createConnectionLog({
    write: (message) => linhas.push(message),
    now: () => agora,
    setTimer: () => null,
    clearTimer: () => {},
  });
  const sharer = { id: 's1', kind: 'app', version: '0.1.27' };
  const viewerA = { id: 'va', kind: 'site', version: '1.0.0' };
  const viewerB = { id: 'vb', kind: 'site', version: '1.0.0' };
  log.requested({ linkId: 'LA', viewer: viewerA, sharer });
  log.reported({ viewer: viewerA, sharer, outcome: 'video', localRoute: 'host', remoteRoute: 'relay', ice: 'connected', elapsedMs: 800 });
  agora += 15_000;
  log.routeLater({ viewer: viewerA, sharer, localRoute: 'host', remoteRoute: 'host', viaRelayPeer: false });
  log.requested({ linkId: 'LB', viewer: viewerB, sharer });
  log.reported({ viewer: viewerB, sharer, outcome: 'video', localRoute: 'host', remoteRoute: 'relay', ice: 'connected', elapsedMs: 800 });
  log.routeLater({ viewer: viewerB, sharer, localRoute: 'host', remoteRoute: 'relay', viaRelayPeer: false });

  const day = diaUnico(linhas.map((message, i) => entrada(message, { id: i + 1 })));
  assert.equal(day.pares, 2);
  assert.equal(day.turn, 2);
  assert.equal(day.turnVirouDireto, 1);
  assert.equal(day.turnFicou, 1);
});
