import { useState, useRef, useCallback, useEffect, useMemo, type FormEvent } from 'react';
import { SignalingClient } from './lib/signaling';
import { viewerCanWatchStream } from './lib/streamAudience';
import { ensureIceServers } from './lib/icePolicy';
import { PartyController, kickWaitLabel } from './lib/party/partyController';
import { voiceSeatAfterSessionLeave } from './lib/party/partyLeave';
import { seedDefaultAddons } from './lib/party/plugins';
import { captureVideoPoster } from './lib/party/partyPoster';
import { readPartyLog } from './lib/party/partyLog';
import { EMPTY_PARTY_MEDIA, EMPTY_PARTY_SNAPSHOT, type PartySnapshot, type PartySource, type PartyStartOptions, type PartyState } from './lib/party/partyTypes';
import { isVimeoUrl, loadVimeoMeta, titleNeedsVimeoLookup, VIMEO_LINK_ERROR, vimeoPartySource } from './lib/party/vimeo';
import { isYouTubeUrl, loadYouTubeTitle, titleNeedsYouTubeLookup, youtubePartySource, youtubePosterUrl } from './lib/party/youtube';
import type { WatchPartyActions } from './components/WatchPartyStage';
import { WebRTCManager, RESOLUTION_MAP } from './lib/webrtc';
import type { RoomCommsSnapshot } from './lib/roomComms';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { emitTo, listen } from '@tauri-apps/api/event';
import { logSinal, readSinal, stampSinal } from './lib/sinalTrace';
import { getSignalingHttpOrigin, getSignalingUrl, isLinuxDesktop, isNativeStreamDesktop, isTauriDesktop } from './lib/utils';
import { currentDeviceCanRunDesktopApp } from './lib/devicePlatform';
import { startDesktopVisualPause } from './lib/desktopVisualPause';
import { useHeldVisualDispatch } from './lib/useHeldVisualUpdate';
import {
  detectScreenShareSupport,
  readScreenShareEnvironment,
  captureLimitNotice,
  isScreenShareCancellation,
} from './lib/screenShare';
import type {
  AppScreen,
  ChatMessage,
  ChatOutgoing,
  ClientMessage,
  GridMode,
  PeerInfo,
  PetPartyNavigation,
  StreamInfo,
  StreamPreviewSnapshot,
  ServerMessage,
  VoiceChannelInfo,
} from './lib/types';
import { mergeChatHistory, sanitizeChatText, isOwnMessage } from './lib/chat';
import { ChatFileCancelled } from './lib/chatFileBridge';
import { triggerBlobDownload } from './lib/chatFileProtocol';
import { saveChatFile } from './lib/chatFileSave';
import { installAudioUnlock, playSound, setSoundVolumes, setSoundsEnabled, voicePresenceSounds } from './lib/sounds';
import { loadPetSettings } from './lib/petSettings';
import { readStoredTheme } from './lib/theme';
import type { SectionId } from './lib/settingsIndex';
import { completeDiscordLogin, DISCORD_ACCOUNT_EVENT, DISCORD_ACCOUNT_ROOM, DISCORD_PROFILE_EVENT, fetchDiscordProfile, peekDiscordProfile, readDiscordSessionToken, startDiscordLogin } from './lib/discordAccount';
import { parseDiscordGuild, type DiscordGuild } from './lib/discordGuild';
import { discordFollowMessage, discordOffer, discordSyncBlocker, shouldFollowJoin, type DiscordSyncResult } from './lib/discordFollow';
import SettingsModal, { loadSettings, setDiscordFollowPreference, setHideDiscordActivity, type BotecaoSettings } from './components/SettingsModal';
import PetWindowTransition from './components/ui/PetWindowTransition';
import { gridModeForSharers, loadGridMode, saveGridMode } from './lib/grid';
import { startLocalStreamPreview } from './lib/streamPreview';
import {
  loadRoomSession,
  saveRoomSession,
  clearRoomSession,
  getClientId,
  type RoomSession,
} from './lib/session';
import Home from './components/Home';
import UpdateNotice from './components/UpdateNotice';
import DesktopUpdateNotice from './components/DesktopUpdateNotice';
import Icon from './components/ui/Icon';
import { useVersionCheck } from './hooks/useVersionCheck';
import { useDesktopUpdate } from './hooks/useDesktopUpdate';
import { useWindowBorderTheme } from './hooks/useWindowBorderTheme';
import { HoverTitlebar } from './components/ui/HoverTitlebar';
import Room from './components/Room';
import Reconnecting from './components/Reconnecting';
import StreamSettings from './components/StreamSettings';
import DesktopSourcePicker from './components/DesktopSourcePicker';
import { captureQualityFromSettings, nativeTargetHeight, pickSystemSource, streamConfigForShare, type NativeShareRequest } from './lib/nativeCapture';
import { clearNativePipelineError, noteNativePipelineError, readNativePipelineError } from './lib/nativePipeline';
import {
  BROWSER_SHARE_LABEL,
  clearNativeFallback,
  compatibleFallbackText,
  isCompatibleFallback,
  isNativeHostSignal,
  NATIVE_SHARE_LABEL,
  peerIdsToOffer,
  readNativeFallback,
  rememberNativeFallback,
  shareErrorText,
} from './lib/nativeSharePath';
import {
  archiveDiagnosticReport,
  createDiagnosticsZip,
  deleteArchivedDiagnosticReports,
  flushDiagnosticArchiveWrites,
  readArchivedDiagnosticReports,
  sanitize,
  trackDiagnosticArchiveTask,
  type NativeStreamReport,
} from './lib/diagnostics/export';
import type { StreamResolution } from './components/ResolutionControl';
import { isDiagnosticsRecording, onDiagnosticsRecordingChange } from './lib/diagnostics/recording';
import type { StreamFrameRate } from './components/StreamSettings';
import { describeSwitchError, type DisplaySource } from './lib/sourceSwitch';
import type { StreamConfig } from './lib/webrtc';
import { resolveIdentity } from './lib/discordProfile';
import { clientAvatarForSignaling, loadProfile, peerAvatarSrc, saveProfile } from './lib/profile';
import { buildPresence, discordAdminRestartVisible, discordHideSwitchVisible, pushDiscordPresence, readDiscordRpcStatus, type DiscordRpcStatus } from './lib/discordPresence';
import { codeFromPastedText, desktopRoomUrl, DISCORD_SESSION_KEY, normalizeRoomCode, readStoredDiscordSession, roomCodeFromLocation, roomTargetFromDesktopUrl, shareEndsOnRoomChange } from './lib/roomLink';
import { clampWebPreset, webShareNeedsDesktopPrompt, webViewerShouldSuggestDesktop } from './lib/desktopPrompt';
import { petExitIsCurrent, startsPetExit } from './lib/petWatchLifecycle';
import { petClosingOverlayCount, petContentState } from './lib/petWindowTransition';
import { initialPetRoomActivation, petRoomActivationCommand, reducePetRoomActivation, type PetRoomActivation, type PetRoomActivationEvent } from './lib/petRoomActivation';
import { capturePetRoomGeneration, petSadPayload, type PetRoomGenerationSource, type PetRoomGenerationTicket } from './lib/petRoomGeneration';
import { DesktopSharePrompt } from './components/DesktopAppPrompt';
import { AppTitlebar } from './components/ui/AppWindowControls';
import { describeCapture, readTrackSettings } from './lib/diagnostics/index';
import type { AudioPlaybackReport, DiagnosticsSnapshot, PlaybackSample, ShareMode } from './lib/diagnostics/index';
import {
  isMockDiscord,
  isMockMode,
  isMockSharing,
  createMockLocalStream,
  generateMockData,
  simulateMockChatEcho,
  primeMockBroadcasters,
} from './lib/mock';

/** Quantidade máxima de mensagens de chat mantidas em memória. */
const CHAT_HISTORY_MAX = 200;

/** Espera máxima pelo `room-joined` ao restaurar a sessão depois do F5. */
const RECONNECT_TIMEOUT_MS = 6000;
/** Queda no meio da sessão: tenta voltar para a sala a cada 3 s por cerca de 1 minuto. */
const SIGNAL_DROP_RETRY_MS = 3000;
const SIGNAL_DROP_RETRIES = 20;
/** Socket preso abrindo além disto é trocado: o navegador só desiste sozinho depois de minutos. */
const SIGNAL_CONNECT_STUCK_MS = 10_000;

/** Tempo que a mensagem otimista espera pelo eco do servidor antes de falhar. */
const CHAT_ECHO_TIMEOUT_MS = 6000;
type PetLockedAction = 'share' | 'party' | 'settings' | 'switch-capture' | 'live-preview' | 'live-diagnostics' | 'live-settings' | 'watch' | 'join-party' | 'show-participants' | 'join-room';
const PET_LOCKED_ACTION_KEY = 'telinha-pet-locked-action';
const ACTIVE_PET_VIEW_KEY = 'telinha-active-pet-view';
const PET_PARTY_ID_KEY = 'telinha-pet-locked-party-id';
const PET_WATCH_PEER_KEY = 'telinha-pet-locked-peer-id';
const PET_LOCKED_ACTIONS = new Set<PetLockedAction>([
  'share', 'party', 'settings', 'switch-capture', 'live-preview', 'live-diagnostics', 'live-settings', 'watch', 'join-party', 'show-participants', 'join-room',
]);

function readPersistedPetAction(): PetLockedAction | null {
  try {
    const action = window.sessionStorage.getItem(PET_LOCKED_ACTION_KEY)
      ?? window.sessionStorage.getItem(ACTIVE_PET_VIEW_KEY);
    return action && PET_LOCKED_ACTIONS.has(action as PetLockedAction) ? action as PetLockedAction : null;
  } catch {
    return null;
  }
}

/** Tolerância (ms) para casar o eco do servidor com a mensagem otimista. */
const CHAT_ECHO_TOLERANCE_MS = 15000;

/** A janela principal já está à vista: abrir uma tela não pode escondê-la nem mudar o tamanho dela. */
async function isMainOnScreen(): Promise<boolean> {
  try {
    const main = getCurrentWindow();
    const [visible, minimized] = await Promise.all([main.isVisible(), main.isMinimized()]);
    return visible && !minimized;
  } catch {
    return false;
  }
}

/** A janela foi aberta no tamanho compacto e ainda precisa crescer para a próxima tela. */
let mainIsCompact = false;

async function revealMainAfterPaint(compact: boolean, mode?: string) {
  if (!(await isMainOnScreen()) || (mainIsCompact && !compact)) {
    await invoke('set_main_window_mode', { compact, mode });
    if (mode !== 'join-room') mainIsCompact = compact;
  }
  await new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
  await invoke('show_main_window');
}

/** Revela a janela principal preservando integralmente sua geometria atual. */
async function revealMainWithoutResize() {
  await new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
  await invoke('show_main_window');
}

/** Mensagem do aviso global quando uma revelação da `main` falha. */
function describePetTransitionError(cause: unknown): string {
  if (typeof cause === 'string' && cause.trim()) return cause;
  if (cause instanceof Error && cause.message.trim()) return cause.message;
  return 'Não foi possível revelar a janela principal.';
}

function openPetParty(afterReveal?: () => void): Promise<void> {
  return revealMainAfterPaint(false)
    .then(() => afterReveal?.());
}

/** Toca entrou/saiu do canal, inclusive na própria entrada. Ausente não conta. */
function playVoiceChannelSound(
  previousChannelId: string | null | undefined,
  nextChannelId: string | null | undefined,
  channels: VoiceChannelInfo[],
): void {
  if (isTauriDesktop() && loadPetSettings().visible) return;
  const awayIds = new Set(channels.filter((channel) => channel.kind === 'away').map((channel) => channel.id));
  for (const kind of voicePresenceSounds(previousChannelId, nextChannelId, awayIds)) {
    playSound(kind);
  }
}

/**
 * Tempo mínimo em que o estado "Aplicando…" fica visível.
 * A troca de resolução real leva alguns ms (setParameters no encoder); o
 * piso evita que o rótulo pisque e desapareça antes de ser lido.
 */
const RESOLUTION_BUSY_MIN_MS = 350;

/**
 * Lê a resolução REAL da captura local.
 * O navegador nem sempre expõe a faixa capturada: sem largura/altura, o
 * valor é null (a UI mostra "n/d"). Nada é estimado nem copiado de outra
 * métrica — ver docs/diagnostics.md.
 */
function readMeasuredResolution(stream: MediaStream | null): string | null {
  if (!stream) return null;
  const track = stream.getVideoTracks()[0];
  if (!track) return null;
  let settings = null;
  try {
    settings = readTrackSettings(track.getSettings() as Record<string, unknown>);
  } catch {
    return null;
  }
  if (settings.width === null || settings.height === null) return null;
  return describeCapture(settings);
}

/**
 * Aviso de "a captura é menor que a resolução pedida" (M10).
 *
 * O aviso usa só o que foi medido na faixa enviada. Sem medição não há o
 * que afirmar (docs/diagnostics.md). Só a janela com altura abaixo do alvo
 * sai pelo canvas. A aba segue nativa; quando a faixa medida já alcança a
 * altura do alvo, o aviso fica vazio.
 */
function readCaptureLimitNotice(
  stream: MediaStream | null,
  resolution: StreamResolution,
): string | null {
  if (!stream) return null;
  const track = stream.getVideoTracks()[0];
  if (!track) return null;
  let settings = null;
  try {
    settings = readTrackSettings(track.getSettings() as Record<string, unknown>);
  } catch {
    return null;
  }
  if (settings.width === null || settings.height === null) return null;
  const target = RESOLUTION_MAP[resolution];
  if (!target) return null;
  return captureLimitNotice(
    { width: settings.width, height: settings.height },
    target,
    settings.displaySurface,
  );
}

/**
 * Lê a taxa de quadros REAL da captura local.
 *
 * O navegador nem sempre expõe o frameRate da faixa capturada: sem o dado,
 * o valor é null (a UI mostra "n/d"). Nada é estimado (docs/diagnostics.md).
 */
function readMeasuredFrameRate(stream: MediaStream | null): number | null {
  if (!stream) return null;
  const track = stream.getVideoTracks()[0];
  if (!track) return null;
  try {
    const frameRate = track.getSettings().frameRate;
    return typeof frameRate === 'number' && Number.isFinite(frameRate) ? frameRate : null;
  } catch {
    return null;
  }
}

/**
 * Lê a superfície REAL capturada ("browser"/"window"/"monitor").
 *
 * Quem decide é o seletor nativo do navegador; aqui só se registra o que o
 * navegador entregou. Sem o dado, null (a UI mostra "n/d").
 */
function readMeasuredSurface(stream: MediaStream | null): string | null {
  if (!stream) return null;
  const track = stream.getVideoTracks()[0];
  if (!track) return null;
  try {
    const surface = track.getSettings().displaySurface;
    return typeof surface === 'string' ? surface : null;
  } catch {
    return null;
  }
}

/**
 * Acrescenta a mensagem no fim da lista, cortando as mais antigas quando
 * passa do limite de memória.
 */
function appendChat(list: ChatMessage[], entry: ChatMessage): ChatMessage[] {
  const next = [...list, entry];
  return next.length > CHAT_HISTORY_MAX ? next.slice(next.length - CHAT_HISTORY_MAX) : next;
}

/**
 * Procura a mensagem otimista que corresponde ao eco do servidor.
 * O broadcast não devolve `id`, então o casamento é por from + ts + text; se o
 * relógio do servidor divergir do nosso, cai para from + text dentro da
 * tolerância (o servidor pode estar em outro fuso/relógio).
 */
function chatEchoFingerprint(message: Pick<ChatMessage, 'text' | 'imageDataUrl' | 'attachment'>): string {
  const imageKey = message.imageDataUrl ? `img:${message.imageDataUrl.length}` : '';
  const fileKey = message.attachment?.fileId ?? '';
  return `${message.text}::${imageKey}::${fileKey}`;
}

function findOptimisticIndex(list: ChatMessage[], incoming: ChatMessage): number {
  const incomingKey = chatEchoFingerprint(incoming);
  const exact = list.findIndex(
    (m) => m.pending && m.from === incoming.from && m.ts === incoming.ts && chatEchoFingerprint(m) === incomingKey
  );
  if (exact !== -1) return exact;
  return list.findIndex(
    (m) =>
      m.pending &&
      m.from === incoming.from &&
      chatEchoFingerprint(m) === incomingKey &&
      Math.abs(m.ts - incoming.ts) <= CHAT_ECHO_TOLERANCE_MS
  );
}

function buildChatSignalPayload(payload: ChatOutgoing, clientId: string, channelId?: string | null): ClientMessage | null {
  const text = sanitizeChatText(payload.kind === 'text' ? payload.text : payload.text);
  const withChannel = <T extends ClientMessage>(message: T): T => (
    channelId ? { ...message, channelId } : message
  );
  if (payload.kind === 'text') {
    if (!text) return null;
    return withChannel({ type: 'chat-message', text, clientId });
  }
  if (payload.kind === 'image') {
    if (!payload.imageDataUrl) return null;
    return withChannel({ type: 'chat-message', text, imageDataUrl: payload.imageDataUrl, clientId });
  }
  if (!text && !payload.attachment) return null;
  return withChannel({
    type: 'chat-message',
    text,
    clientId,
    attachment: payload.attachment,
  });
}

/** Cancela o timer de "sem eco do servidor" de uma mensagem otimista. */
function clearChatPendingTimer(timers: Map<string, number>, id: string): void {
  const timer = timers.get(id);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    timers.delete(id);
  }
}

/** Nick e foto com que a pessoa aparece na sala: os da conta do Discord, se conectada; senão os locais. */
function roomIdentity(localNickname: string) {
  return resolveIdentity(peekDiscordProfile(), { nickname: localNickname, avatarUrl: clientAvatarForSignaling() });
}

/** Só a casca Linux responde `missingAudio`: o nó de som do PC não subiu. */
const MISSING_SYSTEM_AUDIO_NOTICE = 'Sua live está sem som: não consegui capturar o áudio do PC.';

export default function App() {
  const version = useVersionCheck();
  const desktopUpdate = useDesktopUpdate();
  const requireDesktopUpdateRef = useRef(desktopUpdate.require);
  requireDesktopUpdateRef.current = desktopUpdate.require;
  // Um reload/erro do WebView não roda o cleanup dos players: as janelas nativas
  // (mpv da Watch Party e da live) ficariam órfãs por cima das próximas telas.
  useEffect(() => {
    if (!isTauriDesktop()) return;
    void invoke('native_mpv_stop').catch(() => {});
    void invoke('live_mpv_stop').catch(() => {});
  }, []);
  // ── Estado da aplicação ──
  const [screen, setScreen] = useState<AppScreen>('home');
  const [petLockedAction, setPetLockedAction] = useState<PetLockedAction | null>(readPersistedPetAction);
  const [petWatchPeerId, setPetWatchPeerId] = useState<string | null>(() => {
    try { return readPersistedPetAction() === 'watch' ? window.sessionStorage.getItem(PET_WATCH_PEER_KEY) : null; }
    catch { return null; }
  });
  const petLockedActionRef = useRef<PetLockedAction | null>(petLockedAction);
  petLockedActionRef.current = petLockedAction;
  const [petActionRestored, setPetActionRestored] = useState(() => readPersistedPetAction() !== null);
  const [petWindowClosing, setPetWindowClosing] = useState(false);
  const [petTransitionSeq, setPetTransitionSeq] = useState(0);
  const petTransitionSeqRef = useRef(0);
  const [petTransitionReady, setPetTransitionReady] = useState(false);
  /** Mensagem do aviso global quando uma revelação da `main` falha. */
  const [petTransitionError, setPetTransitionError] = useState<string | null>(null);
  const [petTransitionVersion, setPetTransitionVersion] = useState(0);
  const petWindowClosingRef = useRef(false);
  petWindowClosingRef.current = petWindowClosing;
  const petCloseFinalizingRef = useRef<number | null>(null);
  const petWindowTransitionVersionRef = useRef(0);
  /** Versão da saída em andamento: identifica qual transição pode finalizar. */
  const petExitVersionRef = useRef(0);
  /**
   * Quantas telas sobrepostas (fora a Room persistente) estão abertas. Se for
   * zero, o fechamento do PET não tem animação para esperar.
   */
  const petClosingOverlayCountRef = useRef(0);
  const pendingPetActionRef = useRef<'share' | 'party' | null>(
    petLockedAction === 'share' || petLockedAction === 'party' ? petLockedAction : null,
  );
  const pendingPetPartyIdRef = useRef<string | null>((() => {
    try { return petLockedAction === 'join-party' ? window.sessionStorage.getItem(PET_PARTY_ID_KEY) : null; }
    catch { return null; }
  })());
  const pendingPetWatchPeerRef = useRef<string | null>((() => {
    try { return petLockedAction === 'watch' ? window.sessionStorage.getItem(PET_WATCH_PEER_KEY) : null; }
    catch { return null; }
  })());
  const petWatchSeqRef = useRef(0);
  const [petWatchSeq, setPetWatchSeq] = useState(0);
  /** Última sequência de navegação à Party emitida para a Room. */
  const petPartyNavSeqRef = useRef(0);
  const [petPartyNav, setPetPartyNav] = useState<PetPartyNavigation | null>(null);
  /** Comando versionado para abrir o chat dentro da Room. */
  const petChatNavSeqRef = useRef(0);
  const [petChatNav, setPetChatNav] = useState<{ sequence: number } | null>(null);
  /**
   * Estado confirmado da sala que libera a janela nativa do PET. Só grava no
   * Rust em entrada/saída confirmadas, nunca a cada atualização de peers,
   * chat ou mídia.
   */
  const petRoomActivationRef = useRef<PetRoomActivation>(initialPetRoomActivation());
  // Geração da sala para o humor transitório do PET: sobe na confirmação de
  // uma sala nova, nunca em snapshots comuns nem na reconexão da mesma sala.
  // A identidade da sala entra junto para uma troca direta A→B também subir.
  const petRoomGenerationRef = useRef(0);
  const petRoomGenerationRoomRef = useRef<string | null>(null);
  /**
   * Emite o adeus triste com a geração congelada na origem do callback. Sem
   * bilhete não emite: um payload sem `generation` seria aceito como atual.
   */
  const emitPetSad = useCallback((ticket: PetRoomGenerationTicket | null | undefined) => {
    if (!isTauriDesktop()) return;
    const payload = petSadPayload(ticket);
    if (!payload) return;
    void emitTo('pet', 'telinha-pet-sad', payload).catch(() => {});
  }, []);
  const applyPetRoomActivation = useCallback((event: PetRoomActivationEvent) => {
    const previous = petRoomActivationRef.current;
    const next = reducePetRoomActivation(previous, event);
    if (event.type === 'room-confirmed') {
      const roomCode = event.roomCode ?? null;
      if (!previous.active || roomCode !== petRoomGenerationRoomRef.current) petRoomGenerationRef.current += 1;
      petRoomGenerationRoomRef.current = roomCode;
    }
    petRoomActivationRef.current = next;
    const command = petRoomActivationCommand(previous.active, next.active);
    if (command !== null && isTauriDesktop()) {
      void invoke('set_pet_room_active', { active: command }).catch(() => {});
    }
  }, []);
  /**
   * Emite um comando lógico de watch do PET. A sequência dedicada identifica a
   * ação: o effect e o evento consomem a mesma chave `seq:peerId`, então uma
   * mudança de identidade de callback não reexecuta o comando.
   */
  const issuePetWatch = useCallback((peerId: string) => {
    petWatchSeqRef.current += 1;
    setPetWatchSeq(petWatchSeqRef.current);
    setPetWatchPeerId(peerId);
    pendingPetWatchPeerRef.current = peerId;
    try { window.sessionStorage.setItem(PET_WATCH_PEER_KEY, peerId); } catch { /* sessionStorage pode estar indisponível */ }
  }, []);
  const petCaptureActionRef = useRef(petLockedAction === 'share' || petLockedAction === 'switch-capture');
  const bumpPetTransitionSeq = () => {
    const next = petTransitionSeqRef.current + 1;
    petTransitionSeqRef.current = next;
    setPetTransitionSeq(next);
  };
  const bumpPetTransitionVersion = () => {
    const next = petWindowTransitionVersionRef.current + 1;
    petWindowTransitionVersionRef.current = next;
    setPetTransitionVersion(next);
    return next;
  };
  /** Registra a falha de uma revelação da `main` no aviso global dismissível. */
  const reportPetTransitionError = useCallback((cause: unknown) => {
    setPetTransitionError(describePetTransitionError(cause));
  }, []);
  /** A `main` estava à vista quando o Pet pediu a ação: a sala não some para entrar de novo. */
  const mainOnScreenRef = useRef(false);
  const revealPetMainAfterPaint = async (compact: boolean, mode?: string) => {
    const sequence = petTransitionSeqRef.current;
    // `petTransitionReady` só sobe após `set_main_window_mode` e
    // `show_main_window` concluírem com sucesso: as rejeições propagam.
    await revealMainAfterPaint(compact, mode);
    mainOnScreenRef.current = true;
    if (sequence === petTransitionSeqRef.current) setPetTransitionReady(true);
  };
  const revealPetMainWithoutResize = async () => {
    const sequence = petTransitionSeqRef.current;
    await revealMainWithoutResize();
    mainOnScreenRef.current = true;
    if (sequence === petTransitionSeqRef.current) setPetTransitionReady(true);
  };
  /**
   * Emite um comando de navegação explícita à Party para a Room. A sequência
   * identifica a entrega: a Room consome cada sequência uma única vez.
   */
  const issuePetPartyNavigation = (partyId?: string) => {
    petPartyNavSeqRef.current += 1;
    setPetPartyNav({ sequence: petPartyNavSeqRef.current, destination: partyId ? 'event' : 'party', partyId });
  };
  const issuePetChatNavigation = () => {
    petChatNavSeqRef.current += 1;
    setPetChatNav({ sequence: petChatNavSeqRef.current });
  };
  const openPetPartyFromPet = () => {
    const sequence = petTransitionSeqRef.current;
    openPetParty(() => {
      if (sequence === petTransitionSeqRef.current) {
        setPetTransitionReady(true);
        issuePetPartyNavigation();
      }
    }).catch(reportPetTransitionError);
  };
  const markPetLockedAction = (action: PetLockedAction) => {
    bumpPetTransitionSeq();
    setPetTransitionReady(mainOnScreenRef.current);
    bumpPetTransitionVersion();
    petLockedActionRef.current = action;
    setPetActionRestored(false);
    petWindowClosingRef.current = false;
    setPetWindowClosing(false);
    setPetLockedAction(action);
    if (action !== 'watch') setPetWatchPeerId(null);
    pendingPetPartyIdRef.current = null;
    pendingPetWatchPeerRef.current = null;
    try {
      window.sessionStorage.setItem(PET_LOCKED_ACTION_KEY, action);
      window.sessionStorage.setItem(ACTIVE_PET_VIEW_KEY, action);
      window.sessionStorage.removeItem(PET_PARTY_ID_KEY);
      window.sessionStorage.removeItem(PET_WATCH_PEER_KEY);
    } catch { /* sessionStorage pode estar indisponível */ }
  };
  const resetMainOverlays = () => {
    bumpPetTransitionSeq();
    setPetTransitionReady(mainOnScreenRef.current);
    bumpPetTransitionVersion();
    setShowSettings(false);
    setShowProfileSettings(false);
    setSettingsInitialTab('profile');
    setSettingsInitialAnchor(null);
    setShowDesktopPicker(false);
    setShowPetParticipants(false);
    petWindowClosingRef.current = false;
    setPetWindowClosing(false);
  };
  const clearPetLockedAction = useCallback((animateExit = true) => {
    if (animateExit && isTauriDesktop() && petLockedActionRef.current) {
      // Pedido repetido durante a saída não reinicia a transição: incrementar a
      // versão de novo faria o `finishPetWindowClose` antigo se achar obsoleto.
      if (!startsPetExit(petLockedActionRef.current, petWindowClosingRef.current)) return;
      // Sem tela sobreposta aberta não há saída para animar (a Room persiste):
      // finalizar direto evita ficar preso esperando um `onExited` que não vem.
      if (petClosingOverlayCountRef.current > 0) {
        petExitVersionRef.current = bumpPetTransitionVersion();
        petWindowClosingRef.current = true;
        setPetWindowClosing(true);
        return;
      }
    }
    petLockedActionRef.current = null;
    setPetTransitionReady(false);
    setPetActionRestored(false);
    petCaptureActionRef.current = false;
    petWindowClosingRef.current = false;
    setPetWindowClosing(false);
    setPetLockedAction(null);
    setPetWatchPeerId(null);
    setPetPartyNav(null);
    pendingPetActionRef.current = null;
    pendingPetPartyIdRef.current = null;
    pendingPetWatchPeerRef.current = null;
    setShowSettings(false);
    setShowProfileSettings(false);
    setSettingsInitialTab('profile');
    setSettingsInitialAnchor(null);
    setShowDesktopPicker(false);
    setShowPetParticipants(false);
    try {
      window.sessionStorage.removeItem(PET_LOCKED_ACTION_KEY);
      window.sessionStorage.removeItem(ACTIVE_PET_VIEW_KEY);
      window.sessionStorage.removeItem(PET_PARTY_ID_KEY);
      window.sessionStorage.removeItem(PET_WATCH_PEER_KEY);
    } catch { /* sessionStorage pode estar indisponível */ }
  }, []);
  const finishPetWindowClose = useCallback((request?: number) => {
    // `request` vem da transição que concluiu. Sem ele (fallback), usa a saída
    // atual. A versão impede que uma animação antiga finalize uma ação nova.
    const version = request ?? petExitVersionRef.current;
    if (!petWindowClosingRef.current || petCloseFinalizingRef.current === version) return;
    // A saída do PET só desmonta a UI do PET. A janela principal mantém
    // visibilidade e geometria, inclusive quando uma ação mais nova chegou
    // durante a animação: nesse caso a saída antiga apenas não finaliza nada.
    if (!petExitIsCurrent(version, petWindowTransitionVersionRef.current, petWindowClosingRef.current)) return;
    petCloseFinalizingRef.current = version;
    clearPetLockedAction(false);
    if (petCloseFinalizingRef.current === version) petCloseFinalizingRef.current = null;
  }, [clearPetLockedAction]);
  const returnToPetAfterCapture = useCallback(() => {
    if (!petCaptureActionRef.current) return;
    petCaptureActionRef.current = false;
    clearPetLockedAction(true);
  }, [clearPetLockedAction]);
  const pendingPetInviteRef = useRef(false);
  // Trava de pedidos explícitos (PET, convite, compartilhar): nunca cria sala
  // sozinha no boot, depois de sair ou ao reconectar a Home.
  const desktopAutoRoomStartedRef = useRef(false);
  const manualDisconnectedRef = useRef(false);
  // Uma saída em andamento (a limpeza nativa é assíncrona) não roda duas vezes.
  const leavingRoomRef = useRef(false);
  const [invite, setInvite] = useState<{ token: string; nickname: string; discordRestricted: boolean; error?: string } | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [onlineNow, setOnlineNow] = useState<{ total: number; web: number; desktop: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [petJoinRoomInput, setPetJoinRoomInput] = useState('');
  const [petJoinRoomPassword, setPetJoinRoomPassword] = useState('');
  const [petJoinRoomError, setPetJoinRoomError] = useState<string | null>(null);

  // ── Estado da sala ──
  const [roomCode, setRoomCode] = useState('');
  const [roomPrivate, setRoomPrivate] = useState(false);
  const [discordEntry, setDiscordEntry] = useState(false);
  /** Servidor do Discord por código de sala: a atual e a oferecida podem ser diferentes. */
  const [discordGuilds, setDiscordGuilds] = useState<Record<string, DiscordGuild>>({});
  const rememberDiscordGuild = (code: string | null | undefined, value: unknown) => {
    const guild = parseDiscordGuild(value);
    if (code && guild) setDiscordGuilds((prev) => ({ ...prev, [code]: guild }));
  };
  const discordEntryRef = useRef(discordEntry);
  const [discordFollow, setDiscordFollow] = useState(() => loadSettings().discordFollow);
  const discordFollowRef = useRef(discordFollow);
  discordFollowRef.current = discordFollow;
  const [discordFollowRev, setDiscordFollowRev] = useState(0);
  const [hideDiscord, setHideDiscord] = useState(() => loadSettings().hideDiscordActivity);
  const [sidebarExpanded, setSidebarExpanded] = useState(() => loadSettings().sidebarExpanded);
  const [nativeTitlebar, setNativeTitlebar] = useState(() => isLinuxDesktop() || (isTauriDesktop() && loadSettings().titlebar === 'native'));
  const [discordStatus, setDiscordStatus] = useState<DiscordRpcStatus>({ connected: false, adminRequired: false, isElevated: false });
  /** Dono da sala: expulsa (com ou sem prazo). */
  const [roomOwner, setRoomOwner] = useState(false);
  const roomKickedRef = useRef<(message: string) => void>(() => {});
  const endShareOnRoomChangeRef = useRef<(nextCode: string) => void>(() => {});
  const [linkedCode, setLinkedCode] = useState<string | null>(null);
  /** Sala que pediu senha numa entrada por link: o Home mostra o campo de senha. */
  const [passwordCode, setPasswordCode] = useState<string | null>(null);
  const autoJoinCodeRef = useRef<string | null>(null);
  const [myPeerId, setMyPeerId] = useState('');
  const [commsRevision, setCommsRevision] = useState(0);
  const [nickname, setNickname] = useState('');
  useEffect(() => {
    if (!isTauriDesktop() || loadProfile()?.nickname?.trim()) return;
    const generated = `Visitante ${Math.floor(1000 + Math.random() * 9000)}`;
    saveProfile(generated);
    setNickname(generated);
  }, []);
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [streams, setStreams] = useState<StreamInfo[]>([]);
  const [streamPreviews, setStreamPreviews] = useState<Record<string, StreamPreviewSnapshot>>({});
  const mockPreviewStopsRef = useRef<Array<() => void>>([]);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [isSharing, setIsSharing] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showProfileSettings, setShowProfileSettings] = useState(
    () => petLockedAction === 'settings' || petLockedAction === 'live-settings',
  );
  const [showPetParticipants, setShowPetParticipants] = useState(() => petLockedAction === 'show-participants');
  const [settingsInitialTab, setSettingsInitialTab] = useState<SectionId>(
    () => petLockedAction === 'live-settings' ? 'stream' : 'profile',
  );
  const [settingsInitialAnchor, setSettingsInitialAnchor] = useState<string | null>(null);
  const [showDesktopPrompt, setShowDesktopPrompt] = useState(false);
  const [webQualityLimited, setWebQualityLimited] = useState(false);
  const webQualityLimitedRef = useRef(false);
  const browserLimitAcceptedRef = useRef(false);
  const [showDesktopPicker, setShowDesktopPicker] = useState(() => petLockedAction === 'switch-capture');
  const [desktopPickerMode, setDesktopPickerMode] = useState<'start' | 'switch'>(
    () => petLockedAction === 'switch-capture' ? 'switch' : 'start',
  );
  // A Room fica montada e visível durante o fechamento do PET; só as telas
  // sobrepostas precisam de uma saída animada antes de finalizar.
  petClosingOverlayCountRef.current = petClosingOverlayCount({
    joinRoom: isTauriDesktop() && petLockedAction === 'join-room',
    settings: showSettings,
    profileSettings: showProfileSettings,
    desktopPicker: showDesktopPicker,
    participants: showPetParticipants,
  });
  const [audioNotice, setAudioNotice] = useState<string | null>(null);
  /**
   * Aviso de cancelamento do seletor nativo (a pessoa fechou o "Escolher o
   * que compartilhar"). Sem ele, quem cancelava ficava sem nenhuma explicação
   * do que tinha acontecido. Some sozinho e some ao tentar de novo.
   *
   * O `id` muda a cada cancelamento: assim o aviso reaparece e o contador de
   * 6 s recomeça quando a pessoa cancela de novo dentro do prazo.
   */

  // ── Controles do streamer (troca durante a transmissão) ──
  const [streamResolution, setStreamResolution] = useState<StreamResolution>('1080');
  const [streamFrameRate, setStreamFrameRate] = useState<StreamFrameRate>(30);
  const [streamerBusy, setStreamerBusy] = useState(false);
  const [streamerNotice, setStreamerNotice] = useState<string | null>(null);
  /** Resolução medida na captura (null = o navegador não informa). */
  const [measuredResolution, setMeasuredResolution] = useState<string | null>(null);
  /** Taxa de quadros medida na captura (null = o navegador não informa). */
  const [measuredFrameRate, setMeasuredFrameRate] = useState<number | null>(null);
  /** Superfície capturada ("browser"/"window"/"monitor") ou null. */
  const [measuredSurface, setMeasuredSurface] = useState<string | null>(null);
  /**
   * Aviso de que a captura saiu na resolução nativa, menor que o alvo.
   * Vai para o mesmo espaço do aviso de resolução, com tom informativo.
   */
  const [captureNotice, setCaptureNotice] = useState<string | null>(null);
  const commitMeasuredCapture = useHeldVisualDispatch((next: {
    resolution: string | null;
    frameRate: number | null;
    surface: string | null;
    notice: string | null;
  }) => {
    setMeasuredResolution(next.resolution);
    setMeasuredFrameRate(next.frameRate);
    setMeasuredSurface(next.surface);
    setCaptureNotice(next.notice);
  });

  // ── Chat da sala ──
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatUnread, setChatUnread] = useState(0);
  const chatUnreadRef = useRef(0);
  chatUnreadRef.current = chatUnread;
  const petChatFocusedRef = useRef(false);
  const petChatOpenRef = useRef(false);
  const [voiceChannels, setVoiceChannels] = useState<VoiceChannelInfo[]>([]);
  const voiceChannelsRef = useRef<VoiceChannelInfo[]>([]);
  voiceChannelsRef.current = voiceChannels;
  const myVoiceChannelIdRef = useRef<string | null>(null);
  /** Canal de voz antes de criar uma sessão sem "Iniciar agora". */
  const voiceSeatBeforePartyRef = useRef<string | null>(null);
  /** Canal em que a pessoa estava ao entrar em cada sessão, antes do servidor puxar para o canal do evento. */
  const seatBeforePartyJoinRef = useRef<Map<string, string | null>>(new Map());
  /** Destino já escolhido numa saída, para a entrada seguinte não ler o canal que ainda não atualizou. */
  const carrySeatRef = useRef<{ channelId: string | null } | null>(null);
  const rememberPartyJoinSeatRef = useRef<(partyId: string) => void>(() => {});
  const restorePartyVoiceRef = useRef<(partyId: string | null) => void>(() => {});
  /** Sessão recém-criada que não pode puxar a pessoa para o canal dela. */
  const stayOutPartyIdRef = useRef<string | null>(null);
  const stayOutHookRef = useRef<(partyId: string) => void>(() => {});
  /** Já pedi para voltar ao canal anterior, para não repetir o pedido a cada aviso. */
  const stayOutReturnSentRef = useRef<string | null>(null);
  /** O histórico que chega junto com o puxão é do canal novo: descarta essa leva. */
  const stayOutDropHistoryRef = useRef(false);
  /**
   * Identificador estável do navegador (sessionStorage). Ele sobrevive ao F5
   * — o `peerId` do servidor não — e é o que permite reconhecer as próprias
   * mensagens no histórico depois de recarregar a página.
   */
  const [myClientId] = useState<string>(() => getClientId());

  // ── Limite de transmissões simultâneas (vem do modo da grade) ──
  /** Aviso exibido quando o pedido de uma live é barrado pelo limite. */
  const [streamLimitNotice, setStreamLimitNotice] = useState<string | null>(null);
  const [webLimitNotice, setWebLimitNotice] = useState<{ sharerId: string; message: string } | null>(null);
  /** Lives bloqueadas pelo teto de espectadores web nesta sessão. */
  /** Lives cheias para navegador em que esta pessoa espera uma vaga. */
  const [webBlockedSharers, setWebBlockedSharers] = useState<string[]>([]);
  const webBlockedSharersRef = useRef<string[]>([]);
  webBlockedSharersRef.current = webBlockedSharers;
  /** Lives que abriram vaga: a sala entra nelas sozinha. */
  const [webSeatsReady, setWebSeatsReady] = useState<string[]>([]);
  const openWebSeats = (sharerIds: string[]) => {
    if (sharerIds.length === 0) return;
    setWebBlockedSharers((prev) => prev.filter((id) => !sharerIds.includes(id)));
    setWebLimitNotice((prev) => (prev && sharerIds.includes(prev.sharerId) ? null : prev));
    setWebSeatsReady(sharerIds);
  };
  /**
   * Modo da grade: 1, 2 ou 4 telas. O modo escolhido na sala define
   * quantas lives são assistidas ao mesmo tempo (e fica salvo no browser).
   */
  const [gridMode, setGridMode] = useState<GridMode>(() => loadGridMode());

  // ── Reconexão automática (F5) ──
  const [reconnectState, setReconnectState] = useState<'idle' | 'connecting' | 'failed'>('idle');
  const [reconnectError, setReconnectError] = useState<string | null>(null);
  /** true quando ainda vale a pena oferecer "Tentar de novo". */
  const [reconnectCanRetry, setReconnectCanRetry] = useState(false);
  const [restoredNotice, setRestoredNotice] = useState<string | null>(null);

  // ── Refs para manter instâncias estáveis ──
  const signalRef = useRef<SignalingClient | null>(null);
  const discordSessionRef = useRef<string>('');
  const discordRpcGraceRef = useRef<number | null>(null);
  const discordRpcConnectedRef = useRef(false);
  const discordVoiceStateKeyRef = useRef<string | null>(null);
  const rtcRef = useRef<WebRTCManager | null>(null);
  const partyRef = useRef<PartyController | null>(null);
  const mockSelfRef = useRef({ id: '', name: 'Você' });
  mockSelfRef.current = { id: myPeerId, name: nickname || 'Você' };
  const [partySnapshot, setPartySnapshot] = useState<PartySnapshot>(EMPTY_PARTY_SNAPSHOT);
  const partySnapshotRef = useRef(partySnapshot);
  partySnapshotRef.current = partySnapshot;
  const partyJoinedRef = useRef(false);
  partyJoinedRef.current = partySnapshot.joined;
  const partyActions = useMemo<WatchPartyActions>(() => {
    const beginMockParty = (source: PartySource, options?: PartyStartOptions, src?: string | null) => {
      const me = mockSelfRef.current.id;
      const byName = mockSelfRef.current.name;
      const name = options?.name?.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120) || '';
      const poster = options?.poster?.trim() || (source.kind === 'youtube' ? youtubePosterUrl(source.videoId) ?? '' : '');
      const background = options?.background?.trim() || '';
      const audience = options?.audience === 'channel' ? 'channel' : 'room';
      const sitting = voiceChannelsRef.current.find((channel) => channel.id === myVoiceChannelIdRef.current);
      const inVoice = Boolean(sitting && sitting.kind !== 'away');
      const voiceChannel = options?.voiceChannel === true || (audience === 'channel' && !inVoice);
      const partyId = `party-mock-${Date.now()}`;
      const createdId = voiceChannel ? `vc-${partyId}` : undefined;
      const channelId = audience === 'channel' ? (createdId ?? sitting?.id) : undefined;
      // Arquivo local sempre entra: quem cria é a fonte. Sem "Iniciar agora", a sessão só vai para a lista.
      const staysOut = options?.joinNow === false && source.kind !== 'file';
      const session: PartyState = {
        partyId,
        seq: 1,
        source: source.kind === 'youtube'
          ? { kind: 'youtube', title: source.title, videoId: source.videoId, ...(source.live ? { live: true } : {}) }
          : source,
        ...(name ? { name } : {}),
        ...(poster ? { poster } : {}),
        ...(background ? { background } : {}),
        voiceChannel,
        audience,
        ...(channelId ? { channelId } : {}),
        playing: false,
        playbackRate: 1,
        position: 0,
        serverTs: Date.now(),
        byId: me,
        byName,
        hostId: me,
        createdById: me,
        viewersCanPlay: options?.viewersCanPlay === true,
        viewersCanQueue: options?.viewersCanQueue === true,
        ...(options?.admins?.length ? { admins: options.admins } : {}),
        participants: staysOut || !me ? [] : [me],
        queue: [],
        queueSeq: 0,
        currentQueueItemId: null,
      };
      const mediaSrc = source.kind === 'url' || source.kind === 'stream'
        ? (src || source.url || null)
        : source.kind === 'file'
          ? (src ?? null)
          : null;
      setPartySnapshot((current) => ({
        ...current,
        parties: [...current.parties, session],
        ...(staysOut ? { media: current.media.status === 'error' ? EMPTY_PARTY_MEDIA : current.media } : {
          party: session,
          joined: true,
          media: { ...EMPTY_PARTY_MEDIA, status: 'ready', src: mediaSrc },
        }),
      }));
      if (!staysOut) {
        const previous = partySnapshotRef.current.joined ? partySnapshotRef.current.party?.partyId ?? null : null;
        if (previous && previous !== partyId) restorePartyVoiceRef.current(previous);
        rememberPartyJoinSeatRef.current(partyId);
      }
      if (!voiceChannel || !me || !createdId) return;
      const channelName = (name || source.title).replace(/\s+/g, ' ').trim().slice(0, 32) || 'Watch party';
      setVoiceChannels((current) => [...current, { id: createdId, name: channelName, kind: 'party', partyId, ownerId: me }]);
      if (staysOut) return;
      setPeers((current) => current.map((peer) => (peer.id === me ? { ...peer, voiceChannelId: createdId } : peer)));
    };
    const failMockParty = (error: string) => {
      setPartySnapshot((current) => ({
        ...current,
        media: { ...EMPTY_PARTY_MEDIA, status: 'error', error },
      }));
    };
    const openMockUrl = (raw: string, options?: PartyStartOptions, title?: string) => {
      let parsed: URL;
      try {
        parsed = new URL(raw.trim());
      } catch {
        failMockParty('Esse link não parece válido.');
        return;
      }
      const youtube = youtubePartySource(parsed.toString(), title);
      if (youtube) {
        void (async () => {
          const resolved = titleNeedsYouTubeLookup(youtube.title, youtube.videoId)
            ? await loadYouTubeTitle(youtube.videoId)
            : youtube.title;
          beginMockParty({ ...youtube, title: resolved }, options);
        })();
        return;
      }
      if (isYouTubeUrl(parsed.toString())) {
        failMockParty('Cole o link de um vídeo do YouTube. Playlists ainda não são suportadas.');
        return;
      }
      const vimeo = vimeoPartySource(parsed.toString(), title);
      if (vimeo) {
        void (async () => {
          const meta = titleNeedsVimeoLookup(vimeo.title) || !options?.poster?.trim()
            ? await loadVimeoMeta(vimeo.videoId, vimeo.hash)
            : null;
          const titled = meta && titleNeedsVimeoLookup(vimeo.title) ? { ...vimeo, title: meta.title } : vimeo;
          const nextOptions = meta?.poster && !options?.poster?.trim() ? { ...options, poster: meta.poster } : options;
          beginMockParty(titled, nextOptions);
        })();
        return;
      }
      if (isVimeoUrl(parsed.toString())) {
        failMockParty(VIMEO_LINK_ERROR);
        return;
      }
      const fallback = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() ?? '') || parsed.hostname;
      beginMockParty({
        kind: 'url',
        title: (title?.trim() || fallback).slice(0, 120),
        url: parsed.toString(),
      }, options, parsed.toString());
    };
    return {
    startFile: (file, options) => {
      if (isMockMode()) {
        setPartySnapshot((current) => ({
          ...current,
          media: { ...EMPTY_PARTY_MEDIA, status: 'preparing', progress: 0 },
        }));
        void (async () => {
          const generated = options?.poster || (await captureVideoPoster(file)) || '';
          beginMockParty({
            kind: 'file',
            title: file.name,
            size: file.size,
            pieceSize: 1_048_576,
            mimeType: file.type || 'video/mp4',
            manifestHash: 'a'.repeat(64),
          }, { ...options, ...(generated ? { poster: generated } : {}) }, URL.createObjectURL(file));
        })();
        return;
      }
      void partyRef.current?.startFile(file, options);
    },
    startUrl: (url, options) => {
      if (isMockMode()) {
        openMockUrl(url, options);
        return;
      }
      partyRef.current?.startUrl(url, undefined, options);
    },
    startPlayback: (source, title, options) => {
      if (isMockMode()) {
        const fromUrl = source.url ? youtubePartySource(source.url, title) : null;
        const videoId = source.ytId && /^[A-Za-z0-9_-]{11}$/.test(source.ytId) ? source.ytId : '';
        const youtube = fromUrl
          ?? (videoId
            ? { kind: 'youtube' as const, title: title.trim().slice(0, 120) || 'YouTube', videoId }
            : null);
        if (youtube) {
          void (async () => {
            const resolved = titleNeedsYouTubeLookup(youtube.title, youtube.videoId)
              ? await loadYouTubeTitle(youtube.videoId)
              : youtube.title;
            beginMockParty({ ...youtube, title: resolved }, options);
          })();
          return;
        }
        if (source.url) openMockUrl(source.url, options, title);
        else failMockParty('Esse link não parece válido.');
        return;
      }
      partyRef.current?.startPlayback(source, title, options);
    },
    join: (partyId) => {
      stayOutPartyIdRef.current = null;
      stayOutReturnSentRef.current = null;
      stayOutDropHistoryRef.current = false;
      if (isMockMode()) {
        const previous = partySnapshotRef.current.joined ? partySnapshotRef.current.party?.partyId ?? null : null;
        if (previous && previous !== partyId) restorePartyVoiceRef.current(previous);
        rememberPartyJoinSeatRef.current(partyId);
        const me = mockSelfRef.current.id;
        const channel = voiceChannelsRef.current.find((item) => item.kind === 'party' && item.partyId === partyId);
        setPartySnapshot((current) => {
          const session = current.parties.find((item) => item.partyId === partyId);
          if (!session) return current;
          const participants = !me || session.participants.includes(me)
            ? session.participants
            : [...session.participants, me];
          const next = { ...session, participants };
          const direct = next.source.kind === 'url' || next.source.kind === 'stream'
            ? next.source.url
            : next.source.kind === 'youtube' || next.source.kind === 'vimeo'
              ? null
              : undefined;
          return {
            ...current,
            parties: current.parties.map((item) => (item.partyId === partyId ? next : item)),
            party: next,
            joined: true,
            media: direct === undefined
              ? current.media
              : { ...EMPTY_PARTY_MEDIA, status: 'ready', src: direct },
          };
        });
        if (channel && me) {
          setPeers((current) => current.map((peer) => (peer.id === me ? { ...peer, voiceChannelId: channel.id } : peer)));
        }
        return;
      }
      partyRef.current?.join(partyId);
    },
    leave: () => {
      if (isMockMode()) {
        restorePartyVoiceRef.current(partySnapshotRef.current.party?.partyId ?? null);
        setPartySnapshot((current) => ({
          ...current,
          party: null,
          joined: false,
          media: EMPTY_PARTY_MEDIA,
        }));
        return;
      }
      partyRef.current?.leave();
    },
    end: (partyId) => {
      if (isMockMode()) {
        let endedId: string | null = null;
        setPartySnapshot((current) => {
          endedId = partyId ?? current.party?.partyId ?? null;
          if (!endedId) return current;
          const parties = current.parties.filter((item) => item.partyId !== endedId);
          if (current.party?.partyId !== endedId) return { ...current, parties };
          return {
            ...current,
            parties,
            party: null,
            joined: false,
            media: EMPTY_PARTY_MEDIA,
          };
        });
        if (!endedId) return;
        const removedIds = new Set(
          voiceChannelsRef.current
            .filter((channel) => channel.kind === 'party' && channel.partyId === endedId)
            .map((channel) => channel.id),
        );
        setVoiceChannels((current) => current.filter((channel) => !removedIds.has(channel.id)));
        if (removedIds.size > 0) {
          setPeers((current) => current.map((peer) => (
            peer.voiceChannelId && removedIds.has(peer.voiceChannelId)
              ? { ...peer, voiceChannelId: null }
              : peer
          )));
        }
        return;
      }
      partyRef.current?.end(partyId);
    },
    control: (playing, position, playbackRate) => {
      if (isMockMode()) {
        setPartySnapshot((current) => {
          if (!current.party) return current;
          const next = {
            ...current.party,
            playing,
            position,
            playbackRate: playbackRate ?? current.party.playbackRate ?? 1,
            seq: current.party.seq + 1,
            serverTs: Date.now(),
          };
          return {
            ...current,
            party: next,
            parties: current.parties.map((item) => (item.partyId === next.partyId ? next : item)),
          };
        });
        return;
      }
      partyRef.current?.control(playing, position, playbackRate);
    },
    reportReady: (partyId, ready) => {
      // No mock não há servidor: o estado falso já nasce com todos prontos.
      if (isMockMode()) return;
      partyRef.current?.reportReady(partyId, ready);
    },
    shareSubtitleTiming: (partyId, timing) => partyRef.current?.shareSubtitleTiming(partyId, timing),
    addQueueUrl: (url, position) => partyRef.current?.addQueueUrl(url, undefined, position),
    addPlaybackToQueue: (source, title, position, art) => partyRef.current?.addPlaybackToQueue(source, title, position, art),
    replacePlayback: (source, title, overview) => partyRef.current?.replacePlayback(source, title, overview),
    removeQueueItem: (itemId) => partyRef.current?.removeQueueItem(itemId),
    moveQueueItem: (itemId, toIndex) => partyRef.current?.moveQueueItem(itemId, toIndex),
    clearQueue: () => partyRef.current?.clearQueue(),
    undoQueueRemoval: () => partyRef.current?.undoQueueRemoval(),
    nextQueue: (endedSeq) => partyRef.current?.nextQueue(endedSeq),
    playQueueItem: (itemId) => partyRef.current?.playQueueItem(itemId),
    queueEnded: (expectedSeq, position) => partyRef.current?.queueEnded(expectedSeq, position),
    clearQueueError: () => partyRef.current?.clearQueueError(),
    setAdmins: (admins) => {
      if (isMockMode()) {
        setPartySnapshot((current) => {
          const session = current.party;
          if (!session || session.createdById !== mockSelfRef.current.id) return current;
          const next = { ...session, admins };
          return {
            ...current,
            party: next,
            parties: current.parties.map((item) => (item.partyId === next.partyId ? next : item)),
          };
        });
        return;
      }
      partyRef.current?.setAdmins(admins);
    },
    setAccess: (patch) => {
      if (isMockMode()) {
        setPartySnapshot((current) => {
          const session = current.party;
          if (!session) return current;
          const me = mockSelfRef.current.id;
          const staff = session.createdById === me || session.admins?.some((admin) => admin.peerId === me);
          if (!staff) return current;
          const next = {
            ...session,
            ...(typeof patch.viewersCanPlay === 'boolean' ? { viewersCanPlay: patch.viewersCanPlay } : {}),
            ...(typeof patch.viewersCanQueue === 'boolean' ? { viewersCanQueue: patch.viewersCanQueue } : {}),
            ...(typeof patch.queueAutoplay === 'boolean' ? { queueAutoplay: patch.queueAutoplay } : {}),
          };
          return {
            ...current,
            party: next,
            parties: current.parties.map((item) => (item.partyId === next.partyId ? next : item)),
          };
        });
        return;
      }
      partyRef.current?.setAccess(patch);
    },
    dismissError: () => partyRef.current?.dismissError(),
    retryMedia: () => partyRef.current?.retryMedia(),
    serverNow: () => partyRef.current?.serverNow() ?? Date.now(),
    };
  }, []);
  const destroyParty = useCallback(() => {
    partyRef.current?.destroy();
    partyRef.current = null;
    setPartySnapshot(EMPTY_PARTY_SNAPSHOT);
  }, []);
  /**
   * Conexão em andamento. Duas chamadas concorrentes (o StrictMode monta o
   * efeito duas vezes) compartilham a MESMA promessa: sem isso a aba abre
   * dois sockets, entra na sala duas vezes e cada mensagem do servidor
   * chega duplicada.
   */
  const connectPromiseRef = useRef<Promise<SignalingClient> | null>(null);
  const signalEpochRef = useRef(0);
  const homeRetryRef = useRef<number | null>(null);
  const homeMountedRef = useRef(true);
  const connectHomeRef = useRef<() => void>(() => {});
  /** Código da sala para o qual o join-room já foi enviado (evita entrar 2x). */
  const joinedCodeRef = useRef<string | null>(null);
  const screenRef = useRef<AppScreen>('home');
  const followedCodeRef = useRef<string | null>(null);
  const followSuppressedRef = useRef<string | null>(null);
  /** Última sala que o "Seguir o Discord" indicou (a do canal de voz atual). */
  const followTargetRef = useRef<string | null>(null);
  /** Mesmo valor de followTargetRef, na tela (oferta do botão do Discord). */
  const [followTarget, setFollowTarget] = useState<string | null>(null);
  /** "Sincronizar com o Discord" esperando a resposta do servidor. */
  const discordSyncRef = useRef<((result: DiscordSyncResult) => void) | null>(null);
  const roomCodeRef = useRef('');
  const endRoomRef = useRef<(message: string) => void>(() => {});
  /** Senha desta entrada: a sala conta como privada mesmo antes do servidor confirmar. */
  const pendingSecretRef = useRef(false);
  const petRequestStreamRef = useRef<(peerId: string) => void>(() => {});
  const roomSecretRef = useRef('');
  const nativeActiveRef = useRef(false);
  /** Última escolha válida de áudio da live (start ou troca bem-sucedidos). */
  const nativeCaptureAudioRef = useRef(true);
  /**
   * Geração da sala em que a transmissão nativa atual nasceu. O listener de
   * `native-share-ended` é global e sobrevive à troca de sala; ler a geração
   * corrente na hora do evento carimbaria a sala errada.
   */
  const nativeShareGenerationRef = useRef<PetRoomGenerationTicket | null>(null);
  /**
   * O encoder de hardware não abriu neste PC: a sessão segue pela captura do navegador.
   * No Linux vale só até fechar o app: lá o motivo pode ser o seletor do sistema, que volta.
   */
  const [nativeFallbackReason, setNativeFallbackReason] = useState<string | null>(() => (isLinuxDesktop() ? null : readNativeFallback()));
  const nativeUnavailableRef = useRef(nativeFallbackReason !== null);
  const markNativeFallback = useCallback((message: string) => {
    nativeUnavailableRef.current = true;
    const reason = message.replace(/^modo-compativel:\s*/i, '').trim();
    if (!isLinuxDesktop()) rememberNativeFallback(reason);
    setNativeFallbackReason(reason);
  }, []);
  const clearNativeFallbackFlag = useCallback(() => {
    nativeUnavailableRef.current = false;
    clearNativeFallback();
    setNativeFallbackReason(null);
  }, []);
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  const [shareReason, setShareReason] = useState<string | null>(null);
  const [nativeStats, setNativeStats] = useState<NativeStreamReport | null>(null);
  const peersRef = useRef<PeerInfo[]>([]);
  const nickRef = useRef<string>('');
  const myPeerIdRef = useRef('');
  /** clientId estável (sessionStorage) — espelho para os handlers. */
  const myClientIdRef = useRef(myClientId);
  /** true enquanto o painel de chat está aberto (para o contador de não lidas). */
  const chatOpenRef = useRef(false);
  /** true enquanto estamos tentando restaurar a sessão após o F5. */
  const reconnectingRef = useRef(false);
  /** Trata a queda da sinalização com a pessoa numa sala (definida mais abaixo). */
  const signalDropRef = useRef<(dropped: SignalingClient) => void>(() => {});
  /** Sessão que estamos tentando restaurar (null quando não há restore em curso). */
  const restoreRef = useRef<RoomSession | null>(null);
  /** Sessão da reconexão — guardada mesmo depois de uma falha, para o "Tentar de novo". */
  const reconnectSessionRef = useRef<RoomSession | null>(null);
  /** Timer do timeout de 6 s da reconexão. */
  const reconnectTimerRef = useRef<number | null>(null);
  /** true quando o usuário cancelou a reconexão no meio do caminho. */
  const reconnectCancelledRef = useRef(false);
  const reconnectStateRef = useRef(reconnectState);
  reconnectStateRef.current = reconnectState;
  /** Contador dos ids locais das mensagens otimistas. */
  const localChatIdRef = useRef(0);
  /** Timers de "sem eco do servidor" das mensagens otimistas. */
  const chatPendingTimersRef = useRef<Map<string, number>>(new Map());
  const activeDownloadsRef = useRef(new Set<string>());
  const pendingChatFilesRef = useRef<Map<string, File>>(new Map());
  /** Espelho da lista de chat (para casar o eco do servidor fora do setState). */
  const chatMessagesRef = useRef<ChatMessage[]>([]);
  /** Espelho da resolução atual (para reverter a troca em caso de falha). */
  const streamResolutionRef = useRef<StreamResolution>('1080');
  /** Espelho da taxa de quadros atual (para reverter a troca em caso de falha). */
  const streamFrameRateRef = useRef<StreamFrameRate>(30);
  /** true enquanto uma troca de resolução está em andamento. */
  const streamerBusyRef = useRef(false);
  /** Peers cujas lives estou recebendo agora (ocupa um slot da grade). */
  const requestedSharersRef = useRef<Set<string>>(new Set());
  /** Espelho dos IDs assistidos neste cliente (usado na audience e no limite web). */
  const watchedSharerIdsRef = requestedSharersRef;
  const requestedAtRef = useRef<Map<string, number>>(new Map());
  const streamsRef = useRef<StreamInfo[]>([]);
  const reconnectGenRef = useRef(0);
  /** Sinalização ainda abrindo, para a reconexão soltar a que ficou presa. */
  const openingSignalRef = useRef<{ signal: SignalingClient; since: number } | null>(null);
  /** Peers que o usuário mandou "parar de assistir" (não voltam sozinhos). */
  const unwatchedRef = useRef<Set<string>>(new Set());
  /** Todas as lives simuladas do mock (para poder reassistir). */
  const mockStreamsRef = useRef<StreamInfo[]>([]);
  /** Modo da grade em vigor (o limite de slots vem dele). */
  const gridModeRef = useRef<GridMode>(gridMode);
  /** true enquanto eu transmito: o preview ocupa a primeira célula da grade. */
  const isSharingRef = useRef(false);

  // Sync refs
  useEffect(() => {
    peersRef.current = peers;
  }, [peers]);
  useEffect(() => {
    streamsRef.current = streams;
  }, [streams]);
  useEffect(() => {
    nickRef.current = nickname;
  }, [nickname]);
  useEffect(() => {
    myPeerIdRef.current = myPeerId;
  }, [myPeerId]);
  useEffect(() => {
    myClientIdRef.current = myClientId;
  }, [myClientId]);
  useEffect(() => {
    chatMessagesRef.current = chatMessages;
  }, [chatMessages]);
  useEffect(() => {
    streamResolutionRef.current = streamResolution;
  }, [streamResolution]);
  useEffect(() => {
    streamFrameRateRef.current = streamFrameRate;
  }, [streamFrameRate]);
  useEffect(() => {
    gridModeRef.current = gridMode;
    saveGridMode(gridMode);
  }, [gridMode]);

  // ── Callbacks de stream ──
  const handleNewStream = useCallback((info: StreamInfo) => {
    // Encontra o nickname do peer
    const peer = peersRef.current.find(p => p.id === info.peerId);
    info.nickname = peer?.nickname || 'Desconhecido';
    setStreams((prev) => {
      const filtered = prev.filter((s) => s.peerId !== info.peerId);
      return [...filtered, info];
    });
  }, []);

  const handleStreamEnd = useCallback((peerId: string) => {
    setStreams(prev => prev.filter(s => s.peerId !== peerId));
    // A live acabou: o slot volta a ficar livre.
    requestedSharersRef.current.delete(peerId);
    setStreamLimitNotice(null);
  }, []);

  /**
   * A grade acompanha quantos outros estão transmitindo (1, 2 ou 4). O ref
   * muda antes do pedido da live, para o limite do modo antigo não barrá-la.
   */
  const applyGridForSharers = useCallback((list: PeerInfo[], selfId: string) => {
    // Quem transmite ocupa uma célula com o próprio preview.
    const count = list.filter(p => p.isSharing && p.id !== selfId).length + (isSharingRef.current ? 1 : 0);
    if (count === 0) return;
    const mode = gridModeForSharers(count);
    gridModeRef.current = mode;
    setGridMode(mode);
  }, []);

  // Começar ou parar de transmitir muda as células: o preview entra ou sai da grade.
  useEffect(() => {
    if (isSharingRef.current === isSharing) return;
    isSharingRef.current = isSharing;
    applyGridForSharers(peersRef.current, myPeerIdRef.current);
  }, [isSharing, applyGridForSharers]);

  const reconnectReceiverStream = useCallback((peerId: string) => {
    rtcRef.current?.reconnectReceiver(peerId);
  }, []);

  const handleRequestStream = useCallback((peerId: string) => {
    if (!peerId || peerId === myPeerIdRef.current) return;
    const requested = requestedSharersRef.current;
    // Pedido explícito: o usuário quer assistir de novo.
    unwatchedRef.current.delete(peerId);
    setStreamLimitNotice(null);
    if (isMockMode()) {
      requested.add(peerId);
      // No mock não existe servidor: a live simulada volta direto.
      const mock = mockStreamsRef.current.find(s => s.peerId === peerId);
      if (mock) {
        setStreams((prev) => {
          if (prev.some((s) => s.peerId === peerId)) return prev;
          const next = [...prev, mock];
          streamsRef.current = next;
          return next;
        });
      }
      return;
    }
    // Sem o gerenciador, marcar como pedido escondia a transmissão para sempre.
    const sendRequest = () => {
      if (!rtcRef.current?.requestStream(peerId)) return;
      requested.add(peerId);
      requestedAtRef.current.set(peerId, Date.now());
    };
    // No Desktop a `main` pode estar oculta (Pet) quando a live é pedida. A
    // offer só negocia com o WebView2 visível — oculto, o `createAnswer` podia
    // travar até o timeout. Revela a janela e espera um frame antes do pedido.
    if (isTauriDesktop() && document.visibilityState !== 'visible') {
      void revealMainAfterPaint(false)
        .then(() => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())))
        .then(sendRequest)
        .catch(reportPetTransitionError);
      return;
    }
    sendRequest();
  }, []);
  petRequestStreamRef.current = handleRequestStream;

  /** "Parar de assistir": para de receber a live e libera o slot da grade. */
  const handleStreamRemoved = useCallback((peerId: string) => {
    requestedSharersRef.current.delete(peerId);
    // O tile some da grade de vez: o App deixa de ter a stream.
    unwatchedRef.current.add(peerId);
    setStreams((prev) => {
      const next = prev.filter((s) => s.peerId !== peerId);
      streamsRef.current = next;
      return next;
    });
    rtcRef.current?.stopReceiving(peerId);
    setStreamLimitNotice(null);
  }, []);

  // ── Handler de mensagens do servidor ──
  // `roomGeneration` pertence à conexão que entregou a mensagem: uma conexão
  // antiga mantém a geração antiga mesmo se outra sala já foi confirmada.
  const handleSignalMessage = useCallback((msg: ServerMessage, roomGeneration: PetRoomGenerationSource = petRoomGenerationRef) => {
    // Antes do repasse abaixo: o codificador da sala antiga não pode oferecer a tela a quem está na nova.
    if (msg.type === 'room-created' || msg.type === 'room-joined') endShareOnRoomChangeRef.current(msg.code);
    // Host nativo: repassa offer/answer/ICE, peers e pedidos de stream ao Rust (app_bridge).
    if (nativeActiveRef.current && isNativeHostSignal(msg)) {
      void invoke('push_native_signal', { message: JSON.stringify(msg) });
    }
    switch (msg.type) {
      case 'room-created': {
        desktopAutoRoomStartedRef.current = false;
        setDiscordEntry(false);
        const createdNick = msg.nickname?.trim() || nickRef.current;
        nickRef.current = createdNick;
        setNickname(createdNick);
        const selfPeer: PeerInfo = {
          id: msg.peerId,
          nickname: nickRef.current,
          isSharing: false,
          isDesktop: isNativeStreamDesktop(),
          avatarUrl: peerAvatarSrc(msg.avatarUrl) ?? roomIdentity(createdNick).avatarUrl,
          micMuted: true,
          camOn: false,
          speaking: false,
        };
        setRoomCode(msg.code);
        setRoomPrivate(Boolean(msg.isPrivate || msg.hasPassword || pendingSecretRef.current));
        setRoomOwner(true);
        setMyPeerId(msg.peerId);
        setPeers([selfPeer]);
        setScreen('room');
        setError(null);
        setConnecting(false);
        applyPetRoomActivation({ type: 'room-confirmed', roomCode: msg.code });
        roomGeneration.current = petRoomGenerationRef.current;
        rtcRef.current?.setMyPeerId(msg.peerId);
        rtcRef.current?.syncRoomCommsPeers([]);
        saveRoomSession({ code: msg.code, nickname: nickRef.current, wasSharing: false, savedAt: Date.now() });
        if (isTauriDesktop()) void emitTo('pet', 'telinha-pet-connection-state', { reconnecting: false }).catch(() => {});
        if (isTauriDesktop()) void emitTo('pet', 'telinha-pet-room-state', {
          active: true,
          discordRoom: false,
          generation: petRoomGenerationRef.current,
          participants: [{ id: msg.peerId, nickname: nickRef.current, status: 'idle', isSelf: true }],
        });
        if (isTauriDesktop() && pendingPetActionRef.current) {
          const action = pendingPetActionRef.current;
          pendingPetActionRef.current = null;
          if (action === 'share') window.setTimeout(() => {
            if (isLinuxDesktop() && nativeUnavailableRef.current) setShowSettings(true);
            else {
              setDesktopPickerMode('start');
              setShowDesktopPicker(true);
            }
            void revealPetMainWithoutResize().catch(reportPetTransitionError);
          }, 500);
          if (action === 'party') window.setTimeout(openPetPartyFromPet, 500);
        }
        if (isTauriDesktop() && pendingPetInviteRef.current) signalRef.current?.send({ type: 'create-room-invite' });
        break;
      }

      case 'room-invite-created': {
        pendingPetInviteRef.current = false;
        if (isTauriDesktop()) void emitTo('pet', 'telinha-room-invite-created', { url: msg.url });
        break;
      }

      case 'room-joined': {
        desktopAutoRoomStartedRef.current = false;
        const joinedNick = msg.nickname?.trim() || nickRef.current;
        if (joinedNick && joinedNick !== nickRef.current) {
          nickRef.current = joinedNick;
          setNickname(joinedNick);
        }
        const selfJoined: PeerInfo = {
          id: msg.peerId,
          nickname: joinedNick,
          isSharing: false,
          isDesktop: isNativeStreamDesktop(),
          avatarUrl: peerAvatarSrc(msg.avatarUrl),
          micMuted: true,
          camOn: false,
          speaking: false,
          voiceChannelId: msg.voiceChannelId ?? null,
        };
        joinedCodeRef.current = msg.code;
        setRoomOwner(Boolean(msg.roomOwner));
        const peersWithSelf = (msg.peers.some((p: PeerInfo) => p.id === msg.peerId)
          ? msg.peers
          : [...msg.peers, selfJoined]).map((peer) => ({
          ...peer,
          avatarUrl: peerAvatarSrc(peer.avatarUrl),
          isSharing: peer.isSharing === true,
          isDesktop: peer.isDesktop === true,
          micMuted: peer.micMuted !== false,
          deafened: peer.deafened === true,
          camOn: peer.camOn === true,
          speaking: peer.speaking === true,
          watchingSharerId: peer.watchingSharerId ?? null,
        }));
        setRoomCode(msg.code);
        setRoomPrivate(Boolean(msg.isPrivate || pendingSecretRef.current));
        setDiscordEntry(msg.discordRoom === true);
        rememberDiscordGuild(msg.code, msg.discordGuild);
        setMyPeerId(msg.peerId);
        setPeers(peersWithSelf);
        // A fila de vagas era da conexão que caiu: pede de novo as lives que ainda estão no ar.
        openWebSeats(webBlockedSharersRef.current.filter((id) => msg.peers.some((peer) => peer.id === id && peer.isSharing)));
        setScreen('room');
        applyPetRoomActivation({ type: 'room-confirmed', roomCode: msg.code });
        roomGeneration.current = petRoomGenerationRef.current;
        if (isTauriDesktop()) void emitTo('pet', 'telinha-pet-connection-state', { reconnecting: false }).catch(() => {});
        if (isTauriDesktop()) void emitTo('pet', 'telinha-pet-room-state', {
          active: true,
          discordRoom: msg.discordRoom === true,
          generation: petRoomGenerationRef.current,
          participants: peersWithSelf.map((peer) => ({
            id: peer.id,
            nickname: peer.nickname,
            status: peer.isSharing ? 'live' : 'idle',
            isSelf: peer.id === msg.peerId,
          })),
        });
        if (isTauriDesktop() && petLockedActionRef.current === 'join-room') {
          clearPetLockedAction(false);
        }
        setError(null);
        setConnecting(false);
        rtcRef.current?.setMyPeerId(msg.peerId);

        // Entrou: um erro que chegou no meio da reconexão não pode deixar a tela de falha por cima.
        setReconnectState('idle');
        setReconnectError(null);
        // Sessão restaurada depois do F5: sai da tela de reconexão
        const restoring = restoreRef.current;
        if (restoring) {
          restoreRef.current = null;
          reconnectingRef.current = false;
          if (reconnectTimerRef.current !== null) {
            window.clearTimeout(reconnectTimerRef.current);
            reconnectTimerRef.current = null;
          }
          setReconnectState('idle');
          if (isTauriDesktop()) void emitTo('pet', 'telinha-pet-connection-state', { reconnecting: false }).catch(() => {});
          setReconnectError(null);
          setRestoredNotice(
            restoring.wasSharing
              ? 'Reconectado. Clique em Compartilhar Tela para retomar a transmissão.'
              : 'Sessão restaurada.'
          );
        }

        saveRoomSession({ code: msg.code, nickname: nickRef.current, wasSharing: false, savedAt: Date.now() });
        if (isTauriDesktop() && pendingPetActionRef.current) {
          const action = pendingPetActionRef.current;
          pendingPetActionRef.current = null;
          if (action === 'share') window.setTimeout(() => {
            if (isLinuxDesktop() && nativeUnavailableRef.current) setShowSettings(true);
            else {
              setDesktopPickerMode('start');
              setShowDesktopPicker(true);
            }
            void revealPetMainWithoutResize().catch(reportPetTransitionError);
          }, 250);
          if (action === 'party') window.setTimeout(openPetPartyFromPet, 250);
        }
        const restoredWatchPeerId = pendingPetWatchPeerRef.current;
        if (isTauriDesktop() && restoredWatchPeerId) {
          issuePetWatch(restoredWatchPeerId);
          // O alvo pendente já foi entregue; não reemite num próximo room-joined.
          pendingPetWatchPeerRef.current = null;
        }
        const restoredPartyId = pendingPetPartyIdRef.current;
        if (isTauriDesktop() && restoredPartyId) {
          pendingPetPartyIdRef.current = null;
          window.setTimeout(() => partyRef.current?.join(restoredPartyId), 250);
        }

        applyGridForSharers(msg.peers, msg.peerId);
        for (const peer of msg.peers) {
          if (peer.isSharing && peer.id !== msg.peerId) {
            unwatchedRef.current.add(peer.id);
          }
        }
        break;
      }

      case 'peer-updated': {
        if (isTauriDesktop() && msg.peer.id !== myPeerIdRef.current && msg.peer.isSharing) {
          void emitTo('pet', 'telinha-pet-alert', { type: 'activity' }).catch(() => {});
        }
        const next = { ...msg.peer, avatarUrl: peerAvatarSrc(msg.peer.avatarUrl) };
        const stayingOut = stayOutPartyIdRef.current;
        if (next.id === myPeerIdRef.current && stayingOut) {
          const seat = voiceSeatBeforePartyRef.current;
          const landed = voiceChannelsRef.current.find((channel) => channel.id === next.voiceChannelId);
          const pulledIntoEvent = (next.voiceChannelId ?? null) !== seat
            && (!landed || (landed.kind === 'party' && landed.partyId === stayingOut));
          if (pulledIntoEvent) {
            // O canal do evento pode nascer sem a pessoa passar por ele. A tela fica no canal atual.
            next.voiceChannelId = seat;
            stayOutDropHistoryRef.current = true;
            if (stayOutReturnSentRef.current !== stayingOut) {
              stayOutReturnSentRef.current = stayingOut;
              signalRef.current?.send({ type: 'voice-channel-join', channelId: seat });
            }
          }
        }
        const previous = peersRef.current.find((peer) => peer.id === next.id);
        if (previous) {
          playVoiceChannelSound(previous.voiceChannelId, next.voiceChannelId, voiceChannelsRef.current);
        }
        peersRef.current = peersRef.current.map((p) => (p.id === next.id ? { ...p, ...next } : p));
        setPeers((prev) => prev.map((p) => (p.id === next.id ? { ...p, ...next } : p)));
        const me = peersRef.current.find((peer) => peer.id === myPeerIdRef.current);
        if (next.id !== myPeerIdRef.current && next.isSharing && !viewerCanWatchStream(next, me?.voiceChannelId)) {
          setStreamPreviews((prev) => {
            if (!(next.id in prev)) return prev;
            const rest = { ...prev };
            delete rest[next.id];
            return rest;
          });
        }
        if (next.id === myPeerIdRef.current) {
          const nick = next.nickname?.trim();
          if (nick) {
            nickRef.current = nick;
            setNickname(nick);
          }
        }
        break;
      }

      case 'peer-joined': {
        const arrived: PeerInfo = {
          ...msg.peer,
          avatarUrl: peerAvatarSrc(msg.peer.avatarUrl),
          isSharing: msg.peer.isSharing === true,
          isDesktop: msg.peer.isDesktop === true,
          micMuted: msg.peer.micMuted !== false,
          deafened: msg.peer.deafened === true,
          camOn: msg.peer.camOn === true,
          speaking: msg.peer.speaking === true,
          watchingSharerId: msg.peer.watchingSharerId ?? null,
        };
        peersRef.current = peersRef.current.some((p) => p.id === arrived.id)
          ? peersRef.current.map((p) => (p.id === arrived.id ? { ...p, ...arrived } : p))
          : [...peersRef.current, arrived];
        setPeers((prev) => {
          if (prev.some((p) => p.id === arrived.id)) {
            return prev.map((p) => (p.id === arrived.id ? { ...p, ...arrived } : p));
          }
          return [...prev, arrived];
        });
        break;
      }

      case 'peer-comms-state': {
        peersRef.current = peersRef.current.map((p) => (p.id === msg.peerId ? {
          ...p,
          micMuted: msg.micMuted,
          deafened: msg.deafened === true,
          camOn: msg.camOn,
          speaking: msg.speaking,
        } : p));
        setPeers((prev) => prev.map((p) => (p.id === msg.peerId ? {
          ...p,
          micMuted: msg.micMuted,
          deafened: msg.deafened === true,
          camOn: msg.camOn,
          speaking: msg.speaking,
        } : p)));
        break;
      }

      case 'peer-left': {
        const gone = peersRef.current.find((peer) => peer.id === msg.peerId);
        if (gone) playVoiceChannelSound(gone.voiceChannelId, null, voiceChannelsRef.current);
        peersRef.current = peersRef.current.filter(p => p.id !== msg.peerId);
        if (isTauriDesktop() && peersRef.current.length === 1 && screenRef.current === 'room') {
          emitPetSad(capturePetRoomGeneration(roomGeneration));
        }
        applyGridForSharers(peersRef.current, myPeerIdRef.current);
        setPeers(prev => prev.filter(p => p.id !== msg.peerId));
        setStreams(prev => prev.filter(s => s.peerId !== msg.peerId));
        requestedSharersRef.current.delete(msg.peerId);
        unwatchedRef.current.delete(msg.peerId);
        setStreamPreviews((prev) => {
          if (!(msg.peerId in prev)) return prev;
          const next = { ...prev };
          delete next[msg.peerId];
          return next;
        });
        break;
      }

      case 'sharing-started': {
        const audience = msg.audience === 'channel' ? 'channel' : msg.audience === 'room' ? 'room' : undefined;
        peersRef.current = peersRef.current.map(p => p.id === msg.peerId ? { ...p, isSharing: true, ...(audience ? { streamAudience: audience } : {}) } : p);
        applyGridForSharers(peersRef.current, myPeerIdRef.current);
        setPeers(prev =>
          prev.map(p => p.id === msg.peerId ? { ...p, isSharing: true, ...(audience ? { streamAudience: audience } : {}) } : p)
        );
        if (msg.peerId !== myPeerIdRef.current) {
          unwatchedRef.current.add(msg.peerId);
          const me = peersRef.current.find((peer) => peer.id === myPeerIdRef.current);
          const sharer = peersRef.current.find((peer) => peer.id === msg.peerId);
          if (sharer && !viewerCanWatchStream(sharer, me?.voiceChannelId)) {
            setStreamPreviews((prev) => {
              if (!(msg.peerId in prev)) return prev;
              const rest = { ...prev };
              delete rest[msg.peerId];
              return rest;
            });
          }
        }
        if (!isTauriDesktop() || !loadPetSettings().visible) playSound('stream-started');
        break;
      }

      case 'sharing-stopped':
        peersRef.current = peersRef.current.map(p => p.id === msg.peerId ? { ...p, isSharing: false } : p);
        applyGridForSharers(peersRef.current, myPeerIdRef.current);
        setPeers(prev =>
          prev.map(p => p.id === msg.peerId ? { ...p, isSharing: false } : p)
        );
        setStreams(prev => prev.filter(s => s.peerId !== msg.peerId));
        requestedSharersRef.current.delete(msg.peerId);
        unwatchedRef.current.delete(msg.peerId);
        setWebBlockedSharers((prev) => prev.filter((id) => id !== msg.peerId));
        setWebLimitNotice((prev) => (prev?.sharerId === msg.peerId ? null : prev));
        setStreamPreviews((prev) => {
          if (!(msg.peerId in prev)) return prev;
          const next = { ...prev };
          delete next[msg.peerId];
          return next;
        });
        break;

      case 'stream-web-ready':
        // Quem desistiu com o aviso a caminho não volta para a live.
        if (webBlockedSharersRef.current.includes(msg.sharerId)) openWebSeats([msg.sharerId]);
        break;

      case 'stream-web-limit': {
        setWebBlockedSharers((prev) => (prev.includes(msg.sharerId) ? prev : [...prev, msg.sharerId]));
        watchedSharerIdsRef.current.delete(msg.sharerId);
        requestedSharersRef.current.delete(msg.sharerId);
        unwatchedRef.current.add(msg.sharerId);
        setStreams((prev) => {
          const next = prev.filter((s) => s.peerId !== msg.sharerId);
          streamsRef.current = next;
          return next;
        });
        rtcRef.current?.stopReceiving(msg.sharerId);
        setWebLimitNotice({ sharerId: msg.sharerId, message: msg.message });
        break;
      }

      case 'stream-preview': {
        const sharer = peersRef.current.find((p) => p.id === msg.from);
        if (!sharer?.isSharing) break;
        const me = peersRef.current.find((peer) => peer.id === myPeerIdRef.current);
        if (msg.from !== myPeerIdRef.current && !viewerCanWatchStream(sharer, me?.voiceChannelId)) break;
        setStreamPreviews((prev) => ({
          ...prev,
          [msg.from]: {
            peerId: msg.from,
            dataUrl: msg.dataUrl,
            width: msg.width,
            height: msg.height,
            fps: msg.fps ?? null,
          },
        }));
        break;
      }

      case 'room-kicked': {
        emitPetSad(capturePetRoomGeneration(roomGeneration));
        const wait = msg.minutes > 0 ? ` Você pode voltar em ${kickWaitLabel(msg.minutes)}.` : '';
        roomKickedRef.current(`${msg.by ?? 'O dono da sala'} removeu você da sala.${wait}`);
        break;
      }

      case 'left-room':
        applyPetRoomActivation({ type: 'room-exited' });
        if (isTauriDesktop()) void emitTo('pet', 'telinha-pet-room-state', { active: false, discordRoom: false, participants: [] }).catch(() => {});
        // A saída explícita já limpou tudo antes desta resposta chegar: repetir o
        // reset não pode reabrir a Home nem rearmar criação de sala.
        if (screenRef.current !== 'home' || roomCodeRef.current) resetRoom();
        break;

      case 'room-notice': {
        const entry: ChatMessage = {
          id: msg.id,
          from: msg.from,
          nickname: msg.nickname,
          text: msg.text,
          ts: msg.ts,
          clientId: msg.clientId,
          notice: msg.notice,
        };
        setChatMessages((prev) => appendChat(prev, entry));
        break;
      }

      case 'chat-message': {
        const entry: ChatMessage = {
          id: `srv-${msg.from}-${msg.ts}`,
          from: msg.from,
          nickname: msg.nickname,
          text: msg.text,
          ts: msg.ts,
          clientId: msg.clientId,
          avatarUrl: peerAvatarSrc(msg.avatarUrl),
          imageDataUrl: msg.imageDataUrl,
          attachment: msg.attachment,
          channelId: msg.channelId,
        };
        // O broadcast não devolve `id`: a mensagem otimista é casada por
        // from + ts + text e substituída pelo eco do servidor. O casamento é
        // feito antes de mexer na lista para cancelar o timer de "sem eco".
        const optimistic = findOptimisticIndex(chatMessagesRef.current, entry);
        if (optimistic !== -1) {
          clearChatPendingTimer(
            chatPendingTimersRef.current,
            chatMessagesRef.current[optimistic].id
          );
        }
        setChatMessages((prev) => {
          const index = findOptimisticIndex(prev, entry);
          if (index === -1) return appendChat(prev, entry);
          const next = [...prev];
          next[index] = { ...entry, id: next[index].id, channelId: entry.channelId ?? next[index].channelId };
          return next;
        });
        // Mensagem chegando com o painel fechado conta como não lida
        // (a própria mensagem já está na tela: não conta).
        // A identidade usa o clientId: depois do F5 o peerId mudou, mas o
        // clientId continua o mesmo.
        const isMine = isOwnMessage(entry, {
          clientId: myClientIdRef.current,
          peerId: myPeerIdRef.current,
          nickname: nickRef.current,
        });
        const mainChatVisible = !isTauriDesktop()
          ? chatOpenRef.current
          : (chatOpenRef.current && document.hasFocus());
        if (!mainChatVisible && !petChatFocusedRef.current && !isMine) {
          setChatUnread((count) => count + 1);
        }
        if (isTauriDesktop() && !isMine) {
          void emitTo('pet', 'telinha-pet-alert', {
            type: 'message',
            showAlert: !(petChatOpenRef.current && petChatFocusedRef.current),
          }).catch(() => {});
        }
        // O som da mensagem de OUTREM toca mesmo com o chat aberto e em foco
        // (decisão do Cleber): em volume baixo. A própria nunca toca.
        if (!isMine && (!isTauriDesktop() || !loadPetSettings().visible)) {
          playSound('message');
        }
        break;
      }

      case 'chat-history': {
        // Histórico do canal de voz atual. Fora de um canal a lista vem vazia.
        // Sem "Iniciar agora", o servidor antigo manda o histórico do canal novo antes de devolver a pessoa.
        if (stayOutDropHistoryRef.current) {
          stayOutDropHistoryRef.current = false;
          break;
        }
        const incoming = msg.messages.slice(-CHAT_HISTORY_MAX).map((message) => ({
          ...message,
          avatarUrl: peerAvatarSrc(message.avatarUrl),
        }));
        setChatMessages((prev) => {
          // O servidor não sabe dos downloads: reconectar não pode apagar "Baixado" nem o progresso.
          const local = new Map(prev.flatMap((message) => (message.attachment ? [[message.attachment.fileId, message] as const] : [])));
          const kept = incoming.map((message) => {
            const known = message.attachment && local.get(message.attachment.fileId);
            if (!known) return message;
            const { downloadActive, downloadProgress, downloadError, downloadDone, downloadPath } = known;
            return { ...message, downloadActive, downloadProgress, downloadError, downloadDone, downloadPath };
          });
          return mergeChatHistory(prev, kept, msg.channelId);
        });
        break;
      }

      case 'voice-channels': {
        const channels = Array.isArray(msg.channels) ? msg.channels : [];
        voiceChannelsRef.current = channels;
        setVoiceChannels(channels);
        break;
      }

      case 'stream-channel-blocked': {
        watchedSharerIdsRef.current.delete(msg.sharerId);
        requestedSharersRef.current.delete(msg.sharerId);
        unwatchedRef.current.add(msg.sharerId);
        setStreams((prev) => {
          const next = prev.filter((stream) => stream.peerId !== msg.sharerId);
          streamsRef.current = next;
          return next;
        });
        rtcRef.current?.stopReceiving(msg.sharerId);
        setStreamLimitNotice(msg.message);
        break;
      }

      case 'discord-follow-room': {
        // O canal de voz mudou (ou o modo acabou de ligar): a sala acompanha. Sair do canal já tira o app
        // da sala pelo servidor; aqui só entra. A saída manual vale até o canal mudar.
        if (manualDisconnectedRef.current && msg.code && followSuppressedRef.current !== msg.code) {
          manualDisconnectedRef.current = false;
        }
        if (followSuppressedRef.current && followSuppressedRef.current !== msg.code) followSuppressedRef.current = null;
        // "Sincronizar" pendente: a resposta é um pedido explícito da pessoa (zera o ref ao responder).
        const requested = discordSyncRef.current !== null;
        const previousTarget = followTargetRef.current;
        followTargetRef.current = msg.code ?? null;
        setFollowTarget(followTargetRef.current);
        rememberDiscordGuild(msg.code, msg.discordGuild);
        discordSyncRef.current?.(msg.code ? 'ok' : 'no-call');
        void emitTo('pet', 'telinha-discord-call-state', { active: Boolean(msg.code) }).catch(() => {});
        // Em sala temporária a oferta é um botão; o som toca só na primeira vez que esse canal aparece.
        const offer = discordOffer({
          enabled: discordFollowRef.current,
          code: msg.code ?? null,
          inRoom: screenRef.current === 'room',
          temporaryRoom: !discordEntryRef.current,
          currentCode: roomCodeRef.current,
        });
        if (offer && !requested && offer !== previousTarget && offer !== followSuppressedRef.current) playSound('discord-offer');
        if (shouldFollowJoin({
          enabled: discordFollowRef.current,
          code: msg.code,
          inRoom: screenRef.current === 'room',
          temporaryRoom: !discordEntryRef.current,
          requested,
          currentCode: roomCodeRef.current,
          suppressedCode: followSuppressedRef.current,
        }) && msg.code) {
          followedCodeRef.current = msg.code;
          discordSessionRef.current = readDiscordSessionToken();
          joinLinkRef.current(msg.code, null, null);
        } else if (!msg.code) {
          followedCodeRef.current = null;
        }
        break;
      }

      case 'presence-stats':
        if (Number.isFinite(msg.total) && Number.isFinite(msg.web) && Number.isFinite(msg.desktop)) {
          setOnlineNow({ total: msg.total, web: msg.web, desktop: msg.desktop });
        }
        break;

      case 'error':
        // Erros da watch party ficam com o controlador dela; não derrubam a sala.
        if (msg.code?.startsWith('party-')) break;
        // A recusa da sincronização fica no botão dela; não derruba a sala.
        if (discordSyncRef.current && /discord/i.test(msg.message)) {
          discordSyncRef.current('failed');
          break;
        }
        desktopAutoRoomStartedRef.current = false;
        if (pendingPetInviteRef.current && isTauriDesktop()) {
          pendingPetInviteRef.current = false;
          void emitTo('pet', 'telinha-room-invite-error', { message: msg.message });
        }
        pendingPetActionRef.current = null;
        if (msg.code === 'UPDATE_REQUIRED' && isTauriDesktop()) {
          requireDesktopUpdateRef.current();
          setConnecting(false);
          joinedCodeRef.current = null;
          if (reconnectTimerRef.current !== null) {
            window.clearTimeout(reconnectTimerRef.current);
            reconnectTimerRef.current = null;
          }
          reconnectingRef.current = false;
          setReconnectState('idle');
          break;
        }
        if (reconnectingRef.current) {
          // A reconexão falhou. Só descartamos a sessão salva quando o servidor
          // confirma explicitamente que a sala antiga não existe mais; outros
          // erros (senha, banimento, Discord) mantêm a sessão para "Tentar de novo".
          reconnectingRef.current = false;
          restoreRef.current = null;
          joinedCodeRef.current = null;
          if (reconnectTimerRef.current !== null) {
            window.clearTimeout(reconnectTimerRef.current);
            reconnectTimerRef.current = null;
          }
          const roomGone = /não encontrada|não existe|encerrada|removida/i.test(msg.message);
          if (roomGone) {
            reconnectSessionRef.current = null;
            clearRoomSession();
            if (isTauriDesktop()) {
              // No Desktop volta direto para a Home.
              // Sessão expirada não vira sala nova.
              handleCancelReconnect();
              break;
            }
          }
          setReconnectState('failed');
          setReconnectError(msg.message);
          break;
        }
        if (joinedCodeRef.current) {
          endRoomRef.current(msg.message);
          break;
        }
        if (/senha/i.test(msg.message) && autoJoinCodeRef.current) {
          // O link nunca pula a senha: o Home passa a pedi-la para esta sala.
          setLinkedCode(autoJoinCodeRef.current);
          setPasswordCode(autoJoinCodeRef.current);
        }
        setError(msg.message);
        setConnecting(false);
        break;

      case 'peer-telemetry':
      case 'relay-plan':
        break;
    }
  }, []);

  // ── Conexão e setup ──
  const ensureConnected = async (): Promise<SignalingClient> => {
    if (signalRef.current?.connected) {
      return signalRef.current;
    }

    // Já tem uma conexão subindo: espera a mesma promessa (um socket só).
    if (connectPromiseRef.current) {
      return connectPromiseRef.current;
    }

    const epoch = signalEpochRef.current;
    const pending = (async (): Promise<SignalingClient> => {
      const signal = new SignalingClient(getSignalingUrl());
      signal.onDrop(() => signalDropRef.current(signal));

      // Setup WebRTC manager
      const rtc = new WebRTCManager(signal, handleNewStream, handleStreamEnd);
      void ensureIceServers();
      rtc.startListening();
      const party = new PartyController(signal, () => myPeerIdRef.current, {
        onStayOut: (partyId) => stayOutHookRef.current(partyId),
        onEnter: (partyId) => rememberPartyJoinSeatRef.current(partyId),
        onLeave: (partyId) => restorePartyVoiceRef.current(partyId),
      });
      party.subscribe(() => setPartySnapshot(party.getSnapshot()));

      // Listen to signaling messages for room management. A geração pertence
      // à conexão: mensagens atrasadas de um socket antigo ficam com a sala dele.
      const roomGeneration = { current: petRoomGenerationRef.current };
      signal.onMessage((msg) => handleSignalMessage(msg, roomGeneration));
      // "Seguir o Discord" vale para toda conexão nova, não só para a que existia ao ligar o modo.
      if (isTauriDesktop()) signal.setDiscordVoiceState(discordFollowMessage(discordFollowRef.current, readDiscordSessionToken()));

      const opening = { signal, since: Date.now() };
      openingSignalRef.current = opening;
      try {
        await signal.connect();
      } catch (cause) {
        rtc.destroy();
        party.destroy();
        throw cause;
      } finally {
        if (openingSignalRef.current === opening) openingSignalRef.current = null;
      }

      // A conexão pode ter sido derrubada enquanto conectava (ex.: resetRoom):
      // nesse caso ela não vale mais.
      if (epoch !== signalEpochRef.current || !signal.connected) {
        rtc.destroy();
        party.destroy();
        signal.disconnect();
        throw new Error('conexão encerrada antes de ficar pronta');
      }

      signalRef.current = signal;
      rtcRef.current = rtc;
      partyRef.current = party;

      return signal;
    })();

    connectPromiseRef.current = pending;
    try {
      return await pending;
    } finally {
      if (connectPromiseRef.current === pending) connectPromiseRef.current = null;
    }
  };

  // A Home já conta como online: o mesmo socket serve para criar ou entrar depois.
  // Sair da sala derruba esse socket; connectHome abre outro para a contagem voltar.
 connectHomeRef.current = () => {
    if (homeRetryRef.current !== null) {
      window.clearTimeout(homeRetryRef.current);
      homeRetryRef.current = null;
    }
    // Nenhuma sala é criada aqui: criar/entrar é sempre uma ação explícita.
    ensureConnected().catch(() => {
      if (!homeMountedRef.current) return;
      if (isTauriDesktop() && !manualDisconnectedRef.current) {
        void emitTo('pet', 'telinha-pet-connection-state', { reconnecting: true }).catch(() => {});
      }
      homeRetryRef.current = window.setTimeout(() => {
        homeRetryRef.current = null;
        connectHomeRef.current();
      }, 3000);
    });
  };

  useEffect(() => {
    homeMountedRef.current = true;
    connectHomeRef.current();
    return () => {
      homeMountedRef.current = false;
      if (homeRetryRef.current !== null) {
        window.clearTimeout(homeRetryRef.current);
        homeRetryRef.current = null;
      }
    };
  }, []);

  // ── Ações ──
  const handleCreateRoom = async (localNick: string, password?: string) => {
    const { nickname: nick, avatarUrl } = roomIdentity(localNick);
    manualDisconnectedRef.current = false;
    desktopAutoRoomStartedRef.current = true;
    setError(null);
    setConnecting(true);
    setNickname(nick);
    pendingSecretRef.current = Boolean(password);
    roomSecretRef.current = password ?? '';

    try {
      const signal = await ensureConnected();
      signal.send({
        type: 'create-room',
        nickname: nick,
        password,
        isDesktop: isNativeStreamDesktop(),
        clientVersion: __DESKTOP_VERSION__,
        clientId: myClientIdRef.current || undefined,
        ...(discordSessionRef.current ? { discordSession: discordSessionRef.current } : {}),
        ...(avatarUrl ? { avatarUrl } : {}),
      });
    } catch (err) {
      desktopAutoRoomStartedRef.current = false;
      setError('Não foi possível conectar ao servidor. Verifique se o servidor está rodando.');
      setConnecting(false);
    }
  };

  const handleJoinRoom = async (code: string, localNick: string, password?: string, ticket?: string | null) => {
    const { nickname: nick, avatarUrl } = roomIdentity(localNick);
    // Entrar em outra sala por escolha também pausa o "seguir" (a entrada do próprio modo usa o código dele).
    if (followTargetRef.current && followTargetRef.current !== code.toUpperCase()) followSuppressedRef.current = followTargetRef.current;
    setError(null);
    setConnecting(true);
    setNickname(nick);
    nickRef.current = nick;
    pendingSecretRef.current = Boolean(password);
    roomSecretRef.current = password ?? '';

    try {
      const signal = await ensureConnected();
      signal.send({
        type: 'join-room',
        code,
        nickname: nick,
        password,
        isDesktop: isNativeStreamDesktop(),
        clientVersion: __DESKTOP_VERSION__,
        ...(myClientIdRef.current ? { clientId: myClientIdRef.current } : {}),
        ...(ticket ? { ticket } : {}),
        ...(discordSessionRef.current ? { discordSession: discordSessionRef.current } : {}),
        ...(avatarUrl ? { avatarUrl } : {}),
      });
    } catch (err) {
      setError('Não foi possível conectar ao servidor. Verifique se o servidor está rodando.');
      setConnecting(false);
    }
  };

  const handlePetJoinRoom = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPetJoinRoomError(null);
    const raw = petJoinRoomInput.trim();
    let code: string | null = null;
    let token: string | null = null;
    try {
      const url = new URL(raw);
      code = url.searchParams.get('room') || url.searchParams.get('sala') || url.searchParams.get('code');
      token = url.pathname.match(/^\/invite\/([A-Za-z0-9_-]{32,64})\/?$/)?.[1] ?? null;
    } catch {
      // Campo pode conter apenas o código ou uma mensagem com link.
    }
    if (token) {
      try {
        const session = readDiscordSessionToken();
        const response = await fetch(new URL(`/api/invite/${token}`, getSignalingHttpOrigin()), {
          method: 'POST',
          headers: session ? { Authorization: `Bearer ${session}` } : {},
        });
        const data = await response.json() as { code?: string; error?: string };
        if (!response.ok || !data.code) throw new Error(data.error || 'Não foi possível usar este convite.');
        code = data.code;
      } catch (cause) {
        setPetJoinRoomError(cause instanceof Error ? cause.message : 'Não foi possível validar o convite.');
        return;
      }
    }
    code = normalizeRoomCode(code ? codeFromPastedText(code) ?? code : codeFromPastedText(raw) ?? '');
    if (!code) {
      setPetJoinRoomError('Informe um código de 6 letras ou um link válido da sala.');
      return;
    }
    const nick = loadProfile()?.nickname?.trim() || `Visitante ${Math.floor(1000 + Math.random() * 9000)}`;
    if (!loadProfile()) saveProfile(nick);
    await handleJoinRoom(code, nick, petJoinRoomPassword.trim() || undefined);
  };

  const handleRetryNative = useCallback(() => {
    clearNativeFallbackFlag();
    setShowSettings(false);
    setDesktopPickerMode('start');
    setShowDesktopPicker(true);
  }, [clearNativeFallbackFlag]);

  const handleOpenSettings = () => {
    if (isTauriDesktop() && !nativeUnavailableRef.current) {
      setError(null);
      setDesktopPickerMode('start');
      setShowDesktopPicker(true);
      return;
    }
    const support = detectScreenShareSupport(readScreenShareEnvironment());
    if (!support.supported) {
      setError(support.message);
      return;
    }
    setError(null);
    if (webShareNeedsDesktopPrompt({
      // No app, só chega aqui quando o encoder de hardware não abriu: nada de sugerir o app.
      isDesktopApp: isNativeStreamDesktop(),
      peers: peersRef.current,
      myPeerId: myPeerIdRef.current,
    })) {
      // O app de Linux não repassa: vale o limite de qualidade, sem oferecer o app de Windows.
      if (isLinuxDesktop()) handleContinueInBrowser();
      else setShowDesktopPrompt(true);
      return;
    }
    setShowSettings(true);
  };

  const handleProfileSettingsSave = useCallback((settings: BotecaoSettings) => {
    // Com o Discord conectado, o perfil local fica guardado e não vai para a sala.
    const discord = peekDiscordProfile();
    const localNick = (settings.displayName || nickname).trim();
    const localAvatar =
      settings.avatarUrl && peerAvatarSrc(settings.avatarUrl) ? settings.avatarUrl : undefined;
    if (!discord) saveProfile(localNick, localAvatar ?? null);
    const identity = resolveIdentity(discord, { nickname: localNick, avatarUrl: localAvatar });
    const nick = identity.nickname;
    const avatarUrl = identity.avatarUrl ?? null;
    nickRef.current = nick;
    setNickname(nick);
    setDiscordFollow(settings.discordFollow);
    setSidebarExpanded(settings.sidebarExpanded);
    // No Linux a barra é sempre a do sistema: no Wayland o app não move a própria janela.
    if (isNativeStreamDesktop()) {
      setNativeTitlebar(settings.titlebar === 'native');
      void invoke('set_native_titlebar', { native: settings.titlebar === 'native' }).catch(() => {});
    }
    rtcRef.current?.updateRoomProfile({ nickname: nick, avatarUrl });
    const patch = { nickname: nick, avatarUrl: avatarUrl ?? undefined };
    peersRef.current = peersRef.current.map((p) =>
      p.id === myPeerIdRef.current ? { ...p, ...patch } : p,
    );
    setPeers((prev) => prev.map((p) => (p.id === myPeerIdRef.current ? { ...p, ...patch } : p)));
    rtcRef.current?.reloadRoomCommsSettings();
    // Live nativa no ar: a resolução nova vale já no próximo quadro, sem reiniciar.
    if (nativeActiveRef.current) {
      const quality = captureQualityFromSettings(settings.resolution);
      if (quality !== streamResolutionRef.current) {
        void invoke('set_native_resolution', { targetHeight: nativeTargetHeight(quality) }).then(() => {
          streamResolutionRef.current = quality;
          setStreamResolution(quality);
        }).catch(() => {
          setStreamerNotice('Não foi possível mudar a resolução. A transmissão continua como estava.');
        });
      }
    }
  }, [nickname]);

  const roomCommsSnapshot = useMemo((): RoomCommsSnapshot => {
    void commsRevision;
    return rtcRef.current?.getRoomCommsSnapshot() ?? {
      micMuted: true,
      deafened: false,
      camOn: false,
      speaking: false,
      pttEnabled: false,
      pttActive: false,
      localCamStream: null,
      remoteCamStreams: {},
      remoteCommsState: {},
      peerVoiceVolumes: {},
      attenuationFactor: 1,
      peerRtt: {},
    };
  }, [commsRevision]);

  useEffect(() => {
    if (screen !== 'room') return;
    const rtc = rtcRef.current;
    if (!rtc) return;
    return rtc.subscribeRoomComms(() => {
      setCommsRevision((n) => n + 1);
      const snap = rtc.getRoomCommsSnapshot();
      const id = myPeerIdRef.current;
      if (!id) return;
      peersRef.current = peersRef.current.map((p) => (p.id === id ? {
        ...p,
        micMuted: snap.micMuted,
        deafened: snap.deafened,
        camOn: snap.camOn,
        speaking: snap.speaking,
      } : p));
      setPeers((prev) => prev.map((p) => (p.id === id ? {
        ...p,
        micMuted: snap.micMuted,
        deafened: snap.deafened,
        camOn: snap.camOn,
        speaking: snap.speaking,
      } : p)));
    });
  }, [screen, myPeerId]);

  const handleContinueInBrowser = () => {
    browserLimitAcceptedRef.current = true;
    webQualityLimitedRef.current = true;
    setWebQualityLimited(true);
    setShowDesktopPrompt(false);
    setShowSettings(true);
  };

  /**
   * Liga o `onended` da faixa de vídeo local: quando a pessoa encerra a
   * captura pelo navegador, a sala volta ao estado sem transmissão.
   *
   * Serve tanto para a captura inicial quanto para a troca de fonte: nos dois
   * casos a faixa nova precisa derrubar a sala quando o navegador a mata.
   */
  const attachLocalTrackHandlers = useCallback((stream: MediaStream) => {
    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack) return;
    const prior = videoTrack.onended;
    videoTrack.onended = (event) => {
      if (typeof prior === 'function') prior.call(videoTrack, event);
      // O encerramento pelo seletor do navegador precisa fechar os sender links
      // e publicar stop-sharing, como no botão da barra.
      rtcRef.current?.stopScreenShare();
      setLocalStream(null);
      setIsSharing(false);
      isSharingRef.current = false;
      setAudioNotice(null);
      setPeers(prev => prev.map(p => p.id === myPeerId ? { ...p, isSharing: false } : p));
      if (roomCode) {
        saveRoomSession({ code: roomCode, nickname, wasSharing: false, savedAt: Date.now() });
      }
    };
  }, [myPeerId, nickname, roomCode]);

  const handleStartSharing = async (config?: StreamConfig, prepared?: MediaStream) => {
    const petActionStarted = petCaptureActionRef.current;
    if (!petActionStarted) {
      setShowSettings(false);
      setShowDesktopPicker(false);
    }
    const shareAudience = config?.audience === 'channel' ? 'channel' : 'room';
    rtcRef.current?.setShareAudience(shareAudience);
    const capped = config
      ? clampWebPreset(config.resolution, config.frameRate, webQualityLimitedRef.current)
      : null;
    const shareConfig = config && capped
      ? { ...config, resolution: capped.resolution, frameRate: capped.frameRate }
      : config;
    try {
      const rtc = rtcRef.current;
      if (!rtc) {
        prepared?.getTracks().forEach((track) => track.stop());
        setShowSettings(false);
        setShowDesktopPicker(false);
        petCaptureActionRef.current = false;
        if (petActionStarted) clearPetLockedAction(true);
        return;
      }
      const stream = await rtc.startScreenShare(shareConfig, prepared);
      if (stream) {
        setLocalStream(stream);
        setIsSharing(true);
        setAudioNotice(rtc.getAudioNotice() ?? null);
        // Transmitindo: nenhum aviso de cancelamento na tela.
        // A resolução inicial é a escolhida no StreamSettings.
        setStreamResolution(shareConfig?.resolution ?? '1080');
        streamResolutionRef.current = shareConfig?.resolution ?? '1080';
        setStreamFrameRate(shareConfig?.frameRate ?? 30);
        streamFrameRateRef.current = shareConfig?.frameRate ?? 30;
        if (!readNativePipelineError()) {
          setStreamerNotice(null);
        }

        // Atualiza o próprio peer na lista
        setPeers(prev => prev.map(p => p.id === myPeerId ? { ...p, isSharing: true, streamAudience: shareAudience } : p));
        if (roomCode) {
          saveRoomSession({ code: roomCode, nickname, wasSharing: true, savedAt: Date.now() });
        }

        attachLocalTrackHandlers(stream);
        setShowSettings(false);
        setShowDesktopPicker(false);
        returnToPetAfterCapture();
      } else {
        setShowSettings(false);
        setShowDesktopPicker(false);
        petCaptureActionRef.current = false;
        if (petActionStarted) clearPetLockedAction(true);
      }
    } catch (err: any) {
      prepared?.getTracks().forEach((track) => track.stop());
      setShowSettings(false);
      setShowDesktopPicker(false);
      petCaptureActionRef.current = false;
      if (petActionStarted) clearPetLockedAction(true);
      // Usuário cancelou o dialog de compartilhamento
      if (err?.name === 'ScreenShareUnsupportedError') {
        setError(err.message);
      } else if (isScreenShareCancellation(err)) {
        // O seletor nativo foi fechado sem escolher nada: nada a fazer.
      } else {
        setError('Erro ao compartilhar tela: ' + err.message);
      }
    }
  };

  const archiveNativeDiagnostics = useCallback(async (reason: string, force = false) => {
    if (!isTauriDesktop() || (!force && !isDiagnosticsRecording())) return;
    try {
      const report = await invoke<NativeStreamReport | null>('native_stream_stats');
      if (!report) return;
      const capturedAt = Date.now();
      if (!report.viewers?.length) {
        await archiveDiagnosticReport({
          kind: 'native-stream-checkpoint',
          role: 'sender',
          transmissionId: null,
          linkId: null,
          capturedAt,
          reason,
          nativeStream: sanitize(report),
        }, reason);
        return;
      }
      for (const viewer of report.viewers) {
        if (!viewer.transmissionId || !viewer.linkId) continue;
        const finalRecord = {
          kind: 'native-stream-checkpoint',
          role: 'sender',
          transmissionId: viewer.transmissionId,
          linkId: viewer.linkId,
          capturedAt,
          reason,
          nativeStream: sanitize({ ...report, viewers: [viewer] }),
        };
        await archiveDiagnosticReport(
          finalRecord,
          reason,
          `native-final:${viewer.linkId}:${capturedAt}`,
        );
      }
    } catch {
      // A pipeline may have already stopped; no final native snapshot is available.
    }
  }, []);

  useEffect(() => onDiagnosticsRecordingChange((enabled) => {
    if (!enabled && nativeActiveRef.current) {
      void trackDiagnosticArchiveTask(archiveNativeDiagnostics('coleta-desativada', true));
    }
  }), [archiveNativeDiagnostics]);

  const handleStopSharing = async () => {
    const wasNativeActive = nativeActiveRef.current;
    if (wasNativeActive) {
      await archiveNativeDiagnostics('transmissao-encerrada');
      signalRef.current?.send({ type: 'stop-sharing' });
      nativeActiveRef.current = false;
      rtcRef.current?.setNativeHost(false);
      void invoke('stop_native_transmission').catch(() => {});
    }
    setShareNotice(null);
    setShareReason(null);
    rtcRef.current?.stopScreenShare();
    setLocalStream(null);
    setIsSharing(false);
    isSharingRef.current = false;
    setAudioNotice(null);
    // Atualiza o próprio peer na lista
    setPeers(prev => prev.map(p => p.id === myPeerId ? { ...p, isSharing: false } : p));
    if (roomCode) {
      saveRoomSession({ code: roomCode, nickname, wasSharing: false, savedAt: Date.now() });
    }
  };

  // Entrou em outra sala sem passar pela saída (Discord, convite, link): sem isto a captura
  // seguia ligada na sala antiga e o app mostrava "ao vivo" na nova.
  endShareOnRoomChangeRef.current = (nextCode: string) => {
    if (!shareEndsOnRoomChange(isSharingRef.current, roomCodeRef.current, nextCode)) return;
    if (nativeActiveRef.current) {
      void trackDiagnosticArchiveTask(archiveNativeDiagnostics('troca-de-sala'));
      nativeActiveRef.current = false;
      rtcRef.current?.setNativeHost(false);
      void invoke('stop_native_transmission').catch(() => {});
    }
    setShareNotice(null);
    setShareReason(null);
    rtcRef.current?.stopScreenShare();
    setLocalStream(null);
    setIsSharing(false);
    isSharingRef.current = false;
    setAudioNotice(null);
    setRestoredNotice('Você mudou de sala e a transmissão foi encerrada.');
  };

  const handleLeaveRoom = async () => {
    // Duas saídas seguidas (botão + PET) não repetem a limpeza assíncrona.
    if (leavingRoomRef.current) return;
    leavingRoomRef.current = true;
    // Bilhete da sala que está sendo deixada, antes de qualquer reset: a
    // limpeza assíncrona pode terminar depois de outra sala já confirmada.
    const leavingGeneration = capturePetRoomGeneration(petRoomGenerationRef);
    // A saída explícita esconde o PET já, sem esperar a limpeza assíncrona.
    applyPetRoomActivation({ type: 'room-exited' });
    try {
      emitPetSad(leavingGeneration);
      // Saída manual de uma sala seguida: o modo não puxa de volta até o canal de voz mudar.
      manualDisconnectedRef.current = true;
      // Sem sala automática: um pedido explícito do PET depois da saída pode criar de novo.
      desktopAutoRoomStartedRef.current = false;
      if (followTargetRef.current) followSuppressedRef.current = followTargetRef.current;
      if (followedCodeRef.current && followedCodeRef.current === roomCodeRef.current) followSuppressedRef.current = followedCodeRef.current;
      if (nativeActiveRef.current) {
        await archiveNativeDiagnostics('sala-encerrada');
        nativeActiveRef.current = false;
        rtcRef.current?.setNativeHost(false);
        void invoke('stop_native_transmission').catch(() => {});
      }
      setShareNotice(null);
      setShareReason(null);
      signalRef.current?.send({ type: 'leave-room' });
      // A sessão salva é apagada: sair da sala encerra a reconexão automática
      clearRoomSession();
      rtcRef.current?.destroy();
      destroyParty();
      pendingPetInviteRef.current = false;
      if (isTauriDesktop()) {
        void emitTo('pet', 'telinha-pet-room-state', { active: false, discordRoom: false, participants: [] }).catch(() => {});
      }
      // Invalida bilhetes de transição em andamento e limpa ação/pendências do PET
      // (watch, party, join) sem esconder nem destruir a janela do PET.
      resetMainOverlays();
      clearPetLockedAction(false);
      resetRoom();
    } finally {
      leavingRoomRef.current = false;
    }
  };

  // Expulso: o servidor já tirou da sala, então não manda leave-room (o left-room de volta
  // limparia o aviso). Encerra a transmissão nativa e volta para o início com o motivo.
  roomKickedRef.current = (message: string) => {
    if (nativeActiveRef.current) {
      nativeActiveRef.current = false;
      rtcRef.current?.setNativeHost(false);
      void invoke('stop_native_transmission').catch(() => {});
    }
    setShareNotice(null);
    setShareReason(null);
    clearRoomSession();
    rtcRef.current?.destroy();
    destroyParty();
    resetRoom();
    setError(message);
  };

  const handleKickFromRoom = useCallback((peerId: string, minutes: number) => {
    signalRef.current?.send({ type: 'room-kick', peerId, minutes });
  }, []);

  const handleKickFromParty = useCallback((partyId: string, peerId: string, minutes: number) => {
    signalRef.current?.send({
      type: 'party-kick',
      partyId,
      peerId,
      minutes,
      ...(minutes < 0 ? { ban: true } : {}),
    });
  }, []);

  useEffect(() => {
    if (shareNotice !== NATIVE_SHARE_LABEL || !isTauriDesktop()) {
      setNativeStats(null);
      return;
    }
    let stopped = false;
    const pull = () => {
      void invoke<NativeStreamReport | null>('native_stream_stats')
        .then((report) => {
          if (!stopped) setNativeStats(report);
        })
        .catch(() => {
          if (!stopped) setNativeStats(null);
        });
    };
    pull();
    const timer = window.setInterval(pull, 1000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [shareNotice]);

  // ── Medição da live ──
  // A medição vem da própria captura: o navegador nem sempre expõe a faixa
  // capturada, e nesse caso o valor é null (a UI mostra "n/d").
  useEffect(() => startDesktopVisualPause(), []);

  useEffect(() => {
    if (!isSharing || !localStream) {
      commitMeasuredCapture({ resolution: null, frameRate: null, surface: null, notice: null });
      return;
    }
    const read = () => {
      commitMeasuredCapture({
        resolution: readMeasuredResolution(localStream),
        frameRate: readMeasuredFrameRate(localStream),
        surface: readMeasuredSurface(localStream),
        notice: readCaptureLimitNotice(localStream, streamResolution),
      });
    };
    read();
    const timer = window.setInterval(read, 1000);
    return () => window.clearInterval(timer);
  }, [isSharing, localStream, streamResolution, commitMeasuredCapture]);

  /**
   * Troca a resolução durante a live.
   *
   * O núcleo está no WebRTCManager: `setParameters` em cada conexão de
   * papel `sender` (scaleResolutionDownBy/maxBitrate/maxFramerate/
   * degradationPreference), cada uma no seu próprio try/catch, com o ABR
   * recriado no teto novo. Se NENHUMA conexão aceitar, o valor anterior
   * continua valendo — a transmissão não cai e a UI avisa.
   */
  const handleSelectResolution = useCallback(async (next: StreamResolution) => {
    if (streamerBusyRef.current) return;
    if (webQualityLimitedRef.current && (next === '1080' || next === '2160')) return;
    if (next === streamResolutionRef.current) return;

    const previous = streamResolutionRef.current;
    streamerBusyRef.current = true;
    setStreamerBusy(true);
    setStreamerNotice(null);

    const startedAt = Date.now();
    try {
      const rtc = rtcRef.current;
      // Sem WebRTC real (modo ?mock) não existe encoder para reconfigurar:
      // a seleção vale para a UI da simulação.
      const applied = rtc ? await rtc.setStreamResolution(next) : true;

      // A troca real leva alguns ms; o piso mantém "Aplicando…" legível.
      const elapsed = Date.now() - startedAt;
      if (elapsed < RESOLUTION_BUSY_MIN_MS) {
        await new Promise((resolve) => window.setTimeout(resolve, RESOLUTION_BUSY_MIN_MS - elapsed));
      }

      if (applied) {
        streamResolutionRef.current = next;
        setStreamResolution(next);
        setStreamerNotice(null);
      } else {
        streamResolutionRef.current = previous;
        setStreamResolution(previous);
        setStreamerNotice('Não foi possível mudar a resolução. A transmissão continua como estava.');
      }
    } catch {
      streamResolutionRef.current = previous;
      setStreamResolution(previous);
      setStreamerNotice('Não foi possível mudar a resolução. A transmissão continua como estava.');
    } finally {
      streamerBusyRef.current = false;
      setStreamerBusy(false);
      // A captura pode ter mudado de tamanho: relê a medição.
      setMeasuredResolution(readMeasuredResolution(localStream));
    }
  }, [localStream]);

  /**
   * Troca a taxa de quadros durante a live.
   *
   * Mesmo núcleo da resolução: `setParameters` em cada conexão de papel
   * `sender` (maxFramerate/degradationPreference). Se NENHUMA conexão aceitar,
   * o valor anterior continua valendo — a transmissão não cai.
   */
  const handleSelectFrameRate = useCallback(async (next: StreamFrameRate) => {
    if (streamerBusyRef.current) return;
    if (webQualityLimitedRef.current && next > 30) return;
    if (next === streamFrameRateRef.current) return;

    const previous = streamFrameRateRef.current;
    streamerBusyRef.current = true;
    setStreamerBusy(true);
    setStreamerNotice(null);

    const startedAt = Date.now();
    try {
      const rtc = rtcRef.current;
      // Sem WebRTC real (modo ?mock) não existe encoder para reconfigurar:
      // a seleção vale para a UI da simulação.
      const applied = rtc ? await rtc.setStreamFrameRate(next) : true;

      const elapsed = Date.now() - startedAt;
      if (elapsed < RESOLUTION_BUSY_MIN_MS) {
        await new Promise((resolve) => window.setTimeout(resolve, RESOLUTION_BUSY_MIN_MS - elapsed));
      }

      if (applied) {
        streamFrameRateRef.current = next;
        setStreamFrameRate(next);
        setStreamerNotice(null);
      } else {
        streamFrameRateRef.current = previous;
        setStreamFrameRate(previous);
        setStreamerNotice('Não foi possível mudar a taxa de quadros. A transmissão continua como estava.');
      }
    } catch {
      streamFrameRateRef.current = previous;
      setStreamFrameRate(previous);
      setStreamerNotice('Não foi possível mudar a taxa de quadros. A transmissão continua como estava.');
    } finally {
      streamerBusyRef.current = false;
      setStreamerBusy(false);
      setMeasuredFrameRate(readMeasuredFrameRate(localStream));
    }
  }, [localStream]);

  useEffect(() => {
    if (isNativeStreamDesktop()) {
      browserLimitAcceptedRef.current = false;
      webQualityLimitedRef.current = false;
      setWebQualityLimited(false);
      setShowDesktopPrompt(false);
      return;
    }
    const needsLimit = browserLimitAcceptedRef.current && webShareNeedsDesktopPrompt({
      isDesktopApp: false,
      peers,
      myPeerId,
    });
    webQualityLimitedRef.current = needsLimit;
    setWebQualityLimited(needsLimit);
    if (!webShareNeedsDesktopPrompt({ isDesktopApp: false, peers, myPeerId })) {
      setShowDesktopPrompt(false);
    }
    if (!needsLimit || !isSharing) return;
    if (streamResolutionRef.current === '1080' || streamResolutionRef.current === '2160') {
      void handleSelectResolution('720');
    }
    if (streamFrameRateRef.current > 30) {
      void handleSelectFrameRate(30);
    }
  }, [peers, myPeerId, isSharing, handleSelectResolution, handleSelectFrameRate]);

  /**
   * Troca a fonte capturada (aba, janela ou tela) durante a live.
   *
   * O seletor nativo é quem decide o que capturar: a escolha aqui é só uma
   * dica. A troca acontece por `replaceTrack` nos senders, sem renegociar —
   * os espectadores veem a nova fonte sem cair. Quando a troca não
   * acontece, a fonte atual continua valendo e o motivo real aparece na
   * faixa âmbar da barra.
   */
  const handleSwitchSource = useCallback(async (source: DisplaySource) => {
    if (isTauriDesktop() && !nativeUnavailableRef.current) {
      setDesktopPickerMode('switch');
      setShowDesktopPicker(true);
      return;
    }
    if (streamerBusyRef.current) return;
    const petActionStarted = petCaptureActionRef.current;

    streamerBusyRef.current = true;
    setStreamerBusy(true);
    setStreamerNotice(null);

    try {
      const rtc = rtcRef.current;
      if (!rtc) {
        // Sem WebRTC real (modo ?mock) não há captura para trocar.
        setStreamerNotice('A troca de fonte precisa de uma transmissão real.');
        petCaptureActionRef.current = false;
        if (petActionStarted) clearPetLockedAction(true);
        return;
      }
      const result = await rtc.switchSource(source);
      if (result.ok && result.stream) {
        setLocalStream(result.stream);
        setStreamerNotice(result.reason);
        setAudioNotice(rtc.getAudioNotice());
        attachLocalTrackHandlers(result.stream);
        setMeasuredSurface(result.surface);
        returnToPetAfterCapture();
      } else {
        setStreamerNotice(result.reason ?? 'Não foi possível trocar a fonte. A fonte atual continua valendo.');
        petCaptureActionRef.current = false;
        if (petActionStarted) clearPetLockedAction(true);
      }
    } catch (err) {
      petCaptureActionRef.current = false;
      setStreamerNotice(describeSwitchError(err));
      if (petActionStarted) clearPetLockedAction(true);
    } finally {
      streamerBusyRef.current = false;
      setStreamerBusy(false);
      setMeasuredResolution(readMeasuredResolution(localStream));
      setMeasuredFrameRate(readMeasuredFrameRate(localStream));
    }
  }, [localStream, returnToPetAfterCapture, clearPetLockedAction]);

  const handleSwitchCapture = useCallback(() => {
    if (streamerBusyRef.current) return;
    if (isTauriDesktop() && !nativeUnavailableRef.current) {
      setDesktopPickerMode('switch');
      setShowDesktopPicker(true);
      return;
    }
    void handleSwitchSource('browser');
  }, [handleSwitchSource]);

  const handleNativeSwitch = async (request: NativeShareRequest) => {
    const petActionStarted = petCaptureActionRef.current;
    try {
      const switched = await invoke<{ missingAudio?: boolean } | null>('switch_native_capture', {
        sourceId: request.sourceId,
        kind: request.kind,
        captureAudio: request.captureAudio,
      });
      nativeCaptureAudioRef.current = request.captureAudio && !switched?.missingAudio;
      if (switched?.missingAudio) setStreamerNotice(MISSING_SYSTEM_AUDIO_NOTICE);
      await invoke('set_native_resolution', { targetHeight: nativeTargetHeight(request.quality) });
      const resolution = streamConfigForShare(request).resolution;
      streamResolutionRef.current = resolution;
      setStreamResolution(resolution);
      setShowDesktopPicker(false);
      returnToPetAfterCapture();
    } catch (cause) {
      setShowDesktopPicker(false);
      petCaptureActionRef.current = false;
      setStreamerNotice(shareErrorText(cause));
      if (petActionStarted) clearPetLockedAction(true);
    }
  };

  /**
   * Sem encoder H.264 de hardware: a sessão segue pela captura do navegador (getDisplayMedia),
   * o mesmo caminho da versão web. Se o navegador recusar por falta de clique recente,
   * o próximo clique em Compartilhar já vem direto para cá.
   */
  const fallBackToBrowserCapture = async (message: string, request: NativeShareRequest) => {
    nativeActiveRef.current = false;
    markNativeFallback(message);
    rtcRef.current?.setNativeHost(false);
    setShareNotice(BROWSER_SHARE_LABEL);
    setShareReason(message.replace(/^modo-compativel:\s*/i, ''));
    setStreamerNotice(compatibleFallbackText(message));
    setShowDesktopPicker(false);
    await handleStartSharing(streamConfigForShare(request));
  };

  /** No Linux quem mostra as telas e janelas é o sistema. `null`: a pessoa cancelou lá. */
  const handlePickedStart = async (options: NativeShareRequest) => {
    const switching = desktopPickerMode === 'switch' && nativeActiveRef.current;
    let request: NativeShareRequest | null = options;
    if (isLinuxDesktop()) {
      try {
        request = await pickSystemSource(options);
      } catch (cause) {
        const message = shareErrorText(cause);
        if (switching || !isCompatibleFallback(message)) throw cause;
        await fallBackToBrowserCapture(message, options);
        return;
      }
      if (!request) return;
    }
    await (switching ? handleNativeSwitch(request) : handleNativeStart(request));
  };

  const handleNativeStart = async (request: NativeShareRequest) => {
    clearNativePipelineError();
    nativeActiveRef.current = true;
    // A transmissão nativa nasce nesta sala; o evento de fim pode chegar bem
    // depois, já com outra sala confirmada. O evento global não traz a
    // identidade da transmissão: se o bilhete anterior ainda não foi consumido,
    // mantém ele. O evento atrasado é então descartado (falso negativo), nunca
    // aceito como sendo da sala nova.
    if (nativeShareGenerationRef.current === null) {
      nativeShareGenerationRef.current = capturePetRoomGeneration(petRoomGenerationRef);
    }
    rtcRef.current?.setNativeHost(true);
    rtcRef.current?.stopScreenShare();
    setLocalStream(null);
    let missingAudio = false;
    try {
      const started = await invoke<{ missingAudio?: boolean } | null>('start_native_transmission', {
        sourceId: request.sourceId,
        kind: request.kind,
        captureAudio: request.captureAudio,
        roomCode,
        nickname: nickRef.current || nickname,
        signalUrl: getSignalingUrl(),
        password: roomSecretRef.current || null,
        clientId: myClientIdRef.current || null,
        fpsMode: request.fpsMode ?? 'auto',
        targetHeight: nativeTargetHeight(request.quality),
      });
      missingAudio = started?.missingAudio === true;
    } catch (cause) {
      let message = shareErrorText(cause);
      try {
        const rustError = await invoke<string | null>('native_pipeline_error');
        if (rustError?.trim()) {
          message = rustError.trim();
        }
      } catch {
        // invoke indisponível fora do app
      }
      noteNativePipelineError(message);
      const compatible = isCompatibleFallback(message);
      if (!compatible) {
        nativeActiveRef.current = false;
        rtcRef.current?.setNativeHost(false);
        setStreamerNotice(`Transmissão nativa falhou: ${message.replace(/^modo-compativel:\s*/i, '')}`);
        throw cause;
      }
      await fallBackToBrowserCapture(message, request);
      return;
    }
    // Ok do Rust: fecha o seletor na hora, mesmo com banner antigo de list_capture_sources.
    clearNativeFallbackFlag();
    clearNativePipelineError();
    setStreamerNotice(missingAudio ? MISSING_SYSTEM_AUDIO_NOTICE : null);
    setShareReason(null);
    setShowDesktopPicker(false);
    nativeActiveRef.current = true;
    nativeCaptureAudioRef.current = request.captureAudio && !missingAudio;
    rtcRef.current?.setNativeHost(true);
    setIsSharing(true);
    const nativeFps: StreamFrameRate = request.fpsMode === '30' ? 30 : 60;
    streamFrameRateRef.current = nativeFps;
    setStreamFrameRate(nativeFps);
    const nativeResolution = streamConfigForShare(request).resolution;
    streamResolutionRef.current = nativeResolution;
    setStreamResolution(nativeResolution);
    const shareAudience = request.audience === 'channel' ? 'channel' : 'room';
    rtcRef.current?.setShareAudience(shareAudience);
    setPeers((prev) => prev.map((peer) => peer.id === myPeerId ? { ...peer, isSharing: true, streamAudience: shareAudience } : peer));
    setShareNotice(NATIVE_SHARE_LABEL);
    if (roomCode) {
      saveRoomSession({ code: roomCode, nickname: nickRef.current || nickname, wasSharing: true, savedAt: Date.now() });
    }
    try {
      signalRef.current?.send({ type: 'start-sharing', audience: shareAudience });
      void invoke('push_native_signal', {
        message: JSON.stringify({
          type: 'room-joined',
          code: roomCode,
          peerId: myPeerIdRef.current,
          peers: peersRef.current
            .filter((p) => p.id !== myPeerIdRef.current)
            .map((p) => ({
              id: p.id,
              nickname: p.nickname,
              isSharing: p.isSharing === true,
              isDesktop: p.isDesktop === true,
            })),
        }),
      });
      for (const id of peerIdsToOffer(peersRef.current, myPeerIdRef.current)) {
        const peer = peersRef.current.find((item) => item.id === id);
        void invoke('push_native_signal', {
          message: JSON.stringify({
            type: 'stream-requested',
            from: id,
            nickname: peer?.nickname ?? '',
          }),
        });
      }
    } catch (cause) {
      console.warn('[native] transmissão iniciada; falha ao avisar a sala:', cause);
    }
    returnToPetAfterCapture();
  };

  // ── Chat da sala ──
  // A mensagem entra na tela na hora (otimista, com id local) e é reconciliada
  // quando o eco do servidor chega. O servidor descarta silenciosamente
  // mensagens enviadas com menos de 500 ms de intervalo — por isso o painel
  // trava o envio pelo mesmo tempo (ver ChatPanel).
  const scheduleChatPending = useCallback((id: string) => {
    const timer = window.setTimeout(() => {
      chatPendingTimersRef.current.delete(id);
      setChatMessages((prev) =>
        prev.map((m) => (m.id === id && m.pending ? { ...m, pending: false, failed: true } : m))
      );
    }, CHAT_ECHO_TIMEOUT_MS);
    chatPendingTimersRef.current.set(id, timer);
  }, []);

  const handleCreateVoiceChannel = useCallback((name: string) => {
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, 32);
    if (!clean) return;
    const me = peersRef.current.find((peer) => peer.id === myPeerIdRef.current);
    const current = voiceChannelsRef.current.find((channel) => channel.id === me?.voiceChannelId);
    const memberCount = peersRef.current.filter((peer) => peer.voiceChannelId === current?.id).length;
    if (current?.kind === 'voice' && memberCount <= 1) return;
    rtcRef.current?.setRoomCamEnabled(false);
    if (isMockMode()) {
      const id = `vc-mock-${voiceChannelsRef.current.length + 1}-${Date.now()}`;
      const me = peersRef.current.find((peer) => peer.id === myPeerIdRef.current);
      playVoiceChannelSound(me?.voiceChannelId, id, voiceChannelsRef.current);
      const nextPeers = peersRef.current.map((peer) => (
        peer.id === myPeerIdRef.current ? { ...peer, voiceChannelId: id } : peer
      ));
      peersRef.current = nextPeers;
      setPeers(nextPeers);
      setVoiceChannels((prev) => [...prev, { id, name: clean, kind: 'voice', ownerId: myPeerIdRef.current }]);
      setChatMessages([]);
      return;
    }
    signalRef.current?.send({ type: 'voice-channel-create', name: clean });
  }, []);

  const handleJoinVoiceChannel = useCallback((channelId: string | null) => {
    const me = peersRef.current.find((peer) => peer.id === myPeerIdRef.current);
    if ((me?.voiceChannelId ?? null) !== channelId) rtcRef.current?.setRoomCamEnabled(false);
    if (isMockMode()) {
      const me = peersRef.current.find((peer) => peer.id === myPeerIdRef.current);
      playVoiceChannelSound(me?.voiceChannelId, channelId, voiceChannelsRef.current);
      const nextPeers = peersRef.current.map((peer) => (
        peer.id === myPeerIdRef.current ? { ...peer, voiceChannelId: channelId } : peer
      ));
      peersRef.current = nextPeers;
      setPeers(nextPeers);
      setVoiceChannels((prev) => prev.filter((channel) => (
        channel.kind === 'party' || nextPeers.some((peer) => peer.voiceChannelId === channel.id)
      )));
      setChatMessages([]);
      return;
    }
    signalRef.current?.send({ type: 'voice-channel-join', channelId });
  }, []);

  const myVoiceChannelId = peers.find((peer) => peer.id === myPeerId)?.voiceChannelId ?? null;
  myVoiceChannelIdRef.current = myVoiceChannelId;
  rememberPartyJoinSeatRef.current = (partyId) => {
    const seats = seatBeforePartyJoinRef.current;
    if (seats.has(partyId)) return;
    const carry = carrySeatRef.current;
    const channelId = carry ? carry.channelId : myVoiceChannelIdRef.current;
    if (carry) carrySeatRef.current = null;
    seats.set(partyId, channelId);
  };
  restorePartyVoiceRef.current = (partyId) => {
    if (!partyId) return;
    const seats = seatBeforePartyJoinRef.current;
    if (!seats.has(partyId)) return;
    const seatBeforeJoin = seats.get(partyId) ?? null;
    seats.delete(partyId);
    const currentId = myVoiceChannelIdRef.current;
    const current = voiceChannelsRef.current.find((channel) => channel.id === currentId) ?? null;
    const eventChannel = voiceChannelsRef.current.find((channel) => channel.kind === 'party' && channel.partyId === partyId) ?? null;
    const decision = voiceSeatAfterSessionLeave({
      sessionId: partyId,
      current: current
        ? { id: current.id, kind: current.kind, partyId: current.partyId ?? null }
        : null,
      seatBeforeJoin,
      eventChannelId: eventChannel?.id ?? null,
    });
    if (decision.action === 'stay') return;
    const requested = decision.channelId;
    const target = requested
      ? voiceChannelsRef.current.find((channel) => channel.id === requested) ?? null
      : null;
    const destination = target && target.kind !== 'away' ? target.id : null;
    const ticket = { channelId: destination };
    carrySeatRef.current = ticket;
    queueMicrotask(() => {
      if (carrySeatRef.current === ticket) carrySeatRef.current = null;
    });
    // Manda mesmo se o assento local já for esse: o puxão da sessão pode estar na frente na fila.
    if (destination) {
      handleJoinVoiceChannel(destination);
      return;
    }
    // O chat da sala continua acessível; não existe mais o assento de voz “Ausente”.
  };
  stayOutHookRef.current = (partyId) => {
    // O aviso da sessão chega antes da troca de canal: este ainda é o lugar de onde a pessoa saiu.
    voiceSeatBeforePartyRef.current = myVoiceChannelIdRef.current;
    stayOutPartyIdRef.current = partyId;
    window.setTimeout(() => {
      if (stayOutPartyIdRef.current === partyId) {
        stayOutPartyIdRef.current = null;
        stayOutReturnSentRef.current = null;
        stayOutDropHistoryRef.current = false;
      }
    }, 2500);
  };
  useEffect(() => {
    const partyId = stayOutPartyIdRef.current;
    if (!partyId || isMockMode()) return;
    const channel = voiceChannels.find((item) => item.kind === 'party' && item.partyId === partyId);
    if (!channel || myVoiceChannelId !== channel.id) return;
    const back = voiceSeatBeforePartyRef.current;
    stayOutPartyIdRef.current = null;
    if (back === channel.id) return;
    signalRef.current?.send({ type: 'voice-channel-join', channelId: back });
  }, [voiceChannels, myVoiceChannelId]);
  const joinedPartyId = partySnapshot.joined ? partySnapshot.party?.partyId ?? null : null;
  const prevJoinedPartyIdRef = useRef<string | null>(null);
  useEffect(() => {
    const previous = prevJoinedPartyIdRef.current;
    prevJoinedPartyIdRef.current = joinedPartyId;
    // Expulsão e "encerrar" não passam pelo leave: esquece o assento guardado para a próxima entrada.
    if (previous && !joinedPartyId) seatBeforePartyJoinRef.current.delete(previous);
  }, [joinedPartyId]);
  const prevVoiceChannelRef = useRef<string | null | undefined>(undefined);
  // A troca de canal roda fora do ciclo do handleStopSharing (callback memoizado): sempre a versão atual.
  const stopSharingRef = useRef<() => Promise<void>>(async () => {});
  stopSharingRef.current = handleStopSharing;
  useEffect(() => {
    const previous = prevVoiceChannelRef.current;
    prevVoiceChannelRef.current = myVoiceChannelId;
    if (previous === undefined || previous === myVoiceChannelId) return;
    // A live pertence ao canal: sair dele encerra a transmissão. Trocar de canal também encerra quando
    // a live é só para o canal (o público ficou no anterior); live para a sala inteira segue.
    if (previous && isSharingRef.current) {
      const me = peersRef.current.find((peer) => peer.id === myPeerIdRef.current);
      if (myVoiceChannelId === null || me?.streamAudience === 'channel') {
        void stopSharingRef.current();
        setStreamerNotice(myVoiceChannelId === null
          ? 'Você saiu do canal de voz e a transmissão foi encerrada.'
          : 'Você trocou de canal e a transmissão, que era só para o canal anterior, foi encerrada.');
      }
    }
    rtcRef.current?.setRoomCamEnabled(false);
    setStreamPreviews((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const id of Object.keys(next)) {
        if (id === myPeerIdRef.current) continue;
        const sharer = peersRef.current.find((peer) => peer.id === id);
        if (!sharer || !viewerCanWatchStream(sharer, myVoiceChannelId)) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [myVoiceChannelId]);

  const handleRenameVoiceChannel = useCallback((channelId: string, name: string) => {
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, 32);
    if (!channelId || !clean) return;
    if (isMockMode()) {
      setVoiceChannels((prev) => prev.map((channel) => (
        channel.id === channelId && channel.kind !== 'away' ? { ...channel, name: clean } : channel
      )));
      return;
    }
    signalRef.current?.send({ type: 'voice-channel-rename', channelId, name: clean });
  }, []);

  const handleSyncChat = useCallback((channelId: string) => {
    if (!channelId || isMockMode()) return;
    signalRef.current?.send({ type: 'chat-sync', channelId });
  }, []);

  const handleSendChat = useCallback(
    (payload: ChatOutgoing, channelId?: string | null) => {
      const target = (typeof channelId === 'string' && channelId) || 'room';
      const signalPayload = buildChatSignalPayload(payload, myClientIdRef.current, target);
      if (!signalPayload) return;

      if (payload.kind === 'file') {
        pendingChatFilesRef.current.set(payload.attachment.fileId, payload.file);
        rtcRef.current?.registerChatFile(payload.attachment.fileId, payload.file);
      }

      const entry: ChatMessage = {
        id: `local-${++localChatIdRef.current}`,
        from: myPeerIdRef.current,
        nickname: nickRef.current,
        text: sanitizeChatText(payload.kind === 'text' ? payload.text : payload.text),
        ts: Date.now(),
        clientId: myClientIdRef.current,
        pending: true,
        channelId: target,
        ...(payload.kind === 'image' ? { imageDataUrl: payload.imageDataUrl } : {}),
        ...(payload.kind === 'file' ? { attachment: payload.attachment } : {}),
      };
      setChatMessages((prev) => appendChat(prev, entry));
      if (isMockMode()) {
        simulateMockChatEcho(entry, (echo) => handleSignalMessage(echo));
      } else if (signalRef.current) {
        signalRef.current.send(signalPayload);
      }
      scheduleChatPending(entry.id);
    },
    [handleSignalMessage, scheduleChatPending]
  );

  const handleDownloadChatFile = useCallback(
    async (message: ChatMessage) => {
      const attachment = message.attachment;
      if (!attachment) return;

      const me = {
        clientId: myClientIdRef.current,
        peerId: myPeerIdRef.current,
        nickname: nickRef.current,
      };
      if (isOwnMessage(message, me)) return;

      const rtc = rtcRef.current;
      if (!rtc) return;

      const updateMessage = (patch: Partial<ChatMessage>) => {
        setChatMessages((prev) => prev.map((item) => (item.attachment?.fileId === attachment.fileId ? { ...item, ...patch } : item)));
      };

      // Clique repetido (aqui e na janela do PET): o download em andamento continua valendo.
      if (activeDownloadsRef.current.has(attachment.fileId)) return;
      activeDownloadsRef.current.add(attachment.fileId);
      updateMessage({ downloadActive: true, downloadProgress: undefined, downloadError: undefined, downloadDone: false });
      try {
        const blob = await rtc.downloadChatFile(
          message.from,
          attachment,
          (pct) => updateMessage({ downloadProgress: pct }),
        );
        const path = await saveChatFile(attachment.name, blob);
        updateMessage({ downloadActive: false, downloadProgress: 100, downloadDone: true, downloadPath: path ?? undefined });
      } catch (error) {
        const cancelled = error instanceof ChatFileCancelled;
        if (!cancelled) console.warn('[chat] download falhou', error);
        updateMessage({ downloadActive: false, downloadProgress: undefined, downloadError: cancelled ? undefined : String(error) });
      } finally {
        activeDownloadsRef.current.delete(attachment.fileId);
      }
    },
    [],
  );

  const handleCancelChatDownload = useCallback((message: ChatMessage) => {
    if (message.attachment) rtcRef.current?.cancelChatFileDownload(message.attachment.fileId);
  }, []);

  /** Reenvia uma mensagem que ficou sem o eco do servidor. */
  const handleRetryChat = useCallback(
    (message: ChatMessage) => {
      let payload: ChatOutgoing | null = null;
      if (message.imageDataUrl) {
        payload = { kind: 'image', text: message.text, imageDataUrl: message.imageDataUrl };
      } else if (message.attachment) {
        const file = pendingChatFilesRef.current.get(message.attachment.fileId);
        if (file) payload = { kind: 'file', text: message.text, attachment: message.attachment, file };
      } else {
        const clean = sanitizeChatText(message.text);
        if (!clean) return;
        payload = { kind: 'text', text: clean };
      }
      if (!payload) return;
      const entry: ChatMessage = {
        id: `local-${++localChatIdRef.current}`,
        from: myPeerIdRef.current,
        nickname: nickRef.current,
        text: sanitizeChatText(message.text),
        ts: Date.now(),
        clientId: myClientIdRef.current,
        pending: true,
        ...(message.channelId ? { channelId: message.channelId } : {}),
        ...(message.imageDataUrl ? { imageDataUrl: message.imageDataUrl } : {}),
        ...(message.attachment ? { attachment: message.attachment } : {}),
      };
      setChatMessages((prev) => {
        const without = prev.filter((m) => m.id !== message.id);
        return appendChat(without, entry);
      });
      const signalPayload = buildChatSignalPayload(payload, myClientIdRef.current, message.channelId);
      if (isMockMode()) {
        simulateMockChatEcho(entry, (echo) => handleSignalMessage(echo));
      } else if (signalRef.current && signalPayload) {
        signalRef.current.send(signalPayload);
      }
      scheduleChatPending(entry.id);
    },
    [handleSignalMessage, scheduleChatPending]
  );

  // O Room avisa quando o painel de chat abre/fecha: ao abrir, zera o contador.
  const handleChatOpenChange = useCallback((open: boolean) => {
    chatOpenRef.current = open;
    if (open) setChatUnread(0);
  }, []);

  useEffect(() => {
    if (!isTauriDesktop()) return;
    const snapshot = {
      messages: chatMessages,
      peers,
      myPeerId,
      myClientId,
      nickname: nickRef.current,
      channelId: 'room',
      chatLocked: screen !== 'room',
      channelLabel: null,
      roomCode,
      unread: chatUnread,
      channels: [],
    };
    void emitTo('pet', 'telinha-pet-chat-state', { unread: chatUnread }).catch(() => {});
    void emitTo('pet-tool-chat', 'telinha-pet-chat-sync', snapshot).catch(() => {});
  }, [chatMessages, chatUnread, peers, myPeerId, myClientId, roomCode, screen]);

  useEffect(() => {
    if (!isTauriDesktop()) return;
    const stops: Array<() => void> = [];
    let cancelled = false;
    void Promise.all([
      listen<{ tool: string }>('telinha-pet-tool-ready', ({ payload }) => {
        if (payload.tool !== 'chat') return;
        petChatOpenRef.current = true;
        void emitTo('pet-tool-chat', 'telinha-pet-chat-sync', {
          messages: chatMessagesRef.current, peers: peersRef.current, myPeerId: myPeerIdRef.current,
          myClientId: myClientIdRef.current, nickname: nickRef.current, channelId: 'room',
          channelLabel: null, chatLocked: screenRef.current !== 'room', roomCode: roomCodeRef.current,
          unread: chatUnreadRef.current, channels: [],
        }).catch(() => {});
      }),
      listen<{ focused: boolean }>('telinha-pet-chat-focus', ({ payload }) => {
        petChatFocusedRef.current = payload.focused;
        if (payload.focused) setChatUnread(0);
      }),
      listen<string>('telinha-pet-tool-closed', ({ payload }) => {
        if (payload === 'chat') {
          petChatOpenRef.current = false;
          petChatFocusedRef.current = false;
        }
      }),
      listen<{ type: 'send'; payload: ChatOutgoing | { kind: 'file'; text: string; attachment: NonNullable<ChatMessage['attachment']>; fileDataUrl: string; fileName: string; fileType: string } } | { type: 'retry' | 'download' | 'cancel-download'; message: ChatMessage }>('telinha-pet-chat-action', ({ payload }) => {
        if (payload.type === 'retry' && payload.message) { handleRetryChat(payload.message); return; }
        if (payload.type === 'download' && payload.message) { void handleDownloadChatFile(payload.message); return; }
        if (payload.type === 'cancel-download' && payload.message) { handleCancelChatDownload(payload.message); return; }
        if (payload.type !== 'send' || !payload.payload) return;
        const outgoing = payload.payload;
        if (outgoing.kind === 'file' && 'fileDataUrl' in outgoing) {
          const [meta, encoded] = outgoing.fileDataUrl.split(',');
          const mime = outgoing.fileType || meta.match(/data:([^;]+)/)?.[1] || 'application/octet-stream';
          const binary = atob(encoded ?? '');
          const file = new File([Uint8Array.from(binary, (char) => char.charCodeAt(0))], outgoing.fileName || outgoing.attachment?.name || 'arquivo', { type: mime });
          handleSendChat({ kind: 'file', text: outgoing.text, attachment: outgoing.attachment, file });
        } else handleSendChat(outgoing as ChatOutgoing);
      }),
    ]).then((listeners) => { if (cancelled) listeners.forEach((stop) => stop()); else stops.push(...listeners); }).catch(() => {});
    return () => { cancelled = true; stops.forEach((stop) => stop()); };
  }, [handleSendChat, handleRetryChat, handleDownloadChatFile, handleCancelChatDownload]);

  const handleCommsAppAudioMuted = useCallback((muted: boolean) => {
    rtcRef.current?.setRoomCommsAppAudioMuted(muted);
  }, []);

  const resetRoom = () => {
    applyPetRoomActivation({ type: 'room-exited' });
    if (isTauriDesktop()) void emitTo('pet', 'telinha-pet-connection-state', { reconnecting: false }).catch(() => {});
    if (isTauriDesktop()) void emitTo('pet', 'telinha-pet-activity', { sharing: false, watchParty: false }).catch(() => {});
    setScreen('home');
    setRoomCode('');
    setRoomPrivate(false);
    setRoomOwner(false);
    pendingSecretRef.current = false;
    setMyPeerId('');
    setPeers([]);
    setStreams([]);
    setLocalStream(null);
    setIsSharing(false);
    setError(null);
    setConnecting(false);
    setChatMessages([]);
    setVoiceChannels([]);
    pendingChatFilesRef.current.clear();
    setChatUnread(0);
    setRestoredNotice(null);
    setReconnectState('idle');
    setReconnectError(null);
    setReconnectCanRetry(false);
    setStreamResolution('1080');
    streamResolutionRef.current = '1080';
    setStreamFrameRate(30);
    streamFrameRateRef.current = 30;
    setStreamerBusy(false);
    streamerBusyRef.current = false;
    setStreamerNotice(null);
    setMeasuredResolution(null);
    setMeasuredFrameRate(null);
    setMeasuredSurface(null);
    setCaptureNotice(null);
    setStreamLimitNotice(null);
    setWebLimitNotice(null);
    setWebBlockedSharers([]);
    setWebSeatsReady([]);
    setShowDesktopPrompt(false);
    setWebQualityLimited(false);
    webQualityLimitedRef.current = false;
    browserLimitAcceptedRef.current = false;
    requestedSharersRef.current.clear();
    unwatchedRef.current.clear();

    // Cleanup. A época invalida um socket que ainda estava abrindo.
    signalEpochRef.current += 1;
    rtcRef.current?.destroy();
    destroyParty();
    signalRef.current?.disconnect();
    signalRef.current = null;
    rtcRef.current = null;
    connectPromiseRef.current = null;
    joinedCodeRef.current = null;
    connectHomeRef.current();
  };

  endRoomRef.current = (message: string) => {
    clearRoomSession();
    resetRoom();
    setError(message);
  };

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      rtcRef.current?.destroy();
      partyRef.current?.destroy();
      signalRef.current?.disconnect();
    };
  }, []);

  // O browser só deixa tocar áudio depois de um gesto do usuário: o primeiro
  // clique/tecla da página libera os sons de evento. A preferência salva em
  // Configurações (M11) decide se eles tocam: desligado é desligado desde já.
  // Watch party: Cinemeta, Torrentio e OpenSubtitles vêm instalados (uma vez só por PC).
  useEffect(() => {
    void seedDefaultAddons().catch(() => undefined);
  }, []);

  useEffect(() => {
    installAudioUnlock();
    const saved = loadSettings();
    setSoundsEnabled(saved.eventSounds);
    setSoundVolumes(saved.soundVolumes);
  }, []);

  // Amostra a pipeline nativa em intervalos espaçados e vincula cada viewer ao
  // mesmo transmissionId/linkId que aparece no relatório da outra ponta.
  useEffect(() => {
    if (!isTauriDesktop()) return;
    const timer = window.setInterval(() => {
      if (!isDiagnosticsRecording() || !nativeActiveRef.current) return;
      void invoke<NativeStreamReport | null>('native_stream_stats').then((report) => {
        if (!report || !isDiagnosticsRecording()) return;
        const capturedAt = Date.now();
        const minute = Math.floor(capturedAt / 60_000);
        if (!report.viewers?.length) {
          void archiveDiagnosticReport({
            kind: 'native-stream-checkpoint',
            role: 'sender',
            transmissionId: null,
            linkId: null,
            capturedAt,
            reason: 'checkpoint',
            nativeStream: sanitize(report),
          }, 'checkpoint', `native-pipeline:${minute}`);
          return;
        }
        for (const viewer of report.viewers) {
          if (!viewer.transmissionId || !viewer.linkId) continue;
          const checkpoint = {
            kind: 'native-stream-checkpoint',
            role: 'sender',
            transmissionId: viewer.transmissionId,
            linkId: viewer.linkId,
            capturedAt,
            nativeStream: sanitize({ ...report, viewers: [viewer] }),
          };
          void archiveDiagnosticReport(
            checkpoint,
            'checkpoint',
            `native:${viewer.linkId}:${minute}`,
          );
        }
      }).catch(() => {
        // A captura pode parar enquanto a consulta nativa está em andamento.
      });
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!isTauriDesktop() || !['party', 'join-party', 'watch', 'show-participants'].includes(petLockedAction ?? '')) return;
    const closeLockedView = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      clearPetLockedAction(true);
      setShowSettings(false);
      setShowProfileSettings(false);
      setShowDesktopPicker(false);
    };
    window.addEventListener('keydown', closeLockedView, true);
    return () => window.removeEventListener('keydown', closeLockedView, true);
  }, [clearPetLockedAction, petLockedAction]);

  useEffect(() => {
    if (!isTauriDesktop()) return;
    let unlisten: (() => void) | undefined;
    void listen<string>('telinha-pet-tool-closed', ({ payload }) => {
      void emitTo('main', 'telinha-pet-tool-close', { tool: payload });
      const activeTool = petLockedActionRef.current === 'live-preview'
        ? 'preview'
        : petLockedActionRef.current === 'live-diagnostics' ? 'diagnostics' : null;
      if (activeTool === payload) {
        clearPetLockedAction(false);
      }
    }).then((stop) => { unlisten = stop; }).catch(() => {});
    return () => unlisten?.();
  }, [clearPetLockedAction]);

  useEffect(() => {
    if (!isTauriDesktop() || !petActionRestored || (petLockedAction !== 'live-preview' && petLockedAction !== 'live-diagnostics')) return;
    const tool = petLockedAction === 'live-preview' ? 'preview' : 'diagnostics';
    const action = tool;
    void invoke('open_pet_tool_window', { tool })
      .then(() => emitTo('main', 'telinha-pet-live-control', { action }))
      .catch(() => clearPetLockedAction(true));
  }, []);

  useEffect(() => {
    if (!isTauriDesktop()) return;
    const partyHosts = new Set(partySnapshot.parties.map((party) => party.hostId));
    const partyByPeer = new Map<string, string>();
    // Quem hospeda e assiste a outro evento conta no que está assistindo.
    for (const party of partySnapshot.parties) partyByPeer.set(party.hostId, party.partyId);
    for (const party of partySnapshot.parties) for (const peerId of party.participants) partyByPeer.set(peerId, party.partyId);
    void emitTo('pet', 'telinha-pet-room-state', {
      active: screen === 'room',
      discordRoom: screen === 'room' && discordEntry,
      generation: petRoomGenerationRef.current,
      participants: screen === 'room' ? peers.map((peer) => {
        const isLive = peer.id === myPeerId ? isSharing : Boolean(peer.isSharing);
        return {
          id: peer.id,
          nickname: peer.nickname,
          status: isLive ? 'live' : partyByPeer.has(peer.id) || partyHosts.has(peer.id) ? 'party' : 'idle',
          partyId: partyByPeer.get(peer.id),
          isSelf: peer.id === myPeerId,
          voiceChannelId: peer.voiceChannelId ?? null,
          voiceChannelKind: voiceChannels.find((channel) => channel.id === peer.voiceChannelId)?.kind,
        };
      }) : [],
    }).catch(() => {});
  }, [screen, peers, partySnapshot.parties, discordEntry, isSharing, myPeerId, voiceChannels]);

  // Backstop do portão nativo: Home fora de restauração conta como saída;
  // Home transitória durante a restauração é ignorada pelo redutor.
  useEffect(() => {
    applyPetRoomActivation({ type: 'screen-changed', screen: screen === 'room' ? 'room' : 'home' });
  }, [screen, applyPetRoomActivation]);

  useEffect(() => {
    if (!isTauriDesktop()) return;
    void emitTo('pet', 'telinha-pet-activity', {
      sharing: isSharing,
      watchParty: partySnapshot.joined,
    }).catch(() => {});
  }, [isSharing, partySnapshot.joined, peers, myVoiceChannelId, voiceChannels]);

  useEffect(() => {
    if (!isTauriDesktop()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void listen('telinha-pet-ready', () => {
      void emitTo('pet', 'telinha-theme-changed', { id: readStoredTheme(), animate: false }).catch(() => {});
      const soundSettings = loadSettings();
      void emitTo('pet', 'telinha-sound-settings', {
        eventSounds: soundSettings.eventSounds,
        soundVolumes: soundSettings.soundVolumes,
      }).catch(() => {});
      const active = screenRef.current === 'room';
      const selfId = myPeerIdRef.current;
      const partyHosts = new Set(partySnapshotRef.current.parties.map((party) => party.hostId));
      const partyByPeer = new Map<string, string>();
      for (const party of partySnapshotRef.current.parties) partyByPeer.set(party.hostId, party.partyId);
      for (const party of partySnapshotRef.current.parties) {
        for (const peerId of party.participants) partyByPeer.set(peerId, party.partyId);
      }
      const participants: Array<{
        id: string;
        nickname: string;
        status: 'live' | 'party' | 'idle';
        partyId?: string;
        isSelf: boolean;
        voiceChannelId?: string | null;
        voiceChannelKind?: string;
      }> = active ? peersRef.current.map((peer) => {
        const isSelf = peer.id === selfId;
        const isLive = isSelf ? isSharingRef.current : Boolean(peer.isSharing);
        return {
          id: peer.id,
          nickname: peer.nickname,
          status: isLive ? 'live' : partyByPeer.has(peer.id) || partyHosts.has(peer.id) ? 'party' : 'idle',
          partyId: partyByPeer.get(peer.id),
          isSelf,
          voiceChannelId: peer.voiceChannelId ?? null,
          voiceChannelKind: voiceChannelsRef.current.find((channel) => channel.id === peer.voiceChannelId)?.kind,
        };
      }) : [];
      if (active && selfId && !participants.some((participant) => participant.isSelf)) {
        participants.push({
          id: selfId,
          nickname: nickRef.current,
          status: isSharingRef.current ? 'live' : partyByPeer.has(selfId) || partyHosts.has(selfId) ? 'party' : 'idle',
          partyId: partyByPeer.get(selfId),
          isSelf: true,
          voiceChannelId: null,
        });
      }
      void emitTo('pet', 'telinha-pet-room-state', {
        active,
        discordRoom: active && discordEntryRef.current,
        generation: petRoomGenerationRef.current,
        participants,
      }).catch(() => {});
      // O Pet tem localStorage próprio: a conta do Discord só chega por evento.
      void emitTo('pet', 'telinha-discord-auth', { connected: Boolean(readDiscordSessionToken()) }).catch(() => {});
      // O handshake reenvia o portão nativo; no Rust o mesmo estado é idempotente.
      void invoke('set_pet_room_active', { active: petRoomActivationRef.current.active }).catch(() => {});
      void emitTo('pet', 'telinha-pet-activity', {
        sharing: isSharingRef.current,
        watchParty: partySnapshotRef.current.joined,
      }).catch(() => {});
    }).then((stop) => {
      if (cancelled) stop();
      else unlisten = stop;
    }).catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!isTauriDesktop() || !petLockedAction) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || petWindowClosingRef.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      clearPetLockedAction(true);
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [petLockedAction, clearPetLockedAction]);

  useEffect(() => {
    const pathname = window.location.pathname.match(/^\/invite\/([A-Za-z0-9_-]{32,64})\/?$/);
    let cancelled = false;
    const loadInvite = async (token: string) => {
      setInvite({ token, nickname: 'sala', discordRestricted: false });
      try {
        const response = await fetch(new URL(`/api/invite/${token}`, getSignalingHttpOrigin()));
        const data = await response.json() as { nickname?: string; discordRestricted?: boolean; error?: string };
        if (!cancelled) setInvite(response.ok ? { token, nickname: data.nickname || 'sala', discordRestricted: data.discordRestricted === true } : { token, nickname: '', discordRestricted: false, error: data.error || 'Convite indisponível.' });
      } catch {
        if (!cancelled) setInvite({ token, nickname: '', discordRestricted: false, error: 'Não foi possível validar o convite.' });
      }
    };
    let pendingInvite = '';
    try { pendingInvite = window.sessionStorage.getItem('telinha.pendingInvite') || ''; } catch {}
    if (pathname?.[1]) void loadInvite(pathname[1]);
    else if (/^[A-Za-z0-9_-]{32,64}$/.test(pendingInvite)) void loadInvite(pendingInvite);
    let stop: (() => void) | undefined;
    void listen<{ token: string }>('telinha-invite', ({ payload }) => { void loadInvite(payload.token); }).then((unlisten) => { if (cancelled) unlisten(); else stop = unlisten; }).catch(() => {});
    if (isTauriDesktop()) void invoke<string | null>('take_pending_invite').then((token) => { if (token && !cancelled) void loadInvite(token); }).catch(() => {});
    return () => { cancelled = true; stop?.(); };
  }, []);

  const acceptRoomInvite = async () => {
    if (!invite) return;
    setInviteBusy(true);
    try {
      const session = readDiscordSessionToken();
      const response = await fetch(new URL(`/api/invite/${invite.token}`, getSignalingHttpOrigin()), {
        method: 'POST', headers: session ? { Authorization: `Bearer ${session}` } : {},
      });
      const data = await response.json() as { code?: string; error?: string };
      if (!response.ok || !data.code) throw new Error(data.error || 'Não foi possível entrar na sala.');
      const nick = loadProfile()?.nickname?.trim() || `Visitante ${Math.floor(1000 + Math.random() * 9000)}`;
      if (!loadProfile()) saveProfile(nick);
      setInvite(null);
      try { window.sessionStorage.removeItem('telinha.pendingInvite'); } catch {}
      window.history.replaceState({}, '', '/');
      await invoke('show_main_window').catch(() => {});
      joinLinkRef.current(data.code);
    } catch (cause) {
      setInvite((current) => current ? { ...current, error: cause instanceof Error ? cause.message : 'Falha ao aceitar convite.' } : current);
    } finally { setInviteBusy(false); }
  };

  useEffect(() => {
    if (!isTauriDesktop()) return;
    let unlisten: (() => void) | undefined;
    void listen('telinha-main-close', () => {
      // Fechar/esconder o Desktop não encerra a sala: a sessão continua para
      // quando a janela voltar. Só libera a UI de uma ação do PET, sem animação
      // (a janela já vai ficar oculta).
      clearPetLockedAction(false);
    }).then((stop) => { unlisten = stop; }).catch(() => {});
    return () => unlisten?.();
  }, []);

  // O aviso de limite some sozinho: ele é informativo, não bloqueia a sala.
  useEffect(() => {
    if (!streamLimitNotice) return;
    const timer = window.setTimeout(() => setStreamLimitNotice(null), 8000);
    return () => window.clearTimeout(timer);
  }, [streamLimitNotice]);

  // Aviso da sala (ex.: sessão restaurada) some sozinho.
  useEffect(() => {
    if (!restoredNotice) return;
    const timer = window.setTimeout(() => setRestoredNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [restoredNotice]);

  useEffect(() => {
    const rtc = rtcRef.current;
    if (!rtc) return;
    if (screen !== 'room') {
      rtc.setAudiblePeers(null);
      return;
    }
    rtc.setAudiblePeers(peers.map((peer) => peer.id));
  }, [screen, peers, myPeerId]);

  // ── Mock mode: ?mock na URL ──
  useEffect(() => {
    if (!isMockMode()) return;
    const mock = generateMockData();
    setRoomCode(mock.roomCode);
    setMyPeerId(mock.myPeerId);
    setNickname(mock.nickname);
    setPeers(mock.peers);
    setStreams([]); // Start with no streams — loading state
    setChatMessages([]);
    setVoiceChannels(mock.voiceChannels);
    setPartySnapshot(mock.party);
    setRoomOwner(true);
    setDiscordEntry(isMockDiscord());
    if (isMockDiscord()) setDiscordGuilds({ [mock.roomCode]: { name: 'Botecão', iconUrl: '/favicon-1024.png' } });
    setScreen('room');

    // ?mock&share — simula que você está transmitindo (preview local)
    if (isMockSharing()) {
      setLocalStream(createMockLocalStream());
      setIsSharing(true);
      setPeers(prev => prev.map(p => p.id === mock.myPeerId ? { ...p, isSharing: true } : p));
    }

    // No mock, as lives aparecem na lista na hora; o vídeo só ao clicar em Assistir live.
    primeMockBroadcasters((readyStreams, peerIds) => {
      mockStreamsRef.current = readyStreams;
      for (const stop of mockPreviewStopsRef.current) stop();
      mockPreviewStopsRef.current = readyStreams.map((info) => {
        const controls = startLocalStreamPreview((clientMsg) => {
          if (clientMsg.type !== 'stream-preview') return;
          setStreamPreviews((prev) => ({
            ...prev,
            [info.peerId]: {
              peerId: info.peerId,
              dataUrl: clientMsg.dataUrl,
              width: clientMsg.width,
              height: clientMsg.height,
              fps: clientMsg.fps ?? null,
            },
          }));
        }, info.stream);
        return controls.stop;
      });
      if (readyStreams.length > 0) {
        const mode = gridModeForSharers(readyStreams.length + (isSharingRef.current ? 1 : 0));
        gridModeRef.current = mode;
        setGridMode(mode);
      }
      for (const peerId of peerIds) {
        unwatchedRef.current.add(peerId);
      }
      setPeers((prev) => prev.map((p) => (peerIds.includes(p.id) ? { ...p, isSharing: true } : p)));
    });
    return () => {
      for (const stop of mockPreviewStopsRef.current) stop();
      mockPreviewStopsRef.current = [];
    };
  }, []);

  // ── Reconexão automática após o F5 ──
  // A sessão (código + apelido) fica no sessionStorage; ao recarregar a
  // página tentamos entrar de novo na mesma sala. O `peerId` muda — isso é
  // esperado nesta etapa. Quem compartilha precisa clicar em "Compartilhar
  // Tela" de novo (o navegador não deixa religar a captura sozinho).
  const beginReconnect = async (session: RoomSession, autoRetries = 0) => {
    const generation = ++reconnectGenRef.current;
    reconnectCancelledRef.current = false;
    // Restauração não é entrada confirmada: o PET só libera no `room-joined`.
    applyPetRoomActivation({ type: 'restore-started' });
    restoreRef.current = session;
    reconnectSessionRef.current = session;
    reconnectingRef.current = true;
    if (isTauriDesktop()) void emitTo('pet', 'telinha-pet-connection-state', { reconnecting: true, room: true }).catch(() => {});
    setReconnectState('connecting');
    setReconnectError(null);
    setReconnectCanRetry(true);
    setRoomCode(session.code);
    const identity = roomIdentity(session.nickname);
    setNickname(identity.nickname);
    nickRef.current = identity.nickname;
    // A sala fica montada por baixo da overlay (a TV não "pisca")
    setScreen('room');

    // Timeout de 6 s: se ainda restam tentativas automáticas (queda no meio da sessão), tenta de novo antes de desistir da sala antiga.
    if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      if (!reconnectingRef.current) return;
      joinedCodeRef.current = null;
      // Todas as tentativas esperam o mesmo socket. Se ele travou abrindo, a próxima usa outro.
      const opening = openingSignalRef.current;
      if (opening && Date.now() - opening.since >= SIGNAL_CONNECT_STUCK_MS) {
        openingSignalRef.current = null;
        signalEpochRef.current += 1;
        connectPromiseRef.current = null;
        opening.signal.disconnect();
      }
      if (autoRetries > 0 && generation === reconnectGenRef.current && !reconnectCancelledRef.current) {
        void beginReconnect(session, autoRetries - 1);
        return;
      }
      reconnectingRef.current = false;
      setReconnectState('failed');
      setReconnectCanRetry(true);
      setReconnectError('A sala não respondeu. Ela pode ter sido encerrada ou o servidor caiu.');
    }, RECONNECT_TIMEOUT_MS);


    try {
      const signal = await ensureConnected();
      if (generation !== reconnectGenRef.current || reconnectCancelledRef.current) {
        // Uma tentativa mais nova ficou com o socket. Derrubar aqui apagava o
        // pedido de vídeo e o Brave ficava na televisão apagada.
        return;
      }
      // Só entra na sala uma vez por código: o StrictMode monta o efeito de
      // reconexão duas vezes e, sem esta trava, o peer pisca na lista da sala
      // (o servidor remove e reinsere o mesmo peer).
      if (joinedCodeRef.current !== session.code) {
        joinedCodeRef.current = session.code;
        signal.send({
          type: 'join-room',
          code: session.code,
          nickname: identity.nickname,
          isDesktop: isNativeStreamDesktop(),
          clientVersion: __DESKTOP_VERSION__,
          ...(roomSecretRef.current ? { password: roomSecretRef.current } : {}),
          ...(myClientIdRef.current ? { clientId: myClientIdRef.current } : {}),
          ...(discordSessionRef.current ? { discordSession: discordSessionRef.current } : {}),
          ...(identity.avatarUrl ? { avatarUrl: identity.avatarUrl } : {}),
        });
      }
    } catch {
      // Uma tentativa mais nova já cuida da reconexão (e do timer dela).
      if (reconnectCancelledRef.current || generation !== reconnectGenRef.current) return;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      joinedCodeRef.current = null;
      // Queda no meio da sessão: o servidor (ou a rede) ainda não voltou. Continua tentando.
      if (autoRetries > 0 && generation === reconnectGenRef.current) {
        window.setTimeout(() => {
          if (reconnectCancelledRef.current || generation !== reconnectGenRef.current) return;
          void beginReconnect(session, autoRetries - 1);
        }, SIGNAL_DROP_RETRY_MS);
        return;
      }
      reconnectingRef.current = false;
      setReconnectState('failed');
      setReconnectCanRetry(true);
      setReconnectError('Não foi possível conectar ao servidor. Verifique se o servidor está rodando.');
    }
  };

  /**
   * A sinalização caiu com a pessoa numa sala. Para o servidor ela já saiu (ou vai sair):
   * os outros deixam de vê-la e um pedido de live não acha mais o peer antigo. Em vez de
   * deixar a tela fingindo que está tudo certo, encerra as conexões, a transmissão e a
   * watch party, e entra de novo na mesma sala pelo mesmo caminho do F5.
   */
  signalDropRef.current = (dropped: SignalingClient) => {
    if (dropped !== signalRef.current || reconnectingRef.current) return;
    const code = joinedCodeRef.current ?? roomCodeRef.current;
    if (!code) return;
    if (isTauriDesktop()) {
      void emitTo('pet', 'telinha-pet-room-state', { active: false, discordRoom: false, participants: [] }).catch(() => {});
      void emitTo('pet', 'telinha-pet-connection-state', { reconnecting: true, room: true }).catch(() => {});
      // A queda da sinalização pertence ao ciclo de vida da sala, não ao PET.
      // Mantém a janela principal e a ação visíveis enquanto a Room reconecta.
    }
    const wasSharing = isSharingRef.current;
    if (nativeActiveRef.current) {
      void trackDiagnosticArchiveTask(archiveNativeDiagnostics('sinalizacao-desconectada'));
      nativeActiveRef.current = false;
      void invoke('stop_native_transmission').catch(() => {});
    }
    setShareNotice(null);
    setShareReason(null);
    rtcRef.current?.stopScreenShare();
    setLocalStream(null);
    setIsSharing(false);
    isSharingRef.current = false;
    setAudioNotice(null);
    requestedSharersRef.current.clear();
    unwatchedRef.current.clear();
    signalEpochRef.current += 1;
    const rtc = rtcRef.current;
    signalRef.current = null;
    rtcRef.current = null;
    connectPromiseRef.current = null;
    joinedCodeRef.current = null;
    rtc?.destroy();
    destroyParty();
    dropped.disconnect();
    void beginReconnect(
      { code, nickname: nickRef.current || nickname, wasSharing, savedAt: Date.now() },
      SIGNAL_DROP_RETRIES,
    );
  };

  useEffect(() => {
    if (isMockMode()) return;

    const params = new URLSearchParams(window.location.search);
    try {
      discordSessionRef.current = readStoredDiscordSession(window.localStorage, window.sessionStorage);
      if (discordSessionRef.current) window.localStorage.setItem(DISCORD_SESSION_KEY, discordSessionRef.current);
    } catch { /* storage indisponível */ }
    setDiscordEntry(false);
    // Retorno do login avulso no navegador: troca o código pela sessão e reabre as Configurações.
    const accountCode = params.get('source') === 'discord-account' ? params.get('discord_code') : null;
    if (accountCode) {
      params.delete('source');
      params.delete('discord_code');
      window.history.replaceState(null, '', `${window.location.pathname}${params.toString() ? `?${params}` : ''}${window.location.hash}`);
      void completeDiscordLogin(accountCode)
        .then(() => {
          discordSessionRef.current = readDiscordSessionToken();
        })
        .catch((cause) => setError(cause instanceof Error ? cause.message : 'Não foi possível conectar o Discord.'));
    }
    const link = roomCodeFromLocation(window.location.pathname, window.location.search);
    const session = loadRoomSession();
    if (params.has('discord_code')) {
      params.delete('discord_code');
      window.history.replaceState(null, '', `${window.location.pathname}${params.toString() ? `?${params}` : ''}${window.location.hash}`);
    }
    if (link) {
      setLinkedCode(link.code);
      if (link.ticket) {
        const url = new URL(window.location.href);
        url.searchParams.delete('ticket');
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
      }
      if (link.openApp && !isTauriDesktop()) {
        window.location.assign(desktopRoomUrl(link.code, link.ticket, link.discordCode));
        return;
      }
      if (peekDiscordProfile() || loadProfile()?.nickname?.trim()) {
        pendingSecretRef.current = false;
        joinLinkRef.current(link.code, link.ticket, link.discordCode);
      }
      return;
    }

    if (!session) return;

    void beginReconnect(session);

    return () => {
      reconnectGenRef.current += 1;
      reconnectCancelledRef.current = true;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isTauriDesktop()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void listen<{ action: 'share' | 'party' | 'settings' | 'manual' | 'invite' | 'watch' | 'join-party' | 'show-participants' | 'switch-capture' | 'live-preview' | 'live-diagnostics' | 'live-settings' | 'stop-sharing' | 'create-room' | 'leave-room' | 'open-join-room' | 'sync-discord' | 'chat'; peerId?: string; partyId?: string }>('telinha-pet-action', async ({ payload }) => {
      mainOnScreenRef.current = await isMainOnScreen();
      if (payload.action === 'chat') {
        setChatUnread(0);
        void emitTo('pet', 'telinha-pet-chat-state', { unread: 0 }).catch(() => {});
        void revealPetMainAfterPaint(false)
          .then(issuePetChatNavigation)
          .catch(reportPetTransitionError);
        return;
      }
      if (payload.action === 'create-room') {
        if (screenRef.current !== 'room') {
          desktopAutoRoomStartedRef.current = true;
          const nick = loadProfile()?.nickname?.trim() || `Visitante ${Math.floor(1000 + Math.random() * 9000)}`;
          saveProfile(nick);
          void handleCreateRoom(nick);
        }
        return;
      }
      if (payload.action === 'leave-room') {
        // Reconectando: cancela as novas tentativas; sair como numa sala normal deixaria o app voltar para ela.
        if (reconnectStateRef.current !== 'idle') {
          manualDisconnectedRef.current = true;
          followSuppressedRef.current = followTargetRef.current ?? followedCodeRef.current;
          // O pedido de entrada pode já ter saído: desfaz no servidor também.
          if (signalRef.current?.connected) signalRef.current.send({ type: 'leave-room' });
          handleCancelReconnect();
          return;
        }
        // Mesmo caminho da saída pelo botão: sessão, RTC, watch party e estado do PET.
        void handleLeaveRoom();
        return;
      }
      if (payload.action === 'sync-discord') {
        void handleSyncDiscord()
          .catch((): DiscordSyncResult => 'failed')
          .then((result) => emitTo('pet', 'telinha-pet-discord-sync', { result }))
          .catch(() => {});
        return;
      }
      if (payload.action === 'open-join-room') {
        resetMainOverlays();
        markPetLockedAction('join-room');
        setPetJoinRoomInput('');
        setPetJoinRoomPassword('');
        setPetJoinRoomError(null);
        setError(null);
        void revealPetMainAfterPaint(false, 'join-room').catch(reportPetTransitionError);
        return;
      }
      if (payload.action === 'settings') {
        resetMainOverlays();
        markPetLockedAction('settings');
        setSettingsInitialTab('profile');
        setShowProfileSettings(true);
        void revealPetMainWithoutResize().catch(reportPetTransitionError);
        return;
      }
      if (payload.action === 'live-settings') {
        resetMainOverlays();
        markPetLockedAction('live-settings');
        setSettingsInitialTab('stream');
        setShowProfileSettings(true);
        void revealPetMainWithoutResize().catch(reportPetTransitionError);
        return;
      }
      if (payload.action === 'switch-capture') {
        if (streamerBusyRef.current) return;
        resetMainOverlays();
        markPetLockedAction('switch-capture');
        petCaptureActionRef.current = true;
        handleSwitchCapture();
        void revealPetMainAfterPaint(true).catch(reportPetTransitionError);
        return;
      }
      if (payload.action === 'stop-sharing') {
        void handleStopSharing().catch(() => {});
        return;
      }
      if (payload.action === 'live-preview' || payload.action === 'live-diagnostics') {
        markPetLockedAction(payload.action);
        setPetTransitionReady(true);
        const action = payload.action === 'live-preview' ? 'preview' : 'diagnostics';
        void invoke('open_pet_tool_window', { tool: action })
          .then(() => emitTo('main', 'telinha-pet-live-control', { action }))
          .catch(() => clearPetLockedAction(true));
        return;
      }
      if (payload.action === 'show-participants') {
        resetMainOverlays();
        markPetLockedAction('show-participants');
        setShowPetParticipants(true);
        void revealPetMainAfterPaint(true).catch(reportPetTransitionError);
        return;
      }
      if (payload.action === 'invite') {
        if (!signalRef.current?.connected || screenRef.current !== 'room') {
          if (isTauriDesktop() && screenRef.current !== 'room') {
            pendingPetInviteRef.current = true;
            if (desktopAutoRoomStartedRef.current) return;
            desktopAutoRoomStartedRef.current = true;
            const nick = loadProfile()?.nickname?.trim() || `Visitante ${Math.floor(1000 + Math.random() * 9000)}`;
            saveProfile(nick);
            void handleCreateRoom(nick).catch(() => { desktopAutoRoomStartedRef.current = false; });
            return;
          }
          void emitTo('pet', 'telinha-room-invite-error', { message: 'Conecte-se ao servidor e entre em uma sala antes de criar o convite.' });
          return;
        }
        pendingPetInviteRef.current = true;
        signalRef.current.send({ type: 'create-room-invite' });
        return;
      }
      if (payload.action === 'watch' && payload.peerId) {
        const peerId = payload.peerId;
        resetMainOverlays();
        markPetLockedAction('watch');
        issuePetWatch(peerId);
        const seq = petWatchSeqRef.current;
        // A `main` precisa estar visível antes da offer da live: o WebView2
        // oculto travava o `createAnswer`. Revela primeiro, depois abre o palco.
        void revealPetMainAfterPaint(false).then(() => {
          window.dispatchEvent(new CustomEvent('telinha-room-watch-peer', { detail: { peerId, seq } }));
        }).catch(reportPetTransitionError);
        return;
      }
      if (payload.action === 'join-party' && payload.partyId) {
        resetMainOverlays();
        markPetLockedAction('join-party');
        pendingPetPartyIdRef.current = payload.partyId;
        try { window.sessionStorage.setItem(PET_PARTY_ID_KEY, payload.partyId); } catch { /* sessionStorage pode estar indisponível */ }
        // A Room entra no evento pelo mesmo caminho da barra lateral, também no segundo clique seguido.
        issuePetPartyNavigation(payload.partyId);
        void revealPetMainAfterPaint(false).catch(reportPetTransitionError);
        return;
      }
      if (payload.action === 'share') {
        resetMainOverlays();
        markPetLockedAction('share');
        petCaptureActionRef.current = true;
        if (screenRef.current !== 'room') {
          const nick = loadProfile()?.nickname?.trim() || `Visitante ${Math.floor(1000 + Math.random() * 9000)}`;
          saveProfile(nick);
          pendingPetActionRef.current = 'share';
          if (desktopAutoRoomStartedRef.current) return;
          desktopAutoRoomStartedRef.current = true;
          void handleCreateRoom(nick).catch(() => { desktopAutoRoomStartedRef.current = false; });
          return;
        }
        if (!nativeUnavailableRef.current) {
          setDesktopPickerMode('start');
          setShowDesktopPicker(true);
        } else {
          setShowSettings(true);
        }
        void revealPetMainWithoutResize().catch(reportPetTransitionError);
        return;
      }
      if (payload.action === 'manual') {
        clearPetLockedAction(false);
        if (screenRef.current === 'room') return;
        const nick = loadProfile()?.nickname?.trim() || `Visitante ${Math.floor(1000 + Math.random() * 9000)}`;
        saveProfile(nick);
        pendingPetActionRef.current = null;
        void handleCreateRoom(nick);
        return;
      }
      resetMainOverlays();
      if (screenRef.current !== 'room') {
        markPetLockedAction('party');
        const nick = loadProfile()?.nickname?.trim() || `Visitante ${Math.floor(1000 + Math.random() * 9000)}`;
        saveProfile(nick);
        pendingPetActionRef.current = 'party';
        if (desktopAutoRoomStartedRef.current) return;
        desktopAutoRoomStartedRef.current = true;
        void handleCreateRoom(nick).catch(() => { desktopAutoRoomStartedRef.current = false; });
      } else {
        markPetLockedAction('party');
        openPetPartyFromPet();
      }
    }).then((stop) => {
      if (cancelled) stop();
      else unlisten = stop;
    }).catch(() => {});
    return () => { cancelled = true; unlisten?.(); };
  }, []);

  screenRef.current = screen;
  discordEntryRef.current = discordEntry;
  roomCodeRef.current = roomCode;

  const joinLinkRef = useRef<(code: string, ticket?: string | null, discordCode?: string | null) => void>(() => {});
  const lastDesktopJoin = useRef<{ key: string; at: number }>({ key: '', at: 0 });
  joinLinkRef.current = (code: string, ticket?: string | null, discordCode?: string | null) => {
    const now = Date.now();
    const key = `${code}:${ticket ?? ''}:${discordCode ?? ''}`;
    if (lastDesktopJoin.current.key === key && now - lastDesktopJoin.current.at < 2000) return;
    lastDesktopJoin.current = { key, at: now };
    if (code === DISCORD_ACCOUNT_ROOM) {
      if (discordCode) {
        void completeDiscordLogin(discordCode).then(() => {
          discordSessionRef.current = readDiscordSessionToken();
          void emitTo('pet', 'telinha-discord-auth', { connected: true }).catch(() => {});
        }).catch((cause) => setError(cause instanceof Error ? cause.message : 'Não foi possível conectar o Discord.'));
      }
      return;
    }
    const nick = nickRef.current.trim() || loadProfile()?.nickname?.trim() || 'Anônimo';
    pendingSecretRef.current = false;
    const join = async () => {
      autoJoinCodeRef.current = code;
      void handleJoinRoom(code, nick, undefined, ticket);
    };
    void join();
  };

  const joinDesktopUrls = (urls: string[]) => {
    for (const url of urls) {
      const target = roomTargetFromDesktopUrl(url);
      if (target) joinLinkRef.current(target.code, target.ticket, target.discordCode);
    }
  };

  useEffect(() => {
    if (!isTauriDesktop()) return;
    let cancelled = false;
    const stops: Array<() => void> = [];
    const stopAll = () => {
      for (const stop of stops.splice(0)) stop();
    };
    // Registra um listener cujo `unlisten` chega assíncrono, mas cujo stop é
    // síncrono: se o efeito for limpo antes de o `listen` resolver, o unlisten
    // é aplicado na hora em vez de virar um listener órfão duplicado.
    const register = (start: () => Promise<() => void>) => {
      let off: (() => void) | null = null;
      let disposed = false;
      stops.push(() => {
        disposed = true;
        const current = off;
        off = null;
        current?.();
      });
      void start()
        .then((unlisten) => {
          if (disposed || cancelled) unlisten();
          else off = unlisten;
        })
        .catch(() => {});
    };
    // `listen` vem do import estático: o cleanup é síncrono e o StrictMode/HMR
    // não registra o mesmo listener duas vezes (import dinâmico atrasava o unlisten).
    void (async () => {
      const { invoke } = await import('@tauri-apps/api/core');
      if (cancelled) return;
      register(() => listen<{ code: string; ticket?: string | null; discordCode?: string | null }>('telinha-join', (event) => {
        if (event.payload?.code) joinLinkRef.current(event.payload.code, event.payload.ticket, event.payload.discordCode);
      }));
      register(() => listen<string | ClientMessage>('native-signal', (event) => {
        try {
          if (event.payload == null) return;
          const message = typeof event.payload === 'string'
            ? JSON.parse(event.payload) as Record<string, unknown>
            : (event.payload as Record<string, unknown>);
          const purpose = message.purpose;
          const sinal = readSinal(message);
          if (purpose === 'native-relay') {
            const to = typeof message.to === 'string' ? message.to : '';
            if (to !== '__local_self__') {
              logSinal('app-js', sinal, `repassa ao servidor type=${String(message.type)} to=${to}`);
              signalRef.current?.send(stampSinal(message) as ClientMessage);
              return;
            }
            if (message.type === 'offer') {
              logSinal('app-js', sinal, 'ingest loopback offer do relay_node');
              rtcRef.current?.ingestNativeRelayAppSignal(message);
              return;
            }
            if (message.type === 'ice-candidate') {
              logSinal('app-js', sinal, 'ingest loopback ICE do relay_node');
              rtcRef.current?.ingestNativeRelayIceFromRust(message.candidate as RTCIceCandidateInit);
              return;
            }
            if (message.type === 'relay-parent-active' || message.type === 'relay-parent-silent') {
              rtcRef.current?.ingestRelayNodeEvent(message);
              return;
            }
            logSinal('app-js', sinal, `descarta tipo=${String(message.type)} (loopback sem handler)`);
            return;
          }
          if (!nativeActiveRef.current) return;
          const client = message as ClientMessage;
          if ('purpose' in client && client.purpose === 'native-relay') {
            void invoke('push_native_relay_signal', { message: JSON.stringify(client) });
          }
          signalRef.current?.send(client);
        } catch {
          // payload que não é offer nem candidato
        }
      }));
      register(() => listen<{
        type?: string;
        dataUrl?: string;
        width?: number;
        height?: number;
        fps?: number | null;
      }>('native-stream-preview', (event) => {
        if (!nativeActiveRef.current || !event.payload) return;
        const { dataUrl, width, height, fps } = event.payload;
        if (typeof dataUrl !== 'string' || typeof width !== 'number' || typeof height !== 'number') return;
        rtcRef.current?.publishNativeStreamPreview(dataUrl, width, height, fps ?? null);
      }));
      register(() => listen<string>('native-stream-error', (event) => {
        const message = typeof event.payload === 'string' ? event.payload.trim() : '';
        if (!message) return;
        noteNativePipelineError(message);
        const detail = message.replace(/^modo-compativel:\s*/i, '');
        const compatible = isCompatibleFallback(message);
        if (compatible) markNativeFallback(message);
        setStreamerNotice(
          compatible
            ? compatibleFallbackText(message)
            : `Transmissão nativa: ${detail}`,
        );
      }));
      register(() => listen<string | boolean>('native-share-ended', (event) => {
        if (!nativeActiveRef.current) return;
        signalRef.current?.send({ type: 'stop-sharing' });
        void trackDiagnosticArchiveTask(archiveNativeDiagnostics('captura-nativa-encerrada'));
        // Texto no payload: a live caiu por erro (encoder, GPU). true: a janela compartilhada fechou.
        const failure = typeof event.payload === 'string' ? event.payload.trim() : '';
        // O bilhete é da transmissão que originou o evento, não da sala atual.
        const nativeGeneration = nativeShareGenerationRef.current;
        nativeShareGenerationRef.current = null;
        if (failure) emitPetSad(nativeGeneration);
        nativeActiveRef.current = false;
        isSharingRef.current = false;
        rtcRef.current?.setNativeHost(false);
        rtcRef.current?.stopScreenShare();
        setShareNotice(null);
        setShareReason(null);
        setLocalStream(null);
        setIsSharing(false);
        isSharingRef.current = false;
        setAudioNotice(null);
        setPeers(prev => prev.map(peer => (
          peer.id === myPeerIdRef.current ? { ...peer, isSharing: false } : peer
        )));
        const code = joinedCodeRef.current;
        if (code) {
          saveRoomSession({ code, nickname: nickRef.current, wasSharing: false, savedAt: Date.now() });
        }
        const compatible = Boolean(failure) && isCompatibleFallback(failure);
        if (compatible) markNativeFallback(failure);
        setStreamerNotice(
          compatible
            ? `Sua live caiu: ${compatibleFallbackText(failure)}`
            : failure
              ? `Sua live caiu: ${failure.replace(/^modo-compativel:\s*/i, '')}. Compartilhe de novo para voltar.`
              : 'A janela compartilhada fechou e a transmissão parou.',
        );
      }));
      if (cancelled) {
        stopAll();
        return;
      }
      try {
        const pending = await invoke<{ code: string; ticket?: string | null; discordCode?: string | null } | null>('take_pending_join');
        if (!cancelled && pending?.code) joinLinkRef.current(pending.code, pending.ticket, pending.discordCode);
      } catch {
        // O site não tem o comando.
      }
      try {
        const deepLink = await import('@tauri-apps/plugin-deep-link');
        if (cancelled) {
          stopAll();
          return;
        }
        const current = await deepLink.getCurrent();
        if (!cancelled && current?.length) joinDesktopUrls(current);
        register(() => deepLink.onOpenUrl((urls) => {
          if (!cancelled) joinDesktopUrls(urls);
        }));
        if (cancelled) stopAll();
      } catch {
        // Plugin ausente no site.
      }
    })();
    return () => {
      cancelled = true;
      stopAll();
    };
  }, []);

  useEffect(() => {
    if (!isTauriDesktop()) return;
    let cancelled = false;
    void pushDiscordPresence(buildPresence({
      inRoom: screen === 'room' && roomCode.length > 0,
      roomCode,
      roomPrivate,
      hideActivity: hideDiscord,
      isStreaming: isSharing,
      viewerCount: peers.length,
    })).then((connected) => {
      if (!cancelled) {
        setDiscordStatus((current) => ({
          ...current,
          connected,
          adminRequired: connected ? false : current.adminRequired,
        }));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [screen, roomCode, roomPrivate, hideDiscord, isSharing, peers.length]);

  useEffect(() => {
    const onAccount = () => {
      discordSessionRef.current = readDiscordSessionToken();
      const connected = Boolean(discordSessionRef.current);
      setDiscordFollow(connected);
      setDiscordFollowPreference(connected);
      setDiscordFollowRev((value) => value + 1);
      void emitTo('pet', 'telinha-discord-auth', { connected }).catch(() => {});
      if (!connected) {
        signalRef.current?.setDiscordVoiceState(null);
        if (screenRef.current === 'room') void handleLeaveRoom();
        void emitTo('pet', 'telinha-discord-call-state', { active: false }).catch(() => {});
        // Sem a conta, volta a valer o perfil local.
        const localNick = loadProfile()?.nickname?.trim() ?? '';
        nickRef.current = localNick;
        setNickname(localNick);
      } else {
        void fetchDiscordProfile();
      }
    };
    window.addEventListener(DISCORD_ACCOUNT_EVENT, onAccount);
    return () => window.removeEventListener(DISCORD_ACCOUNT_EVENT, onAccount);
  }, []);

  // Nome e foto da conta conectada valem assim que chegam, mesmo com a sala já aberta.
  useEffect(() => {
    if (isMockMode()) return;
    const applyProfile = () => {
      const profile = peekDiscordProfile();
      if (!profile) return;
      const identity = resolveIdentity(profile, { nickname: '' });
      nickRef.current = identity.nickname;
      setNickname(identity.nickname);
      if (screenRef.current !== 'room') return;
      rtcRef.current?.updateRoomProfile({
        nickname: identity.nickname,
        avatarUrl: identity.avatarUrl ?? null,
        discordSession: readDiscordSessionToken(),
      });
    };
    applyProfile();
    window.addEventListener(DISCORD_PROFILE_EVENT, applyProfile);
    void fetchDiscordProfile();
    return () => window.removeEventListener(DISCORD_PROFILE_EVENT, applyProfile);
  }, []);

  useEffect(() => {
    if (!isTauriDesktop()) return;
    // O servidor lê a call pelo bot do Discord (gateway) e avisa cada troca de canal com
    // `discord-follow-room`. Aqui o desktop só se inscreve; o estado retido no SignalingClient
    // é reenviado a cada reconexão.
    const signal = signalRef.current;
    const rawSessionToken = readDiscordSessionToken();
    const subscription = discordFollowMessage(discordFollowRef.current, rawSessionToken);
    if (subscription) {
      signal?.setDiscordVoiceState(subscription);
      discordVoiceStateKeyRef.current = subscription.discordSession;
      return;
    }
    // Informa explicitamente ao servidor que o acompanhamento foi desligado.
    if (rawSessionToken && discordVoiceStateKeyRef.current && signal?.connected) {
      signal.send({ type: 'discord-voice-state', discordSession: rawSessionToken, follow: false });
    }
    signal?.setDiscordVoiceState(null);
    discordVoiceStateKeyRef.current = null;
  }, [discordFollow, discordFollowRev]);

  /** Reenvia a inscrição: o servidor relê o canal de voz e responde com a sala dele. */
  const ensureConnectedRef = useRef(ensureConnected);
  ensureConnectedRef.current = ensureConnected;
  const handleSyncDiscord = useCallback(async (): Promise<DiscordSyncResult> => {
    if (isMockMode()) return new Promise((resolve) => window.setTimeout(() => resolve('ok'), 900));
    const sessionToken = readDiscordSessionToken();
    const blocker = discordSyncBlocker({ desktop: isTauriDesktop(), enabled: discordFollowRef.current, sessionToken });
    if (blocker) return blocker;
    // Logo depois de sair da sala a conexão nova ainda pode estar abrindo.
    const signal = await ensureConnectedRef.current().catch(() => null);
    if (!signal) return 'failed';
    return new Promise((resolve) => {
      const finish = (result: DiscordSyncResult) => {
        window.clearTimeout(timer);
        discordSyncRef.current = null;
        resolve(result);
      };
      const timer = window.setTimeout(() => finish('failed'), 8_000);
      discordSyncRef.current = finish;
      // Pedido explícito: uma saída manual anterior não segura mais a sala do canal.
      followSuppressedRef.current = null;
      signal.setDiscordVoiceState(discordFollowMessage(true, sessionToken));
    });
  }, []);

  useEffect(() => {
    if (!isTauriDesktop()) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void readDiscordRpcStatus().then((status) => {
        if (cancelled) return;
        discordRpcConnectedRef.current = status.connected;
        setDiscordStatus(status);
      });
    }, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!isTauriDesktop() || !discordSessionRef.current) return;
    if (discordRpcConnectedRef.current) {
      if (discordRpcGraceRef.current !== null) window.clearTimeout(discordRpcGraceRef.current);
      discordRpcGraceRef.current = null;
      return;
    }
    if (discordRpcGraceRef.current !== null) return;
    discordRpcGraceRef.current = window.setTimeout(() => {
      discordRpcGraceRef.current = null;
      if (discordRpcConnectedRef.current) return;
      void emitTo('pet', 'telinha-discord-call-state', { active: false }).catch(() => {});
      if (screenRef.current === 'room') void handleLeaveRoom();
      void invoke('hide_main_window').catch(() => {});
    }, 10_000);
    return () => {
      if (discordRpcGraceRef.current !== null && discordRpcConnectedRef.current) {
        window.clearTimeout(discordRpcGraceRef.current);
        discordRpcGraceRef.current = null;
      }
    };
  }, [discordStatus.connected]);

  // "Voltar ao início" / "Cancelar": apaga a sessão salva e volta para a Home.
  const handleCancelReconnect = () => {
    if (isTauriDesktop()) void emitTo('pet', 'telinha-pet-connection-state', { reconnecting: false }).catch(() => {});
    reconnectGenRef.current += 1;
    reconnectCancelledRef.current = true;
    restoreRef.current = null;
    reconnectSessionRef.current = null;
    reconnectingRef.current = false;
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    setReconnectState('idle');
    setReconnectError(null);
    setReconnectCanRetry(false);
    clearRoomSession();
    resetRoom();
  };

  // "Tentar de novo": reenvia o join-room e reinicia o timeout de 6 s.
  const handleRetryReconnect = () => {
    const session = reconnectSessionRef.current ?? loadRoomSession();
    if (!session) {
      handleCancelReconnect();
      return;
    }
    void beginReconnect(session);
  };

  const getReceiverStream = useCallback((peerId: string) => rtcRef.current?.getReceiverStream(peerId) ?? null, []);
  const subscribeReceiverStream = useCallback(
    (peerId: string, cb: () => void) => rtcRef.current?.subscribeReceiverStream(peerId, cb) ?? (() => {}),
    [],
  );
  const subscribeStats = useCallback((peerId: string, cb: (snapshot: DiagnosticsSnapshot) => void) => {
    return rtcRef.current?.subscribeStats(peerId, cb) ?? (() => {});
  }, []);
  const pushPlayback = useCallback((peerId: string, sample: PlaybackSample) => {
    return rtcRef.current?.pushPlayback(peerId, sample) ?? false;
  }, []);
  const pushAudioPlayback = useCallback((peerId: string, report: AudioPlaybackReport) => {
    return rtcRef.current?.pushAudioPlayback(peerId, report) ?? false;
  }, []);
  const exportDiagnostics = useCallback((peerId: string) => {
    rtcRef.current?.downloadDiagnostics(peerId);
  }, []);
  const subscribeSenderDiagnostics = useCallback((cb: () => void) => {
    return rtcRef.current?.subscribeDiagnostics(cb) ?? (() => {});
  }, []);
  const getSenderSnapshots = useCallback(() => rtcRef.current?.getSenderSnapshots() ?? [], []);
  const exportDiagnosticLogs = useCallback(async (): Promise<'saved' | 'downloaded' | 'cancelled' | 'cleanup-failed'> => {
    const generatedAt = Date.now();
    const collectionEnabledAtExport = isDiagnosticsRecording();
    const date = new Date(generatedAt).toISOString().replace(/[:.]/g, '-');
    const filename = `telinha-diagnosticos-${date}.zip`;

    type SavePicker = (options: {
      suggestedName: string;
      types: { description: string; accept: Record<string, string[]> }[];
    }) => Promise<{
      createWritable: () => Promise<{
        write: (data: Uint8Array) => Promise<void>;
        close: () => Promise<void>;
      }>;
    }>;
    let browserFileHandle: Awaited<ReturnType<SavePicker>> | null = null;
    let browserFallback = false;
    if (!isTauriDesktop()) {
      const pickerWindow = window as Window & { showSaveFilePicker?: SavePicker };
      if (pickerWindow.showSaveFilePicker) {
        try {
          // Abre o seletor antes dos awaits de IndexedDB para preservar o gesto do usuário.
          browserFileHandle = await pickerWindow.showSaveFilePicker({
            suggestedName: filename,
            types: [{ description: 'Arquivo ZIP', accept: { 'application/zip': ['.zip'] } }],
          });
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled';
          throw error;
        }
      } else {
        browserFallback = true;
      }
    }

    // Fecha as janelas ativas em checkpoints persistidos e inicia novos segmentos
    // antes de construir o ZIP. Se a pessoa cancelar ou o salvamento falhar, os
    // checkpoints continuam na fila local e a coleta nova segue normalmente.
    await Promise.all([
      rtcRef.current?.checkpointActiveDiagnosticsForExport() ?? Promise.resolve(),
      partyRef.current?.checkpointDiagnosticsForExport() ?? Promise.resolve(),
    ]);
    await flushDiagnosticArchiveWrites();
    const archived = await readArchivedDiagnosticReports();
    const entries: Array<{ id: string; recordedAt: number; reason: string; report: unknown }> =
      archived.map((item) => ({
        id: item.id,
        recordedAt: item.recordedAt,
        reason: item.reason,
        report: item.report,
      }));

    const files: { name: string; content: string }[] = [];
    const manifestRecords: { file: string; id: string; recordedAt: number; reason: string; kind: string }[] = [];
    entries.forEach((entry, index) => {
      const report = entry.report && typeof entry.report === 'object'
        ? entry.report as Record<string, unknown>
        : {};
      const party = report.kind === 'watch-party-swarm';
      const native = report.kind === 'native-stream-checkpoint';
      const folder = party ? 'watch-party' : native ? 'transmissao' : 'conexoes';
      const suffix = String(index + 1).padStart(3, '0');
      const filename = `${folder}/${suffix}-${entry.id.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`;
      files.push({ name: filename, content: JSON.stringify({
        recordedAt: entry.recordedAt,
        archiveReason: entry.reason,
        report: sanitize(entry.report),
      }, null, 2) });
      manifestRecords.push({
        file: filename,
        id: entry.id,
        recordedAt: entry.recordedAt,
        reason: entry.reason,
        kind: party ? 'watch-party-swarm' : native ? 'native-stream-checkpoint' : String(report.role ?? 'webrtc'),
      });
    });

    const partyEvents = readPartyLog();
    if (partyEvents.length > 0) {
      const partyFile = 'watch-party/eventos.json';
      files.push({ name: partyFile, content: JSON.stringify(sanitize(partyEvents), null, 2) });
      manifestRecords.push({
        file: partyFile,
        id: `watch-party-events-${generatedAt}`,
        recordedAt: generatedAt,
        reason: 'snapshot-da-exportacao',
        kind: 'watch-party-events',
      });
    }

    let nativeStream: NativeStreamReport | null = null;
    let nativePipelineError: string | null = null;
    if (isTauriDesktop() && collectionEnabledAtExport) {
      try {
        nativeStream = await invoke<NativeStreamReport | null>('native_stream_stats');
      } catch {
        nativeStream = null;
      }
      try {
        nativePipelineError = await invoke<string | null>('native_pipeline_error');
      } catch {
        nativePipelineError = null;
      }
    }
    if (nativeStream || nativePipelineError) {
      const nativeFile = 'transmissao/pipeline-nativa.json';
      files.push({
        name: nativeFile,
        content: JSON.stringify({ nativeStream: sanitize(nativeStream), nativePipelineError: sanitize(nativePipelineError) }, null, 2),
      });
      manifestRecords.push({
        file: nativeFile,
        id: `native-pipeline-${generatedAt}`,
        recordedAt: generatedAt,
        reason: 'snapshot-da-exportacao',
        kind: 'native-stream-pipeline',
      });
    }

    const manifest = {
      schemaVersion: 1,
      app: 'Telinha do Botecão',
      generatedAt: new Date(generatedAt).toISOString(),
      collectionEnabled: collectionEnabledAtExport,
      recordCount: manifestRecords.length,
      records: manifestRecords,
      correlation: {
        screenShare: 'transmissionId é criado por transmissão; linkId é compartilhado entre as duas pontas de cada conexão. sessionId continua identificando a instalação local.',
        watchParty: 'partyId e linkId identificam a sala e a conexão P2P; playbackId identifica o arquivo pelo manifesto.',
      },
      limitations: [
        'A Watch Party registra tráfego do swarm P2P de arquivos. Vídeos URL/YouTube são carregados diretamente por cada participante e não entram nas métricas de rede WebRTC.',
        'Os registros descrevem apenas esta instalação; cruze os arquivos de cada participante para comparar os dois lados.',
        'Relatórios de versões antigas ou conexões criadas antes da negociação dos identificadores podem ter transmissionId/linkId nulos.',
      ],
    };
    files.unshift({ name: 'manifest.json', content: JSON.stringify(manifest, null, 2) });
    if (files.length === 1) {
      files.push({
        name: 'README.txt',
        content: 'Nenhum registro de conexão estava pendente ou ativo no momento da exportação.',
      });
    }

    const zipBytes = createDiagnosticsZip(files);

    if (isTauriDesktop()) {
      let binary = '';
      const chunkSize = 0x8000;
      for (let offset = 0; offset < zipBytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...zipBytes.subarray(offset, Math.min(offset + chunkSize, zipBytes.length)));
      }
      const savedPath = await invoke<string | null>('save_zip_file', {
        defaultFilename: filename,
        contentBase64: btoa(binary),
      });
      if (!savedPath) return 'cancelled';
    } else if (browserFileHandle) {
      const writable = await browserFileHandle.createWritable();
      await writable.write(zipBytes);
      await writable.close();
    } else if (browserFallback) {
      triggerBlobDownload(filename, new Blob([zipBytes as BlobPart], { type: 'application/zip' }));
      // O navegador iniciou o download, mas não fornece confirmação de gravação em disco.
      // Mantemos a fila local para não apagar dados antes da confirmação.
      return 'downloaded';
    }

    // Só confirma a limpeza depois que o seletor nativo/gravador do navegador fechou com sucesso.
    let cleanupSucceeded = true;
    try {
      // Não apaga um checkpoint que tenha sido atualizado enquanto o ZIP era escrito.
      const latest = await readArchivedDiagnosticReports();
      const latestById = new Map(latest.map((item) => [item.id, item]));
      const unchangedIds = archived
        .filter((snapshot) => {
          const current = latestById.get(snapshot.id);
          return !!current
            && current.recordedAt === snapshot.recordedAt
            && JSON.stringify(current.report) === JSON.stringify(snapshot.report);
        })
        .map((item) => item.id);
      await deleteArchivedDiagnosticReports(unchangedIds);
    } catch (error) {
      cleanupSucceeded = false;
      console.warn('[diagnostics] ZIP salvo, mas não foi possível limpar a fila local.', error);
    }
    return cleanupSucceeded ? 'saved' : 'cleanup-failed';
  }, []);

  const exportSenderDiagnostics = useCallback(() => {
    void (async () => {
      let nativeStream: NativeStreamReport | null = null;
      let nativePipelineError = readNativePipelineError();
      if (isTauriDesktop()) {
        try {
          nativeStream = await invoke<NativeStreamReport | null>('native_stream_stats');
        } catch {
          nativeStream = null;
        }
        try {
          const rustError = await invoke<string | null>('native_pipeline_error');
          if (rustError) {
            nativePipelineError = nativePipelineError
              ? `${rustError}; ${nativePipelineError}`
              : rustError;
          }
        } catch {
          // sem erro persistido no Rust
        }
      }
      const shareMode: ShareMode | null = nativeActiveRef.current
        ? 'native'
        : !isSharingRef.current
          ? null
          : isTauriDesktop() ? 'browser-fallback' : 'browser';
      rtcRef.current?.downloadSenderDiagnostics(nativeStream, nativePipelineError, {
        mode: shareMode,
        reason: shareMode === 'browser-fallback' ? nativePipelineError : null,
      });
    })();
  }, []);

  // ── Render ──
  // A Room é a superfície principal e permanece visível durante ações do PET.
  // Os seletores e painéis são overlays; não substituem nem desmontam a sala.
  const petRoomVisible = screen === 'room';
  // Mesma regra da transição persistente: a Room só é interativa quando está
  // aberta e já revelada. Escondida, ela continua montada mas sem foco/teclado.
  const petRoomContent = petContentState(
    petRoomVisible,
    isTauriDesktop() && Boolean(petLockedAction),
    !petLockedAction || petTransitionReady,
  );
  // Contorno da janela do Windows na cor do tema (só no desktop).
  useWindowBorderTheme();

  return (
    <>
      <PetWindowTransition
        isOpen={isTauriDesktop() && petLockedAction === 'join-room' && !petWindowClosing}
        animateWhen={!petLockedAction || petTransitionReady}
        enabled={Boolean(petLockedAction)}
        exitRequest={petTransitionVersion}
        onExited={finishPetWindowClose}
        className="fixed inset-0 z-[115]"
      >
        {isTauriDesktop() && petLockedAction === 'join-room' && (
        <div className="fixed inset-0 z-[115] flex items-center justify-center bg-black/60 p-4 text-on-surface backdrop-blur-sm">
          <section role="dialog" aria-modal="true" aria-labelledby="pet-join-room-title" className="flex max-h-[min(90vh,42rem)] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-line bg-surface-container-low text-on-surface shadow-modal">
            <AppTitlebar
              onClose={() => clearPetLockedAction(true)}
              showMinimize={false}
              showMaximize={false}
              className="shrink-0 border-b border-line-soft px-5 py-4"
            >
              <div className="pointer-events-none select-none min-w-0">
                <p className="text-caption text-subtle">Sala</p>
                <h2 id="pet-join-room-title" className="truncate text-title font-semibold">Entrar em uma sala</h2>
              </div>
            </AppTitlebar>
            <form className="flex flex-col gap-4 overflow-y-auto p-5" onSubmit={(event) => void handlePetJoinRoom(event)}>
              <label className="block space-y-2 text-sm font-medium">
                <span>Código ou link da sala</span>
                <input
                  autoFocus
                  required
                  value={petJoinRoomInput}
                  onChange={(event) => setPetJoinRoomInput(event.target.value)}
                  placeholder="ABC-DEF ou https://…/invite/…"
                  className="h-11 w-full rounded-xl border border-line bg-surface-input px-3 text-on-surface outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/25"
                />
              </label>
              <label className="block space-y-2 text-sm font-medium">
                <span>Senha <span className="font-normal text-on-surface-variant">(opcional)</span></span>
                <input
                  type="password"
                  value={petJoinRoomPassword}
                  onChange={(event) => setPetJoinRoomPassword(event.target.value)}
                  placeholder="Senha da sala"
                  className="h-11 w-full rounded-xl border border-line bg-surface-input px-3 text-on-surface outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/25"
                />
              </label>
              {(petJoinRoomError || error) && <p role="alert" className="text-sm text-error">{petJoinRoomError || error}</p>}
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => clearPetLockedAction(true)} className="h-10 rounded-xl px-4 text-sm font-medium text-on-surface-variant transition hover:bg-overlay/10">Cancelar</button>
                <button type="submit" disabled={connecting} className="h-10 rounded-xl bg-primary-container px-5 text-sm font-semibold text-on-primary transition hover:bg-primary-container-hover disabled:cursor-wait disabled:opacity-50">
                  {connecting ? 'Conectando…' : 'Entrar'}
                </button>
              </div>
            </form>
          </section>
        </div>
        )}
      </PetWindowTransition>
      {invite && <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm">
        <section role="dialog" aria-modal="true" aria-labelledby="invite-title" className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 text-on-surface shadow-modal">
          <h2 id="invite-title" className="text-lg font-bold">Entrar na sala de {invite.nickname || 'convite' }?</h2>
          <p className="mt-2 text-sm text-on-surface-variant">{invite.discordRestricted ? 'Esta sala exige que você esteja no mesmo canal de voz do Discord.' : 'O convite é de uso único e será consumido ao entrar.'}</p>
          {invite.error && <p role="alert" className="mt-3 text-sm text-error">{invite.error}</p>}
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" onClick={() => { setInvite(null); if (window.location.pathname.startsWith('/invite/')) window.history.replaceState({}, '', '/'); }} className="rounded-xl px-4 py-2 text-sm hover:bg-overlay/10">Cancelar</button>
            {invite.discordRestricted && !readDiscordSessionToken() && <button type="button" onClick={() => { try { window.sessionStorage.setItem('telinha.pendingInvite', invite.token); } catch {} void startDiscordLogin(); }} className="rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-on-primary">Conectar Discord</button>}
            <button type="button" disabled={inviteBusy || Boolean(invite.discordRestricted && !readDiscordSessionToken()) || Boolean(invite.error)} onClick={() => void acceptRoomInvite()} className="rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-on-primary disabled:opacity-45">{inviteBusy ? 'Validando…' : 'Entrar na sala'}</button>
          </div>
        </section>
      </div>}
      {!desktopUpdate.active && version.hasUpdate && (
        <UpdateNotice onUpdate={version.reload} onDismiss={version.dismiss} />
      )}
      {desktopUpdate.blocking && (
        <DesktopUpdateNotice
          currentVersion={desktopUpdate.currentVersion}
          version={desktopUpdate.update?.version ?? null}
          installing={desktopUpdate.installing}
          progress={desktopUpdate.progress}
          error={desktopUpdate.error}
          onRetry={desktopUpdate.retry}
          onPostpone={desktopUpdate.postpone}
          asksPassword={isLinuxDesktop()}
        />
      )}

      {petTransitionError && (
        <div
          role="alert"
          className="fixed top-3 left-1/2 z-[130] -translate-x-1/2 flex items-center gap-3 max-w-[calc(100vw-1.5rem)] rounded-full border border-error/40 bg-background/95 px-3 py-2 text-on-surface shadow-float backdrop-blur-md"
        >
          <Icon name="error" size={18} className="text-error shrink-0" />
          <p className="text-body font-medium leading-snug">{petTransitionError}</p>
          <button
            type="button"
            onClick={() => setPetTransitionError(null)}
            aria-label="Fechar aviso"
            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-overlay/15 text-on-surface/80 focus-visible:ring-2 focus-visible:ring-error/60"
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      )}

      {screen === 'home' && !petLockedAction && !petWindowClosing && (
        <Home
          onCreateRoom={handleCreateRoom}
          onJoinRoom={handleJoinRoom}
          onSyncDiscord={isTauriDesktop() ? handleSyncDiscord : undefined}
          error={error}
          connecting={connecting}
          initialCode={linkedCode ?? undefined}
          passwordCode={passwordCode ?? undefined}
          onlineNow={onlineNow}
        />
      )}

      <PetWindowTransition
        isOpen={petRoomVisible}
        animateWhen={!petLockedAction || petTransitionReady}
        enabled={isTauriDesktop() && Boolean(petLockedAction)}
        keepMounted
        screenKey={`${petLockedAction ?? 'room'}-${petTransitionSeq}`}
        exitRequest={petTransitionVersion}
        onExited={finishPetWindowClose}
        className="fixed inset-0 z-0"
      >
      {screen === 'room' && (
        <Room
          hidden={petRoomContent.hidden}
          sidebarExpanded={sidebarExpanded}
          code={roomCode}
          hideRoomCode={discordEntry}
          discordMode={discordEntry}
          discordOffer={discordOffer({ enabled: discordFollow, code: followTarget, inRoom: true, temporaryRoom: !discordEntry, currentCode: roomCode }) !== null}
          discordGuild={discordGuilds[(discordEntry ? roomCode : followTarget) ?? ''] ?? null}
          onSyncDiscord={handleSyncDiscord}
          myPeerId={myPeerId}
          nickname={nickname}
          peers={peers}
          streams={streams}
          getReceiverStream={getReceiverStream}
          subscribeReceiverStream={subscribeReceiverStream}
          localStream={localStream}
          isSharing={isSharing}
          onStartSharing={handleOpenSettings}
          onStopSharing={handleStopSharing}
          onLeaveRoom={handleLeaveRoom}
          subscribeStats={subscribeStats}
          pushPlayback={pushPlayback}
          pushAudioPlayback={pushAudioPlayback}
          audioNotice={audioNotice}
          exportDiagnostics={exportDiagnostics}
          subscribeSenderDiagnostics={subscribeSenderDiagnostics}
          getSenderSnapshots={getSenderSnapshots}
          exportSenderDiagnostics={exportSenderDiagnostics}
          party={{ snapshot: partySnapshot, actions: partyActions }}
          roomOwner={roomOwner}
          onKickFromRoom={handleKickFromRoom}
          onKickFromParty={handleKickFromParty}
          voiceChannels={[]}
          chatMessages={chatMessages}
          myClientId={myClientId}
          onSendChat={handleSendChat}
          onSyncChat={handleSyncChat}
          onRetryChat={handleRetryChat}
          onDownloadChatFile={handleDownloadChatFile}
          onCancelChatDownload={handleCancelChatDownload}
          chatUnread={chatUnread}
          onChatOpenChange={handleChatOpenChange}
          notice={shareNotice ?? restoredNotice}
          captureLabel={shareNotice}
          captureReason={shareReason}
          nativeSharing={shareNotice === NATIVE_SHARE_LABEL}
          nativeReport={nativeStats}
          streamResolution={streamResolution}
          measuredResolution={measuredResolution}
          streamFrameRate={streamFrameRate}
          measuredFrameRate={measuredFrameRate}
          measuredSurface={measuredSurface}
          streamerNotice={streamerNotice ?? captureNotice}
          streamerNoticeInformative={!streamerNotice && Boolean(captureNotice)}
          onSelectResolution={handleSelectResolution}
          onSelectFrameRate={handleSelectFrameRate}
          onSwitchCapture={handleSwitchCapture}
          streamLimitNotice={streamLimitNotice}
          webLimitNotice={webLimitNotice}
          webBlockedSharers={webBlockedSharers}
          onDismissWebLimitNotice={() => setWebLimitNotice(null)}
          onShowWebLimitNotice={(sharerId) => setWebLimitNotice({ sharerId, message: 'Abra pelo app ou aguarde: quando abrir uma vaga, você entra sozinho, na ordem de chegada.' })}
          onLeaveWebQueue={(sharerId) => {
            signalRef.current?.send({ type: 'leave-web-queue', sharerId });
            setWebBlockedSharers((prev) => prev.filter((id) => id !== sharerId));
            setWebLimitNotice(null);
          }}
          webSeatsReady={webSeatsReady}
          onWebSeatsTaken={() => setWebSeatsReady([])}
          gridMode={gridMode}
          onRequestStream={handleRequestStream}
          onStreamRemoved={handleStreamRemoved}
          onReconnectStream={reconnectReceiverStream}
          streamPreviews={streamPreviews}
          showDesktopCta={!isTauriDesktop() && currentDeviceCanRunDesktopApp()}
          showDesktopStabilityHint={webViewerShouldSuggestDesktop({
            isDesktopApp: isTauriDesktop(),
            isSharing,
            peers,
          })}
          qualityLimited={webQualityLimited}
          desktopCapture={isNativeStreamDesktop()}
          hideDiscordActivity={hideDiscord}
          discordConnected={discordHideSwitchVisible(isTauriDesktop(), discordStatus.connected)}
          discordAdminRestart={discordAdminRestartVisible(isTauriDesktop(), discordStatus)}
          onHideDiscordActivity={(hidden) => {
            setHideDiscordActivity(hidden);
            setHideDiscord(hidden);
          }}
          onOpenProfileSettings={(tab, anchor) => {
            if (petLockedAction) {
              resetMainOverlays();
              markPetLockedAction('settings');
            }
            setSettingsInitialTab(tab ?? 'profile');
            setSettingsInitialAnchor(anchor ?? null);
            setShowProfileSettings(true);
            if (petLockedAction) void revealPetMainWithoutResize().catch(reportPetTransitionError);
          }}
          petLockedAction={petLockedAction}
          petWatchPeerId={petWatchPeerId}
          petWatchSeq={petWatchSeq}
          petPartyNavigation={petPartyNav}
          petChatNavigation={petChatNav}
          onPetLockedActionClose={() => clearPetLockedAction(true)}
          onVoiceSettingsChanged={() => { rtcRef.current?.reloadRoomCommsSettings(); }}
          roomComms={roomCommsSnapshot}
          onToggleCommsMic={() => { rtcRef.current?.toggleRoomMic(); }}
          onToggleCommsCam={() => { rtcRef.current?.toggleRoomCam(); }}
          onCommsAppAudioMuted={handleCommsAppAudioMuted}
          onPeerVoiceVolumeChange={(peerId, percent) => { rtcRef.current?.setPeerVoiceVolume(peerId, percent); }}
        />
      )}
      </PetWindowTransition>

      {/* Overlay de reconexão: fica por cima da sala, que já está montada. */}
      {reconnectState !== 'idle' && (
        <Reconnecting
          code={roomCode}
          status={reconnectState === 'failed' ? 'failed' : 'connecting'}
          message={reconnectError}
          onRetry={reconnectCanRetry ? handleRetryReconnect : undefined}
          onCancel={handleCancelReconnect}
        />
      )}

      {/* Faixa de janela: some no topo. A Home, a sala e a reconexão não têm barra própria; some com titlebar nativa. */}
      {isTauriDesktop() && !nativeTitlebar && (screen === 'room' || reconnectState !== 'idle' || (screen === 'home' && !petLockedAction && !petWindowClosing)) && <HoverTitlebar />}

      {showDesktopPrompt && (
        <DesktopSharePrompt onContinue={handleContinueInBrowser} />
      )}

      <PetWindowTransition
        isOpen={showSettings && !petWindowClosing}
        animateWhen={!petLockedAction || petTransitionReady}
        enabled={Boolean(petLockedAction)}
        exitRequest={petTransitionVersion}
        onExited={finishPetWindowClose}
        className="fixed inset-0 z-[60]"
      >
      {showSettings && (
        <StreamSettings
          onStart={handleStartSharing}
          skipEntrance={petActionRestored || Boolean(petLockedAction)}
          externalTransition={Boolean(petLockedAction)}
          onCancel={() => {
            if (petLockedAction) {
              clearPetLockedAction(true);
              return;
            }
            setShowSettings(false);
          }}
          qualityLimited={webQualityLimited}
          nativeFallback={isTauriDesktop() && nativeFallbackReason !== null}
          nativeFallbackReason={nativeFallbackReason}
          onRetryNative={handleRetryNative}
        />
      )}
      </PetWindowTransition>
      <PetWindowTransition
        isOpen={showProfileSettings && !petWindowClosing}
        animateWhen={!petLockedAction || petTransitionReady}
        enabled={Boolean(petLockedAction)}
        exitRequest={petTransitionVersion}
        onExited={finishPetWindowClose}
        className="fixed inset-0 z-[60]"
      >
      {showProfileSettings && (
        <SettingsModal
          nickname={nickname}
          skipEntrance={petActionRestored || Boolean(petLockedAction)}
          externalTransition={Boolean(petLockedAction)}
          initialTab={settingsInitialTab}
          initialAnchor={settingsInitialAnchor}
          onClose={() => {
            if (petLockedAction) {
              clearPetLockedAction(true);
              return;
            }
            setShowProfileSettings(false);
            setSettingsInitialTab('profile');
            setSettingsInitialAnchor(null);
          }}
          onSave={handleProfileSettingsSave}
          showDiscordHide={discordHideSwitchVisible(isTauriDesktop(), discordStatus.connected)}
          discordAdminRestart={discordAdminRestartVisible(isTauriDesktop(), discordStatus)}
          onExportLogs={exportDiagnosticLogs}
        />
      )}
      </PetWindowTransition>
      <PetWindowTransition
        isOpen={showDesktopPicker && !petWindowClosing}
        animateWhen={!petLockedAction || petTransitionReady}
        enabled={Boolean(petLockedAction)}
        exitRequest={petTransitionVersion}
        onExited={finishPetWindowClose}
        className="fixed inset-0 z-[70]"
      >
      {showDesktopPicker && (
        <DesktopSourcePicker
          skipEntrance={petActionRestored || Boolean(petLockedAction)}
          externalTransition={Boolean(petLockedAction)}
          initialCaptureAudio={desktopPickerMode === 'switch' && nativeActiveRef.current ? nativeCaptureAudioRef.current : true}
          systemPicker={isLinuxDesktop()}
          onNativeStart={handlePickedStart}
          onCancel={() => {
            if (petLockedAction) {
              clearPetLockedAction(true);
              return;
            }
            setShowDesktopPicker(false);
            petCaptureActionRef.current = false;
          }}
        />
      )}
      </PetWindowTransition>
      <PetWindowTransition
        isOpen={showPetParticipants && !petWindowClosing}
        animateWhen={!petLockedAction || petTransitionReady}
        enabled={Boolean(petLockedAction)}
        exitRequest={petTransitionVersion}
        onExited={finishPetWindowClose}
        className="fixed inset-0 z-[110]"
      >
      {showPetParticipants && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
          <section role="dialog" aria-modal="true" aria-labelledby="pet-participants-title" className="flex max-h-[min(90vh,42rem)] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-line bg-surface text-on-surface shadow-modal">
            <header className="flex items-center justify-between border-b border-line-soft px-5 py-4">
              <h2 id="pet-participants-title" className="text-title font-semibold">Pessoas na sala</h2>
              <button type="button" aria-label="Fechar participantes" onClick={() => clearPetLockedAction(true)} className="rounded-lg p-2 text-on-surface-variant hover:bg-overlay/10 hover:text-on-surface">×</button>
            </header>
            <div className="overflow-y-auto p-3">
              {peers.length === 0 ? (
                <p className="p-4 text-center text-body text-on-surface-variant">Sem participantes na sala</p>
              ) : peers.map((peer) => {
                const isLive = peer.id === myPeerId ? isSharing : Boolean(peer.isSharing);
                const status = isLive ? 'Transmissão ao vivo' : peer.id === myPeerId ? 'Você' : 'Na sala';
                const canOpen = isLive;
                return (
                  <button
                    key={peer.id}
                    type="button"
                    disabled={!canOpen}
                    onClick={() => {
                      if (!canOpen) return;
                      if (peer.id === myPeerId && isSharing) {
                        void invoke('open_pet_tool_window', { tool: 'preview' })
                          .then(() => emitTo('main', 'telinha-pet-live-control', { action: 'preview' }))
                          .catch(() => {});
                        clearPetLockedAction(true);
                        return;
                      }
                      if (peer.id !== myPeerId) {
                        resetMainOverlays();
                        markPetLockedAction('watch');
                      }
                      issuePetWatch(peer.id);
                      setShowPetParticipants(false);
                      const seq = petWatchSeqRef.current;
                      // Mesma ordem do Pet: revela a `main` e só então pede a
                      // live, para a offer chegar com o WebView2 visível.
                      void revealPetMainAfterPaint(false).then(() => {
                        window.dispatchEvent(new CustomEvent('telinha-room-watch-peer', { detail: { peerId: peer.id, seq } }));
                      }).catch(reportPetTransitionError);
                    }}
                    className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-3 text-left hover:bg-overlay/[0.06] disabled:cursor-default"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 truncate font-medium">{peer.nickname}</span>
                      {peer.micMuted !== false && (
                        <span role="img" aria-label="Microfone mutado" title="Microfone mutado" className="inline-flex shrink-0 text-red-400">
                          <Icon name="mic_off" size={14} strokeWidth={2.25} />
                        </span>
                      )}
                      {peer.deafened === true && (
                        <span role="img" aria-label="Áudio da sala desligado" title="Áudio da sala desligado" className="inline-flex shrink-0 text-red-400">
                          <Icon name="headset_off" size={14} strokeWidth={2.25} />
                        </span>
                      )}
                    </span>
                    <span className={`shrink-0 text-xs ${isLive ? 'text-red-400' : 'text-subtle'}`}>{status}</span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      )}
      </PetWindowTransition>

    </>
  );
}
