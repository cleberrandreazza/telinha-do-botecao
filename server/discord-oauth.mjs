import { randomBytes } from 'node:crypto';
import { normalizeWebOrigin } from './discord-rooms.mjs';
import { discordAvatarUrl } from './room-presence.mjs';

const STATE_TTL_MS = 10 * 60_000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60_000;
const LOGIN_CODE_TTL_MS = 2 * 60_000;
const SESSION_COOKIE = 'telinha_discord';
const DISCORD_API = 'https://discord.com/api/v10';

/**
 * Código de "sala" usado só para o login avulso (Configurações → Conectar Discord). Segue o mesmo
 * formato dos códigos de sala para reaproveitar o estado OAuth e o código de uso único, mas o
 * retorno não entra em sala nenhuma: ver `accountReturnUrl`.
 */
export const ACCOUNT_ROOM = 'ACCT22';

export function readCookie(header, name) {
  const source = String(header || '');
  for (const part of source.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    if (trimmed.slice(0, eq) === name) return trimmed.slice(eq + 1);
  }
  return '';
}

function loginClient(value) {
  return value === 'desktop' ? 'desktop' : 'browser';
}

/** Retorno do login avulso: só o código de uso único, sem sala. */
export function accountReturnUrl({ client, webOrigin, loginCode }) {
  if (client === 'desktop') {
    // Mesmo esquema das salas: o app reconhece o código reservado e só conclui o login.
    return `telinha://sala/${ACCOUNT_ROOM}?discord_code=${encodeURIComponent(loginCode)}`;
  }
  const target = new URL('/', webOrigin);
  target.searchParams.set('source', 'discord-account');
  target.searchParams.set('discord_code', loginCode);
  return target.toString();
}

function sessionCookie(token, secure) {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function clearSessionCookie(secure) {
  const parts = [`${SESSION_COOKIE}=`, 'HttpOnly', 'Path=/', 'SameSite=Lax', 'Max-Age=0'];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function requestIsSecure(req) {
  const forwarded = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return forwarded === 'https' || req.socket?.encrypted === true;
}

function redirect(res, location, cookies = []) {
  const headers = {
    Location: location,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  };
  if (cookies.length) headers['Set-Cookie'] = cookies;
  res.writeHead(302, headers);
  res.end();
}

function sendText(res, status, message) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(message);
}

async function discordRequest(path, options) {
  const response = await fetch(`${DISCORD_API}${path}`, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Discord ${path} HTTP ${response.status}: ${body.error_description || body.error || body.message || 'resposta sem descrição'}`);
  return body;
}

export function createDiscordOAuth({ store, webOrigin }) {
  const frontendOrigin = normalizeWebOrigin(webOrigin);
  const clientId = process.env.DISCORD_CLIENT_ID?.trim();
  const clientSecret = process.env.DISCORD_CLIENT_SECRET?.trim();
  const redirectUri = process.env.DISCORD_REDIRECT_URI?.trim();
  const allowedExchangeOrigins = new Set([
    frontendOrigin,
    'tauri://localhost',
    'http://tauri.localhost',
    'https://tauri.localhost',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ]);

  function configured() {
    return Boolean(clientId && clientSecret && redirectUri);
  }

  async function begin(roomCode, client, res, cookies = []) {
    if (!configured()) return sendText(res, 503, 'Integração Discord ainda não configurada.');
    const state = randomBytes(32).toString('base64url');
    await store.saveOAuthState(state, roomCode, Date.now() + STATE_TTL_MS, client);
    const url = new URL('https://discord.com/oauth2/authorize');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'identify');
    url.searchParams.set('state', state);
    redirect(res, url.toString(), cookies);
  }

  async function finishAccount(res, req, client, sessionToken) {
    const loginCode = randomBytes(32).toString('base64url');
    await store.createLoginCode(loginCode, sessionToken, ACCOUNT_ROOM, Date.now() + LOGIN_CODE_TTL_MS);
    redirect(res, accountReturnUrl({ client, webOrigin: frontendOrigin, loginCode }), [
      sessionCookie(sessionToken, requestIsSecure(req)),
    ]);
  }

  async function callback(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    if (!code || !state) return sendText(res, 400, 'Retorno OAuth inválido.');
    const pending = await store.consumeOAuthState(state);
    if (!pending?.roomCode) return sendText(res, 400, 'A autorização expirou. Volte ao Discord e tente novamente.');
    const roomCode = pending.roomCode;
    if (roomCode !== ACCOUNT_ROOM) return sendText(res, 400, 'Fluxo OAuth limitado ao app Desktop.');
    const client = loginClient(pending.client);

    try {
      const body = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      });
      const tokens = await discordRequest('/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      const user = await discordRequest('/users/@me', {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      });
      if (!tokens.refresh_token || !user.id) throw new Error('Resposta OAuth incompleta.');
      await store.saveAuthorization({
        discordUserId: user.id,
        username: user.global_name || user.username || user.id,
        avatarHash: typeof user.avatar === 'string' ? user.avatar : null,
        refreshToken: tokens.refresh_token,
        scope: tokens.scope || 'identify',
      });
      const session = randomBytes(32).toString('base64url');
      await store.createWebSession(user.id, session, Date.now() + SESSION_TTL_MS);
      await finishAccount(res, req, client, session);
    } catch (error) {
      console.error('[discord-oauth] callback falhou:', error.message);
      sendText(res, 502, 'Não foi possível concluir a autorização Discord. Tente novamente.');
    }
  }

  /** Identidade OAuth para o fluxo desktop; a presença no canal vem do IPC local. */
  async function validateIdentity(token) {
    const session = await store.getWebSession(token);
    if (!session) return null;
    const authorization = await store.getAuthorization(session.discordUserId);
    if (!authorization) {
      await store.deleteWebSession(token);
      return null;
    }
    return {
      discordUserId: session.discordUserId,
      username: authorization.username || session.username,
      avatarUrl: discordAvatarUrl(session.discordUserId, authorization.avatarHash),
    };
  }

  function allowExchangeOrigin(req, res) {
    const requestOrigin = req.headers.origin || '';
    if (allowedExchangeOrigins.has(requestOrigin)) res.setHeader('Access-Control-Allow-Origin', requestOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return requestOrigin;
  }

  async function readJson(req, res) {
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 4096) {
        sendText(res, 413, 'Requisição muito grande.');
        return null;
      }
    }
    try {
      return JSON.parse(raw);
    } catch {
      sendText(res, 400, 'Requisição inválida.');
      return null;
    }
  }

  /** Encerra a sessão, apaga a autorização guardada e pede ao Discord que revogue o token. */
  async function disconnect(sessionToken) {
    const session = await store.getWebSession(sessionToken);
    await store.deleteWebSession(sessionToken);
    if (!session) return;
    const authorization = await store.getAuthorization(session.discordUserId);
    await store.deleteAuthorization(session.discordUserId);
    if (authorization?.refreshToken && configured()) {
      try {
        await fetch(`${DISCORD_API}/oauth2/token/revoke`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            token: authorization.refreshToken,
            token_type_hint: 'refresh_token',
          }),
        });
      } catch (error) {
        console.warn('[discord-oauth] revogação no Discord falhou:', error.message);
      }
    }
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/discord/login') {
      await begin(ACCOUNT_ROOM, loginClient(url.searchParams.get('target')), res);
      return true;
    }
    if (url.pathname === '/discord/me' || url.pathname === '/discord/logout') {
      const requestOrigin = allowExchangeOrigin(req, res);
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return true; }
      if (req.method !== 'POST' || !allowedExchangeOrigins.has(requestOrigin)) return sendText(res, 403, 'Origem não autorizada.');
      const payload = await readJson(req, res);
      if (!payload) return true;
      const sessionToken = typeof payload.sessionToken === 'string' ? payload.sessionToken : '';
      if (!/^[A-Za-z0-9_-]{40,64}$/.test(sessionToken)) return sendText(res, 400, 'Sessão Discord inválida.');
      if (url.pathname === '/discord/me') {
        const session = await store.getWebSession(sessionToken);
        if (!session) return sendText(res, 401, 'Sessão Discord expirada.');
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          username: session.username,
          avatarUrl: discordAvatarUrl(session.discordUserId, session.avatarHash),
        }));
        return true;
      }
      await disconnect(sessionToken);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Set-Cookie': clearSessionCookie(requestIsSecure(req)) });
      res.end(JSON.stringify({ ok: true }));
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/discord/callback') { await callback(req, res); return true; }
    if (url.pathname === '/discord/exchange') {
      const requestOrigin = allowExchangeOrigin(req, res);
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return true; }
      if (req.method !== 'POST' || !allowedExchangeOrigins.has(requestOrigin)) return sendText(res, 403, 'Origem não autorizada.');
      const payload = await readJson(req, res);
      if (!payload) return true;
      const roomCode = typeof payload.roomCode === 'string' ? payload.roomCode.toUpperCase() : '';
      if (roomCode !== ACCOUNT_ROOM) return sendText(res, 400, 'A autorização Discord é exclusiva do app Desktop.');
      const loginCode = typeof payload.code === 'string' ? payload.code : '';
      if (!/^[A-Za-z0-9_-]{40,64}$/.test(loginCode)) return sendText(res, 400, 'Código de acesso inválido.');
      const sessionToken = await store.consumeLoginCode(loginCode, roomCode);
      if (!sessionToken) return sendText(res, 401, 'Este link expirou ou já foi utilizado.');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Pragma': 'no-cache' });
      res.end(JSON.stringify({ sessionToken }));
      return true;
    }
    return false;
  }

  return {
    handle,
    validateIdentity,
  };
}
