import { useState, useRef, useEffect, useCallback } from 'react';
import { browserFullscreenMode, toggleFullscreen as toggleFullscreenFor } from '../lib/fullscreen';
import { useHeldVisualDispatch } from '../lib/useHeldVisualUpdate';
import StatsPanel from './StatsPanel';
import StreamControls, { PlayerButton, ZOOM_LEVELS } from './StreamControls';
import { FeedbackBanner } from './ui/FeedbackBanner';
import { PlayerErrorState } from './ui/PlayerErrorState';
import { useZoomPan } from '../lib/useZoomPan';
import {
  PlaybackMonitor,
  resolvePlayback,
  type AudioPlaybackReport,
  type DiagnosticsSnapshot,
  type PlaybackSample,
} from '../lib/diagnostics/index';
import { playbackNotPresented, playbackPresented, playbackRepair } from '../lib/playbackStall';
import { receiverHasPicture, receiverStreamHasLiveVideo, shouldWaitForUnmute } from '../lib/receiverStream';
import {
  P2P_ROUTE_BLOCKED_DESKTOP_MESSAGE,
  P2P_ROUTE_BLOCKED_MESSAGE,
  RECEIVER_PATH_STALL_MS,
  receiverPathStalled,
} from '../lib/receiverIceStall';
import type { PeerInfo } from '../lib/types';
import {
  createStreamVolumeGraph,
  videoElementMuted,
  STREAM_VIEWER_GAIN_MAX,
  type StreamVolumeGraph,
} from '../lib/streamVolumeGraph';
import { isNativeStreamDesktop, isTauriDesktop } from '../lib/utils';
import { liveMpvCanShow, liveMpvEnabled } from '../lib/liveMpv';
import { useLiveMpv } from '../hooks/useLiveMpv';
import { usePlayerChrome } from '../hooks/usePlayerChrome';
import { applyVideoObjectFit, type AutoVideoFit, type VideoFitId } from '../lib/videoFit';
import Icon from './ui/Icon';

interface StreamViewerProps {
  stream: MediaStream;
  nickname: string;
  audienceViewers?: PeerInfo[];
  onClose: () => void;
  mouseInactive: boolean;
  volume: number;
  onVolumeChange: (v: number) => void;
  subscribeStats?: (cb: (snapshot: DiagnosticsSnapshot) => void) => () => void;
  pushPlayback?: (sample: PlaybackSample) => boolean;
  pushAudioPlayback?: (report: AudioPlaybackReport) => boolean;
  onExportDiagnostics?: () => void;
  forceMuted?: boolean;
  onToggleTheater?: () => void;
  theater?: boolean;
  stagePeerId?: string;
  onReconnect?: () => void;
  /** Mini player por cima das listas: só o vídeo e os avisos, sem controles nem etiqueta. */
  compact?: boolean;
  /** Apelido sobre o vídeo. Com uma live só, o cabeçalho do palco já mostra o nome. */
  showNickname?: boolean;
  /** Leva a grade inteira para o mini player. Um controle só, na barra de baixo. */
  onPip?: () => void;
  /** Destaca esta live no palco (botão na barra). Sem ele, o botão não aparece. */
  onToggleSpotlight?: () => void;
  /** Esta live está destacada no palco? */
  spotlightActive?: boolean;
  /** Quantas lives o palco mostra. O mpv atrás do WebView2 só entra com uma. */
  liveSlots?: number;
  /** Enquadramento inicial da live até a pessoa trocar pelo botão. Sem ele, começa em Ajustar. */
  autoFit?: AutoVideoFit;
  /** Recebe a proporção (largura / altura) do vídeo, em loadedmetadata e ao mudar de tamanho. */
  onAspect?: (aspect: number) => void;
}

/** Este navegador tem tela cheia para o player (div no desktop, <video> no iPhone). Sem ela, o botão some. */
const canFullscreen = browserFullscreenMode(true) !== 'none';

export default function StreamViewer({
  stream,
  nickname,
  audienceViewers,
  stagePeerId,
  onClose,
  mouseInactive,
  volume,
  onVolumeChange,
  subscribeStats,
  pushPlayback,
  pushAudioPlayback,
  onExportDiagnostics,
  forceMuted = false,
  onToggleTheater,
  theater,
  compact = false,
  showNickname = true,
  onPip,
  onToggleSpotlight,
  spotlightActive,
  liveSlots = 1,
  autoFit,
  onAspect,
}: StreamViewerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [fitVideo, setFitVideo] = useState<HTMLVideoElement | null>(null);
  const volumeGraphRef = useRef<StreamVolumeGraph | null>(null);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  // forceMuted lido por ref: mutar não pode refazer o attach do stream (recria o grafo e o srcObject → trava).
  const forceMutedRef = useRef(forceMuted);
  forceMutedRef.current = forceMuted;
  const containerRef = useRef<HTMLDivElement>(null);
  // onAspect lido por ref: trocar o callback não pode refazer o attach do stream.
  const onAspectRef = useRef(onAspect);
  onAspectRef.current = onAspect;
  const lastAspectRef = useRef<number | null>(null);
  const [fitMode, setFitMode] = useState<VideoFitId>('contain');
  const [isPaused, setIsPaused] = useState(false);
  const isPausedRef = useRef(false);
  isPausedRef.current = isPaused;
  const [showStats, setShowStats] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [crtState, setCrtState] = useState<'turning-on' | 'on' | 'turning-off' | 'off'>('turning-on');
  const [isLoading, setIsLoading] = useState(true);
  const [pictureWarn, setPictureWarn] = useState(false);
  const [p2pBlocked, setP2pBlocked] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [playError, setPlayError] = useState<string | null>(null);
  const [liveAudio, setLiveAudio] = useState<AudioPlaybackReport | null>(null);
  const [zoomIndex, setZoomIndex] = useState(0);
  const minLoaderDone = useRef(false);
  const streamReady = useRef(false);
  const iceConnectionStateRef = useRef<string | null>(null);
  const stallTimerRef = useRef<number | null>(null);

  const clearP2pStallWarning = useCallback(() => {
    setP2pBlocked(false);
    if (stallTimerRef.current !== null) {
      window.clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
  }, []);

  const snapVideoToLiveEdge = useCallback(
    (opts?: { maxLagSec?: number; holdFromEndSec?: number; requirePlaying?: boolean }) => {
      const video = videoRef.current;
      if (!video) return;
      if (opts?.requirePlaying && video.paused) return;
      const { buffered } = video;
      if (buffered.length === 0) return;
      const liveEdge = buffered.end(buffered.length - 1);
      const hold = opts?.holdFromEndSec ?? 0;
      const maxLag = opts?.maxLagSec ?? 0.25;
      if (liveEdge - video.currentTime > maxLag) {
        try {
          video.currentTime = Math.max(0, liveEdge - hold);
        } catch {
          // seek fora do range durante transição de buffer
        }
      }
    },
    [],
  );

  const setVideoElement = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node;
    setFitVideo(node);
    if (!node || !stream) return;
    // No Desktop (WebView2) o elemento recebe um MediaStream novo com as
    // faixas: é assim que a v0.1.27 pintava. O stream remoto atribuído direto
    // deixa o decoder preto.
    node.srcObject = isNativeStreamDesktop() ? new MediaStream(stream.getTracks()) : stream;
    void node.play().catch(() => {});
  }, [stream]);

  // ── Attach stream to video ──
  useEffect(() => {
    if (videoRef.current && stream) {
      volumeGraphRef.current?.destroy();
      volumeGraphRef.current = createStreamVolumeGraph(stream);

      setIsLoading(true);
      setP2pBlocked(false);
      minLoaderDone.current = false;
      streamReady.current = false;

      const video = videoRef.current;
      const level = volumeRef.current;
      const graph = volumeGraphRef.current;
      if (graph) {
        graph.setGain(level);
        graph.setForceMuted(forceMutedRef.current || level === 0);
        video.muted = true;
        video.volume = Math.min(1, level);
        void graph.resume();
      }
      iceConnectionStateRef.current = null;

      const tryFinishLoading = () => {
        if (minLoaderDone.current && streamReady.current) {
          setIsLoading(false);
        }
      };

      // Proporção do vídeo: só avisa quando muda. Com dimensão zero (ainda sem quadro), não avisa.
      const reportAspect = () => {
        if (!(video.videoWidth > 0 && video.videoHeight > 0)) return;
        const aspect = video.videoWidth / video.videoHeight;
        if (aspect === lastAspectRef.current) return;
        lastAspectRef.current = aspect;
        onAspectRef.current?.(aspect);
      };
      const onPlaying = () => {
        snapVideoToLiveEdge();
        streamReady.current = true;
        clearP2pStallWarning();
        tryFinishLoading();
      };
      const markReady = () => {
        if (receiverHasPicture({ videoWidth: video.videoWidth, readyState: video.readyState })) {
          snapVideoToLiveEdge();
          clearP2pStallWarning();
          onPlaying();
        }
      };
      const onLoadedMetadata = () => {
        reportAspect();
        onPlaying();
        markReady();
      };

      // Listen BEFORE setting srcObject to catch early events (canvas streams fire instantly)
      video.addEventListener('playing', onPlaying);
      video.addEventListener('loadedmetadata', onLoadedMetadata);
      video.addEventListener('resize', reportAspect);

      const liveVideoTrack = () => stream.getVideoTracks().find((track) => track.readyState === 'live') ?? null;
      const streamOnElement = () => {
        const current = video.srcObject;
        return current instanceof MediaStream ? current : null;
      };
      const bindCanonical = () => {
        if (shouldWaitForUnmute(liveVideoTrack(), video.srcObject === stream || streamOnElement() !== null)) return;
        if (!receiverStreamHasLiveVideo(stream) && stream.getTracks().length === 0) return;
        // No Desktop (WebView2) um MediaStream novo com as mesmas faixas é o
        // que pinta; atribuir o stream do ontrack direto deixa o decoder preto.
        video.srcObject = isNativeStreamDesktop() ? new MediaStream(stream.getTracks()) : stream;
        void video.play().catch(() => {});
      };
      const describePlayError = (err: unknown) => {
        if (err instanceof DOMException || err instanceof Error) return `${err.name}: ${err.message}`;
        return String(err);
      };
      const startPlayback = async () => {
        if (shouldWaitForUnmute(liveVideoTrack(), video.srcObject === stream)) return;
        bindCanonical();
        const level = volumeRef.current;
        const wantSound = level > 0 && !forceMutedRef.current;
        const graph = volumeGraphRef.current;
        if (graph) {
          graph.setGain(level);
          graph.setForceMuted(!wantSound);
          video.muted = true;
          video.volume = Math.min(1, level);
        } else {
          video.volume = wantSound ? Math.min(1, level) : 0;
          video.muted = !wantSound;
        }
        let audibleError: string | null = null;
        let mutedError: string | null = null;
        const blockedByPolicy = (err: unknown) => err instanceof DOMException && err.name === 'NotAllowedError';
        try {
          await video.play();
        } catch (err) {
          if (!blockedByPolicy(err)) return;
          audibleError = describePlayError(err);
          if (wantSound) {
            video.muted = true;
            try {
              await video.play();
            } catch (mutedErr) {
              if (!blockedByPolicy(mutedErr)) return;
              mutedError = describePlayError(mutedErr);
            }
          }
        }
        if (cancelled) return;
        const result = resolvePlayback({
          wantSound,
          audibleError: wantSound ? audibleError : null,
          mutedError: wantSound ? mutedError : audibleError,
        });
        video.muted = videoElementMuted(!!volumeGraphRef.current, result.muted);
        setAudioBlocked(result.blocked);
        setPlayError(result.error);
        if (result.error) console.warn('[WebRTC] play()', result.error);
      };
      let cancelled = false;
      const onTrackChange = () => {
        for (const track of stream.getVideoTracks()) track.addEventListener('unmute', onUnmute);
        void startPlayback();
      };
      stream.addEventListener('addtrack', onTrackChange);
      stream.addEventListener('removetrack', onTrackChange);
      const onUnmute = () => {
        bindCanonical();
        snapVideoToLiveEdge();
        markReady();
        onLoadedMetadata();
      };
      for (const track of stream.getVideoTracks()) {
        track.addEventListener('unmute', onUnmute);
      }
      void startPlayback();
      const onFrame = () => {
        if (!cancelled) onPlaying();
      };
      if (typeof video.requestVideoFrameCallback === 'function') {
        video.requestVideoFrameCallback(onFrame);
      }

      // Minimum loader display time (lets CRT animation play)
      const minTimer = setTimeout(() => {
        minLoaderDone.current = true;
        tryFinishLoading();
      }, 800);

      const stallStarted = performance.now();
      const showP2pBlocked = () => {
        setP2pBlocked(true);
        setIsLoading(false);
        setPictureWarn(false);
      };
      const onP2pBlocked = () => showP2pBlocked();
      window.addEventListener('telinha-p2p-blocked', onP2pBlocked);
      stallTimerRef.current = window.setTimeout(() => {
        stallTimerRef.current = null;
        const track = liveVideoTrack();
        const probe = {
          trackMuted: track?.muted ?? true,
          iceConnectionState: iceConnectionStateRef.current,
          hasPicture: receiverHasPicture({
            videoWidth: video.videoWidth,
            readyState: video.readyState,
          }),
          elapsedMs: performance.now() - stallStarted,
        };
        if (receiverPathStalled(probe)) showP2pBlocked();
      }, RECEIVER_PATH_STALL_MS);

      // Fallback: poll for already-playing state (catches edge cases)
      const fallbackCheck = setInterval(() => {
        if (!video.paused && receiverHasPicture({ videoWidth: video.videoWidth, readyState: video.readyState })) {
          streamReady.current = true;
          clearP2pStallWarning();
          tryFinishLoading();
          clearInterval(fallbackCheck);
        }
      }, 100);

      return () => {
        cancelled = true;
        volumeGraphRef.current?.destroy();
        volumeGraphRef.current = null;
        video.removeEventListener('playing', onPlaying);
        video.removeEventListener('loadedmetadata', onLoadedMetadata);
        video.removeEventListener('resize', reportAspect);
        stream.removeEventListener('addtrack', onTrackChange);
        stream.removeEventListener('removetrack', onTrackChange);
        for (const track of stream.getVideoTracks()) {
          track.removeEventListener('unmute', onUnmute);
        }
        clearTimeout(minTimer);
        if (stallTimerRef.current !== null) {
          window.clearTimeout(stallTimerRef.current);
          stallTimerRef.current = null;
        }
        window.removeEventListener('telinha-p2p-blocked', onP2pBlocked);
        clearInterval(fallbackCheck);
      };
    }
  }, [stream, clearP2pStallWarning, snapVideoToLiveEdge]);

  // Desktop: a janela pode ficar oculta (Pet) enquanto a live chega. Ao voltar
  // a ficar visível/focada, retoma o vídeo do live edge em vez de deixar o
  // `<video>` pausado ou num quadro preto (videoWidth === 0).
  useEffect(() => {
    if (!isTauriDesktop()) return;
    const resumeIfVisible = () => {
      if (document.visibilityState !== 'visible') return;
      const video = videoRef.current;
      if (!video) return;
      if (!stream.getVideoTracks().some((track) => track.readyState === 'live')) return;
      snapVideoToLiveEdge();
      if (video.paused || video.videoWidth === 0) void video.play().catch(() => {});
    };
    document.addEventListener('visibilitychange', resumeIfVisible);
    window.addEventListener('focus', resumeIfVisible);
    resumeIfVisible();
    return () => {
      document.removeEventListener('visibilitychange', resumeIfVisible);
      window.removeEventListener('focus', resumeIfVisible);
    };
  }, [stream, snapVideoToLiveEdge]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let attempts = 0;
    let previousTime = video.currentTime;
    let decoded = 0;
    let presented: number | null = null;
    let connection: string | null = null;
    const unsubscribe = subscribeStats?.((snapshot) => {
      connection = snapshot.sample.connectionState;
      iceConnectionStateRef.current = snapshot.sample.iceConnectionState;
      decoded = snapshot.sample.inbound?.decodedFps ?? 0;
      presented = snapshot.sample.playback?.presentedFps ?? null;
    });
    const timer = window.setInterval(() => {
      snapVideoToLiveEdge({ maxLagSec: 0.35, holdFromEndSec: 0.05, requirePlaying: true });
      const current = video.currentTime;
      const probe = {
        connectionState: connection,
        decodedFps: decoded,
        presentedFps: presented,
        currentTime: current,
        previousCurrentTime: previousTime,
        readyState: video.readyState,
        videoWidth: video.videoWidth,
        paused: video.paused,
        liveVideo: stream.getVideoTracks().some((track) => track.readyState === 'live'),
      };
      previousTime = current;
      const stuck = playbackNotPresented(probe);
      // O WebView2 pode não disparar o `unmute`/`playing` da track mesmo com o
      // decoder entregando quadros. Se o elemento já tem metadata (readyState
      // >= 2) ou o decoder mediu FPS, encerra o loader e garante o play.
      if ((decoded ?? 0) > 0 || video.readyState >= 2 || video.videoWidth > 0) {
        streamReady.current = true;
        setIsLoading(false);
        if (video.paused) void video.play().catch(() => {});
      }
      if (!stuck) {
        if (playbackPresented(probe) || receiverHasPicture({
          videoWidth: video.videoWidth,
          readyState: video.readyState,
          framePresented: presented != null && presented > 0,
        })) {
          streamReady.current = true;
          clearP2pStallWarning();
          setIsLoading(false);
          setPictureWarn(false);
          attempts = 0;
        }
        return;
      }
      const action = playbackRepair(attempts);
      attempts += 1;
      if (action === 'rebind') {
        if (video.readyState > 0 && video.paused) void video.play().catch(() => {});
        return;
      }
      setPictureWarn(true);
    }, 2500);
    return () => {
      unsubscribe?.();
      window.clearInterval(timer);
    };
  }, [stream, subscribeStats, clearP2pStallWarning, snapVideoToLiveEdge]);

  // ── CRT turn-on animation ──
  useEffect(() => {
    setCrtState('turning-on');
    const timer = setTimeout(() => setCrtState('on'), 600);
    return () => clearTimeout(timer);
  }, [stream]);

  // ── Zoom ──
  // Trocar de live volta o zoom para 100%.
  useEffect(() => {
    setZoomIndex(0);
  }, [stream]);

  const zoomIn = useCallback(() => {
    setZoomIndex((index) => Math.min(index + 1, ZOOM_LEVELS.length - 1));
  }, []);

  const zoomOut = useCallback(() => {
    setZoomIndex((index) => Math.max(index - 1, 0));
  }, []);

  const resetZoom = useCallback(() => {
    setZoomIndex(0);
  }, []);

  /** Zoom atual (1 = 100%). */
  const zoom = ZOOM_LEVELS[zoomIndex];

  // Zoom + arrasto: com zoom > 1, arrastar sobre o vídeo move o quadro
  // (limitado às bordas). O pan é local do player.
  const { pan, dragging, onPointerDown, onPointerMove, onPointerUp, onPointerCancel } = useZoomPan(containerRef, zoom);

  // Prova do mpv atrás do WebView2: o <video> continua vivo para o som e como reserva.
  const liveMpvWanted = liveMpvCanShow({
    enabled: liveMpvEnabled(isNativeStreamDesktop()),
    compact,
    zoom,
    paused: isPaused,
    slots: liveSlots,
  });
  // Sem controles montados (compact) o enquadramento fica em Ajustar, como antes.
  const { showing: liveMpvShowing } = useLiveMpv({
    sharerId: stagePeerId,
    containerRef,
    wanted: liveMpvWanted,
    fit: compact ? 'contain' : fitMode,
  });

  // Mini player: o vídeo volta a Ajustar mesmo que o palco estivesse em Preencher. Ao voltar ao palco, o botão reaplica o enquadramento.
  useEffect(() => {
    if (compact && fitVideo) applyVideoObjectFit(fitVideo, 'contain');
  }, [compact, fitVideo]);

  // Volume 0 silencia. Desmutar fica no gesto (botão ou slider), não neste efeito.
  const applyStreamVolume = useCallback((gain: number) => {
    const video = videoRef.current;
    const graph = volumeGraphRef.current;
    const silenced = forceMuted || gain === 0;
    if (graph) {
      graph.setGain(gain);
      graph.setForceMuted(silenced);
      if (video) {
        video.muted = true;
        video.volume = Math.min(1, gain);
      }
      void graph.resume();
    } else if (video) {
      video.volume = Math.min(1, gain);
      video.muted = silenced;
    }
  }, [forceMuted]);

  useEffect(() => {
    applyStreamVolume(volume);
  }, [volume, applyStreamVolume]);

  const describePlayError = (err: unknown) => {
    if (err instanceof DOMException || err instanceof Error) return `${err.name}: ${err.message}`;
    return String(err);
  };

  const commitVolume = (value: number) => {
    onVolumeChange(value);
    applyStreamVolume(value);
    if (value === 0) return;
    const video = videoRef.current;
    if (!video) return;
    void volumeGraphRef.current?.resume();
    video.play().then(() => {
      setAudioBlocked(false);
      setPlayError(null);
    }).catch((err) => {
      const text = describePlayError(err);
      setPlayError(text);
      setAudioBlocked(true);
      console.warn('[WebRTC] play()', text);
    });
  };

  const enableAudio = () => {
    commitVolume(volumeRef.current > 0 ? volumeRef.current : 0.7);
  };

  // ── Play/Pause ──
  const togglePause = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const next = !isPausedRef.current;
    isPausedRef.current = next;
    setIsPaused(next);
    if (next) video.pause();
    else void video.play();
  }, []);
  const holdPlayback = () => {
    const video = videoRef.current;
    if (!video) return;
    if (isPausedRef.current) {
      if (!video.paused) video.pause();
      return;
    }
    if (video.readyState === 0) return;
    if (video.paused) void video.play().catch(() => {});
  };

  // ── Fullscreen ──
  // iPhone: a div não entra em tela cheia; o botão usa o próprio <video> (lib/fullscreen.ts).
  const toggleFullscreen = useCallback(() => {
    toggleFullscreenFor(containerRef.current, videoRef.current);
  }, []);

  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (target) {
      const tag = target.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || target.isContentEditable) return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoomIn();
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      zoomOut();
    } else if (event.key === '0') {
      event.preventDefault();
      resetZoom();
    } else if (event.key === 'f' || event.key === 'F') {
      event.preventDefault();
      toggleFullscreen();
    }
  }, [zoomIn, zoomOut, resetZoom, toggleFullscreen]);

  // Controles por cima da live: mesma regra da Watch Party (usePlayerChrome). Pausar não fixa.
  const chrome = usePlayerChrome();
  const gestureRef = useRef({ x: 0, y: 0, moved: false });
  const showChrome = chrome.visible;

  const onStagePointerDown = (event: React.PointerEvent<HTMLVideoElement>) => {
    gestureRef.current = { x: event.clientX, y: event.clientY, moved: false };
    containerRef.current?.focus({ preventScroll: true });
    onPointerDown(event);
  };
  const onStagePointerMove = (event: React.PointerEvent<HTMLVideoElement>) => {
    const gesture = gestureRef.current;
    if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 6) gesture.moved = true;
    onPointerMove(event);
  };
  const onStageDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, input, a, select, textarea, [data-player-controls], .player-chrome')) return;
    if (gestureRef.current.moved || isLoading) return;
    toggleFullscreen();
  };

  useEffect(() => {
    const handler = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', handler);
    return () => document.removeEventListener('fullscreenchange', handler);
  }, []);

  // ── Close with CRT turn-off animation ──
  const handleClose = useCallback(() => {
    setCrtState('turning-off');
    setTimeout(() => {
      onClose();
    }, 500);
  }, [onClose]);

  // ── Live diagnostics: playback always, React only while the panel is open ──
  const [snapshot, setSnapshot] = useState<DiagnosticsSnapshot | null>(null);
  const [livePlayback, setLivePlayback] = useState<PlaybackSample | null>(null);
  const holdSnapshot = useHeldVisualDispatch(setSnapshot);
  const holdLivePlayback = useHeldVisualDispatch(setLivePlayback);
  const holdLiveAudio = useHeldVisualDispatch(setLiveAudio);
  const showStatsRef = useRef(false);
  const latestPlayback = useRef<PlaybackSample | null>(null);
  const pushPlaybackRef = useRef(pushPlayback);
  const pushAudioRef = useRef(pushAudioPlayback);
  const exportRef = useRef(onExportDiagnostics);
  const blockedRef = useRef(false);
  const playErrorRef = useRef<string | null>(null);
  showStatsRef.current = showStats;
  pushPlaybackRef.current = pushPlayback;
  pushAudioRef.current = pushAudioPlayback;
  exportRef.current = onExportDiagnostics;
  blockedRef.current = audioBlocked;
  playErrorRef.current = playError;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const monitor = new PlaybackMonitor(video, (sample) => {
      latestPlayback.current = sample;
      const accepted = pushPlaybackRef.current?.(sample) ?? false;
      if (showStatsRef.current && !accepted) holdLivePlayback(sample);
    });
    monitor.start();
    const reportAudio = () => {
      const current = video.srcObject instanceof MediaStream ? video.srcObject : stream;
      const report: AudioPlaybackReport = {
        // Com o grafo de volume o som sai por ele e o `<video>` fica sempre mudo: vale o que a pessoa escolheu.
        muted: volumeGraphRef.current ? forceMutedRef.current || volumeRef.current === 0 : video.muted,
        volume: video.volume,
        paused: video.paused,
        blocked: blockedRef.current,
        playError: playErrorRef.current,
        elementAudioTracks: current.getAudioTracks().length,
        readyState: video.readyState,
      };
      const accepted = pushAudioRef.current?.(report) ?? false;
      if (showStatsRef.current && !accepted) holdLiveAudio(report);
    };
    reportAudio();
    const audioTimer = setInterval(reportAudio, 1000);
    return () => {
      monitor.stop();
      clearInterval(audioTimer);
    };
  }, [stream]);

  useEffect(() => {
    if (!showStats) return;
    holdLivePlayback(latestPlayback.current);
    if (!subscribeStats) return;
    let active = true;
    const unsubscribe = subscribeStats((next) => {
      if (active) holdSnapshot(next);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [showStats, subscribeStats]);

  const videoTrack = stream.getVideoTracks()[0];
  const settings = videoTrack?.getSettings();
  const trackRequestedFps = typeof settings?.frameRate === 'number' ? settings.frameRate : null;

  const containerStyle: React.CSSProperties = !showChrome ? { cursor: 'none' } : {};

  const controls = (
    <StreamControls
      nickname={nickname}
      audienceViewers={audienceViewers}
      volumeGainMax={STREAM_VIEWER_GAIN_MAX}
      muted={volume === 0 || forceMuted}
      volume={volume}
      onVolumeChange={commitVolume}
      onToggleMute={() => commitVolume(volume === 0 ? 0.7 : 0)}
      fitVideo={fitVideo}
      fitAuto={autoFit}
      onFitMode={setFitMode}
      paused={isPaused}
      onTogglePause={togglePause}
      zoom={zoom}
      onZoomChange={(next) => setZoomIndex(Math.max(0, ZOOM_LEVELS.findIndex((level) => level === next)))}
      fullscreen={isFullscreen}
      onToggleFullscreen={canFullscreen ? toggleFullscreen : undefined}
      onShowStats={subscribeStats ? () => setShowStats((open) => !open) : undefined}
      statsActive={showStats}
      onToggleTheater={onToggleTheater}
      theater={theater}
      onPip={onPip}
      onToggleSpotlight={onToggleSpotlight}
      spotlightActive={spotlightActive}
    />
  );

  return (
    <div
      ref={containerRef}
      style={containerStyle}
      tabIndex={compact ? -1 : 0}
      onKeyDown={compact ? undefined : handleKeyDown}
      {...chrome.area}
      onDoubleClick={compact ? undefined : onStageDoubleClick}
      aria-label="Player da live assistida"
      data-native-mpv-viewport={liveMpvShowing ? '' : undefined}
      data-zoomed={zoom > 1 ? '' : undefined}
      className={`relative w-full h-full flex items-center justify-center ${liveMpvShowing ? 'bg-transparent' : 'bg-black'} rounded-none overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60 transition-opacity duration-fast ease-out ${
 crtState === 'turning-on' ? 'animate-fade-in' : ''
 } ${crtState === 'turning-off' ? 'opacity-0' : 'opacity-100'}`}
    >
      <video
          ref={setVideoElement}
          data-stage-peer={stagePeerId}
          autoPlay
          muted
          playsInline
          onPointerDown={onStagePointerDown}
          onPointerMove={onStagePointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onClick={(event) => event.preventDefault()}
          onPlay={holdPlayback}
          onPause={holdPlayback}
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: 'center center',
            touchAction: zoom > 1 ? 'none' : undefined,
            cursor: zoom > 1 ? (dragging ? 'grabbing' : 'grab') : undefined,
          }}
          className={`w-full h-full ${liveMpvShowing ? 'bg-transparent' : 'bg-black'} rounded-none transition-opacity ${
 liveMpvShowing || (isLoading && !p2pBlocked) ? 'opacity-0' : 'opacity-100'
 } ${dragging ? '' : 'transition-transform duration-fast ease-out'}`}
        />

      {(pictureWarn || p2pBlocked) && (
        <PlayerErrorState
          compact={compact}
          icon="error"
          message={
            p2pBlocked
              ? (isNativeStreamDesktop() ? P2P_ROUTE_BLOCKED_DESKTOP_MESSAGE : P2P_ROUTE_BLOCKED_MESSAGE)
              : 'A conexão está ativa e o vídeo está sendo decodificado, mas a imagem não aparece. Peça para quem transmite parar e compartilhar de novo.'
          }
        />
      )}

      {/* Carregando: só a mensagem, sem animação pesada sobre o vídeo */}
      {isLoading && !p2pBlocked && !liveMpvShowing && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black animate-fade-in">
          {compact ? (
            <div className="flex min-w-0 items-center gap-2 px-3 text-caption text-on-surface-variant">
              <Icon name="sync" size={14} className="shrink-0 text-primary animate-spin" />
              <span className="truncate">Conectando…</span>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 text-center px-6">
              <Icon name="sync" size={24} className="text-primary animate-spin" />
              <h3 className="font-headline-md text-title font-semibold text-on-surface">Conectando à transmissão…</h3>
              <p className="text-body text-on-surface-variant">{nickname}</p>
            </div>
          )}
        </div>
      )}

      {showStats && !compact && (
        <div className="absolute top-16 right-4 z-30">
          <StatsPanel
            snapshot={snapshot}
            trackRequestedFps={trackRequestedFps}
            livePlayback={snapshot?.sample.playback ?? livePlayback}
            liveAudio={snapshot?.sample.audio ? null : liveAudio}
            onClose={() => setShowStats(false)}
            onExport={() => exportRef.current?.()}
          />
        </div>
      )}

      {!compact && showNickname && (
        <div
          {...chrome.bar}
          className={`absolute top-3 left-3 z-10 flex items-center gap-2 transition-opacity duration-medium max-w-[calc(100%-4.25rem)] ${showChrome ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
        >
          <div className="flex min-w-0 flex-col rounded-lg border border-outline-variant/30 bg-surface/80 px-3 py-1 backdrop-blur-md">
            <span className="flex min-w-0 items-center gap-2">
              <span className="w-1.5 h-1.5 shrink-0 rounded-full bg-primary animate-pulse" />
              <span className="truncate text-label font-body text-on-surface font-medium">{nickname}</span>
            </span>
          </div>
        </div>
      )}

      {!compact && (
        <div
          {...chrome.bar}
          className={`player-chrome absolute top-3 right-3 z-40 flex items-center gap-1 transition-opacity lg:group-data-[short]/slot:right-20 duration-medium ${
            showChrome ? 'is-open opacity-100' : 'pointer-events-none opacity-0'
          }`}
        >
          <PlayerButton icon="close" label="Fechar transmissão" onClick={handleClose} />
        </div>
      )}

      {audioBlocked && (
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-40 flex flex-col items-center gap-1">
          <button
            type="button"
            onClick={enableAudio}
            className="h-10 px-4 rounded-full bg-primary text-on-primary font-label-md text-body font-semibold shadow-modal cursor-pointer"
          >
            Ativar áudio
          </button>
          {playError && <FeedbackBanner tone="warning" message={playError} className="mt-2" />}
        </div>
      )}

      {!compact && <div
        {...chrome.bar}
        className={`player-chrome player-scrim absolute inset-x-0 bottom-0 z-30 pt-6 transition-opacity duration-medium ${
 showChrome ? 'is-open opacity-100' : 'pointer-events-none opacity-0'
 }`}
      >
        {controls}
      </div>}
    </div>
  );
}
