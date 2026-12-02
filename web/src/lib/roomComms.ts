import type { SignalingClient } from './signaling';
import type { ServerMessage } from './types';
import { ensureIceServers, peerRtcConfiguration } from './icePolicy';
import {
  attenuationStrengthToFactor,
  loadVoiceSettings,
  mediaConstraintsForProfile,
  videoConstraintsForDevice,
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
  camOn: boolean;
  speaking: boolean;
  pttEnabled: boolean;
  pttActive: boolean;
  localCamStream: MediaStream | null;
  remoteCamStreams: Record<string, MediaStream>;
  remoteCommsState: Record<string, RemoteCommsState>;
  peerVoiceVolumes: Record<string, number>;
  attenuationFactor: number;
}

const DEFAULT_PEER_VOICE_PERCENT = 100;

function clampPeerVoicePercent(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_PEER_VOICE_PERCENT;
  return Math.min(200, Math.max(0, Math.round(value)));
}

const VAD_INTERVAL_MS = 48;
const VAD_SPEAKING_THRESHOLD = 0.018;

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
  remoteVideoStream: MediaStream | null;
};

function isTextInputTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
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
  private micAnalyser: AnalyserNode | null = null;
  private processedMicTrack: MediaStreamTrack | null = null;

  private readonly remoteCamStreams = new Map<string, MediaStream>();
  private readonly remoteCommsState = new Map<string, RemoteCommsState>();
  private readonly peerVoiceVolumes = new Map<string, number>();

  private vadTimer: ReturnType<typeof setInterval> | null = null;
  private pttReleaseTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly listeners = new Set<() => void>();
  private destroyed = false;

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
      camOn: this.camOn,
      speaking: this.speaking,
      pttEnabled: this.pttEnabled,
      pttActive: this.pttActive,
      localCamStream: this.localCamStream,
      remoteCamStreams: remoteCam,
      remoteCommsState: remoteState,
      peerVoiceVolumes: voiceVolumes,
      attenuationFactor: this.computeAttenuationFactor(),
    };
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
    this.appAudioMuted = muted;
    this.applyRemoteOutputGains();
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
    void this.connectPeer(peerId);
  }

  onPeerLeft(peerId: string) {
    this.roomPeerIds.delete(peerId);
    this.remoteCamStreams.delete(peerId);
    this.remoteCommsState.delete(peerId);
    this.peerVoiceVolumes.delete(peerId);
    this.closePeer(peerId);
    this.emit();
  }

  onPeerCommsState(msg: Extract<ServerMessage, { type: 'peer-comms-state' }>) {
    this.remoteCommsState.set(msg.peerId, {
      micMuted: msg.micMuted,
      camOn: msg.camOn,
      speaking: msg.speaking,
    });
    if (!msg.camOn) {
      this.remoteCamStreams.delete(msg.peerId);
    } else {
      const entry = this.pcs.get(msg.peerId);
      const stream = entry?.remoteVideoStream;
      if (stream) {
        this.remoteCamStreams.set(msg.peerId, stream);
      }
    }
    this.emit();
  }

  async acceptOffer(fromId: string, sdp: RTCSessionDescriptionInit) {
    const ice = await this.iceConfig();
    this.closePeer(fromId);
    const pc = new RTCPeerConnection(ice);
    const entry = this.bindPc(fromId, pc);
    this.pcs.set(fromId, entry);
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    await this.flushIce(fromId);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    if (pc.localDescription) {
      this.signal.send({ type: 'answer', to: fromId, sdp: pc.localDescription, purpose: 'room-comms' });
    }
    await this.attachLocalTracks(fromId);
  }

  async acceptAnswer(fromId: string, sdp: RTCSessionDescriptionInit) {
    const entry = this.pcs.get(fromId);
    if (!entry) return;
    await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
    await this.flushIce(fromId);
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
    this.detachPttListeners();
    for (const id of [...this.pcs.keys()]) this.closePeer(id);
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
    await Promise.all(tasks);
  }

  private shouldInitiate(peerId: string): boolean {
    if (!this.myPeerId) return false;
    return this.myPeerId.localeCompare(peerId) < 0;
  }

  private async connectPeer(peerId: string) {
    if (this.destroyed || !peerId || peerId === this.myPeerId) return;
    if (this.pcs.has(peerId)) return;
    if (!this.shouldInitiate(peerId)) return;

    const ice = await this.iceConfig();
    const pc = new RTCPeerConnection(ice);
    const entry = this.bindPc(peerId, pc);
    this.pcs.set(peerId, entry);
    pc.addTransceiver('audio', { direction: 'sendrecv' });
    pc.addTransceiver('video', { direction: 'sendrecv' });
    await this.attachLocalTracks(peerId);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (pc.localDescription) {
      this.signal.send({ type: 'offer', to: peerId, sdp: pc.localDescription, purpose: 'room-comms' });
    }
  }

  private bindPc(peerId: string, pc: RTCPeerConnection): PeerRtc {
    const entry: PeerRtc = {
      pc,
      audioSender: null,
      videoSender: null,
      remoteAudio: null,
      remoteAudioGain: null,
      remotePlaybackCtx: null,
      remoteSource: null,
      remoteSourceStream: null,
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
      if (event.track.kind === 'video' && event.track.readyState !== 'ended') {
        entry.remoteVideoStream = stream;
        const camOn = this.remoteCommsState.get(peerId)?.camOn === true;
        if (camOn || (event.track.readyState === 'live' && camOn)) {
          this.remoteCamStreams.set(peerId, stream);
          this.emit();
        }
      }
      event.track.onended = () => {
        if (event.track.kind === 'video') {
          this.remoteCamStreams.delete(peerId);
          this.emit();
        }
      };
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.closePeer(peerId);
      }
    };

    for (const sender of pc.getSenders()) {
      if (sender.track?.kind === 'audio') entry.audioSender = sender;
      if (sender.track?.kind === 'video') entry.videoSender = sender;
    }

    return entry;
  }

  private async attachLocalTracks(peerId: string) {
    const entry = this.pcs.get(peerId);
    if (!entry) return;
    const audioTrack = this.processedMicTrack && this.micShouldGoOut() ? this.processedMicTrack : null;
    await this.replaceAudio(entry, audioTrack);
    const videoTrack = this.localCamStream?.getVideoTracks()[0] ?? null;
    await this.replaceVideo(entry, this.camOn ? videoTrack : null);
  }

  private async replaceAudio(entry: PeerRtc, track: MediaStreamTrack | null) {
    let sender = entry.audioSender;
    if (!sender) {
      const transceiver = entry.pc.getTransceivers().find((t) => t.receiver.track.kind === 'audio' || t.sender.track?.kind === 'audio');
      sender = transceiver?.sender ?? null;
      if (!sender) {
        sender = entry.pc.addTransceiver('audio', { direction: 'sendrecv' }).sender;
      }
      entry.audioSender = sender;
    }
    await sender.replaceTrack(track);
  }

  private async replaceVideo(entry: PeerRtc, track: MediaStreamTrack | null) {
    let sender = entry.videoSender;
    if (!sender) {
      const transceiver = entry.pc.getTransceivers().find((t) => t.receiver.track.kind === 'video' || t.sender.track?.kind === 'video');
      sender = transceiver?.sender ?? null;
      if (!sender) {
        sender = entry.pc.addTransceiver('video', { direction: 'sendrecv' }).sender;
      }
      entry.videoSender = sender;
    }
    await sender.replaceTrack(track);
  }

  private async syncMicTrackToPeers() {
    const tasks: Promise<void>[] = [];
    for (const [peerId, entry] of this.pcs) {
      const track = this.processedMicTrack && this.micShouldGoOut() ? this.processedMicTrack : null;
      tasks.push(this.replaceAudio(entry, track).then(() => undefined));
      void peerId;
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
    if (!this.micShouldGoOut() && !this.camOn) {
      this.stopVad();
    } else {
      this.startVad();
    }
  }

  private async ensureMicPipeline() {
    if (!this.rawMicStream) {
      try {
        const constraints: MediaStreamConstraints = {
          audio: mediaConstraintsForProfile(this.settings, this.settings.inputDeviceId),
          video: false,
        };
        this.rawMicStream = await navigator.mediaDevices.getUserMedia(constraints);
      } catch {
        return;
      }
    }
    if (!this.audioContext) {
      this.audioContext = new AudioContext();
      this.micSource = this.audioContext.createMediaStreamSource(this.rawMicStream);
      this.micGain = this.audioContext.createGain();
      this.micHighpass = this.audioContext.createBiquadFilter();
      this.micHighpass.type = 'highpass';
      this.micHighpass.frequency.value = 80;
      this.micDestination = this.audioContext.createMediaStreamDestination();
      this.micAnalyser = this.audioContext.createAnalyser();
      this.micAnalyser.fftSize = 512;
      this.micSource.connect(this.micAnalyser);
      this.micSource.connect(this.micHighpass);
      this.micHighpass.connect(this.micGain);
      this.micGain.connect(this.micDestination);
      this.updateMicHighpass();
      this.applyMicGain();
    }
    const dest = this.micDestination;
    if (!dest) return;
    const [track] = dest.stream.getAudioTracks();
    this.processedMicTrack = track ?? null;
    this.startVad();
  }

  private applyMicGain() {
    if (!this.micGain) return;
    this.micGain.gain.value = voicePercentToGain(this.settings.inputVolume);
  }

  private updateMicHighpass() {
    if (!this.micHighpass || !this.micGain || !this.micSource || !this.micDestination || !this.micAnalyser) return;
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
    this.micGain.connect(this.micDestination);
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
    this.micAnalyser = null;
  }

  private async setCamOn(next: boolean) {
    if (next === this.camOn) return;
    if (next) {
      try {
        this.localCamStream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraintsForDevice(this.settings.videoDeviceId),
          audio: false,
        });
      } catch {
        return;
      }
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
      const wasSpeaking = this.speaking;
      const nextSpeaking = rms >= VAD_SPEAKING_THRESHOLD && this.micShouldGoOut();
      if (nextSpeaking !== wasSpeaking) {
        this.speaking = nextSpeaking;
        this.publishCommsState();
        this.emit();
      }
    }, VAD_INTERVAL_MS);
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
    void entry.remotePlaybackCtx?.close();

    const tracks = stream.getAudioTracks();
    if (!tracks.length) return;

    const sourceStream = new MediaStream(tracks);
    entry.remoteSourceStream = sourceStream;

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

    const sink = this.settings.outputDeviceId;
    if (sink && sink !== 'default' && 'setSinkId' in audio) {
      try {
        await (audio as HTMLAudioElement & { setSinkId: (id: string) => Promise<void> }).setSinkId(sink);
      } catch {
        // dispositivo indisponível
      }
    }
    void audio.play().catch(() => undefined);
    this.applyPeerVoiceGain(peerId, entry);
  }

  private applyPeerVoiceGain(peerId: string, entry: PeerRtc) {
    const peerPercent = this.peerVoiceVolumes.get(peerId) ?? DEFAULT_PEER_VOICE_PERCENT;
    const combined = this.appAudioMuted
      ? 0
      : voicePercentToGain(this.settings.outputVolume) * voicePercentToGain(peerPercent);
    if (entry.remoteAudioGain) {
      entry.remoteAudioGain.gain.value = combined;
    }
    if (entry.remoteAudio) {
      entry.remoteAudio.muted = this.appAudioMuted;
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
  }

  private detachPttListeners() {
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

  private closePeer(peerId: string) {
    const entry = this.pcs.get(peerId);
    if (!entry) return;
    entry.remoteAudio?.pause();
    entry.remoteAudio = null;
    try {
      entry.remoteSource?.disconnect();
    } catch { /* noop */ }
    entry.remoteSource = null;
    entry.remoteSourceStream = null;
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