import { useCallback, useEffect, useRef, useState } from 'react';
import { expectedPosition, formatClock, SEEK_THRESHOLD_S } from '../lib/party/partyClock';
import type { PartyState } from '../lib/party/partyTypes';
import {
  youtubeAtLiveEdge,
  youtubeBroadcastIsLive,
  youtubeEmbedUrl,
  youtubeLiveShouldTakeEdge,
  youtubeRoomFollowsLiveEdge,
} from '../lib/party/youtube';
import { isTauriDesktop } from '../lib/utils';
import {
  CAPTION_SIZES,
  captionVisualChoices,
  normalizeCaptionTracks,
  qualityLabel,
  type CaptionTrackChoice,
  type CaptionVisualChoice,
} from '../lib/party/youtubeControls';
import Button from './ui/Button';
import Icon from './ui/Icon';
import IconButton from './ui/IconButton';

interface YouTubePlayerApi {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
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

const YOUTUBE_END_BAND_S = 30;
const YOUTUBE_END_FULL_S = 8;
const YOUTUBE_LOGO_WIDTH = 116;
const YOUTUBE_LOGO_HEIGHT = 44;

type EndShield = 'off' | 'band' | 'full';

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

function fittedVideoBox(width: number, height: number): { left: number; top: number; width: number; height: number } | null {
  if (width < 8 || height < 8) return null;
  const ratio = 16 / 9;
  let boxWidth = width;
  let boxHeight = boxWidth / ratio;
  if (boxHeight > height) {
    boxHeight = height;
    boxWidth = boxHeight * ratio;
  }
  return {
    left: (width - boxWidth) / 2,
    top: (height - boxHeight) / 2,
    width: boxWidth,
    height: boxHeight,
  };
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
  const [endShield, setEndShield] = useState<EndShield>('off');
  const [frameSize, setFrameSize] = useState({ width: 0, height: 0 });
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

  const alignLive = useCallback((player: YouTubePlayerApi) => {
    const broadcast = youtubeBroadcastIsLive(player.getVideoData?.());
    if (broadcast !== liveRef.current) {
      liveRef.current = broadcast;
      setLive(broadcast);
    }
    if (!broadcast) return false;
    const api = window.YT;
    const duration = player.getDuration() || 0;
    const currentTime = player.getCurrentTime() || 0;
    const room = partyRef.current;
    const expected = expectedPosition(room, serverNow(), duration);
    if (!liveBootRef.current) {
      if (duration <= 0) return true;
      liveBootRef.current = true;
      if (youtubeLiveShouldTakeEdge({ live: true, booted: false, duration, position: room.position, expected })) {
        liveEdgeHoldRef.current = true;
        player.seekTo(duration, true);
        lastObservedRef.current = duration;
        player.playVideo();
        onControl(true, duration);
        return true;
      }
    }
    if (liveEdgeHoldRef.current) {
      if (youtubeRoomFollowsLiveEdge(expected, duration) || youtubeAtLiveEdge(room.position, duration)) {
        liveEdgeHoldRef.current = false;
      } else {
        if (!youtubeAtLiveEdge(currentTime, duration)) {
          player.seekTo(duration, true);
          lastObservedRef.current = duration;
        }
        if (api && player.getPlayerState() !== api.PlayerState.PLAYING) player.playVideo();
        return true;
      }
    }
    const state = player.getPlayerState();
    if (room.playing) {
      if (youtubeRoomFollowsLiveEdge(expected, duration)) {
        if (!youtubeAtLiveEdge(currentTime, duration)) {
          player.seekTo(duration, true);
          lastObservedRef.current = duration;
        }
      } else if (Math.abs(currentTime - expected) > SEEK_THRESHOLD_S) {
        player.seekTo(expected, true);
        lastObservedRef.current = expected;
      }
      if (api && state !== api.PlayerState.PLAYING) player.playVideo();
    } else if (api && state !== api.PlayerState.PAUSED && state !== api.PlayerState.CUED) {
      player.pauseVideo();
    }
    return true;
  }, [onControl, serverNow]);

  const restoreAudio = useCallback((player: YouTubePlayerApi) => {
    player.setVolume?.(Math.round(volumeRef.current * 100));
    if (mutedRef.current || forceMutedRef.current) player.mute?.();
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
        iframe.style.position = 'absolute';
        iframe.style.inset = '0';
        iframe.style.width = '100%';
        iframe.style.height = '100%';
        iframe.style.border = '0';
        iframe.style.pointerEvents = 'none';
        iframe.style.zIndex = '0';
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
              if (frame) {
                frame.style.pointerEvents = 'none';
                frame.style.position = 'absolute';
                frame.style.inset = '0';
                frame.style.zIndex = '0';
              }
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
      const remaining = nextDuration > 0 ? nextDuration - nextCurrent : Infinity;
      const shield: EndShield = broadcast
        ? 'off'
        : nextDuration > 1 && remaining <= YOUTUBE_END_FULL_S
          ? 'full'
          : nextDuration > YOUTUBE_END_FULL_S && remaining <= YOUTUBE_END_BAND_S
            ? 'band'
            : 'off';
      setEndShield(shield);
      if (broadcast) {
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
    const node = frameRef.current;
    if (!node) return;
    const measure = () => setFrameSize({ width: node.clientWidth, height: node.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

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

  useEffect(() => {
    const player = playerRef.current;
    if (!player || !ready || optionProbeRef.current) return;
    player.setVolume(Math.round(volume * 100));
    if (muted || forceMuted) player.mute();
    else player.unMute();
  }, [volume, muted, forceMuted, ready]);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === wrapRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const togglePlay = () => {
    const player = playerRef.current;
    if (!player) return;
    const next = !partyRef.current.playing;
    const position = player.getCurrentTime() || 0;
    if (!next) liveEdgeHoldRef.current = false;
    if (next) player.playVideo();
    else player.pauseVideo();
    onControl(next, position);
  };

  const jumpToLive = () => {
    const player = playerRef.current;
    if (!player) return;
    const edge = player.getDuration() || 0;
    if (edge <= 0) return;
    liveEdgeHoldRef.current = true;
    player.seekTo(edge, true);
    player.playVideo();
    lastObservedRef.current = edge;
    setScrub(null);
    onControl(true, edge);
  };

  const commitSeek = (value: number) => {
    const length = playerRef.current?.getDuration() || duration;
    const toEdge = live && youtubeAtLiveEdge(value, length);
    const target = toEdge ? length : value;
    liveEdgeHoldRef.current = toEdge;
    setScrub(null);
    playerRef.current?.seekTo(target, true);
    lastObservedRef.current = target;
    if (toEdge) playerRef.current?.playVideo();
    onControl(toEdge ? true : partyRef.current.playing, target);
  };

  const shown = scrub ?? current;
  const liveSynced = live && scrub === null && youtubeAtLiveEdge(current, duration);
  const barMax = duration || 0;
  const barValue = live && liveSynced ? barMax : Math.min(shown, barMax);
  const playbackRate = party.playbackRate ?? 1;
  const coverYouTube = !showingVideo;
  const videoBox = fittedVideoBox(frameSize.width, frameSize.height);
  const effectiveMuted = muted || forceMuted;
  const logoHole = videoBox
    ? {
        left: videoBox.left + videoBox.width - YOUTUBE_LOGO_WIDTH,
        top: videoBox.top + videoBox.height - YOUTUBE_LOGO_HEIGHT,
      }
    : null;

  return (
    <div ref={wrapRef} className="relative flex h-full w-full flex-col bg-black">
      <div ref={frameRef} className="relative min-h-0 flex-1">
        <div ref={mountRef} className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-black" />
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
        {endShield !== 'off' && !coverYouTube && videoBox && logoHole && (
          <>
            <div
              className="pointer-events-none absolute z-20 bg-black"
              style={{
                left: 0,
                top: 0,
                right: 0,
                height: endShield === 'full' ? logoHole.top : videoBox.top + 72,
              }}
            />
            {endShield === 'band' && (
              <div
                className="pointer-events-none absolute z-20 bg-black"
                style={{
                  left: videoBox.left,
                  top: videoBox.top + videoBox.height * 0.5,
                  width: videoBox.width,
                  height: videoBox.height * 0.5 - YOUTUBE_LOGO_HEIGHT,
                }}
              />
            )}
            <div
              className="pointer-events-none absolute z-20 bg-black"
              style={{
                left: 0,
                top: logoHole.top,
                width: Math.max(0, logoHole.left),
                height: YOUTUBE_LOGO_HEIGHT,
              }}
            />
            <div
              className="pointer-events-none absolute z-20 bg-black"
              style={{
                left: logoHole.left + YOUTUBE_LOGO_WIDTH,
                top: logoHole.top,
                right: 0,
                height: YOUTUBE_LOGO_HEIGHT,
              }}
            />
            <div
              className="pointer-events-none absolute z-20 bg-black"
              style={{ left: 0, top: logoHole.top + YOUTUBE_LOGO_HEIGHT, right: 0, bottom: 0 }}
            />
          </>
        )}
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
        <IconButton
          icon={party.playing ? 'pause' : 'play_arrow'}
          label={party.playing ? 'Pausar para todos' : 'Tocar para todos'}
          variant="surface"
          onClick={togglePlay}
        />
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
          disabled={!ready || !duration}
          onChange={(event) => setScrub(Number(event.target.value))}
          onPointerUp={(event) => commitSeek(Number((event.target as HTMLInputElement).value))}
          onKeyUp={(event) => {
            if (event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End') {
              commitSeek(Number((event.target as HTMLInputElement).value));
            }
          }}
          className="min-w-0 flex-1 accent-primary"
        />
        {live && (liveSynced ? (
          <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-live px-2 text-micro font-bold tracking-wide text-white">AO VIVO</span>
        ) : (
          <button
            type="button"
            onClick={jumpToLive}
            className="inline-flex h-5 shrink-0 items-center rounded-full border border-line px-2 text-micro font-bold tracking-wide text-on-surface-variant hover:text-on-surface"
          >
            AO VIVO
          </button>
        ))}
        {!live && availableRates.length > 1 && (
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
        <IconButton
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
          <IconButton
            icon="tune"
            label="Ajustes do vídeo"
            variant={settingsOpen ? 'surface' : 'ghost'}
            onClick={() => setSettingsOpen((open) => !open)}
          />
          {settingsOpen && (
            <div className="absolute bottom-12 right-0 z-30 grid max-h-80 w-72 gap-3 overflow-auto rounded-xl border border-line bg-surface p-3 shadow-modal">
              <label className="grid gap-1 text-caption text-on-surface-variant">
                Idioma das legendas
                <select
                  value={captionTracks.some((track) => track.languageCode === captionLang) ? captionLang : ''}
                  onChange={(event) => {
                    const next = event.target.value;
                    setCaptionLang(next);
                    writeStored(CAPTION_LANG_KEY, next);
                    const target = playerRef.current;
                    target?.loadModule?.('captions');
                    target?.setOption?.('captions', 'fontSize', captionSize);
                    target?.setOption?.('captions', 'track', next ? { languageCode: next } : {});
                  }}
                  className="rounded-lg border border-line bg-surface-container px-2 py-2 text-label text-on-surface"
                >
                  <option value="">Desativadas</option>
                  {captionTracks.map((track) => <option key={track.languageCode} value={track.languageCode}>{track.label}</option>)}
                </select>
                {captionTracks.length === 0 && choicesSettled && <span>Nenhum idioma disponível neste vídeo.</span>}
              </label>
              <label className="grid gap-1 text-caption text-on-surface-variant">
                Tamanho das legendas
                <select
                  value={String(captionSize)}
                  onChange={(event) => {
                    const next = Number(event.target.value);
                    setCaptionSize(next);
                    writeStored(CAPTION_SIZE_KEY, String(next));
                    playerRef.current?.setOption?.('captions', 'fontSize', next);
                  }}
                  className="rounded-lg border border-line bg-surface-container px-2 py-2 text-label text-on-surface"
                >
                  {CAPTION_SIZES.map((size) => <option key={size.value} value={size.value}>{size.label}</option>)}
                </select>
              </label>
              <label className="grid gap-1 text-caption text-on-surface-variant">
                Qualidade do vídeo
                <select
                  value={qualities.includes(quality) || quality === 'default' ? quality : 'default'}
                  onChange={(event) => {
                    const next = event.target.value;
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
                  className="rounded-lg border border-line bg-surface-container px-2 py-2 text-label text-on-surface"
                >
                  <option value="default">Automática</option>
                  {qualities.filter((level) => level !== 'auto' && level !== 'default').map((level) => <option key={level} value={level}>{qualityLabel(level)}</option>)}
                </select>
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
          )}
        </div>
        <IconButton
          icon={fullscreen ? 'fullscreen_exit' : 'fullscreen'}
          label={fullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
          variant="ghost"
          onClick={() => {
            if (document.fullscreenElement) void document.exitFullscreen();
            else void wrapRef.current?.requestFullscreen();
          }}
        />
        <Button variant="ghost" size="sm" onClick={onLeave}>Sair</Button>
        {canEnd && (confirmEnd ? (
          <Button variant="danger" size="sm" onClick={() => { setConfirmEnd(false); onEnd(); }} onBlur={() => setConfirmEnd(false)} autoFocus>
            Encerrar para todos?
          </Button>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => setConfirmEnd(true)}>Encerrar</Button>
        ))}
      </div>
    </div>
  );
}
