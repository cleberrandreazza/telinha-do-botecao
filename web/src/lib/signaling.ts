import type { ClientMessage, ServerMessage } from './types';
import { isTauriDesktop } from './utils';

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
  private pendingConnect: { resolve: () => void; reject: (err: Error) => void } | null = null;

  constructor(url: string) {
    this.url = url;
  }

  get connected(): boolean {
    return this._connected;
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
        this.emitStatus(true);
        this.pendingConnect = null;
        resolve();
      };

      this.ws.onmessage = (event) => {
        try {
          const msg: ServerMessage = JSON.parse(event.data);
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
    this.heartbeatTimer = setInterval(() => {
      this.send({ type: 'heartbeat' });
    }, 20_000);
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
