import { randomBytes, timingSafeEqual } from 'node:crypto';

const DISCORD_API = 'https://discord.com/api/v10';
const STATE_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 60 * 60 * 1000;
const pendingStates = new Map();
const sessions = new Map();

function json(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Pragma': 'no-cache',
  });
  res.end(JSON.stringify(body));
}

function cookieValue(header, name) {
  for (const part of (header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return null;
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function publicGuild(guild) {
  return {
    id: String(guild.id),
    name: String(guild.name || 'Comunidade'),
    icon: guild.icon ? String(guild.icon) : null,
    owner: guild.owner === true,
    permissions: String(guild.permissions || '0'),
  };
}

function cleanExpired(now = Date.now()) {
  for (const [state, value] of pendingStates) {
    if (value.expiresAt <= now) pendingStates.delete(state);
  }
  for (const [id, value] of sessions) {
    if (value.expiresAt <= now) sessions.delete(id);
  }
}

export function discordOAuthConfigured(env = process.env) {
  return Boolean(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET && env.DISCORD_REDIRECT_URI);
}

export function createDiscordOAuthHandler({ env = process.env, fetchImpl = fetch } = {}) {
  return async function handleDiscordOAuth(req, res, requestPath) {
    const url = new URL(req.url || '/', 'http://localhost');

    if (requestPath === '/auth/discord/start' && req.method === 'GET') {
      if (!discordOAuthConfigured(env)) {
        json(res, 503, { error: 'DISCORD_OAUTH_NOT_CONFIGURED', message: 'Configure DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET e DISCORD_REDIRECT_URI no ambiente do servidor.' });
        return true;
      }
      cleanExpired();
      const state = randomBytes(32).toString('hex');
      pendingStates.set(state, { expiresAt: Date.now() + STATE_TTL_MS });
      const authorize = new URL('https://discord.com/oauth2/authorize');
      authorize.searchParams.set('client_id', env.DISCORD_CLIENT_ID);
      authorize.searchParams.set('response_type', 'code');
      authorize.searchParams.set('redirect_uri', env.DISCORD_REDIRECT_URI);
      authorize.searchParams.set('scope', 'identify guilds');
      authorize.searchParams.set('state', state);
      res.writeHead(302, { Location: authorize.toString(), 'Cache-Control': 'no-store' });
      res.end();
      return true;
    }

    if (requestPath === '/auth/discord/callback' && req.method === 'GET') {
      cleanExpired();
      const state = url.searchParams.get('state');
      const code = url.searchParams.get('code');
      const pending = state ? pendingStates.get(state) : null;
      if (!pending || pending.expiresAt <= Date.now()) {
        if (state) pendingStates.delete(state);
        json(res, 400, { error: 'OAUTH_STATE_INVALID', message: 'Autorização expirada ou inválida. Inicie o login novamente.' });
        return true;
      }
      pendingStates.delete(state);
      if (url.searchParams.has('error') || !code) {
        json(res, 400, { error: 'OAUTH_DENIED', message: 'A autorização do Discord não foi concluída.' });
        return true;
      }

      try {
        const tokenResponse = await fetchImpl(`${DISCORD_API}/oauth2/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: env.DISCORD_CLIENT_ID,
            client_secret: env.DISCORD_CLIENT_SECRET,
            grant_type: 'authorization_code',
            code,
            redirect_uri: env.DISCORD_REDIRECT_URI,
          }),
        });
        const token = await tokenResponse.json();
        if (!tokenResponse.ok || !token.access_token) {
          json(res, 502, { error: 'DISCORD_TOKEN_EXCHANGE_FAILED', message: 'O Discord recusou a troca do código. Confira Client Secret e Redirect URI.' });
          return true;
        }

        const headers = { Authorization: `Bearer ${token.access_token}` };
        const [userResponse, guildResponse] = await Promise.all([
          fetchImpl(`${DISCORD_API}/users/@me`, { headers }),
          fetchImpl(`${DISCORD_API}/users/@me/guilds`, { headers }),
        ]);
        if (!userResponse.ok || !guildResponse.ok) {
          json(res, 502, { error: 'DISCORD_PROFILE_FETCH_FAILED', message: 'Não foi possível consultar identidade e comunidades autorizadas.' });
          return true;
        }
        const user = await userResponse.json();
        const guilds = await guildResponse.json();
        const sessionId = randomBytes(32).toString('hex');
        sessions.set(sessionId, {
          expiresAt: Date.now() + SESSION_TTL_MS,
          user: {
            discordId: String(user.id),
            username: String(user.username || ''),
            globalName: user.global_name ? String(user.global_name) : null,
            avatar: user.avatar ? String(user.avatar) : null,
          },
          guilds: Array.isArray(guilds) ? guilds.map(publicGuild) : [],
        });
        const secure = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
        res.writeHead(302, {
          Location: '/api/discord/status',
          'Set-Cookie': `telinha_discord_session=${sessionId}; HttpOnly; SameSite=Lax; Path=/; Max-Age=3600${secure ? '; Secure' : ''}`,
          'Cache-Control': 'no-store',
        });
        res.end();
      } catch {
        json(res, 502, { error: 'DISCORD_API_UNAVAILABLE', message: 'Falha de comunicação com a API do Discord.' });
      }
      return true;
    }

    if (requestPath === '/api/discord/status' && req.method === 'GET') {
      cleanExpired();
      const sessionId = cookieValue(req.headers.cookie, 'telinha_discord_session');
      const session = sessionId ? sessions.get(sessionId) : null;
      if (!session || session.expiresAt <= Date.now()) {
        json(res, 200, { connected: false });
        return true;
      }
      json(res, 200, {
        connected: true,
        user: session.user,
        guilds: session.guilds,
        importCapabilities: {
          identity: true,
          guildList: true,
          friends: false,
          fullMessageHistory: false,
          guildChannels: false,
          note: 'Amigos, canais, membros e mensagens exigem avaliação de permissões/SDK e fases adicionais da POC.',
        },
      });
      return true;
    }

    if (requestPath === '/auth/discord/logout' && req.method === 'POST') {
      const sessionId = cookieValue(req.headers.cookie, 'telinha_discord_session');
      if (sessionId) sessions.delete(sessionId);
      res.writeHead(204, {
        'Set-Cookie': 'telinha_discord_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0',
        'Cache-Control': 'no-store',
      });
      res.end();
      return true;
    }

    return false;
  };
}
