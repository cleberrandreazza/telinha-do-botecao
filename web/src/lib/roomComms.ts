import type { SignalingClient } from './signaling';
import type { ServerMessage } from './types';
import { startGlobalPtt } from './globalPtt';
import { isTauriDesktop } from './utils';
import { selectedPairRttMs } from './peerRtt';
import { autoGateThreshold, levelFromRms, nextNoiseFloor, thresholdToLevel } from './micLevel';
import { ensureIceServers, peerRtcConfiguration } from './icePolicy';
import { isCurrentOfferEpoch, isCurrentOfferOperation, nextOfferEpoch, shouldIgnoreOverlappingOffer, senderForKind } from './roomCommsOffer';
import {
  attenuationStrengthToFactor,
  loadVoiceSettings,
  mediaConstraintsForProfile,
  videoConstraintsForDevice,
  applyCamAdjust,
  camSendPolicy,
  mouseButtonToPttCode,
  type VoiceSettings,
  voicePercentToGain,
} from './voiceSettings';

export interface RemoteCommsState {
  micMuted: boolean;
  camOn: boolean;
  speaking: boolean;
}

export interface RoomCommsSnapshot {
  micMuted: boolean;
  /** Áudio da sala desligado por este usuário. */
  deafened: boolean;
  camOn: boolean;
  speaking: boolean;
  pttEnabled: boolean;
  pttActive: boolean;
  localCamStream: MediaStream | null;
  remoteCamStreams: Record<string, MediaStream>;
  remoteCommsState: Record<string, RemoteCommsState>;
  peerVoiceVolumes: Record<string, number>;
  attenuationFactor: number;
  /** RTT (ms) até cada pessoa conectada, por id. Só o número: nunca endereço de rede. */
  peerRtt: Record<string, number>;
  /** Último erro de microfone/câmera (permissão negada, dispositivo ausente), para a UI avisar. */
  lastError?: string | null;
}

/** Cadência da medição de RTT por conexão. */
const RTT_INTERVAL_MS = 3000;

const DEFAULT_PEER_VOICE_PERCENT = 100;

function clampPeerVoicePercent(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_PEER_VOICE_PERCENT;
  return Math.min(200, Math.max(0, Math.round(value)));
}

const VAD_INTERVAL_MS = 48;
const VAD_SPEAKING_THRESHOLD = 0.018;
/** Tempo que o gate de sensibilidade fica aberto depois que o som cai abaixo do limite (ms). */
const GATE_HOLD_MS = 300;

type PeerRtc = {
  pc: RTCPeerConnection;
  audioSender: RTCRtpSender | null;
  videoSender: RTCRtpSender | null;
  remoteAudio: HTMLAudioElement | null;
  remoteAudioGain: GainNode | null;
  remotePlaybackCtx: AudioContext | null;
  remoteSource: MediaStreamAudioSourceNode | null;
  /** Referência viva evita mudo em `MediaStreamAudioSourceNode` no Chromium. */
  remoteSourceStream: MediaStream | null;
  /**
   * `<audio>` mudo tocando o áudio remoto original. Sem um elemento de mídia consumindo a
   * track, o Chromium (e o WebView2) não decodifica o áudio do WebRTC e o Web Audio recebe
   * silêncio. O som que se ouve continua saindo pelo `remoteAudio` (com o volume por pessoa).
   */
  remoteSourceSink: HTMLAudioElement | null;
  remoteVideoStream: MediaStream | null;
};

function isTextInputTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

function describeMediaError(err: unknown, what: string): string {
  const name = (err as DOMException | undefined)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return `Sem permissão para usar o ${what}. Libere o acesso nas configurações do sistema ou do navegador.`;
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return `Nenhum ${what} encontrado.`;
  if (name === 'NotReadableError') return `O ${what} está em uso por outro programa.`;
  return `Não foi possível abrir o ${what}.`;
}

function emptyRemoteState(): Record<string, RemoteCommsState> {
  return {};
}

export class RoomCommsManager {
  private readonly signal: SignalingClient;
  private myPeerId = '';
  private readonly roomPeerIds = new Set<string>();
  private readonly pcs = new Map<string, PeerRtc>();
  private readonly commsIceEarly = new Map<string, RTCIceCandidateInit[]>();
  private rtcIce: RTCConfiguration | null = null;

  private settings: VoiceSettings = loadVoiceSettings();
  private appAudioMuted = false;

  private micMuted = true;
  private camOn = false;
  private camOpening = false;
  private speaking = false;
  private pttEnabled = false;
  private pttActive = false;

  private rawMicStream: MediaStream | null = null;
  private localCamStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micGain: GainNode | null = null;
  private micHighpass: BiquadFilterNode | null = null;
  private micDestination: MediaStreamAudioDestinationNode | null = null;
  /** Gate de sensibilidade: ganho 0 abaixo do limite, 1 acima (só sem PTT). */
  private micGate: GainNode | null = null;
  private gateOpen = true;
  private gateHoldUntil = 0;
  private noiseFloor: number | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private processedMicTrack: MediaStreamTrack | null = null;

  private readonly remoteCamStreams = new Map<string, MediaStream>();
  private readonly remoteCommsState = new Map<string, RemoteCommsState>();
  private readonly peerVoiceVolumes = new Map<string, number>();
  /** Null ouve todo mundo. Lista vazia não ouve ninguém (fora de um canal). */
  private audiblePeerIds: ReadonlySet<string> | null = null;

  private readonly peerRtt = new Map<string, number>();
  private rttTimer: ReturnType<typeof setInterval> | null = null;

  private vadTimer: ReturnType<typeof setInterval> | null = null;
  private pttReleaseTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly listeners = new Set<() => void>();
  private destroyed = false;
  private lastError: string | null = null;
  /** Pares com conexão em criação (evita duas PCs para o mesmo par). */
  private readonly connecting = new Set<string>();
  /** Última offer aceita por par: uma offer antiga não mexe na conexão da nova. */
  private readonly offerEpochs = new Map<string, number>();
  private micPipelineLoading: Promise<void> | null = null;
  private readonly disconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private stopGlobalPtt: () => void = () => {};
  private boundKeyDown = (event: KeyboardEvent) => this.onPttKeyDown(event);
  private boundKeyUp = (event: KeyboardEvent) => this.onPttKeyUp(event);
  private boundMouseDown = (event: MouseEvent) => this.onPttMouseDown(event);
  private boundMouseUp = (event: MouseEvent) => this.onPttMouseUp(event);

  constructor(signal: SignalingClient) {
    this.signal = signal;
    this.pttEnabled = this.settings.pttEnabled;
    this.refreshPttListeners();
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  getSnapshot(): RoomCommsSnapshot {
    const remoteCam: Record<string, MediaStream> = {};
    for (const [id, stream] of this.remoteCamStreams) remoteCam[id] = stream;
    const remoteState: Record<string, RemoteCommsState> = {};
    for (const [id, st] of this.remoteCommsState) remoteState[id] = { ...st };
    const voiceVolumes: Record<string, number> = {};
    for (const [id, pct] of this.peerVoiceVolumes) voiceVolumes[id] = pct;
    return {
      micMuted: this.micMuted,
      deafened: this.appAudioMuted,
      camOn: this.camOn,
      speaking: this.speaking,
      pttEnabled: this.pttEnabled,
      pttActive: this.pttActive,
      localCamStream: this.localCamStream,
      remoteCamStreams: remoteCam,
      remoteCommsState: remoteState,
      peerVoiceVolumes: voiceVolumes,
      attenuationFactor: this.computeAttenuationFactor(),
      peerRtt: Object.fromEntries(this.peerRtt),
      lastError: this.lastError,
    };
  }

  setAudiblePeers(ids: readonly string[] | null) {
    const next = ids ? new Set(ids) : null;
    const current = this.audiblePeerIds;
    const unchanged =
      next === null
        ? current === null
        : current !== null && current.size === next.size && [...next].every((id) => current.has(id));
    if (unchanged) return;
    this.audiblePeerIds = next;
    this.applyRemoteOutputGains();
    this.refreshRemoteVideos();
    void this.syncMicTrackToPeers().catch(() => undefined);
    void this.syncVideoTrackToPeers().catch(() => undefined);
  }

  private peerCanHearMe(peerId: string) {
    return !this.audiblePeerIds || this.audiblePeerIds.has(peerId);
  }

  setPeerVoiceVolume(peerId: string, percent: number) {
    if (!peerId) return;
    const next = clampPeerVoicePercent(percent);
    this.peerVoiceVolumes.set(peerId, next);
    const entry = this.pcs.get(peerId);
    if (entry) this.applyPeerVoiceGain(peerId, entry);
    this.emit();
  }

  setMyPeerId(id: string) {
    this.myPeerId = id;
  }

  setAppAudioMuted(muted: boolean) {
    if (this.appAudioMuted === muted) return;
    this.appAudioMuted = muted;
    this.applyRemoteOutputGains();
    this.publishCommsState();
    this.emit();
  }

  reloadSettings() {
    const prev = this.settings;
    this.settings = loadVoiceSettings();
    this.pttEnabled = this.settings.pttEnabled;
    this.refreshPttListeners();

    if (
      prev.inputDeviceId !== this.settings.inputDeviceId
      || prev.inputProfile !== this.settings.inputProfile
    ) {
      if (this.rawMicStream) this.stopMicPipeline();
    }

    if (this.camOn && this.camCaptureKey(prev) !== this.camCaptureKey()) {
      void this.restartCam();
    } else if (this.camOn && JSON.stringify(prev.camAdjust) !== JSON.stringify(this.settings.camAdjust)) {
      void applyCamAdjust(this.localCamStream?.getVideoTracks()[0], this.settings.camAdjust);
    }
    if (prev.outputDeviceId !== this.settings.outputDeviceId) {
      for (const entry of this.pcs.values()) void this.applySink(entry);
    }
    if (prev.outputVolume !== this.settings.outputVolume) {
      for (const [peerId, entry] of this.pcs) this.applyPeerVoiceGain(peerId, entry);
    }

    if (!prev.pttEnabled && this.pttEnabled) {
      this.pttActive = false;
      this.micMuted = !this.settings.pttKeepMicIconOpen;
    } else if (this.pttEnabled) {
      this.pttActive = false;
    }

    this.applyMicGain();
    this.updateMicHighpass();
    void this.applyMicRouting();
    if (this.pttEnabled) this.publishCommsState();
    this.applyRemoteOutputGains();
    this.emit();
  }

  toggleMic() {
    this.micMuted = !this.micMuted;
    if (this.micMuted) this.pttActive = false;
    void this.applyMicRouting();
    this.publishCommsState();
    this.emit();
  }

  toggleCam() {
    void this.setCamOn(!this.camOn);
  }

  /** Desliga na hora ao sair do canal. Ligar continua no botão da dock. */
  setCamEnabled(on: boolean) {
    void this.setCamOn(on);
  }

  togglePttMode() {
    this.pttEnabled = !this.pttEnabled;
    this.settings = { ...this.settings, pttEnabled: this.pttEnabled };
    if (this.pttEnabled) {
      this.pttActive = false;
      this.micMuted = !this.settings.pttKeepMicIconOpen;
    }
    this.refreshPttListeners();
    void this.applyMicRouting();
    this.publishCommsState();
    this.emit();
  }

  async onRoomJoined(peerIds: string[]) {
    this.roomPeerIds.clear();
    for (const id of peerIds) {
      if (id && id !== this.myPeerId) this.roomPeerIds.add(id);
    }
    await this.syncMesh();
  }

  onPeerJoined(peerId: string) {
    if (!peerId || peerId === this.myPeerId) return;
    this.roomPeerIds.add(peerId);
    void this.connectPeer(peerId).catch(() => undefined);
  }

  onPeerLeft(peerId: string) {
    this.roomPeerIds.delete(peerId);
    // Invalida qualquer acceptOffer pendente deste par. A epoch continua
    // guardada para que, se ele voltar, a próxima offer seja sempre maior.
    const leavingEpoch = this.offerEpochs.get(peerId);
    if (leavingEpoch !== undefined) this.offerEpochs.set(peerId, nextOfferEpoch(leavingEpoch));
    this.remoteCamStreams.delete(peerId);
    this.remoteCommsState.delete(peerId);
    this.peerVoiceVolumes.delete(peerId);
    this.closePeer(peerId);
    this.emit();
  }

  onPeerCommsState(msg: Extract<ServerMessage, { type: 'peer-comms-state' }>) {
    this.applyRemoteState(msg.peerId, {
      micMuted: msg.micMuted,
      camOn: msg.camOn,
      speaking: msg.speaking,
    });
    this.emit();
  }

  /**
   * Estado que o servidor já conhece de quem estava na sala antes de nós
   * (`room-joined` / `peer-joined`). Sem isso, a câmera já ligada não aparece.
   */
  seedPeerStates(peers: { id: string; micMuted?: boolean; camOn?: boolean; speaking?: boolean }[]) {
    let changed = false;
    for (const peer of peers) {
      if (!peer.id || peer.id === this.myPeerId) continue;
      this.applyRemoteState(peer.id, {
        micMuted: peer.micMuted !== false,
        camOn: peer.camOn === true,
        speaking: peer.speaking === true,
      });
      changed = true;
    }
    if (changed) this.emit();
  }

  private applyRemoteState(peerId: string, state: RemoteCommsState) {
    this.remoteCommsState.set(peerId, state);
    if (!state.camOn) {
      this.remoteCamStreams.delete(peerId);
    } else {
      const entry = this.pcs.get(peerId);
      const track = entry?.pc.getReceivers().find((receiver) => receiver.track?.kind === 'video')?.track;
      if (entry && track) this.publishRemoteVideo(peerId, entry, track);
      else if (entry?.remoteVideoStream) this.remoteCamStreams.set(peerId, entry.remoteVideoStream);
    }
  }

  async acceptOffer(fromId: string, sdp: RTCSessionDescriptionInit) {
    if (!fromId || fromId === this.myPeerId || this.destroyed) return;

    // Este lado é o iniciador determinístico do par: uma offer sobreposta
    // (retry da sinalização, eco) não pode derrubar a conexão que ele mantém.
    const existing = this.pcs.get(fromId);
    if (shouldIgnoreOverlappingOffer({
      isInitiator: this.shouldInitiate(fromId),
      hasConnection: existing !== undefined,
      connecting: this.connecting.has(fromId),
      connectionState: existing?.pc.connectionState ?? null,
    })) return;

    // A última offer manda: cada uma recebe uma epoch e o trabalho assíncrono
    // de uma offer antiga para assim que deixa de ser a atual, sem responder
    // nem tocar na conexão criada pela mais nova.
    const epoch = nextOfferEpoch(this.offerEpochs.get(fromId));
    this.offerEpochs.set(fromId, epoch);
    const isCurrent = (entry: PeerRtc | null = null) =>
      isCurrentOfferOperation({
        destroyed: this.destroyed,
        peerInRoom: this.roomPeerIds.has(fromId),
        epochCurrent: isCurrentOfferEpoch(this.offerEpochs.get(fromId), epoch),
        ownsConnection: entry === null || this.pcs.get(fromId) === entry,
      });

    let entry: PeerRtc | null = null;
    try {
      const ice = await this.iceConfig();
      if (!isCurrent()) return;
      this.closePeer(fromId);
      const pc = new RTCPeerConnection(ice);
      entry = this.bindPc(fromId, pc);
      this.pcs.set(fromId, entry);
      await pc.setRemoteDescription(new RTCSessionDescription(sdp));
      if (!isCurrent(entry)) return;
      // Transceivers criados por uma offer remota nascem `recvonly`: sem isto o
      // lado que responde nunca enviaria microfone nem câmera.
      for (const transceiver of pc.getTransceivers()) {
        try {
          transceiver.direction = 'sendrecv';
        } catch { /* transceiver parado */ }
      }
      await this.attachLocalTracks(fromId);
      if (!isCurrent(entry)) return;
      await this.flushIce(fromId);
      if (!isCurrent(entry)) return;
      const answer = await pc.createAnswer();
      if (!isCurrent(entry)) return;
      await pc.setLocalDescription(answer);
      if (!isCurrent(entry)) return;
      if (pc.localDescription) {
        this.signal.send({ type: 'answer', to: fromId, sdp: pc.localDescription, purpose: 'room-comms' });
      }
    } catch {
      // Offer inválida, conexão fechada por uma offer mais nova ou par que saiu:
      // descarta só esta tentativa, sem promise rejeitada e sem derrubar a atual.
      if (entry && this.pcs.get(fromId) === entry) this.closePeer(fromId);
    }
  }

  async acceptAnswer(fromId: string, sdp: RTCSessionDescriptionInit) {
    const entry = this.pcs.get(fromId);
    if (!entry) return;
    try {
      await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
      // A answer pode ser de uma offer que já foi substituída: não mistura os
      // candidatos antigos na conexão nova.
      if (this.pcs.get(fromId) !== entry) return;
      await this.flushIce(fromId);
    } catch {
      // Answer atrasada ou de uma conexão fechada: sem promise rejeitada.
    }
  }

  async addIce(fromId: string, candidate: RTCIceCandidateInit) {
    const entry = this.pcs.get(fromId);
    if (!entry?.pc.remoteDescription) {
      const list = this.commsIceEarly.get(fromId) ?? [];
      list.push(candidate);
      this.commsIceEarly.set(fromId, list);
      return;
    }
    try {
      await entry.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {
      // estado já mudou
    }
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stopVad();
    this.stopRttSampling();
    this.detachPttListeners();
    for (const timer of this.disconnectTimers.values()) clearTimeout(timer);
    this.disconnectTimers.clear();
    for (const id of [...this.pcs.keys()]) this.closePeer(id);
    this.offerEpochs.clear();
    this.roomPeerIds.clear();
    this.stopLocalCam();
    this.stopMicPipeline();
    this.remoteCamStreams.clear();
    this.remoteCommsState.clear();
    this.listeners.clear();
  }

  private emit() {
    for (const cb of this.listeners) cb();
  }

  private computeAttenuationFactor(): number {
    const duck = attenuationStrengthToFactor(this.settings.attenuationStrength);
    if (duck >= 1) return 1;
    const me = this.settings.attenuateWhenISpeak && this.speaking;
    const others = this.settings.attenuateWhenOthersSpeak
      && [...this.remoteCommsState.values()].some((s) => s.speaking);
    if (!me && !others) return 1;
    return duck;
  }

  private publishCommsState() {
    if (!this.signal.connected) return;
    this.signal.send({
      type: 'comms-state',
      micMuted: this.micMuted,
      deafened: this.appAudioMuted,
      camOn: this.camOn,
      speaking: this.speaking,
    });
  }

  private async iceConfig(): Promise<RTCConfiguration> {
    if (this.rtcIce) return this.rtcIce;
    const servers = await ensureIceServers();
    const ice = peerRtcConfiguration(servers);
    this.rtcIce = ice;
    return ice;
  }

  private async syncMesh() {
    const tasks: Promise<void>[] = [];
    for (const peerId of this.roomPeerIds) {
      tasks.push(this.connectPeer(peerId));
    }
    // Uma conexão que falhou não pode rejeitar a entrada na sala inteira.
    await Promise.allSettled(tasks);
  }

  private shouldInitiate(peerId: string): boolean {
    if (!this.myPeerId) return false;
    return this.myPeerId.localeCompare(peerId) < 0;
  }

  private async connectPeer(peerId: string) {
    if (this.destroyed || !peerId || peerId === this.myPeerId) return;
    if (this.pcs.has(peerId) || this.connecting.has(peerId)) return;
    if (!this.shouldInitiate(peerId)) return;

    this.connecting.add(peerId);
    let entry: PeerRtc | null = null;
    try {
      const ice = await this.iceConfig();
      if (this.destroyed || !this.roomPeerIds.has(peerId) || this.pcs.has(peerId)) return;
      const pc = new RTCPeerConnection(ice);
      entry = this.bindPc(peerId, pc);
      this.pcs.set(peerId, entry);
      pc.addTransceiver('audio', { direction: 'sendrecv' });
      pc.addTransceiver('video', { direction: 'sendrecv' });
      await this.attachLocalTracks(peerId);
      if (this.pcs.get(peerId) !== entry) return;
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (this.pcs.get(peerId) !== entry) return;
      if (pc.localDescription) {
        this.signal.send({ type: 'offer', to: peerId, sdp: pc.localDescription, purpose: 'room-comms' });
      }
    } catch {
      // Sem offer válida não fica uma PC pela metade: a próxima tentativa
      // (reconexão ou peer-joined) começa do zero.
      if (entry && this.pcs.get(peerId) === entry) this.closePeer(peerId);
    } finally {
      this.connecting.delete(peerId);
    }
  }

  private bindPc(peerId: string, pc: RTCPeerConnection): PeerRtc {
    this.startRttSampling();
    const entry: PeerRtc = {
      pc,
      audioSender: null,
      videoSender: null,
      remoteAudio: null,
      remoteAudioGain: null,
      remotePlaybackCtx: null,
      remoteSource: null,
      remoteSourceStream: null,
      remoteSourceSink: null,
      remoteVideoStream: null,
    };

    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      this.signal.send({
        type: 'ice-candidate',
        to: peerId,
        candidate: event.candidate.toJSON(),
        purpose: 'room-comms',
      });
    };

    pc.ontrack = (event) => {
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      if (event.track.kind === 'audio') {
        void this.bindRemoteAudio(peerId, entry, stream);
      }
      if (event.track.kind === 'video') {
        this.publishRemoteVideo(peerId, entry, event.track);
        event.track.onunmute = () => this.publishRemoteVideo(peerId, entry, event.track);
      }
      event.track.onended = () => {
        if (event.track.kind === 'video') {
          this.remoteCamStreams.delete(peerId);
          this.emit();
        }
      };
    };

    pc.onconnectionstatechange = () => {
      if (this.pcs.get(peerId)?.pc !== pc) return;
      const clearTimer = () => {
        const timer = this.disconnectTimers.get(peerId);
        if (timer) clearTimeout(timer);
        this.disconnectTimers.delete(peerId);
      };
      if (pc.connectionState === 'connected') {
        clearTimer();
        this.refreshRemoteVideos();
      } else if (pc.connectionState === 'disconnected') {
        // Queda curta costuma se resolver sozinha; depois de 5 s refaz a conexão.
        clearTimer();
        this.disconnectTimers.set(peerId, setTimeout(() => {
          this.disconnectTimers.delete(peerId);
          if (this.pcs.get(peerId)?.pc === pc && pc.connectionState !== 'connected') this.reconnectPeer(peerId);
        }, 5000));
      } else if (pc.connectionState === 'failed') {
        clearTimer();
        this.reconnectPeer(peerId);
      } else if (pc.connectionState === 'closed') {
        clearTimer();
        this.closePeer(peerId);
      }
    };

    return entry;
  }

  /** Fecha a conexão com problema e, se este lado é o iniciador, abre outra. */
  private reconnectPeer(peerId: string) {
    this.closePeer(peerId);
    this.emit();
    if (this.destroyed || !this.roomPeerIds.has(peerId)) return;
    void this.connectPeer(peerId).catch(() => undefined);
  }

  private async attachLocalTracks(peerId: string) {
    const entry = this.pcs.get(peerId);
    if (!entry) return;
    const audioTrack = this.peerCanHearMe(peerId) && this.processedMicTrack && this.micShouldGoOut()
      ? this.processedMicTrack
      : null;
    await this.replaceAudio(entry, audioTrack);
    const videoTrack = this.localCamStream?.getVideoTracks()[0] ?? null;
    await this.replaceVideo(entry, this.camOn ? videoTrack : null);
  }

  private async replaceAudio(entry: PeerRtc, track: MediaStreamTrack | null) {
    let sender = entry.audioSender;
    if (!sender) {
      sender = senderForKind(entry.pc.getTransceivers(), 'audio');
      // Ainda sem a offer aplicada: `attachLocalTracks` manda a faixa logo depois dela.
      if (!sender) return;
      entry.audioSender = sender;
    }
    await sender.replaceTrack(track);
  }

  private async replaceVideo(entry: PeerRtc, track: MediaStreamTrack | null) {
    let sender = entry.videoSender;
    if (!sender) {
      sender = senderForKind(entry.pc.getTransceivers(), 'video');
      // Ainda sem a offer aplicada: `attachLocalTracks` manda a faixa logo depois dela.
      if (!sender) return;
      entry.videoSender = sender;
    }
    await sender.replaceTrack(track);
    if (track) await this.capVideoBitrate(sender);
  }

  /** A câmera vai para cada par da malha: limita o envio para o upload não crescer sem teto. */
  private async capVideoBitrate(sender: RTCRtpSender) {
    try {
      const params = sender.getParameters();
      if (!params.encodings?.length) params.encodings = [{}];
      const policy = camSendPolicy(this.settings.camResolution);
      params.encodings[0].maxBitrate = policy.maxBitrate;
      (params as RTCRtpSendParameters & { degradationPreference?: string }).degradationPreference = policy.degradationPreference;
      await sender.setParameters(params);
    } catch {
      // navegador sem suporte
    }
  }

  /** A câmera já ligada precisa ir para quem entrou no canal depois. */
  private async syncVideoTrackToPeers() {
    const track = this.camOn ? this.localCamStream?.getVideoTracks()[0] ?? null : null;
    const tasks: Promise<void>[] = [];
    for (const [, entry] of this.pcs) {
      if (entry.videoSender?.track === track) continue;
      tasks.push(this.replaceVideo(entry, track));
    }
    await Promise.all(tasks);
  }

  /** Pega a faixa de vídeo que já chegou, mesmo se o aviso de câmera veio antes. */
  private refreshRemoteVideos() {
    for (const [peerId, entry] of this.pcs) {
      const track = entry.pc.getReceivers().find((receiver) => receiver.track?.kind === 'video')?.track;
      if (track) this.publishRemoteVideo(peerId, entry, track);
    }
  }

  private publishRemoteVideo(peerId: string, entry: PeerRtc, track: MediaStreamTrack) {
    if (track.readyState === 'ended') return;
    const current = entry.remoteVideoStream?.getVideoTracks() ?? [];
    if (!current.includes(track)) entry.remoteVideoStream = new MediaStream([track]);
    const stream = entry.remoteVideoStream;
    if (!stream || this.remoteCommsState.get(peerId)?.camOn !== true) return;
    if (this.remoteCamStreams.get(peerId) === stream) return;
    this.remoteCamStreams.set(peerId, stream);
    this.emit();
  }

  private async syncMicTrackToPeers() {
    const tasks: Promise<void>[] = [];
    for (const [peerId, entry] of this.pcs) {
      const track = this.peerCanHearMe(peerId) && this.processedMicTrack && this.micShouldGoOut()
        ? this.processedMicTrack
        : null;
      tasks.push(this.replaceAudio(entry, track));
    }
    await Promise.all(tasks);
  }

  private micShouldGoOut(): boolean {
    if (this.pttEnabled) {
      return this.settings.pttKeepMicIconOpen
        ? (!this.micMuted && this.pttActive)
        : this.pttActive;
    }
    return !this.micMuted;
  }

  private async applyMicRouting() {
    if (this.micShouldGoOut()) {
      await this.ensureMicPipeline();
    }
    await this.syncMicTrackToPeers();
    if (!this.micShouldGoOut() && !this.pttEnabled && this.rawMicStream) {
      // Mudo sem PTT: solta o microfone (indicador do sistema apaga). Com PTT
      // ele fica aberto para não atrasar o início da fala.
      this.stopMicPipeline();
    }
    if (!this.micShouldGoOut() && !this.camOn) {
      this.stopVad();
    } else {
      this.startVad();
    }
  }

  private async ensureMicPipeline() {
    if (this.micPipelineLoading) {
      await this.micPipelineLoading;
    } else if (!this.rawMicStream) {
      this.micPipelineLoading = this.openMic().finally(() => {
        this.micPipelineLoading = null;
      });
      await this.micPipelineLoading;
    }
    if (!this.rawMicStream) return;
    if (!this.audioContext) {
      this.audioContext = new AudioContext();
      this.micSource = this.audioContext.createMediaStreamSource(this.rawMicStream);
      this.micGain = this.audioContext.createGain();
      this.micHighpass = this.audioContext.createBiquadFilter();
      this.micHighpass.type = 'highpass';
      this.micHighpass.frequency.value = 80;
      this.micDestination = this.audioContext.createMediaStreamDestination();
      this.micGate = this.audioContext.createGain();
      this.gateOpen = true;
      this.micAnalyser = this.audioContext.createAnalyser();
      this.micAnalyser.fftSize = 512;
      this.micSource.connect(this.micAnalyser);
      this.micSource.connect(this.micHighpass);
      this.micHighpass.connect(this.micGain);
      this.micGain.connect(this.micGate);
      this.micGate.connect(this.micDestination);
      this.updateMicHighpass();
      this.applyMicGain();
    }
    const dest = this.micDestination;
    if (!dest) return;
    const [track] = dest.stream.getAudioTracks();
    this.processedMicTrack = track ?? null;
    this.startVad();
  }

  private async openMic() {
    const open = (deviceId: string) => navigator.mediaDevices.getUserMedia({
      audio: mediaConstraintsForProfile(this.settings, deviceId),
      video: false,
    });
    try {
      try {
        this.rawMicStream = await open(this.settings.inputDeviceId);
      } catch (err) {
        const name = (err as DOMException | undefined)?.name;
        if (this.settings.inputDeviceId === 'default' || (name !== 'OverconstrainedError' && name !== 'NotFoundError')) throw err;
        this.rawMicStream = await open('default');
      }
      this.lastError = null;
    } catch (err) {
      this.rawMicStream = null;
      this.micMuted = true;
      this.pttActive = false;
      this.lastError = describeMediaError(err, 'microfone');
      this.publishCommsState();
      this.emit();
    }
  }

  private applyMicGain() {
    if (!this.micGain) return;
    this.micGain.gain.value = voicePercentToGain(this.settings.inputVolume);
  }

  private updateMicHighpass() {
    if (!this.micHighpass || !this.micGain || !this.micSource || !this.micDestination || !this.micGate || !this.micAnalyser) return;
    const useHighpass = this.settings.inputProfile === 'isolation';
    try {
      this.micSource.disconnect();
    } catch { /* noop */ }
    try {
      this.micHighpass.disconnect();
    } catch { /* noop */ }
    if (useHighpass) {
      this.micSource.connect(this.micAnalyser);
      this.micSource.connect(this.micHighpass);
      this.micHighpass.connect(this.micGain);
    } else {
      this.micSource.connect(this.micAnalyser);
      this.micSource.connect(this.micGain);
    }
    this.micGain.connect(this.micGate);
    this.micGate.connect(this.micDestination);
  }

  private stopMicPipeline() {
    this.stopVad();
    this.rawMicStream?.getTracks().forEach((t) => t.stop());
    this.rawMicStream = null;
    this.processedMicTrack = null;
    void this.audioContext?.close();
    this.audioContext = null;
    this.micSource = null;
    this.micGain = null;
    this.micHighpass = null;
    this.micDestination = null;
    this.micGate = null;
    this.gateOpen = true;
    this.noiseFloor = null;
    this.micAnalyser = null;
  }

  private async setCamOn(next: boolean) {
    if (next === this.camOn || (next && this.camOpening)) return;
    const opened = this.camCaptureKey();
    if (next) {
      this.camOpening = true;
      const open = (deviceId: string) => navigator.mediaDevices.getUserMedia({
        video: videoConstraintsForDevice(deviceId, this.settings),
        audio: false,
      });
      try {
        try {
          this.localCamStream = await open(this.settings.videoDeviceId);
        } catch (err) {
          const name = (err as DOMException | undefined)?.name;
          if (this.settings.videoDeviceId === 'default' || (name !== 'OverconstrainedError' && name !== 'NotFoundError')) throw err;
          this.localCamStream = await open('default');
        }
        this.lastError = null;
      } catch (err) {
        this.lastError = describeMediaError(err, 'câmera');
        // Reabrir com outro ajuste falhou: sem isto os outros ficavam com a última imagem congelada.
        await this.syncVideoTrackToPeers();
        this.publishCommsState();
        this.emit();
        return;
      } finally {
        this.camOpening = false;
      }
      if (this.destroyed) {
        this.stopLocalCam();
        return;
      }
      await applyCamAdjust(this.localCamStream?.getVideoTracks()[0], this.settings.camAdjust);
      this.camOn = true;
    } else {
      this.stopLocalCam();
      this.camOn = false;
    }
    const videoTrack = this.camOn ? this.localCamStream?.getVideoTracks()[0] ?? null : null;
    const tasks: Promise<void>[] = [];
    for (const entry of this.pcs.values()) {
      tasks.push(this.replaceVideo(entry, videoTrack));
    }
    await Promise.all(tasks);
    this.publishCommsState();
    this.emit();
    // Mudou de novo enquanto a câmera abria.
    if (next && this.camOn && this.camCaptureKey() !== opened) await this.restartCam();
  }

  /** O que obriga a reabrir a câmera quando muda. */
  private camCaptureKey(settings = this.settings): string {
    return `${settings.videoDeviceId}/${settings.camResolution}/${settings.camFps}`;
  }

  private async restartCam() {
    this.stopLocalCam();
    this.camOn = false;
    await this.setCamOn(true);
  }

  private stopLocalCam() {
    this.localCamStream?.getTracks().forEach((t) => t.stop());
    this.localCamStream = null;
  }

  private startVad() {
    if (this.vadTimer || !this.micAnalyser) return;
    const buf = new Uint8Array(this.micAnalyser.fftSize);
    this.vadTimer = setInterval(() => {
      if (!this.micAnalyser) return;
      this.micAnalyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) {
        const v = (buf[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / buf.length);
      this.updateSensitivityGate(levelFromRms(rms));
      const wasSpeaking = this.speaking;
      const nextSpeaking = rms >= VAD_SPEAKING_THRESHOLD && this.micShouldGoOut() && this.gateOpen;
      if (nextSpeaking !== wasSpeaking) {
        this.speaking = nextSpeaking;
        this.publishCommsState();
        this.emit();
      }
    }, VAD_INTERVAL_MS);
  }

  /**
   * Sensibilidade: só deixa o som sair acima do limite (manual, ou o ruído de fundo mais uma
   * margem no modo automático). Com PTT a tecla manda, então o gate fica sempre aberto.
   */
  private updateSensitivityGate(level: number) {
    if (!this.micGate || !this.audioContext) return;
    if (this.pttEnabled || !this.micShouldGoOut()) {
      this.setGate(true);
      return;
    }
    let threshold: number;
    if (this.settings.sensitivityAuto) {
      this.noiseFloor = nextNoiseFloor(this.noiseFloor, level);
      threshold = autoGateThreshold(this.noiseFloor);
    } else {
      threshold = thresholdToLevel(this.settings.sensitivityThreshold);
    }
    const now = performance.now();
    if (level >= threshold) {
      this.gateHoldUntil = now + GATE_HOLD_MS;
      this.setGate(true);
    } else if (now >= this.gateHoldUntil) {
      this.setGate(false);
    }
  }

  private setGate(open: boolean) {
    if (!this.micGate || !this.audioContext || open === this.gateOpen) return;
    this.gateOpen = open;
    this.micGate.gain.setTargetAtTime(open ? 1 : 0, this.audioContext.currentTime, 0.015);
  }

  private stopVad() {
    if (this.vadTimer) clearInterval(this.vadTimer);
    this.vadTimer = null;
    if (this.speaking) {
      this.speaking = false;
      this.publishCommsState();
    }
  }

  private async bindRemoteAudio(peerId: string, entry: PeerRtc, stream: MediaStream) {
    entry.remoteAudio?.pause();
    entry.remoteSourceSink?.pause();
    void entry.remotePlaybackCtx?.close();

    const tracks = stream.getAudioTracks();
    if (!tracks.length) return;

    const sourceStream = new MediaStream(tracks);
    entry.remoteSourceStream = sourceStream;

    const sink = document.createElement('audio');
    sink.muted = true;
    sink.autoplay = true;
    sink.srcObject = sourceStream;
    entry.remoteSourceSink = sink;
    void sink.play().catch(() => undefined);

    const ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(sourceStream);
    const gain = ctx.createGain();
    const dest = ctx.createMediaStreamDestination();
    source.connect(gain);
    gain.connect(dest);

    entry.remotePlaybackCtx = ctx;
    entry.remoteSource = source;
    entry.remoteAudioGain = gain;

    const audio = document.createElement('audio');
    audio.autoplay = true;
    audio.srcObject = dest.stream;
    entry.remoteAudio = audio;

    await this.applySink(entry);
    // Criado fora de gesto do usuário, o contexto pode nascer suspenso.
    void ctx.resume().catch(() => undefined);
    void audio.play().catch(() => undefined);
    this.applyPeerVoiceGain(peerId, entry);
  }

  private async applySink(entry: PeerRtc) {
    const audio = entry.remoteAudio;
    if (!audio || !('setSinkId' in audio)) return;
    const sink = this.settings.outputDeviceId || 'default';
    try {
      await (audio as HTMLAudioElement & { setSinkId: (id: string) => Promise<void> }).setSinkId(sink === 'default' ? '' : sink);
    } catch {
      // dispositivo indisponível
    }
  }

  private applyPeerVoiceGain(peerId: string, entry: PeerRtc) {
    const peerPercent = this.peerVoiceVolumes.get(peerId) ?? DEFAULT_PEER_VOICE_PERCENT;
    const inChannel = this.peerCanHearMe(peerId);
    const combined = this.appAudioMuted || !inChannel
      ? 0
      : voicePercentToGain(this.settings.outputVolume) * voicePercentToGain(peerPercent);
    if (entry.remoteAudioGain) {
      entry.remoteAudioGain.gain.value = combined;
    }
    if (entry.remoteAudio) {
      entry.remoteAudio.muted = this.appAudioMuted || !inChannel;
      entry.remoteAudio.volume = 1;
    }
  }

  private applyRemoteOutputGains() {
    for (const [peerId, entry] of this.pcs) {
      this.applyPeerVoiceGain(peerId, entry);
    }
  }

  private refreshPttListeners() {
    this.detachPttListeners();
    if (!this.pttEnabled || this.destroyed) return;
    window.addEventListener('keydown', this.boundKeyDown);
    window.addEventListener('keyup', this.boundKeyUp);
    window.addEventListener('mousedown', this.boundMouseDown);
    window.addEventListener('mouseup', this.boundMouseUp);
    // Janela fora de foco (jogando): atalho global do desktop.
    this.stopGlobalPtt = startGlobalPtt(
      this.settings.pttKeybind,
      { onPress: () => this.activatePtt(), onRelease: () => this.schedulePttRelease() },
      isTauriDesktop,
    );
  }

  private detachPttListeners() {
    this.stopGlobalPtt();
    this.stopGlobalPtt = () => {};
    window.removeEventListener('keydown', this.boundKeyDown);
    window.removeEventListener('keyup', this.boundKeyUp);
    window.removeEventListener('mousedown', this.boundMouseDown);
    window.removeEventListener('mouseup', this.boundMouseUp);
  }

  private onPttKeyDown(event: KeyboardEvent) {
    if (!this.pttEnabled || event.repeat) return;
    if (isTextInputTarget(event.target)) return;
    if (event.code !== this.settings.pttKeybind) return;
    event.preventDefault();
    this.activatePtt();
  }

  private onPttKeyUp(event: KeyboardEvent) {
    if (!this.pttEnabled) return;
    if (event.code !== this.settings.pttKeybind) return;
    this.schedulePttRelease();
  }

  private onPttMouseDown(event: MouseEvent) {
    if (!this.pttEnabled) return;
    if (isTextInputTarget(event.target)) return;
    const code = mouseButtonToPttCode(event.button);
    if (!code || code !== this.settings.pttKeybind) return;
    event.preventDefault();
    this.activatePtt();
  }

  private onPttMouseUp(event: MouseEvent) {
    if (!this.pttEnabled) return;
    const code = mouseButtonToPttCode(event.button);
    if (!code || code !== this.settings.pttKeybind) return;
    this.schedulePttRelease();
  }

  private activatePtt() {
    if (this.pttReleaseTimer) {
      clearTimeout(this.pttReleaseTimer);
      this.pttReleaseTimer = null;
    }
    if (this.pttActive) return;
    if (this.settings.pttKeepMicIconOpen) {
      if (this.micMuted) return;
      this.pttActive = true;
    } else {
      this.pttActive = true;
      this.micMuted = false;
    }
    void this.applyMicRouting();
    this.publishCommsState();
    this.emit();
  }

  private schedulePttRelease() {
    if (this.pttReleaseTimer) clearTimeout(this.pttReleaseTimer);
    const delay = Math.min(1000, Math.max(0, this.settings.pttReleaseDelayMs));
    this.pttReleaseTimer = setTimeout(() => {
      this.pttReleaseTimer = null;
      this.pttActive = false;
      if (!this.settings.pttKeepMicIconOpen) this.micMuted = true;
      void this.applyMicRouting();
      this.publishCommsState();
      this.emit();
    }, delay);
  }

  private startRttSampling() {
    if (this.rttTimer || this.destroyed) return;
    this.rttTimer = setInterval(() => void this.sampleRtt(), RTT_INTERVAL_MS);
  }

  private stopRttSampling() {
    if (this.rttTimer) clearInterval(this.rttTimer);
    this.rttTimer = null;
    this.peerRtt.clear();
  }

  /** Lê o RTT de cada conexão. Guarda só `id -> ms`; os stats brutos (com endereços) não saem daqui. */
  private async sampleRtt() {
    let changed = false;
    await Promise.all([...this.pcs].map(async ([peerId, entry]) => {
      try {
        const ms = selectedPairRttMs(await entry.pc.getStats());
        if (ms == null) return;
        if (this.peerRtt.get(peerId) !== ms) {
          this.peerRtt.set(peerId, ms);
          changed = true;
        }
      } catch { /* conexão fechando */ }
    }));
    if (changed && !this.destroyed) this.emit();
  }

  private closePeer(peerId: string) {
    this.peerRtt.delete(peerId);
    const timer = this.disconnectTimers.get(peerId);
    if (timer) clearTimeout(timer);
    this.disconnectTimers.delete(peerId);
    const entry = this.pcs.get(peerId);
    if (!entry) return;
    entry.remoteAudio?.pause();
    entry.remoteAudio = null;
    try {
      entry.remoteSource?.disconnect();
    } catch { /* noop */ }
    entry.remoteSource = null;
    entry.remoteSourceStream = null;
    if (entry.remoteSourceSink) {
      entry.remoteSourceSink.pause();
      entry.remoteSourceSink.srcObject = null;
    }
    entry.remoteSourceSink = null;
    entry.remoteAudioGain = null;
    void entry.remotePlaybackCtx?.close();
    entry.remotePlaybackCtx = null;
    entry.remoteVideoStream = null;
    entry.pc.close();
    this.pcs.delete(peerId);
    this.commsIceEarly.delete(peerId);
    this.remoteCamStreams.delete(peerId);
  }

  private async flushIce(peerId: string) {
    const entry = this.pcs.get(peerId);
    const pending = this.commsIceEarly.get(peerId);
    if (!entry || !pending?.length) return;
    this.commsIceEarly.delete(peerId);
    for (const candidate of pending) {
      try {
        await entry.pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // descarte
      }
    }
  }
}