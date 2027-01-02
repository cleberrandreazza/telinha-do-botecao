import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { browserFullscreenMode, toggleFullscreen as toggleFullscreenFor } from '../lib/fullscreen';
import 'video.js/dist/video-js.css';
import { SEEK_THRESHOLD_S, expectedPosition, formatClock, guardCorrectionSeek, planBufferedPlayback, spansFromBuffered } from '../lib/party/partyClock';
import { displayedPlaybackTime } from '../lib/party/pendingSeek';
import { usePendingSeek } from '../lib/party/usePendingSeek';
import { audioSwitchFlags, audioTrackLines, loadFileAudioTracks, originalAudioIndex, type FileAudioTrack } from '../lib/party/audioTracks';
import { audioRoute, isConvertibleSource, playablePosition } from '../lib/party/convertedAudio';
import { useConvertedAudio } from '../hooks/useConvertedAudio';
import { partyLocalAudioFlags, partyLocalStatus, partyLocalSubtitle, partyTorrentSubtitles } from '../lib/party/partyLocal';
import { localStatusCopy, type PartyLocalStatus } from '../lib/party/localStatus';
import { isBrazilianPortuguese, listedSubtitles, preferredSubtitleIndex, presentSubtitles, subtitleFailureNotice, subtitleLanguageName } from '../lib/party/subtitleLabels';
import { loadSubtitleStyle, saveSubtitleStyle, videojsSubtitleStyle } from '../lib/party/subtitleStyle';
import { SUBTITLE_OFFSET_FINE, applyCueTiming, nextSubtitleOffset, type ShiftableCue } from '../lib/party/subtitleOffset';
import { loadSubtitleAutoSyncPref, parseSubtitleCues, saveSubtitleAutoSyncPref, voiceBandDb } from '../lib/party/subtitleAutoSync';
import { useSubtitleAutoSync } from '../hooks/useSubtitleAutoSync';
import { useTranslatedSubtitle } from '../hooks/useTranslatedSubtitle';
import { useEmbeddedSubtitle, useEmbeddedSubtitleTracks } from '../hooks/useEmbeddedSubtitle';
import { embeddedTrackNumber, followChosen, isPartialOption, isEmbeddedSubtitleUrl } from '../lib/party/embeddedSubtitles';
import { toSrt } from '../lib/party/subtitleTranslation';
import { isLinuxDesktop, isTauriDesktop } from '../lib/utils';
import { partyEventTitle } from '../lib/party/partyPoster';
import { splitWatchTitle } from '../lib/party/titleShape';
import type { PartyMedia, PartyState, PartySubtitle } from '../lib/party/partyTypes';
import { TRANSLATED_SUBTITLE_URL } from '../lib/party/nativeMpvTracks';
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
import { SessionPlayerHeader } from './PartySessionExit';
import { PartyBarExtras, PartyPlayerSheet, PartyPlayerSpinner, usePartyPlayerKeys, type PartyMenu } from './PartyPlayerMenus';
import { useVideoFit } from './ui/VideoFitButton';
import { PartyQueueButton, PartyWaitingPeople, partyPlayerClass, usePartySessionUi } from './PartySessionUi';
import Icon from './ui/Icon';
import { PlayerButton } from './StreamControls';
import PartyPlayToggle from './PartyPlayToggle';
import PartyPlaybackEnded, { usePlaybackFinished } from './PartyPlaybackEnded';
import { usePartyToggleGate } from '../lib/party/partySteer';
import { partyReadyAgrees, partyReadyWaitLabel } from '../lib/party/partyReady';
import { startPartyEntry, stepPartyEntry } from '../lib/party/partyEntry';
import { PartyOpeningScene } from './PartyOpeningScene';
import PartyAudioMenu from './PartyAudioMenu';
import PartySubtitleMenu from './PartySubtitleMenu';
import NativeMpvPartyPlayer from './NativeMpvPartyPlayer';
import { partyLog } from '../lib/party/partyLog';
import { usePlayerChrome } from '../hooks/usePlayerChrome';

const VOLUME_KEY = 'botecao-party-volume';
/** `subtitleIndex` da traduzida neste PC: fora da lista, para a lista poder crescer sem trocá-la. */
const TRANSLATED_INDEX = -2;
const SYNC_INTERVAL_MS = 500;
/** Durante a entrada o passo é curto: o play sai junto com o relógio da sala. */
const ENTRY_INTERVAL_MS = 50;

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
  /** Ajuste achado para uma legenda baixada (player nativo). */
  onSubtitleTiming?: (partyId: string, timing: { url: string; offset: number; scale: number }) => void;
  onQueueEnded: (expectedSeq: number, position: number) => void;
  onLeave: () => void;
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
  onSubtitleTiming,
  onQueueEnded,
  onLeave,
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
  /** Sincronia local da legenda externa (s). Positivo = aparece depois. */
  const [subtitleOffset, setSubtitleOffset] = useState(0);
  /** Escala de framerate (1 = normal), só a sincronia automática muda. */
  const [subtitleScale, setSubtitleScale] = useState(1);
  const [autoSyncPref, setAutoSyncPref] = useState(loadSubtitleAutoSyncPref);
  const [autoSyncPaused, setAutoSyncPaused] = useState(false);
  const [subtitleStyle, setSubtitleStyle] = useState(loadSubtitleStyle);
  const subtitleTimingRef = useRef({ offset: 0, scale: 1 });
  subtitleTimingRef.current = { offset: subtitleOffset, scale: subtitleScale };
  const subtitleTrackRef = useRef<TextTrack | null>(null);
  const cueOriginalsRef = useRef(new WeakMap<ShiftableCue, { start: number; end: number }>());
  // Tradução e legendas do arquivo: no Windows é do player nativo; aqui, só do app Linux, no gateway.
  const translationSrc = isLinuxDesktop() && party.source.kind === 'stream' && src.startsWith('http://127.0.0.1:') ? src : '';
  const embeddedTracks = useEmbeddedSubtitleTracks(translationSrc);
  const subtitleOptions = useMemo(
    () => presentSubtitles(listedSubtitles([...(embeddedTracks ?? []), ...media.subtitles])),
    [embeddedTracks, media.subtitles],
  );
  const embeddedTrack = subtitleIndex >= 0 ? embeddedTrackNumber(subtitleOptions[subtitleIndex]?.url ?? '') : null;
  const embeddedCues = useEmbeddedSubtitle({
    src: embeddedTrack !== null ? translationSrc : '',
    track: embeddedTrack,
    read: () => {
      const video = videoRef.current;
      if (!video || !(video.duration > 0)) return null;
      return { position: video.currentTime, duration: video.duration };
    },
  });
  const originalLang = party.source.kind === 'stream' ? party.source.originalLang : undefined;
  const [translatedUrl, setTranslatedUrl] = useState<string | null>(null);
  const [embeddedUrl, setEmbeddedUrl] = useState<string | null>(null);
  const [bundledSubtitles, setBundledSubtitles] = useState<{ src: string; items: PartySubtitle[] } | null>(null);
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
  const videoFit = useVideoFit(fitVideo);
  const [pictureReady, setPictureReady] = useState(false);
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

  // Entrada na sala: até alinhar com o relógio dela, o vídeo fica parado sob a tela de abertura.
  const [enteredSrc, setEnteredSrc] = useState<string | null>(null);
  const enteredSrcRef = useRef<string | null>(null);
  const srcRef = useRef(src);
  srcRef.current = src;
  const entryRef = useRef({ src: '', state: startPartyEntry(0) });
  const gestureEntryRef = useRef(false);
  const entered = Boolean(src) && enteredSrc === src;
  const restartEntry = useCallback(() => {
    entryRef.current = { src: srcRef.current, state: startPartyEntry(Date.now(), seekLatencyRef.current * 1.3) };
    enteredSrcRef.current = null;
    setEnteredSrc(null);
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
    if (decision.action === 'resync') {
      restartEntry();
      return;
    }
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
  }, [holdRoomSync, markSeek, observe, playbackEnd.localRef, restartEntry, serverNow, tryPlay]);

  /** Um passo da entrada. Devolve `true` quando a sincronia normal já pode assumir. */
  const enterRoom = useCallback((video: HTMLVideoElement): boolean => {
    const current = srcRef.current;
    if (enteredSrcRef.current === current) return true;
    if (entryRef.current.src !== current) entryRef.current = { src: current, state: startPartyEntry(Date.now()) };
    const room = partyRef.current;
    const { state, step } = stepPartyEntry(entryRef.current.state, {
      now: Date.now(),
      playing: room.playing,
      ended: Boolean(room.ended),
      expected: expectedPosition(room, serverNow(), video.duration),
      currentTime: video.currentTime,
      duration: video.duration,
      spans: spansFromBuffered(video.buffered),
      seeking: video.seeking,
      readyState: video.readyState,
      baseRate: room.playbackRate ?? 1,
    });
    entryRef.current.state = state;
    if (step.action === 'enter') {
      partyLog('entrada na sala', { alinhado: step.aligned, saltos: state.seeks, ms: Date.now() - state.startedAt });
      enteredSrcRef.current = current;
      setEnteredSrc(current);
      return true;
    }
    if (!video.paused) video.pause();
    if (step.action === 'seek') {
      markSeek();
      video.currentTime = step.to;
    }
    return false;
  }, [markSeek, serverNow]);

  const applyState = useCallback(() => {
    const video = videoRef.current;
    if (!video || video.readyState < 1) return;
    if (enterRoom(video)) followRoom(video);
  }, [enterRoom, followRoom]);

  useEffect(() => {
    if (!src || entered) return;
    const timer = window.setInterval(() => applyStateRef.current(), ENTRY_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [src, entered]);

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
      if (enteredSrcRef.current !== srcRef.current) return;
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

  // Faixa que o Chromium do Linux não toca: o som sai do <audio> convertido e o vídeo fica mudo.
  const elementAudio = audioTracks.map((track) => listedAudio(track.language, track.label));
  const shownAudio = fileTracks.length ? fileTracks : hlsAudioTracks.length ? hlsAudioTracks : elementAudio;
  const audioIndex = fileTracks.length
    ? (filePick ?? Math.max(0, fileTracks.findIndex((track) => track.isDefault)))
    : hlsAudioTracks.length
      ? Math.max(0, hlsAudioIndex)
      : Math.max(0, audioTrackIndex);
  const route = fileTracks.length ? audioRoute(fileTracks, audioIndex) : null;
  const convertedTrack = route?.kind === 'converted' && isLinuxDesktop() && isConvertibleSource(src) ? route.track : null;
  const convertedAudio = useConvertedAudio({
    enabled: isLinuxDesktop(),
    video: fitVideo,
    src,
    track: convertedTrack,
    volume,
    muted: muted || forceMuted,
  });

  useEffect(() => {
    const video = videoRef.current;
    const graph = volumeGraphRef.current;
    const silent = forceMuted || muted || convertedTrack !== null;
    if (graph) {
      graph.setForceMuted(silent);
      graph.setGain(volume);
      void graph.resume();
      return;
    }
    if (video) {
      video.volume = Math.min(1, volume);
      video.muted = silent;
    }
  }, [volume, muted, forceMuted, src, convertedTrack]);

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
      partyLog('player do navegador: erro', { error: message, hls }, 'error');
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

  /** O áudio deste vídeo já foi escolhido (o original, sozinho, ou outro pela pessoa). */
  const audioChosenRef = useRef(false);
  useEffect(() => {
    setSubtitleIndex(-1);
    subtitleChosenRef.current = false;
    audioChosenRef.current = false;
  }, [src]);

  /** A pessoa já escolheu a legenda neste vídeo (inclusive "Desativadas"): nada entra sozinho. */
  const subtitleChosenRef = useRef(false);
  const chooseSubtitle = useCallback((index: number) => {
    subtitleChosenRef.current = true;
    setSubtitleIndex(index);
  }, []);
  // Legenda pt-BR entra sozinha; sem pt-BR, fica sem legenda (não cai para inglês).
  // Legendas que chegam depois (pelo hash) também valem, enquanto a pessoa não escolher.
  const preferredSubtitle = preferredSubtitleIndex(subtitleOptions.map((option) => (isPartialOption(option) ? { lang: 'und' } : option)));
  useEffect(() => {
    if (!translationSrc) return;
    let stopped = false;
    void partyTorrentSubtitles(translationSrc).then((items) => {
      if (!stopped) setBundledSubtitles({ src: translationSrc, items });
    });
    return () => { stopped = true; };
  }, [translationSrc]);
  const bundledItems = translationSrc && bundledSubtitles?.src === translationSrc ? bundledSubtitles.items : null;
  const translation = useTranslatedSubtitle({
    // Como no Windows: com pt-BR no próprio arquivo, não traduz.
    enabled: Boolean(translationSrc) && engineReady && duration > 0 && bundledItems !== null && embeddedTracks !== null
      && !embeddedTracks.some((track) => !isPartialOption(track) && isBrazilianPortuguese(track.lang, track.label)),
    wanted: subtitleIndex === TRANSLATED_INDEX,
    src: translationSrc,
    instance: translationSrc,
    external: media.subtitles,
    bundled: bundledItems ?? [],
    room: party.subtitleTiming ?? null,
    locked: null,
    followRoom: !autoSyncPaused,
    // Ouvir o áudio adiantado é do mpv; aqui a sincronia escuta durante o filme.
    mayListen: () => false,
    onRetimed: () => {
      if (subtitleIndex !== TRANSLATED_INDEX) return;
      setSubtitleOffset(0);
      setSubtitleScale(1);
    },
    read: () => {
      const video = videoRef.current;
      if (!video || !(video.duration > 0)) return null;
      const position = video.currentTime;
      const ahead = spansFromBuffered(video.buffered).find((span) => span.start <= position + 0.5 && span.end > position);
      return { position, duration: video.duration, ready: ahead?.end ?? position };
    },
    publish: async (srt) => {
      const text = srt.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
      const url = URL.createObjectURL(new Blob([`WEBVTT\n\n${text}`], { type: 'text/vtt;charset=utf-8' }));
      setTranslatedUrl(url);
      return url;
    },
    onPublished: () => undefined,
    onStale: () => undefined,
  });
  const translatedOption = translationSrc && translation.source ? {
    lang: 'pob',
    label: 'Português (Brasil)',
    url: TRANSLATED_SUBTITLE_URL,
    translated: [
      translation.source.kind === 'embedded' ? 'Do inglês do arquivo' : translation.source.bundled ? 'Do inglês que veio com o vídeo' : 'Do inglês do OpenSubtitles',
      translation.progress !== null ? `baixando o tradutor (só na primeira vez) ${translation.progress}%`
        : translation.state === 'installing' || translation.state === 'working' ? 'traduzindo…'
          : translation.state === 'failed' ? 'não funcionou, tentando de novo' : '',
    ].filter(Boolean).join(' · '),
  } : null;
  // Cada trecho traduzido é um arquivo novo no lugar do anterior.
  useEffect(() => () => { if (translatedUrl) URL.revokeObjectURL(translatedUrl); }, [translatedUrl]);
  useEffect(() => setTranslatedUrl(null), [src]);
  useEffect(() => {
    if (subtitleIndex !== TRANSLATED_INDEX) return;
    setRenderedSubtitles(translatedUrl ? [{ lang: 'pt-BR', label: 'Português (Brasil)', url: translatedUrl }] : []);
  }, [subtitleIndex, translatedUrl]);
  // A tradução entra antes das baixadas, como no Windows; filme falado em português, não.
  const translationReady = translatedOption !== null && !/^pt\b/.test(originalLang ?? '');
  useEffect(() => {
    if (translationReady && !subtitleChosenRef.current) setSubtitleIndex(TRANSLATED_INDEX);
  }, [translationReady, src]);
  // Acertada pelos horários do arquivo: a sala inteira usa os mesmos tempos.
  const measured = translation.source?.kind === 'download' && translation.source.timing ? translation.source : null;
  useEffect(() => {
    if (measured?.timing) onSubtitleTiming?.(party.partyId, { url: measured.url, ...measured.timing });
  }, [measured, party.partyId]);
  const menuSubtitles = translatedOption ? [translatedOption, ...subtitleOptions] : subtitleOptions;
  const menuShift = translatedOption ? 1 : 0;
  const menuSubtitleIndex = subtitleIndex === TRANSLATED_INDEX ? 0 : subtitleIndex >= 0 ? subtitleIndex + menuShift : -1;

  const shownSubtitleRef = useRef<{ index: number; url: string | null }>({ index: -1, url: null });
  useEffect(() => {
    const shown = shownSubtitleRef.current;
    if (shown.index === subtitleIndex) {
      const next = followChosen(subtitleIndex, shown.url, subtitleOptions);
      if (next !== subtitleIndex) {
        shownSubtitleRef.current = { index: next, url: shown.url };
        setSubtitleIndex(next);
        return;
      }
    }
    shownSubtitleRef.current = { index: subtitleIndex, url: subtitleOptions[subtitleIndex]?.url ?? null };
  }, [subtitleIndex, subtitleOptions]);

  useEffect(() => {
    if (!engineReady || subtitleChosenRef.current || preferredSubtitle < 0) return;
    setSubtitleIndex((current) => (current === TRANSLATED_INDEX || (current >= 0 && isBrazilianPortuguese(subtitleOptions[current]?.lang ?? '', subtitleOptions[current]?.label)) ? current : preferredSubtitle));
  }, [engineReady, src, preferredSubtitle, subtitleOptions]);

  // Outra legenda tem outro tempo: a sincronia começa do zero.
  useEffect(() => {
    setSubtitleOffset(0);
    setSubtitleScale(1);
    setAutoSyncPaused(false);
  }, [subtitleIndex]);

  useEffect(() => {
    applyCueTiming(subtitleTrackRef.current?.cues as ArrayLike<ShiftableCue> | null | undefined, { offset: subtitleOffset, scale: subtitleScale }, cueOriginalsRef.current);
  }, [subtitleOffset, subtitleScale]);

  // Sincronia automática contínua: liga sozinha com legenda baixada (chave ligada por padrão).
  // Escuta o áudio antes do volume. Ajuste manual desliga para aquela legenda.
  const translatedLoose = subtitleIndex === TRANSLATED_INDEX && translation.source?.kind === 'download' && !translation.source.aligned
    ? translation.source : null;
  const autoSyncAvailable = embeddedTrack === null && (subtitleIndex >= 0 || translatedLoose !== null) && renderedSubtitles.length > 0 && engineReady;
  const autoSyncEnabled = autoSyncPref && !autoSyncPaused && autoSyncAvailable;
  const autoSyncEnabledRef = useRef(autoSyncEnabled);
  autoSyncEnabledRef.current = autoSyncEnabled;
  const adjustSubtitleManually = useCallback((change: (current: number) => number) => {
    if (autoSyncEnabledRef.current) {
      setAutoSyncPaused(true);
      setSubtitleNotice('Sincronia automática desligada para esta legenda.');
    }
    setSubtitleOffset(change);
  }, []);
  const analyserRef = useRef<{ node: AnalyserNode; spectrum: Float32Array<ArrayBuffer> } | null>(null);
  const autoSync = useSubtitleAutoSync({
    // Escuta o filme desde o começo quando há legenda para baixar: ao ligar a chave ou trocar
    // de legenda, a sincronia já usa o que foi ouvido.
    collect: engineReady && subtitleOptions.length > 0,
    mediaKey: src ?? '',
    enabled: autoSyncEnabled,
    resetKey: `${src}|${convertedTrack ?? ''}|${subtitleIndex}|${subtitleIndex === TRANSLATED_INDEX ? translatedLoose?.url ?? '' : renderedSubtitles[0]?.url ?? ''}`,
    loadCues: async () => {
      // A traduzida chega aos poucos; o inglês de onde ela saiu já está inteiro.
      if (translatedLoose) return translatedLoose.cues;
      const chosen = renderedSubtitles[0];
      if (!chosen) throw new Error('sem legenda carregada');
      const response = await fetch(chosen.url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return parseSubtitleCues(await response.text());
    },
    prepare: async () => {
      // Com a faixa convertida, o vídeo não tem som: a escuta vem do grafo do <audio>.
      const graph = convertedTrack !== null ? convertedAudio.graphRef.current : volumeGraphRef.current;
      const node = graph?.createAnalyser?.() ?? null;
      if (!graph || !node) throw new Error('sem acesso ao áudio do vídeo');
      await graph.resume().catch(() => undefined);
      analyserRef.current = { node, spectrum: new Float32Array(node.frequencyBinCount) };
    },
    teardown: () => {
      analyserRef.current?.node.disconnect();
      analyserRef.current = null;
    },
    sample: async () => {
      const video = videoRef.current;
      const tap = analyserRef.current;
      if (!video || !tap) return null;
      const playing = !video.paused && !video.ended && video.readyState >= 3;
      tap.node.getFloatFrequencyData(tap.spectrum);
      return { playing, samples: [{ time: video.currentTime, db: voiceBandDb(tap.spectrum, tap.node.context.sampleRate, tap.node.fftSize) }] };
    },
    onTiming: ({ offset, scale }) => {
      setSubtitleOffset(offset);
      setSubtitleScale(scale);
    },
    onNotice: setSubtitleNotice,
  });

  useEffect(() => {
    if (!subtitleNotice) return;
    const timer = window.setTimeout(() => setSubtitleNotice(null), 5_000);
    return () => window.clearTimeout(timer);
  }, [subtitleNotice]);

  // Só a legenda escolhida é baixada. A lista inteira fica no menu, com o nome da língua.
  useEffect(() => {
    if (subtitleIndex === TRANSLATED_INDEX) return;
    const track = subtitleIndex >= 0 ? subtitleOptions[subtitleIndex] : undefined;
    setSubtitleNotice(null);
    if (!track) {
      setRenderedSubtitles([]);
      return;
    }
    // A embutida é montada localmente, sem baixar nada.
    if (isEmbeddedSubtitleUrl(track.url)) return;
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

  // Falas da faixa embutida viram um WebVTT local, como a traduzida.
  useEffect(() => {
    if (embeddedTrack === null || embeddedCues.length === 0) {
      setEmbeddedUrl(null);
      return;
    }
    const text = toSrt(embeddedCues).replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
    const url = URL.createObjectURL(new Blob([`WEBVTT\n\n${text}`], { type: 'text/vtt;charset=utf-8' }));
    setEmbeddedUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [embeddedTrack, embeddedCues]);

  useEffect(() => {
    if (embeddedTrack === null) return;
    const track = subtitleOptions[subtitleIndex];
    setRenderedSubtitles(embeddedUrl && track ? [{ ...track, url: embeddedUrl }] : []);
  }, [embeddedTrack, embeddedUrl, subtitleIndex, subtitleOptions]);

  // O Video.js lê a aparência daqui a cada fala; o menu dele não é usado.
  useEffect(() => {
    if (!engineReady) return;
    const player = playerRef.current as unknown as {
      textTrackSettings?: { getValues: () => Record<string, string | number> };
      textTrackDisplay?: { updateDisplay: () => void };
    } | null;
    if (!player?.textTrackSettings) return;
    player.textTrackSettings.getValues = () => videojsSubtitleStyle(subtitleStyle);
    player.textTrackDisplay?.updateDisplay();
  }, [engineReady, src, subtitleStyle]);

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
    const element = added as unknown as HTMLTrackElement;
    const textTrack = element.track as (TextTrack & { partyExternal?: boolean }) | null;
    // Os cues chegam assíncronos: aplica a sincronia atual quando a faixa carrega.
    const applyOffset = () => {
      applyCueTiming(textTrack?.cues as ArrayLike<ShiftableCue> | null | undefined, subtitleTimingRef.current, cueOriginalsRef.current);
    };
    if (textTrack) {
      textTrack.partyExternal = true;
      textTrack.mode = 'showing';
      subtitleTrackRef.current = textTrack;
      applyOffset();
    }
    element.addEventListener?.('load', applyOffset);
    return () => {
      element.removeEventListener?.('load', applyOffset);
      if (subtitleTrackRef.current === textTrack) subtitleTrackRef.current = null;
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

  const playbackReady = Boolean(src) && !openingLabel && entered && duration > 0 && bufferReady;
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
      // Escondida pelo PET, a Room não reage ao Space da interface visível.
      if (hidden) return;
      const fineKey = event.key === 'g' || event.key === 'G' ? -1 : event.key === 'h' || event.key === 'H' ? 1 : 0;
      if (!fineKey) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      // G/H (como no VLC): ajuste fino da sincronia, só com legenda externa ativa.
      if (subtitleIndex < 0 && subtitleIndex !== TRANSLATED_INDEX) return;
      event.preventDefault();
      adjustSubtitleManually((current) => nextSubtitleOffset(current, fineKey * SUBTITLE_OFFSET_FINE));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hidden, subtitleIndex, adjustSubtitleManually]);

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
  // Controles por cima do vídeo: mesma regra das lives e dos outros players (usePlayerChrome).
  const menu: PartyMenu | null = speedOpen ? 'speed' : audioOpen ? 'audio' : subtitlesOpen ? 'subtitles' : settingsOpen ? 'quality' : null;
  const setMenu = (next: PartyMenu | null) => {
    setSpeedOpen(next === 'speed');
    setAudioOpen(next === 'audio');
    setSubtitlesOpen(next === 'subtitles');
    setSettingsOpen(next === 'quality');
  };
  usePartyPlayerKeys({ hidden, onToggle: togglePlay, menu, setMenu });
  const ui = usePartySessionUi();
  const chrome = usePlayerChrome(isSeeking || settingsOpen || speedOpen || audioOpen || subtitlesOpen || Boolean(playError) || Boolean(ui?.pinned));
  const showChrome = chrome.visible;
  const playbackRate = party.playbackRate ?? 1;
  const playbackLocked = party.playing ? !canSteer : (!canStart || waitingForPeers);
  const audioLabel = shownAudio.length ? audioTrackLines(shownAudio[Math.min(audioIndex, shownAudio.length - 1)]!).title : 'Áudio';

  const chooseAudio = (index: number) => {
    audioChosenRef.current = true;
    if (index === audioIndex) return;
    // Faixa convertida no Linux: o som sai do <audio>, e o vídeo já está mudo. Sem trocar o arquivo.
    if (isLinuxDesktop() && isConvertibleSource(src) && fileTracks.length && audioRoute(fileTracks, index).kind === 'converted') {
      setFilePick(index);
      return;
    }
    const nativeTracks = (videoRef.current as (HTMLVideoElement & { audioTracks?: { length: number; [index: number]: { enabled: boolean } } }) | null)?.audioTracks;
    const playable = isLinuxDesktop() && nativeTracks ? playablePosition(fileTracks, index, nativeTracks.length) : null;
    if (nativeTracks && playable !== null) {
      for (let trackIndex = 0; trackIndex < nativeTracks.length; trackIndex += 1) nativeTracks[trackIndex]!.enabled = trackIndex === playable;
      setFilePick(index);
      return;
    }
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

  // O filme começa no áudio original, seja qual for a faixa padrão do arquivo. Uma vez por vídeo,
  // com o vídeo já aberto: antes disso o navegador ainda não tem as faixas para trocar.
  useEffect(() => {
    if (audioChosenRef.current || shownAudio.length < 2 || (videoRef.current?.readyState ?? 0) < 1) return;
    audioChosenRef.current = true;
    const index = originalAudioIndex(shownAudio, originalLang);
    if (index >= 0) chooseAudio(index);
  });

  return (
    <div
      ref={wrapRef}
      {...chrome.area}
      className={`${partyPlayerClass(ui)} relative h-full w-full overflow-hidden bg-black ${showChrome ? '' : 'cursor-none'}`}
    >
      <SessionPlayerHeader
        title={partyEventTitle(party)}
        onBack={onLeave}
        canEnd={canEnd}
        actions={topActions}
        visible={showChrome || showOpening || Boolean(playError) || playbackEnd.showing}
        hold={chrome.bar}
        queueButton={!controlsReady || Boolean(playError)}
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
          <PartyOpeningScene
            party={party}
            serverNow={serverNow}
            cinema={cinema}
            detail={localCopy?.line ?? openingLabel ?? 'Abrindo vídeo…'}
            urgent={Boolean(localCopy?.stalled)}
          />
        )}

        {showPausedInfo && (
          <div className="party-center pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-8 bg-black/60 px-8 text-center">
            {cinema?.logo ? (
              <img src={cinema.logo} alt={watchCopy.title} referrerPolicy="no-referrer" className="max-h-40 max-w-md object-contain" />
            ) : (
              <p className="max-w-xl text-hero font-bold text-white">{watchCopy.title}</p>
            )}
            <PartyWaitingPeople />
          </div>
        )}

        {needsGesture && playbackReady && !playError && (
          <button
            type="button"
            onClick={() => {
              const video = videoRef.current;
              const room = partyRef.current;
              const behind = video ? Math.abs(video.currentTime - expectedPosition(room, serverNow(), video.duration)) : 0;
              // A sala andou enquanto o navegador esperava o toque: entra de novo no ponto certo.
              if (room.playing && behind > SEEK_THRESHOLD_S && !gestureEntryRef.current) {
                gestureEntryRef.current = true;
                setNeedsGesture(false);
                restartEntry();
                return;
              }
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
          <PartyPlayerSheet kind="audio" onClose={() => setAudioOpen(false)}>
              <PartyAudioMenu
                tracks={shownAudio}
                selectedIndex={audioIndex}
                onSelect={chooseAudio}
                onClose={() => setAudioOpen(false)}
              />
          </PartyPlayerSheet>
        )}

        {subtitlesOpen && menuSubtitles.length === 0 && (
          <PartyPlayerSheet kind="subtitles" onClose={() => setSubtitlesOpen(false)}>
            <PartySubtitleMenu
              tracks={hlsSubtitleTracks.map((track) => ({ lang: track.label, label: track.label, url: '' }))}
              selectedIndex={hlsSubtitleTracks.findIndex((track) => track.index === hlsSubtitleIndex)}
              onSelect={(position) => {
                const index = hlsSubtitleTracks[position]?.index ?? -1;
                const player = playerRef.current;
                if (player) selectManifestSubtitle(player, index);
                setHlsSubtitleIndex(index);
              }}
              onClose={() => setSubtitlesOpen(false)}
              look={{ style: subtitleStyle, onChange: (next) => { saveSubtitleStyle(next); setSubtitleStyle(next); } }}
            />
          </PartyPlayerSheet>
        )}

        {subtitlesOpen && menuSubtitles.length > 0 && (
          <PartyPlayerSheet kind="subtitles" onClose={() => setSubtitlesOpen(false)}>
                <PartySubtitleMenu
                  tracks={menuSubtitles}
                  selectedIndex={menuSubtitleIndex}
                  onSelect={(index) => chooseSubtitle(index < 0 ? -1 : index < menuShift ? TRANSLATED_INDEX : index - menuShift)}
                  onClose={() => setSubtitlesOpen(false)}
                  offset={subtitleOffset}
                  onOffsetChange={(next) => adjustSubtitleManually(() => next)}
                  scale={subtitleScale}
                  onReset={() => { adjustSubtitleManually(() => 0); setSubtitleScale(1); }}
                  look={{ style: subtitleStyle, onChange: (next) => { saveSubtitleStyle(next); setSubtitleStyle(next); } }}
                  autoSync={{
                    on: autoSyncPref && !autoSyncPaused,
                    state: autoSync.state,
                    heardSeconds: autoSync.heardSeconds,
                    playing: autoSync.playing,
                    available: autoSyncAvailable,
                    onToggle: (on) => {
                      saveSubtitleAutoSyncPref(on);
                      setAutoSyncPref(on);
                      setAutoSyncPaused(false);
                    },
                  }}
                />
          </PartyPlayerSheet>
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

      {/* Na abertura, o loader é o da própria cena (PartyOpeningScene). */}
      {!showOpening && Boolean(src) && (!playbackReady || mediaSeeking) && !playError && (
        <PartyPlayerSpinner raised={showChrome} />
      )}

      {controlsReady && !playError && (
      <div
        {...chrome.bar}
        className={`party-ctl player-chrome player-scrim absolute inset-x-0 bottom-0 z-30 transition-opacity duration-medium ${
          showChrome ? 'is-open opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        <PlayerControlsBar
          playing={party.playing}
          onTogglePlay={togglePlay}
          currentTime={shown}
          duration={duration}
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
          afterPlay={onNext && <PlayerButton icon="skip_next" label="Próximo da fila" variant="ghost" onClick={onNext} />}
          trailing={<PartyQueueButton />}
          fullscreen={canFullscreen ? {
            active: fullscreen,
            onToggle: () => toggleFullscreenFor(wrapRef.current, videoRef.current),
          } : undefined}
          extras={(
            <PartyBarExtras
              menu={menu}
              setMenu={setMenu}
              speed={canSteer ? {
                rate: playbackRate,
                onPick: (rate) => onControl(partyRef.current.playing, videoRef.current?.currentTime ?? current, rate),
              } : undefined}
              audioLabel={shownAudio.length ? audioLabel : undefined}
              subtitles={{
                available: menuSubtitles.length > 0 || hlsSubtitleTracks.length > 0,
                on: menuSubtitleIndex >= 0 || hlsSubtitleIndex >= 0,
                label: menuSubtitleIndex >= 0
                  ? subtitleLanguageName(menuSubtitles[menuSubtitleIndex]?.lang ?? '')
                  : hlsSubtitleTracks.find((track) => track.index === hlsSubtitleIndex)?.label,
              }}
              quality={qualityLevels.length > 1 ? {
                options: [...qualityLevels.map((level) => ({ id: String(level.index), label: level.label })), { id: '-1', label: 'Automático' }],
                current: String(qualityIndex),
                onPick: (id) => {
                  const next = Number(id);
                  const player = playerRef.current;
                  if (player) selectQualityLevel(player, next);
                  setQualityIndex(next);
                },
              } : undefined}
              onOpenEpisodes={onOpenEpisodes}
              onOpenSources={onOpenSources}
              fit={{ mode: videoFit.mode, onCycle: videoFit.cycle }}
            />
          )}
        />
      </div>
      )}
      {ui?.overlay}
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

/** Este navegador tem tela cheia para o player (div no desktop, <video> no iPhone). */
const canFullscreen = browserFullscreenMode(true) !== 'none';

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
    return <NativeMpvPartyPlayer {...props} onFallback={() => { partyLog('mpv: trocado pelo player do navegador'); setNativeFallback(true); }} />;
  }

  return <PartyVideoJsPlayer {...props} />;
}
