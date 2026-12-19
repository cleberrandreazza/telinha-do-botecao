import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { expectedPosition, SEEK_THRESHOLD_S } from '../lib/party/partyClock';
import { displayedPlaybackTime } from '../lib/party/pendingSeek';
import { usePendingSeek } from '../lib/party/usePendingSeek';
import type { PartyState } from '../lib/party/partyTypes';
import { mergeVimeoQualities, vimeoEmbedUrl, vimeoPlayingQuality, vimeoQualityIsHd, vimeoQualityLabel, vimeoQualityMenu, type VimeoQualityLevel } from '../lib/party/vimeo';
import { outputMasterGain } from '../lib/streamVolumeGraph';
import { VOICE_SETTINGS_EVENT } from '../lib/voiceSettings';
import { usePartyToggleGate } from '../lib/party/partySteer';
import { partyReadyWaitLabel } from '../lib/party/partyReady';
import Button from './ui/Button';
import { partyEventTitle } from '../lib/party/partyPoster';
import { SessionPlayerHeader } from './PartySessionExit';
import Icon from './ui/Icon';
import { PlayerButton } from './StreamControls';
import { PlayerControlsBar } from './ui/PlayerControlsBar';
import { PlayerErrorState } from './ui/PlayerErrorState';
import PartyPlayToggle from './PartyPlayToggle';
import PartyPlaybackEnded, { usePlaybackFinished } from './PartyPlaybackEnded';

interface VimeoPlayerApi {
  play(): Promise<void>;
  pause(): Promise<void>;
  setCurrentTime(seconds: number): Promise<number>;
  getCurrentTime(): Promise<number>;
  getDuration(): Promise<number>;
  getPaused(): Promise<boolean>;
  setPlaybackRate(rate: number): Promise<number>;
  getPlaybackRate(): Promise<number>;
  setVolume(volume: number): Promise<number>;
  setMuted(muted: boolean): Promise<boolean>;
  getBuffered?(): Promise<Array<{ start: number; end: number }>>;
  getQualities?(): Promise<VimeoQualityLevel[]>;
  getQuality?(): Promise<string>;
  setQuality?(quality: string): Promise<unknown>;
  on(event: string, callback: (data: VimeoEventData) => void): void;
  destroy(): Promise<void>;
  ready(): Promise<void>;
}

interface VimeoEventData {
  seconds?: number;
  duration?: number;
  name?: string;
  message?: string;
  quality?: string;
}

interface VimeoNamespace {
  Player: new (element: HTMLIFrameElement) => VimeoPlayerApi;
}

declare global {
  interface Window {
    Vimeo?: VimeoNamespace;
  }
}

let apiPromise: Promise<VimeoNamespace> | null = null;

const VOLUME_KEY = 'botecao-party-volume';
const QUALITY_KEY = 'botecao-party-vimeo-quality';
const RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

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
    return localStorage.getItem(key) || '';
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

function loadVimeoApi(): Promise<VimeoNamespace> {
  if (window.Vimeo?.Player) return Promise.resolve(window.Vimeo);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise<VimeoNamespace>((resolve, reject) => {
    const finish = () => {
      window.clearTimeout(timeout);
      if (window.Vimeo?.Player) resolve(window.Vimeo);
      else reject(new Error('A API do player do Vimeo não ficou disponível.'));
    };
    let script = document.querySelector<HTMLScriptElement>('script[src="https://player.vimeo.com/api/player.js"]');
    if (!script) {
      script = document.createElement('script');
      script.src = 'https://player.vimeo.com/api/player.js';
      script.async = true;
      document.head.appendChild(script);
    }
    script.addEventListener('load', finish);
    script.addEventListener('error', () => {
      window.clearTimeout(timeout);
      reject(new Error('O vídeo não abriu. Tente de novo em instantes.'));
    });
    const timeout = window.setTimeout(() => reject(new Error('O vídeo não abriu. Tente de novo em instantes.')), 15_000);
  }).catch((error: unknown) => {
    apiPromise = null;
    throw error;
  });
  return apiPromise;
}

function vimeoError(data: VimeoEventData): string {
  if (data.name === 'PasswordError') return 'Este vídeo pede senha.';
  if (data.name === 'PrivacyError') return 'Quem publicou este vídeo não permite tocar aqui.';
  if (data.name === 'NotFoundError') return 'Este vídeo foi removido ou está privado.';
  return 'Não foi possível tocar este vídeo.';
}

function bufferedEndOf(ranges: unknown): number {
  if (!Array.isArray(ranges)) return 0;
  let end = 0;
  for (const range of ranges) {
    const value = Array.isArray(range)
      ? Number(range[1])
      : range && typeof range === 'object' && 'end' in range
        ? Number(range.end)
        : Number.NaN;
    if (Number.isFinite(value)) end = Math.max(end, value);
  }
  return end;
}

function qualityId(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'id' in value && typeof value.id === 'string') return value.id;
  return '';
}

function audioLevel(volume: number, outputGain: number, muted: boolean): { fraction: number; mute: boolean } {
  const raw = Number.isFinite(volume) && Number.isFinite(outputGain) ? volume * outputGain : 0;
  const fraction = Math.min(1, Math.max(0, raw));
  return { fraction, mute: muted || fraction === 0 };
}

interface PartyVimeoPlayerProps {
  party: PartyState;
  serverNow: () => number;
  forceMuted?: boolean;
  onControl: (playing: boolean, position: number, playbackRate?: number) => void;
  /** Avisa a sala quando este player carregou o vídeo (ou saiu do player, com null). */
  onReadyChange?: (partyId: string, ready: boolean | null) => void;
  onQueueEnded: (expectedSeq: number, position: number) => void;
  onLeave: () => void;
  onEnd: () => void;
  canEnd?: boolean;
  canSteer?: boolean;
  /** Quem pode tirar a sessão da pausa. Quem só assiste pausa, mas não inicia. */
  canStart?: boolean;
  topActions?: ReactNode;
  /** Passa para o próximo da fila. Só existe quando há item e a pessoa pode conduzir a fila. */
  onNext?: () => void;
}

/** Player do Vimeo. Cada cliente carrega o vídeo direto; a sala só sincroniza play, pausa e seek. */
export default function PartyVimeoPlayer({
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
}: PartyVimeoPlayerProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<VimeoPlayerApi | null>(null);
  const partyRef = useRef(party);
  const endedSeqRef = useRef<number | null>(null);
  const lastObservedRef = useRef<number | null>(null);
  const hasPlayedOnceRef = useRef(false);
  const syncingRef = useRef(false);
  const volumeRef = useRef(1);
  const mutedRef = useRef(false);
  const forceMutedRef = useRef(forceMuted);
  const canStartRef = useRef(canStart);
  const [ready, setReady] = useState(false);
  const [duration, setDuration] = useState(0);
  const [current, setCurrent] = useState(0);
  const [scrubbing, setScrubbing] = useState(false);
  const [needsGesture, setNeedsGesture] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [showingVideo, setShowingVideo] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [loaded, setLoaded] = useState(0);
  const [chromeHover, setChromeHover] = useState(false);
  const [quality, setQuality] = useState(() => readStoredText(QUALITY_KEY) || 'auto');
  const [qualities, setQualities] = useState<VimeoQualityLevel[]>([]);
  const [playbackQuality, setPlaybackQuality] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const qualityRef = useRef(quality);
  const appliedQualityRef = useRef<string | null>(null);
  const [volume, setVolume] = useState(() => readStoredNumber(VOLUME_KEY, 1, 0, 1));
  const [muted, setMuted] = useState(false);
  const [outputGain, setOutputGain] = useState(outputMasterGain);
  partyRef.current = party;
  qualityRef.current = quality;
  const playbackEnd = usePlaybackFinished(party);
  volumeRef.current = volume;
  mutedRef.current = muted;
  forceMutedRef.current = forceMuted;
  canStartRef.current = canStart;

  const applyAudio = useCallback((player: VimeoPlayerApi) => {
    const level = audioLevel(volumeRef.current, outputMasterGain(), mutedRef.current || forceMutedRef.current);
    void player.setVolume(level.fraction).catch(() => undefined);
    void player.setMuted(level.mute).catch(() => undefined);
  }, []);

  const pullQualities = useCallback(async (player: VimeoPlayerApi) => {
    if (!player.getQualities) return;
    const list = await player.getQualities().catch(() => null);
    if (playerRef.current !== player || !Array.isArray(list)) return;
    const levels = list.filter((item) => item && typeof item.id === 'string');
    setQualities((previous) => mergeVimeoQualities(previous, levels));
    if (player.getQuality) {
      const reported = qualityId(await player.getQuality().catch(() => ''));
      if (playerRef.current === player && reported && reported.toLowerCase() !== 'unknown') {
        setPlaybackQuality(reported);
      }
    }
    const wanted = (qualityRef.current || 'auto').toLowerCase();
    if (wanted === 'auto') return;
    const match = levels.find((item) => item.id.toLowerCase() === wanted);
    if (!match || match.active || appliedQualityRef.current === match.id) return;
    appliedQualityRef.current = match.id;
    await player.setQuality?.(match.id).catch(() => {
      appliedQualityRef.current = null;
    });
  }, []);
  const pullQualitiesRef = useRef(pullQualities);
  pullQualitiesRef.current = pullQualities;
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

  const align = useCallback(async (player: VimeoPlayerApi) => {
    const length = await player.getDuration();
    const currentTime = await player.getCurrentTime();
    const paused = await player.getPaused();
    if (playerRef.current !== player) return;
    if (length > 0) setDuration(length);
    const room = partyRef.current;
    const expected = expectedPosition(room, serverNow(), length);
    if (seekLockRef.current.observe(currentTime, expected)) setCurrent(currentTime);
    if (playbackEnd.replayingRef.current) return;
    if (!room.playing && (room.ended || playbackEnd.localRef.current)) {
      if (!paused) await player.pause().catch(() => undefined);
      return;
    }
    const targetRate = room.playbackRate ?? 1;
    if (Math.abs(currentTime - expected) > SEEK_THRESHOLD_S && !seekLockRef.current.holdRoomSync(expected)) {
      await player.setCurrentTime(expected).catch(() => undefined);
      lastObservedRef.current = expected;
    }
    try {
      const rate = await player.getPlaybackRate();
      if (Math.abs(rate - targetRate) > 0.01) await player.setPlaybackRate(targetRate);
    } catch {
      // O Vimeo recusa velocidades fora de 0,5x–2x.
    }
    if (playerRef.current !== player) return;
    if (room.playing && paused) {
      try {
        await player.play();
        setNeedsGesture(false);
      } catch {
        setNeedsGesture(true);
      }
    } else if (!room.playing && !paused) {
      await player.pause().catch(() => undefined);
    }
  }, [playbackEnd.localRef, playbackEnd.replayingRef, serverNow]);

  useEffect(() => {
    let cancelled = false;
    let player: VimeoPlayerApi | null = null;
    setReady(false);
    setError(null);
    setNeedsGesture(false);
    const videoId = party.source.kind === 'vimeo' ? party.source.videoId : '';
    const hash = party.source.kind === 'vimeo' ? party.source.hash : undefined;
    void loadVimeoApi()
      .then(async (api) => {
        if (cancelled || !mountRef.current || !videoId) return;
        const iframe = document.createElement('iframe');
        iframe.referrerPolicy = 'strict-origin-when-cross-origin';
        iframe.allow = 'autoplay; fullscreen; picture-in-picture; encrypted-media';
        iframe.title = 'Vimeo';
        iframe.className = 'party-vimeo-iframe';
        iframe.src = vimeoEmbedUrl(videoId, hash);
        mountRef.current.replaceChildren(iframe);
        player = new api.Player(iframe);
        playerRef.current = player;
        player.on('play', (data) => {
          if (cancelled) return;
          void pullQualitiesRef.current(player!);
          setShowingVideo(true);
          hasPlayedOnceRef.current = true;
          setNeedsGesture(false);
          const position = typeof data.seconds === 'number' ? data.seconds : 0;
          const roomExpected = expectedPosition(partyRef.current, serverNowRef.current(), 0);
          if (seekLockRef.current.observe(position, roomExpected, true)) setCurrent(position);
          if (seekLockRef.current.holdRoomSync(roomExpected)) return;
          if (!partyRef.current.playing) {
            if (!canStartRef.current) {
              void playerRef.current?.pause().catch(() => undefined);
              return;
            }
            if (partyRef.current.ended || playbackEnd.replayingRef.current) return;
            onControl(true, position);
          }
        });
        player.on('pause', (data) => {
          if (cancelled) return;
          const position = typeof data.seconds === 'number' ? data.seconds : 0;
          if (seekLockRef.current.holdRoomSync(expectedPosition(partyRef.current, serverNowRef.current(), 0))) return;
          setShowingVideo(false);
          if (partyRef.current.playing && hasPlayedOnceRef.current) onControl(false, position);
        });
        player.on('ended', (data) => {
          if (cancelled) return;
          playbackEnd.mark();
          setShowingVideo(false);
          const currentParty = partyRef.current;
          if (currentParty.ended || endedSeqRef.current === currentParty.seq) return;
          endedSeqRef.current = currentParty.seq;
          const position = typeof data.duration === 'number' ? data.duration : (typeof data.seconds === 'number' ? data.seconds : 0);
          onQueueEnded(currentParty.seq, position);
        });
        player.on('seeked', (data) => {
          if (cancelled) return;
          const position = typeof data.seconds === 'number' ? data.seconds : 0;
          const length = typeof data.duration === 'number' ? data.duration : 0;
          const expected = expectedPosition(partyRef.current, serverNowRef.current(), length);
          if (seekLockRef.current.observe(position, expected, true)) setCurrent(position);
        });
        player.on('error', (data) => {
          if (!cancelled) setError(vimeoError(data));
        });
        player.on('bufferstart', () => {
          if (!cancelled) setBuffering(true);
        });
        player.on('bufferend', () => {
          if (!cancelled) setBuffering(false);
        });
        player.on('qualitychange', (data) => {
          if (cancelled) return;
          const next = qualityId(data.quality);
          if (next) setPlaybackQuality(next);
          void pullQualitiesRef.current(player!);
        });
        await player.ready();
        if (cancelled || playerRef.current !== player) return;
        setReady(true);
        applyAudio(player);
        void pullQualitiesRef.current(player);
        await align(player);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : 'O vídeo não abriu. Tente de novo em instantes.');
      });
    return () => {
      cancelled = true;
      playerRef.current = null;
      void player?.destroy().catch(() => undefined);
    };
    // A troca do vídeo remonta o componente no palco.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    noteRoomAnchor(party.position);
  }, [noteRoomAnchor, party.position, party.seq]);

  useEffect(() => {
    const player = playerRef.current;
    if (!player || !ready || syncingRef.current) return;
    syncingRef.current = true;
    void align(player).finally(() => {
      syncingRef.current = false;
    });
  }, [align, party.seq, party.partyId, ready]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const player = playerRef.current;
      if (!player || !ready || syncingRef.current) return;
      syncingRef.current = true;
      void (async () => {
        try {
          const nextDuration = await player.getDuration();
          const nextCurrent = await player.getCurrentTime();
          const paused = await player.getPaused();
          if (playerRef.current !== player) return;
          const previous = lastObservedRef.current;
          const room = partyRef.current;
          const expected = expectedPosition(room, serverNow(), nextDuration);
          const paint = seekLockRef.current.observe(nextCurrent, expected);
          if (paint) lastObservedRef.current = nextCurrent;
          if (nextDuration > 0) setDuration(nextDuration);
          if (paint) setCurrent(nextCurrent);
          const ranges = player.getBuffered ? await player.getBuffered().catch(() => []) : [];
          const bufferedEnd = bufferedEndOf(ranges);
          const fraction = nextDuration > 0 ? Math.min(1, bufferedEnd / nextDuration) : 0;
          if (Number.isFinite(fraction)) setLoaded((prev) => (Math.abs(prev - fraction) < 0.01 ? prev : fraction));
          await pullQualitiesRef.current(player);
          if (seekLockRef.current.holdRoomSync(expected)) {
            if (room.playing && paused) {
              try {
                await player.play();
              } catch {
                setNeedsGesture(true);
              }
            } else if (!room.playing && !paused && !playbackEnd.replayingRef.current) {
              await player.pause().catch(() => undefined);
            }
            return;
          }
          if (room.playing && !paused) {
            const expected = expectedPosition(room, serverNow(), nextDuration);
            const drift = Math.abs(nextCurrent - expected);
            if (previous !== null && Math.abs(nextCurrent - previous) >= 1.5 && drift > SEEK_THRESHOLD_S) {
              onControl(true, nextCurrent);
              return;
            }
            if (drift > SEEK_THRESHOLD_S) {
              await player.setCurrentTime(expected).catch(() => undefined);
              lastObservedRef.current = expected;
            }
          } else if (room.playing && paused) {
            try {
              await player.play();
            } catch {
              setNeedsGesture(true);
            }
          } else if (!room.playing && !paused && !playbackEnd.replayingRef.current) {
            await player.pause().catch(() => undefined);
          }
        } finally {
          syncingRef.current = false;
        }
      })();
    }, 500);
    return () => window.clearInterval(timer);
  }, [onControl, ready, serverNow]);

  useEffect(() => {
    const onVoiceSettings = () => setOutputGain(outputMasterGain());
    window.addEventListener(VOICE_SETTINGS_EVENT, onVoiceSettings);
    return () => window.removeEventListener(VOICE_SETTINGS_EVENT, onVoiceSettings);
  }, []);

  useEffect(() => {
    const player = playerRef.current;
    if (!player || !ready) return;
    const level = audioLevel(volume, outputGain, muted || forceMuted);
    void player.setVolume(level.fraction).catch(() => undefined);
    void player.setMuted(level.mute).catch(() => undefined);
  }, [forceMuted, muted, outputGain, ready, volume]);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === wrapRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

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
      if (!canStartRef.current || waitingForPeers || !gate.take()) return;
      playbackEnd.beginReplay();
      commitSeekTime(0);
      void player.setCurrentTime(0).then(() => player.play()).catch(() => setNeedsGesture(true));
      onControl(true, 0);
      return;
    }
    const next = !partyRef.current.playing;
    if (next ? (!canStartRef.current || waitingForPeers) : !canSteer) return;
    if (!gate.take()) return;
    void player.getCurrentTime().then((position) => {
      if (next) void player.play().catch(() => setNeedsGesture(true));
      else void player.pause().catch(() => undefined);
      onControl(next, position || 0);
    }).catch(() => undefined);
  };

  const commitSeek = (value: number) => {
    if (!canSteer) {
      cancelSeek();
      return;
    }
    commitSeekTime(value);
    lastObservedRef.current = value;
    void playerRef.current?.setCurrentTime(value).catch(() => undefined);
    onControl(partyRef.current.playing, value);
  };

  const shown = displayedPlaybackTime(current, null, isSeeking ? pendingSeekTime : null);
  const playbackRate = party.playbackRate ?? 1;
  const cover = !showingVideo;
  const loading = !error && !needsGesture && !playbackEnd.showing && (!ready || buffering || (party.playing && !showingVideo));
  const showChrome = chromeHover || settingsOpen || speedOpen || scrubbing || isSeeking;
  const qualityLevels = vimeoQualityMenu(qualities);
  const playingQuality = vimeoPlayingQuality(qualities, playbackQuality);
  const chosenQuality = qualityLevels.some((level) => level.id === quality) ? quality : 'auto';
  const playbackLocked = party.playing ? !canSteer : (!canStart || waitingForPeers);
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
        className="relative min-h-0 flex-1"
        onMouseEnter={() => setChromeHover(true)}
        onMouseLeave={() => setChromeHover(false)}
      >
        <div ref={mountRef} className="party-vimeo-frame" />
        <div className="party-vimeo-mask party-vimeo-mask-top" aria-hidden="true" />
        <div className="party-vimeo-mask party-vimeo-mask-brand" aria-hidden="true" />
        <div className="party-vimeo-mask party-vimeo-mask-corner" aria-hidden="true" />
        {playbackEnd.showing && (
          <PartyPlaybackEnded
            canReplay={canStart && !waitingForPeers}
            canNext={Boolean(onNext)}
            onReplay={togglePlay}
            onNext={onNext}
          />
        )}
        {!cover && !error && !playbackEnd.showing && (canSteer || (!party.playing && canStart)) && (
          <button
            type="button"
            aria-label="Pausar para todos"
            onClick={togglePlay}
            className="absolute inset-0 z-10 cursor-pointer"
          />
        )}
        {cover && !loading && !error && !playbackEnd.showing && (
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
              void playerRef.current?.play().then(() => setNeedsGesture(false)).catch(() => undefined);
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

        <div className={`player-chrome player-scrim isolate absolute inset-x-0 bottom-0 z-30 transition-opacity duration-medium ${showChrome ? 'opacity-100' : 'pointer-events-none opacity-0'}`}>
        <PlayerControlsBar
          playing={party.playing}
          onTogglePlay={togglePlay}
          onSeekingChange={setScrubbing}
          currentTime={shown}
          duration={duration}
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
            value: Math.min(shown, duration || 0),
            max: duration || 0,
            buffered: duration > 0 ? loaded : 0,
            disabled: !ready || !duration || !canSteer,
            label: 'Posição do vídeo',
            onPreview: previewSeek,
            onCommit: commitSeek,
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
        {canSteer && (
          <div className="relative shrink-0">
            <Button variant={speedOpen ? 'secondary' : 'ghost'} size="sm" onClick={() => setSpeedOpen((open) => !open)}>{playbackRate}x</Button>
            {speedOpen && (
              <div className="absolute bottom-12 right-0 z-30 grid min-w-28 gap-1 rounded-xl border border-line bg-surface p-2 shadow-modal">
                {RATES.map((rate) => (
                  <button key={rate} type="button" onClick={() => { setSpeedOpen(false); void playerRef.current?.getCurrentTime().then((position) => onControl(partyRef.current.playing, position || current, rate)); }} className={`cursor-pointer rounded-lg px-3 py-2 text-left text-label hover:bg-surface-container ${playbackRate === rate ? 'bg-primary-container text-on-primary-container' : 'text-on-surface'}`}>{rate}x{playbackRate === rate ? ' · atual' : ''}</button>
                ))}
              </div>
            )}
          </div>
        )}
        {qualityLevels.length > 0 && (
        <div className="relative shrink-0">
          <PlayerButton
            icon="settings"
            label="Qualidade"
            variant={settingsOpen ? 'active' : 'ghost'}
            onClick={() => {
              setSpeedOpen(false);
              setSettingsOpen((open) => !open);
              const target = playerRef.current;
              if (target) void pullQualitiesRef.current(target);
            }}
          />
          {vimeoQualityIsHd(playingQuality) && (
            <span className="pointer-events-none absolute right-0.5 top-0.5 z-10 text-[9px] font-black leading-none tracking-tight text-red-500">HD</span>
          )}
          {settingsOpen && (
            <>
              <button type="button" aria-label="Fechar configurações" className="fixed inset-0 z-20 cursor-default" onClick={() => setSettingsOpen(false)} />
              <div className="absolute bottom-12 right-0 z-30 min-w-44 overflow-hidden rounded-xl bg-black/55 py-1 text-white shadow-modal backdrop-blur-md">
                {qualityLevels.map((level) => (
                  <button
                    key={level.id}
                    type="button"
                    onClick={() => {
                      setQuality(level.id);
                      qualityRef.current = level.id;
                      appliedQualityRef.current = level.id;
                      writeStored(QUALITY_KEY, level.id);
                      void playerRef.current?.setQuality?.(level.id).catch(() => {
                        appliedQualityRef.current = null;
                      });
                    }}
                    className="flex w-full cursor-pointer items-center gap-3 px-4 py-2 text-left text-label hover:bg-white/10"
                  >
                    <Icon name="check" size={16} className={chosenQuality === level.id ? 'text-white' : 'invisible'} />
                    <span>{vimeoQualityLabel(level.id, level.label)}</span>
                    {vimeoQualityIsHd(level.id) && <span className="text-[10px] font-bold text-red-500">HD</span>}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setQuality('auto');
                    qualityRef.current = 'auto';
                    appliedQualityRef.current = 'auto';
                    writeStored(QUALITY_KEY, 'auto');
                    void playerRef.current?.setQuality?.('auto').catch(() => undefined);
                  }}
                  className="flex w-full cursor-pointer items-center gap-3 px-4 py-2 text-left text-label hover:bg-white/10"
                >
                  <Icon name="check" size={16} className={chosenQuality === 'auto' ? 'text-white' : 'invisible'} />
                  <span>Automático</span>
                </button>
              </div>
            </>
          )}
        </div>
        )}
            </>
          )}
        />
        </div>
      </div>
    </div>
  );
}
