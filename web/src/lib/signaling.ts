import type { ClientMessage, ServerMessage } from './types';
import { isLinuxDesktop, isNativeStreamDesktop } from './utils.ts';
import { PING_WINDOW, smoothPing } from './connectionQuality.ts';
import { HeartbeatClock } from './party/partyClock.ts';

/** Intervalo do heartbeat; também é a cadência da medição de ping. */
const HEARTBEAT_MS = 5_000;
/**
 * Um heartbeat sem nenhuma resposta do servidor por este tempo = conexão morta.
 * Wi-Fi que troca, PC que suspende ou proxy que derruba deixam o WebSocket "aberto"
 * para o navegador sem trafegar nada; sem esta checagem o `onclose` pode levar minutos.
 * Conta a partir do envio (não do último recebido): com a aba em segundo plano o
 * navegador atrasa o timer, e um intervalo longo sem enviar não é queda.
 */
export const STALE_AFTER_MS = 15_000;

/** Verdadeiro quando há heartbeat pendente há mais tempo que o limite. */
export function signalingIsStale(awaitingSince: number | null, now: number, limitMs = STALE_AFTER_MS): boolean {
  return awaitingSince !== null && now - awaitingSince > limitMs;
}

type MessageHandler = (msg: ServerMessage) => void;

/** Quem se anuncia como app (com transmissão nativa) ou como site. O Linux anuncia site. */
export function helloIdentity(nativeDesktop: boolean): { clientType: 'desktop' | 'web'; isDesktop: boolean } {
  return nativeDesktop ? { clientType: 'desktop', isDesktop: true } : { clientType: 'web', isDesktop: false };
}

/**
 * O servidor só aceita "Seguir o Discord" de quem é app, e o app Linux fica na sala como site
 * (não tem transmissão nativa nem repasse). Ele se anuncia como app só para este pedido e volta
 * a site em seguida: o servidor confere a marca ao receber e não a usa depois.
 */
export function withDiscordIdentity(msg: ClientMessage, linuxApp: boolean, clientVersion: string): ClientMessage[] {
  if (!linuxApp || msg.type !== 'discord-voice-state') return [msg];
  return [
    { type: 'hello', ...helloIdentity(true), clientVersion },
    msg,
    { type: 'hello', ...helloIdentity(false), clientVersion },
  ];
}

export class SignalingClient {
  private ws: WebSocket | null = null;
  private url: string;
  private handlers = new Set<MessageHandler>();
  private statusHandlers = new Set<(connected: boolean) => void>();
  private dropHandlers = new Set<() => void>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private shouldReconnect = false;
  private _connected = false;
  private latencyHandlers = new Set<(ms: number | null) => void>();
  private latencySamples: number[] = [];
  private heartbeatsSentAt: number[] = [];
  private readonly clock = new HeartbeatClock();
  /** Desde quando há heartbeat sem nenhuma mensagem de volta. null quando o servidor respondeu. */
  private awaitingSince: number | null = null;
  private readonly onOnline = () => {
    if (!this._connected && this.shouldReconnect) this.reconnectNow();
  };
  private readonly onVisible = () => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    if (this._connected && signalingIsStale(this.awaitingSince, Date.now())) this.dropStale();
  };
  private _latencyMs: number | null = null;
  private discordVoiceState: Extract<ClientMessage, { type: 'discord-voice-state' }> | null = null;
  private pendingConnect: { resolve: () => void; reject: (err: Error) => void } | null = null;

  constructor(url: string) {
    this.url = url;
  }

  get connected(): boolean {
    return this._connected;
  }

  /** Quanto somar em `Date.now()` para ter a hora do servidor. `null` sem medida (servidor antigo). */
  get clockOffsetMs(): number | null {
    return this.clock.offsetMs;
  }

  /** Latência (RTT) até o servidor de sinalização, suavizada; null enquanto não há medida. */
  get latencyMs(): number | null {
    return this._latencyMs;
  }

  onLatency(handler: (ms: number | null) => void): () => void {
    this.latencyHandlers.add(handler);
    return () => this.latencyHandlers.delete(handler);
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        resolve();
        return;
      }

      this.pendingConnect = { resolve, reject };

      try {
        this.ws = new WebSocket(this.url);
      } catch (err) {
        this.pendingConnect = null;
        reject(err instanceof Error ? err : new Error('Falha ao conectar ao servidor'));
        return;
      }

      this.ws.onopen = () => {
        this._connected = true;
        this.shouldReconnect = true;
        this.awaitingSince = null;
        this.watchNetwork(true);
        this.startHeartbeat();
        this.send(this.helloMessage());
        this.sendDiscordVoiceState();
        this.emitStatus(true);
        this.pendingConnect = null;
        resolve();
      };

      this.ws.onmessage = (event) => {
        try {
          // Qualquer mensagem prova que o socket está vivo.
          this.awaitingSince = null;
          const msg: ServerMessage = JSON.parse(event.data);
          if (msg.type === 'heartbeat-ack') this.recordHeartbeatAck(msg.serverNow);
          for (const handler of this.handlers) {
            handler(msg);
          }
        } catch {
          // ignore malformed messages
        }
      };

      this.ws.onclose = () => {
        this.handleClosed();
      };

      this.ws.onerror = () => {
        if (!this._connected) {
          this.pendingConnect = null;
          reject(new Error('Falha ao conectar ao servidor'));
        }
      };
    });
  }

  disconnect() {
    this.shouldReconnect = false;
    this.watchNetwork(false);
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const pending = this.pendingConnect;
    this.pendingConnect = null;
    const socket = this.ws;
    this.ws = null;
    this._connected = false;
    this.resetLatency();
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      socket.close();
    }
    this.emitStatus(false);
    pending?.reject(new Error('conexão encerrada'));
  }

  send(msg: ClientMessage) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    if (msg.type !== 'discord-voice-state') {
      this.ws.send(JSON.stringify(msg));
      return;
    }
    for (const part of withDiscordIdentity(msg, isLinuxDesktop(), __DESKTOP_VERSION__)) this.ws.send(JSON.stringify(part));
  }

  onMessage(handler: MessageHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  onStatus(handler: (connected: boolean) => void): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  /** O socket caiu sozinho (não foi `disconnect()`). Quem estava numa sala precisa entrar de novo. */
  onDrop(handler: () => void): () => void {
    this.dropHandlers.add(handler);
    return () => this.dropHandlers.delete(handler);
  }

  private emitStatus(connected: boolean) {
    for (const handler of this.statusHandlers) handler(connected);
  }

  /** Estado do Discord Local IPC, reaplicado depois de cada reconexão. */
  setDiscordVoiceState(state: Extract<ClientMessage, { type: 'discord-voice-state' }> | null) {
    this.discordVoiceState = state;
    this.sendDiscordVoiceState();
  }

  private sendDiscordVoiceState() {
    if (this.discordVoiceState) this.send(this.discordVoiceState);
  }

  private helloMessage(): ClientMessage {
    return {
      type: 'hello',
      ...helloIdentity(isNativeStreamDesktop()),
      clientVersion: __DESKTOP_VERSION__,
    };
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    // Cada heartbeat também mede o RTT (o servidor responde com heartbeat-ack).
    const beat = () => {
      if (signalingIsStale(this.awaitingSince, Date.now())) {
        this.dropStale();
        return;
      }
      this.heartbeatsSentAt.push(performance.now());
      if (this.awaitingSince === null) this.awaitingSince = Date.now();
      this.send({ type: 'heartbeat' });
    };
    beat();
    this.heartbeatTimer = setInterval(beat, HEARTBEAT_MS);
  }

  private recordHeartbeatAck(serverNow?: number) {
    // As respostas chegam na ordem dos envios: uma atrasada não pode medir o heartbeat seguinte.
    const sentAt = this.heartbeatsSentAt.shift();
    if (sentAt === undefined) return;
    const rtt = performance.now() - sentAt;
    if (typeof serverNow === 'number') this.clock.add(serverNow, Date.now(), rtt);
    this.latencySamples.push(rtt);
    if (this.latencySamples.length > PING_WINDOW) this.latencySamples.shift();
    this.setLatency(smoothPing(this.latencySamples));
  }

  private resetLatency() {
    this.latencySamples = [];
    this.heartbeatsSentAt = [];
    this.clock.reset();
    this.setLatency(null);
  }

  private setLatency(ms: number | null) {
    if (ms === this._latencyMs) return;
    this._latencyMs = ms;
    for (const handler of this.latencyHandlers) handler(ms);
  }

  private stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private handleClosed() {
    const wasConnected = this._connected;
    this._connected = false;
    this.awaitingSince = null;
    this.stopHeartbeat();
    this.resetLatency();
    this.emitStatus(false);
    if (wasConnected && this.shouldReconnect) {
      for (const handler of this.dropHandlers) handler();
    }
    if (this.shouldReconnect) {
      this.scheduleReconnect();
    }
  }

  /** O socket parou de responder: solta ele sem esperar o `onclose` do navegador. */
  private dropStale() {
    const socket = this.ws;
    if (!socket) return;
    this.ws = null;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    try { socket.close(); } catch { /* já fechado */ }
    this.handleClosed();
  }

  private reconnectNow() {
    if (this.ws?.readyState === WebSocket.CONNECTING) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.connect().catch(() => {
      if (this.shouldReconnect) this.scheduleReconnect();
    });
  }

  private watchNetwork(on: boolean) {
    if (typeof window === 'undefined') return;
    window.removeEventListener('online', this.onOnline);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisible);
    if (!on) return;
    window.addEventListener('online', this.onOnline);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onVisible);
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch(() => {
        if (this.shouldReconnect) {
          this.scheduleReconnect();
        }
      });
    }, 3000);
  }
}
