import { useState, useRef, useEffect, useCallback } from 'react';
import { useHeldVisualDispatch } from '../lib/useHeldVisualUpdate';
import StatsPanel from './StatsPanel';
import StreamControls, { ZOOM_LEVELS } from './StreamControls';
import { useZoomPan } from '../lib/useZoomPan';
import {
  PlaybackMonitor,
  resolvePlayback,
  type AudioPlaybackReport,
  type DiagnosticsSnapshot,
  type PlaybackSample,
} from '../lib/diagnostics/index';
import { playbackNotPresented, playbackPresented, playbackRepair } from '../lib/playbackStall';
import { assignElementStream, presentUnmutedVideo, receiverHasPicture, shouldWaitForUnmute } from '../lib/receiverStream';
import {
  P2P_ROUTE_BLOCKED_MESSAGE,
  RECEIVER_PATH_STALL_MS,
  receiverPathStalled,
} from '../lib/receiverIceStall';
import type { PeerInfo } from '../lib/types';
import {
  STREAM_VIEWER_GAIN_MAX,
  clampStreamGain,
  createStreamVolumeGraph,
  type StreamVolumeGraph,
} from '../lib/streamVolumeGraph';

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
  /** Mudo global da sala (dock). */
  forceMuted?: boolean;
  onToggleTheater?: () => void;
  theater?: boolean;
}

export default function StreamViewer({
  stream,
  nickname,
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
  theater = false,
  audienceViewers,
}: StreamViewerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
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
  const volumeGraphRef = useRef<StreamVolumeGraph | null>(null);
  const usesWebAudioRef = useRef(false);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const forceMutedRef = useRef(forceMuted);
  forceMutedRef.current = forceMuted;

  const setVideoElement = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node;
    if (!node || !stream) return;
    node.srcObject = stream;
    void node.play().catch(() => {});
  }, [stream]);

  // ── Attach stream to video ──
  useEffect(() => {
    if (videoRef.current && stream) {
      setIsLoading(true);
      setP2pBlocked(false);
      minLoaderDone.current = false;
      streamReady.current = false;

      const video = videoRef.current;
      iceConnectionStateRef.current = null;

      const tryFinishLoading = () => {
        if (minLoaderDone.current && streamReady.current) {
          setIsLoading(false);
        }
      };

      const onPlaying = () => {
        streamReady.current = true;
        tryFinishLoading();
      };
      const markReady = () => {
        if (receiverHasPicture({ videoWidth: video.videoWidth, readyState: video.readyState })) onPlaying();
      };
      const onLoadedMetadata = () => {
        onPlaying();
        markReady();
      };

      // Listen BEFORE setting srcObject to catch early events (canvas streams fire instantly)
      video.addEventListener('playing', onPlaying);
      video.addEventListener('loadedmetadata', onLoadedMetadata);

      const liveVideoTrack = () => stream.getVideoTracks().find((track) => track.readyState === 'live') ?? null;
      const assigned = { ids: [] as string[] };
      const bindTracks = () => {
        if (shouldWaitForUnmute(liveVideoTrack(), video.srcObject === stream)) return false;
        return assignElementStream(video, stream, assigned, (tracks) => new MediaStream(tracks));
      };
      const syncAssigned = () => {
        assigned.ids = stream.getTracks().map((track) => track.id).sort();
      };
      const describePlayError = (err: unknown) => {
        if (err instanceof DOMException || err instanceof Error) return `${err.name}: ${err.message}`;
        return String(err);
      };
      const startPlayback = async () => {
        if (shouldWaitForUnmute(liveVideoTrack(), video.srcObject === stream)) return;
        bindTracks();
        const level = clampStreamGain(volumeRef.current);
        const wantSound = level > 0 && !forceMutedRef.current;
        if (usesWebAudioRef.current) {
          video.volume = 0;
          video.muted = true;
          void volumeGraphRef.current?.resume();
          volumeGraphRef.current?.setForceMuted(forceMutedRef.current || !wantSound);
          volumeGraphRef.current?.setGain(level);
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
        video.muted = result.muted;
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
        if (presentUnmutedVideo(video, stream, (tracks) => new MediaStream(tracks))) {
          syncAssigned();
        } else {
          bindTracks();
        }
        if (video.paused) void video.play().catch(() => {});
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
      const stallTimer = window.setTimeout(() => {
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
          tryFinishLoading();
          clearInterval(fallbackCheck);
        }
      }, 100);

      return () => {
        cancelled = true;
        video.removeEventListener('playing', onPlaying);
        video.removeEventListener('loadedmetadata', onLoadedMetadata);
        stream.removeEventListener('addtrack', onTrackChange);
        stream.removeEventListener('removetrack', onTrackChange);
        for (const track of stream.getVideoTracks()) {
          track.removeEventListener('unmute', onUnmute);
        }
        clearTimeout(minTimer);
        window.clearTimeout(stallTimer);
        window.removeEventListener('telinha-p2p-blocked', onP2pBlocked);
        clearInterval(fallbackCheck);
      };
    }
  }, [stream]);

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
      if ((decoded ?? 0) > 0) {
        streamReady.current = true;
        setIsLoading(false);
      }
      if (!stuck) {
        if (playbackPresented(probe) || receiverHasPicture({
          videoWidth: video.videoWidth,
          readyState: video.readyState,
          framePresented: presented != null && presented > 0,
        })) {
          streamReady.current = true;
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
  }, [stream, subscribeStats]);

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

  const applyVolumeToOutputs = useCallback((gain: number, roomMuted: boolean) => {
    const video = videoRef.current;
    if (!video) return;
    const level = clampStreamGain(gain);
    const audible = !roomMuted && level > 0;
    if (usesWebAudioRef.current && volumeGraphRef.current) {
      video.volume = 0;
      video.muted = true;
      volumeGraphRef.current.setForceMuted(!audible);
      volumeGraphRef.current.setGain(level);
      return;
    }
    if (!audible) {
      video.muted = true;
      video.volume = 0;
      return;
    }
    video.muted = false;
    video.volume = Math.min(1, level);
  }, []);

  useEffect(() => {
    volumeGraphRef.current?.destroy();
    volumeGraphRef.current = null;
    usesWebAudioRef.current = false;

    const wireGraph = () => {
      if (volumeGraphRef.current || stream.getAudioTracks().length === 0) return;
      const graph = createStreamVolumeGraph(stream);
      if (!graph) return;
      volumeGraphRef.current = graph;
      usesWebAudioRef.current = true;
      applyVolumeToOutputs(volumeRef.current, forceMutedRef.current);
      void graph.resume();
    };

    wireGraph();
    const onAudioTrack = (event: MediaStreamTrackEvent) => {
      if (event.track.kind === 'audio') wireGraph();
    };
    stream.addEventListener('addtrack', onAudioTrack);
    return () => {
      stream.removeEventListener('addtrack', onAudioTrack);
      volumeGraphRef.current?.destroy();
      volumeGraphRef.current = null;
      usesWebAudioRef.current = false;
    };
  }, [stream, applyVolumeToOutputs]);

  // Volume 0 silencia. Desmutar fica no gesto (botão ou slider), não neste efeito.
  useEffect(() => {
    applyVolumeToOutputs(volume, forceMuted);
  }, [volume, forceMuted, applyVolumeToOutputs]);

  const describePlayError = (err: unknown) => {
    if (err instanceof DOMException || err instanceof Error) return `${err.name}: ${err.message}`;
    return String(err);
  };

  const commitVolume = (value: number) => {
    const gain = clampStreamGain(value);
    onVolumeChange(gain);
    const video = videoRef.current;
    if (!video) return;
    applyVolumeToOutputs(gain, forceMutedRef.current);
    void volumeGraphRef.current?.resume();
    if (gain === 0 || forceMutedRef.current) return;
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
  const toggleFullscreen = useCallback(() => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      containerRef.current.requestFullscreen();
    } else {
      document.exitFullscreen();
    }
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

  const CHROME_IDLE_MS = 2500;
  const [chromeIdle, setChromeIdle] = useState(false);
  const [chromeHeld, setChromeHeld] = useState(false);
  const idleTimer = useRef<number | null>(null);
  const gestureRef = useRef({ x: 0, y: 0, moved: false });
  const showChrome = !chromeIdle || chromeHeld || isPaused;

  const armChrome = useCallback(() => {
    setChromeIdle(false);
    if (idleTimer.current !== null) window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setChromeIdle(true), CHROME_IDLE_MS);
  }, []);

  useEffect(() => {
    armChrome();
    return () => {
      if (idleTimer.current !== null) window.clearTimeout(idleTimer.current);
    };
  }, [armChrome]);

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
        muted: forceMutedRef.current || volumeRef.current <= 0 || video.muted,
        volume: usesWebAudioRef.current
          ? (volumeGraphRef.current?.effectiveGain() ?? clampStreamGain(volumeRef.current))
          : video.volume,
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

  const containerStyle: React.CSSProperties = !showChrome || (isFullscreen && mouseInactive && !chromeHeld) ? { cursor: 'none' } : {};

  return (
    <div
      ref={containerRef}
      style={containerStyle}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onMouseMove={armChrome}
      onMouseLeave={() => {
        setChromeHeld(false);
        if (!isPaused) setChromeIdle(true);
      }}
      onDoubleClick={onStageDoubleClick}
      aria-label="Player da live assistida"
      className={`relative w-full h-full flex items-center justify-center overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-primary/60 ${
        crtState === 'turning-on' ? 'crt-turn-on' : ''
      } ${crtState === 'turning-off' ? 'crt-turn-off' : ''}`}
    >
      {/* Video — zoom e arrasto são só transform: o container não muda de tamanho */}
      <video
        ref={setVideoElement}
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
        className={`${
          zoom <= 1 ? 'max-w-full max-h-full w-auto h-auto' : 'w-full h-full'
        } object-contain bg-black transition-opacity ${
          isLoading && !p2pBlocked ? 'opacity-0' : 'opacity-100'
        } ${dragging ? '' : 'transition-transform duration-200 ease-out'}`}
      />

      {pictureWarn && (
        <div className="absolute left-3 right-3 top-3 z-30 rounded-xl border border-amber-400/40 bg-black/80 px-3 py-2 text-sm text-amber-100">
          A conexão está ativa e o vídeo está sendo decodificado, mas a imagem não aparece. Desligue “Transmissão nativa (beta)” para voltar ao modo compatível.
        </div>
      )}

      {p2pBlocked && (
        <div className="absolute inset-x-4 top-16 z-30 rounded-xl border border-amber-400/50 bg-black/90 px-4 py-3 text-sm text-amber-100 text-center shadow-2xl">
          {P2P_ROUTE_BLOCKED_MESSAGE}
        </div>
      )}

      {/* Loading State — CRT TV with loading effect */}
      {isLoading && !p2pBlocked && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-black z-20">
          {/* CRT scanlines full-screen overlay */}
          <div className="absolute inset-0 crt-scanlines pointer-events-none opacity-20 z-10" />
          {/* Ambient glow */}
          <div className="relative z-20 flex flex-col items-center text-center max-w-md w-full gap-5">
            {/* ── Retro CRT TV ── */}
            <div className="relative flex flex-col items-center select-none">
              {/* Antennas */}
              <div className="relative z-10 flex items-end justify-center w-full h-9 mb-[-3px] pointer-events-none">
                <svg className="w-40 h-9 overflow-visible" fill="none" viewBox="0 0 160 36" xmlns="http://www.w3.org/2000/svg">
                  <line x1="76" y1="34" x2="44" y2="6" stroke="#10b981" strokeWidth="2.5" strokeLinecap="square" />
                  <line x1="44" y1="6" x2="40" y2="2" stroke="#10b981" strokeWidth="2.5" strokeLinecap="square" />
                  <circle cx="40" cy="3" r="3" fill="#34d399" />
                  <line x1="84" y1="34" x2="116" y2="6" stroke="#10b981" strokeWidth="2.5" strokeLinecap="square" />
                  <line x1="116" y1="6" x2="120" y2="2" stroke="#10b981" strokeWidth="2.5" strokeLinecap="square" />
                  <circle cx="120" cy="3" r="3" fill="#34d399" />
                  <rect x="70" y="29" width="20" height="7" rx="2.5" fill="#1e293b" stroke="#064e3b" strokeWidth="1" />
                  <circle cx="80" cy="32.5" r="1.8" fill="#4edea3" />
                </svg>
              </div>

              {/* TV Body */}
              <div className="relative w-56 sm:w-64 h-40 sm:h-44 rounded-2xl bg-[#111827] p-2.5 shadow-2xl border-4 border-[#1f2937] flex items-stretch gap-2.5 ring-2 ring-[#059669]/40">
                {/* Top highlight */}
                <div className="absolute inset-x-0 top-0 h-1.5 bg-white/[0.08] rounded-t-xl pointer-events-none" />
                {/* Bottom shadow */}
                <div className="absolute inset-x-0 bottom-0 h-2 bg-black/50 rounded-b-xl pointer-events-none" />

                {/* ── Screen area with loading effect ── */}
                <div className="relative flex-1 rounded-xl overflow-hidden bg-[#030b06] border-4 border-[#0f172a] shadow-[inset_0_0_14px_rgba(0,0,0,0.95)] flex items-center justify-center">
                  {/* Loading bars animation */}
                  <div className="absolute inset-0 crt-loading-bars" />
                  {/* Scan line sweep */}
                  <div className="absolute inset-0 crt-scan-sweep pointer-events-none" />
                  {/* Scanlines */}
                  <div className="absolute inset-0 crt-scanlines pointer-events-none opacity-50" />
                  {/* Glare / shine */}
                  <div className="absolute inset-0 bg-gradient-to-tr from-transparent via-white/[0.07] to-transparent pointer-events-none" />
                  {/* CRT radial curvature / vignette */}
                  <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,transparent_30%,rgba(0,0,0,0.85)_100%)] pointer-events-none" />

                </div>

                {/* ── Side panel with knobs ── */}
                <div className="w-12 sm:w-14 rounded-xl bg-[#0f172a] border-2 border-[#1e293b] p-1.5 flex flex-col justify-between items-center shadow-inner relative">
                  <div className="flex flex-col items-center gap-2.5 pt-1 w-full">
                    <div className="relative w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-[#1e293b] border-2 border-[#10b981]/50 shadow-md flex items-center justify-center">
                      <div className="w-1 h-3 bg-[#34d399] rounded-full -translate-y-1.5" />
                      <div className="w-2 h-2 rounded-full bg-[#0f172a]" />
                    </div>
                    <div className="relative w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-[#1e293b] border-2 border-[#10b981]/40 shadow-md flex items-center justify-center">
                      <div className="w-1 h-2.5 bg-[#34d399] rounded-full -translate-y-1" />
                      <div className="w-1.5 h-1.5 rounded-full bg-[#0f172a]" />
                    </div>
                  </div>
                  <div className="w-full flex flex-col items-center gap-1 px-1">
                    <div className="w-full h-0.5 bg-[#334155] rounded-full" />
                    <div className="w-full h-0.5 bg-[#334155] rounded-full" />
                    <div className="w-full h-0.5 bg-[#334155] rounded-full" />
                    <div className="w-full h-0.5 bg-[#334155] rounded-full" />
                  </div>
                  <div className="flex items-center gap-1 pb-0.5">
                    <div className="w-2 h-2 rounded-full bg-[#10b981] shadow-[0_0_6px_#10b981,0_0_12px_#10b981] animate-pulse" />
                    <span className="font-label-mono text-[8px] font-bold text-[#6ee7b7] uppercase tracking-tighter">PWR</span>
                  </div>
                </div>
              </div>

              {/* TV Feet */}
              <div className="w-48 sm:w-56 h-3 flex items-center justify-between px-8 -mt-[1px]">
                <div className="w-5 h-2.5 bg-[#0b0f19] rounded-b-sm border-t border-[#1e293b]" />
                <div className="w-5 h-2.5 bg-[#0b0f19] rounded-b-sm border-t border-[#1e293b]" />
              </div>
            </div>

            {/* ── Loading text ── */}
            <div className="flex flex-col gap-1.5 items-center mt-1">
              <h3 className="font-headline-md text-[17px] sm:text-[19px] text-on-surface font-semibold tracking-tight">
                Conectando à transmissão...
              </h3>
              <p className="font-body-md text-[13px] text-on-surface-variant">
                {nickname}
              </p>
            </div>
          </div>
        </div>
      )}


      {/* Analog flash overlay on turn-on */}
      {crtState === 'turning-on' && (
        <div className="analog-flash-overlay absolute inset-0 pointer-events-none" />
      )}

      {showStats && (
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

      {audioBlocked && (
        <div className="absolute bottom-24 left-1/2 -translate-x-1/2 z-40 flex flex-col items-center gap-1">
          <button
            type="button"
            onClick={enableAudio}
            className="h-10 px-4 rounded-full bg-primary text-on-primary font-label-md text-[13px] font-semibold shadow-2xl cursor-pointer"
          >
            Ativar áudio
          </button>
          {playError && (
            <span className="max-w-sm text-center text-[11px] text-white bg-black/80 border border-white/10 rounded-lg px-2 py-1">
              {playError}
            </span>
          )}
        </div>
      )}

      <div
        onMouseEnter={() => setChromeHeld(true)}
        onMouseLeave={() => setChromeHeld(false)}
        onFocus={() => setChromeHeld(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setChromeHeld(false);
        }}
        className={`player-chrome absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/80 via-black/40 to-transparent pt-10 transition-opacity duration-300 ${
          showChrome ? 'is-open opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        <StreamControls
          nickname={nickname}
          muted={forceMuted || volume === 0}
          volume={volume}
          volumeGainMax={STREAM_VIEWER_GAIN_MAX}
          onVolumeChange={commitVolume}
          onToggleMute={() => commitVolume(volume === 0 ? 0.7 : 0)}
          paused={isPaused}
          onTogglePause={togglePause}
          zoom={zoom}
          onZoomChange={(next) => setZoomIndex(Math.max(0, ZOOM_LEVELS.findIndex((level) => level === next)))}
          fullscreen={isFullscreen}
          onToggleFullscreen={toggleFullscreen}
          onShowStats={subscribeStats ? () => setShowStats((open) => !open) : undefined}
          statsActive={showStats}
          onStopWatching={handleClose}
          showLiveBadge
          hidePlayback
          onToggleTheater={onToggleTheater}
          theater={theater}
          audienceViewers={audienceViewers}
        />
      </div>
    </div>
  );
}
