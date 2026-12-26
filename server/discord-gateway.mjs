// Gateway do bot do Discord: o servidor sabe em que canal de voz cada pessoa está sem o IPC local
// (o IPC exige o escopo `rpc`, liberado só para testers do app).
// Intents GUILDS + GUILD_VOICE_STATES; nenhuma das duas é privilegiada. O bot precisa estar no servidor
// do Discord e enxergar os canais de voz.

import { WebSocket } from 'ws';

const GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json';
export const GATEWAY_INTENTS = (1 << 0) | (1 << 7);
/** Token inválido, shard/intents inválidos ou não autorizados: reconectar não resolve. */
const FATAL_CLOSE_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014]);

/** Nome e foto do servidor, como vão para o cliente. Sem foto válida, só o nome. */
function publicGuild({ id, name, icon }) {
  const guild = { name: String(name || '').slice(0, 100) };
  if (/^\d{17,22}$/.test(String(id)) && /^(?:a_)?[a-f0-9]{2,64}$/i.test(String(icon || ''))) {
    guild.iconUrl = `https://cdn.discordapp.com/icons/${id}/${icon}.png?size=96`;
  }
  return guild;
}

/**
 * Canal de voz atual de cada usuário, montado a partir dos eventos do gateway. `onChange` só dispara
 * quando o canal muda (mutar/ensurdecer gera VOICE_STATE_UPDATE sem troca de canal).
 */
export function createVoiceStateTracker({ onChange = () => {} } = {}) {
  /** @type {Map<string, { guildId: string, channelId: string }>} */
  const byUser = new Map();
  /** @type {Map<string, { name: string, iconUrl?: string }>} */
  const guilds = new Map();
  let ready = false;

  function set(userId, guildId, channelId) {
    if (!userId) return;
    const previous = byUser.get(userId) || null;
    if (channelId && guildId) {
      if (previous?.guildId === guildId && previous?.channelId === channelId) return;
      byUser.set(userId, { guildId, channelId });
    } else {
      // Saída de um canal de outro servidor não apaga a call atual.
      if (!previous || (guildId && previous.guildId !== guildId)) return;
      byUser.delete(userId);
    }
    onChange(userId, byUser.get(userId) || null);
  }

  function dropGuild(guildId) {
    for (const [userId, state] of byUser) {
      if (state.guildId === guildId) set(userId, guildId, null);
    }
  }

  return {
    get ready() { return ready; },
    get(userId) { return byUser.get(userId) || null; },
    /** Nome e foto do servidor do Discord, ou null se o bot não está nele. */
    guild(guildId) { return guilds.get(guildId) || null; },
    /** O gateway caiu: o estado deixa de ser confiável até o próximo READY. */
    reset() {
      ready = false;
    },
    apply(type, data) {
      if (!data) return;
      switch (type) {
        case 'READY': {
          ready = true;
          // Um READY novo reenvia todas as guilds; quem não reaparecer em GUILD_CREATE fica com o
          // estado antigo até o próximo VOICE_STATE_UPDATE, que corrige.
          break;
        }
        case 'GUILD_CREATE': {
          if (data.unavailable) return;
          const guildId = data.id;
          // Antes dos estados de voz: o aviso de call já sai com a foto.
          if (data.name) guilds.set(guildId, publicGuild(data));
          const present = new Set();
          for (const state of data.voice_states || []) {
            present.add(state.user_id);
            set(state.user_id, guildId, state.channel_id || null);
          }
          for (const [userId, state] of byUser) {
            if (state.guildId === guildId && !present.has(userId)) set(userId, guildId, null);
          }
          break;
        }
        case 'GUILD_UPDATE':
          if (data.name) guilds.set(data.id, publicGuild(data));
          break;
        case 'GUILD_DELETE':
          guilds.delete(data.id);
          dropGuild(data.id);
          break;
        case 'VOICE_STATE_UPDATE':
          set(data.user_id, data.guild_id || null, data.channel_id || null);
          break;
        default:
          break;
      }
    },
  };
}

/**
 * Conexão mínima com o gateway: HELLO → IDENTIFY → heartbeat. Cada queda reidentifica (o GUILD_CREATE
 * seguinte reconstrói os estados de voz), com espera crescente até 60 s.
 */
export function createDiscordGateway({
  token,
  onDispatch,
  onStatus = () => {},
  WebSocketImpl = WebSocket,
  url = GATEWAY_URL,
  log = console,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  setRepeat = setInterval,
  clearRepeat = clearInterval,
}) {
  let ws = null;
  let seq = null;
  let heartbeat = null;
  let reconnectTimer = null;
  let awaitingAck = false;
  let attempts = 0;
  let stopped = false;

  function send(payload) {
    if (ws?.readyState === 1) ws.send(JSON.stringify(payload));
  }

  function beat() {
    if (awaitingAck) {
      // Sem ACK do heartbeat anterior: conexão zumbi.
      log.warn?.('[discord-gateway] heartbeat sem resposta; reconectando');
      ws?.terminate?.();
      return;
    }
    awaitingAck = true;
    send({ op: 1, d: seq });
  }

  function clearHeartbeat() {
    if (heartbeat) clearRepeat(heartbeat);
    heartbeat = null;
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer) return;
    const delay = Math.min(60_000, 1_000 * 2 ** Math.min(attempts, 6));
    attempts += 1;
    reconnectTimer = setTimer(() => {
      reconnectTimer = null;
      connect();
    }, delay);
    reconnectTimer?.unref?.();
  }

  function connect() {
    if (stopped) return;
    seq = null;
    awaitingAck = false;
    const socket = new WebSocketImpl(url);
    ws = socket;
    socket.on('message', (raw) => {
      let packet;
      try { packet = JSON.parse(String(raw)); } catch { return; }
      if (typeof packet.s === 'number') seq = packet.s;
      switch (packet.op) {
        case 10: {
          clearHeartbeat();
          const interval = Number(packet.d?.heartbeat_interval) || 41_250;
          heartbeat = setRepeat(beat, interval);
          heartbeat?.unref?.();
          send({
            op: 2,
            d: {
              token,
              intents: GATEWAY_INTENTS,
              properties: { os: process.platform, browser: 'telinha-server', device: 'telinha-server' },
            },
          });
          break;
        }
        case 11:
          awaitingAck = false;
          break;
        case 1:
          send({ op: 1, d: seq });
          break;
        case 7:
        case 9:
          socket.close(4000);
          break;
        case 0:
          if (packet.t === 'READY') {
            attempts = 0;
            onStatus(true);
          }
          onDispatch(packet.t, packet.d);
          break;
        default:
          break;
      }
    });
    socket.on('close', (code) => {
      if (ws !== socket) return;
      ws = null;
      clearHeartbeat();
      onStatus(false);
      if (FATAL_CLOSE_CODES.has(code)) {
        log.error?.(`[discord-gateway] conexão recusada (${code}); verifique DISCORD_BOT_TOKEN e as intents do bot`);
        stopped = true;
        return;
      }
      scheduleReconnect();
    });
    socket.on('error', (error) => {
      log.warn?.('[discord-gateway] erro:', error?.message || error);
    });
  }

  return {
    start() {
      stopped = false;
      connect();
    },
    stop() {
      stopped = true;
      clearHeartbeat();
      if (reconnectTimer) clearTimer(reconnectTimer);
      reconnectTimer = null;
      ws?.close?.(1000);
      ws = null;
    },
  };
}
