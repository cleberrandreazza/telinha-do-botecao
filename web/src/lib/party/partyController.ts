import type { SignalingClient } from '../signaling';
import type { ServerMessage } from '../types';
import { isTauriDesktop } from '../utils';
import { partyBlockedHere } from './browserSupport';
import { ServerOffsetFilter } from './partyClock';
import { partyLog } from './partyLog';
import { partyLocalClear, partyLocalStart, partyLocalStop, partyLocalSuperseded, type PartyLocalStartRequest } from './partyLocal';
import { presentSubtitles } from './subtitleLabels';
import { partyCatalog } from './partyCatalog';
import { fetchOpenSubtitlesHash } from './openSubtitlesHash';
import { fetchHashedSubtitles } from './sourceDiscovery';
import { openTimeline } from './openTimeline';
import { openWithRecovery } from './openRecovery';
import { resolveStremioLookupIds } from './stremio/partyPlugin';
import { loadInstalledPlugins } from './plugins';
import { isConsciousLocalUrl, planStreamOpen, vetPlaybackUrl } from './playbackSource';
import type { PluginSource } from './plugins';
import { captureVideoPoster, partyPosterForSource } from './partyPoster';
import {
  EMPTY_PARTY_MEDIA,
  EMPTY_PARTY_SNAPSHOT,
  type PartyMedia,
  type PartySnapshot,
  type PartyAdmin,
  type PartySource,
  type PartyStartOptions,
  type PartyState,
  type PartySubtitle,
  type PartyQueueArt,
} from './partyTypes';
import { PartySwarm } from './partySwarm';
import { buildManifest, manifestDigest, type PartyManifest } from './manifest';
import { PARTY_PIECE_BYTES } from './swarmProtocol';
import { isDirectPlayableMediaUrl, PLAYABLE_LINK_ERROR } from './playableLink';
import { isVimeoUrl, loadVimeoMeta, titleNeedsVimeoLookup, VIMEO_LINK_ERROR, vimeoPartySource } from './vimeo';
import { canStartPartyPlayback } from './partyStart';
import { partyEveryoneReady } from './partyReady';
import { canManagePartyQueue, canSteerParty, isPartyStaff } from './partySteer';
import { isYouTubeUrl, loadYouTubeTitle, titleNeedsYouTubeLookup, youtubePartySource } from './youtube';

type FileSource = Extract<PartySource, { kind: 'file' }>;
type StreamSource = Extract<PartySource, { kind: 'stream' }>;

interface PendingHost {
  file: File;
  manifest: PartyManifest;
  source: FileSource;
}

/** Quem fala com o servidor (estado compartilhado) e com o swarm (arquivo). */
/** "5 min", "1 hora", "24 horas". */
export function kickWaitLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours === 1 ? '1 hora' : `${hours} horas`;
}

export class PartyController {
  private readonly signal: SignalingClient;
  private readonly getMyPeerId: () => string;
  private readonly swarm: PartySwarm;
  private readonly listeners = new Set<() => void>();
  private readonly unsub: () => void;
  private snapshot: PartySnapshot = EMPTY_PARTY_SNAPSHOT;
  /** Sessão em que estou. */
  private currentId: string | null = null;
  /** Abri uma sessão agora e entro nela assim que o servidor a confirmar. */
  private awaitingOwnStart = false;
  /** A sessão que estou criando abre comigo dentro ("Iniciar agora") ou fica só na lista. */
  private ownStartJoins = true;
  /** Sem "Iniciar agora": avisa para devolver a pessoa ao canal de voz de onde ela saiu. */
  private readonly onStayOut?: (partyId: string) => void;
  /** Entrou nesta sessão. O assento de voz ainda é o de antes do servidor puxar. */
  private readonly onEnter?: (partyId: string) => void;
  /** Sai só desta sessão (a seta). Encerrar para todos e expulsão não passam aqui. */
  private readonly onLeave?: (partyId: string) => void;
  private startToken = 0;
  /** Invalida a geração de thumb de uma abertura que já foi substituída. */
  private posterToken = 0;
  /** Reserva para servidor antigo, que não manda a hora no heartbeat. */
  private offsetMs = 0;
  private readonly offsetFilter = new ServerOffsetFilter();
  private pendingHost: PendingHost | null = null;
  private objectUrl: string | null = null;
  private preparing = 0;
  /** Invalida um openStream que ainda não voltou (sair do player ou da sala). */
  private playbackGen = 0;
  /** Parada do motor local em andamento: o próximo início espera, senão ela o cancelaria. */
  private localStopping: Promise<void> = Promise.resolve();
  /** A pessoa que apertou play escolheu um IP local de propósito. Convidados ficam em false. */
  private localOptIn = false;

  constructor(signal: SignalingClient, getMyPeerId: () => string, hooks?: {
    onStayOut?: (partyId: string) => void;
    onEnter?: (partyId: string) => void;
    onLeave?: (partyId: string) => void;
  }) {
    this.signal = signal;
    this.getMyPeerId = getMyPeerId;
    this.onStayOut = hooks?.onStayOut;
    this.onEnter = hooks?.onEnter;
    this.onLeave = hooks?.onLeave;
    this.swarm = new PartySwarm(signal, getMyPeerId);
    this.unsub = signal.onMessage((msg) => this.onSignal(msg));
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): PartySnapshot => this.snapshot;

  /** Fecha as janelas P2P ativas da Watch Party em checkpoints antes de montar o ZIP de diagnóstico. */
  checkpointDiagnosticsForExport(): Promise<void> {
    return this.swarm.checkpointDiagnosticsForExport();
  }

  /** Relógio do servidor agora, em ms. */
  serverNow = (): number => Date.now() + (this.signal.clockOffsetMs ?? this.offsetMs);

  destroy() {
    this.playbackGen += 1;
    this.posterToken += 1;
    this.unsub();
    this.swarm.destroy();
    this.revokeUrl();
    void partyLocalClear();
    this.listeners.clear();
  }

  // ── Ações ──────────────────────────────────────────────

  /** O anfitrião escolheu um arquivo: calcula o manifesto, passa a servir e abre a party. */
  async startFile(file: File, options?: PartyStartOptions): Promise<void> {
    this.localOptIn = false;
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
      await this.openParty(source, options, file);
    } catch (error) {
      this.setMedia({
        ...EMPTY_PARTY_MEDIA,
        status: 'error',
        error: error instanceof Error ? error.message : 'Não consegui ler o arquivo.',
      });
    }
  }

  startUrl(url: string, title?: string, options?: PartyStartOptions): void {
    this.localOptIn = false;
    let parsed: URL;
    try {
      parsed = new URL(url.trim());
    } catch {
      this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'error', error: 'Esse link não parece válido.' });
      return;
    }
    const youtube = youtubePartySource(parsed.toString(), title);
    if (youtube) {
      void this.openParty(youtube, options);
      return;
    }
    if (isYouTubeUrl(parsed.toString())) {
      this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'error', error: 'Cole o link de um vídeo do YouTube. Playlists ainda não são suportadas.' });
      return;
    }
    const vimeo = vimeoPartySource(parsed.toString(), title);
    if (vimeo) {
      void this.openParty(vimeo, options);
      return;
    }
    if (isVimeoUrl(parsed.toString())) {
      this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'error', error: VIMEO_LINK_ERROR });
      return;
    }
    const pasted = vetPlaybackUrl(parsed.toString(), true);
    if (!pasted.ok) {
      this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'error', error: pasted.message });
      return;
    }
    if (!isDirectPlayableMediaUrl(parsed.toString())) {
      this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'error', error: PLAYABLE_LINK_ERROR });
      return;
    }
    const fallback = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() ?? '') || parsed.hostname;
    void this.openParty({
      kind: 'url',
      title: (title?.trim() || fallback).slice(0, 120),
      url: parsed.toString(),
    }, options, parsed.toString());
  }

  /**
   * Fonte vinda de um addon. No desktop cada um baixa o próprio arquivo
   * (servidor local, sem reencode e sem upload). A sala só sincroniza o estado.
   */
  startPlayback(source: PluginSource, title: string, options?: PartyStartOptions): void {
    const fromUrl = source.url ? youtubePartySource(source.url, title) : null;
    const youtubeId = source.ytId && /^[A-Za-z0-9_-]{11}$/.test(source.ytId) ? source.ytId : '';
    const youtube = fromUrl
      ?? (youtubeId
        ? { kind: 'youtube' as const, title: title.trim().slice(0, 120) || 'YouTube', videoId: youtubeId }
        : null);
    if (youtube) {
      this.localOptIn = false;
      void this.openParty(youtube, options);
      return;
    }
    const vimeo = source.url ? vimeoPartySource(source.url, title) : null;
    if (vimeo) {
      this.localOptIn = false;
      void this.openParty(vimeo, options);
      return;
    }
    if (source.url && isVimeoUrl(source.url)) {
      this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'error', error: VIMEO_LINK_ERROR });
      return;
    }
    if (source.url && isYouTubeUrl(source.url)) {
      this.setMedia({
        ...EMPTY_PARTY_MEDIA,
        status: 'error',
        error: 'Este link do YouTube não aponta para um vídeo válido ou é uma playlist não suportada.',
      });
      return;
    }
    if (source.url && isYouTubeUrl(source.url)) {
      this.update({ queueError: 'Este link do YouTube não aponta para um vídeo válido ou é uma playlist não suportada.' });
      return;
    }
    const infoHash = /^[0-9a-f]{40}$/i.test(source.infoHash ?? '') ? source.infoHash!.toLowerCase() : '';
    const subtitles = vttSubtitles(source.subtitles);
    const fileIdx = Number.isInteger(source.fileIdx) && (source.fileIdx ?? 0) >= 0 ? source.fileIdx! : 0;
    const directFile = Boolean(source.url) && isDirectPlayableMediaUrl(source.url);
    const useStream = Boolean(infoHash) || subtitles.length > 0 || isTauriDesktop() || !directFile;
    if (!useStream) {
      this.startUrl(source.url, title, options);
      return;
    }
    let url = '';
    if (source.url) {
      try {
        const parsed = new URL(source.url);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') url = parsed.toString();
      } catch {
        url = '';
      }
    }
    if (url) {
      const preview = planStreamOpen(url, isTauriDesktop(), isConsciousLocalUrl(url));
      if (preview.action === 'error') {
        if (!infoHash) {
          this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'error', error: preview.message });
          return;
        }
        url = '';
      }
    }
    if (!url && !infoHash) {
      this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'error', error: 'Esse link não parece válido.' });
      return;
    }
    this.localOptIn = isConsciousLocalUrl(url);
    const stream: StreamSource = {
      kind: 'stream',
      title: (title.trim() || 'Vídeo').slice(0, 120),
      infoHash,
      fileIdx,
      url,
      subtitles,
      ...(source.originalLang ? { originalLang: source.originalLang } : {}),
    };
    void this.openParty(stream, options, stream.url || undefined);
  }

  /** Adiciona um link à fila da sessão atual (YouTube ou link HTTP(S) de mídia). */
  addQueueUrl(rawUrl: string, title?: string, position: 'next' | 'end' = 'end'): void {
    const party = this.snapshot.party;
    if (!party || !this.snapshot.joined) return;
    let parsed: URL;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      this.update({ queueError: 'Esse link não parece válido.' });
      return;
    }
    const youtube = youtubePartySource(parsed.toString(), title);
    if (youtube) {
      this.update({ queueError: null });
      void this.enqueueYouTube(party.partyId, youtube, position);
      return;
    }
    if (isYouTubeUrl(parsed.toString())) {
      this.update({ queueError: 'Cole o link de um vídeo do YouTube. Playlists ainda não são suportadas.' });
      return;
    }
    const vimeo = vimeoPartySource(parsed.toString(), title);
    if (vimeo) {
      this.update({ queueError: null });
      void this.enqueueVimeo(party.partyId, vimeo, position);
      return;
    }
    if (isVimeoUrl(parsed.toString())) {
      this.update({ queueError: VIMEO_LINK_ERROR });
      return;
    }
    const verdict = vetPlaybackUrl(parsed.toString(), false);
    if (!verdict.ok) {
      this.update({ queueError: verdict.message });
      return;
    }
    if (!isDirectPlayableMediaUrl(parsed.toString())) {
      this.update({ queueError: PLAYABLE_LINK_ERROR });
      return;
    }
    const fallback = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() ?? '') || parsed.hostname;
    this.update({ queueError: null });
    this.signal.send({
      type: 'party-queue-add',
      partyId: party.partyId,
      source: {
        kind: 'stream',
        title: (title?.trim() || fallback).slice(0, 120),
        infoHash: '',
        fileIdx: 0,
        url: parsed.toString(),
        subtitles: [],
      },
      position,
    });
  }

  /** Enfileira uma fonte resolvida por addon, sem abrir outra sessão. */
  addPlaybackToQueue(source: PluginSource, title: string, position: 'next' | 'end' = 'end', art?: PartyQueueArt): void {
    const party = this.snapshot.party;
    if (!party || !this.snapshot.joined) return;
    const fromUrl = source.url ? youtubePartySource(source.url, title) : null;
    const youtubeId = source.ytId && /^[A-Za-z0-9_-]{11}$/.test(source.ytId) ? source.ytId : '';
    if (fromUrl || youtubeId) {
      this.update({ queueError: null });
      void this.enqueueYouTube(party.partyId, fromUrl ?? {
        kind: 'youtube',
        title: title.trim().slice(0, 120) || 'YouTube',
        videoId: youtubeId,
      }, position);
      return;
    }
    const queuedVimeo = source.url ? vimeoPartySource(source.url, title) : null;
    if (queuedVimeo) {
      this.update({ queueError: null });
      void this.enqueueVimeo(party.partyId, queuedVimeo, position);
      return;
    }
    if (source.url && isVimeoUrl(source.url)) {
      this.update({ queueError: VIMEO_LINK_ERROR });
      return;
    }
    const infoHash = /^[0-9a-f]{40}$/i.test(source.infoHash ?? '') ? source.infoHash!.toLowerCase() : '';
    const subtitles = vttSubtitles(source.subtitles);
    let url = '';
    try {
      const parsed = new URL(source.url);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') url = parsed.toString();
    } catch {
      url = '';
    }
    if (!url && !infoHash) {
      this.update({ queueError: 'A fonte do addon precisa ter uma URL HTTP(S) ou um infoHash torrent válido.' });
      return;
    }
    if (url) {
      const verdict = vetPlaybackUrl(url, false);
      if (!verdict.ok) {
        this.update({ queueError: verdict.message });
        return;
      }
    }
    this.update({ queueError: null });
    this.signal.send({
      type: 'party-queue-add',
      partyId: party.partyId,
      source: {
        kind: 'stream',
        title: (title.trim() || 'Vídeo').slice(0, 120),
        infoHash,
        fileIdx: Number.isInteger(source.fileIdx) && (source.fileIdx ?? 0) >= 0 ? source.fileIdx! : 0,
        url,
        subtitles,
        ...(source.originalLang ? { originalLang: source.originalLang } : {}),
      },
      position,
      ...(queueArt(art) ? { art: queueArt(art) } : {}),
    });
  }

  removeQueueItem(itemId: string): void {
    const party = this.snapshot.party;
    if (party) this.signal.send({ type: 'party-queue-remove', partyId: party.partyId, itemId });
  }

  moveQueueItem(itemId: string, toIndex: number): void {
    const party = this.snapshot.party;
    if (party) this.signal.send({ type: 'party-queue-move', partyId: party.partyId, itemId, toIndex });
  }

  clearQueue(): void {
    const party = this.snapshot.party;
    if (party) this.signal.send({ type: 'party-queue-clear', partyId: party.partyId });
  }

  /** Devolve o que esta pessoa acabou de tirar da fila. */
  undoQueueRemoval(): void {
    const party = this.snapshot.party;
    if (party) this.signal.send({ type: 'party-queue-undo', partyId: party.partyId });
  }

  clearQueueError(): void {
    this.update({ queueError: null });
  }

  /** O anfitrião troca a lista de administradores da sessão aberta. */
  setAdmins(admins: PartyAdmin[]): void {
    const party = this.snapshot.party;
    if (!party || party.createdById !== this.getMyPeerId()) return;
    this.signal.send({ type: 'party-admins', partyId: party.partyId, admins });
  }

  /** Anfitrião e administradores ligam ou desligam o que os viewers podem fazer. */
  setAccess(patch: { viewersCanPlay?: boolean; viewersCanQueue?: boolean; queueAutoplay?: boolean }): void {
    const party = this.snapshot.party;
    if (!party || !isPartyStaff(party, this.getMyPeerId())) return;
    this.signal.send({ type: 'party-access', partyId: party.partyId, ...patch });
  }

  /** Com `endedSeq`, só pula se a sala ainda estiver naquele fim: dois avanços juntos não pulam dois vídeos. */
  nextQueue(endedSeq?: number): void {
    const party = this.snapshot.party;
    if (!party) return;
    this.signal.send({ type: 'party-queue-next', partyId: party.partyId, expectedSeq: endedSeq ?? party.seq, position: 0 });
  }

  replacePlayback(source: PluginSource, title: string, overview?: string): void {
    const party = this.snapshot.party;
    if (!party || !this.snapshot.joined) return;
    const stream = pluginStream(source, title);
    if (!stream) {
      this.update({ queueError: 'A fonte do addon precisa ter uma URL HTTP(S) ou um infoHash torrent válido.' });
      return;
    }
    const text = overview?.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 400) || '';
    this.update({ queueError: null });
    this.signal.send({
      type: 'party-replace-source',
      partyId: party.partyId,
      source: stream,
      ...(text ? { overview: text } : {}),
    });
  }

  playQueueItem(itemId: string): void {
    const party = this.snapshot.party;
    if (!party || !canManagePartyQueue(party, this.getMyPeerId())) return;
    this.signal.send({
      type: 'party-queue-play',
      partyId: party.partyId,
      itemId,
      expectedSeq: party.seq,
    });
  }

  queueEnded(expectedSeq: number, position: number): void {
    const party = this.snapshot.party;
    // Já terminou: o mpv parado no fim avisaria de novo a cada sequência nova, sem parar.
    if (!party || party.ended) return;
    this.signal.send({ type: 'party-queue-ended', partyId: party.partyId, expectedSeq, position });
  }

  private async enqueueYouTube(
    partyId: string,
    source: Extract<PartySource, { kind: 'youtube' }>,
    position: 'next' | 'end',
  ): Promise<void> {
    const title = titleNeedsYouTubeLookup(source.title, source.videoId)
      ? await loadYouTubeTitle(source.videoId)
      : source.title;
    if (this.snapshot.party?.partyId !== partyId || !this.snapshot.joined) return;
    this.signal.send({
      type: 'party-queue-add',
      partyId,
      source: { ...source, title },
      position,
    });
  }

  private async enqueueVimeo(
    partyId: string,
    source: Extract<PartySource, { kind: 'vimeo' }>,
    position: 'next' | 'end',
  ): Promise<void> {
    // Sempre consulta: além do título, é daqui que sai a capa do item.
    const meta = await loadVimeoMeta(source.videoId, source.hash);
    if (this.snapshot.party?.partyId !== partyId || !this.snapshot.joined) return;
    this.signal.send({
      type: 'party-queue-add',
      partyId,
      source: titleNeedsVimeoLookup(source.title) ? { ...source, title: meta.title } : source,
      position,
      ...(meta.poster ? { art: { poster: meta.poster } } : {}),
    });
  }

  private async openParty(source: PartySource, options?: PartyStartOptions, preview?: File | string): Promise<void> {
    const token = ++this.posterToken;
    if (this.snapshot.media.status === 'error') this.setMedia(EMPTY_PARTY_MEDIA);
    // Arquivo local: quem cria é a fonte dos pedaços e precisa ficar na sessão.
    this.ownStartJoins = options?.joinNow !== false || source.kind === 'file';
    let titled = source;
    let fetchedPoster = '';
    if (source.kind === 'youtube' && titleNeedsYouTubeLookup(source.title, source.videoId)) {
      titled = { ...source, title: await loadYouTubeTitle(source.videoId) };
      if (token !== this.posterToken) return;
    }
    if (source.kind === 'vimeo' && (titleNeedsVimeoLookup(source.title) || !options?.poster?.trim())) {
      const meta = await loadVimeoMeta(source.videoId, source.hash);
      if (token !== this.posterToken) return;
      if (titleNeedsVimeoLookup(source.title)) titled = { ...source, title: meta.title };
      fetchedPoster = meta.poster;
    }
    const name = typeof options?.name === 'string' ? options.name.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120) : '';
    let poster = options?.poster?.trim() || fetchedPoster || partyPosterForSource(titled);
    let background = options?.background?.trim() || '';
    let logo = options?.logo?.trim() || '';
    let overview = options?.overview?.trim().replace(/[\u0000-\u001f]/g, ' ').slice(0, 400) || '';
    if (!poster && preview) {
      if (this.ownStartJoins && this.snapshot.media.status !== 'preparing') {
        this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'preparing', progress: 0 });
      }
      try {
        poster = (await captureVideoPoster(preview)) ?? '';
      } catch {
        poster = '';
      }
    }
    if (token !== this.posterToken) return;
    if (poster.startsWith('data:') && poster.length > 100_000) poster = '';
    if (!background.startsWith('https://') && !background.startsWith('http://')) background = '';
    if (!logo.startsWith('https://') && !logo.startsWith('http://')) logo = '';
    this.awaitingOwnStart = true;
    this.signal.send({
      type: 'party-start',
      source: titled,
      ...(name ? { name } : {}),
      ...(poster ? { poster } : {}),
      ...(background ? { background } : {}),
      ...(logo ? { logo } : {}),
      ...(overview ? { overview } : {}),
      voiceChannel: options?.voiceChannel !== false,
      audience: options?.audience === 'channel' ? 'channel' : 'room',
      joinNow: this.ownStartJoins,
      viewersCanPlay: options?.viewersCanPlay === true,
      viewersCanQueue: options?.viewersCanQueue === true,
      ...(options?.admins?.length ? { admins: options.admins } : {}),
    });
    this.armStartTimeout();
  }

  /** Sem resposta da sala em 8 s: avisa em vez de ficar parado (ex.: servidor sem a versão nova). */
  private armStartTimeout() {
    const token = ++this.startToken;
    setTimeout(() => {
      if (token !== this.startToken || !this.awaitingOwnStart || this.snapshot.joined) return;
      this.awaitingOwnStart = false;
      this.pendingHost = null;
      this.setMedia({
        ...EMPTY_PARTY_MEDIA,
        status: 'error',
        error: 'A sala não respondeu ao abrir a sessão. O servidor pode estar sem a versão do Watch party; tente de novo em instantes.',
      });
    }, 8000);
  }

  join(partyId?: string): void {
    const party = this.snapshot.parties.find((item) => item.partyId === (partyId ?? this.currentId));
    if (!party) return;
    // O navegador não toca torrent: nem entra na sessão (a tela já mostra o aviso e o download).
    if (partyBlockedHere(party.source, isTauriDesktop())) {
      partyLog('entrar recusado: fonte não toca aqui', { partyId: party.partyId, kind: party.source.kind }, 'warn');
      return;
    }
    if (this.currentId === party.partyId && this.snapshot.joined) return;
    partyLog('entrando na sessão', { partyId: party.partyId, kind: party.source.kind, playing: party.playing, position: party.position });
    if (this.currentId) this.leave();
    this.onEnter?.(party.partyId);
    this.currentId = party.partyId;
    this.signal.send({ type: 'party-join', partyId: party.partyId });
    this.update({ joined: true, party, queueError: null });
    if (party.source.kind === 'youtube' || party.source.kind === 'vimeo') {
      this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'ready', progress: 100, src: null });
      return;
    }
    if (party.source.kind === 'url') {
      this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'ready', progress: 100, src: party.source.url });
      return;
    }
    if (party.source.kind === 'stream') {
      this.openStream(party.source);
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
    const partyId = party?.partyId ?? this.currentId;
    if (partyId) this.onLeave?.(partyId);
    if (partyId) partyLog('saindo da sessão', { partyId });
    if (party) this.signal.send({ type: 'party-leave', partyId: party.partyId });
    this.resetLocal();
  }

  /** Encerra a sessão aberta ou outra da lista. O servidor confere quem pode. */
  end(partyId = this.snapshot.party?.partyId): void {
    if (partyId) this.signal.send({ type: 'party-end', partyId });
  }

  control(playing: boolean, position: number, playbackRate?: number): void {
    const party = this.snapshot.party;
    if (!party) return;
    const me = this.getMyPeerId();
    const steer = canSteerParty(party, me);
    const liveStart = !steer && playing && party.playing !== true && canStartPartyPlayback(party, me);
    if (!steer && !liveStart) {
      partyLog('comando ignorado: sem permissão', { partyId: party.partyId, playing }, 'warn');
      return;
    }
    if (playing && party.playing !== true && !canStartPartyPlayback(party, me)) return;
    // O servidor também recusa: ninguém sai do pause antes de todos carregarem.
    if (playing && party.playing !== true && !partyEveryoneReady(party)) {
      partyLog('play ignorado: alguém ainda carregando', { partyId: party.partyId, pending: party.readyPendingIds?.length ?? 0 });
      return;
    }
    partyLog('comando', { partyId: party.partyId, playing, position: Math.round(position * 10) / 10, playbackRate });
    this.signal.send({ type: 'party-control', partyId: party.partyId, playing, position, playbackRate: playbackRate ?? party.playbackRate ?? 1 });
  }

  /**
   * O player avisou o estado do vídeo local: `true` carregado, `false` carregando,
   * `null` fora do player. Só vale para a sessão em que estou.
   */
  reportReady(partyId: string, ready: boolean | null): void {
    if (!this.snapshot.joined || this.snapshot.party?.partyId !== partyId) return;
    partyLog('vídeo local', { partyId, ready: ready === true ? 'carregado' : ready === false ? 'carregando' : 'fora do player' });
    this.signal.send({ type: 'party-ready', partyId, ready });
  }

  /** Achei o ajuste de uma legenda da fonte atual: a sala inteira passa a usar o mesmo. */
  shareSubtitleTiming(partyId: string, timing: { url: string; offset: number; scale: number }): void {
    const { party } = this.snapshot;
    if (!this.snapshot.joined || party?.partyId !== partyId || party.source.kind !== 'stream' || party.subtitleTiming) return;
    const { infoHash, fileIdx, url } = party.source;
    this.signal.send({ type: 'party-subtitle-timing', partyId, infoHash, fileIdx, url, subtitleUrl: timing.url, offset: timing.offset, scale: timing.scale });
  }

  /** Reabre a fonte da sessão em que estou (depois de um erro ao abrir). */
  retryMedia(): void {
    const party = this.snapshot.party;
    if (!party || !this.snapshot.joined || this.snapshot.media.status !== 'error') return;
    // Arquivo vem do enxame da sala: reabrir é entrar de novo, não daqui.
    if (party.source.kind === 'file') return;
    void this.prepareNextSource(party.source);
  }

  /** Limpa o erro da tela de escolha. */
  dismissError(): void {
    if (this.snapshot.media.status === 'error' && !this.snapshot.joined) this.setMedia(EMPTY_PARTY_MEDIA);
  }

  // ── Servidor ───────────────────────────────────────────

  private onSignal(msg: ServerMessage) {
    if (msg.type === 'error' && msg.code?.startsWith('party')) {
      partyLog('servidor recusou', { code: msg.code, message: msg.message }, 'warn');
    }
    if (msg.type === 'party-kicked') {
      if (this.currentId !== msg.partyId) return;
      this.resetLocal();
      const banned = msg.ban === true || msg.minutes < 0;
      const wait = !banned && msg.minutes > 0 ? ` Você pode voltar em ${kickWaitLabel(msg.minutes)}.` : '';
      const detail = banned ? 'baniu você desta sessão.' : `removeu você da sessão.${wait}`;
      this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'error', error: `${msg.by ?? 'O anfitrião'} ${detail}` });
      return;
    }
    if (msg.type === 'error' && msg.code === 'party-banned') {
      // Entrada recusada: desfaz a entrada otimista e mostra o prazo.
      if (this.snapshot.joined) this.resetLocal();
      this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'error', error: msg.message });
      return;
    }
    if (msg.type === 'error' && msg.code === 'party-queue') {
      this.update({ queueError: msg.message });
      return;
    }
    if (msg.type === 'error' && msg.code === 'party-source') {
      // A abertura falhou: cancela a espera para o aviso genérico de 8 s não cobrir o motivo.
      this.awaitingOwnStart = false;
      this.startToken += 1;
      this.pendingHost = null;
      this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'error', error: msg.message });
      return;
    }
    if (msg.type !== 'parties-state') return;
    this.offsetMs = this.offsetFilter.add(msg.serverNow, Date.now(), this.signal.latencyMs);
    this.onParties(msg.parties);
  }

  private onParties(parties: PartyState[]) {
    const me = this.getMyPeerId();
    const knownIds = new Set(this.snapshot.parties.map((item) => item.partyId));
    const current = this.currentId ? parties.find((item) => item.partyId === this.currentId) ?? null : null;
    if (this.currentId && !current) {
      // a sessão em que eu estava foi encerrada
      partyLog('sessão encerrada pelo servidor', { partyId: this.currentId });
      this.resetLocal();
      this.update({ parties, party: null });
      return;
    }
    const previousParty = this.snapshot.party;
    this.update({ parties, party: current });

    const sourceChanged = Boolean(
      current
      && previousParty
      && sourceIdentity(previousParty.source) !== sourceIdentity(current.source),
    );
    // Só as legendas mudaram (alguém achou mais pelo hash): o menu cresce, o vídeo segue.
    if (
      current?.source.kind === 'stream'
      && previousParty?.source.kind === 'stream'
      && !sourceChanged
      && this.snapshot.joined
      && JSON.stringify(previousParty.source.subtitles) !== JSON.stringify(current.source.subtitles)
    ) {
      this.mergeMediaSubtitles(current.source.subtitles ?? []);
    }
    const queueItemChanged = Boolean(
      current?.currentQueueItemId
      && current.currentQueueItemId !== previousParty?.currentQueueItemId,
    );
    if (current && this.snapshot.joined && previousParty && (sourceChanged || queueItemChanged)) {
      partyLog('fonte da sessão trocou', { partyId: current.partyId, kind: current.source.kind });
      void this.prepareNextSource(current.source);
    }

    if (this.awaitingOwnStart && !this.snapshot.joined) {
      const mine = parties.find((item) => item.byId === me && !knownIds.has(item.partyId));
      const host = this.pendingHost;
      if (mine && host && mine.source.kind === 'file' && mine.source.manifestHash === host.source.manifestHash) {
        this.awaitingOwnStart = false;
        this.currentId = mine.partyId;
        this.update({ party: mine });
        this.attachHost(mine, host);
        return;
      }
      if (mine && (mine.source.kind === 'url' || mine.source.kind === 'stream' || mine.source.kind === 'youtube' || mine.source.kind === 'vimeo')) {
        this.awaitingOwnStart = false;
        if (!this.ownStartJoins) {
          // Sem "Iniciar agora": a sessão fica na lista. Se o servidor ainda me colocou dentro, saio.
          // O canal de voz novo também não me leva: quem chama devolve ao canal anterior.
          this.onStayOut?.(mine.partyId);
          if (mine.participants.includes(me)) this.signal.send({ type: 'party-leave', partyId: mine.partyId });
          this.setMedia(EMPTY_PARTY_MEDIA);
          return;
        }
        this.join(mine.partyId);
        return;
      }
    }
    if (current && this.snapshot.joined && current.source.kind === 'file') this.swarm.setParticipants(current.participants);
  }

  /** Prepara a próxima fonte quando o servidor avança a fila. */
  private async prepareNextSource(source: PartySource) {
    const generation = ++this.playbackGen;
    this.localOptIn = false;
    this.swarm.stop();
    this.revokeUrl();
    this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'downloading' });
    // O motor local (torrent/gateway) fecha antes da próxima fonte. Se o fechamento falhar, a
    // próxima segue mesmo assim: antes a sessão ficava presa em "baixando" (até no YouTube).
    this.localStopping = partyLocalStop().catch(() => undefined);
    await this.localStopping;
    if (generation !== this.playbackGen) return;
    if (source.kind === 'youtube' || source.kind === 'vimeo') {
      this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'ready', progress: 100, src: null });
      return;
    }
    if (source.kind === 'url') {
      this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'ready', progress: 100, src: source.url });
      return;
    }
    if (source.kind === 'stream') {
      this.openStream(source);
      return;
    }
    this.setMedia({
      ...EMPTY_PARTY_MEDIA,
      status: 'error',
      error: 'Arquivos locais ainda não podem ser enfileirados. Use um link ou uma fonte de addon.',
    });
  }

  /** Cada desktop abre o próprio servidor local. A web toca o link direto, se houver. */
  private openStream(source: StreamSource) {
    const gen = ++this.playbackGen;
    const allowLocal = this.localOptIn;
    this.localOptIn = false;
    const torrentOnly = !source.url && /^[0-9a-f]{40}$/i.test(source.infoHash ?? '');
    if (torrentOnly) {
      if (!isTauriDesktop()) {
        this.setMedia({
          ...EMPTY_PARTY_MEDIA,
          status: 'error',
          error: 'Esta fonte torrent precisa do aplicativo Telinha instalado. Abra o título no app desktop para reproduzir.',
        });
        return;
      }
      this.openLocal(gen, source, 'torrent', {
        infoHash: source.infoHash,
        fileIdx: source.fileIdx,
        subtitles: source.subtitles,
      });
      return;
    }
    if (!source.url) {
      this.setMedia({
        ...EMPTY_PARTY_MEDIA,
        status: 'error',
        error: 'A fonte não trouxe um link HTTP(S), um torrent válido ou um ID de vídeo do YouTube.',
      });
      return;
    }
    const plan = planStreamOpen(source.url, isTauriDesktop(), allowLocal);
    if (plan.action === 'error') {
      this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'error', error: plan.message });
      return;
    }
    if (plan.action === 'direct') {
      this.setMedia({
        ...EMPTY_PARTY_MEDIA,
        status: 'ready',
        progress: 100,
        src: plan.src,
        subtitles: source.subtitles,
      });
      return;
    }
    this.openLocal(gen, source, 'http', {
      url: source.url,
      infoHash: source.infoHash,
      fileIdx: source.fileIdx,
      subtitles: source.subtitles,
      allowLocal: plan.allowLocal,
    });
  }

  /**
   * Abre no servidor local deste app. Falha passageira não encerra: o estado vira `error` com
   * `recovering` (a sala deixa de esperar por este cliente) e a próxima tentativa roda sozinha.
   */
  private openLocal(gen: number, source: StreamSource, kind: 'torrent' | 'http', request: PartyLocalStartRequest) {
    this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'downloading' });
    openTimeline.start(kind);
    void openWithRecovery({
      start: () => this.afterLocalStop(gen, () => partyLocalStart(request)),
      stillWanted: () => gen === this.playbackGen,
      onFailure: (message, recovering) => {
        if (partyLocalSuperseded(message)) return;
        this.setMedia({ ...EMPTY_PARTY_MEDIA, status: 'error', error: message, recovering });
      },
    }).then((started) => {
      if (!started) return;
      if (gen !== this.playbackGen) {
        // Só esta sessão obsoleta: a parada geral cancelaria o início mais novo.
        void partyLocalStop(started.playbackUrl);
        return;
      }
      openTimeline.mark('motorLocal', { motor: started.timings });
      this.setMedia({
        ...EMPTY_PARTY_MEDIA,
        status: 'ready',
        progress: 100,
        src: started.playbackUrl,
        subtitles: source.subtitles,
        mimeType: started.mimeType,
      });
      void this.addHashedSubtitles(gen, source, started.playbackUrl);
    });
  }

  /**
   * Como o Nuvio: com o vídeo aberto no motor local, calcula o hash do arquivo e
   * pede legendas de novo aos addons. Só quem tem a ficha do título (quem escolheu
   * ou enfileirou) busca; o servidor repassa para a sessão inteira.
   */
  private async addHashedSubtitles(gen: number, source: StreamSource, playbackUrl: string) {
    const partyId = this.currentId;
    const context = partyId ? partyCatalog(partyId) : null;
    const stremio = context?.item.stremio;
    if (!partyId || !stremio || !/^http:\/\/127\.0\.0\.1:/.test(playbackUrl)) return;
    // O hash lê o fim do arquivo: no torrent isso puxa o último pedaço junto com o começo.
    // Espera o vídeo estar tocando (ou 30 s) para não disputar a abertura.
    if (!(await this.waitPlaybackOrTimeout(gen))) return;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 120_000);
      const hash = await fetchOpenSubtitlesHash(playbackUrl, undefined, controller.signal).finally(() => clearTimeout(timer));
      if (!hash || gen !== this.playbackGen) return;
      const installed = loadInstalledPlugins();
      const id = context.episodeId || stremio.id;
      const catalogAddon = installed.find((entry): entry is Extract<typeof entry, { kind: 'stremio' }> =>
        entry.kind === 'stremio' && entry.manifest.id === context.plugin.id);
      const lookupIds = catalogAddon && !/^tt\d+/.test(id)
        ? await resolveStremioLookupIds(catalogAddon, stremio.type, id)
        : [id];
      const found = await fetchHashedSubtitles({ type: stremio.type, id, lookupIds }, hash, installed);
      if (gen !== this.playbackGen || this.currentId !== partyId) return;
      // Novas, ou já na lista mas agora confirmadas pelo hash ("combina com o arquivo").
      const known = new Map((this.snapshot.media.subtitles ?? []).map((item) => [item.url, item]));
      const fresh = vttSubtitles(found).filter((item) => !known.get(item.url)?.matched);
      if (!fresh.length) return;
      this.mergeMediaSubtitles(fresh);
      this.signal.send({
        type: 'party-source-subtitles',
        partyId,
        infoHash: source.infoHash,
        fileIdx: source.fileIdx,
        url: source.url,
        subtitles: fresh,
      });
    } catch {
      // Sem hash (arquivo pequeno, motor parado) a lista do addon continua como estava.
    }
  }

  /** Resolve `true` com o vídeo tocando há 5 s, ou depois de 30 s; `false` se outro vídeo abriu. */
  private waitPlaybackOrTimeout(gen: number, timeoutMs = 30_000, playingMs = 5_000): Promise<boolean> {
    const started = Date.now();
    let playingSince: number | null = null;
    return new Promise((resolve) => {
      const check = () => {
        if (gen !== this.playbackGen) return resolve(false);
        const now = Date.now();
        if (this.snapshot.party?.playing === true) playingSince ??= now;
        else playingSince = null;
        if ((playingSince !== null && now - playingSince >= playingMs) || now - started >= timeoutMs) return resolve(true);
        setTimeout(check, 1_000);
      };
      check();
    });
  }

  /** Junta legendas ao vídeo que já está tocando, sem reabrir. */
  private mergeMediaSubtitles(extra: PartySubtitle[]) {
    const media = this.snapshot.media;
    if (media.status !== 'ready') return;
    const merged = [...(media.subtitles ?? [])];
    let changed = false;
    for (const item of extra) {
      const at = merged.findIndex((entry) => entry.url === item.url);
      if (at === -1) {
        merged.push(item);
        changed = true;
      } else if (item.matched && !merged[at].matched) {
        merged[at] = { ...merged[at], matched: true };
        changed = true;
      }
    }
    if (!changed) return;
    this.setMedia({ ...media, subtitles: presentSubtitles(merged) });
  }

  /** Começa o motor local só depois da parada anterior, e só se este pedido ainda vale. */
  private async afterLocalStop<T>(gen: number, start: () => Promise<T>): Promise<T> {
    await this.localStopping.catch(() => undefined);
    if (gen !== this.playbackGen) throw new Error('party-local-superseded');
    return start();
  }

  private attachHost(party: PartyState, host: PendingHost) {
    this.onEnter?.(party.partyId);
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
    this.playbackGen += 1;
    this.pendingHost = null;
    this.currentId = null;
    this.awaitingOwnStart = false;
    this.swarm.stop();
    this.revokeUrl();
    this.localStopping = partyLocalStop().catch(() => undefined);
    this.update({ joined: false, party: null, media: EMPTY_PARTY_MEDIA, queueError: null });
  }

  private revokeUrl() {
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
  }

  private setMedia(media: PartyMedia) {
    const previous = this.snapshot.media;
    if (media.status !== previous.status || (media.status === 'error' && media.error !== previous.error)) {
      partyLog(`mídia: ${media.status}`, {
        partyId: this.currentId,
        ...(media.error ? { error: media.error } : {}),
        // Só o tipo/host: link de addon pode carregar token na URL.
        ...(media.src ? { src: mediaSrcLabel(media.src) } : {}),
      }, media.status === 'error' ? 'error' : 'info');
    }
    this.update({ media });
  }

  private update(patch: Partial<PartySnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }
}

/** Só URL http(s): o servidor recusa imagem embutida na fila. */
function queueArt(art: PartyQueueArt | undefined): PartyQueueArt | undefined {
  if (!art) return undefined;
  const out: PartyQueueArt = {};
  for (const key of ['poster', 'background', 'logo'] as const) {
    const value = art[key]?.trim();
    if (value && /^https?:\/\//i.test(value)) out[key] = value.slice(0, 2048);
  }
  const overview = art.overview?.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 400);
  if (overview) out.overview = overview;
  return Object.keys(out).length ? out : undefined;
}

/** A fonte sem a lista de legendas: legenda nova não é vídeo novo. */
function sourceIdentity(source: PartySource): string {
  if (source.kind !== 'stream') return JSON.stringify(source);
  const { subtitles: _subtitles, ...rest } = source;
  return JSON.stringify(rest);
}

function vttSubtitles(list: PluginSource['subtitles']): PartySubtitle[] {
  const out: PartySubtitle[] = [];
  for (const item of list ?? []) {
    let url = '';
    try {
      const parsed = new URL(item.url);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
        url = parsed.toString();
      }
    } catch {
      url = '';
    }
    if (!url) continue;
    const lang = (item.lang || 'und').slice(0, 16);
    const origin = item.origin?.trim().slice(0, 40);
    out.push({ lang, label: (item.label || lang).slice(0, 40), url, ...(origin ? { origin } : {}), ...(item.matched ? { matched: true as const } : {}) });
    if (out.length >= 200) break;
  }
  return presentSubtitles(out);
}

function pluginStream(source: PluginSource, title: string): StreamSource | Extract<PartySource, { kind: 'youtube' | 'vimeo' }> | null {
  const fromUrl = source.url ? youtubePartySource(source.url, title) : null;
  if (fromUrl) return fromUrl;
  const youtubeId = source.ytId && /^[A-Za-z0-9_-]{11}$/.test(source.ytId) ? source.ytId : '';
  if (youtubeId) {
    return { kind: 'youtube', title: title.trim().slice(0, 120) || 'YouTube', videoId: youtubeId };
  }
  const vimeo = source.url ? vimeoPartySource(source.url, title) : null;
  if (vimeo) return vimeo;
  const infoHash = /^[0-9a-f]{40}$/i.test(source.infoHash ?? '') ? source.infoHash!.toLowerCase() : '';
  let url = '';
  try {
    const parsed = new URL(source.url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') url = parsed.toString();
  } catch {
    url = '';
  }
  if (url && !vetPlaybackUrl(url, false).ok) return null;
  if (!url && !infoHash) return null;
  return {
    kind: 'stream',
    title: (title.trim() || 'Vídeo').slice(0, 120),
    infoHash,
    fileIdx: Number.isInteger(source.fileIdx) && (source.fileIdx ?? 0) >= 0 ? source.fileIdx! : 0,
    url,
    subtitles: vttSubtitles(source.subtitles),
    ...(source.originalLang ? { originalLang: source.originalLang } : {}),
  };
}

/** Rótulo do src para o log, sem caminho nem query. */
function mediaSrcLabel(src: string): string {
  if (src.startsWith('blob:')) return 'arquivo da sala';
  try {
    const url = new URL(src);
    return url.hostname === '127.0.0.1' ? 'gateway local' : url.hostname;
  } catch {
    return 'desconhecido';
  }
}
