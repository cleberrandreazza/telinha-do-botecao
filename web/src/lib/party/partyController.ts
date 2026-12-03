import type { SignalingClient } from '../signaling';
import type { ServerMessage } from '../types';
import { estimateServerOffset } from './partyClock';
import {
  EMPTY_PARTY_MEDIA,
  EMPTY_PARTY_SNAPSHOT,
  type PartyMedia,
  type PartySnapshot,
  type PartySource,
  type PartyState,
} from './partyTypes';
import { PartySwarm } from './partySwarm';
import { buildManifest, manifestDigest, type PartyManifest } from './manifest';
import { PARTY_PIECE_BYTES } from './swarmProtocol';

type FileSource = Extract<PartySource, { kind: 'file' }>;

interface PendingHost {
  file: File;
  manifest: PartyManifest;
  source: FileSource;
}

/** Quem fala com o servidor (estado compartilhado) e com o swarm (arquivo). */
export class PartyController {
  private readonly signal: SignalingClient;
  private readonly getMyPeerId: () => string;
  private readonly swarm: PartySwarm;
  private readonly listeners = new Set<() => void>();
  private readonly unsub: () => void;
  private snapshot: PartySnapshot = EMPTY_PARTY_SNAPSHOT;
  private offsetMs = 0;
  private pendingHost: PendingHost | null = null;
  private objectUrl: string | null = null;
  private preparing = 0;

  constructor(signal: SignalingClient, getMyPeerId: () => string) {
    this.signal = signal;
    this.getMyPeerId = getMyPeerId;
    this.swarm = new PartySwarm(signal, getMyPeerId);
    this.unsub = signal.onMessage((msg) => this.onSignal(msg));
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): PartySnapshot => this.snapshot;

  /** Relógio do servidor agora, em ms. */
  serverNow = (): number => Date.now() + this.offsetMs;

  destroy() {
    this.unsub();
    this.swarm.destroy();
    this.revokeUrl();
    this.listeners.clear();
  }

  // ── Ações ──────────────────────────────────────────────

  /** O anfitrião escolheu um arquivo: calcula o manifesto, passa a servir e abre a party. */
  async startFile(file: File): Promise<void> {
    const token = ++this.preparing;
    this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'preparing' });
    try {
      const manifest = await buildManifest(file, PARTY_PIECE_BYTES, (progress) => {
        if (token === this.preparing) this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'preparing', progress });
      });
      if (token !== this.preparing) return;
      const source: FileSource = {
        kind: 'file',
        title: file.name,
        size: file.size,
        pieceSize: PARTY_PIECE_BYTES,
        mimeType: file.type || 'video/mp4',
        manifestHash: await manifestDigest(manifest),
      };
      this.pendingHost = { file, manifest, source };
      this.signal.send({ type: 'party-start', source });
    } catch (error) {
      this.setMedia({
        ...EMPTY_PARTY_MEDIA,
        status: 'error',
        error: error instanceof Error ? error.message : 'Não consegui ler o arquivo.',
      });
    }
  }

  startUrl(url: string, title?: string): void {
    let parsed: URL;
    try {
      parsed = new URL(url.trim());
    } catch {
      this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'error', error: 'Esse link não parece válido.' });
      return;
    }
    const fallback = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() ?? '') || parsed.hostname;
    this.signal.send({
      type: 'party-start',
      source: { kind: 'url', title: (title?.trim() || fallback).slice(0, 120), url: parsed.toString() },
    });
  }

  join(): void {
    const party = this.snapshot.party;
    if (!party || this.snapshot.joined) return;
    this.signal.send({ type: 'party-join', partyId: party.partyId });
    this.update({ joined: true });
    if (party.source.kind === 'url') {
      this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'ready', progress: 100, src: party.source.url });
      return;
    }
    this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'downloading' });
    void this.swarm.leech(party.partyId, party.source, {
      onProgress: ({ progress, links, uploadedPieces }) => {
        if (this.snapshot.media.status === 'downloading') {
          this.setMedia({ ...this.snapshot.media, progress, links, uploadedPieces });
        } else {
          this.setMedia({ ...this.snapshot.media, links, uploadedPieces });
        }
      },
      onComplete: (blob) => {
        this.revokeUrl();
        this.objectUrl = URL.createObjectURL(blob);
        this.setMedia({ ...this.snapshot.media, status: 'ready', progress: 100, src: this.objectUrl });
      },
      onError: (message) => this.setMedia({ ...this.snapshot.media, status: 'error', error: message }),
    });
    this.swarm.setParticipants(party.participants);
  }

  leave(): void {
    const party = this.snapshot.party;
    if (party) this.signal.send({ type: 'party-leave', partyId: party.partyId });
    this.resetLocal();
  }

  end(): void {
    const party = this.snapshot.party;
    if (party) this.signal.send({ type: 'party-end', partyId: party.partyId });
  }

  control(playing: boolean, position: number): void {
    const party = this.snapshot.party;
    if (!party) return;
    this.signal.send({ type: 'party-control', partyId: party.partyId, playing, position });
  }

  /** Ativa um plugin de fonte para toda a sala. */
  sharePlugin(pluginId: string): void {
    this.signal.send({ type: 'room-plugin', pluginId });
  }

  /** Limpa o erro da tela de escolha. */
  dismissError(): void {
    if (this.snapshot.media.status === 'error' && !this.snapshot.party) this.setMedia(EMPTY_PARTY_MEDIA);
  }

  // ── Servidor ───────────────────────────────────────────

  private onSignal(msg: ServerMessage) {
    if (msg.type === 'error' && msg.code === 'party-source') {
      this.pendingHost = null;
      this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'error', error: msg.message });
      return;
    }
    if (msg.type === 'room-plugins') {
      this.update({ sharedPlugins: msg.plugins });
      return;
    }
    if (msg.type !== 'party-state') return;
    this.offsetMs = estimateServerOffset(msg.serverNow, Date.now(), this.signal.latencyMs);
    this.onState(msg.state);
  }

  private onState(next: PartyState | null) {
    const prev = this.snapshot.party;
    if (!next) {
      if (prev) this.resetLocal();
      this.update({ party: null });
      return;
    }
    if (prev && prev.partyId !== next.partyId) this.resetLocal();
    this.update({ party: next });

    const me = this.getMyPeerId();
    const host = this.pendingHost;
    if (
      host
      && next.byId === me
      && next.seq === 1
      && next.source.kind === 'file'
      && next.source.manifestHash === host.source.manifestHash
      && !this.snapshot.joined
    ) {
      this.attachHost(next, host);
      return;
    }
    if (next.byId === me && next.seq === 1 && next.source.kind === 'url' && !this.snapshot.joined) {
      this.join();
      return;
    }
    if (this.snapshot.joined) this.swarm.setParticipants(next.participants);
  }

  private attachHost(party: PartyState, host: PendingHost) {
    this.pendingHost = null;
    this.update({ joined: true });
    this.revokeUrl();
    this.objectUrl = URL.createObjectURL(host.file);
    this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'ready', progress: 100, src: this.objectUrl });
    this.signal.send({ type: 'party-join', partyId: party.partyId });
    this.swarm.seed(party.partyId, host.source, host.file, host.manifest, {
      onProgress: ({ links, uploadedPieces }) =>
        this.setMedia({ ...this.snapshot.media, links, uploadedPieces }),
      onComplete: () => undefined,
      onError: () => undefined,
    });
    this.swarm.setParticipants(party.participants);
  }

  // ── Estado local ───────────────────────────────────────

  private resetLocal() {
    this.preparing += 1;
    this.pendingHost = null;
    this.swarm.stop();
    this.revokeUrl();
    this.update({ joined: false, media: EMPTY_PARTY_MEDIA });
  }

  private revokeUrl() {
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
  }

  private setMedia(media: PartyMedia) {
    this.update({ media });
  }

  private update(patch: Partial<PartySnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }
}
