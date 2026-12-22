import type { SignalingClient } from './signaling';
import {
  CHAT_FILE_CHANNEL_LABEL,
  CHAT_FILE_CHUNK_BYTES,
  CHAT_FILE_MAX_BYTES,
  encodeChatFileControl,
  parseChatFileControl,
  type ChatFileAttachmentMeta,
  type ChatFileControlMessage,
} from './chatFileProtocol.ts';
import { ensureIceServers, peerRtcConfiguration, uniqueIceCandidates } from './icePolicy.ts';

type ProgressCb = (pct: number) => void;

/** Sem nenhum byte por este tempo, o download falha em vez de ficar preso em "Baixando". */
const STALL_TIMEOUT_MS = 20_000;

/** A própria pessoa cancelou: não é erro para mostrar. */
export class ChatFileCancelled extends Error {
  constructor() {
    super('download cancelado');
  }
}

async function defaultIceConfig(): Promise<RTCConfiguration> {
  return peerRtcConfiguration(await ensureIceServers());
}

interface PendingDownload {
  peerId: string;
  stall?: ReturnType<typeof setTimeout>;
  meta: ChatFileAttachmentMeta;
  chunks: Uint8Array[];
  received: number;
  onProgress: ProgressCb;
  resolve: (blob: Blob) => void;
  reject: (error: Error) => void;
}

interface PendingOpen {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * DataChannel dedicado para transferência de arquivos do chat (fora do vídeo).
 */
export class ChatFileBridge {
  private readonly signal: SignalingClient;
  private readonly ownedFiles = new Map<string, File>();
  private readonly pcs = new Map<string, RTCPeerConnection>();
  private readonly channels = new Map<string, RTCDataChannel>();
  private readonly pendingOpen = new Map<string, PendingOpen[]>();
  private readonly downloads = new Map<string, PendingDownload>();
  /** Um download por vez com cada pessoa: os blocos não dizem de que arquivo são. */
  private readonly queues = new Map<string, Promise<unknown>>();
  /** Pedidos em andamento ou na fila (fileId → peer). */
  private readonly requested = new Map<string, { peerId: string; started: boolean; cancelled: boolean; release: (error: Error) => void }>();
  /** fileId em transferência por peer (lado que baixa). */
  private readonly receivingFileId = new Map<string, string>();
  private rtcIce: RTCConfiguration | null = null;
  private readonly chatIceEarly = new Map<string, RTCIceCandidateInit[]>();

  private readonly loadIceConfig: () => Promise<RTCConfiguration>;

  constructor(signal: SignalingClient, loadIceConfig = defaultIceConfig) {
    this.signal = signal;
    this.loadIceConfig = loadIceConfig;
  }

  registerFile(fileId: string, file: File) {
    if (file.size > CHAT_FILE_MAX_BYTES) {
      throw new Error('Arquivo excede 50 MB');
    }
    this.ownedFiles.set(fileId, file);
  }

  discardFile(fileId: string) {
    this.ownedFiles.delete(fileId);
  }

  destroy() {
    for (const pc of this.pcs.values()) pc.close();
    this.pcs.clear();
    this.channels.clear();
    this.ownedFiles.clear();
    for (const list of this.pendingOpen.values()) {
      for (const item of list) {
        clearTimeout(item.timer);
        item.reject(new Error('sessão encerrada'));
      }
    }
    this.pendingOpen.clear();
    for (const fileId of [...this.downloads.keys()]) this.failDownload(fileId, new Error('sessão encerrada'));
  }

  async downloadFromPeer(
    peerId: string,
    attachment: ChatFileAttachmentMeta,
    onProgress: ProgressCb,
  ): Promise<Blob> {
    if (attachment.size > CHAT_FILE_MAX_BYTES) {
      throw new Error('Arquivo excede 50 MB');
    }
    if (this.requested.has(attachment.fileId)) throw new Error('Download já em andamento');
    let release: (error: Error) => void = () => {};
    const released = new Promise<never>((_, reject) => { release = reject; });
    const request = { peerId, started: false, cancelled: false, release };
    this.requested.set(attachment.fileId, request);
    const run = (this.queues.get(peerId) ?? Promise.resolve()).catch(() => {}).then(() => {
      if (request.cancelled) throw new ChatFileCancelled();
      request.started = true;
      return this.transfer(peerId, attachment, onProgress, () => request.cancelled);
    });
    this.queues.set(peerId, run);
    try {
      return await Promise.race([run, released]);
    } catch (error) {
      throw request.cancelled ? new ChatFileCancelled() : error;
    } finally {
      this.requested.delete(attachment.fileId);
      if (this.queues.get(peerId) === run) this.queues.delete(peerId);
    }
  }

  /** Quem envia não sabe parar no meio: cancelar fecha o canal, e o próximo download abre outro. */
  cancelDownload(fileId: string) {
    const request = this.requested.get(fileId);
    if (!request) return;
    request.cancelled = true;
    request.release(new ChatFileCancelled());
    if (request.started) this.closePeer(request.peerId);
  }

  private async transfer(
    peerId: string,
    attachment: ChatFileAttachmentMeta,
    onProgress: ProgressCb,
    cancelled: () => boolean,
  ): Promise<Blob> {
    await this.ensureChannel(peerId, true);
    if (cancelled()) throw new ChatFileCancelled();
    const channel = this.channels.get(peerId);
    if (!channel || channel.readyState !== 'open') {
      throw new Error('Canal de arquivo indisponível');
    }
    return new Promise<Blob>((resolve, reject) => {
      this.downloads.set(attachment.fileId, {
        peerId,
        meta: attachment,
        chunks: [],
        received: 0,
        onProgress,
        resolve,
        reject,
      });
      this.watchStall(attachment.fileId);
      channel.send(encodeChatFileControl({ type: 'file-request', fileId: attachment.fileId }));
    });
  }

  private watchStall(fileId: string) {
    const pending = this.downloads.get(fileId);
    if (!pending) return;
    clearTimeout(pending.stall);
    pending.stall = setTimeout(() => {
      this.failDownload(fileId, new Error('a conexão parou de responder'));
      this.closePeer(pending.peerId);
    }, STALL_TIMEOUT_MS);
  }

  /** Tira o download da lista e devolve quem estava esperando. */
  private takeDownload(fileId: string): PendingDownload | null {
    const pending = this.downloads.get(fileId);
    if (!pending) return null;
    clearTimeout(pending.stall);
    this.downloads.delete(fileId);
    if (this.receivingFileId.get(pending.peerId) === fileId) this.receivingFileId.delete(pending.peerId);
    return pending;
  }

  private failDownload(fileId: string, error: Error) {
    this.takeDownload(fileId)?.reject(error);
  }

  async acceptOffer(fromId: string, sdp: RTCSessionDescriptionInit) {
    const ice = await this.iceConfig();
    this.closePeer(fromId);
    const pc = new RTCPeerConnection(ice);
    this.pcs.set(fromId, pc);
    pc.ondatachannel = (event) => {
      if (event.channel.label !== CHAT_FILE_CHANNEL_LABEL) return;
      this.bindChannel(fromId, event.channel);
    };
    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      this.signal.send({
        type: 'ice-candidate',
        to: fromId,
        candidate: event.candidate.toJSON(),
        purpose: 'chat-file',
      });
    };
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    await this.flushIce(fromId);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    if (!pc.localDescription) return;
    this.signal.send({ type: 'answer', to: fromId, sdp: pc.localDescription, purpose: 'chat-file' });
  }

  async acceptAnswer(fromId: string, sdp: RTCSessionDescriptionInit) {
    const pc = this.pcs.get(fromId);
    if (!pc) return;
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    await this.flushIce(fromId);
  }

  async addIce(fromId: string, candidate: RTCIceCandidateInit) {
    const pc = this.pcs.get(fromId);
    if (!pc || !pc.remoteDescription) {
      const list = this.chatIceEarly.get(fromId) ?? [];
      list.push(candidate);
      this.chatIceEarly.set(fromId, list);
      return;
    }
    try {
      await pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {
      // estado já mudou
    }
  }

  closePeer(peerId: string) {
    this.channels.get(peerId)?.close();
    this.channels.delete(peerId);
    const pc = this.pcs.get(peerId);
    if (pc) pc.close();
    this.pcs.delete(peerId);
    this.chatIceEarly.delete(peerId);
    const waits = this.pendingOpen.get(peerId);
    if (waits) {
      for (const item of waits) {
        clearTimeout(item.timer);
        item.reject(new Error('conexão fechada'));
      }
      this.pendingOpen.delete(peerId);
    }
    for (const [fileId, pending] of [...this.downloads]) {
      if (pending.peerId === peerId) this.failDownload(fileId, new Error('conexão fechada'));
    }
  }

  private async iceConfig(): Promise<RTCConfiguration> {
    if (this.rtcIce) return this.rtcIce;
    const ice = await this.loadIceConfig();
    this.rtcIce = ice;
    return ice;
  }

  private async ensureChannel(peerId: string, asInitiator: boolean) {
    const existing = this.channels.get(peerId);
    if (existing?.readyState === 'open') return;
    let pc = this.pcs.get(peerId);
    if (!pc) {
      const ice = await this.iceConfig();
      pc = new RTCPeerConnection(ice);
      this.pcs.set(peerId, pc);
      pc.onicecandidate = (event) => {
        if (!event.candidate) return;
        this.signal.send({
          type: 'ice-candidate',
          to: peerId,
          candidate: event.candidate.toJSON(),
          purpose: 'chat-file',
        });
      };
      pc.ondatachannel = (event) => {
        if (event.channel.label !== CHAT_FILE_CHANNEL_LABEL) return;
        this.bindChannel(peerId, event.channel);
      };
      const opened = pc;
      pc.onconnectionstatechange = () => {
        if (opened.connectionState === 'failed' && this.pcs.get(peerId) === opened) this.closePeer(peerId);
      };
      if (asInitiator) {
        const channel = pc.createDataChannel(CHAT_FILE_CHANNEL_LABEL, { ordered: true });
        this.bindChannel(peerId, channel);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        if (pc.localDescription) {
          this.signal.send({ type: 'offer', to: peerId, sdp: pc.localDescription, purpose: 'chat-file' });
        }
      }
    }
    await this.waitForOpen(peerId);
  }

  private waitForOpen(peerId: string): Promise<void> {
    const channel = this.channels.get(peerId);
    if (channel?.readyState === 'open') return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Tempo esgotado abrindo canal de arquivo'));
      }, 12_000);
      const list = this.pendingOpen.get(peerId) ?? [];
      list.push({
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
        timer,
      });
      this.pendingOpen.set(peerId, list);
    });
  }

  private bindChannel(peerId: string, channel: RTCDataChannel) {
    channel.binaryType = 'arraybuffer';
    channel.onopen = () => {
      const waits = this.pendingOpen.get(peerId);
      if (!waits?.length) return;
      this.pendingOpen.delete(peerId);
      for (const item of waits) {
        clearTimeout(item.timer);
        item.resolve();
      }
    };
    channel.onclose = () => {
      // O fechamento atrasado de um canal antigo não derruba o que já foi aberto no lugar dele.
      if (this.channels.get(peerId) !== channel) return;
      this.closePeer(peerId);
    };
    channel.onerror = () => {
      const waits = this.pendingOpen.get(peerId);
      if (!waits?.length) return;
      this.pendingOpen.delete(peerId);
      for (const item of waits) {
        clearTimeout(item.timer);
        item.reject(new Error('erro no canal de arquivo'));
      }
    };
    channel.onmessage = (event) => this.onChannelMessage(peerId, event);
    this.channels.set(peerId, channel);
  }

  private onChannelMessage(peerId: string, event: MessageEvent) {
    if (typeof event.data === 'string') {
      const ctrl = parseChatFileControl(event.data);
      if (!ctrl) return;
      void this.onControl(peerId, ctrl);
      return;
    }
    if (!(event.data instanceof ArrayBuffer)) return;
    const fileId = this.receivingFileId.get(peerId);
    if (!fileId) return;
    const pending = this.downloads.get(fileId);
    if (!pending) return;
    const chunk = new Uint8Array(event.data);
    pending.chunks.push(chunk);
    const before = Math.round((pending.received / pending.meta.size) * 100);
    pending.received += chunk.byteLength;
    const pct = Math.min(100, Math.round((pending.received / pending.meta.size) * 100));
    // São milhares de blocos, e cada aviso redesenha a sala: só quando a porcentagem muda.
    if (pct !== before) pending.onProgress(pct);
    this.watchStall(fileId);
    if (pending.received >= pending.meta.size) {
      const blob = new Blob(pending.chunks as BlobPart[], { type: pending.meta.mimeType });
      this.takeDownload(fileId);
      pending.resolve(blob);
    }
  }

  private async onControl(peerId: string, message: ChatFileControlMessage) {
    const channel = this.channels.get(peerId);
    if (!channel || channel.readyState !== 'open') return;

    if (message.type === 'file-request') {
      const file = this.ownedFiles.get(message.fileId);
      if (!file) {
        channel.send(encodeChatFileControl({
          type: 'file-error',
          fileId: message.fileId,
          message: 'arquivo indisponível',
        }));
        return;
      }
      channel.send(encodeChatFileControl({
        type: 'file-meta',
        fileId: message.fileId,
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
      }));
      await this.pumpFile(channel, message.fileId, file);
      if (channel.readyState !== 'open') return;
      channel.send(encodeChatFileControl({ type: 'file-done', fileId: message.fileId }));
      return;
    }

    if (message.type === 'file-meta') {
      const pending = this.downloads.get(message.fileId);
      if (!pending) return;
      pending.meta = {
        fileId: message.fileId,
        name: message.name,
        size: message.size,
        mimeType: message.mimeType,
      };
      pending.chunks = [];
      pending.received = 0;
      this.receivingFileId.set(peerId, message.fileId);
      pending.onProgress(0);
      return;
    }

    if (message.type === 'file-error') {
      this.failDownload(message.fileId, new Error(message.message || 'erro no envio'));
      return;
    }

    if (message.type === 'file-done') {
      const pending = this.downloads.get(message.fileId);
      if (!pending) return;
      if (pending.received < pending.meta.size) return;
      const blob = new Blob(pending.chunks as BlobPart[], { type: pending.meta.mimeType });
      this.takeDownload(message.fileId);
      pending.resolve(blob);
    }
  }

  private async pumpFile(channel: RTCDataChannel, fileId: string, file: File) {
    const buffer = await file.arrayBuffer();
    let offset = 0;
    while (offset < buffer.byteLength) {
      // Quem baixava cancelou ou caiu: num canal fechado o buffer nunca esvazia.
      while (channel.readyState === 'open' && channel.bufferedAmount > 4_000_000) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      if (channel.readyState !== 'open') return;
      const end = Math.min(buffer.byteLength, offset + CHAT_FILE_CHUNK_BYTES);
      channel.send(buffer.slice(offset, end));
      offset = end;
    }
    void fileId;
  }

  private async flushIce(peerId: string) {
    const pc = this.pcs.get(peerId);
    if (!pc?.remoteDescription) return;
    const queued = uniqueIceCandidates(this.chatIceEarly.get(peerId) ?? []);
    this.chatIceEarly.delete(peerId);
    for (const candidate of queued) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // offer anterior
      }
    }
  }
}