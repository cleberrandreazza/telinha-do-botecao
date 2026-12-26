import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import StreamControls, { ZOOM_LEVELS } from './StreamControls';
import { PlayerErrorState } from './ui/PlayerErrorState';
import StatsPanel from './StatsPanel';
import { browserFullscreenMode, toggleFullscreen as toggleFullscreenFor } from '../lib/fullscreen';
import { useZoomPan } from '../lib/useZoomPan';
import {
  PlaybackMonitor,
  type AudioPlaybackReport,
  type DiagnosticsSnapshot,
  type PlaybackSample,
} from '../lib/diagnostics/index';
import { useHeldVisualDispatch } from '../lib/useHeldVisualUpdate';
import { playbackNotPresented, playbackPresented, playbackRepair } from '../lib/playbackStall';
import { assignElementStream, presentUnmutedVideo, receiverHasPicture, shouldWaitForUnmute } from '../lib/receiverStream';

import Icon from './ui/Icon';
import { createStreamVolumeGraph, type StreamVolumeGraph } from '../lib/streamVolumeGraph';
import { usePlayerChrome } from '../hooks/usePlayerChrome';
interface StreamTileProps {
  /** Stream de vídeo mostrada neste tile. */
  stream: MediaStream;
  /** Apelido de quem transmite. */
  nickname: string;
  /** Estado de mudo deste tile (o volume mora no tile). */
  muted: boolean;
  /** Estado de volume 0..1 deste tile. */
  volume: number;
  onToggleMute: () => void;
  onVolumeChange: (volume: number) => void;
  /** Entra ou sai do modo teatro (a stream ocupa a grade inteira). */
  onTheater?: () => void;
  /** Esta stream está em modo teatro. */
  theater?: boolean;
  /** Para de assistir este tile (fecha a recepção daquela live). */
  onStopWatching?: () => void;
  /** Assina o diagnóstico desta recepção. Sem ele, o botão não aparece. */
  subscribeStats?: (cb: (snapshot: DiagnosticsSnapshot) => void) => () => void;
  /** Entrega a reprodução medida neste vídeo. Sem monitor, o painel fica n/d. */
  pushPlayback?: (sample: PlaybackSample) => boolean;
  pushAudioPlayback?: (report: AudioPlaybackReport) => boolean;
  onExportDiagnostics?: () => void;
  /** Fator de zoom local do tile (1 = 100%). */
  zoom?: number;
  onZoomChange?: (zoom: number) => void;
  /** O tile ocupa a célula inteira da grade (sem proporção 16:9 fixa). */
  fill?: boolean;
  /** Live pausada neste tile (congela o quadro e corta o áudio). */
  paused?: boolean;
  /** Alterna pausa/reprodução deste tile. */
  onTogglePause: () => void;
}

/** Este navegador tem tela cheia para o tile (div no desktop, <video> no iPhone). Sem ela, o botão some. */
const canFullscreen = browserFullscreenMode(true) !== 'none';

/**
 * Tile compacto de uma transmissão dentro da grade.
 *
 * O tile é a imagem E o som daquele transmissor enquanto a grade está na
 * tela: o `<video>` toca o áudio da própria stream, com volume e mudo por
 * tile (padrão: mudo, para a grade não sair tocando 4 áudios juntos). Ao
 * focar a stream, o tile é desmontado e o `StreamViewer` assume o áudio —
 * nunca existem dois caminhos de áudio para a mesma stream ao mesmo tempo.
 *
 * Os controles são o mesmo menu unificado do player de 1 tela
 * (`StreamControls`), aqui revelados no hover/foco do tile.
 */
export default function StreamTile({
  stream,
  nickname,
  muted,
  volume,
  onToggleMute,
  onVolumeChange,
  onTheater,
  theater = false,
  onStopWatching,
  subscribeStats,
  pushPlayback,
  pushAudioPlayback,
  onExportDiagnostics,
  zoom,
  onZoomChange,
  fill = false,
  paused = false,
  onTogglePause,
}: StreamTileProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [fitVideo, setFitVideo] = useState<HTMLVideoElement | null>(null);
  const setVideoElement = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node;
    setFitVideo(node);
  }, []);
  const [internalZoom, setInternalZoom] = useState(1);
  const [showStats, setShowStats] = useState(false);
  const [tileFullscreen, setTileFullscreen] = useState(false);
  // Barra inferior: mesma regra do player da live e da Watch Party (usePlayerChrome).
  const chrome = usePlayerChrome();
  const [pictureWarn, setPictureWarn] = useState(false);
  const [snapshot, setSnapshot] = useState<DiagnosticsSnapshot | null>(null);
  const [livePlayback, setLivePlayback] = useState<PlaybackSample | null>(null);
  const [liveAudio, setLiveAudio] = useState<AudioPlaybackReport | null>(null);
  const holdSnapshot = useHeldVisualDispatch(setSnapshot);
  const holdLivePlayback = useHeldVisualDispatch(setLivePlayback);
  const holdLiveAudio = useHeldVisualDispatch(setLiveAudio);
  const showStatsRef = useRef(false);
  const latestPlayback = useRef<PlaybackSample | null>(null);
  const subscribeRef = useRef(subscribeStats);
  const pushPlaybackRef = useRef(pushPlayback);
  const pushAudioRef = useRef(pushAudioPlayback);
  const exportRef = useRef(onExportDiagnostics);
  const gestureRef = useRef({ x: 0, y: 0, moved: false });
  showStatsRef.current = showStats;
  subscribeRef.current = subscribeStats;
  pushPlaybackRef.current = pushPlayback;
  pushAudioRef.current = pushAudioPlayback;
  exportRef.current = onExportDiagnostics;

  // O zoom pode vir controlado pelo Room (por peerId) ou ficar no tile.
  const currentZoom = zoom ?? internalZoom;

  useEffect(() => {
    const onChange = () => setTileFullscreen(document.fullscreenElement === containerRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  // iPhone: a div não entra em tela cheia; o botão usa o próprio <video> (lib/fullscreen.ts).
  const toggleFullscreen = () => {
    toggleFullscreenFor(containerRef.current, videoRef.current);
  };

  // Zoom + arrasto: o pan é local do tile e nunca deixa a imagem sair do quadro.
  const { pan, dragging, onPointerDown, onPointerMove, onPointerUp, onPointerCancel } = useZoomPan(containerRef, currentZoom);

  // ── Bind do stream no vídeo ──
  // O autoplay não pode furar a pausa: enquanto o tile está pausado, o
  // `<video>` fica congelado (e sem som) até o usuário mandar reproduzir.
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const audioBlockedRef = useRef(false);
  const playErrorRef = useRef<string | null>(null);

  const playVideo = (video: HTMLVideoElement) => {
    if (pausedRef.current) return;
    void video.play().then(() => {
      audioBlockedRef.current = false;
      playErrorRef.current = null;
    }).catch((error: unknown) => {
      audioBlockedRef.current = true;
      playErrorRef.current = error instanceof Error && error.message ? error.message : 'reprodução bloqueada';
    });
  };

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const liveVideo = stream.getVideoTracks().find((track) => track.readyState === 'live') ?? null;
    const assigned = { ids: [] as string[] };
    const bindTracks = () => {
      if (shouldWaitForUnmute(liveVideo, video.srcObject === stream)) return false;
      return assignElementStream(video, stream, assigned, (tracks) => new MediaStream(tracks));
    };
    const syncAssigned = () => {
      assigned.ids = stream.getTracks().map((track) => track.id).sort();
    };
    bindTracks();
    const play = () => playVideo(video);
    if (!shouldWaitForUnmute(liveVideo, video.srcObject === stream)) play();
    const onLoadedMetadata = () => play();
    video.addEventListener('loadedmetadata', onLoadedMetadata);
    video.addEventListener('playing', onLoadedMetadata);
    const onTrackChange = () => {
      if (bindTracks()) play();
      else play();
    };
    const onUnmute = () => {
      if (presentUnmutedVideo(video, stream, (tracks) => new MediaStream(tracks))) {
        syncAssigned();
        play();
      } else if (bindTracks()) {
        play();
      } else if (video.readyState > 0) {
        play();
      }
    };
    stream.addEventListener('addtrack', onTrackChange);
    stream.addEventListener('removetrack', onTrackChange);
    for (const track of stream.getVideoTracks()) track.addEventListener('unmute', onUnmute);
    return () => {
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('playing', onLoadedMetadata);
      stream.removeEventListener('addtrack', onTrackChange);
      stream.removeEventListener('removetrack', onTrackChange);
      for (const track of stream.getVideoTracks()) track.removeEventListener('unmute', onUnmute);
    };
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
        paused: pausedRef.current || video.paused,
        liveVideo: stream.getVideoTracks().some((track) => track.readyState === 'live'),
      };
      previousTime = current;
      const stuck = playbackNotPresented(probe);
      if ((decoded ?? 0) > 0) {
        setPictureWarn(false);
      }
      if (!stuck) {
        if (playbackPresented(probe) || receiverHasPicture({
          videoWidth: video.videoWidth,
          readyState: video.readyState,
          framePresented: presented != null && presented > 0,
        })) {
          setPictureWarn(false);
          attempts = 0;
        }
        return;
      }
      const action = playbackRepair(attempts);
      attempts += 1;
      if (action === 'rebind') {
        if (video.readyState > 0 && video.paused && !pausedRef.current) void video.play().catch(() => {});
        return;
      }
      setPictureWarn(true);
    }, 2500);
    return () => {
      unsubscribe?.();
      window.clearInterval(timer);
    };
  }, [stream, subscribeStats]);

  // ── Pausa/reprodução do tile ──
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (paused) {
      video.pause();
    } else {
      void playVideo(video);
    }
  }, [paused, stream]);

  // ── Áudio do tile: o mesmo grafo da live aberta (normalização, volume geral e limitador) ──
  // Com o grafo, o som sai só por ele e o <video> fica mudo; o vídeo mudo ainda consome a
  // faixa, o que o Chromium exige para decodificar o áudio do WebRTC.
  const volumeGraphRef = useRef<StreamVolumeGraph | null>(null);
  useEffect(() => {
    const graph = createStreamVolumeGraph(stream);
    volumeGraphRef.current = graph;
    return () => {
      graph?.destroy();
      if (volumeGraphRef.current === graph) volumeGraphRef.current = null;
    };
  }, [stream]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const graph = volumeGraphRef.current;
    if (graph) {
      video.muted = true;
      graph.setGain(volume);
      graph.setForceMuted(muted || volume <= 0);
      void graph.resume().catch(() => undefined);
      return;
    }
    video.muted = muted;
    video.volume = muted ? 0 : Math.min(1, Math.max(0, volume));
  }, [muted, volume, stream]);

  // Reprodução medida neste vídeo. O que o monitor não aceita fica no painel
  // aberto; campo ausente continua n/d, sem copiar outra métrica.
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
        muted: video.muted,
        volume: video.volume,
        paused: video.paused,
        blocked: audioBlockedRef.current,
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
    const subscribe = subscribeRef.current;
    if (!subscribe) return;
    let active = true;
    const unsubscribe = subscribe((next) => {
      if (active) holdSnapshot(next);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [showStats]);

  const applyZoom = (next: number) => {
    const clamped = Math.min(ZOOM_LEVELS[ZOOM_LEVELS.length - 1], Math.max(1, next));
    setInternalZoom(clamped);
    onZoomChange?.(clamped);
  };

  return (
    <div
      ref={containerRef}
      aria-label={`Transmissão de ${nickname}`}
      onDoubleClick={(event) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest('button, input, a, select, textarea, [data-player-controls], .player-chrome')) return;
        if (gestureRef.current.moved) return;
        toggleFullscreen();
      }}
      {...chrome.area}
      className={`relative rounded-2xl overflow-hidden bg-black border border-line shadow-modal group ${chrome.visible ? '' : 'cursor-none'} ${
 fill ? 'h-full w-full min-h-0' : 'aspect-video'
 }`}
    >
      {/* O vídeo do tile é mudo por padrão; o som de cada transmissor é
          ligado no próprio tile (ver o botão de volume no rodapé). */}
      <video
        ref={setVideoElement}
        autoPlay
        playsInline
        muted={muted}
        onPointerDown={(event) => {
          gestureRef.current = { x: event.clientX, y: event.clientY, moved: false };
          onPointerDown(event);
        }}
        onPointerMove={(event) => {
          const gesture = gestureRef.current;
          if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 6) gesture.moved = true;
          onPointerMove(event);
        }}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onClick={(event) => event.preventDefault()}
        onPlay={() => {
          if (pausedRef.current) videoRef.current?.pause();
        }}
        onPause={() => {
          const element = videoRef.current;
          if (!element || element.readyState === 0 || pausedRef.current) return;
          void element.play().catch(() => {});
        }}
        style={{
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${currentZoom})`,
          transformOrigin: 'center center',
          touchAction: currentZoom > 1 ? 'none' : undefined,
          cursor: currentZoom > 1 ? (dragging ? 'grabbing' : 'grab') : undefined,
        }}
        className={`absolute inset-0 h-full w-full bg-black ${
 dragging ? '' : 'transition-transform duration-fast ease-out'
 }`}
      />

      {pictureWarn && (
        <PlayerErrorState
          compact
          icon="error"
          message="Imagem decodificada, mas não apresentada. Desligue a transmissão nativa para o modo compatível."
        />
      )}

      {/* Badge do transmissor (topo-esquerdo) */}
      <div className="absolute top-2 left-2 h-6 px-2 rounded-lg bg-black/70 backdrop-blur-md border border-white/10 flex items-center gap-2 z-10 pointer-events-none autohide-ui">
        <span className="w-1.5 h-1.5 rounded-full bg-primary motion-safe:animate-pulse shrink-0" />
        <span className="text-label font-body text-on-surface font-medium leading-none truncate max-w-[110px]">{nickname}</span>
      </div>

      {onTheater && (
        <button
          type="button"
          onClick={onTheater}
          aria-pressed={theater}
          aria-label={theater ? 'Voltar à grade' : 'Modo teatro'}
          className={`absolute top-2 right-2 z-20 w-9 h-9 sm:w-8 sm:h-8 rounded-lg bg-black/70 backdrop-blur-md border flex items-center justify-center transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-primary/60 autohide-ui ${
 theater
 ? 'text-primary border-primary/40 hover:border-primary/60'
 : 'text-on-surface border-white/10 hover:text-primary hover:border-primary/40'
 }`}
        >
          <Icon name={theater ? 'grid_view' : 'theaters'} size={18} />
        </button>
      )}

      {/* Barra inferior — aparece no hover/foco, com o volume ao lado do alto-falante */}
      <div
        {...chrome.bar}
        className={`player-chrome player-scrim absolute inset-x-0 bottom-0 z-10 pt-8 transition-opacity duration-medium ${
          chrome.visible ? 'is-open opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        <StreamControls
          nickname={nickname}
          muted={muted}
          volume={volume}
          onVolumeChange={onVolumeChange}
          onToggleMute={onToggleMute}
          fitVideo={fitVideo}
          paused={paused}
          onTogglePause={onTogglePause}
          zoom={currentZoom}
          onZoomChange={applyZoom}
          fullscreen={tileFullscreen}
          onToggleFullscreen={canFullscreen ? toggleFullscreen : undefined}
          onShowStats={subscribeStats ? () => setShowStats((open) => !open) : undefined}
          statsActive={showStats}
          onStopWatching={onStopWatching}
        />
      </div>

      {showStats && createPortal(
        <div className="fixed top-16 right-4 z-50">
          <StatsPanel
            snapshot={snapshot}
            trackRequestedFps={typeof stream.getVideoTracks()[0]?.getSettings().frameRate === 'number' ? stream.getVideoTracks()[0].getSettings().frameRate : null}
            livePlayback={snapshot?.sample.playback ?? livePlayback}
            liveAudio={snapshot?.sample.audio ? null : liveAudio}
            onClose={() => setShowStats(false)}
            onExport={() => exportRef.current?.()}
          />
        </div>,
        document.body,
      )}
    </div>
  );
}
