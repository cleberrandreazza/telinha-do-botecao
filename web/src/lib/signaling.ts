import type { ClientMessage, ServerMessage } from './types';
import { isTauriDesktop } from './utils';
import { PING_WINDOW, smoothPing } from './connectionQuality';

/** Intervalo do heartbeat; também é a cadência da medição de ping. */
const HEARTBEAT_MS = 5_000;

type MessageHandler = (msg: ServerMessage) => void;

export class SignalingClient {
  private ws: WebSocket | null = null;
  private url: string;
  private handlers = new Set<MessageHandler>();
  private statusHandlers = new Set<(connected: boolean) => void>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private shouldReconnect = false;
  private _connected = false;
  private latencyHandlers = new Set<(ms: number | null) => void>();
  private latencySamples: number[] = [];
  private heartbeatSentAt: number | null = null;
  private _latencyMs: number | null = null;
  private discordFollowToken: string | null = null;
  private pendingConnect: { resolve: () => void; reject: (err: Error) => void } | null = null;

  constructor(url: string) {
    this.url = url;
  }

  get connected(): boolean {
    return this._connected;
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
        this.startHeartbeat();
        this.send(this.helloMessage());
        this.sendDiscordFollow();
        this.emitStatus(true);
        this.pendingConnect = null;
        resolve();
      };

      this.ws.onmessage = (event) => {
        try {
          const msg: ServerMessage = JSON.parse(event.data);
          if (msg.type === 'heartbeat-ack') this.recordHeartbeatAck();
          for (const handler of this.handlers) {
            handler(msg);
          }
        } catch {
          // ignore malformed messages
        }
      };

      this.ws.onclose = () => {
        this._connected = false;
        this.stopHeartbeat();
        this.resetLatency();
        this.emitStatus(false);
        if (this.shouldReconnect) {
          this.scheduleReconnect();
        }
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
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  onMessage(handler: MessageHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  onStatus(handler: (connected: boolean) => void): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  private emitStatus(connected: boolean) {
    for (const handler of this.statusHandlers) handler(connected);
  }

  /** Modo seguir o Discord. Reenviado a cada reconexão; `null` desliga. */
  setDiscordFollow(token: string | null) {
    this.discordFollowToken = token;
    this.sendDiscordFollow();
  }

  private sendDiscordFollow() {
    if (this.discordFollowToken) this.send({ type: 'discord-follow', enabled: true, discordSession: this.discordFollowToken });
    else this.send({ type: 'discord-follow', enabled: false });
  }

  private helloMessage(): ClientMessage {
    const desktop = isTauriDesktop();
    return {
      type: 'hello',
      clientType: desktop ? 'desktop' : 'web',
      clientVersion: __DESKTOP_VERSION__,
      isDesktop: desktop,
    };
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    // Cada heartbeat também mede o RTT (o servidor responde com heartbeat-ack).
    const beat = () => {
      this.heartbeatSentAt = performance.now();
      this.send({ type: 'heartbeat' });
    };
    beat();
    this.heartbeatTimer = setInterval(beat, HEARTBEAT_MS);
  }

  private recordHeartbeatAck() {
    if (this.heartbeatSentAt == null) return;
    const rtt = performance.now() - this.heartbeatSentAt;
    this.heartbeatSentAt = null;
    this.latencySamples.push(rtt);
    if (this.latencySamples.length > PING_WINDOW) this.latencySamples.shift();
    this.setLatency(smoothPing(this.latencySamples));
  }

  private resetLatency() {
    this.latencySamples = [];
    this.heartbeatSentAt = null;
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
