import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import 'video.js/dist/video-js.css';
import { expectedPosition, formatClock, guardCorrectionSeek, planBufferedPlayback, spansFromBuffered } from '../lib/party/partyClock';
import { displayedPlaybackTime } from '../lib/party/pendingSeek';
import { usePendingSeek } from '../lib/party/usePendingSeek';
import { audioSwitchFlags, audioTrackLines, loadFileAudioTracks, type FileAudioTrack } from '../lib/party/audioTracks';
import { partyLocalAudioFlags, partyLocalStatus, partyLocalSubtitle } from '../lib/party/partyLocal';
import { localStatusCopy, type PartyLocalStatus } from '../lib/party/localStatus';
import { presentSubtitles, subtitleFailureNotice, subtitleLanguageName } from '../lib/party/subtitleLabels';
import { isTauriDesktop } from '../lib/utils';
import { partyEventTitle } from '../lib/party/partyPoster';
import { splitWatchTitle } from '../lib/party/titleShape';
import type { PartyMedia, PartyState } from '../lib/party/partyTypes';
import { createElementVolumeGraph, STREAM_VIEWER_GAIN_MAX, type StreamVolumeGraph } from '../lib/streamVolumeGraph';
import { PlayerControlsBar } from './ui/PlayerControlsBar';
import { PlayerErrorState } from './ui/PlayerErrorState';
import {
  describeHlsFailure,
  filePlaybackError,
  HLS_LIVE_MESSAGE,
  mediaBuffered,
  HLS_UNSUPPORTED_MESSAGE,
  hlsRecovery,
  isConsciousLocalUrl,
  isHlsUrl,
  vetPlaybackUrl,
  type HlsFailure,
} from '../lib/party/playbackSource';
import {
  createPartyVideo,
  hlsPlaylistIsLive,
  manifestSubtitles,
  partySource,
  partyVhs,
  partyVideoElement,
  readQualityLevels,
  selectAudioTrack,
  selectManifestSubtitle,
  selectQualityLevel,
  type PartyVideoPlayer,
} from '../lib/party/partyVideoEngine';
import Button from './ui/Button';
import Select from './ui/Select';
import { SessionPlayerHeader } from './PartySessionExit';
import Icon from './ui/Icon';
import { PlayerButton } from './StreamControls';
import PartyPlayToggle from './PartyPlayToggle';
import PartyPlaybackEnded, { usePlaybackFinished } from './PartyPlaybackEnded';
import { usePartyToggleGate } from '../lib/party/partySteer';
import { partyReadyAgrees, partyReadyWaitLabel } from '../lib/party/partyReady';
import PartyAudioMenu from './PartyAudioMenu';
import PartySubtitleMenu from './PartySubtitleMenu';
import NativeMpvPartyPlayer from './NativeMpvPartyPlayer';

const VOLUME_KEY = 'botecao-party-volume';
const SYNC_INTERVAL_MS = 500;

function loadVolume(): number {
  try {
    const raw = Number(localStorage.getItem(VOLUME_KEY));
    return Number.isFinite(raw) && raw >= 0 && raw <= STREAM_VIEWER_GAIN_MAX && localStorage.getItem(VOLUME_KEY) !== null ? raw : 1;
  } catch {
    return 1;
  }
}

function saveVolume(volume: number) {
  try {
    localStorage.setItem(VOLUME_KEY, String(volume));
  } catch {
    // sem armazenamento: o volume vale só agora
  }
}

export interface PartyPlayerProps {
  party: PartyState;
  src: string;
  media: PartyMedia;
  myPeerId: string;
  serverNow: () => number;
  forceMuted?: boolean;
  /** Room escondida pelo PET: sem atalhos de teclado próprios. */
  hidden?: boolean;
  onControl: (playing: boolean, position: number, playbackRate?: number) => void;
  /** Avisa a sala quando este player carregou o vídeo (ou saiu do player, com null). */
  onReadyChange?: (partyId: string, ready: boolean | null) => void;
  onQueueEnded: (expectedSeq: number, position: number) => void;
  onLeave: () => void;
  onEnd: () => void;
  /** Só quem criou o evento encerra para a sala. */
  canEnd?: boolean;
  /** Quem conduz o vídeo: avança, volta e muda a velocidade. Os demais só pausam, com intervalo. */
  canSteer?: boolean;
  /** Quem pode tirar a sessão do pause. Os demais não iniciam a reprodução. */
  canStart?: boolean;
  /** Botões extras do canto superior direito (Encerrar, Permissões). */
  topActions?: ReactNode;
  /** Arte do addon enquanto o torrent abre e quando o vídeo está pausado. */
  cinema?: { background?: string; logo?: string; description?: string };
  /** Texto sob o logo enquanto o arquivo ainda não tem endereço local. */
  openingLabel?: string | null;
  onOpenEpisodes?: () => void;
  onOpenSources?: () => void;
  onNext?: () => void;
}

/** Video.js toca o arquivo e o HLS. A barra, os menus e o fim do vídeo continuam os do app. */
function PartyVideoJsPlayer({
  party,
  src,
  media,
  myPeerId,
  serverNow,
  forceMuted = false,
  hidden = false,
  onControl,
  onReadyChange,
  onQueueEnded,
  onLeave,
  onEnd,
  canEnd = false,
  canSteer = true,
  canStart = true,
  topActions,
  cinema,
  openingLabel = null,
  onOpenEpisodes,
  onOpenSources,
  onNext,
}: PartyPlayerProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const partyRef = useRef(party);
  const prevPartyRef = useRef<PartyState | null>(null);
  const endedSentRef = useRef(false);
  const [duration, setDuration] = useState(0);
  const [current, setCurrent] = useState(0);
  const [volume, setVolume] = useState(loadVolume);
  const [muted, setMuted] = useState(false);
  const [needsGesture, setNeedsGesture] = useState(false);
  const [playError, setPlayError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [subtitleIndex, setSubtitleIndex] = useState(-1);
  const subtitleOptions = useMemo(() => presentSubtitles(media.subtitles), [media.subtitles]);
  const [renderedSubtitles, setRenderedSubtitles] = useState<PartyMedia['subtitles']>(media.subtitles);
  const [hlsSubtitleTracks, setHlsSubtitleTracks] = useState<Array<{ index: number; label: string }>>([]);
  const [hlsSubtitleIndex, setHlsSubtitleIndex] = useState(-1);
  const [audioTracks, setAudioTracks] = useState<Array<{ id: number; label: string; language: string }>>([]);
  const [audioTrackIndex, setAudioTrackIndex] = useState(-1);
  const [qualityLevels, setQualityLevels] = useState<Array<{ index: number; label: string }>>([]);
  const [qualityIndex, setQualityIndex] = useState(-1);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [subtitlesOpen, setSubtitlesOpen] = useState(false);
  /** Legenda que não carregou: aviso curto, o vídeo continua. */
  const [subtitleNotice, setSubtitleNotice] = useState<string | null>(null);
  const [audioOpen, setAudioOpen] = useState(false);
  const [fileTracks, setFileTracks] = useState<FileAudioTrack[]>([]);
  const [filePick, setFilePick] = useState<number | null>(null);
  const [hlsAudioTracks, setHlsAudioTracks] = useState<FileAudioTrack[]>([]);
  const [hlsAudioIndex, setHlsAudioIndex] = useState(-1);
  const mountRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<PartyVideoPlayer | null>(null);
  const [engineReady, setEngineReady] = useState(false);
  const applyStateRef = useRef<() => void>(() => {});
  const onQueueEndedRef = useRef(onQueueEnded);
  onQueueEndedRef.current = onQueueEnded;
  const volumeGraphRef = useRef<StreamVolumeGraph | null>(null);
  const [fitVideo, setFitVideo] = useState<HTMLVideoElement | null>(null);
  const [pictureReady, setPictureReady] = useState(false);
  // Controles por cima do vídeo, como no player das lives: somem parados e voltam ao mexer o mouse.
  const [chromeIdle, setChromeIdle] = useState(false);
  const [chromeHeld, setChromeHeld] = useState(false);
  const idleTimer = useRef<number | null>(null);
  const armChrome = useCallback(() => {
    setChromeIdle(false);
    if (idleTimer.current !== null) window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setChromeIdle(true), 2500);
  }, []);
  useEffect(() => {
    armChrome();
    return () => {
      if (idleTimer.current !== null) window.clearTimeout(idleTimer.current);
    };
  }, [armChrome]);
  const [bufferReady, setBufferReady] = useState(false);
  const [mediaSeeking, setMediaSeeking] = useState(false);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  partyRef.current = party;
  const playbackEnd = usePlaybackFinished(party);
  const {
    pendingSeekTime,
    isSeeking,
    preview: previewSeek,
    commit: commitSeekTime,
    cancel: cancelSeek,
    observe,
    holdRoomSync,
    noteRoomAnchor,
  } = usePendingSeek();
  const serverNowRef = useRef(serverNow);
  serverNowRef.current = serverNow;
  // Saltos: quando foi o último e quanto o trecho levou para voltar a tocar.
  const lastSeekAtRef = useRef(0);
  const seekStartedAtRef = useRef<number | null>(null);
  const seekLatencyRef = useRef(0);
  const markSeek = useCallback(() => {
    const now = Date.now();
    lastSeekAtRef.current = now;
    seekStartedAtRef.current = now;
  }, []);

  const tryPlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.play().then(() => setNeedsGesture(false)).catch(() => setNeedsGesture(true));
  }, []);

  // Aplica o estado da sala ao vídeo (play, pause e salto).
  const followRoom = useCallback((video: HTMLVideoElement) => {
    // Não disputa o seek que o navegador ainda está resolvendo.
    if (video.seeking) return;
    const state = partyRef.current;
    if (playbackEnd.replayingRef.current) return;
    if (!state.playing && (state.ended || playbackEnd.localRef.current)) {
      if (!video.paused && !video.ended) video.pause();
      return;
    }
    const expected = expectedPosition(state, serverNow(), video.duration);
    observe(video.currentTime, expected);
    if (holdRoomSync(expected)) {
      if (state.playing) {
        if (video.paused && !video.ended) tryPlay();
      } else if (!video.paused) video.pause();
      return;
    }
    const drift = video.currentTime - expected;
    const planned = planBufferedPlayback(
      drift,
      state.playing,
      expected,
      video.currentTime,
      video.playbackRate,
      spansFromBuffered(video.buffered),
      video.duration,
      state.playbackRate ?? 1,
      undefined,
      video.readyState,
    );
    const decision = guardCorrectionSeek(planned, {
      drift,
      playing: state.playing,
      expected,
      now: Date.now(),
      lastSeekAt: lastSeekAtRef.current,
      seekLatencyS: seekLatencyRef.current,
      currentRate: video.playbackRate,
      baseRate: state.playbackRate ?? 1,
      duration: video.duration,
    });
    if (decision.action === 'wait') {
      if (!video.paused) video.pause();
      return;
    }
    if (decision.action === 'seek') {
      markSeek();
      video.currentTime = decision.to;
    }
    else if (decision.action === 'rate') video.playbackRate = decision.rate;
    if (state.playing) {
      if (video.paused && !video.ended) tryPlay();
    } else if (!video.paused) {
      video.pause();
    }
  }, [holdRoomSync, markSeek, observe, playbackEnd.localRef, serverNow, tryPlay]);

  const applyState = useCallback(() => {
    const video = videoRef.current;
    if (!video || video.readyState < 1) return;
    followRoom(video);
  }, [followRoom]);

  applyStateRef.current = applyState;

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    const player = createPartyVideo(mount);
    playerRef.current = player;
    let gone = false;
    const useVideo = () => {
      const node = partyVideoElement(player);
      if (!node) return null;
      if (videoRef.current !== node) {
        videoRef.current = node;
        if (!gone) setFitVideo(node);
      }
      return node;
    };
    player.ready(() => {
      if (gone) return;
      useVideo();
      setEngineReady(true);
    });
    const onMeta = () => {
      useVideo();
      const length = player.duration() ?? Number.NaN;
      if (Number.isFinite(length)) setDuration(length);
      setPlayError((current) => (current === HLS_LIVE_MESSAGE ? current : null));
      applyStateRef.current();
    };
    const paintTime = (reported: number, settled = false) => {
      const length = player.duration() || 0;
      const expected = expectedPosition(partyRef.current, serverNowRef.current(), length);
      if (observe(reported, expected, settled)) setCurrent(reported);
    };
    const onTime = () => paintTime(player.currentTime() || 0);
    const noteSeekLanded = () => {
      const started = seekStartedAtRef.current;
      if (started === null) return;
      seekStartedAtRef.current = null;
      const took = (Date.now() - started) / 1000;
      if (!(took >= 0 && took <= 15)) return;
      // Média suave: um salto lento isolado não domina, mas uma fonte lenta pesa.
      seekLatencyRef.current = seekLatencyRef.current > 0 ? seekLatencyRef.current * 0.5 + took * 0.5 : took;
    };
    const onPlaying = () => {
      noteSeekLanded();
      setNeedsGesture(false);
      setPictureReady(true);
      paintTime(player.currentTime() || 0, true);
    };
    const onEnded = () => {
      playbackEnd.mark();
      if (endedSentRef.current || partyRef.current.ended) return;
      endedSentRef.current = true;
      onQueueEndedRef.current(partyRef.current.seq, player.duration() || player.currentTime() || 0);
    };
    const onSeeked = () => {
      // `seeked` confirma a chegada mesmo quando a reprodução não emite outro `playing`.
      noteSeekLanded();
      setMediaSeeking(false);
      endedSentRef.current = false;
      paintTime(player.currentTime() || 0, true);
      onBuffer();
    };
    const onSeeking = () => setMediaSeeking(true);
    const onBuffer = () => {
      const node = useVideo();
      if (node) setBufferReady(mediaBuffered(node));
    };
    player.on('loadedmetadata', onMeta);
    player.on('timeupdate', onTime);
    player.on('playing', onPlaying);
    player.on('ended', onEnded);
    player.on('seeking', onSeeking);
    player.on('seeked', onSeeked);
    player.on('progress', onBuffer);
    player.on('canplay', onBuffer);
    player.on('canplaythrough', onBuffer);
    player.on('playing', onBuffer);
    player.on('waiting', onBuffer);
    return () => {
      gone = true;
      setEngineReady(false);
      setFitVideo(null);
      if (!player.isDisposed()) player.dispose();
      playerRef.current = null;
      videoRef.current = null;
    };
  }, [observe, playbackEnd.mark]);

  useEffect(() => {
    noteRoomAnchor(party.position);
  }, [noteRoomAnchor, party.position, party.seq]);

  useEffect(() => {
    applyState();
  }, [
    party.partyId,
    party.seq,
    party.playing,
    party.position,
    party.serverTs,
    party.playbackRate,
    src,
    applyState,
  ]);

  // Aviso de quem mexeu.
  useEffect(() => {
    const prev = prevPartyRef.current;
    prevPartyRef.current = party;
    if (!prev || prev.partyId !== party.partyId || prev.seq === party.seq || party.byId === myPeerId) return;
    const who = party.byName || 'Alguém';
    if (prev.playing !== party.playing) setToast(`${who} ${party.playing ? 'retomou' : 'pausou'}`);
    else setToast(`${who} pulou para ${formatClock(party.position)}`);
    const timer = window.setTimeout(() => setToast(null), 3_000);
    return () => window.clearTimeout(timer);
  }, [party, myPeerId]);

  // Corrige deriva: velocidade de leve para atraso pequeno, salto para o grande.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const video = videoRef.current;
      const state = partyRef.current;
      if (!video || video.readyState < 1) return;
      if (needsGesture && state.playing && video.paused) return;
      followRoom(video);
    }, SYNC_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [followRoom, needsGesture]);

  useEffect(() => {
    const video = videoRef.current;
    if (!engineReady || !video) return;
    volumeGraphRef.current = createElementVolumeGraph(video);
    return () => {
      volumeGraphRef.current?.destroy();
      volumeGraphRef.current = null;
    };
  }, [engineReady]);

  useEffect(() => {
    const video = videoRef.current;
    const graph = volumeGraphRef.current;
    if (graph) {
      graph.setForceMuted(forceMuted || muted);
      graph.setGain(volume);
      void graph.resume();
      return;
    }
    if (video) {
      video.volume = Math.min(1, volume);
      video.muted = muted || forceMuted;
    }
  }, [volume, muted, forceMuted, src]);

  useEffect(() => {
    setSubtitleIndex(-1);
    setSubtitlesOpen(false);
    setAudioOpen(false);
    setFilePick(null);
    setAudioTrackIndex(-1);
    setAudioTracks([]);
    setQualityLevels([]);
    setQualityIndex(-1);
    setSettingsOpen(false);
  }, [src]);

  // O Video.js abre o arquivo e o HLS. Play, pausa e seek continuam nos efeitos da sala.
  useEffect(() => {
    const player = playerRef.current;
    const video = videoRef.current;
    if (!engineReady || !player || !video || !src) return;
    let stopped = false;
    let recoveries = 0;
    const allowLocal = isConsciousLocalUrl(src);
    const blocked = { message: '' };
    const hls = isHlsUrl(src);
    const fail = (message: string) => {
      if (stopped) return;
      cancelSeek();
      setMediaSeeking(false);
      setPlayError(message);
    };
    const failureOf = (code: number | undefined): HlsFailure => {
      if (code === 2) return 'network';
      if (code === 3) return 'media';
      return 'other';
    };
    const onRequest = (options: { uri?: string }) => {
      const uri = options.uri || '';
      if (!uri || uri.startsWith('blob:')) return options;
      const verdict = vetPlaybackUrl(uri, allowLocal);
      if (!verdict.ok) {
        blocked.message = verdict.message;
        throw new Error(verdict.message);
      }
      return options;
    };
    const vhs = partyVhs(player);
    vhs?.xhr.onRequest(onRequest);
    if (hls || src.startsWith('http://127.0.0.1:')) video.crossOrigin = 'anonymous';
    else video.removeAttribute('crossorigin');

    const publishLevels = () => {
      if (!stopped) setQualityLevels(readQualityLevels(player));
    };
    const levels = player.qualityLevels?.();
    levels?.on('addqualitylevel', publishLevels);
    const publishAudio = () => {
      if (stopped || !hls) return;
      const tracks = Array.from(player.audioTracks() as unknown as ArrayLike<{ language?: string; label?: string; enabled: boolean }>);
      const next: ReturnType<typeof listedAudio>[] = [];
      let active = -1;
      tracks.forEach((track, index) => {
        if (!track) return;
        next.push(listedAudio(track.language || 'und', track.label || ''));
        if (track.enabled) active = index;
      });
      setHlsAudioTracks(next);
      setHlsAudioIndex(active);
    };
    const publishCaptions = () => {
      if (!stopped) setHlsSubtitleTracks(manifestSubtitles(player));
    };
    player.audioTracks().addEventListener('addtrack', publishAudio);
    player.audioTracks().addEventListener('change', publishAudio);
    player.textTracks().addEventListener('addtrack', publishCaptions);
    player.textTracks().addEventListener('change', publishCaptions);
    // Algumas fontes publicam as faixas antes de os listeners serem anexados.
    publishCaptions();
    const onLoaded = () => {
      if (stopped || !hls || !hlsPlaylistIsLive(player)) return;
      player.pause();
      fail(HLS_LIVE_MESSAGE);
    };
    let promotedHls = false;
    const reloadAt = (at: number) => {
      player.error(null);
      player.src(promotedHls ? { src, type: 'application/x-mpegURL' } : partySource(src));
      player.one('loadedmetadata', () => {
        if (Number.isFinite(at) && at > 0) player.currentTime(at);
      });
    };
    const onError = () => {
      if (stopped) return;
      if (blocked.message) {
        fail(blocked.message);
        return;
      }
       const code = player.error()?.code ?? video.error?.code ?? null;
       // Addon HTTP sem extensão: o player nativo recusa a playlist. Uma tentativa como HLS resolve.
       // Matroska is not decoded by the embedded Chromium/WebView player.
       // Do not silently swallow MEDIA_ERR_SRC_NOT_SUPPORTED: leave a useful error.
       if (media.mimeType === 'video/x-matroska' && code === 4) {
         fail('Este player não consegue decodificar MKV neste dispositivo. A reprodução MKV sem conversão exige um backend nativo (por exemplo, libmpv).');
         return;
       }
       if (!hls && !promotedHls && code === 4) {
        promotedHls = true;
        player.error(null);
        player.src({ src, type: 'application/x-mpegURL' });
        return;
      }
       if (hls || promotedHls) {
         if (promotedHls && code === 4) {
           fail(filePlaybackError(4));
           return;
         }
        const failure = failureOf(code ?? undefined);
        const step = hlsRecovery(failure, recoveries);
        if (step === 'retry-network' || step === 'retry-media') {
          recoveries += 1;
          reloadAt(player.currentTime() || 0);
          return;
        }
         if (code === 4) {
           fail(HLS_UNSUPPORTED_MESSAGE);
           return;
         }
        fail(describeHlsFailure(failure));
        return;
      }
      if (allowLocal && code === 2 && recoveries < 4) {
        recoveries += 1;
        reloadAt(player.currentTime() || 0);
        return;
      }
      fail(filePlaybackError(code));
    };
    player.on('loadedmetadata', onLoaded);
    player.on('error', onError);
    setPlayError(null);
    setHlsSubtitleTracks([]);
    setHlsSubtitleIndex(-1);
    setQualityLevels([]);
    setQualityIndex(-1);
    endedSentRef.current = false;
     const sourceObj = media.mimeType
       ? { src, type: media.mimeType }
       : partySource(src);
     player.src(sourceObj);

    return () => {
      stopped = true;
      vhs?.xhr.offRequest(onRequest);
      levels?.off('addqualitylevel', publishLevels);
      player.audioTracks().removeEventListener('addtrack', publishAudio);
      player.audioTracks().removeEventListener('change', publishAudio);
      player.textTracks().removeEventListener('addtrack', publishCaptions);
      player.textTracks().removeEventListener('change', publishCaptions);
      player.off('loadedmetadata', onLoaded);
      player.off('error', onError);
      setQualityLevels([]);
      setQualityIndex(-1);
      setHlsSubtitleTracks([]);
      setHlsSubtitleIndex(-1);
      setHlsAudioTracks([]);
      setHlsAudioIndex(-1);
    };
  }, [cancelSeek, engineReady, src]);

  useEffect(() => {
    setFileTracks([]);
    if (!src || isHlsUrl(src) || !canScanAudio(src)) return;
    let cancelled = false;
    void loadFileAudioTracks(src).then((tracks) => {
      if (!cancelled) setFileTracks(tracks);
    });
    return () => { cancelled = true; };
  }, [src]);

  useEffect(() => {
    const video = videoRef.current;
    if (!engineReady || !video) return;
    const refreshAudioTracks = () => {
      const tracks = (video as HTMLVideoElement & { audioTracks?: { length: number; [index: number]: { id?: string; label?: string; language?: string; enabled: boolean } } }).audioTracks;
      if (!tracks) { setAudioTracks([]); return; }
      const next = Array.from({ length: tracks.length }, (_, index) => {
        const track = tracks[index];
        return { id: index, label: track?.label || track?.language || `Faixa ${index + 1}`, language: track?.language || '' };
      });
      setAudioTracks(next);
      const active = Array.from({ length: tracks.length }, (_, index) => tracks[index]?.enabled ? index : -1).find((index) => index >= 0) ?? -1;
      setAudioTrackIndex(active);
    };
    refreshAudioTracks();
    video.addEventListener('loadedmetadata', refreshAudioTracks);
    video.addEventListener('loadeddata', refreshAudioTracks);
    return () => {
      video.removeEventListener('loadedmetadata', refreshAudioTracks);
      video.removeEventListener('loadeddata', refreshAudioTracks);
    };
  }, [engineReady, src]);

  useEffect(() => {
    setSubtitleIndex(-1);
  }, [src]);

  useEffect(() => {
    if (!subtitleNotice) return;
    const timer = window.setTimeout(() => setSubtitleNotice(null), 5_000);
    return () => window.clearTimeout(timer);
  }, [subtitleNotice]);

  // Só a legenda escolhida é baixada. A lista inteira fica no menu, com o nome da língua.
  useEffect(() => {
    const track = subtitleIndex >= 0 ? subtitleOptions[subtitleIndex] : undefined;
    setSubtitleNotice(null);
    if (!track) {
      setRenderedSubtitles([]);
      return;
    }
    let cancelled = false;
    const objectUrls: string[] = [];
    void (async () => {
      try {
        let sourceUrl = track.url;
        let response: Response | null = null;
        if (isTauriDesktop() && !sourceUrl.startsWith('http://127.0.0.1:')) {
          // HLS e link direto não abrem sessão local: aí a legenda vem direto da fonte.
          try {
            const local = await partyLocalSubtitle(track);
            response = await fetch(local.url);
            if (response.ok) sourceUrl = local.url;
            else response = null;
          } catch {
            response = null;
          }
          if (cancelled) return;
        }
        response ??= await fetch(sourceUrl);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body = await response.text();
        let playUrl = sourceUrl;
        if (!/^\uFEFF?\s*WEBVTT(?:\s|$)/i.test(body)) {
          if (!body.includes('-->') || !/\d{2}:\d{2}:\d{2}[,.]\d{3}/.test(body)) {
            if (/\.srt(?:$|[?#])/i.test(sourceUrl)) {
              if (!cancelled) {
                setRenderedSubtitles([]);
                setSubtitleNotice(subtitleFailureNotice(track));
              }
              return;
            }
          } else {
            const cues = body.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) =>
              line.includes('-->') ? line.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2') : line,
            ).join('\n');
            const blob = new Blob([`WEBVTT\n\n${cues}\n`], { type: 'text/vtt;charset=utf-8' });
            playUrl = URL.createObjectURL(blob);
            objectUrls.push(playUrl);
          }
        }
        if (!cancelled) setRenderedSubtitles([{ ...track, url: playUrl }]);
      } catch {
        if (!cancelled) {
          setRenderedSubtitles([]);
          setSubtitleNotice(subtitleFailureNotice(track));
        }
      }
    })();
    return () => {
      cancelled = true;
      for (const url of objectUrls) URL.revokeObjectURL(url);
    };
  }, [subtitleIndex, subtitleOptions]);

  useEffect(() => {
    const player = playerRef.current;
    if (!player || !engineReady) return;
    const chosen = renderedSubtitles[0];
    if (!chosen) return;
    const added = player.addRemoteTextTrack({
      kind: 'subtitles',
      src: chosen.url,
      srclang: trackLang(chosen.lang),
      label: chosen.label || chosen.lang || 'Legenda',
      mode: 'showing',
    }, false);
    const textTrack = (added as unknown as HTMLTrackElement).track as (TextTrack & { partyExternal?: boolean }) | null;
    if (textTrack) {
      textTrack.partyExternal = true;
      textTrack.mode = 'showing';
    }
    return () => {
      player.removeRemoteTextTrack(added);
    };
  }, [engineReady, renderedSubtitles]);

  useEffect(() => {
    // Uma nova fonte é uma nova sessão de reprodução: nenhum estado do filme anterior
    // (posição, duração, buffer ou seek pendente) pode contaminar a prontidão desta.
    cancelSeek();
    setDuration(0);
    setCurrent(0);
    setLoadedSrc(null);
    setPictureReady(false);
    setBufferReady(false);
    setMediaSeeking(false);
    setNeedsGesture(false);
    setPlayError(null);
    endedSentRef.current = false;
    lastSeekAtRef.current = 0;
    seekStartedAtRef.current = null;
    seekLatencyRef.current = 0;
  }, [src, cancelSeek]);

  useEffect(() => {
    const video = videoRef.current;
    if (!engineReady || !video) return;
    const mark = () => setBufferReady(mediaBuffered(video));
    mark();
    video.addEventListener('progress', mark);
    video.addEventListener('canplay', mark);
    video.addEventListener('loadedmetadata', mark);
    video.addEventListener('timeupdate', mark);
    video.addEventListener('waiting', mark);
    video.addEventListener('seeked', mark);
    video.addEventListener('stalled', mark);
    video.addEventListener('playing', mark);
    video.addEventListener('canplaythrough', mark);
    video.addEventListener('loadeddata', mark);
    return () => {
      video.removeEventListener('progress', mark);
      video.removeEventListener('canplay', mark);
      video.removeEventListener('loadedmetadata', mark);
      video.removeEventListener('timeupdate', mark);
      video.removeEventListener('waiting', mark);
      video.removeEventListener('seeked', mark);
      video.removeEventListener('stalled', mark);
      video.removeEventListener('playing', mark);
      video.removeEventListener('canplaythrough', mark);
      video.removeEventListener('loadeddata', mark);
    };
  }, [engineReady, src]);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === wrapRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const playbackReady = Boolean(src) && !openingLabel && duration > 0 && bufferReady;
  // Depois do primeiro carregamento deste vídeo, recarregar (salto, buffer) não tira
  // os controles nem volta à tela de abertura: só aparece o indicador de carregamento.
  useEffect(() => {
    if (playbackReady) setLoadedSrc(src);
  }, [playbackReady, src]);
  const controlsReady = playbackReady || (Boolean(src) && !openingLabel && loadedSrc === src && duration > 0);

  // Torrent no desktop: enquanto carrega, mostra peers e progresso em vez de só girar.
  const [localStatus, setLocalStatus] = useState<{ status: PartyLocalStatus | null; waitedMs: number } | null>(null);
  const watchLocal = !playbackReady && !playError && src.startsWith('http://127.0.0.1:');
  useEffect(() => {
    setLocalStatus(null);
    if (!watchLocal) return;
    const startedAt = Date.now();
    let stopped = false;
    const poll = async () => {
      const status = await partyLocalStatus(src);
      if (!stopped) setLocalStatus({ status, waitedMs: Date.now() - startedAt });
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1_000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [watchLocal, src]);
  const localCopy = localStatus ? localStatusCopy(localStatus.status, localStatus.waitedMs) : null;
  // Prontidão para a sala: o play de todos espera este vídeo carregar. Com erro no
  // player não há o que esperar: sai da lista (null) em vez de travar a sessão.
  // Prontidão da sessão é diferente de buffer momentâneo: seek e rebuffer não
  // devem recolocar um participante na lista de quem ainda nem abriu o filme.
  const reportedReady: boolean | null = playError ? null : controlsReady;
  // O servidor pode perder um aviso (anti-flood, ou listas zeradas na troca de fonte).
  // Quando o estado que ele mostra para mim não bate com o meu, o aviso é reenviado.
  const serverAgrees = partyReadyAgrees(party, myPeerId, reportedReady);
  useEffect(() => {
    onReadyChange?.(party.partyId, reportedReady);
  }, [onReadyChange, party.partyId, reportedReady, serverAgrees]);
  // Saiu do player: não segura mais ninguém.
  useEffect(() => () => onReadyChange?.(party.partyId, null), [onReadyChange, party.partyId]);
  const waitingLabel = partyReadyWaitLabel(party);
  const waitingForPeers = waitingLabel !== null;
  const gate = usePartyToggleGate(canSteer);
  const takeToggle = gate.take;
  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video || !controlsReady) return;
    if (partyRef.current.ended || playbackEnd.localRef.current) {
      if (!canStart || waitingForPeers || !takeToggle()) return;
      playbackEnd.beginReplay();
      endedSentRef.current = false;
      commitSeekTime(0);
      video.currentTime = 0;
      tryPlay();
      onControl(true, 0);
      return;
    }
    const next = !partyRef.current.playing;
    if (next ? (!canStart || waitingForPeers) : !canSteer) return;
    if (!takeToggle()) return;
    if (next) tryPlay();
    else video.pause();
    onControl(next, video.currentTime);
  }, [canStart, canSteer, commitSeekTime, controlsReady, onControl, playbackEnd.localRef, takeToggle, tryPlay, waitingForPeers]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && (subtitlesOpen || audioOpen)) {
        setSubtitlesOpen(false);
        setAudioOpen(false);
        return;
      }
      // Escondida pelo PET, a Room não reage ao Space da interface visível.
      if (hidden) return;
      if (event.code !== 'Space') return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable || target.closest('[role="dialog"]'))) return;
      event.preventDefault();
      togglePlay();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, subtitlesOpen, audioOpen, hidden]);

  const commitSeek = (value: number) => {
    const video = videoRef.current;
    if (!video || !canSteer || !Number.isFinite(value)) {
      cancelSeek();
      return;
    }
    const target = Math.max(0, Number.isFinite(video.duration) && video.duration > 0
      ? Math.min(value, video.duration)
      : value);
    if (Math.abs(video.currentTime - target) < 0.05) {
      cancelSeek();
      return;
    }
    commitSeekTime(target);
    markSeek();
    endedSentRef.current = false;
    video.currentTime = target;
    onControl(partyRef.current.playing, target);
  };

  const shown = displayedPlaybackTime(current, null, isSeeking ? pendingSeekTime : null);
  const effectiveMuted = muted || forceMuted;
  const watchCopy = splitWatchTitle(party.source.title);
  const showOpening = !controlsReady && !playError &&
    (Boolean(openingLabel) || Boolean(src));
  const showPausedInfo = !party.playing && !showOpening && !needsGesture && !playbackEnd.showing;
  const showChrome = !chromeIdle || chromeHeld || isSeeking || !party.playing || settingsOpen || speedOpen || audioOpen || subtitlesOpen || Boolean(playError);
  const playbackRate = party.playbackRate ?? 1;
  const playbackLocked = party.playing ? !canSteer : (!canStart || waitingForPeers);
  const elementAudio = audioTracks.map((track) => listedAudio(track.language, track.label));
  const shownAudio = fileTracks.length ? fileTracks : hlsAudioTracks.length ? hlsAudioTracks : elementAudio;
  const audioIndex = fileTracks.length
    ? (filePick ?? Math.max(0, fileTracks.findIndex((track) => track.isDefault)))
    : hlsAudioTracks.length
      ? Math.max(0, hlsAudioIndex)
      : Math.max(0, audioTrackIndex);
  const audioLabel = shownAudio.length ? audioTrackLines(shownAudio[Math.min(audioIndex, shownAudio.length - 1)]!).title : 'Áudio';

  const chooseAudio = (index: number) => {
    if (index === audioIndex) return;
    const nativeTracks = (videoRef.current as (HTMLVideoElement & { audioTracks?: { length: number; [index: number]: { enabled: boolean } } }) | null)?.audioTracks;
    if (fileTracks.length) {
      // O WebView2 (flag AudioVideoTracks) troca a faixa na hora, sem recarregar.
      // A lista do navegador segue a ordem do arquivo; só confia nela com a mesma contagem.
      if (nativeTracks && nativeTracks.length === fileTracks.length && nativeTracks.length > 1) {
        for (let trackIndex = 0; trackIndex < nativeTracks.length; trackIndex += 1) nativeTracks[trackIndex]!.enabled = trackIndex === index;
        setFilePick(index);
        return;
      }
      const flags = audioSwitchFlags(fileTracks, index);
      if (!flags) return;
      const player = playerRef.current;
      void partyLocalAudioFlags(flags).then(() => {
        setFilePick(index);
        if (!player) return;
        // Preserva query params do gateway (token, sessão e demais opções).
        // Ao abrir a nova variante, o relógio da sala escolhe a posição autoritativa;
        // não reaplicamos um currentTime capturado antes do reload.
        const nextUrl = new URL(src, window.location.href);
        nextUrl.searchParams.set('a', String(index));
        const source = nextUrl.toString();
        const type = media.mimeType || partySource(src).type;
        player.one('loadedmetadata', () => applyStateRef.current());
        player.src(type ? { src: source, type } : { src: source });
      }).catch(() => undefined);
      return;
    }
    if (hlsAudioTracks.length) {
      const player = playerRef.current;
      if (player) selectAudioTrack(player, index);
      setHlsAudioIndex(index);
      return;
    }
    if (!nativeTracks) return;
    for (let trackIndex = 0; trackIndex < nativeTracks.length; trackIndex += 1) nativeTracks[trackIndex]!.enabled = trackIndex === index;
    setAudioTrackIndex(index);
  };

  return (
    <div
      ref={wrapRef}
      onMouseMove={armChrome}
      onMouseLeave={() => {
        setChromeHeld(false);
        setChromeIdle(true);
      }}
      className={`relative h-full w-full overflow-hidden bg-black ${showChrome ? '' : 'cursor-none'}`}
    >
      <SessionPlayerHeader
        title={partyEventTitle(party)}
        onBack={onLeave}
        canEnd={canEnd}
        onEnd={onEnd}
        actions={topActions}
        hidden={fullscreen}
      />
      <div className="absolute inset-0">
        {cinema?.background && !pictureReady && (
          <img src={cinema.background} alt="" referrerPolicy="no-referrer" className="pointer-events-none absolute inset-0 h-full w-full object-cover" />
        )}
        <div
          ref={mountRef}
          onClick={() => {
            if (controlsReady) togglePlay();
          }}
          className={`party-videojs-mount relative z-[1] h-full w-full bg-black ${controlsReady && !playbackLocked ? 'cursor-pointer' : ''}`}
        />

        {showOpening && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-black/45 px-8 text-center">
            {cinema?.logo ? (
              <img src={cinema.logo} alt="" referrerPolicy="no-referrer" className="max-h-40 max-w-md object-contain" />
            ) : (
              <p className="max-w-xl text-hero font-bold text-white">{watchCopy.title}</p>
            )}
            {(localCopy || openingLabel) && (
              <p
                role="status"
                className={`max-w-md text-label ${localCopy?.stalled ? 'text-amber-200' : 'text-white/80'}`}
              >
                {localCopy?.line ?? openingLabel}
              </p>
            )}
          </div>
        )}

        {showPausedInfo && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/80 via-black/35 to-transparent px-6 pb-28 pt-6">
            {cinema?.logo ? (
              <img src={cinema.logo} alt="" referrerPolicy="no-referrer" className="max-h-16 max-w-xs object-contain object-left" />
            ) : null}
            {watchCopy.kicker ? <p className="mt-2 text-label font-semibold text-white">{watchCopy.kicker}</p> : null}
            <p className="text-title font-bold text-white">{watchCopy.title}</p>
            {cinema?.description ? <p className="mt-1 max-w-xl text-label leading-relaxed text-white/75 line-clamp-3">{cinema.description}</p> : null}
          </div>
        )}

        {needsGesture && playbackReady && !playError && (
          <button
            type="button"
            onClick={() => {
              applyState();
              tryPlay();
            }}
            className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-black/60 text-on-surface"
          >
            <Icon name="play_arrow" size={48} />
            <span className="text-body font-semibold">Toque para entrar na sincronia</span>
          </button>
        )}

        {playError && <PlayerErrorState message={playError} />}

        {audioOpen && Boolean(src) && (
          <div className="absolute inset-0 z-30 flex items-end justify-center p-3" onClick={() => setAudioOpen(false)}>
            <div
              role="dialog"
              aria-label="Áudio"
              onClick={(event) => event.stopPropagation()}
              className="w-full max-w-md overflow-hidden rounded-2xl border border-line bg-surface/95 p-4 shadow-modal"
            >
              <PartyAudioMenu
                tracks={shownAudio}
                selectedIndex={audioIndex}
                onSelect={chooseAudio}
                onClose={() => setAudioOpen(false)}
              />
            </div>
          </div>
        )}

        {subtitlesOpen && subtitleOptions.length > 0 && (
          <div className="absolute inset-x-0 bottom-24 top-0 z-40" onClick={() => setSubtitlesOpen(false)}>
            <div className="absolute inset-x-3 bottom-0 top-3 flex items-end justify-center">
              <div
                role="dialog"
                aria-label="Legendas"
                onClick={(event) => event.stopPropagation()}
                className="h-[min(24rem,100%)] w-full max-w-3xl overflow-hidden rounded-2xl border border-line bg-surface/95 p-4 shadow-modal"
              >
                <PartySubtitleMenu
                  tracks={subtitleOptions}
                  selectedIndex={subtitleIndex}
                  onSelect={setSubtitleIndex}
                  onClose={() => setSubtitlesOpen(false)}
                />
              </div>
            </div>
          </div>
        )}

        {playbackEnd.showing && (
          <PartyPlaybackEnded
            canReplay={canStart && !waitingForPeers}
            canNext={Boolean(onNext)}
            onReplay={togglePlay}
            onNext={onNext}
          />
        )}

        {subtitleNotice && (
          <div role="status" className="absolute left-1/2 top-40 z-20 -translate-x-1/2 rounded-xl border border-primary/30 bg-surface/95 px-3 py-2 text-label text-on-surface shadow-modal">
            {subtitleNotice}
          </div>
        )}
        {toast && (
          <div role="status" className="absolute left-1/2 top-28 z-20 -translate-x-1/2 rounded-xl border border-primary/30 bg-surface/95 px-3 py-2 text-label text-on-surface shadow-modal">
            {toast}
          </div>
        )}
      </div>

      {(Boolean(openingLabel) || Boolean(src)) && (!playbackReady || mediaSeeking) && !playError && (
        <div className="pointer-events-none absolute bottom-4 right-4 z-30 text-white/90" role="status" aria-label="Carregando o vídeo">
          <Icon name="progress_activity" size={24} className="animate-spin" />
        </div>
      )}

      {controlsReady && !playError && (
      <div
        onMouseEnter={() => setChromeHeld(true)}
        onMouseLeave={() => setChromeHeld(false)}
        onFocus={() => setChromeHeld(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setChromeHeld(false);
        }}
        className={`player-chrome player-scrim absolute inset-x-0 bottom-0 z-30 transition-opacity duration-medium ${
          showChrome ? 'is-open opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        <PlayerControlsBar
          playing={party.playing}
          onTogglePlay={togglePlay}
          currentTime={shown}
          duration={duration}
          showFit
          fitVideo={fitVideo}
          play={controlsReady ? (
            <PartyPlayToggle
              playing={party.playing}
              cooldownLeft={playbackLocked ? 0 : gate.left}
              onToggle={togglePlay}
              disabled={playbackLocked}
              disabledLabel={waitingLabel ?? 'Só o anfitrião ou um administrador controla o play/pause'}
            />
          ) : (
            <button
              type="button"
              disabled
              aria-label="Carregando o vídeo"
              className="inline-flex h-9 w-9 shrink-0 cursor-not-allowed items-center justify-center rounded-full text-white/90"
            >
              <Icon name="progress_activity" size={20} className="animate-spin" />
            </button>
          )}
          seek={{
            value: shown,
            max: duration || 0,
            disabled: !duration || !canSteer,
            label: canSteer ? 'Posição do vídeo' : 'Posição do vídeo (só quem criou a sessão avança ou volta)',
            onPreview: previewSeek,
            onCommit: commitSeek,
          }}
          volume={{
            muted: effectiveMuted,
            value: volume,
            gainMax: STREAM_VIEWER_GAIN_MAX,
            label: 'Volume (só para você)',
            muteLabel: 'Silenciar (só para você)',
            unmuteLabel: 'Ligar o som (só para você)',
            onToggleMute: () => setMuted((value) => !value),
            onChange: (next) => {
              setVolume(next);
              setMuted(false);
              saveVolume(next);
            },
          }}
          fullscreen={{
            active: fullscreen,
            onToggle: () => {
              if (document.fullscreenElement) void document.exitFullscreen();
              else void wrapRef.current?.requestFullscreen();
            },
          }}
    showMute={false}
          extras={(
            <>
        <div className="relative shrink-0">
          <PlayerButton
            icon="closed_caption"
            label={
              subtitleIndex >= 0
                ? `Legendas: ${subtitleLanguageName(subtitleOptions[subtitleIndex]?.lang ?? '')}`
                : hlsSubtitleIndex >= 0
                  ? `Legendas: ${hlsSubtitleTracks.find((track) => track.index === hlsSubtitleIndex)?.label ?? 'Ativadas'}`
                  : 'Legendas'
            }
            variant={subtitlesOpen || subtitleIndex >= 0 || hlsSubtitleIndex >= 0 ? 'active' : 'ghost'}
            onClick={() => {
              setAudioOpen(false);
              setSettingsOpen(false);
              setSpeedOpen(false);
              setSubtitlesOpen((open) => !open);
            }}
          />
          {subtitlesOpen && subtitleOptions.length === 0 && hlsSubtitleTracks.length > 0 && (
            <div className="absolute bottom-12 right-0 z-30 grid min-w-44 gap-1 rounded-xl border border-line bg-surface p-2 shadow-modal">
              <button type="button" onClick={() => { const player = playerRef.current; if (player) selectManifestSubtitle(player, -1); setHlsSubtitleIndex(-1); setSubtitlesOpen(false); }} className={`rounded-lg px-3 py-2 text-left text-label hover:bg-surface-container ${hlsSubtitleIndex < 0 ? 'bg-primary-container text-on-primary-container' : 'text-on-surface'}`}>Desativadas</button>
              {hlsSubtitleTracks.map((track) => (
                <button key={track.index} type="button" onClick={() => { const player = playerRef.current; if (player) selectManifestSubtitle(player, track.index); setHlsSubtitleIndex(track.index); setSubtitlesOpen(false); }} className={`rounded-lg px-3 py-2 text-left text-label hover:bg-surface-container ${hlsSubtitleIndex === track.index ? 'bg-primary-container text-on-primary-container' : 'text-on-surface'}`}>{track.label}</button>
              ))}
            </div>
          )}
          {subtitlesOpen && subtitleOptions.length === 0 && hlsSubtitleTracks.length === 0 && (
            <div role="status" className="absolute bottom-12 right-0 z-30 min-w-44 rounded-xl border border-line bg-surface px-3 py-2 text-label text-on-surface-variant shadow-modal">
              Nenhuma legenda disponível
            </div>
          )}
        </div>
        {Boolean(src) && (
          <Button
            variant={audioOpen ? 'primary' : 'secondary'}
            size="sm"
            icon="volume_up"
            iconRight="expand_more"
            aria-expanded={audioOpen}
            aria-haspopup="dialog"
            onClick={() => {
              setSubtitlesOpen(false);
              setSettingsOpen(false);
              setSpeedOpen(false);
              setAudioOpen((open) => !open);
            }}
          >
            <span className="block max-w-[9.5rem] truncate">{audioLabel}</span>
          </Button>
        )}
        {qualityLevels.length > 1 && (
          <div className="relative shrink-0">
            <PlayerButton icon="settings" label="Qualidade" variant={settingsOpen ? 'active' : 'ghost'} onClick={() => { setSubtitlesOpen(false); setAudioOpen(false); setSettingsOpen((open) => !open); }} />
            {settingsOpen && (
              <div className="absolute bottom-12 right-0 z-30 grid min-w-56 gap-3 rounded-xl border border-line bg-surface p-3 shadow-modal">
                <label className="grid gap-1 text-caption text-on-surface-variant">Qualidade
                  <Select size="sm" placement="top" value={String(qualityIndex)} options={[{ value: '-1', label: 'Automática' }, ...qualityLevels.map((level) => ({ value: String(level.index), label: level.label }))]} onChange={(value) => {
                    const next = Number(value);
                    const player = playerRef.current;
                    if (player) selectQualityLevel(player, next);
                    setQualityIndex(next);
                  }} />
                </label>
              </div>
            )}
          </div>
        )}
        {canSteer && <div className="relative shrink-0">
          <Button variant={speedOpen ? 'secondary' : 'ghost'} size="sm" onClick={() => setSpeedOpen((open) => !open)}>{playbackRate}x</Button>
          {speedOpen && (
            <div className="absolute bottom-12 right-0 z-30 grid min-w-28 gap-1 rounded-xl border border-line bg-surface p-2 shadow-modal">
              {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((rate) => (
                <button key={rate} type="button" onClick={() => { setSpeedOpen(false); onControl(partyRef.current.playing, videoRef.current?.currentTime ?? current, rate); }} className={`rounded-lg px-3 py-2 text-left text-label hover:bg-surface-container ${playbackRate === rate ? 'bg-primary-container text-on-primary-container' : 'text-on-surface'}`}>{rate}x{playbackRate === rate ? ' · atual' : ''}</button>
              ))}
            </div>
          )}
        </div>}
        {onOpenEpisodes && (
          <PlayerButton icon="layers" label="Episódios" variant="ghost" onClick={onOpenEpisodes} />
        )}
        {onOpenSources && (
          <PlayerButton icon="cloud" label="Fontes" variant="ghost" onClick={onOpenSources} />
        )}
        {onNext && (
          <PlayerButton icon="skip_next" label="Próximo da fila" variant="ghost" onClick={onNext} />
        )}
            </>
          )}
        />
      </div>
      )}
    </div>
  );
}

function canScanAudio(url: string): boolean {
  if (!url || url.startsWith('blob:')) return false;
  try {
    const parsed = new URL(url, window.location.href);
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.origin === window.location.origin;
  } catch {
    return false;
  }
}

function listedAudio(lang: string, name: string): FileAudioTrack {
  return { lang: lang || 'und', name, codec: '', channels: 0, isDefault: false, enabledAt: null, defaultAt: null };
}

function trackLang(lang: string): string {
  return /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$/.test(lang) ? lang : 'und';
}

/**
 * Torrents/streams da Watch Party usam o gateway local do cliente. No Windows desktop,
 * o libmpv consome essa URL; o player WebView2 permanece como fallback para as demais fontes.
 */
export default function PartyPlayer(props: PartyPlayerProps) {
  const [nativeFallback, setNativeFallback] = useState(false);
  const useNativeMpv =
    isTauriDesktop() &&
    /Windows/i.test(navigator.userAgent) &&
    props.party.source.kind === 'stream' &&
    props.src.startsWith('http://127.0.0.1:');

  useEffect(() => {
    setNativeFallback(false);
  }, [props.party.partyId, props.src]);

  if (useNativeMpv && !nativeFallback) {
    return <NativeMpvPartyPlayer {...props} onFallback={() => setNativeFallback(true)} />;
  }

  return <PartyVideoJsPlayer {...props} />;
}
