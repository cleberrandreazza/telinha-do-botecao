import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { browserFullscreenMode, toggleFullscreen as toggleFullscreenFor } from '../lib/fullscreen';
import { expectedPosition, formatClock, SEEK_THRESHOLD_S } from '../lib/party/partyClock';
import { decidePlaybackEnd, endedReportSeq } from '../lib/party/playbackEnd';
import { loadVimeoStoryboard, vimeoFrameAt, type VimeoThumbPreview } from '../lib/party/vimeoStoryboard';
import type { StoryboardCrop } from '../lib/party/youtubeStoryboard';
import { displayedPlaybackTime } from '../lib/party/pendingSeek';
import { usePendingSeek } from '../lib/party/usePendingSeek';
import type { PartyState } from '../lib/party/partyTypes';
import { mergeVimeoQualities, vimeoEmbedUrl, vimeoErrorIsFatal, vimeoPlayingQuality, vimeoQualityIsHd, vimeoQualityLabel, vimeoQualityMenu, type VimeoQualityLevel } from '../lib/party/vimeo';
import { outputMasterGain } from '../lib/streamVolumeGraph';
import { VOICE_SETTINGS_EVENT } from '../lib/voiceSettings';
import { usePartyToggleGate } from '../lib/party/partySteer';
import { EMBED_QUIET_MS, EMBED_RESYNC_REST_MS, embedEntryStep, startPartyEntry } from '../lib/party/partyEntry';
import { partyLog } from '../lib/party/partyLog';
import { PartyEnteringLabel } from './PartyEnteringLabel';
import { partyReadyWaitLabel } from '../lib/party/partyReady';
import { useEmbedFit } from '../hooks/useEmbedFit';
import VimeoSeekFrame from './VimeoSeekFrame';
import PartyAudioMenu from './PartyAudioMenu';
import PartySubtitleMenu from './PartySubtitleMenu';
import { PartyBarExtras, PartyEmbedCover, PartyPlayerSheet, PartyPlayerSpinner, usePartyPlayerKeys, type PartyMenu } from './PartyPlayerMenus';
import { partyEventTitle } from '../lib/party/partyPoster';
import { SessionPlayerHeader } from './PartySessionExit';
import { PartyQueueButton, partyPlayerClass, usePartySessionUi } from './PartySessionUi';
import Icon from './ui/Icon';
import { PlayerButton } from './StreamControls';
import { PlayerControlsBar } from './ui/PlayerControlsBar';
import { PlayerErrorState } from './ui/PlayerErrorState';
import PartyEmbedFrame from './PartyEmbedFrame';
import PartyPlayToggle from './PartyPlayToggle';
import PartyPlaybackEnded, { usePlaybackFinished } from './PartyPlaybackEnded';
import { usePlayerChrome } from '../hooks/usePlayerChrome';

export interface VimeoPlayerApi {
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
  getTextTracks?(): Promise<VimeoTrack[]>;
  enableTextTrack?(language: string, kind?: string): Promise<unknown>;
  disableTextTrack?(): Promise<void>;
  getAudioTracks?(): Promise<VimeoTrack[]>;
  selectAudioTrack?(language: string, kind?: string): Promise<unknown>;
  getVideoWidth?(): Promise<number>;
  getVideoHeight?(): Promise<number>;
  on(event: string, callback: (data: VimeoEventData) => void): void;
  destroy(): Promise<void>;
  ready(): Promise<void>;
}

interface VimeoTrack {
  label: string;
  language: string;
  kind: string;
  mode?: string;
  enabled?: boolean;
}

interface VimeoEventData {
  seconds?: number;
  duration?: number;
  name?: string;
  message?: string;
  /** Comando recusado, quando o erro não é do vídeo. */
  method?: string;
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
/** Consulta de qualidade sem resposta: depois disto, tenta outra. */
const QUALITY_PULL_LIMIT_MS = 10_000;
const QUALITY_KEY = 'botecao-party-vimeo-quality';
const CAPTION_KEY = 'botecao-party-vimeo-caption';

function readStoredNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const stored = localStorage.getItem(key);
    // Nada salvo não é zero: quem abre pela primeira vez ficava sem som.
    if (stored === null) return fallback;
    const raw = Number(stored);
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

/** Play sem prender a sincronia: o Vimeo pode nunca responder, e nada mais rodava. */
function playVimeo(player: VimeoPlayerApi): Promise<unknown> {
  return Promise.race([player.play(), new Promise((resolve) => window.setTimeout(resolve, 2_000))]);
}

/**
 * Pula sem prender a sincronia: antes do primeiro play o Vimeo pode nunca responder ao pulo,
 * e quem entrava no meio do vídeo ficava parado em 0:00.
 */
function seekVimeo(player: VimeoPlayerApi, seconds: number): Promise<unknown> {
  return Promise.race([
    player.setCurrentTime(seconds).catch(() => undefined),
    new Promise((resolve) => window.setTimeout(resolve, 2_000)),
  ]);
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

async function openSeekFrame(iframe: HTMLIFrameElement): Promise<VimeoPlayerApi> {
  const api = await loadVimeoApi();
  const player = new api.Player(iframe);
  await player.ready();
  return player;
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
  canEnd?: boolean;
  canSteer?: boolean;
  /** Quem pode tirar a sessão da pausa. Quem só assiste pausa, mas não inicia. */
  canStart?: boolean;
  topActions?: ReactNode;
  /** Room escondida pelo PET: sem atalhos de teclado próprios. */
  hidden?: boolean;
  /** Passa para o próximo da fila. Só existe quando há item e a pessoa pode conduzir a fila. */
  onNext?: () => void;
}

/** Este navegador tem tela cheia para o player (div no desktop; no iPhone, sem <video> próprio, o botão some). */
const canFullscreen = browserFullscreenMode(false) !== 'none';

/** Player do Vimeo. Cada cliente carrega o vídeo direto; a sala só sincroniza play, pausa e seek. */
export default function PartyVimeoPlayer({
  party,
  serverNow,
  forceMuted = false,
  onControl,
  onReadyChange,
  onQueueEnded,
  onLeave,
  canEnd = false,
  canSteer = true,
  canStart = true,
  topActions,
  hidden = false,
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
  // Miniatura ao passar o mouse na linha do tempo, como no player do YouTube.
  const [thumbs, setThumbs] = useState<VimeoThumbPreview | null>(null);
  const [thumbsBroken, setThumbsBroken] = useState(false);
  /** O servidor não conseguiu a sprite: a miniatura sai de um segundo player. */
  const [noSprite, setNoSprite] = useState(false);
  const [frameOpened, setFrameOpened] = useState(false);
  const [seekHover, setSeekHover] = useState<{ time: number; left: number; crop: StoryboardCrop | null } | null>(null);
  const [current, setCurrent] = useState(0);
  const [scrubbing, setScrubbing] = useState(false);
  const [needsGesture, setNeedsGesture] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [menu, setMenu] = useState<PartyMenu | null>(null);
  const [showingVideo, setShowingVideo] = useState(false);
  /** Entrada na sala: o vídeo toca coberto e sem som até alinhar com o relógio dela. */
  const [entered, setEntered] = useState(false);
  const enteredRef = useRef(false);
  const entryRef = useRef(startPartyEntry(0));
  /** Até quando play, pausa e salto vindos do iframe são efeito da sincronia, não de alguém. */
  const quietUntilRef = useRef(0);
  /** Realinhamento depois da entrada: mesmos passos dela, com o vídeo à mostra. */
  const resyncRef = useRef(false);
  const resyncAfterRef = useRef(0);
  const [buffering, setBuffering] = useState(false);
  const [loaded, setLoaded] = useState(0);
  const [quality, setQuality] = useState(() => readStoredText(QUALITY_KEY) || 'auto');
  const [qualities, setQualities] = useState<VimeoQualityLevel[]>([]);
  const [playbackQuality, setPlaybackQuality] = useState('');
  /** O Vimeo só libera a troca de qualidade conforme o plano de quem publicou o vídeo. */
  const [qualityLocked, setQualityLocked] = useState(false);
  const [captions, setCaptions] = useState<VimeoTrack[]>([]);
  const [caption, setCaption] = useState(-1);
  const [audios, setAudios] = useState<VimeoTrack[]>([]);
  const [aspect, setAspect] = useState(16 / 9);
  const { mode: fitMode, cycle: cycleFit, apply: applyFit } = useEmbedFit(mountRef, aspect, caption >= 0);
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
  forceMutedRef.current = forceMuted || !entered;
  canStartRef.current = canStart;

  const applyAudio = useCallback((player: VimeoPlayerApi) => {
    const level = audioLevel(volumeRef.current, outputMasterGain(), mutedRef.current || forceMutedRef.current);
    void player.setVolume(level.fraction).catch(() => undefined);
    void player.setMuted(level.mute).catch(() => undefined);
  }, []);

  /** Legendas, áudios e proporção do vídeo. Cada um pode faltar: o player segue sem ele. */
  const pullTracks = async (player: VimeoPlayerApi) => {
    const [texts, sounds, width, height] = await Promise.all([
      player.getTextTracks?.().catch(() => []) ?? [],
      player.getAudioTracks?.().catch(() => []) ?? [],
      player.getVideoWidth?.().catch(() => 0) ?? 0,
      player.getVideoHeight?.().catch(() => 0) ?? 0,
    ]);
    if (playerRef.current !== player) return;
    if (width > 0 && height > 0) setAspect(width / height);
    if (Array.isArray(sounds)) setAudios(sounds);
    const list = (Array.isArray(texts) ? texts : []).filter((track) => track.kind === 'subtitles' || track.kind === 'captions');
    setCaptions(list);
    const wanted = readStoredText(CAPTION_KEY);
    const index = wanted ? list.findIndex((track) => track.language === wanted) : -1;
    const track = list[index];
    if (track) await player.enableTextTrack?.(track.language, track.kind).catch(() => undefined);
    setCaption(track ? index : list.findIndex((item) => item.mode === 'showing'));
  };

  /** Níveis já vistos: depois do play o Vimeo às vezes só devolve "auto". */
  const knownQualitiesRef = useRef<VimeoQualityLevel[]>([]);
  /** Quando saiu a consulta em andamento (0: nenhuma). Sem resposta, outra só depois de um tempo. */
  const pullingSinceRef = useRef(0);
  const pullQualities = useCallback(async (player: VimeoPlayerApi) => {
    if (!player.getQualities || Date.now() - pullingSinceRef.current < QUALITY_PULL_LIMIT_MS) return;
    const since = Date.now();
    pullingSinceRef.current = since;
    try { await readQualities(player); } finally {
      if (pullingSinceRef.current === since) pullingSinceRef.current = 0;
    }
  }, []);
  const readQualities = async (player: VimeoPlayerApi) => {
    if (!player.getQualities) return;
    const list = await player.getQualities().catch(() => null);
    if (playerRef.current !== player || !Array.isArray(list)) return;
    const levels = list.filter((item) => item && typeof item.id === 'string');
    const known = mergeVimeoQualities(knownQualitiesRef.current, levels);
    knownQualitiesRef.current = known;
    setQualities(known);
    if (player.getQuality) {
      const reported = qualityId(await player.getQuality().catch(() => ''));
      if (playerRef.current === player && reported && reported.toLowerCase() !== 'unknown') {
        setPlaybackQuality(reported);
      }
    }
    if (playerRef.current !== player || !player.setQuality || !known.length) return;
    const wanted = (qualityRef.current || 'auto').toLowerCase();
    // O primeiro pedido sai mesmo em automático: é ele que diz se o vídeo aceita trocar.
    // Pela lista já vista: a curta de depois do play não desfaz a escolha da pessoa.
    const target = known.find((item) => item.id.toLowerCase() === wanted)?.id ?? 'auto';
    if (appliedQualityRef.current === target) return;
    appliedQualityRef.current = target;
    const accepted = await player.setQuality(target).then(() => true, () => false);
    if (playerRef.current === player) setQualityLocked(!accepted);
  };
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

  /** Salto da sincronia: o que o iframe emitir em seguida não vira comando da sala. */
  const syncSeek = useCallback(async (player: VimeoPlayerApi, to: number) => {
    quietUntilRef.current = Date.now() + EMBED_QUIET_MS;
    await seekVimeo(player, to);
    quietUntilRef.current = Date.now() + EMBED_QUIET_MS;
    lastObservedRef.current = to;
  }, []);
  const isQuiet = () => !enteredRef.current || Date.now() < quietUntilRef.current;

  const startResync = useCallback(() => {
    if (resyncRef.current || Date.now() < resyncAfterRef.current) return;
    resyncRef.current = true;
    entryRef.current = startPartyEntry(Date.now(), entryRef.current.lead);
    quietUntilRef.current = Date.now() + EMBED_QUIET_MS;
  }, []);

  /** Velocidade da sala já pedida ao player: um comando que chega no meio de outro não se perde. */
  const appliedRateRef = useRef<number | null>(null);
  const applyRate = useCallback(async (player: VimeoPlayerApi) => {
    const target = partyRef.current.playbackRate ?? 1;
    appliedRateRef.current = target;
    try {
      const rate = await player.getPlaybackRate();
      if (Math.abs(rate - target) > 0.01) await player.setPlaybackRate(target);
    } catch {
      // O Vimeo recusa velocidades fora de 0,5x–2x.
    }
  }, []);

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
    // Fim visto aqui antes do eco de um comando: segura no fim e reenvia quando a sala alcançar o seq.
    const endDecision = decidePlaybackEnd({
      playerEnded: playbackEnd.localRef.current,
      roomPlaying: room.playing,
      roomEnded: room.ended === true,
      roomSeq: room.seq,
      lastEndedSeq: endedSeqRef.current,
      roomPosition: expected,
      duration: length,
    });
    if (endDecision.reportSeq !== null) {
      endedSeqRef.current = endDecision.reportSeq;
      onQueueEnded(endDecision.reportSeq, length || currentTime || 0);
    }
    if (endDecision.holdPlayer || (!room.playing && (room.ended || playbackEnd.localRef.current))) {
      if (!paused) await player.pause().catch(() => undefined);
      return;
    }
    // Quem entra no meio: o primeiro play vem antes do pulo, senão o Vimeo não carrega.
    if (room.playing && paused && !hasPlayedOnceRef.current) {
      try {
        await playVimeo(player);
        hasPlayedOnceRef.current = true;
        setNeedsGesture(false);
      } catch {
        setNeedsGesture(true);
        return;
      }
      // O salto para o ponto da sala é do laço da entrada, que mede o atraso.
      return;
    }
    const entering = !enteredRef.current;
    if (!entering && Math.abs(currentTime - expected) > SEEK_THRESHOLD_S && !seekLockRef.current.holdRoomSync(expected)) {
      if (room.playing) { resyncAfterRef.current = 0; startResync(); }
      else await syncSeek(player, expected);
    }
    await applyRate(player);
    if (playerRef.current !== player) return;
    if (room.playing && paused && !entryRef.current.holding) {
      try {
        await playVimeo(player);
        setNeedsGesture(false);
      } catch {
        setNeedsGesture(true);
      }
    } else if (!room.playing && !paused) {
      await player.pause().catch(() => undefined);
    }
  }, [applyRate, onQueueEnded, playbackEnd.localRef, playbackEnd.replayingRef, serverNow, startResync, syncSeek]);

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
        iframe.src = vimeoEmbedUrl(videoId, hash);
        mountRef.current.replaceChildren(iframe);
        applyFit();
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
          if (isQuiet()) {
            if (!partyRef.current.playing && !playbackEnd.replayingRef.current) void playerRef.current?.pause().catch(() => undefined);
            return;
          }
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
          if (partyRef.current.playing && isQuiet()) {
            if (!entryRef.current.holding) void playerRef.current?.play().catch(() => undefined);
            return;
          }
          setShowingVideo(false);
          if (partyRef.current.playing && hasPlayedOnceRef.current) onControl(false, position);
        });
        player.on('ended', (data) => {
          if (cancelled) return;
          playbackEnd.mark();
          setShowingVideo(false);
          const currentParty = partyRef.current;
          const position = typeof data.duration === 'number' ? data.duration : (typeof data.seconds === 'number' ? data.seconds : 0);
          const reportSeq = endedReportSeq({
            roomSeq: currentParty.seq,
            roomEnded: currentParty.ended === true,
            lastEndedSeq: endedSeqRef.current,
          });
          if (reportSeq === null) return;
          endedSeqRef.current = reportSeq;
          onQueueEnded(reportSeq, position);
        });
        player.on('seeked', (data) => {
          if (cancelled) return;
          const position = typeof data.seconds === 'number' ? data.seconds : 0;
          const length = typeof data.duration === 'number' ? data.duration : 0;
          const expected = expectedPosition(partyRef.current, serverNowRef.current(), length);
          if (seekLockRef.current.observe(position, expected, true)) setCurrent(position);
        });
        player.on('error', (data) => {
          if (!cancelled && vimeoErrorIsFatal(data)) setError(vimeoError(data));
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
        entryRef.current = startPartyEntry(Date.now());
        applyAudio(player);
        void pullTracks(player);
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

  // Comando da sala durante a entrada muda o alvo: as tentativas recomeçam (o prazo não).
  useEffect(() => {
    entryRef.current = { ...entryRef.current, seeks: Math.min(entryRef.current.seeks, 1) };
  }, [party.seq]);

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
          // Fora da espera: o Vimeo pode não responder, e isto não pode parar a sincronia.
          void player.getBuffered?.().then((ranges) => {
            if (playerRef.current !== player) return;
            const fraction = nextDuration > 0 ? Math.min(1, bufferedEndOf(ranges) / nextDuration) : 0;
            if (Number.isFinite(fraction)) setLoaded((prev) => (Math.abs(prev - fraction) < 0.01 ? prev : fraction));
          }).catch(() => undefined);
          void pullQualitiesRef.current(player);
          if (hasPlayedOnceRef.current && appliedRateRef.current !== (room.playbackRate ?? 1)) void applyRate(player);
          if (seekLockRef.current.holdRoomSync(expected)) {
            if (room.playing && paused) {
              try {
                await playVimeo(player);
              } catch {
                setNeedsGesture(true);
              }
            } else if (!room.playing && !paused && !playbackEnd.replayingRef.current) {
              await player.pause().catch(() => undefined);
            }
            return;
          }
          if (!enteredRef.current || resyncRef.current) {
            if (resyncRef.current) quietUntilRef.current = Date.now() + EMBED_QUIET_MS;
            // Esperando o toque da pessoa: o prazo da entrada só conta depois dele.
            if (needsGesture) {
              entryRef.current = startPartyEntry(Date.now());
              return;
            }
            const { state, step } = embedEntryStep(entryRef.current, {
              now: Date.now(),
              roomPlaying: room.playing,
              // "Tocando" sem o tempo andar é carregamento: medir aí erra a folga do salto.
              advancing: !paused && (!room.playing || (previous !== null && nextCurrent - previous > 0.1)),
              expected: expectedPosition(room, serverNow(), nextDuration),
              currentTime: nextCurrent,
            });
            entryRef.current = state;
            if (step.action === 'enter') {
              resyncAfterRef.current = step.aligned || state.seeks === 0 ? 0 : Date.now() + EMBED_RESYNC_REST_MS;
              resyncRef.current = false;
              enteredRef.current = true;
              quietUntilRef.current = Date.now() + EMBED_QUIET_MS;
              partyLog('entrada na sala', { alinhado: step.aligned, saltos: state.seeks, ms: Date.now() - state.startedAt });
              setEntered(true);
              return;
            }
            if (step.action === 'seek') await syncSeek(player, step.to);
            else if (step.action === 'hold' || (!room.playing && !paused)) await player.pause().catch(() => undefined);
            else if (room.playing && paused && !state.holding) {
              try {
                await playVimeo(player);
              } catch {
                setNeedsGesture(true);
              }
            }
            return;
          }
          if (room.playing && !paused) {
            if (isQuiet()) return;
            const expected = expectedPosition(room, serverNow(), nextDuration);
            const drift = Math.abs(nextCurrent - expected);
            if (previous !== null && Math.abs(nextCurrent - previous) >= 1.5 && drift > SEEK_THRESHOLD_S) {
              onControl(true, nextCurrent);
              return;
            }
            if (drift > SEEK_THRESHOLD_S) startResync();
          } else if (room.playing && paused && !playbackEnd.localRef.current) {
            try {
              await playVimeo(player);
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
    }, entered ? 500 : 250);
    return () => window.clearInterval(timer);
  }, [applyRate, entered, needsGesture, onControl, ready, serverNow, startResync, syncSeek]);

  useEffect(() => {
    const onVoiceSettings = () => setOutputGain(outputMasterGain());
    window.addEventListener(VOICE_SETTINGS_EVENT, onVoiceSettings);
    return () => window.removeEventListener(VOICE_SETTINGS_EVENT, onVoiceSettings);
  }, []);

  useEffect(() => {
    const player = playerRef.current;
    if (!player || !ready) return;
    const level = audioLevel(volume, outputGain, muted || forceMuted || !entered);
    void player.setVolume(level.fraction).catch(() => undefined);
    void player.setMuted(level.mute).catch(() => undefined);
  }, [entered, forceMuted, muted, outputGain, ready, volume]);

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
    quietUntilRef.current = 0;
    void player.getCurrentTime().then((position) => {
      if (next) void player.play().catch(() => setNeedsGesture(true));
      else void player.pause().catch(() => undefined);
      onControl(next, position || 0);
    }).catch(() => undefined);
  };

  usePartyPlayerKeys({ hidden, onToggle: togglePlay, menu, setMenu });

  const chooseCaption = (index: number) => {
    const player = playerRef.current;
    const track = captions[index];
    const change = track ? player?.enableTextTrack?.(track.language, track.kind) : player?.disableTextTrack?.();
    void change?.then(() => {
      setCaption(track ? index : -1);
      writeStored(CAPTION_KEY, track?.language ?? '');
    }).catch(() => undefined);
  };
  const chooseAudio = (index: number) => {
    const track = audios[index];
    if (!track) return;
    void playerRef.current?.selectAudioTrack?.(track.language, track.kind).then(() => {
      setAudios((list) => list.map((item, position) => ({ ...item, enabled: position === index })));
    }).catch(() => undefined);
  };
  const chooseQuality = (id: string) => {
    setQuality(id);
    qualityRef.current = id;
    appliedQualityRef.current = id;
    writeStored(QUALITY_KEY, id);
    void playerRef.current?.setQuality?.(id).catch(() => setQualityLocked(true));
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
  const thumbVideoId = party.source.kind === 'vimeo' ? party.source.videoId : '';
  const thumbHash = party.source.kind === 'vimeo' ? party.source.hash ?? '' : '';
  useEffect(() => {
    setThumbs(null);
    setThumbsBroken(false);
    setNoSprite(false);
    setFrameOpened(false);
    if (!thumbVideoId) return;
    let cancelled = false;
    void loadVimeoStoryboard(thumbVideoId, thumbHash).then((preview) => {
      if (cancelled) return;
      if (!preview) {
        setNoSprite(true);
        return;
      }
      setThumbs(preview);
      // A URL da sprite é assinada: se a imagem não abrir, vale o segundo player.
      const image = new Image();
      image.onerror = () => { if (!cancelled) setThumbsBroken(true); };
      image.src = preview.url;
    });
    return () => {
      cancelled = true;
    };
  }, [thumbVideoId, thumbHash]);
  const onSeekHover = (event: MouseEvent<HTMLDivElement>) => {
    if (duration <= 0) {
      setSeekHover(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const time = ratio * duration;
    const crop = thumbs && !thumbsBroken ? vimeoFrameAt(thumbs, time, duration) : null;
    const viaFrame = noSprite || thumbsBroken;
    if (viaFrame) setFrameOpened(true);
    const half = (crop?.width ?? (viaFrame ? 168 : 56)) / 2;
    const left = Math.min(rect.width - half, Math.max(half, event.clientX - rect.left));
    setSeekHover({ time, left, crop });
  };
  const playbackRate = party.playbackRate ?? 1;
  /** Este vídeo ainda não chegou no ponto da sala. */
  const entering = !entered && !error && !needsGesture;
  const cover = !showingVideo;
  const loading = !error && !needsGesture && !playbackEnd.showing && (!ready || buffering || entering || (party.playing && !showingVideo));
  // Mesma regra dos outros players e das lives (usePlayerChrome): some com o mouse parado.
  const ui = usePartySessionUi();
  const chrome = usePlayerChrome(Boolean(menu) || scrubbing || isSeeking || Boolean(ui?.pinned));
  const showChrome = chrome.visible;
  const qualityLevels = vimeoQualityMenu(qualities);
  const playingQuality = vimeoPlayingQuality(qualities, playbackQuality);
  const chosenQuality = qualityLevels.some((level) => level.id === quality) ? quality : 'auto';
  const playbackLocked = party.playing ? !canSteer : (!canStart || waitingForPeers);
  const effectiveMuted = muted || forceMuted;

  return (
    <div ref={wrapRef} className={`${partyPlayerClass(ui)} relative flex h-full w-full flex-col bg-black`}>
      <SessionPlayerHeader
        title={partyEventTitle(party)}
        onBack={onLeave}
        canEnd={canEnd}
        actions={topActions}
        visible={showChrome || Boolean(error) || playbackEnd.showing}
        hold={chrome.bar}
      />
      <div
        className={`relative min-h-0 flex-1 ${showChrome ? '' : 'cursor-none'}`}
        {...chrome.area}
      >
        <PartyEmbedFrame mountRef={mountRef} lifted={caption >= 0 && showChrome} />
        {playbackEnd.showing && (
          <PartyPlaybackEnded
            canReplay={canStart && !waitingForPeers}
            canNext={Boolean(onNext)}
            onReplay={togglePlay}
            onNext={onNext}
          />
        )}
        {!cover && !entering && !error && !playbackEnd.showing && (canSteer || (!party.playing && canStart)) && (
          <button
            type="button"
            aria-label="Pausar para todos"
            onClick={togglePlay}
            className="absolute inset-0 z-10 cursor-pointer"
          />
        )}
        {entering && (
          <div data-party-entering className="party-center pointer-events-none absolute inset-0 z-10 bg-black">
            <PartyEmbedCover party={party}>
              <PartyEnteringLabel party={party} serverNow={serverNow} className="relative" />
            </PartyEmbedCover>
          </div>
        )}
        {cover && !loading && !error && !playbackEnd.showing && (
          <button
            type="button"
            aria-label={waitingLabel ?? (playbackLocked ? 'Só o anfitrião ou um administrador controla o play/pause' : party.playing ? 'Pausar para todos' : 'Tocar para todos')}
            onClick={togglePlay}
            disabled={playbackLocked}
            className="absolute inset-0 z-10 flex cursor-pointer items-center justify-center bg-black disabled:cursor-default"
          >
            <PartyEmbedCover party={party} />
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
        {loading && <PartyPlayerSpinner raised={showChrome} />}
        {error && (
          <>
            <div className="absolute inset-0 z-10 bg-black" />
            <PlayerErrorState message={error} />
          </>
        )}

        {menu === 'audio' && !error && (
          <PartyPlayerSheet kind="audio" onClose={() => setMenu(null)}>
            <PartyAudioMenu 
              tracks={audios.map((track) => ({ lang: track.language, name: track.label, codec: '', channels: 0, isDefault: false, enabledAt: null, defaultAt: null }))}
              selectedIndex={Math.max(0, audios.findIndex((track) => track.enabled))}
              onSelect={chooseAudio}
              onClose={() => setMenu(null)} />
          </PartyPlayerSheet>
        )}
        {menu === 'subtitles' && !error && (
          <PartyPlayerSheet kind="subtitles" onClose={() => setMenu(null)}>
            <PartySubtitleMenu
              tracks={captions.map((track) => ({ lang: track.language, label: track.label, url: '', siteLabel: track.label }))}
              selectedIndex={caption}
              onSelect={chooseCaption}
              onClose={() => setMenu(null)}
            />
          </PartyPlayerSheet>
        )}

        <div {...chrome.bar} className={`party-ctl player-chrome player-scrim isolate absolute inset-x-0 bottom-0 z-30 transition-opacity duration-medium ${showChrome ? 'is-open opacity-100' : 'pointer-events-none opacity-0'}`}>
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
            onHover: onSeekHover,
            onHoverEnd: () => setSeekHover(null),
            hover: seekHover || frameOpened ? (
              <div
                aria-hidden
                className={`pointer-events-none absolute bottom-full z-30 mb-2 flex -translate-x-1/2 flex-col items-center ${seekHover ? '' : 'invisible'}`}
                style={{ left: seekHover?.left ?? 0 }}
              >
                {frameOpened && (noSprite || thumbsBroken) && (
                  <VimeoSeekFrame
                    videoId={thumbVideoId}
                    hash={thumbHash || undefined}
                    aspect={aspect}
                    time={seekHover ? Math.floor(seekHover.time) : null}
                    open={openSeekFrame}
                  />
                )}
                {seekHover?.crop && (
                  <div
                    className="overflow-hidden rounded-md border border-white/20 bg-black shadow-modal"
                    style={{
                      width: seekHover.crop.width,
                      height: seekHover.crop.height,
                      backgroundImage: `url("${seekHover.crop.sheetUrl}")`,
                      backgroundPosition: seekHover.crop.backgroundPosition,
                      backgroundSize: seekHover.crop.backgroundSize,
                      backgroundRepeat: 'no-repeat',
                    }}
                  />
                )}
                <span className="mt-1 rounded bg-black/80 px-2 py-0.5 text-label tabular-nums text-white">{formatClock(seekHover?.time ?? 0)}</span>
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
          afterPlay={onNext && <PlayerButton icon="skip_next" label="Próximo da fila" variant="ghost" onClick={onNext} />}
          trailing={<PartyQueueButton />}
          fullscreen={canFullscreen ? {
            active: fullscreen,
            onToggle: () => toggleFullscreenFor(wrapRef.current, null),
          } : undefined}
          extras={(
            <PartyBarExtras
              menu={menu}
              setMenu={(next) => {
                setMenu(next);
                const target = playerRef.current;
                if (next === 'quality' && target) void pullQualitiesRef.current(target);
              }}
              speed={canSteer ? {
                rate: playbackRate,
                onPick: (rate) => void playerRef.current?.getCurrentTime().then((position) => onControl(partyRef.current.playing, position || current, rate)),
              } : undefined}
              subtitles={{ on: caption >= 0, available: captions.length > 0, label: captions[caption]?.label }}
              quality={qualityLevels.length > 0 ? {
                options: [
                  ...(qualityLocked ? [] : qualityLevels).map((level) => ({ id: level.id, label: vimeoQualityLabel(level.id, level.label), hd: vimeoQualityIsHd(level.id) })),
                  { id: 'auto', label: 'Automático' },
                ],
                current: qualityLocked ? 'auto' : chosenQuality,
                hd: vimeoQualityIsHd(playingQuality),
                onPick: qualityLocked ? () => undefined : chooseQuality,
                footer: qualityLocked ? (
                  <p className="w-56 px-3 pb-2 pt-1 text-caption text-on-surface-variant">Quem publicou este vídeo não liberou a troca de qualidade no Vimeo.</p>
                ) : undefined,
              } : undefined}
              fit={{ mode: fitMode, onCycle: cycleFit }}
            />
          )}
        />
        </div>
      </div>
      {ui?.overlay}
    </div>
  );
}
