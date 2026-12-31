#!/usr/bin/env node
// Contagem diária de conexões: lê as linhas `[conexao]` do log do Render e publica só TOTAIS por dia.
//
//   RENDER_API_KEY=... node scripts/connection-report.mjs --history <arquivo.json>
//
// Privacidade: o repositório e os logs do Actions são públicos. Este script nunca imprime linha de log,
// id de pessoa, id de serviço/dono, corpo de resposta da API nem a chave, nem em mensagem de erro.
// Erro mostra só a etapa e o status HTTP. O histórico guarda só contagens por dia.
//
// Formato das linhas: server/connection-log.mjs (createConnectionLog).
import { readFile, writeFile, appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const API = 'https://api.render.com/v1';
const SERVICE_URL = 'https://telinha-do-botecao.onrender.com';
const TZ = 'America/Sao_Paulo';
const PAGE_LIMIT = 100;
const MAX_LOG_PAGES = 300;
const CALL_GAP_MS = 2100; // limite da API: 30 chamadas por minuto
const RETRIES = 3;
const RETRY_BASE_MS = 2000;
const DAYS_BACK = 5;
// Dia da v0.1.44, a primeira que avisa se a imagem chegou. Antes disso o zero pareceria falta de uso.
const FIRST_DAY = '2026-12-28';
const LINE_PREFIX = '[conexao] ';
const PAIR_PATTERN = /espectador=([^\s()]+)\([^)]*\) transmissor=([^\s()]+)\([^)]*\)/;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TOTAL_FIELDS = [
  'pares', 'direto', 'turn', 'repasse', 'rede', 'semImagem', 'semResposta', 'semInformacao', 'abriuDepoisDeFalhar',
];
// Acrescentados depois (issues #94 e falha de rede): históricos antigos não têm; ausente = n/d, não zero.
const OPTIONAL_FIELDS = [
  'turnIpv6Sim', 'turnIpv6Nao', 'algumaFalhaRede', 'falhaRedeIpv6Sim', 'falhaRedeIpv6Nao', 'turnVirouDireto', 'turnFicou',
];
// Estados ICE que contam como falha de rede (usado também pelo resultado 'rede').
const REDE_ICE = ['checking', 'failed', 'disconnected', 'closed'];

const dayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
});

const zeroDay = () => Object.fromEntries(TOTAL_FIELDS.map((field) => [field, 0]));
// Dia novo (coletado agora) já nasce com os campos opcionais em zero.
const zeroDayOpcional = () => ({ ...zeroDay(), ...Object.fromEntries(OPTIONAL_FIELDS.map((field) => [field, 0])) });

/** Dia 'AAAA-MM-DD' no fuso de São Paulo. */
export function dayKey(date) {
  const parts = Object.fromEntries(dayFormatter.formatToParts(date).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Soma dias a uma chave 'AAAA-MM-DD' sem depender do fuso local. */
function addDays(key, amount) {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + amount)).toISOString().slice(0, 10);
}

/** Meia-noite de São Paulo. O fuso é fixo (-03:00): o Brasil não usa horário de verão desde 2019. */
function startOfDayIso(key) {
  return new Date(`${key}T00:00:00-03:00`).toISOString();
}

/** Lê uma linha `[conexao] ...`. Devolve null para qualquer outra mensagem. */
export function parseLine(message) {
  if (typeof message !== 'string' || !message.startsWith(LINE_PREFIX)) return null;
  const pair = PAIR_PATTERN.exec(message);
  if (!pair) return null;
  const field = (name) => {
    const found = new RegExp(`(?:^| )${name}=(\\S+)`).exec(message);
    return found ? found[1] : null;
  };
  const video = field('video');
  const ipv6 = field('ipv6-espectador');
  const transmissor = /transmissor=[^\s()]+\(([^)]*)\)/.exec(message);
  return {
    viewer: pair[1],
    sharer: pair[2],
    etapa: field('etapa'),
    video: video === 'ok' || video === 'nao' ? video : null,
    rota: field('rota'),
    ice: field('ice'),
    repasse: field('via') === 'repasse',
    ipv6Espectador: ipv6 === 'sim' || ipv6 === 'nao' ? ipv6 : null,
    transmissorApp: transmissor ? /^app\b/.test(transmissor[1]) : false,
    rotaDepois: field('rota-depois'),
  };
}

const usesRelay = (rota) => typeof rota === 'string' && rota.split('/').includes('relay');

/** Resultado do par a partir das linhas dele, já em ordem de tempo. */
function resultOf(lines) {
  const firstOk = lines.findIndex((line) => line.video === 'ok');
  if (firstOk >= 0) {
    const ok = lines[firstOk];
    let result = 'direto';
    if (ok.repasse) result = 'repasse';
    else if (usesRelay(ok.rota)) result = 'turn';
    const abriu = lines.slice(0, firstOk).some((line) => line.video === 'nao');
    return { result, abriu };
  }
  const failures = lines.filter((line) => line.video === 'nao');
  if (failures.length === 0) return { result: 'semInformacao', abriu: false };
  const ice = failures[failures.length - 1].ice;
  if (ice === 'connected' || ice === 'completed') return { result: 'semImagem', abriu: false };
  if (REDE_ICE.includes(ice)) return { result: 'rede', abriu: false };
  return { result: 'semResposta', abriu: false };
}

/** Linha de falha de rede: vídeo não chegou e o ICE estava em estado de rede. */
const falhaDeRede = (line) => line.video === 'nao' && REDE_ICE.includes(line.ice);

/** 'Sim' se alguma linha do grupo tem IPv6 do espectador, senão 'Nao' se alguma tem, senão null. */
function ipv6Of(group) {
  if (group.some((line) => line.ipv6Espectador === 'sim')) return 'Sim';
  if (group.some((line) => line.ipv6Espectador === 'nao')) return 'Nao';
  return null;
}

/**
 * Soma por dia. Unidade = par espectador>transmissor dentro da mesma instance e do mesmo dia.
 * Entradas repetidas (mesmo id de log; sem id, mesma mensagem, instante e instance) contam uma vez.
 */
export function summarize(entries) {
  const seen = new Set();
  const rows = [];
  for (const entry of entries ?? []) {
    const parsed = parseLine(entry?.message);
    if (!parsed) continue;
    const time = Date.parse(entry.timestamp);
    if (!Number.isFinite(time)) continue;
    const instance = String(entry.instance ?? '?');
    const dedupe = entry.id != null
      ? `id:${entry.id}`
      : `t:${entry.timestamp}|${instance}|${entry.message}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    rows.push({ ...parsed, time, instance, day: dayKey(new Date(time)), seq: rows.length });
  }

  const groups = new Map();
  for (const row of rows) {
    const key = `${row.day}\u0000${row.instance}\u0000${row.viewer}>${row.sharer}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const days = {};
  for (const group of groups.values()) {
    group.sort((a, b) => a.time - b.time || a.seq - b.seq);
    // Grupo só com rota-depois (sem tentativa de vídeo) não é par.
    if (group.every((line) => line.etapa === 'rota-depois')) continue;
    const day = group[0].day;
    days[day] ??= zeroDayOpcional();
    days[day].pares += 1;
    const { result, abriu } = resultOf(group);
    days[day][result] += 1;
    if (abriu) days[day].abriuDepoisDeFalhar += 1;
    // IPv6 só de transmissão do app: pelo site o navegador já usa IPv6 e não diz nada da rede do app.
    const ipv6 = group.some((line) => line.transmissorApp) ? ipv6Of(group) : null;
    if (result === 'turn' && ipv6) days[day][`turnIpv6${ipv6}`] += 1;
    // Conta mesmo quando o par terminou de outro jeito: a falha de rede não some.
    if (group.some(falhaDeRede)) {
      days[day].algumaFalhaRede += 1;
      if (ipv6) days[day][`falhaRedeIpv6${ipv6}`] += 1;
    }
    // Rota medida 15 s depois da imagem: vale a última medição; via=repasse ou '-' não conta.
    const medida = [...group].reverse().find((line) => line.rotaDepois !== null);
    if (result === 'turn' && medida) {
      const partes = medida.rotaDepois.split('/');
      const valida = partes.length === 2 && !partes.includes('-') && !medida.repasse;
      if (valida && partes.includes('relay')) days[day].turnFicou += 1;
      else if (valida) days[day].turnVirouDireto += 1;
    }
  }
  return days;
}

const instanceOf = (labels) => (Array.isArray(labels)
  ? labels.find((label) => label?.name === 'instance')?.value ?? '?'
  : '?');

const retryDelay = (header, tentativa) => {
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : RETRY_BASE_MS * 2 ** tentativa;
};

/** Uma chamada à API com pausa entre chamadas e novas tentativas em 429/5xx. Erro nunca leva corpo nem chave. */
async function callRender({ fetchImpl, sleep, state }, url, headers, etapa) {
  if (state.calls > 0) await sleep(CALL_GAP_MS);
  state.calls += 1;
  for (let tentativa = 0; ; tentativa += 1) {
    let res;
    try {
      res = await fetchImpl(url, { headers });
    } catch {
      throw new Error(`Falha de rede ao falar com o Render (etapa ${etapa}).`);
    }
    if (res.ok) {
      try {
        return await res.json();
      } catch {
        throw new Error(`Resposta inesperada do Render (etapa ${etapa}).`);
      }
    }
    const transitorio = res.status === 429 || res.status >= 500;
    if (transitorio && tentativa < RETRIES) {
      await sleep(retryDelay(res.headers?.get?.('retry-after'), tentativa));
      continue;
    }
    throw new Error(`Render respondeu HTTP ${res.status} (etapa ${etapa}).`);
  }
}

/** Baixa as linhas `[conexao]` de [start, end] do serviço público. Erro = coleta incompleta, nada deve ser salvo. */
export async function fetchEntries({
  key,
  start,
  end,
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (!key) throw new Error('RENDER_API_KEY não configurada.');
  const headers = { Authorization: `Bearer ${key}`, Accept: 'application/json' };
  const ctx = { fetchImpl, sleep, state: { calls: 0 } };
  const iso = (value) => (value instanceof Date ? value.toISOString() : String(value));

  let service = null;
  let cursor = null;
  for (;;) {
    const params = new URLSearchParams({ limit: String(PAGE_LIMIT) });
    if (cursor) params.set('cursor', cursor);
    const body = await callRender(ctx, `${API}/services?${params}`, headers, 'services');
    if (!Array.isArray(body)) throw new Error('Resposta inesperada do Render (etapa services).');
    const found = body.find((item) => item?.service?.serviceDetails?.url === SERVICE_URL);
    if (found) {
      service = found.service;
      break;
    }
    if (body.length < PAGE_LIMIT) break;
    const next = body[body.length - 1]?.cursor;
    if (!next || next === cursor) throw new Error('A lista de serviços não avançou (etapa services).');
    cursor = next;
  }
  if (!service?.id || !service?.ownerId) {
    throw new Error('Serviço do Render não encontrado pela URL pública (etapa services).');
  }

  const entries = [];
  const seen = new Set();
  let from = iso(start);
  let to = iso(end);
  for (let pagina = 1; ; pagina += 1) {
    if (pagina > MAX_LOG_PAGES) {
      throw new Error(`Mais de ${MAX_LOG_PAGES} páginas de logs: coleta incompleta, nada salvo.`);
    }
    const params = new URLSearchParams({
      ownerId: service.ownerId,
      resource: service.id,
      type: 'app',
      text: 'conexao',
      direction: 'forward',
      limit: String(PAGE_LIMIT),
      startTime: from,
      endTime: to,
    });
    const body = await callRender(ctx, `${API}/logs?${params}`, headers, 'logs');
    if (!body || typeof body !== 'object' || !Array.isArray(body.logs)) {
      throw new Error('Resposta inesperada do Render (etapa logs).');
    }
    for (const log of body.logs) {
      if (typeof log?.message !== 'string') continue;
      if (log.id != null) {
        if (seen.has(log.id)) continue;
        seen.add(log.id);
      }
      entries.push({ id: log.id, message: log.message, timestamp: log.timestamp, instance: instanceOf(log.labels) });
    }
    if (body.hasMore !== true) break;
    const nextStart = body.nextStartTime;
    const advanced = typeof nextStart === 'string' && Date.parse(nextStart) > Date.parse(from);
    if (!advanced) throw new Error('A paginação dos logs não avançou: coleta interrompida, nada salvo.');
    from = nextStart;
    to = typeof body.nextEndTime === 'string' ? body.nextEndTime : to;
  }
  return entries;
}

function validateHistory(saved) {
  const malformed = !saved || typeof saved !== 'object' || Array.isArray(saved)
    || saved.version !== 1 || !saved.days || typeof saved.days !== 'object' || Array.isArray(saved.days);
  if (malformed) throw new Error('Histórico salvo inválido (formato inesperado). Nada foi apagado nem gravado.');
  for (const [day, totals] of Object.entries(saved.days)) {
    const ok = DAY_PATTERN.test(day) && totals && typeof totals === 'object'
      && TOTAL_FIELDS.every((field) => Number.isInteger(totals[field]) && totals[field] >= 0)
      && OPTIONAL_FIELDS.every((field) => totals[field] === undefined || (Number.isInteger(totals[field]) && totals[field] >= 0));
    if (!ok) throw new Error('Histórico salvo inválido (dia com totais incorretos). Nada foi apagado nem gravado.');
  }
  return saved.days;
}

/** Dias cobertos pela coleta são substituídos (inclusive zerados); os outros dias salvos ficam. */
export function mergeDays(saved, fresh, coveredDays) {
  const days = saved == null ? {} : { ...validateHistory(saved) };
  for (const day of coveredDays) {
    days[day] = { ...zeroDayOpcional(), ...(fresh?.[day] ?? {}) };
  }
  return { version: 1, days };
}

const COLUMNS = [
  'Dia', 'Pares', 'Direto', 'TURN', 'Repasse', 'Falha de rede', 'Conectou sem imagem',
  'Sem resposta', 'Sem informação', 'Abriu após falhar', 'TURN com IPv6', 'TURN sem IPv6',
  'Alguma falha de rede', 'Falha com IPv6', 'Falha sem IPv6', 'TURN virou direto', 'TURN ficou',
];

const percent = (part, base) => (base > 0 ? `${((part / base) * 100).toFixed(1)}%` : 'n/d');

/** Soma um campo só dos dias que o têm; null quando nenhum dia tem (n/d, não zero). */
function sumDefined(keys, days, field) {
  const values = keys.map((day) => days[day][field]).filter((value) => value !== undefined);
  return values.length > 0 ? values.reduce((a, b) => a + b, 0) : null;
}

function tableRow(label, totals, extra = []) {
  return `| ${[label, ...TOTAL_FIELDS.map((field) => totals[field]), ...extra].join(' | ')} |`;
}

/** Resumo em markdown, do dia mais novo ao mais antigo. Não mostra nenhum id. */
export function renderMarkdown(days, hoje) {
  const keys = Object.keys(days ?? {}).sort().reverse();
  const out = ['## Contagem de conexões', ''];
  if (keys.length === 0) {
    out.push('Ainda não há dados de conexão.');
    return `${out.join('\n')}\n`;
  }
  out.push(`| ${COLUMNS.join(' | ')} |`);
  out.push(`|${COLUMNS.map(() => '---').join('|')}|`);
  const total = zeroDay();
  for (const day of keys) {
    const totals = { ...zeroDay(), ...days[day] };
    for (const field of TOTAL_FIELDS) total[field] += totals[field];
    const optional = OPTIONAL_FIELDS.map((field) => days[day][field] ?? 'n/d');
    out.push(tableRow(day === hoje ? `${day} (parcial)` : day, totals, optional));
  }
  const optionalTotal = Object.fromEntries(OPTIONAL_FIELDS.map((field) => [field, sumDefined(keys, days, field)]));
  out.push(tableRow('**Total**', total, OPTIONAL_FIELDS.map((field) => optionalTotal[field] ?? 'n/d')));

  const comInformacao = total.pares - total.semInformacao;
  out.push('');
  out.push(`Porcentagens sobre os ${comInformacao} pares com informação (de ${total.pares}): `
    + `direto ${percent(total.direto, comInformacao)}, TURN ${percent(total.turn, comInformacao)}, `
    + `falha de rede ${percent(total.rede, comInformacao)}.`);
  const sim = optionalTotal.turnIpv6Sim ?? 0;
  const nao = optionalTotal.turnIpv6Nao ?? 0;
  out.push('');
  out.push(`Dos ${sim + nao} pares do app no TURN com IPv6 conhecido, ${percent(sim, sim + nao)} têm espectador com IPv6.`);
  const falhaSim = optionalTotal.falhaRedeIpv6Sim ?? 0;
  const falhaNao = optionalTotal.falhaRedeIpv6Nao ?? 0;
  out.push('');
  out.push(`Dos ${falhaSim + falhaNao} pares do app com falha de rede e IPv6 conhecido, `
    + `${percent(falhaSim, falhaSim + falhaNao)} têm espectador com IPv6.`);
  const virou = optionalTotal.turnVirouDireto ?? 0;
  const ficou = optionalTotal.turnFicou ?? 0;
  out.push('');
  out.push(`Dos ${virou + ficou} pares no TURN medidos de novo após 15 s, ${percent(virou, virou + ficou)} passaram para rota direta.`);
  out.push('');
  out.push('Legenda: **Direto** = vídeo chegou pela rota direta. **TURN** = um dos lados usou relay. '
    + '**Repasse** = chegou por outro espectador. **Falha de rede** = conexão parou em checking/failed/disconnected/closed. '
    + '**Conectou sem imagem** = ICE conectou, mas o vídeo não chegou. **Sem resposta** = nem chegou a conectar. '
    + '**Sem informação** = versão antiga ou a pessoa saiu antes do aviso. '
    + '**Abriu após falhar** = o par falhou antes e depois deu certo (já conta em Direto, TURN ou Repasse). '
    + '**TURN com IPv6** e **TURN sem IPv6** = só contam transmissões do app em TURN: com = algum espectador tem IPv6 global; sem = só IPv4. '
    + '**TURN virou direto** e **TURN ficou** = pares em TURN medidos de novo 15 s depois da imagem; sem medida, ficam fora. '
    + '**Alguma falha de rede** conta também quem abriu depois ou terminou com outro resultado, por isso não entra na soma.');
  return `${out.join('\n')}\n`;
}

async function readHistory(path) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw new Error('Não consegui ler o arquivo de histórico.');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Histórico salvo não é JSON válido. Nada foi apagado nem gravado.');
  }
}

async function main() {
  const args = process.argv.slice(2);
  const index = args.indexOf('--history');
  const historyPath = index >= 0 ? args[index + 1] : undefined;
  if (!historyPath) {
    console.error('Uso: node scripts/connection-report.mjs --history <arquivo.json>');
    process.exit(1);
  }
  const key = process.env.RENDER_API_KEY;
  if (!key) {
    console.error('RENDER_API_KEY não configurada: sem ela não dá para ler os logs do Render.');
    process.exit(1);
  }

  const now = new Date();
  const hoje = dayKey(now);
  const covered = Array.from({ length: DAYS_BACK + 1 }, (_, i) => addDays(hoje, i - DAYS_BACK))
    .filter((day) => day >= FIRST_DAY);
  const saved = await readHistory(historyPath);
  const entries = await fetchEntries({ key, start: startOfDayIso(covered[0]), end: now });
  const history = mergeDays(saved, summarize(entries), covered);

  await mkdir(dirname(historyPath), { recursive: true });
  await writeFile(historyPath, `${JSON.stringify(history, null, 2)}\n`);

  const markdown = renderMarkdown(history.days, hoje);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, markdown);
  process.stdout.write(markdown);
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((error) => {
    console.error(`Falha na contagem de conexões: ${error.message}`);
    process.exit(1);
  });
}
