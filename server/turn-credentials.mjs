// Credenciais do TURN (reserva para quem está em rede restrita).
// Não é segredo de verdade: o site as recebe em claro. A origem e o limite
// só evitam uso casual por outros sites e robôs.
import { normalizeWebOrigin } from './discord-rooms.mjs';

const WINDOW_MS = 10 * 60 * 1000;
const WINDOW_LIMIT = 30;
const MAX_IPS = 2000;
const DEFAULT_TURN_PORT = 3478;
const DEFAULT_TURNS_PORT = 5349;

/**
 * TURN_URL aceita `host`, `host:porta`, `turn:host:porta` e `turns:host:porta`,
 * com ou sem `?transport=`. Sem transporte explícito e sem `turns:`, entrega UDP e TCP.
 */
export function turnUrlList(raw) {
  const [base, query = ''] = String(raw).trim().split('?');
  const transportMatch = query.match(/(?:^|&)transport=(udp|tcp)(?:&|$)/i);
  const transport = transportMatch ? transportMatch[1].toLowerCase() : null;
  let scheme = null;
  let hostPort = base;
  if (base.startsWith('turns:')) {
    scheme = 'turns';
    hostPort = base.slice('turns:'.length);
  } else if (base.startsWith('turn:')) {
    scheme = 'turn';
    hostPort = base.slice('turn:'.length);
  }
  const parsed = hostPort.match(/^([^:]+)(?::(\d+))?$/);
  if (!parsed) return [];
  const host = parsed[1];
  const port = parsed[2] || (scheme === 'turns' ? DEFAULT_TURNS_PORT : DEFAULT_TURN_PORT);
  if (scheme === 'turns') return [`turns:${host}:${port}${transport ? `?transport=${transport}` : ''}`];
  if (transport) return [`turn:${host}:${port}?transport=${transport}`];
  return [`turn:${host}:${port}?transport=udp`, `turn:${host}:${port}?transport=tcp`];
}

/** Devolve `[{ urls, username, credential }]`, ou `null` se faltar URL, usuário ou senha. */
export function turnIceServers(env = process.env) {
  const raw = env.TURN_URL?.trim();
  const username = env.TURN_USER?.trim();
  const credential = env.TURN_PASSWORD?.trim();
  if (!raw || !username || !credential) return null;
  const urls = turnUrlList(raw);
  if (urls.length === 0) return null;
  return [{ urls, username, credential }];
}

/** Origens que podem ler as credenciais do navegador. */
export function turnAllowedOrigins(env = process.env) {
  return new Set([
    normalizeWebOrigin(env.PUBLIC_WEB_URL),
    'tauri://localhost',
    'http://tauri.localhost',
    'https://tauri.localhost',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ]);
}

/**
 * Limite por IP em janela fixa. O mapa tem teto: passado o limite, tira os vencidos
 * e, se ainda estiver cheio, o IP mais antigo.
 */
export function createTurnRateLimiter({ now = Date.now, limit = WINDOW_LIMIT, windowMs = WINDOW_MS, maxKeys = MAX_IPS } = {}) {
  const hits = new Map();
  return {
    take(ip) {
      const t = now();
      let entry = hits.get(ip);
      if (!entry || entry.resetAt <= t) {
        if (!hits.has(ip) && hits.size >= maxKeys) {
          for (const [key, value] of hits) if (value.resetAt <= t) hits.delete(key);
          if (hits.size >= maxKeys) hits.delete(hits.keys().next().value);
        }
        entry = { count: 0, resetAt: t + windowMs };
        hits.set(ip, entry);
      }
      entry.count += 1;
      if (entry.count > limit) return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - t) / 1000)) };
      return { allowed: true, retryAfterSec: 0 };
    },
    size: () => hits.size,
  };
}

/**
 * IP do cliente. Atrás de um proxy, o primeiro valor de x-forwarded-for é o do cliente,
 * mas quem chega pode forjar esse cabeçalho e trocar de IP à vontade. Por isso o limite
 * é uma barreira contra uso casual, não contra atacante.
 */
export function turnClientIp(req) {
  const forwarded = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || req.socket?.remoteAddress || 'desconhecido';
}

function sendJson(res, status, body, headers) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

/** Handler de GET /api/turn/credentials. `now` e `env` entram por parâmetro para teste. */
export function createTurnCredentialsHandler({ env = process.env, now = Date.now } = {}) {
  const limiter = createTurnRateLimiter({ now });
  return function handleTurnCredentials(req, res) {
    const origin = String(req.headers?.origin || '');
    const method = req.method;
    if (method !== 'GET' && method !== 'OPTIONS') {
      res.writeHead(405, { Allow: 'GET, OPTIONS', 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Método não permitido.' }));
      return;
    }
    const vary = { Vary: 'Origin' };
    if (!origin || !turnAllowedOrigins(env).has(origin)) {
      sendJson(res, 403, { error: 'Origem não autorizada.' }, vary);
      return;
    }
    const cors = { ...vary, 'Access-Control-Allow-Origin': origin };
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        ...cors,
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Max-Age': '600',
      });
      res.end();
      return;
    }
    const verdict = limiter.take(turnClientIp(req));
    if (!verdict.allowed) {
      sendJson(res, 429, { error: 'Muitos pedidos. Tente de novo em alguns minutos.' }, { ...cors, 'Retry-After': String(verdict.retryAfterSec) });
      return;
    }
    const iceServers = turnIceServers(env);
    if (!iceServers) {
      sendJson(res, 404, { error: 'TURN não configurado.' }, cors);
      return;
    }
    sendJson(res, 200, { iceServers }, cors);
  };
}
