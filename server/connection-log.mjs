// Diário das tentativas de assistir: uma linha por tentativa, dizendo em que etapa a conexão parou.
// O servidor só vê a sinalização (offer, answer, candidatos). Não vê o vídeo P2P.
// Por isso `sinais-completos` quer dizer que offer e answer passaram por aqui, NÃO que o vídeo chegou.
// Privacidade: nunca escreve IP, apelido, código da sala, linkId, SDP nem texto de candidato.
// O IPv6 entra só como `sim|nao|-` por lado; o endereço é lido e descartado na hora.
import { isIPv4, isIPv6 } from 'node:net';

const ROUTE_ORDER = ['host', 'srflx', 'prflx', 'relay'];
const ROUTES = new Set(ROUTE_ORDER);
const OUTCOMES = new Set(['video', 'sem-video']);
const ICE_STATES = new Set(['new', 'checking', 'connected', 'completed', 'disconnected', 'failed', 'closed']);
const MAX_LINKS_PER_ATTEMPT = 8;
const MAX_REPORT_ELAPSED_MS = 60_000;
const REPORT_GAP_MS = 10_000; // no máximo um aviso igual por par a cada 10 s
const VERSION_PATTERN = /^v?\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/** Acrescenta a `into` os tipos de rota (` typ host` etc.) que aparecem no texto. */
function routeTypesIn(text, into) {
  if (typeof text !== 'string') return into;
  for (const match of text.matchAll(/ typ (host|srflx|prflx|relay)\b/g)) into.add(match[1]);
  return into;
}

/** IPv6 global (2000::/3) sem Teredo (2001:0::/32) nem 6to4 (2002::/16). */
function isGlobalIpv6(address) {
  if (!isIPv6(address)) return false;
  const groups = address.toLowerCase().split(':');
  const first = parseInt(groups[0] || '0', 16);
  if (first < 0x2000 || first > 0x3fff || first === 0x2002) return false;
  return !(first === 0x2001 && parseInt(groups[1] || '0', 16) === 0);
}

/**
 * Marca no lado: `sim` se há candidato host/srflx/prflx com IPv6 global; `nao` se há srflx com IPv4.
 * Relay e raddr não contam. Só os booleanos ficam; o endereço não é guardado.
 */
function addressProbe(text, probe) {
  if (typeof text !== 'string') return;
  const tokens = text.replace(/^a=/, '').trim().split(/\s+/);
  if (!tokens[0]?.startsWith('candidate:')) return;
  const typ = tokens.indexOf('typ');
  const type = typ >= 0 ? tokens[typ + 1] : undefined;
  if (type !== 'host' && type !== 'srflx' && type !== 'prflx') return;
  const address = tokens[4];
  if (isGlobalIpv6(address)) probe.sim = true;
  else if (type === 'srflx' && isIPv4(address)) probe.nao = true;
}

const newProbe = () => ({ sim: false, nao: false });
const ipv6Value = (probe) => (probe.sim ? 'sim' : probe.nao ? 'nao' : '-');

function candidateRoutes(candidate, into, probe) {
  const text = typeof candidate === 'string' ? candidate : candidate?.candidate;
  routeTypesIn(text, into);
  addressProbe(text, probe);
  return into;
}

/** Só as linhas `a=candidate:` do SDP contam; o resto do texto é ignorado. */
function sdpRoutes(sdp, into, probe) {
  const text = typeof sdp === 'string' ? sdp : sdp?.sdp;
  if (typeof text !== 'string') return into;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('a=candidate:')) {
      routeTypesIn(line, into);
      addressProbe(line, probe);
    }
  }
  return into;
}

/** Lado da tentativa, já limpo: tipo fixo e versão só se parecer número de versão. */
function side(info) {
  const kind = info?.kind === 'app' ? 'app' : 'site';
  const version = typeof info?.version === 'string' && VERSION_PATTERN.test(info.version)
    ? info.version.replace(/^v/, '')
    : null;
  return { id: String(info?.id ?? '?'), kind, version };
}

const label = (s) => `${s.id}(${s.kind}${s.version ? ` ${s.version}` : ''})`;

/** Campo de lista fechada: qualquer valor fora dela vira `-`. */
const pick = (value, allowed) => (typeof value === 'string' && allowed.has(value) ? value : '-');

/** Sufixo do aviso do espectador. Só listas fechadas e números limitados entram no texto. */
function reportSuffix(report) {
  const ok = report.outcome === 'video';
  const elapsed = typeof report.elapsedMs === 'number' && Number.isFinite(report.elapsedMs)
    ? `${Math.min(MAX_REPORT_ELAPSED_MS, Math.max(0, Math.round(report.elapsedMs)))}ms`
    : '-';
  return ` video=${ok ? 'ok' : 'nao'} rota=${pick(report.localRoute, ROUTES)}/${pick(report.remoteRoute, ROUTES)}`
    + ` ice=${pick(report.ice, ICE_STATES)} ${ok ? 'imagem' : 'esperou'}=${elapsed}`
    + (report.viaRelayPeer === true ? ' via=repasse' : '');
}

function formatLine(attempt, tempo, encerrou) {
  const since = (at) => (at == null ? '-' : `+${at - attempt.startedAt}ms`);
  const routes = (set) => ROUTE_ORDER.filter((type) => set.has(type)).join(',') || '-';
  const etapa = attempt.offerAt == null ? 'sem-offer' : attempt.answerAt == null ? 'sem-answer' : 'sinais-completos';
  const fim = encerrou ? ` encerrou=${encerrou}` : '';
  return `[conexao] espectador=${label(attempt.viewer)} transmissor=${label(attempt.sharer)} etapa=${etapa}`
    + ` pedidos=${attempt.requests} offer=${since(attempt.offerAt)} answer=${since(attempt.answerAt)}`
    + ` rotas-transmissor=${routes(attempt.routesSharer)} rotas-espectador=${routes(attempt.routesViewer)}`
    + ` ipv6-transmissor=${ipv6Value(attempt.v6Sharer)} ipv6-espectador=${ipv6Value(attempt.v6Viewer)}`
    + ` tempo=${tempo}ms${fim}`;
}

export function createConnectionLog({
  write = console.log,
  now = Date.now,
  windowMs = 20_000,
  maxOpen = 500,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const attempts = new Map(); // "espectador>transmissor" -> tentativa aberta
  const byLink = new Map(); // linkId -> chave da tentativa
  const reportedAt = new Map(); // "espectador>transmissor resultado" -> instante do último aviso escrito
  const routeAt = new Map(); // "espectador>transmissor" -> instante da última rota-depois escrita

  // Escreve a linha uma vez e apaga tudo o que a tentativa deixou nos mapas.
  function finish(attempt, encerrou, suffixo = '') {
    if (attempts.get(attempt.key) !== attempt) return;
    attempts.delete(attempt.key);
    for (const linkId of attempt.links) byLink.delete(linkId);
    clearTimer(attempt.timer);
    write(formatLine(attempt, now() - attempt.startedAt, encerrou) + suffixo);
  }

  // Um pedido repetido do mesmo par só soma: não reinicia o timer nem zera as etapas.
  function requested(input) {
    open(input, 1);
  }

  // O app oferece a live a quem já está na sala antes de a pessoa pedir: a tentativa começa na offer, com pedidos=0.
  function offered(input) {
    open(input, 0);
  }

  function open(input, asked) {
    const { linkId, viewer, sharer } = input ?? {};
    if (!viewer?.id || !sharer?.id) return;
    const v = side(viewer);
    const s = side(sharer);
    const key = `${v.id}>${s.id}`;
    let attempt = attempts.get(key);
    if (attempt) {
      attempt.requests += asked;
    } else {
      if (attempts.size >= maxOpen) return;
      attempt = {
        key, viewer: v, sharer: s, startedAt: now(), requests: asked, links: [],
        offerAt: null, answerAt: null, routesViewer: new Set(), routesSharer: new Set(), timer: null,
        v6Viewer: newProbe(), v6Sharer: newProbe(),
      };
      attempts.set(key, attempt);
      attempt.timer = setTimer(() => finish(attempt, null), windowMs);
      attempt.timer?.unref?.();
    }
    if (typeof linkId === 'string' && linkId && !byLink.has(linkId)) {
      attempt.links.push(linkId);
      byLink.set(linkId, key);
      if (attempt.links.length > MAX_LINKS_PER_ATTEMPT) byLink.delete(attempt.links.shift());
    }
  }

  // O transmissor nativo pode mandar sinais sem o linkId do pedido: aí vale o par.
  // Offer sai do transmissor, answer sai do espectador e, no candidato, `linkRole` é o papel de quem recebe.
  function attemptOf({ type, linkId, fromId, toId, linkRole }) {
    const known = typeof linkId === 'string' ? attempts.get(byLink.get(linkId)) : undefined;
    if (known) return known;
    const asSharer = attempts.get(`${toId}>${fromId}`);
    const asViewer = attempts.get(`${fromId}>${toId}`);
    if (type === 'offer' || linkRole === 'receiver') return asSharer;
    if (type === 'answer' || linkRole === 'sender') return asViewer;
    return asSharer && asViewer ? undefined : asSharer ?? asViewer;
  }

  // Sinal que não é de nenhuma tentativa aberta é ignorado em silêncio.
  function signal(input) {
    const { type, fromId, sdp, candidate } = input ?? {};
    const attempt = attemptOf(input ?? {});
    if (!attempt) return;
    const fromViewer = fromId === attempt.viewer.id;
    const at = now();
    if (type === 'offer' && !fromViewer && attempt.offerAt == null) attempt.offerAt = at;
    if (type === 'answer' && fromViewer && attempt.answerAt == null) attempt.answerAt = at;
    const routes = fromViewer ? attempt.routesViewer : attempt.routesSharer;
    const probe = fromViewer ? attempt.v6Viewer : attempt.v6Sharer;
    candidateRoutes(candidate, routes, probe);
    sdpRoutes(sdp, routes, probe);
  }

  // Quem para de assistir conclui a tentativa dele; quem para de transmitir conclui as que transmitia.
  function ended(peerId, sharerId) {
    for (const attempt of [...attempts.values()]) {
      if (attempt.viewer.id === peerId && (sharerId == null || attempt.sharer.id === sharerId)) {
        finish(attempt, 'espectador');
      } else if (sharerId == null && attempt.sharer.id === peerId) {
        finish(attempt, 'transmissor');
      }
    }
  }

  // Transmissão parada: só as tentativas em que ele é o transmissor. Onde ele assiste, nada muda.
  function sharerStopped(sharerId) {
    for (const attempt of [...attempts.values()]) {
      if (attempt.sharer.id === sharerId) finish(attempt, 'transmissor');
    }
  }

  // Aviso do espectador: se a tentativa do par ainda está aberta, ela fecha com o aviso; se já fechou, sai uma linha `aviso-tardio`.
  // Campos de fora da lista fechada não entram; ids e rótulos vêm do servidor, não do cliente.
  function reported(input) {
    const { viewer, sharer, outcome } = input ?? {};
    if (!OUTCOMES.has(outcome) || typeof viewer?.id !== 'string' || typeof sharer?.id !== 'string') return;
    const v = side(viewer);
    const s = side(sharer);
    const key = `${v.id}>${s.id}`;
    const at = now();
    // Por resultado: falhar, reconectar e abrir em seguida precisa sair no log.
    const reportKey = `${key} ${outcome}`;
    const last = reportedAt.get(reportKey);
    if (last !== undefined && at - last < REPORT_GAP_MS) return;
    if (last === undefined && reportedAt.size >= maxOpen) {
      for (const [k, t] of [...reportedAt]) if (at - t >= REPORT_GAP_MS) reportedAt.delete(k);
      if (reportedAt.size >= maxOpen) return;
    }
    reportedAt.set(reportKey, at);
    const suffixo = reportSuffix(input);
    const attempt = attempts.get(key);
    if (attempt) {
      finish(attempt, null, suffixo);
      return;
    }
    write(`[conexao] espectador=${label(v)} transmissor=${label(s)} etapa=aviso-tardio${suffixo}`);
  }

  // Rota medida de novo 15 s depois da imagem: linha própria, sem mexer nas tentativas abertas.
  // Mesmo teto de pares do aviso, mas num mapa separado: não briga com os resultados.
  function routeLater(input) {
    const { viewer, sharer, localRoute, remoteRoute, viaRelayPeer } = input ?? {};
    if (typeof viewer?.id !== 'string' || !viewer.id || typeof sharer?.id !== 'string' || !sharer.id) return;
    const v = side(viewer);
    const s = side(sharer);
    const key = `${v.id}>${s.id}`;
    const at = now();
    const last = routeAt.get(key);
    if (last !== undefined && at - last < REPORT_GAP_MS) return;
    if (last === undefined && routeAt.size >= maxOpen) {
      for (const [k, t] of [...routeAt]) if (at - t >= REPORT_GAP_MS) routeAt.delete(k);
      if (routeAt.size >= maxOpen) return;
    }
    routeAt.set(key, at);
    const via = viaRelayPeer === true ? ' via=repasse' : '';
    write(`[conexao] espectador=${label(v)} transmissor=${label(s)} etapa=rota-depois`
      + ` rota-depois=${pick(localRoute, ROUTES)}/${pick(remoteRoute, ROUTES)}${via}`);
  }

  return { requested, offered, signal, ended, sharerStopped, reported, routeLater };
}
