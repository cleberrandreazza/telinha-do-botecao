import { useEffect, useRef, useState, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { expectedPosition } from '../lib/party/partyClock';
import { STREAM_VIEWER_GAIN_MAX, clampStreamGain } from '../lib/streamVolumeGraph';
import type { PartyMedia, PartyState } from '../lib/party/partyTypes';
import { partyEventTitle } from '../lib/party/partyPoster';
import { partyEveryoneReady, partyReadyAgrees, partyReadyWaitLabel } from '../lib/party/partyReady';
import { SessionPlayerHeader } from './PartySessionExit';
import { PlayerControlsBar } from './ui/PlayerControlsBar';
import { PlayerErrorState } from './ui/PlayerErrorState';
import PartyPlaybackEnded from './PartyPlaybackEnded';
import Icon from './ui/Icon';
import { PlayerButton } from './StreamControls';
import PartyAudioMenu from './PartyAudioMenu';
import PartySubtitleMenu from './PartySubtitleMenu';
import { nativeAudioMenu, nativeSubtitleMenu, sameNativeStatus, sameNativeTracks, type NativeMpvTrack } from '../lib/party/nativeMpvTracks';
import { subtitleFailureNotice } from '../lib/party/subtitleLabels';
import { nextVideoFitIndex, videoFitAt, videoFitLabel } from '../lib/videoFit';

const VOLUME_KEY = 'botecao-party-volume';

function loadNativeVolume(): number {
  try {
    const raw = Number(localStorage.getItem(VOLUME_KEY));
    return localStorage.getItem(VOLUME_KEY) !== null ? clampStreamGain(raw) : 1;
  } catch { return 1; }
}

function saveNativeVolume(value: number): void {
  try { localStorage.setItem(VOLUME_KEY, String(clampStreamGain(value))); } catch { /* armazenamento indisponível */ }
}

let mpvLifecycleQueue: Promise<unknown> = Promise.resolve();

function serializeMpvLifecycle<T>(operation: () => Promise<T>): Promise<T> {
  const next = mpvLifecycleQueue.then(operation, operation);
  mpvLifecycleQueue = next.catch(() => undefined);
  return next;
}

interface NativeMpvStatus {
  paused: boolean;
  time_pos: number | null;
  duration: number | null;
  eof_reached: boolean;
  buffering: boolean;
}

interface NativeMpvPartyPlayerProps {
  party: PartyState;
  src: string;
  media: PartyMedia;
  myPeerId: string;
  serverNow: () => number;
  onControl: (playing: boolean, position: number, playbackRate?: number) => void;
  onReadyChange?: (partyId: string, ready: boolean | null) => void;
  onQueueEnded: (expectedSeq: number, position: number) => void;
  onLeave: () => void;
  onEnd: () => void;
  onNext?: () => void;
  onOpenEpisodes?: () => void;
  onOpenSources?: () => void;
  canEnd?: boolean;
  canSteer?: boolean;
  canStart?: boolean;
  forceMuted?: boolean;
  topActions?: ReactNode;
  cinema?: { background?: string; logo?: string; description?: string };
  hidden?: boolean;
  onFallback: () => void;
}

export default function NativeMpvPartyPlayer({
  party, src, media, myPeerId, serverNow, onControl, onReadyChange, onQueueEnded,
  onLeave, onEnd, onNext, onOpenEpisodes, onOpenSources, canEnd = false, canSteer = true, canStart = true,
  forceMuted = false, topActions, cinema, onFallback,
}: NativeMpvPartyPlayerProps) {
  const [status, setStatus] = useState<NativeMpvStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(true);
  /** Download do libmpv na primeira vez (app portátil sem a DLL). */
  const [runtimeProgress, setRuntimeProgress] = useState<{ received: number; total: number | null } | null>(null);
  const [volume, setVolume] = useState(loadNativeVolume);
  const [muted, setMuted] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [seeking, setSeeking] = useState<number | null>(null);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [tracks, setTracks] = useState<NativeMpvTrack[]>([]);
  const [audioOpen, setAudioOpen] = useState(false);
  const [subtitlesOpen, setSubtitlesOpen] = useState(false);
  /** Enquadramento, como no player do navegador: Ajustar → Preencher → Esticar. */
  const [fitIndex, setFitIndex] = useState(0);
  const fitMode = videoFitAt(fitIndex);
  /** Legenda que não carregou: aviso curto, o vídeo continua. */
  const [subtitleNotice, setSubtitleNotice] = useState<string | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const partyRef = useRef(party);
  const statusRef = useRef<NativeMpvStatus | null>(null);
  const endedRef = useRef(false);
  const readyReportedRef = useRef(false);
  const onReadyRef = useRef(onReadyChange);
  const onQueueEndedRef = useRef(onQueueEnded);
  onReadyRef.current = onReadyChange;
  onQueueEndedRef.current = onQueueEnded;
  useEffect(() => { endedRef.current = false; }, [party.seq]);
  const lastCorrectionRef = useRef(0);
  const reportedReady: boolean | null = error ? null : readyReportedRef.current;
  const serverAgrees = partyReadyAgrees(party, myPeerId, reportedReady);
  partyRef.current = party;
  useEffect(() => {
    if (!serverAgrees) onReadyRef.current?.(party.partyId, reportedReady);
  }, [party.partyId, myPeerId, reportedReady, serverAgrees]);
  statusRef.current = status;

  useEffect(() => {
    let cancelled = false;
    let started = false;
    setStarting(true);
    setError(null);
    setStatus(null);
    onReadyRef.current?.(party.partyId, false);
    statusRef.current = null;
    endedRef.current = false;
    readyReportedRef.current = false;
    void serializeMpvLifecycle(async () => {
      await invoke('native_mpv_stop').catch(() => undefined);
      const stopProgress = await listen<{ received: number; total: number | null }>(
        'native-mpv-runtime-progress',
        (event) => { if (!cancelled) setRuntimeProgress(event.payload); },
      );
      try {
        await invoke<boolean>('native_mpv_ensure_runtime');
      } finally {
        stopProgress();
        setRuntimeProgress(null);
      }
      if (cancelled) return;
      await invoke('native_mpv_start', { source: src });
      started = true;
      if (cancelled) {
        await invoke('native_mpv_stop').catch(() => undefined);
        return;
      }
      setStarting(false);
    }).catch((reason) => {
      if (cancelled) return;
      setStarting(false);
      setError(String(reason));
      onReadyRef.current?.(party.partyId, null);
    });
    return () => {
      cancelled = true;
      onReadyRef.current?.(party.partyId, null);
      if (started) {
        void serializeMpvLifecycle(() => invoke('native_mpv_stop').then(() => undefined));
      }
    };
  }, [src, party.partyId]);

  // Tela cheia de verdade: o player ocupa a página inteira (sem sala/chat). O Tauri já põe
  // a janela em tela cheia do Windows quando o WebView2 tem um elemento em tela cheia.
  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === wrapperRef.current && wrapperRef.current !== null);
    document.addEventListener('fullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, []);

  // O pedido de tela cheia do elemento precisa sair direto do clique: depois de um await
  // (chamada ao Tauri) o navegador já não considera gesto do usuário e recusa.
  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      return;
    }
    void wrapperRef.current?.requestFullscreen().catch(() => {});
  };

  useEffect(() => {
    document.documentElement.classList.add('native-mpv-active');
    return () => document.documentElement.classList.remove('native-mpv-active');
  }, []);

  useEffect(() => {
    if (starting || error) return;
    const element = wrapperRef.current;
    if (!element) return;
    let frame = 0;
    const resize = () => {
      if (frame) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const rect = element.getBoundingClientRect();
        const scale = window.devicePixelRatio || 1;
        void invoke('native_mpv_resize', {
          x: rect.left * scale,
          y: rect.top * scale,
          width: rect.width * scale,
          height: rect.height * scale,
        }).catch((reason) => setError(String(reason)));
      });
    };
    resize();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    observer?.observe(element);
    window.addEventListener('resize', resize);
    window.addEventListener('scroll', resize, true);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', resize);
      window.removeEventListener('scroll', resize, true);
    };
  }, [starting, error]);

  useEffect(() => {
    if (starting || error || !src) return;
    let cancelled = false;
    let polling = false;
    const poll = async () => {
      if (polling || cancelled) return;
      polling = true;
      try {
        const next = await invoke<NativeMpvStatus>('native_mpv_get_status');
        if (cancelled) return;
        const changed = !sameNativeStatus(statusRef.current, next);
        statusRef.current = next;
        // Só redesenha quando muda algo visível: o hover não disputa com renders a cada leitura.
        if (changed) setStatus(next);
        if (!readyReportedRef.current && next.duration !== null && next.duration > 0) {
          readyReportedRef.current = true;
          onReadyRef.current?.(partyRef.current.partyId, true);
        }
        if (next.eof_reached && !endedRef.current) {
          endedRef.current = true;
          onQueueEndedRef.current(partyRef.current.seq, next.duration ?? next.time_pos ?? 0);
        }
      } catch (reason) {
        if (!cancelled) setError(String(reason));
      } finally {
        polling = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [starting, error, src]);

  // O relógio da sala continua autoritativo. Corrige o mpv em intervalos limitados.
  useEffect(() => {
    if (starting || error) return;
    let busy = false;
    const synchronize = async () => {
      const state = partyRef.current;
      const actual = statusRef.current;
      if (busy || !actual) return;
      busy = true;
      try {
        const shouldPause = !state.playing || Boolean(state.ended);
        if (!shouldPause && !actual.buffering && actual.time_pos !== null) {
          const expected = expectedPosition(state, serverNow(), actual.duration ?? Number.POSITIVE_INFINITY);
          const drift = actual.time_pos - expected;
          const now = Date.now();
          if (Number.isFinite(expected) && Math.abs(drift) > 1.5 && now - lastCorrectionRef.current > 2500) {
            lastCorrectionRef.current = now;
            await invoke('native_mpv_seek', { seconds: Math.max(0, expected) });
          }
        }
        if (actual.paused !== shouldPause) {
          await invoke('native_mpv_set_pause', { paused: shouldPause });
        }
      } catch (reason) {
        setError(String(reason));
      } finally {
        busy = false;
      }
    };
    void synchronize();
    const timer = window.setInterval(() => void synchronize(), 500);
    return () => window.clearInterval(timer);
  }, [starting, error, serverNow]);

  useEffect(() => {
    if (starting || error) return;
    void invoke('native_mpv_set_speed', { speed: party.playbackRate ?? 1 }).catch(setError);
  }, [party.playbackRate, starting, error]);

  // O mpv desenha numa janela nativa, sem `<video>`: o enquadramento vai como propriedade dele.
  // Reaplica quando o vídeo troca (item da fila). Falha aqui não derruba o player.
  useEffect(() => {
    if (starting || error) return;
    void invoke('native_mpv_set_fit', { fit: fitMode.id }).catch(() => undefined);
  }, [fitMode.id, starting, error, src]);

  useEffect(() => {
    if (starting || error) return;
    void invoke('native_mpv_set_volume', { volume: muted || forceMuted ? 0 : volume * 100 }).catch(setError);
  }, [volume, muted, forceMuted, starting, error]);

  // Faixas de áudio/legenda do mpv. A lista muda quando o arquivo abre ou uma legenda externa entra.
  const tracksStableRef = useRef(0);
  const refreshTracks = () => {
    void invoke<NativeMpvTrack[]>('native_mpv_tracks')
      .then((next) => {
        setTracks((current) => {
          if (sameNativeTracks(current, next)) {
            tracksStableRef.current += 1;
            return current;
          }
          tracksStableRef.current = 0;
          return next;
        });
      })
      .catch(() => undefined);
  };
  useEffect(() => {
    setTracks([]);
    setAudioOpen(false);
    setSubtitlesOpen(false);
    tracksStableRef.current = 0;
    if (starting || error) return;
    refreshTracks();
    // A cada 2 s até a lista parar de mudar; depois a cada 10 s.
    let timer = 0;
    const schedule = () => {
      timer = window.setTimeout(() => {
        refreshTracks();
        schedule();
      }, tracksStableRef.current >= 3 ? 10_000 : 2_000);
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, [starting, error, src]);

  useEffect(() => {
    if (!subtitleNotice) return;
    const timer = window.setTimeout(() => setSubtitleNotice(null), 5_000);
    return () => window.clearTimeout(timer);
  }, [subtitleNotice]);

  const audioMenu = nativeAudioMenu(tracks);
  const subtitleMenu = nativeSubtitleMenu(tracks, media.subtitles ?? []);

  const chooseAudio = (index: number) => {
    const id = audioMenu.ids[index];
    if (id === undefined) return;
    setAudioOpen(false);
    void invoke('native_mpv_select_track', { track: 'aid', id }).then(refreshTracks).catch(setError);
  };

  const chooseSubtitle = (index: number) => {
    setSubtitlesOpen(false);
    const option = index >= 0 ? subtitleMenu.options[index] : undefined;
    setSubtitleNotice(null);
    // Legenda que falha não derruba o player: só avisa e deixa escolher outra.
    if (!option) {
      void invoke('native_mpv_select_track', { track: 'sid', id: null }).then(refreshTracks).catch(() => undefined);
      return;
    }
    const failed = () => {
      setSubtitleNotice(subtitleFailureNotice(option));
      refreshTracks();
    };
    if (option.sid !== null) {
      void invoke('native_mpv_select_track', { track: 'sid', id: option.sid }).then(refreshTracks).catch(failed);
      return;
    }
    // Legenda de addon ainda não carregada: o mpv baixa e já seleciona.
    void invoke('native_mpv_add_subtitle', { url: option.url, title: option.label, lang: option.lang })
      .then(refreshTracks)
      .catch(failed);
  };

  const togglePlay = () => {
    if (!status || (party.playing ? !canSteer : (!canStart || waitingForPeers))) return;
    if (party.ended || status.eof_reached) {
      endedRef.current = false;
      void invoke('native_mpv_seek', { seconds: 0 }).catch(setError);
      void invoke('native_mpv_set_pause', { paused: false }).catch(setError);
      onControl(true, 0);
      return;
    }
    const next = !party.playing;
    const position = status.time_pos ?? party.position;
    void invoke('native_mpv_set_pause', { paused: !next }).catch(setError);
    onControl(next, position);
  };

  const commitSeek = (position: number) => {
    const duration = status?.duration ?? 0;
    const target = Math.max(0, duration > 0 ? Math.min(position, duration) : position);
    setSeeking(null);
    endedRef.current = false;
    void invoke('native_mpv_seek', { seconds: target }).catch(setError);
    onControl(partyRef.current.playing, target);
  };

  const current = status?.time_pos ?? 0;
  const duration = status?.duration ?? 0;
  const waitingForPeers = !partyEveryoneReady(party);
  const waitingLabel = partyReadyWaitLabel(party);
  const playbackLocked = party.playing ? !canSteer : (!canStart || waitingForPeers);

  // Fundo preto até o mpv ter o vídeo aberto: antes disso a área transparente mostraria o que há atrás.
  const videoOpen = !starting && !error && Boolean(status?.duration);
  return (
    <div ref={wrapperRef} data-native-mpv-viewport className={`relative h-full w-full overflow-hidden ${videoOpen ? 'bg-transparent' : 'bg-black'}`}>
      <SessionPlayerHeader
        title={partyEventTitle(party)}
        onBack={onLeave}
        canEnd={canEnd}
        onEnd={onEnd}
        actions={topActions}
        hidden={fullscreen}
      />
      {(starting || (!error && !status?.duration)) && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-black/45 px-8 text-center text-white">
          {cinema?.background && <img src={cinema.background} alt="" referrerPolicy="no-referrer" className="pointer-events-none absolute inset-0 h-full w-full object-cover" />}
          <div className="relative z-[1] flex flex-col items-center gap-4">
            {cinema?.logo ? <img src={cinema.logo} alt="" referrerPolicy="no-referrer" className="max-h-40 max-w-md object-contain" /> : <p className="max-w-xl text-hero font-bold">{party.source.title}</p>}
            <Icon name="progress_activity" size={28} className="animate-spin" />
            <p role="status" className="text-label text-white/80">{runtimeProgress
              ? `Baixando o player de vídeo (só na primeira vez)…${runtimeProgress.total ? ` ${Math.min(100, Math.round((runtimeProgress.received / runtimeProgress.total) * 100))}%` : ''}`
              : status?.buffering ? 'Aguardando dados do torrent…' : 'Abrindo vídeo…'}</p>
          </div>
        </div>
      )}
      {error && <div className="absolute inset-0 z-20 flex items-center justify-center bg-black p-6"><PlayerErrorState message={error} actionLabel="Usar player do navegador" onAction={onFallback} secondaryActionLabel="Sair da sessão" onSecondaryAction={onLeave} /></div>}
      {!error && !starting && !party.playing && !party.ended && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/80 via-black/35 to-transparent px-6 pb-28 pt-6">
          {cinema?.logo && <img src={cinema.logo} alt="" referrerPolicy="no-referrer" className="mb-2 max-h-16 max-w-xs object-contain object-left" />}
          <p className="text-title font-bold text-white">{party.source.title}</p>
          {cinema?.description && <p className="mt-1 max-w-xl text-label text-white/75 line-clamp-3">{cinema.description}</p>}
        </div>
      )}
      {!error && !starting && party.ended && (
        <PartyPlaybackEnded canReplay={canStart && !waitingForPeers} canNext={Boolean(onNext)} onReplay={togglePlay} onNext={onNext} />
      )}
      {audioOpen && !error && !starting && (
        <div className="absolute inset-0 z-40 flex items-end justify-center p-3 pb-24" onClick={() => setAudioOpen(false)}>
          <div role="dialog" aria-label="Áudio" onClick={(event) => event.stopPropagation()} className="w-full max-w-md overflow-hidden rounded-2xl border border-line bg-surface/95 p-4 shadow-modal">
            <PartyAudioMenu tracks={audioMenu.tracks} selectedIndex={audioMenu.selected} onSelect={chooseAudio} onClose={() => setAudioOpen(false)} />
          </div>
        </div>
      )}
      {subtitleNotice && !error && !starting && (
        <div role="status" className="absolute left-1/2 top-28 z-30 -translate-x-1/2 rounded-xl border border-primary/30 bg-surface/95 px-3 py-2 text-label text-on-surface shadow-modal">
          {subtitleNotice}
        </div>
      )}
      {subtitlesOpen && !error && !starting && (
        <div className="absolute inset-x-0 bottom-24 top-0 z-40" onClick={() => setSubtitlesOpen(false)}>
          <div className="absolute inset-x-3 bottom-0 top-3 flex items-end justify-center">
            <div role="dialog" aria-label="Legendas" onClick={(event) => event.stopPropagation()} className="h-[min(24rem,100%)] w-full max-w-3xl overflow-hidden rounded-2xl border border-line bg-surface/95 p-4 shadow-modal">
              <PartySubtitleMenu tracks={subtitleMenu.options} selectedIndex={subtitleMenu.selected} onSelect={chooseSubtitle} onClose={() => setSubtitlesOpen(false)} />
            </div>
          </div>
        </div>
      )}
      {!error && !starting && (
        <div className="player-chrome player-scrim absolute inset-x-0 bottom-0 z-30">
          <PlayerControlsBar
            playing={party.playing}
            onTogglePlay={togglePlay}
            playDisabled={playbackLocked || !status}
            playLabel={waitingLabel ?? undefined}
            currentTime={seeking ?? current}
            duration={duration}
            seek={{
              value: seeking ?? current,
              max: duration,
              disabled: !duration || !canSteer,
              label: 'Posição do vídeo',
              onPreview: setSeeking,
              onCommit: commitSeek,
            }}
            volume={{
              muted: muted || forceMuted,
              value: volume,
              gainMax: STREAM_VIEWER_GAIN_MAX,
              label: 'Volume local',
              onToggleMute: () => { if (!forceMuted) setMuted((value) => !value); },
              onChange: (value) => { const next = clampStreamGain(value); setVolume(next); saveNativeVolume(next); setMuted(false); },
            }}
            fullscreen={{
              active: fullscreen,
              onToggle: toggleFullscreen,
            }}
            extras={(
              <>
                <div className="relative">
                  <button type="button" className="rounded-lg px-3 py-2 text-label text-white hover:bg-white/10" onClick={() => setSpeedOpen((open) => !open)}>
                    {party.playbackRate ?? 1}x
                  </button>
                  {speedOpen && (
                    <div className="absolute bottom-12 right-0 z-40 grid min-w-24 gap-1 rounded-xl border border-white/15 bg-[#17191f] p-2">
                      {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((rate) => (
                        <button key={rate} type="button" className="rounded px-3 py-2 text-left text-label text-white hover:bg-white/10" onClick={() => { setSpeedOpen(false); onControl(partyRef.current.playing, current, rate); }}>
                          {rate}x
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {audioMenu.tracks.length > 0 && (
                  <PlayerButton icon="headset" label="Áudio" variant={audioOpen ? 'active' : 'ghost'} onClick={() => { setSubtitlesOpen(false); setAudioOpen((open) => !open); }} />
                )}
                {subtitleMenu.options.length > 0 && (
                  <PlayerButton icon="closed_caption" label="Legendas" variant={subtitlesOpen || subtitleMenu.selected >= 0 ? 'active' : 'ghost'} onClick={() => { setAudioOpen(false); setSubtitlesOpen((open) => !open); }} />
                )}
                {onOpenEpisodes && <PlayerButton icon="layers" label="Episódios" variant="ghost" onClick={onOpenEpisodes} />}
                {onOpenSources && <PlayerButton icon="cloud" label="Fontes" variant="ghost" onClick={onOpenSources} />}
                {onNext && <PlayerButton icon="skip_next" label="Próximo da fila" variant="ghost" onClick={onNext} />}
                <PlayerButton icon={fitMode.icon} label={videoFitLabel(fitMode)} variant="ghost" onClick={() => setFitIndex((index) => nextVideoFitIndex(index))} />
              </>
            )}
          />
        </div>
      )}
    </div>
  );
}
