import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { expectedPosition, formatClock, SEEK_THRESHOLD_S } from '../lib/party/partyClock';
import type { PartyState } from '../lib/party/partyTypes';
import {
  youtubeAtLiveEdge,
  youtubeBroadcastIsLive,
  youtubeEmbedUrl,
  youtubeLiveShouldTakeEdge,
  youtubeRoomFollowsLiveEdge,
  youtubeLiveEdgeTarget,
  youtubeLiveHead,
  youtubeLiveMayReseek,
  youtubeAudioLevel,
} from '../lib/party/youtube';
import { isTauriDesktop } from '../lib/utils';
import { outputMasterGain } from '../lib/streamVolumeGraph';
import { VOICE_SETTINGS_EVENT } from '../lib/voiceSettings';
import {
  CAPTION_SIZES,
  captionVisualChoices,
  normalizeCaptionTracks,
  qualityLabel,
  type CaptionTrackChoice,
  type CaptionVisualChoice,
} from '../lib/party/youtubeControls';
import Button from './ui/Button';
import Select from './ui/Select';
import { EndSessionControl, LeaveSessionButton, SessionTopActions } from './PartySessionExit';
import Icon from './ui/Icon';
import { PlayerButton } from './StreamControls';
import PartyPlayToggle from './PartyPlayToggle';
import { usePartyToggleGate } from '../lib/party/partySteer';

interface YouTubePlayerApi {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
  /** Cache interno do IFrame API. `progressState.seekableEnd` é o ponto ao vivo (não documentado). */
  playerInfo?: { progressState?: unknown };
  getPlayerState(): number;
  getPlaybackRate(): number;
  getAvailablePlaybackRates(): number[];
  setPlaybackRate(rate: number): void;
  mute(): void;
  unMute(): void;
  isMuted(): boolean;
  setVolume(volume: number): void;
  getVolume(): number;
  getAvailableQualityLevels?(): string[];
  setPlaybackQuality?(quality: string): void;
  setPlaybackQualityRange?(min: string, max: string): void;
  loadModule?(name: string): void;
  getOptions?(module?: string, option?: string): unknown;
  getOption?(module: string, option: string): unknown;
  setOption?(module: string, option: string, value: unknown): void;
  destroy(): void;
  getIframe?(): HTMLIFrameElement;
  getVideoData?(): { isLive?: boolean | number; title?: string; video_id?: string };
}

interface YouTubeEvent {
  target: YouTubePlayerApi;
  data: number;
}

interface YouTubeNamespace {
  PlayerState: {
    ENDED: number;
    PLAYING: number;
    PAUSED: number;
    BUFFERING: number;
    CUED: number;
  };
  Player: new (
    element: HTMLElement,
    options: {
      width?: string;
      height?: string;
      videoId?: string;
      host?: string;
      playerVars?: Record<string, string | number>;
      events: {
        onReady: (event: YouTubeEvent) => void;
        onStateChange: (event: YouTubeEvent) => void;
        onError: (event: { data: number }) => void;
        onAutoplayBlocked: () => void;
        onApiChange?: () => void;
      };
    },
  ) => YouTubePlayerApi;
}

declare global {
  interface Window {
    YT?: YouTubeNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let apiPromise: Promise<YouTubeNamespace> | null = null;

const VOLUME_KEY = 'botecao-party-volume';
const CAPTION_SIZE_KEY = 'botecao-party-caption-size';
const CAPTION_LANG_KEY = 'botecao-party-caption-lang';
const QUALITY_KEY = 'botecao-party-youtube-quality';

function readStoredNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = Number(localStorage.getItem(key));
    return Number.isFinite(raw) && raw >= min && raw <= max ? raw : fallback;
  } catch {
    return fallback;
  }
}

function readStoredText(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function writeStored(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // O player segue sem gravar a preferência.
  }
}

function clipYouTubeFrame(frame: HTMLIFrameElement) {
  frame.style.pointerEvents = 'none';
  frame.style.position = 'absolute';
  frame.style.inset = '0';
  frame.style.width = '100%';
  frame.style.height = '100%';
  frame.style.border = '0';
  frame.style.zIndex = '0';
}

function loadYouTubeApi(): Promise<YouTubeNamespace> {
  const existing = window.YT;
  if (existing?.Player) return Promise.resolve(existing);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise<YouTubeNamespace>((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    let timeout = 0;
    const finish = () => {
      window.clearTimeout(timeout);
      if (window.YT?.Player) resolve(window.YT);
      else reject(new Error('A API oficial do YouTube não ficou disponível.'));
    };
    window.onYouTubeIframeAPIReady = () => {
      previous?.();
      finish();
    };
    let script = document.querySelector<HTMLScriptElement>('script[src="https://www.youtube.com/iframe_api"]');
    if (!script) {
      script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.onerror = () => reject(new Error('Não consegui carregar o player do YouTube.'));
      document.head.appendChild(script);
    }
    timeout = window.setTimeout(() => reject(new Error('O player do YouTube demorou para responder.')), 15_000);
  }).catch((error: unknown) => {
    apiPromise = null;
    throw error;
  });
  return apiPromise;
}

function youtubeError(code: number): string {
  if (code === 2) return 'O YouTube informou que o ID do vídeo é inválido.';
  if (code === 5) return 'Este vídeo não pôde ser reproduzido pelo player HTML5 do YouTube.';
  if (code === 100) return 'Este vídeo foi removido, está privado ou não está disponível.';
  if (code === 101 || code === 150) return 'O responsável pelo vídeo não permite reprodução incorporada.';
  if (code === 153) return 'O YouTube não recebeu uma origem válida para este player.';
  return 'O YouTube não conseguiu reproduzir este vídeo.';
}

interface PartyYouTubePlayerProps {
  party: PartyState;
  serverNow: () => number;
  forceMuted?: boolean;
  onControl: (playing: boolean, position: number, playbackRate?: number) => void;
  onQueueEnded: (expectedSeq: number, position: number) => void;
  onLeave: () => void;
  onEnd: () => void;
  /** Só quem criou o evento encerra para a sala. */
  canEnd?: boolean;
  /** Quem conduz o vídeo: avança, volta, velocidade e "ao vivo". Os demais só pausam/tocam, com intervalo. */
  canSteer?: boolean;
  /** Botões extras do canto superior direito (Convidar). */
  topActions?: ReactNode;
}

/** Ponto ao vivo da live neste player (ou a duração, num vídeo comum). */
function liveHeadOf(player: YouTubePlayerApi): number {
  return youtubeLiveHead(player.playerInfo?.progressState, player.getDuration() || 0);
}

/** Adaptador do IFrame Player API. O vídeo é carregado diretamente pelo YouTube em cada cliente. */
export default function PartyYouTubePlayer({
  party,
  serverNow,
  forceMuted = false,
  onControl,
  onQueueEnded,
  onLeave,
  onEnd,
  canEnd = false,
  canSteer = true,
  topActions,
}: PartyYouTubePlayerProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YouTubePlayerApi | null>(null);
  const partyRef = useRef(party);
  const endedSeqRef = useRef<number | null>(null);
  const lastObservedRef = useRef<number | null>(null);
  const hasPlayedOnceRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [duration, setDuration] = useState(0);
  const [current, setCurrent] = useState(0);
  const [scrub, setScrub] = useState<number | null>(null);
  const [needsGesture, setNeedsGesture] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [availableRates, setAvailableRates] = useState<number[]>([1]);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [showingVideo, setShowingVideo] = useState(false);
  const [live, setLive] = useState(false);
  const [volume, setVolume] = useState(() => readStoredNumber(VOLUME_KEY, 1, 0, 1));
  const [muted, setMuted] = useState(false);
  const [captionSize, setCaptionSize] = useState(() => readStoredNumber(CAPTION_SIZE_KEY, 0, -1, 3));
  const [captionLang, setCaptionLang] = useState(() => readStoredText(CAPTION_LANG_KEY));
  const [captionTracks, setCaptionTracks] = useState<CaptionTrackChoice[]>([]);
  const [qualities, setQualities] = useState<string[]>([]);
  const [choicesSettled, setChoicesSettled] = useState(false);
  const [quality, setQuality] = useState(() => readStoredText(QUALITY_KEY) || 'default');
  const [visualOptions, setVisualOptions] = useState<CaptionVisualChoice[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const qualityRef = useRef(quality);
  const captionLangRef = useRef(captionLang);
  const captionSizeRef = useRef(captionSize);
  const liveBootRef = useRef(false);
  const liveEdgeHoldRef = useRef(false);
  /** Último pulo de posição numa live: correções automáticas esperam um intervalo entre si. */
  const lastLiveSeekRef = useRef(0);
  const liveRef = useRef(false);
  const optionProbeRef = useRef(false);
  const optionProbeStartedRef = useRef(false);
  const volumeRef = useRef(volume);
  const mutedRef = useRef(muted);
  const forceMutedRef = useRef(forceMuted);
  partyRef.current = party;
  volumeRef.current = volume;
  mutedRef.current = muted;
  forceMutedRef.current = forceMuted;
  qualityRef.current = quality;
  captionLangRef.current = captionLang;
  captionSizeRef.current = captionSize;

  const [liveHead, setLiveHead] = useState(0);
  const alignLive = useCallback((player: YouTubePlayerApi) => {
    const broadcast = youtubeBroadcastIsLive(player.getVideoData?.());
    if (broadcast !== liveRef.current) {
      liveRef.current = broadcast;
      setLive(broadcast);
    }
    if (!broadcast) return false;
    const api = window.YT;
    // Borda da live: o ponto ao vivo real, não a duração (que o YouTube manda ~1 h adiantada).
    const duration = liveHeadOf(player);
    const currentTime = player.getCurrentTime() || 0;
    const room = partyRef.current;
    const expected = expectedPosition(room, serverNow(), duration);
    const buffering = api ? player.getPlayerState() === api.PlayerState.BUFFERING : false;
    const mayReseek = () => youtubeLiveMayReseek({ buffering, sinceLastSeekMs: Date.now() - lastLiveSeekRef.current });
    const seekLive = (to: number) => {
      player.seekTo(to, true);
      lastObservedRef.current = to;
      lastLiveSeekRef.current = Date.now();
    };
    if (!liveBootRef.current) {
      if (duration <= 0) return true;
      liveBootRef.current = true;
      if (youtubeLiveShouldTakeEdge({ live: true, booted: false, duration, position: room.position, expected })) {
        liveEdgeHoldRef.current = true;
        seekLive(youtubeLiveEdgeTarget(duration));
        player.playVideo();
        onControl(true, duration);
        return true;
      }
    }
    if (liveEdgeHoldRef.current) {
      if (youtubeRoomFollowsLiveEdge(expected, duration) || youtubeAtLiveEdge(room.position, duration)) {
        liveEdgeHoldRef.current = false;
      } else {
        if (!youtubeAtLiveEdge(currentTime, duration) && mayReseek()) seekLive(youtubeLiveEdgeTarget(duration));
        if (api && player.getPlayerState() !== api.PlayerState.PLAYING) player.playVideo();
        return true;
      }
    }
    const state = player.getPlayerState();
    if (room.playing) {
      if (youtubeRoomFollowsLiveEdge(expected, duration)) {
        if (!youtubeAtLiveEdge(currentTime, duration) && mayReseek()) seekLive(youtubeLiveEdgeTarget(duration));
      } else if (Math.abs(currentTime - expected) > SEEK_THRESHOLD_S && mayReseek()) {
        seekLive(expected);
      }
      if (api && state !== api.PlayerState.PLAYING) player.playVideo();
    } else if (api && state !== api.PlayerState.PAUSED && state !== api.PlayerState.CUED) {
      player.pauseVideo();
    }
    return true;
  }, [onControl, serverNow]);

  const restoreAudio = useCallback((player: YouTubePlayerApi) => {
    const level = youtubeAudioLevel(volumeRef.current, outputMasterGain(), mutedRef.current || forceMutedRef.current);
    player.setVolume?.(level.percent);
    if (level.mute) player.mute?.();
    else player.unMute?.();
  }, []);

  const readPlayerChoices = useCallback((active: YouTubePlayerApi) => {
    const rates = active.getAvailablePlaybackRates?.() ?? [];
    if (rates.length > 1) setAvailableRates(rates);
    const levels = active.getAvailableQualityLevels?.() ?? [];
    if (levels.length) setQualities(levels);
    let tracks: CaptionTrackChoice[] = [];
    try {
      active.loadModule?.('captions');
      tracks = normalizeCaptionTracks(active.getOption?.('captions', 'tracklist'));
      if (tracks.length) setCaptionTracks(tracks);
      const visuals = captionVisualChoices(active.getOptions?.('captions'), (name) => active.getOption?.('captions', name));
      if (visuals.length) setVisualOptions(visuals);
      active.setOption?.('captions', 'fontSize', captionSizeRef.current);
      if (tracks.length) {
        const lang = captionLangRef.current;
        const usable = !lang || tracks.some((track) => track.languageCode === lang) ? lang : '';
        active.setOption?.('captions', 'track', usable ? { languageCode: usable } : {});
      }
    } catch {
      // O módulo de legendas ainda não expõe as opções.
    }
    const filled = levels.some((level) => level !== 'auto' && level !== 'default') || tracks.length > 0;
    if (filled) setChoicesSettled(true);
    return filled;
  }, []);

  const finishOptionProbe = useCallback((active: YouTubePlayerApi) => {
    if (!optionProbeRef.current) return;
    readPlayerChoices(active);
    const chosenQuality = qualityRef.current;
    if (chosenQuality && chosenQuality !== 'default') {
      active.setPlaybackQuality?.(chosenQuality);
      active.setPlaybackQualityRange?.(chosenQuality, chosenQuality);
    }
    optionProbeRef.current = false;
    setChoicesSettled(true);
    if (!partyRef.current.playing) active.pauseVideo?.();
    restoreAudio(active);
  }, [readPlayerChoices, restoreAudio]);

  const applyState = useCallback(() => {
    const player = playerRef.current;
    const api = window.YT;
    if (!player || !api || !ready) return;
    if (alignLive(player)) return;
    const length = player.getDuration();
    const expected = expectedPosition(partyRef.current, serverNow(), length);
    const currentTime = player.getCurrentTime();
    const targetRate = partyRef.current.playbackRate ?? 1;
    if (Math.abs(player.getPlaybackRate() - targetRate) > 0.001) player.setPlaybackRate(targetRate);
    if (Math.abs(currentTime - expected) > SEEK_THRESHOLD_S) {
      player.seekTo(expected, true);
      lastObservedRef.current = expected;
    }
    const state = player.getPlayerState();
    if (partyRef.current.playing && state !== api.PlayerState.PLAYING) {
      player.playVideo();
    } else if (!partyRef.current.playing && state !== api.PlayerState.PAUSED) {
      player.pauseVideo();
    }
  }, [alignLive, ready, serverNow]);

  useEffect(() => {
    let cancelled = false;
    let player: YouTubePlayerApi | null = null;
    setReady(false);
    setError(null);
    setNeedsGesture(false);
    void loadYouTubeApi()
      .then((api) => {
        if (cancelled || !mountRef.current) return;
        const desktop = isTauriDesktop();
        const videoId = party.source.kind === 'youtube' ? party.source.videoId : '';
        const iframe = document.createElement('iframe');
        iframe.referrerPolicy = 'strict-origin-when-cross-origin';
        iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture';
        iframe.title = 'YouTube';
        clipYouTubeFrame(iframe);
        iframe.src = youtubeEmbedUrl(videoId, {
          origin: window.location.origin,
          pageUrl: `${window.location.origin}/`,
          desktop,
        });
        mountRef.current.replaceChildren(iframe);
        player = new api.Player(iframe, {
          events: {
            onReady: () => {
              if (cancelled || !player) return;
              playerRef.current = player;
              const frame = player.getIframe?.();
              if (frame) clipYouTubeFrame(frame);
              player.loadModule?.('captions');
              setReady(true);
              setDuration(player.getDuration() || 0);
              setAvailableRates(player.getAvailablePlaybackRates?.() ?? [1]);
              if (forceMuted) player.mute();
              applyState();
            },
            onStateChange: (event) => {
              if (cancelled || !player) return;
              const active = player;
              const currentParty = partyRef.current;
              const position = player.getCurrentTime() || 0;
              if (event.data === api.PlayerState.ENDED) {
                if (endedSeqRef.current !== currentParty.seq) {
                  endedSeqRef.current = currentParty.seq;
                  onQueueEnded(currentParty.seq, player.getDuration() || position);
                }
                return;
              }
              if (optionProbeRef.current) {
                if (youtubeBroadcastIsLive(active.getVideoData?.())) {
                  optionProbeRef.current = false;
                  restoreAudio(active);
                } else if (event.data === api.PlayerState.PLAYING) {
                  window.setTimeout(() => finishOptionProbe(active), 700);
                  return;
                } else {
                  return;
                }
              }
              const visible = event.data === api.PlayerState.PLAYING || event.data === api.PlayerState.BUFFERING;
              setShowingVideo(visible);
              if (event.data === api.PlayerState.PLAYING) {
                hasPlayedOnceRef.current = true;
                setNeedsGesture(false);
                readPlayerChoices(active);
                const chosenQuality = qualityRef.current;
                if (chosenQuality && chosenQuality !== 'default') {
                  active.setPlaybackQuality?.(chosenQuality);
                  active.setPlaybackQualityRange?.(chosenQuality, chosenQuality);
                }
                if (youtubeBroadcastIsLive(active.getVideoData?.())) {
                  const opening = partyRef.current.position < 1 && !partyRef.current.playing;
                  alignLive(active);
                  if (opening) return;
                }
                if (!currentParty.playing) onControl(true, position);
              } else if (
                event.data === api.PlayerState.PAUSED
                && currentParty.playing
                && hasPlayedOnceRef.current
              ) {
                onControl(false, position);
              }
            },
            onError: (event) => setError(youtubeError(event.data)),
            onAutoplayBlocked: () => {
              if (optionProbeRef.current) {
                optionProbeRef.current = false;
                setChoicesSettled(true);
                if (player) restoreAudio(player);
                return;
              }
              setNeedsGesture(true);
            },
            onApiChange: () => {
              if (cancelled || !player) return;
              readPlayerChoices(player);
            },
          },
        });
        playerRef.current = player;
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : 'Não consegui iniciar o player do YouTube.');
      });
    return () => {
      cancelled = true;
      playerRef.current = null;
      player?.destroy();
    };
    // A troca do ID remonta o componente no palco.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    applyState();
  }, [party.seq, party.partyId, applyState]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const player = playerRef.current;
      const api = window.YT;
      if (!player || !api || !ready) return;
      const nextDuration = player.getDuration() || 0;
      const nextCurrent = player.getCurrentTime() || 0;
      const previousCurrent = lastObservedRef.current;
      lastObservedRef.current = nextCurrent;
      if (nextDuration > 0 && nextDuration !== duration) setDuration(nextDuration);
      setCurrent(nextCurrent);
      const broadcast = youtubeBroadcastIsLive(player.getVideoData?.());
      if (broadcast) {
        setLiveHead(liveHeadOf(player));
        alignLive(player);
        return;
      }
      if (partyRef.current.playing && player.getPlayerState() === api.PlayerState.PLAYING) {
        const expected = expectedPosition(partyRef.current, serverNow(), nextDuration);
        const drift = Math.abs(nextCurrent - expected);
        // O scrub feito nos controles oficiais também vira um comando da sala.
        if (previousCurrent !== null && Math.abs(nextCurrent - previousCurrent) >= 1.5 && drift > SEEK_THRESHOLD_S) {
          onControl(true, nextCurrent);
          return;
        }
        if (drift > SEEK_THRESHOLD_S) {
          player.seekTo(expected, true);
          lastObservedRef.current = expected;
        }
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [alignLive, duration, ready, serverNow, onControl]);

  useEffect(() => {
    if (!ready || optionProbeStartedRef.current) return;
    const player = playerRef.current;
    if (!player || partyRef.current.playing) return;
    if (readPlayerChoices(player)) return;
    optionProbeStartedRef.current = true;
    optionProbeRef.current = true;
    player.mute?.();
    player.playVideo?.();
    const timer = window.setTimeout(() => {
      const current = playerRef.current;
      if (!current || !optionProbeRef.current) return;
      finishOptionProbe(current);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [ready, readPlayerChoices, finishOptionProbe]);

  // "Volume de saída" do app: o iframe não passa pelo WebAudio, então entra no volume enviado.
  const [outputGain, setOutputGain] = useState(outputMasterGain);
  useEffect(() => {
    const onVoiceSettings = () => setOutputGain(outputMasterGain());
    window.addEventListener(VOICE_SETTINGS_EVENT, onVoiceSettings);
    return () => window.removeEventListener(VOICE_SETTINGS_EVENT, onVoiceSettings);
  }, []);

  useEffect(() => {
    const player = playerRef.current;
    if (!player || !ready || optionProbeRef.current) return;
    const level = youtubeAudioLevel(volume, outputGain, muted || forceMuted);
    player.setVolume(level.percent);
    if (level.mute) player.mute();
    else player.unMute();
  }, [volume, muted, forceMuted, ready, outputGain]);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === wrapRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const gate = usePartyToggleGate(canSteer);
  const togglePlay = () => {
    const player = playerRef.current;
    if (!player) return;
    if (!gate.take()) return;
    const next = !partyRef.current.playing;
    const position = player.getCurrentTime() || 0;
    if (!next) liveEdgeHoldRef.current = false;
    if (next) player.playVideo();
    else player.pauseVideo();
    onControl(next, position);
  };

  const jumpToLive = () => {
    const player = playerRef.current;
    if (!player || !canSteer) return;
    const edge = liveHeadOf(player);
    if (edge <= 0) return;
    liveEdgeHoldRef.current = true;
    player.seekTo(youtubeLiveEdgeTarget(edge), true);
    player.playVideo();
    lastObservedRef.current = edge;
    lastLiveSeekRef.current = Date.now();
    setScrub(null);
    onControl(true, edge);
  };

  const commitSeek = (value: number) => {
    if (!canSteer) {
      setScrub(null);
      return;
    }
    const active = playerRef.current;
    const length = live && active ? liveHeadOf(active) : active?.getDuration() || duration;
    const toEdge = live && youtubeAtLiveEdge(value, length);
    const target = toEdge ? length : value;
    liveEdgeHoldRef.current = toEdge;
    setScrub(null);
    if (live) lastLiveSeekRef.current = Date.now();
    playerRef.current?.seekTo(toEdge ? youtubeLiveEdgeTarget(target) : target, true);
    lastObservedRef.current = target;
    if (toEdge) playerRef.current?.playVideo();
    onControl(toEdge ? true : partyRef.current.playing, target);
  };

  const shown = scrub ?? current;
  const liveEdge = liveHead || duration;
  const liveSynced = live && scrub === null && youtubeAtLiveEdge(current, liveEdge);
  const barMax = (live ? liveEdge : duration) || 0;
  const barValue = live && liveSynced ? barMax : Math.min(shown, barMax);
  const playbackRate = party.playbackRate ?? 1;
  const coverYouTube = !showingVideo;
  const effectiveMuted = muted || forceMuted;

  return (
    <div ref={wrapRef} className="relative flex h-full w-full flex-col bg-black">
      <div ref={frameRef} className="relative min-h-0 flex-1">
        <div ref={mountRef} className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-black" />
        {(canEnd || topActions) && (
          <SessionTopActions>
            {topActions}
            {canEnd && <EndSessionControl onEnd={onEnd} onOpenChange={setConfirmEnd} />}
          </SessionTopActions>
        )}
        {!coverYouTube && !error && (
          <button
            type="button"
            aria-label="Pausar para todos"
            onClick={togglePlay}
            className="absolute inset-0 z-10 cursor-pointer"
          />
        )}
        {coverYouTube && !error && (
          <button
            type="button"
            aria-label={party.playing ? 'Pausar para todos' : 'Tocar para todos'}
            onClick={togglePlay}
            className="absolute inset-0 z-10 flex items-center justify-center bg-black"
          >
            {!party.playing && (
              <span className="relative flex h-16 w-16 items-center justify-center rounded-full border border-white/25 bg-black/65 text-white shadow-xl backdrop-blur">
                <Icon name="play_arrow" size={34} />
              </span>
            )}
          </button>
        )}
        {needsGesture && !error && (
          <button
            type="button"
            onClick={() => {
              playerRef.current?.playVideo();
              setNeedsGesture(false);
            }}
            className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-black/80 text-white"
          >
            <Icon name="play_arrow" size={48} />
            <span className="text-body font-semibold">Toque para entrar na sincronia</span>
          </button>
        )}
        {/* Sem retângulos pretos por cima do vídeo: eram posicionados pela imagem, não pelas bordas do
            iframe onde fica a interface do YouTube, então cobriam a cena e deixavam título e logo à mostra. */}
        {error && (
          <>
            <div className="absolute inset-0 z-10 bg-black" />
            <div role="alert" className="absolute inset-x-4 top-16 z-20 rounded-xl border border-amber-400/50 bg-black/90 px-4 py-3 text-center text-body text-amber-100 shadow-modal">
              {error}
            </div>
          </>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-3 border-t border-line bg-surface/95 px-3 py-2">
        <PartyPlayToggle playing={party.playing} cooldownLeft={gate.left} onToggle={togglePlay} />
        {live && !liveSynced && (
          <span className="w-16 shrink-0 text-center text-label tabular-nums text-on-surface-variant">{formatClock(shown)}</span>
        )}
        {!live && (
          <span className="w-24 shrink-0 text-center text-label tabular-nums text-on-surface-variant">
            {formatClock(shown)} / {formatClock(duration)}
          </span>
        )}
        <input
          type="range"
          aria-label={live ? 'Posição da live' : 'Posição do vídeo'}
          min={0}
          max={barMax}
          step={0.1}
          value={barValue}
          disabled={!ready || !duration || !canSteer}
          onChange={(event) => setScrub(Number(event.target.value))}
          onPointerUp={(event) => commitSeek(Number((event.target as HTMLInputElement).value))}
          onKeyUp={(event) => {
            if (event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End') {
              commitSeek(Number((event.target as HTMLInputElement).value));
            }
          }}
          className="min-w-0 flex-1 accent-primary disabled:cursor-default"
        />
        {live && (liveSynced ? (
          <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-live px-2 text-micro font-bold tracking-wide text-white">AO VIVO</span>
        ) : !canSteer ? (
          <span className="inline-flex h-5 shrink-0 items-center rounded-full border border-line px-2 text-micro font-bold tracking-wide text-on-surface-variant">AO VIVO</span>
        ) : (
          <button
            type="button"
            onClick={jumpToLive}
            className="inline-flex h-5 shrink-0 items-center rounded-full border border-line px-2 text-micro font-bold tracking-wide text-on-surface-variant hover:text-on-surface"
          >
            AO VIVO
          </button>
        ))}
        {!live && canSteer && availableRates.length > 1 && (
          <div className="relative shrink-0">
            <Button variant={speedOpen ? 'secondary' : 'ghost'} size="sm" onClick={() => setSpeedOpen((open) => !open)}>{playbackRate}x</Button>
            {speedOpen && (
              <div className="absolute bottom-12 right-0 z-30 grid min-w-28 gap-1 rounded-xl border border-line bg-surface p-2 shadow-modal">
                {availableRates.map((rate) => (
                  <button key={rate} type="button" onClick={() => { setSpeedOpen(false); onControl(partyRef.current.playing, playerRef.current?.getCurrentTime() ?? current, rate); }} className={`rounded-lg px-3 py-2 text-left text-label hover:bg-surface-container ${playbackRate === rate ? 'bg-primary-container text-on-primary-container' : 'text-on-surface'}`}>{rate}x{playbackRate === rate ? ' · atual' : ''}</button>
                ))}
              </div>
            )}
          </div>
        )}
        <PlayerButton
          icon={effectiveMuted || volume === 0 ? 'volume_off' : volume < 0.5 ? 'volume_down' : 'volume_up'}
          label={forceMuted ? 'O som da sala está desligado' : effectiveMuted ? 'Ligar o som' : 'Silenciar'}
          variant="ghost"
          disabled={forceMuted}
          onClick={() => setMuted((value) => !value)}
        />
        <input
          type="range"
          aria-label="Volume"
          min={0}
          max={1}
          step={0.02}
          value={effectiveMuted ? 0 : volume}
          disabled={forceMuted}
          onChange={(event) => {
            const next = Number(event.target.value);
            setVolume(next);
            setMuted(false);
            writeStored(VOLUME_KEY, String(next));
          }}
          className="w-20 shrink-0 accent-primary"
        />
        <div className="relative shrink-0">
          <PlayerButton
            icon="tune"
            label="Ajustes do vídeo"
            variant={settingsOpen ? 'surface' : 'ghost'}
            onClick={() => setSettingsOpen((open) => !open)}
          />
          {settingsOpen && (
            <>
            <button type="button" aria-label="Fechar ajustes" className="fixed inset-0 z-20 cursor-default" onClick={() => setSettingsOpen(false)} />
            <div className="absolute bottom-12 right-0 z-30 grid w-72 gap-3 rounded-xl border border-line bg-surface p-3 shadow-modal">
              <label className="grid gap-1 text-caption text-on-surface-variant">
                Idioma das legendas
                <Select
                  size="sm"
                  placement="top"
                  value={captionTracks.some((track) => track.languageCode === captionLang) ? captionLang : ''}
                  options={[{ value: '', label: 'Desativadas' }, ...captionTracks.map((track) => ({ value: track.languageCode, label: track.label }))]}
                  onChange={(value) => {
                    const next = value;
                    setCaptionLang(next);
                    writeStored(CAPTION_LANG_KEY, next);
                    const target = playerRef.current;
                    target?.loadModule?.('captions');
                    target?.setOption?.('captions', 'fontSize', captionSize);
                    target?.setOption?.('captions', 'track', next ? { languageCode: next } : {});
                  }}
                />
                {captionTracks.length === 0 && choicesSettled && <span>Nenhum idioma disponível neste vídeo.</span>}
              </label>
              <label className="grid gap-1 text-caption text-on-surface-variant">
                Tamanho das legendas
                <Select
                  size="sm"
                  placement="top"
                  value={String(captionSize)}
                  options={CAPTION_SIZES.map((size) => ({ value: String(size.value), label: size.label }))}
                  onChange={(value) => {
                    const next = Number(value);
                    setCaptionSize(next);
                    writeStored(CAPTION_SIZE_KEY, String(next));
                    playerRef.current?.setOption?.('captions', 'fontSize', next);
                  }}
                />
              </label>
              <label className="grid gap-1 text-caption text-on-surface-variant">
                Qualidade do vídeo
                <Select
                  size="sm"
                  placement="top"
                  value={qualities.includes(quality) || quality === 'default' ? quality : 'default'}
                  options={[{ value: 'default', label: 'Automática' }, ...qualities.filter((level) => level !== 'auto' && level !== 'default').map((level) => ({ value: level, label: qualityLabel(level) }))]}
                  onChange={(value) => {
                    const next = value;
                    setQuality(next);
                    writeStored(QUALITY_KEY, next);
                    const target = playerRef.current;
                    if (!target) return;
                    if (next === 'default') {
                      target.setPlaybackQuality?.('default');
                      return;
                    }
                    target.setPlaybackQuality?.(next);
                    target.setPlaybackQualityRange?.(next, next);
                  }}
                />
              </label>
              {visualOptions.length > 0 && (
                <div className="grid gap-2">
                  <p className="text-caption font-semibold text-on-surface">Preferências visuais das legendas</p>
                  {visualOptions.map((option) => (
                    <label key={option.id} className="grid gap-1 text-caption text-on-surface-variant">
                      {option.label}
                      {option.kind === 'range' ? (
                        <input
                          type="range"
                          aria-label={option.label}
                          min={option.min}
                          max={option.max}
                          step={option.step}
                          defaultValue={option.value}
                          onChange={(event) => {
                            const next = Number(event.target.value);
                            playerRef.current?.setOption?.('captions', option.id, next);
                          }}
                          className="accent-primary"
                        />
                      ) : option.kind === 'color' ? (
                        <input
                          type="color"
                          aria-label={option.label}
                          defaultValue={String(option.value)}
                          onChange={(event) => playerRef.current?.setOption?.('captions', option.id, event.target.value)}
                          className="h-8 w-full rounded-lg border border-line bg-surface-container"
                        />
                      ) : (
                        <span className="text-label text-on-surface">{option.value}</span>
                      )}
                    </label>
                  ))}
                </div>
              )}
            </div>
            </>
          )}
        </div>
        <PlayerButton
          icon={fullscreen ? 'fullscreen_exit' : 'fullscreen'}
          label={fullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
          variant="ghost"
          onClick={() => {
            if (document.fullscreenElement) void document.exitFullscreen();
            else void wrapRef.current?.requestFullscreen();
          }}
        />
        <LeaveSessionButton onLeave={onLeave} />
      </div>
    </div>
  );
}
