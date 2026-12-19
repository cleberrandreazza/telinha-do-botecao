import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { expectedPosition, formatClock, SEEK_THRESHOLD_S } from '../lib/party/partyClock';
import { displayedPlaybackTime } from '../lib/party/pendingSeek';
import { usePendingSeek } from '../lib/party/usePendingSeek';
import type { PartyState } from '../lib/party/partyTypes';
import {
  youtubeAtLiveEdge,
  youtubeBroadcastIsLive,
  youtubeEmbedUrl,
  youtubeFrameBox,
  youtubeLiveShouldTakeEdge,
  youtubeRoomFollowsLiveEdge,
  youtubeLiveEdgeTarget,
  youtubeLiveHead,
  youtubeLiveMayReseek,
  youtubeAudioLevel,
} from '../lib/party/youtube';
import {
  loadYouTubeStoryboard,
  parseStoryboardSpec,
  storyboardFrameAt,
  type StoryboardCrop,
  type StoryboardSpec,
} from '../lib/party/youtubeStoryboard';
import { isTauriDesktop } from '../lib/utils';
import { outputMasterGain } from '../lib/streamVolumeGraph';
import { VOICE_SETTINGS_EVENT } from '../lib/voiceSettings';
import {
  CAPTION_SIZES,
  captionVisualChoices,
  normalizeCaptionTracks,
  qualityIsHd,
  qualityLabel,
  qualityMenuLevels,
  youtubeQualityBounds,
  type CaptionTrackChoice,
  type CaptionVisualChoice,
} from '../lib/party/youtubeControls';
import Button from './ui/Button';
import { partyEventTitle } from '../lib/party/partyPoster';
import { SessionPlayerHeader } from './PartySessionExit';
import Icon from './ui/Icon';
import { PlayerButton } from './StreamControls';
import { PlayerControlsBar } from './ui/PlayerControlsBar';
import { PlayerErrorState } from './ui/PlayerErrorState';
import PartyPlayToggle from './PartyPlayToggle';
import PartyPlaybackEnded, { usePlaybackFinished } from './PartyPlaybackEnded';
import { usePartyToggleGate } from '../lib/party/partySteer';
import { partyReadyWaitLabel } from '../lib/party/partyReady';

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
  getPlaybackQuality?(): string;
  /** Fração 0–1 do vídeo que o player já baixou. */
  getVideoLoadedFraction?(): number;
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
  frame.style.border = '0';
  frame.style.zIndex = '0';
  const area = frame.parentElement;
  const box = youtubeFrameBox(area?.clientWidth ?? 0, area?.clientHeight ?? 0);
  if (box.width > 0 && box.height > 0) {
    frame.style.left = `${box.left}px`;
    frame.style.top = `${box.top}px`;
    frame.style.width = `${box.width}px`;
    frame.style.height = `${box.height}px`;
  } else {
    frame.style.inset = '0';
    frame.style.width = '100%';
    frame.style.height = '100%';
  }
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
      else reject(new Error('O vídeo não abriu. Tente de novo em instantes.'));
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
      script.onerror = () => reject(new Error('O vídeo não abriu. Tente de novo em instantes.'));
      document.head.appendChild(script);
    }
    timeout = window.setTimeout(() => reject(new Error('O vídeo não abriu. Tente de novo em instantes.')), 15_000);
  }).catch((error: unknown) => {
    apiPromise = null;
    throw error;
  });
  return apiPromise;
}

function youtubeError(code: number): string {
  if (code === 2) return 'O link deste vídeo não parece válido.';
  if (code === 100) return 'Este vídeo foi removido ou está privado.';
  if (code === 101 || code === 150) return 'Quem publicou este vídeo não permite tocar aqui.';
  return 'Não foi possível tocar este vídeo.';
}

interface PartyYouTubePlayerProps {
  party: PartyState;
  serverNow: () => number;
  forceMuted?: boolean;
  onControl: (playing: boolean, position: number, playbackRate?: number) => void;
  /** Avisa a sala quando este player carregou o vídeo (ou saiu do player, com null). */
  onReadyChange?: (partyId: string, ready: boolean | null) => void;
  onQueueEnded: (expectedSeq: number, position: number) => void;
  onLeave: () => void;
  onEnd: () => void;
  /** Só quem criou o evento encerra para a sala. */
  canEnd?: boolean;
  /** Quem conduz o vídeo: avança, volta, velocidade e "ao vivo". Os demais só pausam, com intervalo. */
  canSteer?: boolean;
  /** Quem pode tirar a sessão do pause. Os demais não iniciam a reprodução. */
  canStart?: boolean;
  /** Botões extras do canto superior direito (Encerrar, Permissões). */
  topActions?: ReactNode;
  /** Passa para o próximo da fila. Só existe quando há item e a pessoa pode conduzir a fila. */
  onNext?: () => void;
}

/** Ponto ao vivo da live neste player (ou a duração, num vídeo comum). */
function liveHeadOf(player: YouTubePlayerApi): number {
  return youtubeLiveHead(player.playerInfo?.progressState, player.getDuration() || 0);
}

function YouTubeSettingsRow({ label, value, onClick }: { label: string; value: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full cursor-pointer items-center justify-between gap-4 px-4 py-3 text-left text-label hover:bg-white/10">
      <span>{label}</span>
      <span className="flex shrink-0 items-center gap-1 text-white/70">
        {value}
        <Icon name="chevron_right" size={16} />
      </span>
    </button>
  );
}

function YouTubeSettingsList({
  title,
  onBack,
  options,
  current,
  empty,
  onPick,
}: {
  title: string;
  onBack: () => void;
  options: { value: string; label: string; hd?: boolean }[];
  current: string;
  empty?: string;
  onPick: (value: string) => void;
}) {
  return (
    <div>
      <button type="button" onClick={onBack} className="flex w-full cursor-pointer items-center gap-2 px-3 py-3 text-left text-label font-semibold hover:bg-white/10">
        <Icon name="chevron_left" size={18} />
        {title}
      </button>
      {options.map((option) => (
        <button key={option.value || 'off'} type="button" onClick={() => onPick(option.value)} className="flex w-full cursor-pointer items-center gap-3 px-4 py-2 text-left text-label hover:bg-white/10">
          <Icon name="check" size={16} className={current === option.value ? 'text-white' : 'invisible'} />
          <span>{option.label}</span>
          {option.hd && <span className="text-[10px] font-bold text-red-500">HD</span>}
        </button>
      ))}
      {empty && <p className="px-4 py-2 text-caption text-white/60">{empty}</p>}
    </div>
  );
}

/** Adaptador do IFrame Player API. O vídeo é carregado diretamente pelo YouTube em cada cliente. */
export default function PartyYouTubePlayer({
  party,
  serverNow,
  forceMuted = false,
  onControl,
  onReadyChange,
  onQueueEnded,
  onLeave,
  onEnd,
  canEnd = false,
  canSteer = true,
  canStart = true,
  topActions,
  onNext,
}: PartyYouTubePlayerProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  // Mantém o iframe recortado (sem título/canal/marca do YouTube) quando a área muda de tamanho.
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const frame = mount.querySelector('iframe');
      if (frame) clipYouTubeFrame(frame);
    });
    observer.observe(mount);
    return () => observer.disconnect();
  }, []);
  const playerRef = useRef<YouTubePlayerApi | null>(null);
  const partyRef = useRef(party);
  const endedSeqRef = useRef<number | null>(null);
  const lastObservedRef = useRef<number | null>(null);
  const hasPlayedOnceRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [duration, setDuration] = useState(0);
  const [current, setCurrent] = useState(0);
  const [scrubbing, setScrubbing] = useState(false);
  const [needsGesture, setNeedsGesture] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [availableRates, setAvailableRates] = useState<number[]>([1]);
  const [showingVideo, setShowingVideo] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [loaded, setLoaded] = useState(0);
  const [chromeHover, setChromeHover] = useState(false);
  const [live, setLive] = useState(false);
  const [storyboard, setStoryboard] = useState<StoryboardSpec | null>(null);
  const [seekHover, setSeekHover] = useState<{ time: number; left: number; crop: StoryboardCrop | null } | null>(null);
  const [brokenSheets, setBrokenSheets] = useState<ReadonlySet<string>>(() => new Set());
  const youtubeId = party.source.kind === 'youtube' ? party.source.videoId : '';
  const seekPreviewLive = live || (party.source.kind === 'youtube' && party.source.live === true);
  const [volume, setVolume] = useState(() => readStoredNumber(VOLUME_KEY, 1, 0, 1));
  const [muted, setMuted] = useState(false);
  const [captionSize, setCaptionSize] = useState(() => readStoredNumber(CAPTION_SIZE_KEY, 0, -1, 3));
  const [captionLang, setCaptionLang] = useState(() => readStoredText(CAPTION_LANG_KEY));
  const [captionTracks, setCaptionTracks] = useState<CaptionTrackChoice[]>([]);
  const [qualities, setQualities] = useState<string[]>([]);
  const [choicesSettled, setChoicesSettled] = useState(false);
  const [quality, setQuality] = useState(() => readStoredText(QUALITY_KEY) || 'default');
  const [playbackQuality, setPlaybackQuality] = useState('');
  const [visualOptions, setVisualOptions] = useState<CaptionVisualChoice[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsPage, setSettingsPage] = useState<'home' | 'captions' | 'size' | 'quality' | 'look'>('home');
  const qualityRef = useRef(quality);
  const captionLangRef = useRef(captionLang);
  const captionSizeRef = useRef(captionSize);
  const canStartRef = useRef(canStart);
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
  const playbackEnd = usePlaybackFinished(party);
  canStartRef.current = canStart;
  volumeRef.current = volume;
  mutedRef.current = muted;
  forceMutedRef.current = forceMuted;
  qualityRef.current = quality;
  captionLangRef.current = captionLang;
  captionSizeRef.current = captionSize;

  const [liveHead, setLiveHead] = useState(0);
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
  const seekLockRef = useRef({ observe, holdRoomSync });
  seekLockRef.current = { observe, holdRoomSync };
  const serverNowRef = useRef(serverNow);
  serverNowRef.current = serverNow;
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
    seekLockRef.current.observe(currentTime, expected);
    const buffering = api ? player.getPlayerState() === api.PlayerState.BUFFERING : false;
    const mayReseek = () => youtubeLiveMayReseek({ buffering, sinceLastSeekMs: Date.now() - lastLiveSeekRef.current });
    const seekLive = (to: number) => {
      if (seekLockRef.current.holdRoomSync(expected)) return;
      player.seekTo(to, true);
      lastObservedRef.current = to;
      lastLiveSeekRef.current = Date.now();
    };
    if (!liveBootRef.current) {
      if (duration <= 0) return true;
      if (!room.playing && !canStartRef.current) {
        if (api && player.getPlayerState() !== api.PlayerState.PAUSED && player.getPlayerState() !== api.PlayerState.CUED) {
          player.pauseVideo();
        }
        return true;
      }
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

  const applyChosenQuality = useCallback((active: YouTubePlayerApi, choice: string) => {
    const bounds = youtubeQualityBounds(choice, active.getAvailableQualityLevels?.() ?? []);
    active.setPlaybackQualityRange?.(bounds.min, bounds.max);
    active.setPlaybackQuality?.(!choice || choice === 'default' || choice === 'auto' ? 'default' : choice);
  }, []);

  const finishOptionProbe = useCallback((active: YouTubePlayerApi) => {
    if (!optionProbeRef.current) return;
    readPlayerChoices(active);
    applyChosenQuality(active, qualityRef.current || 'default');
    optionProbeRef.current = false;
    setChoicesSettled(true);
    if (!partyRef.current.playing) active.pauseVideo?.();
    restoreAudio(active);
  }, [applyChosenQuality, readPlayerChoices, restoreAudio]);

  const applyState = useCallback(() => {
    const player = playerRef.current;
    const api = window.YT;
    if (!player || !api || !ready) return;
    const room = partyRef.current;
    if (playbackEnd.replayingRef.current) return;
    if (!room.playing && (room.ended || playbackEnd.localRef.current)) {
      const state = player.getPlayerState();
      if (state !== api.PlayerState.ENDED && state !== api.PlayerState.PAUSED && state !== api.PlayerState.CUED) {
        player.pauseVideo();
      }
      return;
    }
    if (alignLive(player)) return;
    const length = player.getDuration();
    const expected = expectedPosition(partyRef.current, serverNow(), length);
    const currentTime = player.getCurrentTime();
    seekLockRef.current.observe(currentTime, expected);
    const targetRate = partyRef.current.playbackRate ?? 1;
    if (Math.abs(player.getPlaybackRate() - targetRate) > 0.001) player.setPlaybackRate(targetRate);
    if (Math.abs(currentTime - expected) > SEEK_THRESHOLD_S && !seekLockRef.current.holdRoomSync(expected)) {
      player.seekTo(expected, true);
      lastObservedRef.current = expected;
    }
    const state = player.getPlayerState();
    if (partyRef.current.playing && state !== api.PlayerState.PLAYING) {
      player.playVideo();
    } else if (!partyRef.current.playing && state !== api.PlayerState.PAUSED) {
      player.pauseVideo();
    }
  }, [alignLive, playbackEnd.localRef, ready, serverNow]);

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
        clipYouTubeFrame(iframe);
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
              setBuffering(event.data === api.PlayerState.BUFFERING);
              const active = player;
              const currentParty = partyRef.current;
              const position = player.getCurrentTime() || 0;
              if (event.data === api.PlayerState.ENDED) {
                playbackEnd.mark();
                setShowingVideo(false);
                if (!currentParty.ended && endedSeqRef.current !== currentParty.seq) {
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
              const holdingSeek = seekLockRef.current.holdRoomSync(expectedPosition(currentParty, serverNowRef.current(), active.getDuration() || 0));
              const visible = event.data === api.PlayerState.PLAYING || event.data === api.PlayerState.BUFFERING || (holdingSeek && currentParty.playing);
              setShowingVideo(visible);
              if (event.data === api.PlayerState.PLAYING) {
                hasPlayedOnceRef.current = true;
                setNeedsGesture(false);
                const length = youtubeBroadcastIsLive(active.getVideoData?.()) ? liveHeadOf(active) : (active.getDuration() || 0);
                const roomExpected = expectedPosition(partyRef.current, serverNowRef.current(), length);
                seekLockRef.current.observe(position, roomExpected, true);
                readPlayerChoices(active);
                applyChosenQuality(active, qualityRef.current || 'default');
                if (youtubeBroadcastIsLive(active.getVideoData?.())) {
                  const opening = partyRef.current.position < 1 && !partyRef.current.playing;
                  alignLive(active);
                  if (opening) return;
                }
                if (
                  !currentParty.playing
                  && canStartRef.current
                  && !currentParty.ended
                  && !playbackEnd.replayingRef.current
                  && !seekLockRef.current.holdRoomSync(roomExpected)
                ) {
                  onControl(true, position);
                }
              } else if (
                event.data === api.PlayerState.PAUSED
                && currentParty.playing
                && hasPlayedOnceRef.current
                && !seekLockRef.current.holdRoomSync(expectedPosition(partyRef.current, serverNowRef.current(), active.getDuration() || 0))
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
        if (!cancelled) setError(reason instanceof Error ? reason.message : 'O vídeo não abriu. Tente de novo em instantes.');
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
    noteRoomAnchor(party.position);
  }, [noteRoomAnchor, party.position, party.seq]);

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
      const broadcastNow = youtubeBroadcastIsLive(player.getVideoData?.());
      const timeline = broadcastNow ? liveHeadOf(player) : nextDuration;
      const expectedNow = expectedPosition(partyRef.current, serverNow(), timeline);
      const paint = seekLockRef.current.observe(nextCurrent, expectedNow);
      if (paint) lastObservedRef.current = nextCurrent;
      if (nextDuration > 0 && nextDuration !== duration) setDuration(nextDuration);
      if (paint) setCurrent(nextCurrent);
      const fraction = player.getVideoLoadedFraction?.() ?? 0;
      if (Number.isFinite(fraction)) {
        const nextLoaded = Math.min(1, Math.max(0, fraction));
        setLoaded((prev) => (Math.abs(prev - nextLoaded) < 0.01 ? prev : nextLoaded));
      }
      setBuffering(player.getPlayerState() === api.PlayerState.BUFFERING);
      const reported = player.getPlaybackQuality?.() ?? '';
      if (reported && reported !== 'unknown') {
        setPlaybackQuality((current) => (current === reported ? current : reported));
      }
      if (broadcastNow) setLiveHead(timeline);
      if (seekLockRef.current.holdRoomSync(expectedNow)) return;
      if (broadcastNow) {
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

  useEffect(() => {
    if (seekPreviewLive || !youtubeId) {
      setStoryboard(null);
      return;
    }
    let cancelled = false;
    void loadYouTubeStoryboard(youtubeId).then((spec) => {
      if (cancelled) return;
      setStoryboard(spec ? parseStoryboardSpec(spec) : null);
    });
    return () => {
      cancelled = true;
    };
  }, [youtubeId, seekPreviewLive]);

  const hoverSheet = seekHover?.crop?.sheetUrl ?? '';
  useEffect(() => {
    if (!hoverSheet || brokenSheets.has(hoverSheet)) return;
    const image = new Image();
    image.onerror = () => {
      setBrokenSheets((current) => {
        if (current.has(hoverSheet)) return current;
        const next = new Set(current);
        next.add(hoverSheet);
        return next;
      });
    };
    image.src = hoverSheet;
  }, [hoverSheet, brokenSheets]);

  const gate = usePartyToggleGate(canSteer);
  const waitingLabel = partyReadyWaitLabel(party);
  const waitingForPeers = waitingLabel !== null;
  const reportedReady: boolean | null = error ? null : ready;
  // Prontidão para a sala: o play de todos espera este iframe carregar.
  useEffect(() => {
    onReadyChange?.(party.partyId, reportedReady);
  }, [onReadyChange, party.partyId, reportedReady]);
  // Saiu do player: não segura mais ninguém.
  useEffect(() => () => onReadyChange?.(party.partyId, null), [onReadyChange, party.partyId]);
  const togglePlay = () => {
    const player = playerRef.current;
    if (!player) return;
    if ((partyRef.current.ended || playbackEnd.localRef.current) && !playbackEnd.replayingRef.current) {
      if (!canStart || waitingForPeers || !gate.take()) return;
      playbackEnd.beginReplay();
      commitSeekTime(0);
      player.seekTo(0, true);
      player.playVideo();
      onControl(true, 0);
      return;
    }
    const next = !partyRef.current.playing;
    if (next ? (!canStart || waitingForPeers) : !canSteer) return;
    if (!gate.take()) return;
    const position = player.getCurrentTime() || 0;
    if (!next) liveEdgeHoldRef.current = false;
    if (next) player.playVideo();
    else player.pauseVideo();
    onControl(next, position);
  };

  const jumpToLive = () => {
    const player = playerRef.current;
    if (!player || !canSteer) return;
    if (!partyRef.current.playing && !canStart) return;
    const edge = liveHeadOf(player);
    if (edge <= 0) return;
    liveEdgeHoldRef.current = true;
    commitSeekTime(edge);
    lastObservedRef.current = edge;
    lastLiveSeekRef.current = Date.now();
    player.seekTo(youtubeLiveEdgeTarget(edge), true);
    player.playVideo();
    onControl(true, edge);
  };

  const commitSeek = (value: number) => {
    if (!canSteer) {
      cancelSeek();
      return;
    }
    const active = playerRef.current;
    const length = live && active ? liveHeadOf(active) : active?.getDuration() || duration;
    const toEdge = live && youtubeAtLiveEdge(value, length);
    const target = toEdge ? length : value;
    liveEdgeHoldRef.current = toEdge;
    commitSeekTime(target);
    if (live) lastLiveSeekRef.current = Date.now();
    playerRef.current?.seekTo(toEdge ? youtubeLiveEdgeTarget(target) : target, true);
    lastObservedRef.current = target;
    const resume = toEdge ? partyRef.current.playing || canStart : partyRef.current.playing;
    if (toEdge && resume) playerRef.current?.playVideo();
    onControl(resume, target);
  };

  const shown = displayedPlaybackTime(current, null, isSeeking ? pendingSeekTime : null);
  const liveEdge = liveHead || duration;
  const liveSynced = live && !isSeeking && !scrubbing && youtubeAtLiveEdge(shown, liveEdge);
  const barMax = (live ? liveEdge : duration) || 0;
  const barValue = live && liveSynced ? barMax : Math.min(shown, barMax);
  const hoverCrop = seekHover?.crop && !brokenSheets.has(seekHover.crop.sheetUrl) ? seekHover.crop : null;
  const onSeekHover = (event: MouseEvent<HTMLDivElement>) => {
    if (barMax <= 0) {
      setSeekHover(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const time = ratio * barMax;
    const crop = seekPreviewLive || !storyboard ? null : storyboardFrameAt(storyboard, time, barMax);
    const visible = crop && !brokenSheets.has(crop.sheetUrl) ? crop : null;
    const half = (visible?.width ?? 56) / 2;
    const left = Math.min(rect.width - half, Math.max(half, event.clientX - rect.left));
    setSeekHover({ time, left, crop: visible });
  };
  const playbackRate = party.playbackRate ?? 1;
  const coverYouTube = !showingVideo;
  const playbackLocked = party.playing ? !canSteer : (!canStart || waitingForPeers);
  const loading = !error && !needsGesture && !playbackEnd.showing && (!ready || buffering || (party.playing && !showingVideo));
  const showChrome = chromeHover || settingsOpen || speedOpen || scrubbing || isSeeking;
  const effectiveMuted = muted || forceMuted;

  return (
    <div ref={wrapRef} className="relative flex h-full w-full flex-col bg-black">
      <SessionPlayerHeader
        title={partyEventTitle(party)}
        onBack={onLeave}
        canEnd={canEnd}
        onEnd={onEnd}
        actions={topActions}
        hidden={fullscreen}
      />
      <div
        ref={frameRef}
        onMouseEnter={() => setChromeHover(true)}
        onMouseLeave={() => setChromeHover(false)}
        className="relative min-h-0 flex-1"
      >
        <div ref={mountRef} className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-black" />
        {playbackEnd.showing && !live && (
          <PartyPlaybackEnded
            canReplay={canStart && !waitingForPeers}
            canNext={Boolean(onNext)}
            onReplay={togglePlay}
            onNext={onNext}
          />
        )}
        {!coverYouTube && !error && !playbackEnd.showing && (canSteer || (!party.playing && canStart)) && (
          <button
            type="button"
            aria-label="Pausar para todos"
            onClick={togglePlay}
            className="absolute inset-0 z-10 cursor-pointer"
          />
        )}
        {coverYouTube && !loading && !error && !playbackEnd.showing && (
          <button
            type="button"
            aria-label={waitingLabel ?? (playbackLocked ? 'Só o anfitrião ou um administrador controla o play/pause' : party.playing ? 'Pausar para todos' : 'Tocar para todos')}
            onClick={togglePlay}
            disabled={playbackLocked}
            className="absolute inset-0 z-10 flex cursor-pointer items-center justify-center bg-black disabled:cursor-default"
          >
            {!party.playing && (
              <span className={`relative flex h-16 w-16 items-center justify-center rounded-full border border-white/25 bg-black/65 text-white shadow-xl backdrop-blur ${playbackLocked ? 'opacity-40' : ''}`}>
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
            className="absolute inset-0 z-20 flex cursor-pointer flex-col items-center justify-center gap-2 bg-black/80 text-white"
          >
            <Icon name="play_arrow" size={48} />
            <span className="text-body font-semibold">Toque para entrar na sincronia</span>
          </button>
        )}
        {loading && (
          <div role="status" aria-label="Carregando o vídeo" className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
            <span className="flex h-16 w-16 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur">
              <Icon name="progress_activity" size={34} className="animate-spin" />
            </span>
          </div>
        )}
        {error && (
          <>
            <div className="absolute inset-0 z-10 bg-black" />
            <PlayerErrorState message={error} />
          </>
        )}

        <div className={`player-chrome player-scrim absolute inset-x-0 bottom-0 z-30 transition-opacity duration-medium ${showChrome ? 'opacity-100' : 'pointer-events-none opacity-0'}`}>
        <PlayerControlsBar
          playing={party.playing}
          onTogglePlay={togglePlay}
          onSeekingChange={setScrubbing}
          currentTime={shown}
          duration={live ? 0 : duration}
          isLive={live}
          play={(
            <PartyPlayToggle
              playing={party.playing}
              cooldownLeft={playbackLocked ? 0 : gate.left}
              onToggle={togglePlay}
              disabled={playbackLocked}
              disabledLabel={waitingLabel ?? 'Só o anfitrião ou um administrador controla o play/pause'}
            />
          )}
          seek={{
            value: barValue,
            max: barMax,
            buffered: barMax > 0 ? loaded : 0,
            disabled: !ready || !duration || !canSteer,
            label: live ? 'Posição da live' : 'Posição do vídeo',
            onPreview: previewSeek,
            onCommit: commitSeek,
            onHover: onSeekHover,
            onHoverEnd: () => setSeekHover(null),
            hover: seekHover ? (
              <div
                aria-hidden
                className="pointer-events-none absolute bottom-full z-30 mb-2 flex -translate-x-1/2 flex-col items-center"
                style={{ left: seekHover.left }}
              >
                {hoverCrop && (
                  <div
                    className="overflow-hidden rounded-md border border-white/20 bg-black shadow-modal"
                    style={{
                      width: hoverCrop.width,
                      height: hoverCrop.height,
                      backgroundImage: `url("${hoverCrop.sheetUrl}")`,
                      backgroundPosition: hoverCrop.backgroundPosition,
                      backgroundSize: hoverCrop.backgroundSize,
                      backgroundRepeat: 'no-repeat',
                    }}
                  />
                )}
                <span className="mt-1 rounded bg-black/80 px-2 py-0.5 text-label tabular-nums text-white">{formatClock(seekHover.time)}</span>
              </div>
            ) : null,
          }}
          volume={{
            muted: effectiveMuted,
            value: volume,
            disabled: forceMuted,
            label: 'Volume',
            muteLabel: forceMuted ? 'O som da sala está desligado' : 'Silenciar',
            unmuteLabel: forceMuted ? 'O som da sala está desligado' : 'Ligar o som',
            onToggleMute: () => setMuted((value) => !value),
            onChange: (next) => {
              setVolume(next);
              setMuted(false);
              writeStored(VOLUME_KEY, String(next));
            },
          }}
          fullscreen={{
            active: fullscreen,
            onToggle: () => {
              if (document.fullscreenElement) void document.exitFullscreen();
              else void wrapRef.current?.requestFullscreen();
            },
          }}
          extras={(
            <>
        {live && !liveSynced && canSteer && (party.playing || canStart) && (
          <button
            type="button"
            onClick={jumpToLive}
            className="inline-flex h-9 shrink-0 cursor-pointer items-center rounded-full border border-white/35 px-3 text-xs font-medium tabular-nums text-white hover:bg-white/10"
          >
            {formatClock(shown)} · voltar
          </button>
        )}
        {!live && canSteer && availableRates.length > 1 && (
          <div className="relative shrink-0">
            <Button variant={speedOpen ? 'secondary' : 'ghost'} size="sm" onClick={() => setSpeedOpen((open) => !open)}>{playbackRate}x</Button>
            {speedOpen && (
              <div className="absolute bottom-12 right-0 z-30 grid min-w-28 gap-1 rounded-xl border border-line bg-surface p-2 shadow-modal">
                {availableRates.map((rate) => (
                  <button key={rate} type="button" onClick={() => { setSpeedOpen(false); onControl(partyRef.current.playing, playerRef.current?.getCurrentTime() ?? current, rate); }} className={`cursor-pointer rounded-lg px-3 py-2 text-left text-label hover:bg-surface-container ${playbackRate === rate ? 'bg-primary-container text-on-primary-container' : 'text-on-surface'}`}>{rate}x{playbackRate === rate ? ' · atual' : ''}</button>
                ))}
              </div>
            )}
          </div>
        )}
        <PlayerButton
          icon="closed_caption"
          label={captionLang ? `Legendas: ${captionTracks.find((track) => track.languageCode === captionLang)?.label ?? 'Ativadas'}` : 'Legendas'}
          variant={settingsOpen && settingsPage === 'captions' ? 'active' : 'ghost'}
          onClick={() => {
            setSpeedOpen(false);
            setSettingsOpen((open) => {
              if (open && settingsPage === 'captions') {
                setSettingsPage('home');
                return false;
              }
              setSettingsPage('captions');
              return true;
            });
          }}
        />
        <div className="relative shrink-0">
          <PlayerButton
            icon="settings"
            label="Configurações"
            variant={settingsOpen && settingsPage !== 'captions' ? 'active' : 'ghost'}
            onClick={() => {
              setSettingsPage('home');
              setSettingsOpen((open) => !(open && settingsPage !== 'captions'));
            }}
          />
          {qualityIsHd(playbackQuality) && (
            <span className="pointer-events-none absolute right-0.5 top-0.5 z-10 text-[9px] font-black leading-none tracking-tight text-red-500">HD</span>
          )}
          {settingsOpen && (
            <>
            <button type="button" aria-label="Fechar configurações" className="fixed inset-0 z-20 cursor-default" onClick={() => { setSettingsOpen(false); setSettingsPage('home'); }} />
            <div className="absolute bottom-12 right-0 z-30 w-64 overflow-hidden rounded-xl bg-black/55 py-1 text-white shadow-modal backdrop-blur-md">
              {settingsPage === 'home' && (
                <>
                  {captionTracks.length > 0 && (
                    <YouTubeSettingsRow label="Tamanho das legendas" value={CAPTION_SIZES.find((size) => size.value === captionSize)?.label ?? 'Normal'} onClick={() => setSettingsPage('size')} />
                  )}
                  <YouTubeSettingsRow label="Qualidade" value={!quality || quality === 'default' ? (playbackQuality && qualityLabel(playbackQuality) !== playbackQuality ? `Automático (${qualityLabel(playbackQuality)})` : 'Automático') : qualityLabel(quality)} onClick={() => setSettingsPage('quality')} />
                  {captionTracks.length > 0 && visualOptions.length > 0 && (
                    <YouTubeSettingsRow label="Aparência das legendas" value="" onClick={() => setSettingsPage('look')} />
                  )}
                </>
              )}
              {settingsPage === 'captions' && (
                <YouTubeSettingsList
                  title="Legendas"
                  onBack={() => setSettingsPage('home')}
                  current={captionTracks.some((track) => track.languageCode === captionLang) ? captionLang : ''}
                  options={[{ value: '', label: 'Desativadas' }, ...captionTracks.map((track) => ({ value: track.languageCode, label: track.label }))]}
                  empty={captionTracks.length === 0 ? 'Nenhuma legenda disponível' : ''}
                  onPick={(next) => {
                    setCaptionLang(next);
                    writeStored(CAPTION_LANG_KEY, next);
                    const target = playerRef.current;
                    target?.loadModule?.('captions');
                    target?.setOption?.('captions', 'fontSize', captionSize);
                    target?.setOption?.('captions', 'track', next ? { languageCode: next } : {});
                    setSettingsPage('home');
                  }}
                />
              )}
              {settingsPage === 'size' && (
                <YouTubeSettingsList
                  title="Tamanho das legendas"
                  onBack={() => setSettingsPage('home')}
                  current={String(captionSize)}
                  options={CAPTION_SIZES.map((size) => ({ value: String(size.value), label: size.label }))}
                  onPick={(next) => {
                    const parsed = Number(next);
                    setCaptionSize(parsed);
                    writeStored(CAPTION_SIZE_KEY, String(parsed));
                    playerRef.current?.setOption?.('captions', 'fontSize', parsed);
                    setSettingsPage('home');
                  }}
                />
              )}
              {settingsPage === 'quality' && (
                <YouTubeSettingsList
                  title="Qualidade"
                  onBack={() => setSettingsPage('home')}
                  current={qualities.includes(quality) ? quality : 'default'}
                  options={[
                    ...qualityMenuLevels(qualities).map((level) => ({ value: level, label: qualityLabel(level), hd: qualityIsHd(level) })),
                    { value: 'default', label: 'Automático' },
                  ]}
                  onPick={(next) => {
                    setQuality(next);
                    qualityRef.current = next;
                    writeStored(QUALITY_KEY, next);
                    const target = playerRef.current;
                    if (target) applyChosenQuality(target, next);
                    setSettingsPage('home');
                  }}
                />
              )}
              {settingsPage === 'look' && (
                <div className="grid gap-3 px-4 py-2">
                  <button type="button" onClick={() => setSettingsPage('home')} className="flex cursor-pointer items-center gap-2 text-left text-label font-semibold hover:text-white/80">
                    <Icon name="chevron_left" size={18} />
                    Aparência das legendas
                  </button>
                  {visualOptions.map((option) => (
                    <label key={option.id} className="grid gap-1 text-caption text-white/70">
                      {option.label}
                      {option.kind === 'range' ? (
                        <input
                          type="range"
                          aria-label={option.label}
                          min={option.min}
                          max={option.max}
                          step={option.step}
                          defaultValue={option.value}
                          onChange={(event) => playerRef.current?.setOption?.('captions', option.id, Number(event.target.value))}
                          className="cursor-pointer accent-primary"
                        />
                      ) : option.kind === 'color' ? (
                        <input
                          type="color"
                          aria-label={option.label}
                          defaultValue={String(option.value)}
                          onChange={(event) => playerRef.current?.setOption?.('captions', option.id, event.target.value)}
                          className="h-8 w-full cursor-pointer bg-transparent"
                        />
                      ) : (
                        <span className="text-label text-white">{option.value}</span>
                      )}
                    </label>
                  ))}
                </div>
              )}
            </div>
            </>
          )}
        </div>
            </>
          )}
        />
        </div>
      </div>
    </div>
  );
}
