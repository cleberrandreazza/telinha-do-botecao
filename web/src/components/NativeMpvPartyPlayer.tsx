import { useEffect, useRef, useState, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { followElementRect } from '../lib/followRect';
import { expectedPosition } from '../lib/party/partyClock';
import { NATIVE_CUT_MAX_RETRIES, NATIVE_CUT_RETRY_MS, nativeEndOf, nativeStartPosition, noteNativeSeekLanded, planNativeMpvSync } from '../lib/party/nativeMpvSync';
import { partyErrorText, partyLog } from '../lib/party/partyLog';
import { PartyBuffering } from './PartyBuffering';
import { usePlayerChrome } from '../hooks/usePlayerChrome';
import { STREAM_VIEWER_GAIN_MAX, clampStreamGain } from '../lib/streamVolumeGraph';
import { originalAudioIndex } from '../lib/party/audioTracks';
import type { PartyMedia, PartyState, PartySubtitle } from '../lib/party/partyTypes';
import { partyEventTitle } from '../lib/party/partyPoster';
import { subtitleMarginFor } from '../lib/party/partySessionView';
import { ENTRY_LIMIT_MS, ENTRY_MAX_SEEKS, entryAligned } from '../lib/party/partyEntry';
import { PartyOpeningScene } from './PartyOpeningScene';
import { partyEveryoneReady, partyReadyAgrees, partyReadyWaitLabel } from '../lib/party/partyReady';
import { SessionPlayerHeader } from './PartySessionExit';
import { PartyBarExtras, PartyPlayerSheet, usePartyPlayerKeys, type PartyMenu } from './PartyPlayerMenus';
import { PARTY_PANEL_WIDTH, PartyQueueButton, PartyWaitingPeople, partyPlayerClass, usePartySessionUi } from './PartySessionUi';
import { PlayerControlsBar } from './ui/PlayerControlsBar';
import PartyOpenProblem, { SlowOpening } from './PartyOpenProblem';
import PartyPlaybackEnded from './PartyPlaybackEnded';
import Icon from './ui/Icon';
import { PlayerButton } from './StreamControls';
import PartyAudioMenu from './PartyAudioMenu';
import PartySubtitleMenu from './PartySubtitleMenu';
import { TRANSLATED_SUBTITLE_URL, nativeAudioMenu, nativeSubtitleMenu, ownBrazilianSubtitle, sameNativeStatus, sameNativeTracks, type NativeMpvTrack } from '../lib/party/nativeMpvTracks';
import { listedSubtitles, subtitleFailureNotice } from '../lib/party/subtitleLabels';
import { loadSubtitleStyle, mpvSubtitleStyle, saveSubtitleStyle } from '../lib/party/subtitleStyle';
import { SUBTITLE_OFFSET_FINE, nextSubtitleOffset } from '../lib/party/subtitleOffset';
import { loadSubtitleAutoSyncPref, saveSubtitleAutoSyncPref } from '../lib/party/subtitleAutoSync';
import { openTimeline } from '../lib/party/openTimeline';
import { useSubtitleAutoSync } from '../hooks/useSubtitleAutoSync';
import { useStableVolume } from '../hooks/useStableVolume';
import { useSubtitleAboveControls } from '../hooks/useSubtitleAboveControls';
import { alignToFile, useTranslatedSubtitle } from '../hooks/useTranslatedSubtitle';
import { partyLocalStatus, partyLocalSubtitle, partyTorrentSubtitles } from '../lib/party/partyLocal';
import { isTorrentSubtitle } from '../lib/party/torrentSubtitles';
import { NativeFillMeter, nativeLeadSeconds } from '../lib/party/nativeLead';
import { StarvationMeter, averageMbps, heavySourceNotice, mibpsToMbps } from '../lib/party/sourceStarvation';
import { parseTimedText, toSrt, type TimedText } from '../lib/party/subtitleTranslation';
import type { RoomTiming } from '../lib/party/subtitlePick';
import { nextVideoFitIndex, videoFitAt } from '../lib/videoFit';
import { CAPTION_LANG_KEY, captionPreference, parseCaption, wantedCaption, youtubeCaptionOf, youtubeSubtitles } from '../lib/party/youtubeCaptions';
import { YOUTUBE_MPV_OPEN_LIMIT_MS, YOUTUBE_MPV_PREPARE_LIMIT_MS, YOUTUBE_MPV_PREPARE_RETRY_MS, youtubeMpvFailureCode, youtubeMpvRetryable, youtubeMpvVideoId, type YouTubeMpvResolved } from '../lib/party/youtubeMpv';
import { readYouTubeMpvQuality, writeYouTubeMpvQuality, youtubeMpvQualityChange, youtubeMpvQualityMenu, youtubeMpvRequestHeight } from '../lib/party/youtubeMpvQuality';
import { useYouTubeSeekPreview } from '../hooks/useYouTubeSeekPreview';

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

/** Conferir a legenda antes do play segura a sala no máximo isto. */
const SUBTITLE_GATE_MS = 20_000;
/** Leituras seguidas que falham antes de mostrar erro (0,5 s cada). Uma falha solta não derruba o player. */
const STATUS_FAILURES_BEFORE_ERROR = 8;
/** Reaberturas automáticas do player antes de mostrar qualquer aviso. */
const PLAYER_AUTO_RETRIES = 2;
/** Teve imagem por este tempo: a próxima falha volta a ter todas as tentativas. */
const PLAYER_HEALTHY_MS = 60_000;
/** Leituras seguidas com o mpv ocioso e sem vídeo (0,5 s cada) até concluir que a abertura falhou. */
const IDLE_READS_BEFORE_REOPEN = 6;

/** Falha de um comando ao mpv que não impede assistir: vai para o log, não para a tela. */
function logMpvFailure(action: string, reason: unknown): void {
  partyLog(`mpv: ${action} falhou`, { error: partyErrorText(reason) }, 'warn');
}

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
  /** Até onde (s) o mpv já tem dados prontos à frente; null quando não diz. */
  cache_end?: number | null;
  /** O mpv não tem nenhum arquivo aberto. */
  idle?: boolean;
}

interface NativeMpvPartyPlayerProps {
  party: PartyState;
  src: string;
  media: PartyMedia;
  myPeerId: string;
  serverNow: () => number;
  onControl: (playing: boolean, position: number, playbackRate?: number) => void;
  onReadyChange?: (partyId: string, ready: boolean | null) => void;
  onSubtitleTiming?: (partyId: string, timing: { url: string; offset: number; scale: number }) => void;
  onQueueEnded: (expectedSeq: number, position: number) => void;
  onLeave: () => void;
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
  /** Só o YouTube no mpv chama com motivo: a sala troca para o player oficial. */
  onFallback: (reason?: string) => void;
}

type SubtitleChoice = 'translated' | 'off' | number | PartySubtitle | null;

export default function NativeMpvPartyPlayer({
  party, src, media, myPeerId, serverNow, onControl: onControlProp, onReadyChange, onSubtitleTiming, onQueueEnded,
  onLeave, onNext, onOpenEpisodes, onOpenSources, canEnd = false, canSteer = true, canStart = true,
  forceMuted = false, topActions, cinema, hidden = false, onFallback,
}: NativeMpvPartyPlayerProps) {
  const [status, setStatus] = useState<NativeMpvStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** `youtube:<id>` toca no mpv. Qualquer falha dele vira troca para o player oficial. */
  const youtubeId = youtubeMpvVideoId(src);
  /** O YouTube disse que este vídeo tem som. */
  const youtubeAudioRef = useRef(false);
  /** Depois da troca, este componente não manda mais nada para a sala (nem o null da desmontagem). */
  const fallenRef = useRef(false);
  const fallBack = (reason: string) => {
    if (fallenRef.current) return;
    fallenRef.current = true;
    partyLog('mpv: YouTube trocado pelo player oficial', { reason }, 'warn');
    onFallback(reason);
  };
  const onControl: NativeMpvPartyPlayerProps['onControl'] = (playing, position, playbackRate) => {
    if (!fallenRef.current) onControlProp(playing, position, playbackRate);
  };
  const [starting, setStarting] = useState(true);
  const stableVolume = useStableVolume(Boolean(youtubeId) && !starting && !error);
  /** Download do libmpv na primeira vez (app portátil sem a DLL). */
  const [runtimeProgress, setRuntimeProgress] = useState<{ received: number; total: number | null } | null>(null);
  /** Primeira vez no YouTube: esperando o yt-dlp terminar de baixar/resolver. */
  const [preparingYouTube, setPreparingYouTube] = useState(false);
  const [volume, setVolume] = useState(loadNativeVolume);
  const [muted, setMuted] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [seeking, setSeeking] = useState<number | null>(null);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [tracks, setTracks] = useState<NativeMpvTrack[]>([]);
  const [audioOpen, setAudioOpen] = useState(false);
  const [subtitlesOpen, setSubtitlesOpen] = useState(false);
  const [qualityOpen, setQualityOpen] = useState(false);
  /** Alturas do YouTube deste vídeo (resposta do resolve). `src` evita sobra de outro vídeo. */
  const [youtubeQuality, setYoutubeQuality] = useState<{ src: string; heights: number[]; height: number | null } | null>(null);
  /** Preferência de qualidade: a ref vale na hora (cliques seguidos), o estado só redesenha o menu. */
  const qualityChoiceRef = useRef(readYouTubeMpvQuality());
  const [qualityChoice, setQualityChoice] = useState(qualityChoiceRef.current);
  /** Altura pedida ao yt-dlp na abertura atual: se a escolha muda, reabre. */
  const youtubeOpenedHeightRef = useRef(0);
  /** Sincronia local da legenda (s), vira o `sub-delay` do mpv. Positivo = aparece depois. */
  const [subtitleOffset, setSubtitleOffset] = useState(0);
  /** Escala de framerate (1 = normal), vira o `sub-speed` do mpv. Só a sincronia automática muda. */
  const [subtitleScale, setSubtitleScale] = useState(1);
  const [subtitleStyle, setSubtitleStyle] = useState(loadSubtitleStyle);
  const [autoSyncPref, setAutoSyncPref] = useState(loadSubtitleAutoSyncPref);
  const [autoSyncPaused, setAutoSyncPaused] = useState(false);
  /**
   * Legenda escolhida neste vídeo: `null` = ninguém escolheu (entra pt-BR sozinha), `translated`,
   * uma faixa do arquivo (`sid`), uma baixada ou `off`.
   */
  const [subtitleChoice, setSubtitleChoice] = useState<SubtitleChoice>(null);
  /** A que valia antes da última escolha: volta se a baixada não carregar. */
  const previousChoiceRef = useRef<SubtitleChoice>(null);
  /** Baixada em uso, já no player. `aligned`: horários acertados por uma legenda do arquivo. */
  const [download, setDownload] = useState<{ url: string; cues: TimedText[]; aligned: boolean } | null>(null);
  /** URL do addon → cópia local (127.0.0.1) e falas. Cada uma é baixada uma vez por vídeo. */
  const downloadsRef = useRef(new Map<string, { url: string; cues: TimedText[] }>());
  /** Uma baixada entra no player por vez: `sub-add` já seleciona, e a última escolha tem de valer. */
  const downloadQueueRef = useRef<Promise<void>>(Promise.resolve());
  /** O áudio deste vídeo já foi escolhido (o original, sozinho, ou outro pela pessoa). */
  const audioChosenRef = useRef(false);
  /** Faixa de áudio (`aid`) que a pessoa escolheu: volta depois de reabrir o player. */
  const audioPickRef = useRef<number | null>(null);
  /** Enquadramento, como no player do navegador: Ajustar → Preencher → Esticar. */
  const [fitIndex, setFitIndex] = useState(0);
  const fitMode = videoFitAt(fitIndex);
  /** Legenda que não carregou: aviso curto, o vídeo continua. */
  const [subtitleNotice, setSubtitleNotice] = useState<string | null>(null);
  /** Internet daqui não acompanha o arquivo: fica na tela enquanto durar. */
  const [heavyNotice, setHeavyNotice] = useState<string | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  /** Vídeo que já apareceu para a sala (ver `revealed`). */
  const [revealedSrc, setRevealedSrc] = useState<string | null>(null);
  /** Entrada: enquanto escondido, a sincronia pode saltar de novo sem esperar o intervalo normal. */
  const entryRef = useRef({ hidden: true, seeks: 0 });
  entryRef.current.hidden = revealedSrc !== src;
  /** Reaberturas deste vídeo: as primeiras são automáticas, sem tirar a tela de carregamento. */
  const [reopen, setReopen] = useState({ src, count: 0, turn: 0 });
  const reopenCount = reopen.src === src ? reopen.count : 0;
  const reopenTurn = reopen.turn;
  const reopenPlayer = (count: number) => setReopen((current) => ({ src, count, turn: current.turn + 1 }));
  const serverNowRef = useRef(serverNow);
  serverNowRef.current = serverNow;
  /** Última posição em que o vídeo tocou de verdade (o mpv pula para o fim quando a fonte falha). */
  const lastPlayedRef = useRef<number | null>(null);
  // Controles somem com o mouse parado, como nos outros players e nas lives (usePlayerChrome).
  const menu: PartyMenu | null = speedOpen ? 'speed' : audioOpen ? 'audio' : subtitlesOpen ? 'subtitles' : qualityOpen ? 'quality' : null;
  const setMenu = (next: PartyMenu | null) => {
    setSpeedOpen(next === 'speed');
    setAudioOpen(next === 'audio');
    setSubtitlesOpen(next === 'subtitles');
    setQualityOpen(next === 'quality');
  };
  const togglePlayRef = useRef<() => void>(() => undefined);
  usePartyPlayerKeys({ hidden, onToggle: () => togglePlayRef.current(), menu, setMenu });
  const ui = usePartySessionUi();
  const chrome = usePlayerChrome(speedOpen || audioOpen || subtitlesOpen || qualityOpen || seeking !== null || Boolean(ui?.pinned));
  // Qualidade (só YouTube com alturas): o menu sai do resolve; escolher reabre só se a altura pedida muda.
  const qualityMenu = youtubeId && youtubeQuality?.src === src && youtubeQuality.heights.length > 0
    ? youtubeMpvQualityMenu(youtubeQuality.heights, qualityChoice, youtubeQuality.height)
    : null;
  const pickQuality = (next: string) => {
    if (!youtubeQuality) return;
    // Lê a ref (não o menu renderizado): com cliques seguidos, vale o último.
    const current = youtubeMpvQualityMenu(youtubeQuality.heights, qualityChoiceRef.current, youtubeQuality.height).current;
    const change = youtubeMpvQualityChange(current, next, youtubeOpenedHeightRef.current, window.screen.height * window.devicePixelRatio);
    if (!change) return;
    qualityChoiceRef.current = change.choice;
    setQualityChoice(change.choice);
    writeYouTubeMpvQuality(change.choice);
    if (change.reopen) {
      // Mesmo caminho da reabertura automática: recomeça no ponto da sala, sem contar como falha.
      setRevealedSrc(null);
      reopenPlayer(0);
    }
  };
  const partyRef = useRef(party);
  const statusRef = useRef<NativeMpvStatus | null>(null);
  const endedRef = useRef(false);
  const sentEndSeqRef = useRef<number | null>(null);
  const readyReportedRef = useRef(false);
  const onReadyRef = useRef(onReadyChange);
  const onQueueEndedRef = useRef(onQueueEnded);
  onReadyRef.current = onReadyChange && ((partyId, ready) => { if (!fallenRef.current) onReadyChange(partyId, ready); });
  onQueueEndedRef.current = (expectedSeq, position) => { if (!fallenRef.current) onQueueEnded(expectedSeq, position); };
  useEffect(() => { endedRef.current = false; }, [party.seq]);
  /** Último seek pedido ao mpv (pela sincronia ou pelo usuário) e quanto os seeks levam. */
  const lastSeekRef = useRef<{ at: number; target: number; lead: number | null } | null>(null);
  /** O último seek já pedido quando `statusRef` foi lido: se não é o atual, a posição é velha. */
  const statusSeekRef = useRef<{ at: number; target: number; lead: number | null } | null>(null);
  const pendingSeekRef = useRef<{ startedAt: number; target: number } | null>(null);
  const seekLatencyRef = useRef(0);
  const fillRef = useRef(new NativeFillMeter());
  /** Parado à frente da sala, juntando vídeo: segundos até ela chegar. */
  const [rejoinS, setRejoinS] = useState<number | null>(null);
  /** Velocidade aplicada no mpv agora (a da sala, ou ela ± o ajuste fino da sincronia). */
  const speedRef = useRef(1);
  const markSeek = (target: number, lead: number | null = null) => {
    const now = Date.now();
    fillRef.current.jumped();
    lastSeekRef.current = { at: now, target, lead };
    pendingSeekRef.current = { startedAt: now, target };
    // A posição tocada antes do seek não prova nada sobre o ponto novo.
    lastPlayedRef.current = null;
  };
  /** Vídeo que já não espera a legenda (acertada, sem certeza a tempo, ou não precisa). */
  const [subtitleReadySrc, setSubtitleReadySrc] = useState<string | null>(null);
  const subtitleReady = subtitleReadySrc === src;
  const reportedReady: boolean | null = error ? null : readyReportedRef.current && subtitleReady;
  const serverAgrees = partyReadyAgrees(party, myPeerId, reportedReady);
  partyRef.current = party;
  useEffect(() => {
    if (!serverAgrees) onReadyRef.current?.(party.partyId, reportedReady);
  }, [party.partyId, myPeerId, reportedReady, serverAgrees]);
  statusRef.current = status;

  useEffect(() => {
    let cancelled = false;
    let started = false;
    let retryTimer = 0;
    let openTimer = 0;
    fallenRef.current = false;
    setStarting(true);
    setError(null);
    setStatus(null);
    setPreparingYouTube(false);
    onReadyRef.current?.(party.partyId, false);
    statusRef.current = null;
    endedRef.current = false;
    readyReportedRef.current = false;
    lastSeekRef.current = null;
    pendingSeekRef.current = null;
    seekLatencyRef.current = 0;
    fillRef.current = new NativeFillMeter();
    setRejoinS(null);
    lastPlayedRef.current = null;
    entryRef.current.seeks = 0;
    speedRef.current = 1;
    partyLog('mpv: abrindo vídeo', { partyId: party.partyId });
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
      // YouTube: endereços novos a cada abertura. A posição da sala sai só depois da resposta.
      if (youtubeId) {
        let resolved: YouTubeMpvResolved;
        const maxHeight = youtubeMpvRequestHeight(qualityChoiceRef.current, window.screen.height * window.devicePixelRatio);
        youtubeOpenedHeightRef.current = maxHeight;
        // Primeira vez: o yt-dlp continua baixando em segundo plano depois da primeira espera.
        // Insistir aqui evita jogar a pessoa no player oficial (sem áudio/legendas completos)
        // só porque o download passou de 20 s.
        const deadline = Date.now() + YOUTUBE_MPV_PREPARE_LIMIT_MS;
        for (;;) {
          try {
            resolved = await invoke<YouTubeMpvResolved>('youtube_mpv_resolve', { videoId: youtubeId, maxHeight });
            break;
          } catch (reason) {
            if (cancelled) return;
            const code = youtubeMpvFailureCode(reason);
            if (!youtubeMpvRetryable(code) || Date.now() >= deadline) {
              setPreparingYouTube(false);
              fallBack(code);
              return;
            }
            setPreparingYouTube(true);
            await new Promise((resolve) => { window.setTimeout(resolve, YOUTUBE_MPV_PREPARE_RETRY_MS); });
            if (cancelled) return;
          }
        }
        setPreparingYouTube(false);
        if (cancelled) return;
        if (resolved.live) {
          fallBack('live');
          return;
        }
        youtubeAudioRef.current = resolved.audio;
        setYoutubeQuality({ src, heights: resolved.heights, height: resolved.height });
        const captions = youtubeSubtitles(youtubeId, resolved.captions);
        setBundled({ src, items: captions });
        const wanted = wantedCaption(localStorage.getItem(CAPTION_LANG_KEY) ?? '', captions);
        if (reopenTurn === 0) setSubtitleChoice(wanted === 'auto' ? null : wanted);
        partyLog('youtube: legendas do vídeo', { quantas: captions.length, som: resolved.audio });
        openTimer = window.setTimeout(() => {
          // Duração conhecida não basta: preso carregando também troca.
          if (!cancelled && (!readyReportedRef.current || statusRef.current?.buffering)) fallBack('demorou');
        }, YOUTUBE_MPV_OPEN_LIMIT_MS);
      }
      if (cancelled) return;
      // Abre já no ponto da sala: do começo, o seek só saía depois de baixar um trecho que ninguém vai ver.
      const room = partyRef.current;
      const expected = expectedPosition(room, serverNowRef.current());
      const start = nativeStartPosition({
        playing: room.playing,
        ended: Boolean(room.ended),
        expected,
        baseRate: room.playbackRate ?? 1,
      });
      if (start !== null) markSeek(start, room.playing ? start - expected : null);
      await invoke('native_mpv_start', { source: src, start });
      started = true;
      if (cancelled) {
        await invoke('native_mpv_stop').catch(() => undefined);
        return;
      }
      setStarting(false);
      openTimeline.mark('mpvAberto');
      partyLog('mpv: vídeo aberto', { partyId: party.partyId });
    }).catch((reason) => {
      if (cancelled) return;
      partyLog('mpv: não abriu o vídeo', { partyId: party.partyId, error: partyErrorText(reason) }, 'error');
      if (reopenCount < PLAYER_AUTO_RETRIES) {
        retryTimer = window.setTimeout(() => reopenPlayer(reopenCount + 1), 1_500);
        return;
      }
      if (youtubeId) {
        fallBack(youtubeMpvFailureCode(reason));
        return;
      }
      setStarting(false);
      setError(partyErrorText(reason));
      onReadyRef.current?.(party.partyId, null);
    });
    return () => {
      cancelled = true;
      setPreparingYouTube(false);
      window.clearTimeout(retryTimer);
      window.clearTimeout(openTimer);
      onReadyRef.current?.(party.partyId, null);
      if (started) {
        void serializeMpvLifecycle(() => invoke('native_mpv_stop').then(() => undefined));
      }
    };
  }, [src, party.partyId, reopenTurn]);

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
    return followElementRect(element, (rect) => {
      const scale = window.devicePixelRatio || 1;
      void invoke('native_mpv_resize', {
        x: rect.left * scale,
        y: rect.top * scale,
        width: rect.width * scale,
        height: rect.height * scale,
      }).catch((reason) => logMpvFailure('posicionar a tela', reason));
    });
  }, [starting, error]);

  useEffect(() => {
    if (starting || error || !src) return;
    let cancelled = false;
    let polling = false;
    let failures = 0;
    let idleReads = 0;
    let playedReads = 0;
    const reopenOrFail = (reason: string) => {
      cancelled = true;
      const used = playedReads * 500 >= PLAYER_HEALTHY_MS ? 0 : reopenCount;
      const again = used < PLAYER_AUTO_RETRIES;
      partyLog(again ? 'mpv: reabrindo' : 'mpv: mostrando erro', { error: reason }, 'error');
      if (again) {
        setRevealedSrc(null);
        reopenPlayer(used + 1);
      } else if (youtubeId) {
        fallBack(reason);
      } else {
        setError(reason);
      }
    };
    /** Última tentativa de retomar uma leitura cortada (0: leitura normal). */
    let cutRetryAt = 0;
    let cutRetries = 0;
    const poll = async () => {
      if (polling || cancelled) return;
      polling = true;
      try {
        const seekBefore = lastSeekRef.current;
        const read = await invoke<NativeMpvStatus>('native_mpv_get_status');
        // Um seek saiu durante a leitura: ela ainda traz a posição antiga, que valeria como chegada.
        if (cancelled || lastSeekRef.current !== seekBefore) return;
        const room = partyRef.current;
        const expected = expectedPosition(room, serverNow(), read.duration ?? undefined);
        const end = nativeEndOf(read, expected, lastPlayedRef.current);
        // Leitura cortada: para a tela e a sincronia é "carregando", nunca fim de filme.
        const next = end === 'cut' ? { ...read, eof_reached: false, buffering: true } : read;
        if (end === 'cut') {
          if (Date.now() - cutRetryAt >= NATIVE_CUT_RETRY_MS) {
            if (cutRetries >= NATIVE_CUT_MAX_RETRIES) {
              reopenOrFail('A fonte do vídeo parou de responder.');
              return;
            }
            cutRetries += 1;
            // `time_pos` pulou para o fim: retoma de onde tocou de verdade.
            const played = lastPlayedRef.current;
            const target = room.playing ? Math.max(played ?? 0, expected) : played ?? expected;
            if (!cutRetryAt) partyLog('mpv: leitura cortada no meio, retomando', { at: Math.round(played ?? 0), to: Math.round(target), duration: Math.round(read.duration ?? 0) }, 'warn');
            cutRetryAt = Date.now();
            markSeek(target);
            await invoke('native_mpv_seek', { seconds: target }).catch((reason) => logMpvFailure('retomar leitura', reason));
            if (cancelled) return;
          }
        } else if (cutRetryAt && !read.buffering && !read.eof_reached && Date.now() - cutRetryAt >= NATIVE_CUT_RETRY_MS) {
          cutRetryAt = 0;
          cutRetries = 0;
          partyLog('mpv: leitura retomada', { at: Math.round(read.time_pos ?? 0) });
        }
        if (failures > 0) partyLog('mpv: leitura voltou', { failures });
        failures = 0;
        fillRef.current.add(Date.now(), next.time_pos, next.cache_end);
        const pendingSeek = pendingSeekRef.current;
        if (pendingSeek) {
          const latency = noteNativeSeekLanded(pendingSeek, { timePos: next.time_pos, buffering: next.buffering }, Date.now(), seekLatencyRef.current);
          if (latency !== null) {
            seekLatencyRef.current = latency;
            pendingSeekRef.current = null;
          }
        }
        const changed = !sameNativeStatus(statusRef.current, next);
        statusRef.current = next;
        statusSeekRef.current = seekBefore;
        // Só redesenha quando muda algo visível: o hover não disputa com renders a cada leitura.
        if (changed) setStatus(next);
        if (!readyReportedRef.current && next.duration !== null && next.duration > 0) {
          readyReportedRef.current = true;
          partyLog('mpv: vídeo carregado', { duration: Math.round(next.duration) });
          // Pronto para tocar: fecha a medição da abertura (a espera pela sala fica de fora).
          openTimeline.finish('mpvPronto');
        }
        if (!next.eof_reached && !next.buffering && next.time_pos !== null) {
          lastPlayedRef.current = next.time_pos;
          playedReads += 1;
        }
        idleReads = next.idle && next.duration === null ? idleReads + 1 : 0;
        if (idleReads >= IDLE_READS_BEFORE_REOPEN) {
          reopenOrFail('O vídeo não abriu. A fonte parou de responder.');
          return;
        }
        // Um aviso por sequência: se o servidor recusar (eco de comando atrasado), reenvia no seq novo.
        if (next.eof_reached) {
          const current = partyRef.current;
          // Sem um seek em andamento: num "Ver de novo", a leitura antiga de EOF não encerra o replay.
          if (!current.ended && !pendingSeekRef.current && sentEndSeqRef.current !== current.seq) {
            sentEndSeqRef.current = current.seq;
            endedRef.current = true;
            onQueueEndedRef.current(current.seq, next.duration ?? next.time_pos ?? 0);
          }
        } else if (endedRef.current) {
          endedRef.current = false;
        }
      } catch (reason) {
        if (cancelled) return;
        failures += 1;
        if (failures === 1) logMpvFailure('ler estado', reason);
        if (failures >= STATUS_FAILURES_BEFORE_ERROR) {
          reopenOrFail(partyErrorText(reason));
        }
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
  }, [starting, error, src, reopenTurn, serverNow]);

  // Arquivo pesado demais para esta internet: avisa e registra os números.
  useEffect(() => {
    setHeavyNotice(null);
    // Arquivo de torrent/gateway só: o YouTube não tem download local para medir.
    if (starting || error || youtubeId) return;
    const meter = new StarvationMeter();
    let cancelled = false;
    let loggedAt = 0;
    const measure = window.setInterval(() => {
      const actual = statusRef.current;
      const room = partyRef.current;
      if (actual?.duration) meter.add(Date.now(), room.playing && !room.ended, actual.buffering || actual.paused);
    }, 500);
    const check = window.setInterval(() => {
      if (!meter.starved) {
        setHeavyNotice(null);
        return;
      }
      void partyLocalStatus(src).then((local) => {
        if (cancelled || !local?.torrent) return;
        const need = averageMbps(local.fileTotal, statusRef.current?.duration ?? 0);
        const got = mibpsToMbps(local.downloadMibps);
        setHeavyNotice(heavySourceNotice(need, got));
        if (Date.now() - loggedAt < 60_000) return;
        loggedAt = Date.now();
        partyLog('download não acompanha o vídeo', { pedeMbps: need === null ? null : Math.round(need), chegaMbps: Math.round(got), arquivoGB: Math.round(local.fileTotal / 1e8) / 10, peers: local.peersLive }, 'warn');
      });
    }, 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(measure);
      window.clearInterval(check);
    };
  }, [starting, error, src, reopenTurn]);

  // O relógio da sala continua autoritativo: pausado vai exato para a posição da sala;
  // tocando, deriva pequena corrige pela velocidade e grande vira seek (ver nativeMpvSync).
  useEffect(() => {
    if (starting || error) return;
    let busy = false;
    let cancelled = false;
    const synchronize = async () => {
      const state = partyRef.current;
      const actual = statusRef.current;
      // Sem leitura depois do último seek, corrigir seria saltar de novo pela posição antiga.
      if (busy || cancelled || !actual || statusSeekRef.current !== lastSeekRef.current) return;
      busy = true;
      const now = Date.now();
      const baseRate = state.playbackRate ?? 1;
      const expected = expectedPosition(state, serverNow(), actual.duration ?? Number.POSITIVE_INFINITY);
      const rate = fillRef.current.rate;
      const chasing = fillRef.current.chasing(now);
      const ahead = state.playing && !state.ended && actual.paused && actual.time_pos !== null ? actual.time_pos - expected : 0;
      setRejoinS(ahead > 1 ? Math.ceil(ahead / baseRate) : null);
      const plan = planNativeMpvSync({
        playing: state.playing,
        ended: Boolean(state.ended) || Boolean(actual.eof_reached),
        timePos: actual.time_pos,
        duration: actual.duration,
        buffering: actual.buffering,
        cacheEnd: actual.cache_end,
        paused: actual.paused,
        expected,
        now,
        lastSeekAt: state.playing && entryRef.current.hidden && !pendingSeekRef.current && entryRef.current.seeks < ENTRY_MAX_SEEKS
          ? 0
          : lastSeekRef.current?.at ?? 0,
        lastSeekTarget: lastSeekRef.current?.target ?? null,
        lastSeekLead: lastSeekRef.current?.lead,
        seekLatencyS: nativeLeadSeconds(seekLatencyRef.current, rate === null ? null : rate / baseRate, chasing),
        currentSpeed: speedRef.current,
        baseRate,
      });
      try {
        if (plan.seek !== null) {
          partyLog('sincronia: seek', {
            from: actual.time_pos === null ? null : Math.round(actual.time_pos * 10) / 10,
            to: Math.round(plan.seek * 10) / 10,
            playing: state.playing,
            latencyS: Math.round(seekLatencyRef.current * 10) / 10,
            folgaS: Math.round((plan.seek - expected) * 10) / 10,
            ritmo: rate === null ? null : Math.round(rate * 100) / 100,
          });
          if (state.playing) fillRef.current.syncSeek(now);
          entryRef.current.seeks += 1;
          markSeek(plan.seek, state.playing ? plan.seek - expected : null);
          await invoke('native_mpv_seek', { seconds: plan.seek }).catch((reason) => logMpvFailure('seek da sincronia', reason));
        }
        if (cancelled) return;
        if (plan.speed !== null) {
          speedRef.current = plan.speed;
          await invoke('native_mpv_set_speed', { speed: plan.speed }).catch((reason) => logMpvFailure('velocidade', reason));
        }
        if (cancelled) return;
        if (plan.pause !== null) {
          await invoke('native_mpv_set_pause', { paused: plan.pause }).catch((reason) => logMpvFailure('pause', reason));
        }
      } finally {
        busy = false;
      }
    };
    void synchronize();
    const timer = window.setInterval(() => void synchronize(), 500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [starting, error, serverNow]);

  useEffect(() => {
    if (starting || error) return;
    const rate = party.playbackRate ?? 1;
    speedRef.current = rate;
    void invoke('native_mpv_set_speed', { speed: rate }).catch((reason) => logMpvFailure('velocidade', reason));
  }, [party.playbackRate, starting, error]);

  // O mpv desenha numa janela nativa, sem `<video>`: o enquadramento vai como propriedade dele.
  // Reaplica quando o vídeo troca (item da fila). Falha aqui não derruba o player.
  useEffect(() => {
    if (starting || error) return;
    void invoke('native_mpv_set_fit', { fit: fitMode.id }).catch(() => undefined);
  }, [fitMode.id, starting, error, src]);

  useEffect(() => {
    if (starting || error) return;
    void invoke('native_mpv_set_volume', { volume: muted || forceMuted || revealedSrc !== src ? 0 : volume * 100 }).catch((reason) => logMpvFailure('volume', reason));
  }, [volume, muted, forceMuted, starting, error, revealedSrc, src]);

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
  // Escolhas valem por vídeo: reabrir o player (falha da fonte) não apaga.
  useEffect(() => {
    setSubtitleOffset(0);
    setSubtitleScale(1);
    setAutoSyncPaused(false);
    setSubtitleChoice(null);
    setTranslationLocked(null);
    previousChoiceRef.current = null;
    setDownload(null);
    downloadsRef.current.clear();
    audioPickRef.current = null;
  }, [src]);
  useEffect(() => {
    setTracks([]);
    setAudioOpen(false);
    setSubtitlesOpen(false);
    // Instância nova do mpv: sem escolha da pessoa, o áudio original entra de novo sozinho.
    audioChosenRef.current = audioPickRef.current !== null;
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
  // O arquivo acabou de abrir: lê as faixas já, para o áudio certo entrar antes de o filme aparecer.
  const fileOpen = Boolean(status?.duration);
  useEffect(() => {
    if (fileOpen && !starting && !error) refreshTracks();
  }, [fileOpen, starting, error, src]);

  // YouTube aberto sem a faixa de som: o player oficial assume, em vez de tocar mudo.
  useEffect(() => {
    if (!youtubeId || !fileOpen || starting || error) return;
    const timer = window.setTimeout(() => {
      if (!youtubeAudioRef.current) return;
      void invoke<NativeMpvTrack[]>('native_mpv_tracks').then((found) => {
        if (!found.some((track) => track.kind === 'audio')) fallBack('sem-som');
      }).catch(() => undefined);
    }, 4_000);
    return () => window.clearTimeout(timer);
  }, [youtubeId, fileOpen, starting, error, src]);

  useEffect(() => {
    if (!subtitleNotice) return;
    const timer = window.setTimeout(() => setSubtitleNotice(null), 5_000);
    return () => window.clearTimeout(timer);
  }, [subtitleNotice]);

  // O `sub-delay` do mpv é global: também zera a cada arquivo novo (offset volta a 0 no efeito acima).
  useEffect(() => {
    if (starting || error) return;
    void invoke('native_mpv_set_sub_delay', { seconds: subtitleOffset }).catch((reason) => logMpvFailure('sincronia da legenda', reason));
  }, [subtitleOffset, starting, error, src]);

  // `sub-speed` também é global no mpv: reenviado a cada arquivo novo.
  useEffect(() => {
    if (starting || error) return;
    void invoke('native_mpv_set_sub_speed', { speed: subtitleScale }).catch((reason) => logMpvFailure('velocidade da legenda', reason));
  }, [subtitleScale, starting, error, src]);

  const audioMenu = nativeAudioMenu(tracks);
  // Legendas: as do arquivo, a traduzida do inglês neste PC (sem pt-BR no arquivo) e, das
  // baixadas, só pt-BR e inglês. O inglês baixado também serve para traduzir.
  const ownBrazilian = ownBrazilianSubtitle(tracks);
  const tracksKnown = fileOpen && tracks.length > 0;
  // Filme falado em português: a tradução fica no menu, mas não entra sozinha.
  const originalLang = party.source.kind === 'stream' ? party.source.originalLang : undefined;
  const translationWanted = subtitleChoice === 'translated' || (subtitleChoice === null && !/^pt\b/.test(originalLang ?? ''));
  const selectSubtitle = (id: number | null) => invoke('native_mpv_select_track', { track: 'sid', id }).then(refreshTracks);
  const subtitleChoiceRef = useRef(subtitleChoice);
  subtitleChoiceRef.current = subtitleChoice;
  /** Uma legenda entrou no player depois de a pessoa já ter trocado: devolve a escolha dela. */
  const restoreSubtitleChoice = async () => {
    const choice = subtitleChoiceRef.current;
    const wanted = choice === 'translated' ? TRANSLATED_SUBTITLE_URL : choice !== null && typeof choice === 'object' ? choice.url : null;
    if (wanted === null) return selectSubtitle(typeof choice === 'number' ? choice : null);
    const file = choice === 'translated' ? translatedPathRef.current : downloadsRef.current.get(wanted)?.url;
    const loaded = (await invoke<NativeMpvTrack[]>('native_mpv_tracks')).find((track) => track.external && file && track.externalFilename === file);
    // Ainda não entrou: quem está carregando já seleciona.
    if (loaded) await selectSubtitle(loaded.id);
  };
  const translatedPathRef = useRef<string | null>(null);
  // Legendas do mesmo torrent: já vêm nos horários certos deste vídeo. `null` = lista ainda não lida.
  const [bundled, setBundled] = useState<{ src: string; items: PartySubtitle[] } | null>(null);
  useEffect(() => {
    let stopped = false;
    // No YouTube a lista chega junto com o vídeo, na abertura.
    if (youtubeId) return;
    void partyTorrentSubtitles(src).then((items) => {
      if (!stopped) setBundled({ src, items });
    });
    return () => { stopped = true; };
  }, [src]);
  const bundledItems = bundled?.src === src ? bundled.items : null;
  /** 1º ajuste que a sincronia pelo áudio achou aqui para a traduzida. */
  const [translationLocked, setTranslationLocked] = useState<RoomTiming | null>(null);
  const translation = useTranslatedSubtitle({
    enabled: !starting && !error && tracksKnown && !ownBrazilian && bundledItems !== null,
    wanted: translationWanted,
    src,
    instance: `${src}|${reopenTurn}`,
    external: media.subtitles ?? [],
    room: party.subtitleTiming ?? null,
    followRoom: !autoSyncPaused,
    locked: translationLocked,
    mayListen: () => autoSyncPref && subtitleChoiceRef.current === null && translationWanted && !partyRef.current.playing && !partyRef.current.started,
    onRetimed: () => {
      // Outra legenda em uso: o atraso na tela é dela.
      const choice = subtitleChoiceRef.current;
      if (choice !== null && choice !== 'translated') return;
      setSubtitleOffset(0);
      setSubtitleScale(1);
    },
    bundled: bundledItems ?? [],
    read: () => {
      const now = statusRef.current;
      if (!now || now.time_pos === null || !now.duration) return null;
      return { position: now.time_pos, duration: now.duration, ready: Math.max(now.time_pos, now.cache_end ?? 0) };
    },
    onPublished: refreshTracks,
    onStale: () => {
      void restoreSubtitleChoice().catch(() => undefined);
    },
  });
  // Tempos ainda sem certeza: melhor sem legenda do que com a fala errada. Escolhida à mão, aparece.
  const hideTranslated = !ownBrazilian && ((translation.swapping && translationWanted) || (subtitleChoice === null && translationWanted
    && translation.source?.kind === 'download' && !translation.source.aligned
    && autoSyncPref && !autoSyncPaused && !translationLocked));
  const translated = !ownBrazilian && translation.source ? [{
    lang: 'pob',
    label: 'Português (Brasil)',
    url: TRANSLATED_SUBTITLE_URL,
    translated: [
      translation.source.kind === 'embedded' ? 'Do inglês do arquivo' : translation.source.bundled ? 'Do inglês que veio com o vídeo' : 'Do inglês do OpenSubtitles',
      translation.progress !== null ? `baixando o tradutor (só na primeira vez) ${translation.progress}%`
        : translation.state === 'installing' || translation.state === 'working' ? 'traduzindo…'
          : hideTranslated ? 'acertando os tempos…'
          : translation.state === 'failed' ? 'não funcionou, tentando de novo' : '',
    ].filter(Boolean).join(' · '),
  }] : [];
  translatedPathRef.current = translation.path;
  const subtitleAliases = new Map([...downloadsRef.current].map(([url, local]) => [local.url, url] as const));
  if (translation.path) subtitleAliases.set(translation.path, TRANSLATED_SUBTITLE_URL);
  const subtitleMenu = nativeSubtitleMenu(tracks, [...translated, ...(youtubeId ? bundledItems ?? [] : []), ...listedSubtitles([...(youtubeId ? [] : bundledItems ?? []).filter((item) => item.lang !== 'other'), ...(media.subtitles ?? [])])], subtitleAliases);
  // A tradução leva alguns segundos: já aparece marcada enquanto prepara.
  if (translated.length > 0 && translationWanted) subtitleMenu.selected = subtitleMenu.options.findIndex((option) => option.url === TRANSLATED_SUBTITLE_URL);
  const chosenDownload = subtitleChoice !== null && typeof subtitleChoice === 'object' ? subtitleChoice : null;
  if (chosenDownload) subtitleMenu.selected = subtitleMenu.options.findIndex((option) => option.url === chosenDownload.url);
  const activeDownload = chosenDownload && download?.url === chosenDownload.url ? download : null;
  const subtitleActive = subtitleMenu.selected >= 0;
  const activeSubtitle = subtitleActive ? subtitleMenu.options[subtitleMenu.selected] : undefined;
  // Sincronia pelo áudio: só para legenda baixada (ou traduzida de uma) que não deu para
  // acertar pelos horários de outra do arquivo.
  const looseSubtitle = chosenDownload
    ? (activeDownload && !activeDownload.aligned && activeDownload.cues.length > 0 ? activeDownload : undefined)
    : activeSubtitle?.url === TRANSLATED_SUBTITLE_URL && translation.source?.kind === 'download' && !translation.source.aligned
    ? translation.source : undefined;

  // O mpv mede o nível com o filtro astats. Ajuste manual desliga para aquela legenda.
  const autoSyncEnabled = autoSyncPref && !autoSyncPaused && Boolean(looseSubtitle)
    // A leitura adiantada disputa a rede: só depois que o vídeo chegou no ponto da sala.
    && revealedSrc === src;
  const adjustSubtitleManually = (change: (current: number) => number) => {
    if (autoSyncEnabled) {
      setAutoSyncPaused(true);
      setSubtitleNotice('Sincronia automática desligada para esta legenda.');
    }
    setSubtitleOffset(change);
  };
  const adjustManuallyRef = useRef(adjustSubtitleManually);
  adjustManuallyRef.current = adjustSubtitleManually;
  const autoSync = useSubtitleAutoSync({
    // Com a chave desligada a escuta continua: ao ligar, já usa o que foi ouvido.
    collect: !starting && !error && Boolean(looseSubtitle),
    mediaKey: src,
    enabled: autoSyncEnabled,
    resetKey: `${src}|${activeSubtitle?.url ?? ''}`,
    loadCues: async () => looseSubtitle?.cues ?? [],
    prepare: () => invoke('native_mpv_level_tap', { enabled: true }),
    teardown: () => {
      void invoke('native_mpv_level_tap', { enabled: false }).catch(() => undefined);
    },
    sample: async () => {
      // Cada bloco de 100 ms vem com o tempo do filme em que o mpv o mediu.
      const levels = await invoke<Array<{ t: number; db: number | null }>>('native_mpv_audio_levels');
      const current = statusRef.current;
      return {
        playing: Boolean(current && !current.paused && !current.buffering && !current.eof_reached),
        samples: levels.map((level) => ({ time: level.t, db: level.db })),
      };
    },
    // Lê o áudio adiantado (2º mpv invisível, sem relógio) a partir de pouco antes de onde se
    // está (até 15 min; num 1080p, ~300 MB em ~8 s). Num torrent, ler adiante puxa pedaços:
    // limita pelo tamanho (num remux 4K são ~1 min).
    scan: {
      start: () => invoke('native_mpv_scan_start', {
        source: src,
        from: [Math.max(0, (statusRef.current?.time_pos ?? 0) - 30)],
        maxSeconds: 900,
        maxMegabytes: party.source.kind === 'stream' && party.source.infoHash ? 512 : 4096,
      }),
      poll: async () => {
        const result = await invoke<{ samples: Array<{ t: number; db: number | null }>; done: boolean }>('native_mpv_scan_poll');
        return { samples: result.samples.map((item) => ({ time: item.t, db: item.db })), done: result.done };
      },
      stop: () => {
        void invoke('native_mpv_scan_stop').catch(() => undefined);
      },
    },
    onTiming: ({ offset, scale }) => {
      setSubtitleOffset(offset);
      setSubtitleScale(scale);
      // Só a traduzida, que é a que entra sozinha para todos. O servidor fica com o primeiro.
      if (chosenDownload || translation.source?.kind !== 'download') return;
      const timing = { url: translation.source.url, offset, scale };
      setTranslationLocked((first) => first ?? timing);
      onSubtitleTiming?.(party.partyId, timing);
    },
    onNotice: setSubtitleNotice,
  });

  useEffect(() => {
    if (starting || error) return;
    void invoke('native_mpv_set_sub_visible', { visible: !hideTranslated }).catch((reason) => logMpvFailure('mostrar a legenda', reason));
  }, [hideTranslated, starting, error, src, reopenTurn]);

  // Acertada aqui antes do play: a sala inteira usa a mesma, com os mesmos tempos.
  const measured = translation.source?.kind === 'download' && translation.source.timing ? translation.source : null;
  useEffect(() => {
    if (measured?.timing) onSubtitleTiming?.(party.partyId, { url: measured.url, ...measured.timing });
  }, [measured, party.partyId]);

  // O play espera a legenda certa, com limite. Com o vídeo já iniciado na sala, ninguém espera.
  const nothingToWait = youtubeId !== null && !bundledItems?.some((item) => item.lang === 'pob' || item.lang === 'en');
  const subtitlePending = !party.playing && !party.started && !translation.settled && !nothingToWait
    && !(tracksKnown && (ownBrazilian || subtitleChoice !== null || !translationWanted));
  useEffect(() => {
    if (!fileOpen || starting || error || subtitleReady) return;
    if (!subtitlePending) {
      setSubtitleReadySrc(src);
      return;
    }
    const timer = window.setTimeout(() => {
      partyLog('legenda: sem certeza a tempo, play liberado', undefined, 'warn');
      setSubtitleReadySrc(src);
    }, SUBTITLE_GATE_MS);
    return () => window.clearTimeout(timer);
  }, [fileOpen, starting, error, subtitleReady, subtitlePending, src]);

  // G/H (como no VLC): ajuste fino de 0,1 s com legenda ativa.
  useEffect(() => {
    if (hidden || !subtitleActive) return;
    const onKey = (event: KeyboardEvent) => {
      const direction = event.key === 'g' || event.key === 'G' ? -1 : event.key === 'h' || event.key === 'H' ? 1 : 0;
      if (!direction || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      event.preventDefault();
      adjustManuallyRef.current((current) => nextSubtitleOffset(current, direction * SUBTITLE_OFFSET_FINE));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hidden, subtitleActive]);

  const chooseAudio = (index: number, auto = false) => {
    const id = audioMenu.ids[index];
    if (id === undefined) return;
    if (!auto) {
      audioChosenRef.current = true;
      audioPickRef.current = id;
    }
    setAudioOpen(false);
    void invoke('native_mpv_select_track', { track: 'aid', id }).then(refreshTracks).catch((reason) => logMpvFailure('trocar áudio', reason));
  };

  // O filme começa no áudio original, seja qual for a faixa padrão do arquivo. Uma vez por vídeo.
  useEffect(() => {
    if (starting || error || audioChosenRef.current || audioMenu.ids.length === 0) return;
    audioChosenRef.current = true;
    const index = originalAudioIndex(audioMenu.tracks, originalLang);
    if (index < 0 || index === audioMenu.selected) return;
    partyLog('áudio original escolhido', { lang: audioMenu.tracks[index]?.lang, name: audioMenu.tracks[index]?.name, ficha: originalLang ?? null });
    chooseAudio(index, true);
  });

  const chooseSubtitle = (index: number) => {
    setSubtitlesOpen(false);
    setSubtitleNotice(null);
    if (index >= 0 && index === subtitleMenu.selected && chosenDownload) return;
    previousChoiceRef.current = subtitleChoice;
    // Outra legenda tem outro tempo: a sincronia começa do zero.
    if (index !== subtitleMenu.selected) {
      setSubtitleOffset(0);
      setSubtitleScale(1);
      setAutoSyncPaused(false);
      setTranslationLocked(null);
    }
    const option = index >= 0 ? subtitleMenu.options[index] : undefined;
    if (youtubeId) localStorage.setItem(CAPTION_LANG_KEY, captionPreference(option?.url, option?.url === TRANSLATED_SUBTITLE_URL));
    if (!option) {
      setSubtitleChoice('off');
      void selectSubtitle(null).catch(() => undefined);
      return;
    }
    if (option.url === TRANSLATED_SUBTITLE_URL) {
      // O tradutor põe a legenda no player assim que tiver as primeiras falas.
      setSubtitleChoice('translated');
      if (option.sid !== null) void selectSubtitle(option.sid).catch(() => undefined);
      return;
    }
    if (option.embedded === undefined || option.sid === null) {
      setSubtitleChoice({ url: option.url, lang: option.lang, label: option.label });
      return;
    }
    setSubtitleChoice(option.sid);
    // Legenda que falha não derruba o player: só avisa e deixa escolher outra.
    void selectSubtitle(option.sid).catch(() => {
      setSubtitleNotice(subtitleFailureNotice(option));
      refreshTracks();
    });
  };

  // Legenda baixada: o app baixa uma vez (o texto serve à sincronia) e entrega a cópia local ao
  // mpv; depois acerta os horários por outra legenda do arquivo. Sem ela, fica o áudio.
  useEffect(() => {
    if (starting || error || !chosenDownload) return;
    const chosen = chosenDownload;
    let stopped = false;
    setDownload(null);
    const load = async () => {
      if (stopped) return;
      const caption = youtubeCaptionOf(chosen.url);
      if (caption) {
        const cues = parseCaption(await invoke<string>('youtube_mpv_caption', caption));
        if (stopped) return;
        if (cues.length === 0) throw new Error('legenda vazia');
        // As do YouTube dividem um arquivo: grava sempre, para nunca mostrar a anterior.
        const url = await invoke<string>('native_mpv_set_generated_subtitle', { text: toSrt(cues), title: chosen.label, lang: chosen.lang, fromSite: true });
        downloadsRef.current.clear();
        downloadsRef.current.set(chosen.url, { url, cues });
        refreshTracks();
        if (stopped) await restoreSubtitleChoice();
        else setDownload({ url: chosen.url, cues, aligned: true });
        return;
      }
      let local = downloadsRef.current.get(chosen.url);
      // Segunda tentativa: o app recusa duas baixadas ao mesmo tempo (o tradutor também baixa).
      // A do torrent espera o pedaço chegar: repetir só prenderia a próxima escolha.
      for (let attempt = 0; !local && attempt < (isTorrentSubtitle(chosen.url) ? 1 : 2); attempt += 1) {
        if (attempt > 0) await new Promise((resolve) => { window.setTimeout(resolve, 700); });
        try {
          const saved = await partyLocalSubtitle(chosen);
          const response = await fetch(saved.url);
          if (response.ok) local = { url: saved.url, cues: parseTimedText(await response.text()) };
        } catch { /* tenta de novo; depois, download direto pelo mpv */ }
        if (stopped) return;
      }
      const { url, cues } = local ?? { url: chosen.url, cues: [] };
      if (local) downloadsRef.current.set(chosen.url, local);
      const loaded = (await invoke<NativeMpvTrack[]>('native_mpv_tracks')).find((track) => track.external && track.externalFilename === url);
      if (stopped) return;
      if (loaded) await invoke('native_mpv_select_track', { track: 'sid', id: loaded.id });
      else await invoke('native_mpv_add_subtitle', { url, title: chosen.label, lang: chosen.lang });
      refreshTracks();
      if (stopped) {
        await restoreSubtitleChoice();
        return;
      }
      if (isTorrentSubtitle(chosen.url)) {
        setDownload({ url: chosen.url, cues, aligned: true });
        return;
      }
      // Fora da fila: ler o arquivo pode demorar e não deve segurar a próxima escolha.
      void Promise.race([
        cues.length > 0 ? alignToFile(src, cues) : null,
        new Promise<null>((resolve) => { window.setTimeout(resolve, 10_000, null); }),
      ]).catch(() => null).then((fit) => {
        if (stopped) return;
        // O mpv aceita até ±60 s de atraso.
        const usable = fit && Math.abs(fit.offset) <= 60 ? fit : null;
        if (usable) {
          setSubtitleOffset(usable.offset);
          setSubtitleScale(usable.scale);
        }
        setDownload({ url: chosen.url, cues, aligned: usable !== null });
      });
    };
    downloadQueueRef.current = downloadQueueRef.current.then(load).catch((reason) => {
      if (stopped) return;
      logMpvFailure('legenda baixada', reason);
      setSubtitleNotice(subtitleFailureNotice(chosen));
      setSubtitleChoice(previousChoiceRef.current === chosen ? 'off' : previousChoiceRef.current);
    });
    return () => { stopped = true; };
  }, [starting, error, chosenDownload, src, reopenTurn]);

  // pt-BR entra sozinha: a do arquivo aqui; sem ela, a tradução (useTranslatedSubtitle).
  const ownBrazilianId = ownBrazilian?.id ?? null;
  useEffect(() => {
    if (starting || error || subtitleChoice !== null || ownBrazilianId === null) return;
    partyLog('legenda pt-BR do arquivo escolhida sozinha', { faixa: ownBrazilianId });
    void selectSubtitle(ownBrazilianId).catch(() => undefined);
  }, [starting, error, subtitleChoice, ownBrazilianId, src, reopenTurn]);

  // Sem pt-BR no arquivo, mas com uma no mesmo torrent: entra ela, melhor que a tradução. Uma
  // tentativa por vídeo; se não baixar, a escolha volta a `null` e a tradução assume.
  const bundledBrazilian = bundledItems?.find((item) => item.lang === 'pob') ?? null;
  const bundledTriedRef = useRef<string | null>(null);
  useEffect(() => {
    if (starting || error || !tracksKnown || subtitleChoice !== null || ownBrazilianId !== null || !bundledBrazilian) return;
    if (bundledTriedRef.current === src || /^pt\b/.test(originalLang ?? '')) return;
    bundledTriedRef.current = src;
    partyLog('legenda pt-BR do torrent escolhida sozinha');
    previousChoiceRef.current = null;
    setSubtitleChoice(bundledBrazilian);
  }, [starting, error, tracksKnown, subtitleChoice, ownBrazilianId, bundledBrazilian, originalLang, src]);

  // Player reaberto: devolve a faixa do arquivo (ou o desligado) e o áudio que a pessoa escolheu.
  // A baixada e a traduzida voltam pelos efeitos delas.
  useEffect(() => {
    if (starting || error || !fileOpen || reopenTurn === 0) return;
    const choice = subtitleChoiceRef.current;
    if (choice === 'off' || typeof choice === 'number') void selectSubtitle(choice === 'off' ? null : choice).catch(() => undefined);
    const audio = audioPickRef.current;
    if (audio !== null) void invoke('native_mpv_select_track', { track: 'aid', id: audio }).then(refreshTracks).catch((reason) => logMpvFailure('trocar áudio', reason));
  }, [starting, error, fileOpen, reopenTurn]);

  const togglePlay = () => {
    if (!status || (party.playing ? !canSteer : (!canStart || waitingForPeers))) return;
    if (party.ended || status.eof_reached) {
      endedRef.current = false;
      markSeek(0);
      void invoke('native_mpv_seek', { seconds: 0 }).catch((reason) => logMpvFailure('voltar ao início', reason));
      void invoke('native_mpv_set_pause', { paused: false }).catch((reason) => logMpvFailure('pause', reason));
      onControl(true, 0);
      return;
    }
    const next = !party.playing;
    const position = status.time_pos ?? party.position;
    void invoke('native_mpv_set_pause', { paused: !next }).catch((reason) => logMpvFailure('pause', reason));
    onControl(next, position);
  };

  const commitSeek = (position: number) => {
    const duration = status?.duration ?? 0;
    const target = Math.max(0, duration > 0 ? Math.min(position, duration) : position);
    setSeeking(null);
    endedRef.current = false;
    markSeek(target);
    void invoke('native_mpv_seek', { seconds: target }).catch((reason) => logMpvFailure('seek', reason));
    onControl(partyRef.current.playing, target);
  };

  const current = status?.time_pos ?? 0;
  const duration = status?.duration ?? 0;
  // Miniatura só no YouTube; o tempo ao passar o mouse vale para qualquer vídeo, mas filme não recebe o hover.
  const seekPreview = useYouTubeSeekPreview({ videoId: youtubeId, enabled: true, duration });
  const waitingForPeers = !partyEveryoneReady(party);
  const waitingLabel = partyReadyWaitLabel(party);
  const playbackLocked = party.playing ? !canSteer : (!canStart || waitingForPeers);

  // Fundo preto até o mpv ter o vídeo aberto: antes disso a área transparente mostraria o que há atrás.
  const videoOpen = !starting && !error && Boolean(status?.duration);
  // Na 1ª carga de cada vídeo o player fica escondido (fundo, logo e loader) até tocar para
  // todos: vídeo aberto aqui e a sala inteira pronta. Quem entra com a sessão já tocando só
  // espera o próprio vídeo chegar no ponto da sala, sem som. Revelado, não volta a esconder (guardado por vídeo).
  const revealed = revealedSrc === src;
  const [entryExpired, setEntryExpired] = useState(false);
  useEffect(() => {
    setEntryExpired(false);
    if (!videoOpen) return;
    const timer = window.setTimeout(() => setEntryExpired(true), ENTRY_LIMIT_MS);
    return () => window.clearTimeout(timer);
  }, [videoOpen, src]);
  const aligned = entryExpired || entryAligned({
    playing: party.playing,
    ended: Boolean(party.ended),
    expected: expectedPosition(party, serverNow(), duration || undefined),
    timePos: status?.time_pos ?? null,
    buffering: status?.buffering ?? true,
  });
  const readyToReveal = videoOpen && aligned && (party.playing || (subtitleReady && !waitingForPeers));
  // Uma vez por vídeo, já com o filme na tela.
  const warnedSubtitleRef = useRef<string | null>(null);
  useEffect(() => {
    if (!revealed || !hideTranslated || translation.swapping || warnedSubtitleRef.current === src) return;
    warnedSubtitleRef.current = src;
    setSubtitleNotice('Ainda não deu para confirmar a legenda. Ela entra sozinha quando acertar os tempos.');
  }, [revealed, hideTranslated, translation.swapping, src]);
  useEffect(() => {
    if (!revealed && readyToReveal) setRevealedSrc(src);
  }, [revealed, readyToReveal, src]);
  useEffect(() => {
    if (starting || error) return;
    void invoke('native_mpv_set_sub_style', mpvSubtitleStyle(subtitleStyle)).catch((reason) => logMpvFailure('aparência da legenda', reason));
  }, [subtitleStyle, starting, error, src]);

  // Com o painel aberto, a legenda do mpv quebra antes de entrar embaixo dele.
  const panelOpen = Boolean(ui?.panel);
  useEffect(() => {
    if (starting || error) return undefined;
    const apply = () => {
      const margin = subtitleMarginFor(panelOpen ? PARTY_PANEL_WIDTH : 0, wrapperRef.current?.clientHeight ?? 0);
      void invoke('native_mpv_set_sub_margin', { margin }).catch((reason) => logMpvFailure('margem da legenda', reason));
    };
    apply();
    window.addEventListener('resize', apply);
    return () => window.removeEventListener('resize', apply);
  }, [panelOpen, starting, error, src]);
  const barRef = useRef<HTMLDivElement>(null);
  useSubtitleAboveControls(barRef, wrapperRef, !error && revealed && chrome.visible, `${src}|${reopenTurn}|${starting}`);
  const loadingPart = status?.buffering === true && !party.ended;
  const loadingDetail = runtimeProgress
    ? `Baixando o player de vídeo (só na primeira vez)…${runtimeProgress.total ? ` ${Math.min(100, Math.round((runtimeProgress.received / runtimeProgress.total) * 100))}%` : ''}`
    : preparingYouTube
      ? 'Preparando o player do YouTube (só na primeira vez)…'
      : status?.buffering ? 'Recebendo o vídeo…' : videoOpen && !subtitleReady ? 'Acertando a legenda…' : waitingLabel ?? 'Abrindo vídeo…';
  togglePlayRef.current = togglePlay;
  return (
    <div ref={wrapperRef} {...chrome.area} data-native-mpv-viewport className={`${partyPlayerClass(ui)} relative h-full w-full overflow-hidden ${videoOpen ? 'bg-transparent' : 'bg-black'} ${chrome.visible ? '' : 'cursor-none'}`}>
      <SessionPlayerHeader
        title={partyEventTitle(party)}
        onBack={onLeave}
        canEnd={canEnd}
        actions={topActions}
        visible={chrome.visible || !revealed || Boolean(error) || party.ended === true}
        hold={chrome.bar}
        queueButton={!revealed || Boolean(error)}
      />
      {!revealed && !error && (
        <PartyOpeningScene party={party} serverNow={serverNow} cinema={cinema} detail={loadingDetail} urgent={preparingYouTube}>
          {videoOpen && <PartyWaitingPeople className="mt-8" />}
        </PartyOpeningScene>
      )}
      {!revealed && !error && !videoOpen && !runtimeProgress && onOpenSources && (
        <SlowOpening key={src} afterMs={25_000} onOpenSources={onOpenSources} />
      )}
      {error && (
        <PartyOpenProblem
          title={party.source.title}
          background={cinema?.background}
          logo={cinema?.logo}
          message={error}
          onRetry={() => reopenPlayer(reopenCount + 1)}
          onOpenSources={onOpenSources}
          onFallback={onFallback}
        />
      )}
      {!error && revealed && !party.playing && !party.ended && (
        <div className="party-center pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-8 bg-black/60 px-8 text-center">
          {/* Pausa: só o logo do filme (sem título e sinopse); sem logo, só o título. */}
          {cinema?.logo
            ? <img src={cinema.logo} alt={party.source.title} referrerPolicy="no-referrer" className="max-h-40 max-w-md object-contain" />
            : <p className="max-w-xl text-hero font-bold text-white">{ui?.heading.main ?? party.source.title}</p>}
          <PartyWaitingPeople />
          {loadingPart && <PartyBuffering src={src} />}
        </div>
      )}
      {!error && revealed && party.playing && (loadingPart || rejoinS !== null) && (
        <div className="party-center pointer-events-none absolute inset-0 z-10 flex items-center justify-center px-8">
          <PartyBuffering src={src} title={rejoinS !== null ? `Juntando vídeo. Você volta com a sala em ${rejoinS} s` : undefined} />
        </div>
      )}
      {!error && revealed && party.ended && (
        <PartyPlaybackEnded canReplay={canStart && !waitingForPeers} canNext={Boolean(onNext)} onReplay={togglePlay} onNext={onNext} />
      )}
      {audioOpen && !error && revealed && (
        <PartyPlayerSheet kind="audio" onClose={() => setAudioOpen(false)}>
            <PartyAudioMenu tracks={audioMenu.tracks} selectedIndex={audioMenu.selected} onSelect={(index) => chooseAudio(index)} onClose={() => setAudioOpen(false)} stableVolume={youtubeId ? { on: stableVolume.on, onToggle: stableVolume.toggle } : undefined} />
        </PartyPlayerSheet>
      )}
      {(heavyNotice || subtitleNotice) && !error && revealed && (
        <div role="status" className="absolute left-1/2 top-28 z-30 -translate-x-1/2 rounded-xl border border-primary/30 bg-surface/95 px-3 py-2 text-label text-on-surface shadow-modal">
          {heavyNotice ?? subtitleNotice}
        </div>
      )}
      {subtitlesOpen && !error && revealed && (
        <PartyPlayerSheet kind="subtitles" onClose={() => setSubtitlesOpen(false)}>
              <PartySubtitleMenu tracks={subtitleMenu.options} selectedIndex={subtitleMenu.selected} onSelect={chooseSubtitle} onClose={() => setSubtitlesOpen(false)} offset={subtitleOffset} onOffsetChange={(next) => adjustSubtitleManually(() => next)} scale={subtitleScale} onReset={() => { adjustSubtitleManually(() => 0); setSubtitleScale(1); }} look={{ style: subtitleStyle, onChange: (next) => { saveSubtitleStyle(next); setSubtitleStyle(next); } }} autoSync={{ on: autoSyncPref && !autoSyncPaused, state: autoSync.state, heardSeconds: autoSync.heardSeconds, playing: autoSync.playing, available: Boolean(looseSubtitle), note: !chosenDownload ? undefined : !activeDownload ? 'Conferindo os horários…' : activeDownload.aligned ? 'Acertada pelos horários do vídeo' : activeDownload.cues.length === 0 ? 'Não deu para ler os horários desta' : undefined, onToggle: (on) => { saveSubtitleAutoSyncPref(on); setAutoSyncPref(on); setAutoSyncPaused(false); } }} />
        </PartyPlayerSheet>
      )}
      {!error && revealed && (
        <div ref={barRef} {...chrome.bar} className={`party-ctl player-chrome player-scrim absolute inset-x-0 bottom-0 z-30 transition-opacity duration-medium ${chrome.visible ? 'is-open opacity-100' : 'pointer-events-none opacity-0'}`}>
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
              // Trecho já carregado à frente; sem o valor do mpv, fica vazio.
              buffered: duration > 0 && typeof status?.cache_end === 'number' ? Math.min(1, Math.max(0, status.cache_end / duration)) : 0,
              disabled: !duration || !canSteer,
              label: 'Posição do vídeo',
              onPreview: setSeeking,
              onCommit: commitSeek,
              ...(youtubeId ? { onHover: seekPreview.onHover, onHoverEnd: seekPreview.onHoverEnd, hover: seekPreview.hover } : {}),
            }}
            volume={{
              muted: muted || forceMuted,
              value: volume,
              gainMax: STREAM_VIEWER_GAIN_MAX,
              label: 'Volume local',
              // Com o áudio da sala mutado, mexer aqui não traz o som: avisa em vez de fingir que mudou.
              disabled: forceMuted,
              ...(forceMuted ? { muteLabel: 'O som da sala está desligado', unmuteLabel: 'O som da sala está desligado' } : {}),
              onToggleMute: () => { if (!forceMuted) setMuted((value) => !value); },
              onChange: (value) => { const next = clampStreamGain(value); setVolume(next); saveNativeVolume(next); setMuted(false); },
            }}
            afterPlay={onNext && <PlayerButton icon="skip_next" label="Próximo da fila" variant="ghost" onClick={onNext} />}
          trailing={<PartyQueueButton />}
          fullscreen={{
              active: fullscreen,
              onToggle: toggleFullscreen,
            }}
            extras={(
              <PartyBarExtras
                menu={menu}
                setMenu={setMenu}
                speed={canSteer ? { rate: party.playbackRate ?? 1, onPick: (rate) => onControl(partyRef.current.playing, current, rate) } : undefined}
                subtitles={{ on: subtitleMenu.selected >= 0, available: subtitleMenu.options.length > 0 }}
                onOpenEpisodes={onOpenEpisodes}
                onOpenSources={onOpenSources}
                quality={qualityMenu ? { options: qualityMenu.options, current: qualityMenu.current, hd: qualityMenu.hd, onPick: pickQuality } : undefined}
                fit={{ mode: fitMode, onCycle: () => setFitIndex((index) => nextVideoFitIndex(index)) }}
              />
            )}
          />
        </div>
      )}
      {ui?.overlay}
    </div>
  );
}
