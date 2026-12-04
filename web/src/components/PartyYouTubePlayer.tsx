import { useCallback, useEffect, useRef, useState } from 'react';
import { expectedPosition, formatClock, SEEK_THRESHOLD_S } from '../lib/party/partyClock';
import type { PartyState } from '../lib/party/partyTypes';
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
  destroy(): void;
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
      width: string;
      height: string;
      videoId: string;
      playerVars: Record<string, string | number>;
      events: {
        onReady: (event: YouTubeEvent) => void;
        onStateChange: (event: YouTubeEvent) => void;
        onError: (event: { data: number }) => void;
        onAutoplayBlocked: () => void;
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
}: PartyYouTubePlayerProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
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
  partyRef.current = party;

  const applyState = useCallback(() => {
    const player = playerRef.current;
    const api = window.YT;
    if (!player || !api || !ready) return;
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
  }, [ready, serverNow]);

  useEffect(() => {
    let cancelled = false;
    let player: YouTubePlayerApi | null = null;
    setReady(false);
    setError(null);
    setNeedsGesture(false);
    void loadYouTubeApi()
      .then((api) => {
        if (cancelled || !mountRef.current) return;
        player = new api.Player(mountRef.current, {
          width: '100%',
          height: '100%',
          videoId: party.source.kind === 'youtube' ? party.source.videoId : '',
          playerVars: {
            autoplay: 0,
            controls: 1,
            enablejsapi: 1,
            playsinline: 1,
            rel: 0,
            origin: window.location.origin,
          },
          events: {
            onReady: () => {
              if (cancelled || !player) return;
              playerRef.current = player;
              setReady(true);
              setDuration(player.getDuration() || 0);
              setAvailableRates(player.getAvailablePlaybackRates?.() ?? [1]);
              if (forceMuted) player.mute();
              applyState();
            },
            onStateChange: (event) => {
              if (cancelled || !player) return;
              const currentParty = partyRef.current;
              const position = player.getCurrentTime() || 0;
              if (event.data === api.PlayerState.ENDED) {
                if (endedSeqRef.current !== currentParty.seq) {
                  endedSeqRef.current = currentParty.seq;
                  onQueueEnded(currentParty.seq, player.getDuration() || position);
                }
                return;
              }
              if (event.data === api.PlayerState.PLAYING) {
                hasPlayedOnceRef.current = true;
                setNeedsGesture(false);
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
            onAutoplayBlocked: () => setNeedsGesture(true),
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
  }, [duration, ready, serverNow, onControl]);

  useEffect(() => {
    const player = playerRef.current;
    if (!player || !ready) return;
    if (forceMuted) player.mute();
    else player.unMute();
  }, [forceMuted, ready]);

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
    if (next) player.playVideo();
    else player.pauseVideo();
    onControl(next, position);
  };

  const commitSeek = (value: number) => {
    setScrub(null);
    playerRef.current?.seekTo(value, true);
    lastObservedRef.current = value;
    onControl(partyRef.current.playing, value);
  };

  const shown = scrub ?? current;
  const playbackRate = party.playbackRate ?? 1;

  return (
    <div ref={wrapRef} className="relative flex h-full w-full flex-col bg-black">
      <div className="relative min-h-0 flex-1">
        <div ref={mountRef} className="h-full w-full bg-black" />
        {needsGesture && !error && (
          <button
            type="button"
            onClick={() => {
              playerRef.current?.playVideo();
              setNeedsGesture(false);
            }}
            className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-black/60 text-white"
          >
            <Icon name="play_arrow" size={48} />
            <span className="text-body font-semibold">Toque para iniciar o YouTube</span>
            <span className="text-caption text-white/70">A reprodução automática pode ser bloqueada pelo navegador</span>
          </button>
        )}
        {error && (
          <div role="alert" className="absolute inset-x-4 top-16 z-20 rounded-xl border border-amber-400/50 bg-black/90 px-4 py-3 text-center text-body text-amber-100 shadow-modal">
            {error}
          </div>
        )}
        <div className="pointer-events-none absolute left-3 top-3 z-10 max-w-[60%] rounded-lg border border-white/20 bg-black/70 px-3 py-1 backdrop-blur-md">
          <p className="truncate text-label font-semibold text-white" title={party.source.title}>{party.source.title}</p>
          <p className="text-caption text-white/70">{party.participants.length} assistindo · YouTube</p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-3 border-t border-line bg-surface/95 px-3 py-2">
        <IconButton
          icon={party.playing ? 'pause' : 'play_arrow'}
          label={party.playing ? 'Pausar para todos' : 'Tocar para todos'}
          variant="surface"
          onClick={togglePlay}
        />
        <span className="w-24 shrink-0 text-center text-label tabular-nums text-on-surface-variant">
          {formatClock(shown)} / {formatClock(duration)}
        </span>
        <input
          type="range"
          aria-label="Posição do vídeo do YouTube"
          min={0}
          max={duration || 0}
          step={0.1}
          value={Math.min(shown, duration || 0)}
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
        {availableRates.length > 1 && (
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
          icon={fullscreen ? 'fullscreen_exit' : 'fullscreen'}
          label={fullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
          variant="ghost"
          onClick={() => {
            if (document.fullscreenElement) void document.exitFullscreen();
            else void wrapRef.current?.requestFullscreen();
          }}
        />
        <Button variant="ghost" size="sm" onClick={onLeave}>Sair</Button>
        {confirmEnd ? (
          <Button variant="danger" size="sm" onClick={() => { setConfirmEnd(false); onEnd(); }} onBlur={() => setConfirmEnd(false)} autoFocus>
            Encerrar para todos?
          </Button>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => setConfirmEnd(true)}>Encerrar</Button>
        )}
      </div>
      <span className="sr-only">Player oficial do YouTube; controles, anúncios e restrições são fornecidos pela plataforma.</span>
    </div>
  );
}
