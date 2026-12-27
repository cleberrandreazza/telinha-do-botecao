// Diário das tentativas de assistir: uma linha por tentativa, dizendo em que etapa a conexão parou.
// O servidor só vê a sinalização (offer, answer, candidatos). Não vê o vídeo P2P.
// Por isso `sinais-completos` quer dizer que offer e answer passaram por aqui, NÃO que o vídeo chegou.
// Privacidade: nunca escreve IP, apelido, código da sala, linkId, SDP nem texto de candidato.

const ROUTE_ORDER = ['host', 'srflx', 'prflx', 'relay'];
const MAX_LINKS_PER_ATTEMPT = 8;
const VERSION_PATTERN = /^v?\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/** Acrescenta a `into` os tipos de rota (` typ host` etc.) que aparecem no texto. */
function routeTypesIn(text, into) {
  if (typeof text !== 'string') return into;
  for (const match of text.matchAll(/ typ (host|srflx|prflx|relay)\b/g)) into.add(match[1]);
  return into;
}

function candidateRoutes(candidate, into) {
  return routeTypesIn(typeof candidate === 'string' ? candidate : candidate?.candidate, into);
}

/** Só as linhas `a=candidate:` do SDP contam; o resto do texto é ignorado. */
function sdpRoutes(sdp, into) {
  const text = typeof sdp === 'string' ? sdp : sdp?.sdp;
  if (typeof text !== 'string') return into;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('a=candidate:')) routeTypesIn(line, into);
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

function formatLine(attempt, tempo, encerrou) {
  const since = (at) => (at == null ? '-' : `+${at - attempt.startedAt}ms`);
  const routes = (set) => ROUTE_ORDER.filter((type) => set.has(type)).join(',') || '-';
  const etapa = attempt.offerAt == null ? 'sem-offer' : attempt.answerAt == null ? 'sem-answer' : 'sinais-completos';
  const fim = encerrou ? ` encerrou=${encerrou}` : '';
  return `[conexao] espectador=${label(attempt.viewer)} transmissor=${label(attempt.sharer)} etapa=${etapa}`
    + ` pedidos=${attempt.requests} offer=${since(attempt.offerAt)} answer=${since(attempt.answerAt)}`
    + ` rotas-transmissor=${routes(attempt.routesSharer)} rotas-espectador=${routes(attempt.routesViewer)}`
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

  // Escreve a linha uma vez e apaga tudo o que a tentativa deixou nos mapas.
  function finish(attempt, encerrou) {
    if (attempts.get(attempt.key) !== attempt) return;
    attempts.delete(attempt.key);
    for (const linkId of attempt.links) byLink.delete(linkId);
    clearTimer(attempt.timer);
    write(formatLine(attempt, now() - attempt.startedAt, encerrou));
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
    candidateRoutes(candidate, routes);
    sdpRoutes(sdp, routes);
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

  return { requested, offered, signal, ended, sharerStopped };
}
