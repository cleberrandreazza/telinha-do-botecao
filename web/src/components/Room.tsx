import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import { AnimatePresence } from 'motion/react';
import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import type { ChatMessage, ChatOutgoing, PeerInfo, PetPartyNavigation, StreamInfo, VoiceChannelInfo } from '../lib/types';
import { detectScreenShareSupport, readScreenShareEnvironment } from '../lib/screenShare';
import { DEFAULT_LIVE_STREAM_GAIN, clampStreamGain } from '../lib/streamVolumeGraph';
import StreamViewer from './StreamViewer';
import StatsPanel from './StatsPanel';
import ChatPanel from './ChatPanel';
import FloatingChat from './FloatingChat';
import { PARTY_PANEL_WIDTH } from './PartySessionUi';
import type { StreamResolution } from './ResolutionControl';
import type { StreamFrameRate } from './StreamSettings';
import { DesktopViewerHint } from './DesktopAppPrompt';
import { FeedbackBanner } from './ui/FeedbackBanner';
import { SHARE_SLOTS_FULL_NOTICE, areShareSlotsFull } from '../lib/grid';
import type { AudioPlaybackReport, DiagnosticsSnapshot, PlaybackSample } from '../lib/diagnostics/index';
import { useHeldVisualDispatch } from '../lib/useHeldVisualUpdate';
import { messagesForChannel } from '../lib/chat';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useNativePreviewStream } from '../hooks/useNativePreviewStream';
import { CHAT_CARD_WIDTH } from '../lib/floatingChat';
import type { DiscordSyncResult } from '../lib/discordFollow';
import type { DiscordGuild } from '../lib/discordGuild';
import { PHONE_ROOM_QUERY, WIDE_ROOM_QUERY } from '../lib/roomPanels';
import RoomParticipantsSidebar, {
  comparePeersByNameAndId,
} from './RoomParticipantsSidebar';
import RoomMeetDock from './RoomMeetDock';
import { canSeeParty } from '../lib/party/partyAudience';
import { partyEventTitle } from '../lib/party/partyPoster';
import { titleNeedsYouTubeLookup, youtubeDisplayTitle, youtubeIdFromTitle, YOUTUBE_UNTITLED } from '../lib/party/youtube';
import { useYouTubeTitleResolver } from '../lib/party/youtubeTitles';
import { collectStreamViewers, viewerCanWatchStream } from '../lib/streamAudience';
import { DESKTOP_APP_DOWNLOAD_URL } from '../lib/desktopPrompt';
import { WINDOWS_ONLY_SESSION_MESSAGE } from '../lib/devicePlatform';
import { currentDeviceSupport } from '../lib/deviceSupport';
import { loadPetSettings, savePetSettings } from '../lib/petSettings';
import LiveLobby from './LiveLobby';
import LiveStageGrid from './LiveStageGrid';
import LiveStageMenu, { type StageMenuLive } from './LiveStageMenu';
import { DESKTOP_ONLY_PARTY_MESSAGE, partyBlockedHere } from '../lib/party/browserSupport';
import ScreenTransition, { useScreenDirection } from './ScreenTransition';
import type { SectionId } from '../lib/settingsIndex';
import BroadcasterSelfPip, { type NativePipFrame } from './BroadcasterSelfPip';
import { isTauriDesktop } from '../lib/utils';
import type { StreamPreviewSnapshot } from '../lib/types';
import { capturePreviewFrameFromVideo } from '../lib/streamPreview';
import { installAudioUnlock } from '../lib/sounds';
import { placeholderReceiverStreamForMount } from '../lib/receiverStream';
import type { RoomCommsSnapshot } from '../lib/roomComms';
import WebcamStrip from './WebcamStrip';

import Icon from './ui/Icon';
import Select from './ui/Select';
import InviteNotice from './InviteNotice';
import { PartyThumb, sessionArt } from './PartySessions';
import StageHome from './StageHome';
import WatchPartyStage, { type PartyStageEntry, type WatchPartyActions } from './WatchPartyStage';
import { canKickPartyViewer, isPartyAdmin } from '../lib/party/partySteer';
import type { PartySnapshot } from '../lib/party/partyTypes';
import type { KickScope, KickTargets } from './KickMenu';
import { DEFAULT_STAGE_VIEW, type StageView } from '../lib/stageMode';
import { miniLiveLabel, partyJoinClosesLives } from '../lib/liveMini';
import { effectiveStageFocus, nextStageFocus } from '../lib/stageInteraction';
import { liveCandidates, outsideStage } from '../lib/stageMenu';
import { loadStageArrangement, moveStageOrder, saveStageArrangement, swapStageOrder, type StageArrangement } from '../lib/stageLayout';
import { isStalePetWatchSeq, petWatchAppendsToStage, rewatchAction, shouldClosePendingPetWatch, watchedStageTransition, type PetWatchRequest } from '../lib/petWatchLifecycle';
import {
  documentPictureInPicture,
  initialPipGain,
  isLivePipElement,
  livePipSize,
  preparePipDocument,
  type PipPoint,
} from '../lib/livePip';
import LivePipFrame from './LivePipFrame';
import { openVideoPip, videoPipAvailable } from '../lib/videoPip';
/** Celular deitado (altura abaixo de 500 px). */
const SHORT_ROOM_QUERY = '(max-height: 499.98px)';

/** Profundidade de cada tela do palco: ir mais fundo entra pela direita, voltar entra pela esquerda. */
const STAGE_DEPTH = { home: 0, party: 1, lives: 1, watch: 2 } as const;
type StageScreen = keyof typeof STAGE_DEPTH;

/** Palco cheio: ocupa a área toda. Em tela cheia da sala, vai até a borda de baixo. */
function stageViewportClass(fullscreen: boolean) {
  return `absolute inset-x-0 top-0 min-h-0 ${fullscreen ? 'bottom-0' : 'bottom-20 lg:bottom-0'}`;
}

interface RoomProps {
  /** Room escondida pela transição do PET: sem foco e sem ações de teclado próprias. */
  hidden?: boolean;
  /** Barra lateral aberta em coluna (preferência de Aparência). */
  sidebarExpanded?: boolean;
  /** Menu de controles da sala sempre aberto (preferência de Aparência). */
  dockExpanded?: boolean;
  code: string;
  hideRoomCode?: boolean;
  discordMode?: boolean;
  /** Canal do Discord disponível numa sala temporária: o topo mostra o botão de sincronizar. */
  discordOffer?: boolean;
  /** Servidor do Discord da sala (ou da oferta): a foto dele vira o botão de sincronizar. */
  discordGuild?: DiscordGuild | null;
  /** Pede ao servidor o canal de voz atual do Discord e entra na sala dele. */
  onSyncDiscord?: () => Promise<DiscordSyncResult>;
  myPeerId: string;
  nickname: string;
  peers: PeerInfo[];
  streams: StreamInfo[];
  getReceiverStream?: (peerId: string) => MediaStream | null;
  subscribeReceiverStream?: (peerId: string, cb: () => void) => () => void;
  localStream: MediaStream | null;
  isSharing: boolean;
  onStartSharing: () => void;
  onStopSharing: () => void;
  onLeaveRoom: () => void;
  subscribeStats?: (peerId: string, cb: (snapshot: DiagnosticsSnapshot) => void) => () => void;
  pushPlayback?: (peerId: string, sample: PlaybackSample) => boolean;
  pushAudioPlayback?: (peerId: string, report: AudioPlaybackReport) => boolean;
  audioNotice?: string | null;
  exportDiagnostics?: (peerId: string) => void;
  subscribeSenderDiagnostics?: (cb: () => void) => () => void;
  getSenderSnapshots?: () => DiagnosticsSnapshot[];
  exportSenderDiagnostics?: () => void;
  chatMessages?: ChatMessage[];
  myClientId?: string;
  onSendChat?: (payload: ChatOutgoing, channelId?: string | null) => void;
  /** Pede o histórico do fio da live ou do evento. */
  onSyncChat?: (channelId: string) => void;
  onRetryChat?: (message: ChatMessage) => void;
  onDownloadChatFile?: (message: ChatMessage) => void;
  onCancelChatDownload?: (message: ChatMessage) => void;
  chatUnread?: number;
  onChatOpenChange?: (open: boolean) => void;
  notice?: string | null;
  streamResolution?: StreamResolution;
  measuredResolution?: string | null;
  streamFrameRate?: StreamFrameRate;
  measuredFrameRate?: number | null;
  measuredSurface?: string | null;
  streamerNotice?: string | null;
  streamerNoticeInformative?: boolean;
  onSelectResolution?: (resolution: StreamResolution) => void;
  onSelectFrameRate?: (frameRate: StreamFrameRate) => void;
  onSwitchCapture?: () => void;
  streamLimitNotice?: string | null;
  webLimitNotice?: { sharerId: string; message: string } | null;
  webBlockedSharers?: string[];
  onDismissWebLimitNotice?: () => void;
  onShowWebLimitNotice?: (sharerId: string) => void;
  onLeaveWebQueue?: (sharerId: string) => void;
  /** Lives cheias que abriram vaga para esta pessoa. */
  webSeatsReady?: string[];
  onWebSeatsTaken?: () => void;
  gridMode?: import('../lib/types').GridMode;
  onRequestStream?: (peerId: string) => void;
  onStreamRemoved?: (peerId: string) => void;
  onReconnectStream?: (peerId: string) => void;
  streamPreviews?: Record<string, StreamPreviewSnapshot>;
  showDesktopCta?: boolean;
  showDesktopStabilityHint?: boolean;
  qualityLimited?: boolean;
  desktopCapture?: boolean;
  hideDiscordActivity?: boolean;
  discordConnected?: boolean;
  discordAdminRestart?: boolean;
  onHideDiscordActivity?: (hidden: boolean) => void;
  onOpenProfileSettings?: (tab?: SectionId, anchor?: string) => void;
  petLockedAction?: string | null;
  petWatchPeerId?: string | null;
  petWatchSeq?: number;
  petPartyNavigation?: PetPartyNavigation | null;
  petChatNavigation?: { sequence: number } | null;
  onPetLockedActionClose?: () => void;
  onVoiceSettingsChanged?: () => void;
  captureLabel?: string | null;
  captureReason?: string | null;
  nativeSharing?: boolean;
  nativeReport?: import('../lib/diagnostics/export').NativeStreamReport | null;
  roomComms?: RoomCommsSnapshot;
  onToggleCommsMic?: () => void;
  onToggleCommsCam?: () => void;
  onCommsAppAudioMuted?: (muted: boolean) => void;
  onPeerVoiceVolumeChange?: (peerId: string, percent: number) => void;
  /** Watch party da sala (estado e ações). Ausente: o modo Watch party some do palco. */
  party?: { snapshot: PartySnapshot; actions: WatchPartyActions };
  /** Sou dono da sala: posso remover pessoas dela. */
  roomOwner?: boolean;
  onKickFromRoom?: (peerId: string, minutes: number) => void;
  /** Quem criou uma sessão remove gente dela. */
  onKickFromParty?: (partyId: string, peerId: string, minutes: number) => void;
  voiceChannels?: VoiceChannelInfo[];
  onCreateVoiceChannel?: (name: string) => void;
  onJoinVoiceChannel?: (channelId: string | null) => void;
  onRenameVoiceChannel?: (channelId: string, name: string) => void;
}


export default function Room({
  hidden = false,
  sidebarExpanded = false,
  dockExpanded = true,
  code,
  hideRoomCode = false,
  discordMode = false,
  discordOffer = false,
  discordGuild = null,
  onSyncDiscord,
  myPeerId,
  nickname,
  peers,
  streams,
  getReceiverStream,
  subscribeReceiverStream,
  localStream,
  isSharing,
  onStartSharing,
  onStopSharing,
  onLeaveRoom,
  subscribeStats,
  pushPlayback,
  pushAudioPlayback,
  audioNotice,
  exportDiagnostics,
  subscribeSenderDiagnostics,
  getSenderSnapshots,
  exportSenderDiagnostics,
  chatMessages = [],
  myClientId,
  onSendChat,
  onSyncChat,
  onRetryChat,
  onDownloadChatFile,
  onCancelChatDownload,
  chatUnread = 0,
  onChatOpenChange,
  notice,
  streamerNotice = null,
  streamerNoticeInformative = false,
  onSwitchCapture,
  streamLimitNotice = null,
  webLimitNotice = null,
  webBlockedSharers = [],
  onDismissWebLimitNotice,
  onShowWebLimitNotice,
  onLeaveWebQueue,
  webSeatsReady,
  onWebSeatsTaken,
  onRequestStream,
  onStreamRemoved,
  onReconnectStream,
  streamPreviews = {},
  showDesktopCta = false,
  showDesktopStabilityHint = false,
  desktopCapture = false,
  hideDiscordActivity = false,
  discordConnected = false,
  discordAdminRestart = false,
  onHideDiscordActivity,
  onOpenProfileSettings,
  petLockedAction = null,
  petWatchPeerId = null,
  petWatchSeq = 0,
  petPartyNavigation = null,
  petChatNavigation = null,
  onPetLockedActionClose,
  onVoiceSettingsChanged,
  captureLabel = null,
  captureReason = null,
  nativeSharing = false,
  nativeReport = null,
  roomComms,
  onToggleCommsMic,
  onToggleCommsCam,
  onCommsAppAudioMuted,
  onPeerVoiceVolumeChange,
  party,
  roomOwner = false,
  onKickFromRoom,
  onKickFromParty,
  voiceChannels = [],
  onCreateVoiceChannel,
  onJoinVoiceChannel,
  onRenameVoiceChannel,
}: RoomProps) {
  // A sala sempre abre no home, a lista de opções do palco. Só o PET pede
  // party/watch explicitamente; as Lives continuam a um clique no cartão.
  const [stageView, setStageView] = useState<StageView>(() =>
    petLockedAction === 'party' || petLockedAction === 'join-party'
      ? 'party'
      : petLockedAction === 'watch' ? 'watch' : DEFAULT_STAGE_VIEW,
  );
  const [partyEntry, setPartyEntry] = useState<PartyStageEntry>({
    seq: 0,
    mode: petLockedAction === 'join-party' ? 'session' : 'new',
  });
  const openPartyStage = (mode: PartyStageEntry['mode']) => {
    setPartyEntry((current) => ({ seq: current.seq + 1, mode }));
    setStageView('party');
  };
  const handlePlayerOpenChange = useCallback((open: boolean) => {
    setEventPlayerOpen(open);
    if (!open) {
      setPartyEntry((current) => current.mode === 'session' ? { ...current, mode: 'list' } : current);
    }
  }, []);
  useEffect(() => {
    if (petLockedAction === 'join-party') openPartyStage('session');
    else if (petLockedAction === 'watch') setStageView('watch');
  }, [petLockedAction]);
  /** A maior sequência de navegação à Party já consumida. */
  const petPartyNavConsumedRef = useRef(0);
  useEffect(() => {
    if (!petPartyNavigation) return;
    if (petPartyNavigation.sequence <= petPartyNavConsumedRef.current) return;
    petPartyNavConsumedRef.current = petPartyNavigation.sequence;
    if (petPartyNavigation.destination === 'event' && petPartyNavigation.partyId) openEvent(petPartyNavigation.partyId);
    else openPartyStage('new');
  }, [petPartyNavigation]);

  const [dismissedInviteKey, setDismissedInviteKey] = useState<string | null>(null);
  const prevWatchedCount = useRef(0);
  const [volumeByPeer, setVolumeByPeer] = useState<Record<string, number>>({});
  const [showSenderStats, setShowSenderStats] = useState(() => petLockedAction === 'live-diagnostics');
  const [senderSnapshots, setSenderSnapshots] = useState<DiagnosticsSnapshot[]>([]);
  const [senderConnectionId, setSenderConnectionId] = useState<string | null>(null);
  const [mouseInactive, setMouseInactive] = useState(false);
  const [isRoomFullscreen, setIsRoomFullscreen] = useState(false);
  // A lista lembra o último estado (nesta máquina) e volta assim na próxima sala.
  const [chatOpen, setChatOpen] = useState(false);
  /** Painel Fila/Pessoas da watch party aberto, com o jeito de fechá-lo. */
  const [partySidePanel, setPartySidePanel] = useState<{ width: number; close: () => void } | null>(null);
  const handlePartySidePanel = useCallback((close: (() => void) | null) => {
    setPartySidePanel(close && { width: PARTY_PANEL_WIDTH, close });
  }, []);
  const petChatNavConsumedRef = useRef(0);
  useEffect(() => {
    if (!petChatNavigation || petChatNavigation.sequence <= petChatNavConsumedRef.current) return;
    petChatNavConsumedRef.current = petChatNavigation.sequence;
    setChatOpen(true);
  }, [petChatNavigation]);
  /** Player do evento na tela. A lista e Nova sessão avisam falso. */
  const [eventPlayerOpen, setEventPlayerOpen] = useState(false);
  const [desktopHintDismissed, setDesktopHintDismissed] = useState(false);
  const [appAudioMuted, setAppAudioMuted] = useState(false);
  const [petVisible, setPetVisible] = useState(() => loadPetSettings().visible);
  const duckingFactor = roomComms?.attenuationFactor ?? 1;
  const [watchedPeerIds, setWatchedPeerIds] = useState<string[]>([]);
  /** Live destacada no palco. Cai sozinha quando a live sai ou sobra uma só. */
  const [focusPeerId, setFocusPeerId] = useState<string | null>(null);
  /** Ordenação do palco ("Caber na tela" ou "Linha"), salva para a próxima abertura do app. */
  const [stageArrangement, setStageArrangement] = useState<StageArrangement>(() => loadStageArrangement());
  /** Proporção (largura / altura) de cada live, ditada pelo próprio vídeo. */
  const [liveAspects, setLiveAspects] = useState<Record<string, number>>({});
  /** Voltar da live não cria o mini player. O PiP é que pede a miniatura. */
  const [hideLiveMini, setHideLiveMini] = useState(false);
  const [pipWindow, setPipWindow] = useState<Window | null>(null);
  const [pipOpening, setPipOpening] = useState(false);
  const [pipLevel, setPipLevel] = useState(DEFAULT_LIVE_STREAM_GAIN);
  const [pipMuted, setPipMuted] = useState(false);
  const [pipPosition, setPipPosition] = useState<PipPoint | null>(null);
  const [pipFullscreen, setPipFullscreen] = useState(false);
  const [noticeVisible, setNoticeVisible] = useState(false);
  const [selfPipOpen, setSelfPipOpen] = useState(() => petLockedAction === 'live-preview');
  const [selfPipExpanded, setSelfPipExpanded] = useState(false);
  const [nativePipFrame, setNativePipFrame] = useState<NativePipFrame | null>(null);
  const [petPreviewWindowReady, setPetPreviewWindowReady] = useState(false);
  const [petDiagnosticsWindowReady, setPetDiagnosticsWindowReady] = useState(false);
  const [receiverStreamEpoch, setReceiverStreamEpoch] = useState<Record<string, number>>({});

  const nativePipMode = nativeSharing && desktopCapture && isTauriDesktop();
  const canSelfPip = isSharing && (nativePipMode || Boolean(localStream));
  /** A janela solta do Pet já mostra o vídeo real e não precisa mais dos JPEGs. */
  const [petPreviewLive, setPetPreviewLive] = useState(false);
  /** Miniatura à vista aqui na sala (com a janela do Pet aberta ela fica escondida). */
  const dockPreviewOpen = canSelfPip && selfPipOpen && petLockedAction !== 'live-preview';
  const nativePreviewStream = useNativePreviewStream(nativePipMode && dockPreviewOpen);
  const selfPreviewStream = nativePipMode ? nativePreviewStream : localStream;
  const dockNeedsFrames = dockPreviewOpen && !nativePreviewStream;
  const petNeedsFrames = petPreviewWindowReady && canSelfPip && !petPreviewLive;

  useEffect(() => {
    if (!isTauriDesktop()) return;
    let cancelled = false;
    let stop: (() => void) | undefined;
    void listen<{ live: boolean }>('telinha-pet-preview-live', ({ payload }) => setPetPreviewLive(payload.live))
      .then((unlisten) => { if (cancelled) unlisten(); else stop = unlisten; }).catch(() => {});
    return () => { cancelled = true; stop?.(); };
  }, []);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    void listen<{ action: 'preview' | 'diagnostics' }>('telinha-pet-live-control', ({ payload }) => {
      setStageView('lives');
      if (payload.action === 'preview' && canSelfPip) setSelfPipOpen(true);
      if (payload.action === 'diagnostics' && isSharing) setShowSenderStats(true);
    }).then((unlisten) => { if (cancelled) unlisten(); else stop = unlisten; }).catch(() => {});
    let stopToolReady: (() => void) | undefined;
    let stopToolClose: (() => void) | undefined;
    let stopSelect: (() => void) | undefined;
    let stopExport: (() => void) | undefined;
    void listen<{ tool: 'preview' | 'diagnostics' }>('telinha-pet-tool-ready', ({ payload }) => {
      if (payload.tool === 'preview') {
        setPetPreviewWindowReady(true);
        if (canSelfPip) setSelfPipOpen(true);
      }
      else setPetDiagnosticsWindowReady(true);
      void emitTo('pet', 'telinha-pet-activity', {
        sharing: isSharing,
        watchParty: party?.snapshot.joined === true,
        viewerCount: collectStreamViewers(peers, myPeerId, myPeerId, watchedPeerIds).length,
      }).catch(() => {});
    }).then((unlisten) => { if (cancelled) unlisten(); else stopToolReady = unlisten; }).catch(() => {});
    void listen<{ tool: 'preview' | 'diagnostics' }>('telinha-pet-tool-close', ({ payload }) => {
      if (payload.tool === 'preview') {
        setPetPreviewWindowReady(false);
        setPetPreviewLive(false);
        setSelfPipOpen(false);
      } else {
        setPetDiagnosticsWindowReady(false);
        setShowSenderStats(false);
      }
    }).then((unlisten) => { if (cancelled) unlisten(); else stopToolClose = unlisten; }).catch(() => {});
    void listen<{ connectionId: string }>('telinha-pet-diagnostics-select', ({ payload }) => {
      setSenderConnectionId(payload.connectionId);
    }).then((unlisten) => { if (cancelled) unlisten(); else stopSelect = unlisten; }).catch(() => {});
    void listen('telinha-pet-tool-export', () => exportSenderDiagnostics?.())
      .then((unlisten) => { if (cancelled) unlisten(); else stopExport = unlisten; }).catch(() => {});
    return () => {
      cancelled = true;
      stop?.();
      stopToolReady?.();
      stopToolClose?.();
      stopSelect?.();
      stopExport?.();
    };
  }, [canSelfPip, isSharing, exportSenderDiagnostics, peers, myPeerId, party?.snapshot.joined, watchedPeerIds]);

  useEffect(() => {
    if (!isTauriDesktop()) return;
    void emitTo('pet', 'telinha-pet-activity', {
      sharing: isSharing,
      watchParty: party?.snapshot.joined === true,
      viewerCount: collectStreamViewers(peers, myPeerId, myPeerId, watchedPeerIds).length,
    }).catch(() => {});
  }, [isSharing, party?.snapshot.joined, peers, myPeerId, watchedPeerIds]);

  const stageRef = useRef<HTMLDivElement>(null);
  const pipHostRef = useRef<HTMLDivElement | null>(null);
  const pipWindowRef = useRef<Window | null>(null);
  const pipOpeningRef = useRef(false);
  const viewedStageRef = useRef<StageView>('home');
  /** Desktop: mini player no PiP de vídeo (janela do sistema, fora do app). */
  const [videoPipActive, setVideoPipActive] = useState(false);
  const videoPipCloseRef = useRef<(() => void) | null>(null);
  const videoPipOpeningRef = useRef(false);
  const videoPipSourcesRef = useRef<() => Array<{ stream: MediaStream | null; label: string }>>(() => []);
  const mouseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const wideRoom = useMediaQuery(WIDE_ROOM_QUERY);
  const phoneRoom = useMediaQuery(PHONE_ROOM_QUERY);
  /** Celular deitado: com live ou sessão no palco, a faixa de cima some para o vídeo usar a altura toda. */
  const shortRoom = useMediaQuery(SHORT_ROOM_QUERY);

  const myVoiceChannelId = peers.find((peer) => peer.id === myPeerId)?.voiceChannelId ?? null;
  const myVoiceChannel = voiceChannels.find((channel) => channel.id === myVoiceChannelId) ?? null;
  const visibleParties = (party?.snapshot.parties ?? []).filter((item) => canSeeParty(item, myVoiceChannelId, voiceChannels, myPeerId));
  /** Evento escolhido na barra lateral: entra nele e abre o player. Fonte que não toca aqui abre a lista, que explica e oferece o app. */
  const openEvent = (partyId: string) => {
    const target = visibleParties.find((item) => item.partyId === partyId);
    if (!target || partyBlockedHere(target.source, isTauriDesktop())) {
      openPartyStage('list');
      return;
    }
    party?.actions.join(partyId);
    openPartyStage('session');
  };
  const youtubeTitleIds = useMemo(() => {
    const ids = new Set<string>();
    for (const item of party?.snapshot.parties ?? []) {
      if (item.source.kind === 'youtube' && titleNeedsYouTubeLookup(item.source.title, item.source.videoId)) ids.add(item.source.videoId);
      for (const queued of item.queue ?? []) {
        if (queued.source.kind === 'youtube' && titleNeedsYouTubeLookup(queued.source.title, queued.source.videoId)) ids.add(queued.source.videoId);
      }
    }
    for (const channel of voiceChannels) {
      const id = youtubeIdFromTitle(channel.name);
      if (id) ids.add(id);
    }
    return [...ids];
  }, [party?.snapshot.parties, voiceChannels]);
  useYouTubeTitleResolver(youtubeTitleIds);
  const linkedPartyId = myVoiceChannel?.kind === 'party' ? myVoiceChannel.partyId ?? null : null;
  const linkedParty = linkedPartyId
    ? party?.snapshot.parties.find((item) => item.partyId === linkedPartyId) ?? null
    : null;
  const partyInviteKey = linkedPartyId ? `${myVoiceChannelId}:${linkedPartyId}` : null;
  const alreadyInLinkedParty = Boolean(
    linkedPartyId && party?.snapshot.joined && party.snapshot.party?.partyId === linkedPartyId,
  );
  // Quem acabou de sair do player para ver a thumb não recebe o convite de novo.
  // O convite volta se sair do canal e entrar outra vez.
  const wasInLinkedPartyRef = useRef(false);
  const leftPartyInviteKeyRef = useRef<string | null>(null);
  if (!partyInviteKey || (leftPartyInviteKeyRef.current && leftPartyInviteKeyRef.current !== partyInviteKey)) {
    leftPartyInviteKeyRef.current = null;
    wasInLinkedPartyRef.current = false;
  }
  if (alreadyInLinkedParty) {
    wasInLinkedPartyRef.current = true;
    leftPartyInviteKeyRef.current = null;
  } else if (wasInLinkedPartyRef.current && partyInviteKey) {
    leftPartyInviteKeyRef.current = partyInviteKey;
    wasInLinkedPartyRef.current = false;
  }
  const partyInvite = linkedParty && partyInviteKey && !alreadyInLinkedParty && dismissedInviteKey !== partyInviteKey && leftPartyInviteKeyRef.current !== partyInviteKey
    ? {
      key: partyInviteKey,
      title: partyEventTitle(linkedParty),
      partyId: linkedPartyId,
      art: sessionArt(linkedParty, 'card'),
      blocked: partyBlockedHere(linkedParty.source, isTauriDesktop()),
    }
    : null;
  useEffect(() => {
    if (dismissedInviteKey && dismissedInviteKey !== partyInviteKey) setDismissedInviteKey(null);
  }, [dismissedInviteKey, partyInviteKey]);
  useEffect(() => {
    onCommsAppAudioMuted?.(appAudioMuted);
  }, [appAudioMuted, onCommsAppAudioMuted]);

  useEffect(() => {
    if (!isTauriDesktop()) return;
    let alive = true;
    const refresh = () => {
      void invoke<boolean>('get_pet_visible')
        .then((visible) => { if (alive) setPetVisible(Boolean(visible)); })
        .catch(() => {});
    };
    refresh();
    const unlisten = listen<boolean>('telinha-pet-visibility', ({ payload }) => {
      if (alive) setPetVisible(Boolean(payload));
    });
    return () => {
      alive = false;
      void unlisten.then((stop) => stop()).catch(() => {});
    };
  }, []);

  const handleTogglePet = useCallback(async () => {
    if (!isTauriDesktop()) return;
    try {
      const currentlyVisible = await invoke<boolean>('get_pet_visible');
      const nextVisible = !currentlyVisible;
      const next = { ...loadPetSettings(), visible: nextVisible };
      savePetSettings(next);
      await invoke('apply_pet_settings', { settings: next });
      if (nextVisible) await invoke('show_pet_window');
      void emitTo('pet', 'telinha-pet-settings', next).catch(() => {});
      setPetVisible(nextVisible);
    } catch {
      // Sem resposta do backend o botao mantem o estado atual.
    }
  }, []);

  useEffect(() => {
    if (!notice) {
      setNoticeVisible(false);
      return;
    }
    setNoticeVisible(true);
    const timer = window.setTimeout(() => setNoticeVisible(false), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const screenShare = useMemo(() => detectScreenShareSupport(readScreenShareEnvironment()), []);
  /** Microfone, câmera e tela só aparecem quando o navegador consegue usar. */
  const deviceSupport = useMemo(() => currentDeviceSupport(), []);
  const peerPings = useMemo(
    () =>
      Object.entries(roomComms?.peerRtt ?? {})
        .filter(([id]) => id !== myPeerId)
        .flatMap(([id, ms]) => {
          const peer = peers.find((p) => p.id === id);
          return peer ? [{ id, nickname: peer.nickname, ms }] : [];
        }),
    [roomComms?.peerRtt, peers, myPeerId],
  );
  const otherSharers = peers.filter((p) => p.isSharing && p.id !== myPeerId).length;
  const shareSlotsFull = !isSharing && areShareSlotsFull(otherSharers);
  const canShare = isSharing || (screenShare.supported && !shareSlotsFull);
  const someoneLive = otherSharers > 0;

  const remoteStreams = useMemo(
    () => streams.filter((s) => s.peerId !== myPeerId),
    [streams, myPeerId],
  );
  const stageSlotCount = watchedPeerIds.length;

  // A primeira live (lista da sala ou Lives) abre o palco. As seguintes só entram pelo botão do cabeçalho.
  // Fechar a última live de um watch do PET devolve o controle ao PET; fora do PET, volta para as Lives.
  const petLockedActionRef = useRef(petLockedAction);
  petLockedActionRef.current = petLockedAction;
  const onPetLockedActionCloseRef = useRef(onPetLockedActionClose);
  onPetLockedActionCloseRef.current = onPetLockedActionClose;
  // Antes da pintura: fechar a última live já cai na Home sem piscar a listagem
  // (com `watch` vazio, o render do meio mostrava `lives` por um quadro).
  useLayoutEffect(() => {
    const previous = prevWatchedCount.current;
    const next = watchedPeerIds.length;
    prevWatchedCount.current = next;
    const transition = watchedStageTransition(previous, next, petLockedActionRef.current === 'watch');
    if (transition === 'open') setStageView('watch');
    else if (transition === 'close-pet') onPetLockedActionCloseRef.current?.();
    else if (transition === 'back-home') setStageView((view) => (view === 'watch' ? 'home' : view));
  }, [watchedPeerIds.length]);
  const myStreamAudience = useMemo(
    () => collectStreamViewers(peers, myPeerId, myPeerId, watchedPeerIds),
    [peers, myPeerId, watchedPeerIds],
  );

  const publicLivePeers = useMemo(
    () =>
      peers
        .filter((peer) => peer.isSharing && peer.id !== myPeerId && peer.streamAudience !== 'channel')
        .sort(comparePeersByNameAndId),
    [peers, myPeerId],
  );

  const publicLives = useMemo(
    () =>
      publicLivePeers.map((peer) => ({
        peer,
        preview: streamPreviews[peer.id] ?? null,
        viewerCount: collectStreamViewers(peers, peer.id, myPeerId, watchedPeerIds).length,
      })),
    [publicLivePeers, streamPreviews, peers, myPeerId, watchedPeerIds],
  );


  // Live destacada que saiu do palco ou sobrou uma só: o destaque cai.
  useEffect(() => {
    if (focusPeerId !== null && effectiveStageFocus(focusPeerId, watchedPeerIds) === null) setFocusPeerId(null);
  }, [focusPeerId, watchedPeerIds]);

  const resolveHoverStreamPreview = useCallback(
    (peerId: string): StreamPreviewSnapshot | null => {
      const cached = streamPreviews[peerId];
      if (cached?.dataUrl) return cached;
      if (!watchedPeerIds.includes(peerId)) return null;
      const video = document.querySelector<HTMLVideoElement>(`video[data-stage-peer="${peerId}"]`);
      if (!video) return null;
      return capturePreviewFrameFromVideo(peerId, video);
    },
    [streamPreviews, watchedPeerIds],
  );

  const commitSenderDiagnostics = useHeldVisualDispatch((next: DiagnosticsSnapshot[]) => {
    setSenderSnapshots(next);
    setSenderConnectionId((current) => {
      if (current && next.some((item) => item.sample.connectionId === current)) return current;
      return next[0]?.sample.connectionId ?? null;
    });
  });

  useEffect(() => {
    if (!showSenderStats || !subscribeSenderDiagnostics || !getSenderSnapshots) return;
    const pull = () => commitSenderDiagnostics(getSenderSnapshots());
    pull();
    return subscribeSenderDiagnostics(pull);
  }, [showSenderStats, subscribeSenderDiagnostics, getSenderSnapshots, commitSenderDiagnostics]);

  useEffect(() => {
    if (!isSharing) setShowSenderStats(false);
  }, [isSharing]);

  useEffect(() => {
    if (isSharing || !petPreviewWindowReady) return;
    void emitTo('pet-tool-preview', 'telinha-pet-preview-frame', null).catch(() => {});
  }, [isSharing, petPreviewWindowReady]);

  useEffect(() => {
    if (isSharing) return;
    setSelfPipOpen(false);
    setSelfPipExpanded(false);
    setNativePipFrame(null);
  }, [isSharing]);

  useEffect(() => {
    if (!selfPipOpen) setSelfPipExpanded(false);
  }, [selfPipOpen]);

  useEffect(() => {
    if (!nativePipMode) return;
    // JPEG só enquanto alguma prévia ainda espera o vídeo real.
    if (!dockNeedsFrames && !petNeedsFrames) {
      void invoke('set_native_broadcast_preview', { active: false }).catch(() => {});
      setNativePipFrame(null);
      return;
    }
    void invoke('set_native_broadcast_preview', { active: true, expanded: selfPipExpanded }).catch(() => {});
    let unlisten: (() => void) | undefined;
    void listen<NativePipFrame>('broadcaster-preview', (event) => {
      setNativePipFrame(event.payload);
      if (petPreviewWindowReady) void emitTo('pet-tool-preview', 'telinha-pet-preview-frame', event.payload).catch(() => {});
    }).then((dispose) => { unlisten = dispose; });
    return () => {
      unlisten?.();
      void invoke('set_native_broadcast_preview', { active: false }).catch(() => {});
    };
  }, [nativePipMode, dockNeedsFrames, petNeedsFrames, selfPipExpanded, petPreviewWindowReady]);

  useEffect(() => {
    if (!petPreviewWindowReady || !nativePipMode || !nativePipFrame) return;
    void emitTo('pet-tool-preview', 'telinha-pet-preview-frame', nativePipFrame).catch(() => {});
  }, [petPreviewWindowReady, nativePipMode, nativePipFrame]);

  useEffect(() => {
    if (!isTauriDesktop() || !petPreviewWindowReady || nativePipMode || !localStream) return;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = localStream;
    void video.play().catch(() => {});
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    const timer = window.setInterval(() => {
      if (!context || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
      const scale = Math.min(1, 854 / video.videoWidth, 480 / video.videoHeight);
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      void emitTo('pet-tool-preview', 'telinha-pet-preview-frame', {
        dataUrl: canvas.toDataURL('image/jpeg', 0.72),
        width: canvas.width,
        height: canvas.height,
      }).catch(() => {});
    }, 500);
    return () => {
      window.clearInterval(timer);
      video.pause();
      video.srcObject = null;
    };
  }, [localStream, nativePipMode, petPreviewWindowReady]);

  const blockedSharers = useMemo(() => new Set(webBlockedSharers), [webBlockedSharers]);

  useEffect(() => {
    setWatchedPeerIds((prev) => {
      const next = prev.filter((id) => {
        if (blockedSharers.has(id)) return false;
        if (remoteStreams.some((s) => s.peerId === id)) return true;
        return peers.some((p) => p.id === id && p.isSharing);
      });
      if (next.length === prev.length && next.every((id, index) => id === prev[index])) return prev;
      return next;
    });
  }, [remoteStreams, peers, blockedSharers]);

  useEffect(() => {
    if (!webLimitNotice?.sharerId) return;
    setWatchedPeerIds((prev) => prev.filter((id) => id !== webLimitNotice.sharerId));
    setVolumeByPeer((prev) => {
      if (!(webLimitNotice.sharerId in prev)) return prev;
      const next = { ...prev };
      delete next[webLimitNotice.sharerId];
      return next;
    });
  }, [webLimitNotice]);

  useEffect(() => {
    // Escondida pelo PET, a Room não reage ao Escape da interface visível.
    if (!webLimitNotice || hidden) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onDismissWebLimitNotice?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [webLimitNotice, onDismissWebLimitNotice, hidden]);

  useEffect(() => {
    if (!subscribeReceiverStream) return;
    const unsubs = watchedPeerIds.map((peerId) =>
      subscribeReceiverStream(peerId, () => {
        setReceiverStreamEpoch((prev) => ({ ...prev, [peerId]: (prev[peerId] ?? 0) + 1 }));
      }),
    );
    return () => unsubs.forEach((unsub) => unsub());
  }, [watchedPeerIds, subscribeReceiverStream]);

  useEffect(() => {
    setVolumeByPeer((prev) => {
      let next: Record<string, number> | null = null;
      for (const peerId of watchedPeerIds) {
        if (prev[peerId] != null) continue;
        if (!next) next = { ...prev };
        next[peerId] = DEFAULT_LIVE_STREAM_GAIN;
      }
      return next ?? prev;
    });
  }, [watchedPeerIds]);

  const setPeerVolume = useCallback((peerId: string, level: number) => {
    setVolumeByPeer((prev) => ({ ...prev, [peerId]: level }));
  }, []);

  /** Um slider para todas as lives que estão dentro do PiP. */
  const setLivePipGain = useCallback((level: number) => {
    const gain = clampStreamGain(level);
    setPipLevel(gain);
    setPipMuted(gain <= 0);
    setVolumeByPeer((prev) => {
      const next = { ...prev };
      for (const id of watchedPeerIds) next[id] = gain;
      return next;
    });
  }, [watchedPeerIds]);

  const togglePipMute = useCallback(() => {
    if (pipMuted) {
      if (pipLevel <= 0) setLivePipGain(DEFAULT_LIVE_STREAM_GAIN);
      else setPipMuted(false);
      return;
    }
    setPipMuted(true);
  }, [pipMuted, pipLevel, setLivePipGain]);

  const onPipFullscreen = useCallback((active: boolean) => setPipFullscreen(active), []);

  const handleWatch = useCallback(
    (peerId: string): boolean => {
      if (peerId === myPeerId) return false;
      const peer = peers.find((p) => p.id === peerId);
      if (!peer?.isSharing) return false;
      const mine = peers.find((item) => item.id === myPeerId);
      if (!viewerCanWatchStream(peer, mine?.voiceChannelId)) return false;
      if (watchedPeerIds.includes(peerId)) return false;
      if (blockedSharers.has(peerId)) {
        onShowWebLimitNotice?.(peerId);
        return false;
      }

      installAudioUnlock();
      onRequestStream?.(peerId);
      // Funcional: dois pedidos seguidos do PET não se sobrescrevem.
      setWatchedPeerIds((prev) => (prev.includes(peerId) ? prev : [...prev, peerId]));
      setVolumeByPeer((prev) => ({ ...prev, [peerId]: DEFAULT_LIVE_STREAM_GAIN }));
      return true;
    },
    [myPeerId, peers, watchedPeerIds, blockedSharers, onRequestStream, onShowWebLimitNotice],
  );

  // Abriu vaga: entra sozinho. Com outra live no palco, esta se junta a ela.
  useEffect(() => {
    if (!webSeatsReady?.length) return;
    onWebSeatsTaken?.();
    if (webSeatsReady.map((peerId) => handleWatch(peerId)).some(Boolean)) {
      setHideLiveMini(true);
      setStageView('watch');
    }
  }, [webSeatsReady, onWebSeatsTaken, handleWatch]);

  /** Na lista, entrar troca a seleção. Não empilha: empilhar continua no botão do palco. */
  const enterLiveFromList = useCallback(
    (peerId: string) => {
      if (peerId === myPeerId) return;
      const peer = peers.find((p) => p.id === peerId);
      if (!peer?.isSharing) return;
      const mine = peers.find((item) => item.id === myPeerId);
      if (!viewerCanWatchStream(peer, mine?.voiceChannelId)) return;
      if (blockedSharers.has(peerId)) {
        onShowWebLimitNotice?.(peerId);
        return;
      }

      installAudioUnlock();
      const dropping = watchedPeerIds.filter((id) => id !== peerId);
      for (const id of dropping) onStreamRemoved?.(id);
      if (!watchedPeerIds.includes(peerId)) onRequestStream?.(peerId);
      setWatchedPeerIds([peerId]);
      setVolumeByPeer((prev) => {
        const next: Record<string, number> = {};
        next[peerId] = prev[peerId] ?? DEFAULT_LIVE_STREAM_GAIN;
        return next;
      });
      setHideLiveMini(true);
      setStageView('watch');
    },
    [myPeerId, peers, watchedPeerIds, blockedSharers, onRequestStream, onStreamRemoved, onShowWebLimitNotice],
  );

  /** Fecha a conversa da live: a coluna some e a seleção do fio também. O assento de voz fica. */
  const leaveLiveChat = useCallback(() => {
  }, []);

  const handleStopWatchingPeer = useCallback(
    (peerId: string) => {
      const nextWatched = watchedPeerIds.filter((id) => id !== peerId);
      if (nextWatched.length === 0) leaveLiveChat();
      setWatchedPeerIds(nextWatched);
      setVolumeByPeer((prev) => {
        if (!(peerId in prev)) return prev;
        const next = { ...prev };
        delete next[peerId];
        return next;
      });
      onStreamRemoved?.(peerId);
    },
    [onStreamRemoved, watchedPeerIds, leaveLiveChat],
  );

  /** A ordem de watchedPeerIds é a ordem da grade. */
  const reorderWatchedPeer = useCallback((peerId: string, toIndex: number) => {
    setWatchedPeerIds((prev) => moveStageOrder(prev, peerId, toIndex));
  }, []);
  const moveWatchedPeer = useCallback((peerId: string, direction: -1 | 1) => {
    setWatchedPeerIds((prev) => moveStageOrder(prev, peerId, prev.indexOf(peerId) + direction));
  }, []);

  const releaseDocumentPip = useCallback((pip: Window) => {
    const host = pipHostRef.current;
    if (host && host.isConnected && host.ownerDocument !== document) {
      document.body.appendChild(host);
      host.remove();
    }
    if (pipWindowRef.current === pip) pipWindowRef.current = null;
    pipOpeningRef.current = false;
    setPipWindow(null);
    setPipOpening(false);
    // Fechar a janela com o palco aberto não esconde a live. Fechar a janela fora do palco some com a miniatura.
    if (viewedStageRef.current !== 'watch') setHideLiveMini(true);
  }, []);

  /**
   * Abre o mini player da grade. Prefere uma janela de verdade (Document PiP);
   * se o navegador não tiver ou recusar, o painel flutua dentro da página.
   * O requestWindow precisa do clique, senão o browser recusa.
   */
  const minimizeLives = useCallback(() => {
    const active = document.fullscreenElement;
    if (active && !isLivePipElement(active)) void document.exitFullscreen();
    setHideLiveMini(false);
    setStageView('lives');

    if (pipWindowRef.current && !pipWindowRef.current.closed) {
      pipWindowRef.current.focus();
      return;
    }
    if (pipOpeningRef.current) return;
    if (videoPipCloseRef.current || videoPipOpeningRef.current) return;

    const start = initialPipGain(watchedPeerIds.map((id) => volumeByPeer[id] ?? DEFAULT_LIVE_STREAM_GAIN));
    setPipLevel(start);
    setPipMuted(false);
    setVolumeByPeer((prev) => {
      const next = { ...prev };
      for (const id of watchedPeerIds) next[id] = start;
      return next;
    });

    // No desktop o WebView2 recusa a janela do Document PiP ("no window"): o mini player
    // sai do app pelo PiP de vídeo. Se nem isso der, fica flutuando dentro do app.
    if (isTauriDesktop() && videoPipAvailable()) {
      videoPipOpeningRef.current = true;
      setVideoPipActive(true);
      void openVideoPip(() => videoPipSourcesRef.current(), () => {
        videoPipCloseRef.current = null;
        setVideoPipActive(false);
        if (viewedStageRef.current !== 'watch') setHideLiveMini(true);
      })
        .then((close) => { videoPipCloseRef.current = close; })
        .catch(() => { setVideoPipActive(false); })
        .finally(() => { videoPipOpeningRef.current = false; });
      return;
    }

    const api = documentPictureInPicture();
    if (!api) {
      setPipWindow(null);
      setPipOpening(false);
      return;
    }

    pipOpeningRef.current = true;
    setPipOpening(true);
    const names = watchedPeerIds.map((id) => peers.find((peer) => peer.id === id)?.nickname ?? 'Transmissão');
    const size = livePipSize(Math.max(1, watchedPeerIds.length), window.innerWidth);
    void api.requestWindow({ width: size.width, height: Math.max(240, size.height) })
      .then((pip) => {
        if (pipWindowRef.current && pipWindowRef.current !== pip && !pipWindowRef.current.closed) {
          pip.close();
          return;
        }
        try {
          preparePipDocument(pip.document, miniLiveLabel(names) || 'Live');
        } catch {
          // A janela segue mesmo sem o CSS do app.
        }
        pip.addEventListener('pagehide', () => releaseDocumentPip(pip), { once: true });
        pipWindowRef.current = pip;
        pipOpeningRef.current = false;
        setPipWindow(pip);
        setPipOpening(false);
      })
      .catch(() => {
        pipWindowRef.current = null;
        pipOpeningRef.current = false;
        setPipWindow(null);
        setPipOpening(false);
      });
  }, [peers, releaseDocumentPip, volumeByPeer, watchedPeerIds]);

  const stopWatchingAll = useCallback(() => {
    if (watchedPeerIds.length === 0) return;
    leaveLiveChat();
    const closing = watchedPeerIds;
    setWatchedPeerIds([]);
    setVolumeByPeer((prev) => {
      const next = { ...prev };
      for (const peerId of closing) delete next[peerId];
      return next;
    });
    for (const peerId of closing) onStreamRemoved?.(peerId);
  }, [watchedPeerIds, onStreamRemoved, leaveLiveChat]);

  /** Home a partir das Lives também solta as que estiverem no mini player. */
  const backHomeFromLives = useCallback(() => {
    setHideLiveMini(true);
    if (watchedPeerIds.length > 0) stopWatchingAll();
    setStageView('home');
  }, [stopWatchingAll, watchedPeerIds.length]);

  // Entrar numa sessão nova da watch party deixa as lives antigas para trás.
  const joinedSessionId = party?.snapshot.joined ? party.snapshot.party?.partyId ?? null : null;
  const prevJoinedSessionRef = useRef(joinedSessionId);
  useEffect(() => {
    const previous = prevJoinedSessionRef.current;
    prevJoinedSessionRef.current = joinedSessionId;
    if (partyJoinClosesLives(previous, joinedSessionId)) stopWatchingAll();
  }, [joinedSessionId, stopWatchingAll]);


  // Trocas de tela do palco com direção, no mesmo padrão da watch party. A watch party cuida das
  // próprias entradas (e o YouTube não pode ter animação por cima do iframe), então fica de fora.
  const watching = watchedPeerIds.length > 0;
  /** Sem watch party na sala, o modo some e o palco cai nas lives. */
  const view: StageView = stageView === 'party' && !party ? 'lives' : stageView;
  viewedStageRef.current = view;
  const liveFull = watching && view === 'watch';
  /** Mini player só no PiP (ou ao sair do palco por outro caminho). Voltar deixa de assistir. */
  const liveMini = watching && !liveFull && !hideLiveMini;
  const liveShown = liveFull || liveMini;
  useEffect(() => {
    if (liveShown) return;
    videoPipCloseRef.current?.();
    const pip = pipWindowRef.current;
    if (!pip || pip.closed) return;
    pip.close();
  }, [liveShown]);
  useEffect(() => () => videoPipCloseRef.current?.(), []);
  useEffect(() => {
    if (view === 'watch') setHideLiveMini(false);
  }, [view]);
  const stageScreen: StageScreen =
    view === 'home' ? 'home'
      : view === 'party' ? 'party'
        : liveFull ? 'watch'
          : 'lives';
  /** Na lista, qualquer live abre. No palco cheio, outra live entra pelo botão Organizar palco ou pelo painel Pessoas. */
  const openWatchedOrWatch = useCallback((peerId: string): boolean => {
    if (peerId === myPeerId) {
      if (isSharing) {
        setStageView('lives');
        setSelfPipOpen(true);
        return true;
      }
      return false;
    }
    const onStage = stageView === 'watch' && watchedPeerIds.length > 0;
    if (watchedPeerIds.includes(peerId)) {
      setHideLiveMini(true);
      setStageView('watch');
      // Mesmo stream que o palco mostra: pelo relay ele não vem da conexão direta.
      const current = getReceiverStream?.(peerId) ?? streams.find((s) => s.peerId === peerId)?.stream;
      const action = rewatchAction(current?.getVideoTracks() ?? []);
      if (action === 'request') onRequestStream?.(peerId);
      else if (action === 'reconnect') onReconnectStream?.(peerId);
      return true;
    }
    if (onStage) return false;
    enterLiveFromList(peerId);
    return true;
  }, [myPeerId, isSharing, stageView, watchedPeerIds, enterLiveFromList, getReceiverStream, streams, onRequestStream, onReconnectStream]);
  /** Escolha de lives sem nada no palco: a já assistida volta; com o mini aberto, a nova se junta às atuais. */
  const pickLive = useCallback((peerId: string) => {
    if (watchedPeerIds.length > 0 && !watchedPeerIds.includes(peerId)) {
      if (handleWatch(peerId)) {
        setHideLiveMini(true);
        setStageView('watch');
      }
      return;
    }
    openWatchedOrWatch(peerId);
  }, [watchedPeerIds, handleWatch, openWatchedOrWatch]);
  /** Troca de lugar (arrastar ou Alt+seta). A ordem de watchedPeerIds é a do palco e a do mini. */
  const swapWatchedPeers = useCallback((a: string, b: string) => {
    setWatchedPeerIds((prev) => swapStageOrder(prev, a, b));
  }, []);
  const toggleStageFocus = useCallback((peerId: string) => {
    setFocusPeerId((current) => nextStageFocus(current, peerId, watchedPeerIds));
  }, [watchedPeerIds]);
  const handleStageArrangement = useCallback((next: StageArrangement) => {
    setStageArrangement(next);
    saveStageArrangement(next);
  }, []);
  const setLiveAspect = useCallback((peerId: string, aspect: number) => {
    setLiveAspects((prev) => (prev[peerId] === aspect ? prev : { ...prev, [peerId]: aspect }));
  }, []);

  // Um comando lógico do PET = uma execução. O effect e o evento carregam a
  // mesma chave `petWatchSeq:peerId`; só consome quando o comando agiu de fato,
  // para um early-return (peer indisponível) não engolir a próxima entrega.
  const petWatchHandledRef = useRef<string | null>(null);
  // A revelação da janela é assíncrona: o evento de um pedido antigo pode
  // chegar depois do mais novo. A maior sequência vista manda.
  const latestPetWatchSeqRef = useRef(0);
  const consumePetWatch = useCallback((seq: number | undefined, peerId: string): boolean => {
    if (typeof seq !== 'number' || !Number.isFinite(seq)) return false;
    // A sala escondida não consome o pedido: o effect dispara no commit, quando
    // `hidden` ainda é true (a revelação da janela é assíncrona), e consumiria a
    // chave antes de a sala estar visível — o evento pós-revelação cairia na
    // deduplicação. Escondida, o pedido fica pendente; quando `hidden` cai, o
    // effect reexecuta e entrega o comando à sala visível.
    if (hidden) return false;
    if (isStalePetWatchSeq(seq, latestPetWatchSeqRef.current)) return false;
    latestPetWatchSeqRef.current = Math.max(latestPetWatchSeqRef.current, seq);
    const key = `${seq}:${peerId}`;
    if (petWatchHandledRef.current === key) return false;

    // O peer sumiu/saiu/não transmite mais: o watch não tem como ser aberto.
    // Fecha só o pedido atual, nunca um comando mais novo do PET. Antes de a
    // sala conectar a lista ainda está vazia: isso não é "peer indisponível".
    const alreadyWatched = watchedPeerIds.includes(peerId);
    const connected = myPeerId !== '';
    const peer = peers.find((item) => item.id === peerId);
    const unavailable = connected && !alreadyWatched && (
      peerId === myPeerId
        ? !isSharing
        : !peer || !peer.isSharing || blockedSharers.has(peerId) || !viewerCanWatchStream(peer, myVoiceChannelId)
    );
    if (unavailable) {
      petWatchHandledRef.current = key;
      const current: PetWatchRequest | null = petWatchPeerId === null
        ? null
        : { seq: petWatchSeq, peerId: petWatchPeerId };
      if (shouldClosePendingPetWatch(petLockedAction, current, { seq, peerId })) {
        onPetLockedActionClose?.();
      }
      return false;
    }

    // Já há uma live no palco: a nova entra na grade sem tirar a atual. O
    // caminho normal (lista) continua trocando a seleção.
    const onStage = stageView === 'watch' && watchedPeerIds.length > 0;
    if (peerId !== myPeerId && petWatchAppendsToStage(onStage, alreadyWatched)) {
      if (!handleWatch(peerId)) return false;
      petWatchHandledRef.current = key;
      return true;
    }

    const handled = openWatchedOrWatch(peerId);
    if (handled) petWatchHandledRef.current = key;
    return handled;
  }, [hidden, peers, myPeerId, isSharing, blockedSharers, myVoiceChannelId, watchedPeerIds, stageView, handleWatch, petLockedAction, petWatchPeerId, petWatchSeq, openWatchedOrWatch, onPetLockedActionClose]);
  // `hidden` na dependência garante a nova tentativa: escondida, o pedido não foi
  // consumido; com a janela revelada o effect reexecuta e entrega o comando.
  useEffect(() => {
    if (petLockedAction !== 'watch' || !petWatchPeerId) return;
    consumePetWatch(petWatchSeq, petWatchPeerId);
  }, [petLockedAction, petWatchPeerId, petWatchSeq, consumePetWatch, hidden]);
  useEffect(() => {
    const onPetWatch = (event: Event) => {
      const detail = (event as CustomEvent<{ peerId?: string; seq?: number }>).detail;
      if (detail?.peerId) consumePetWatch(detail.seq, detail.peerId);
    };
    window.addEventListener('telinha-room-watch-peer', onPetWatch);
    return () => window.removeEventListener('telinha-room-watch-peer', onPetWatch);
  }, [consumePetWatch]);
  const watchedNames = watchedPeerIds.map((id) => peers.find((p) => p.id === id)?.nickname ?? 'Transmissão');
  const stageLives = watchedPeerIds.map((id) => (
    peers.find((peer) => peer.id === id) ?? { id, nickname: 'Transmissão', isSharing: true }
  ));
  /** Lives que a pessoa pode abrir agora, no palco ou não. */
  const candidateLives = liveCandidates(peers, myPeerId, (peer) => viewerCanWatchStream(peer, myVoiceChannelId))
    .sort(comparePeersByNameAndId);
  const toStageLive = (peer: PeerInfo): StageMenuLive => ({
    peer,
    preview: streamPreviews[peer.id] ?? null,
    viewerCount: collectStreamViewers(peers, peer.id, myPeerId, watchedPeerIds).length,
  });
  const outsideLives = outsideStage(candidateLives, watchedPeerIds).map(toStageLive);
  const choiceLives = candidateLives.map(toStageLive);
  const pipFill = liveMini && (pipWindow != null || pipFullscreen);
  videoPipSourcesRef.current = () => watchedPeerIds.map((peerId) => {
    const active = remoteStreams.find((item) => item.peerId === peerId);
    return {
      stream: getReceiverStream?.(peerId) ?? active?.stream ?? null,
      label: active?.nickname ?? peers.find((peer) => peer.id === peerId)?.nickname ?? 'Transmissão',
    };
  });
  const stageDirection = useScreenDirection(STAGE_DEPTH[stageScreen]);
  const joinedKind = party?.snapshot.joined ? party.snapshot.party?.source.kind : undefined;
  const stageEmbed = joinedKind === 'youtube' || joinedKind === 'vimeo';
  // Player de iframe: a troca do palco não desliza o ancestral do <iframe>.
  const stagePlain = stageScreen === 'party' && stageEmbed && (eventPlayerOpen || partyEntry.mode === 'session');

  const selectedSender =
    senderSnapshots.find((item) => item.sample.connectionId === senderConnectionId) ??
    senderSnapshots[0] ??
    null;
  const senderConnections = useMemo(() => senderSnapshots.map((item, index) => ({
    connectionId: item.sample.connectionId,
    label: `Conexão ${index + 1}`,
  })), [senderSnapshots]);

  useEffect(() => {
    if (!petDiagnosticsWindowReady) return;
    void emitTo('pet-tool-diagnostics', 'telinha-pet-diagnostics-data', {
      snapshot: selectedSender,
      nativeStream: nativeReport,
      connections: senderConnections,
      selectedConnectionId: senderConnectionId ?? null,
      captureLabel,
      captureReason,
    }).catch(() => {});
  }, [petDiagnosticsWindowReady, selectedSender, nativeReport, senderConnections, senderConnectionId, captureLabel, captureReason]);

  useEffect(() => {
    const onFs = () => {
      const active = document.fullscreenElement;
      const roomFs = active !== null && !isLivePipElement(active);
      setIsRoomFullscreen(roomFs);
      document.body.classList.toggle('fullscreen-ui', roomFs);
    };
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      document.body.classList.remove('fullscreen-ui');
    };
  }, []);

  const resetMouseTimer = useCallback(() => {
    setMouseInactive(false);
    document.body.classList.remove('mouse-inactive');
    if (mouseTimer.current) clearTimeout(mouseTimer.current);
    mouseTimer.current = setTimeout(() => {
      setMouseInactive(true);
      document.body.classList.add('mouse-inactive');
    }, 3000);
  }, []);

  useEffect(() => {
    const handler = () => resetMouseTimer();
    window.addEventListener('mousemove', handler);
    window.addEventListener('mousedown', handler);
    resetMouseTimer();
    return () => {
      window.removeEventListener('mousemove', handler);
      window.removeEventListener('mousedown', handler);
      document.body.classList.remove('mouse-inactive');
      if (mouseTimer.current) clearTimeout(mouseTimer.current);
    };
  }, [resetMouseTimer]);

  useEffect(() => {
    if (isRoomFullscreen && mouseInactive) {
      document.documentElement.style.cursor = 'none';
    } else {
      document.documentElement.style.cursor = '';
    }
    return () => {
      document.documentElement.style.cursor = '';
    };
  }, [isRoomFullscreen, mouseInactive]);

  const channelTitle = (channel: { name: string; partyId?: string | null }) => {
    const linked = channel.partyId
      ? party?.snapshot.parties.find((item) => item.partyId === channel.partyId)
      : undefined;
    const stored = channel.name.trim();
    if (linked && (youtubeIdFromTitle(stored) || stored === YOUTUBE_UNTITLED)) return partyEventTitle(linked);
    return youtubeDisplayTitle(stored);
  };
  const myVoiceChannelName = myVoiceChannel ? channelTitle(myVoiceChannel) : null;

  // Remover pessoas: o dono da sala tira da sala; anfitrião e administrador com o poder tiram da sessão.
  const partyOf = (peerId: string) => (party?.snapshot.parties ?? []).find((item) => (
    item.participants.includes(peerId)
    && item.createdById !== peerId
    && canKickPartyViewer(item, myPeerId)
    && (item.createdById === myPeerId || !isPartyAdmin(item, peerId))
  )) ?? null;
  const kickTargetsFor = (peerId: string): KickTargets | null => {
    const session = partyOf(peerId);
    if (!roomOwner && !session) return null;
    return {
      room: roomOwner,
      party: session ? { partyId: session.partyId, label: partyEventTitle(session) } : null,
    };
  };
  const handleKick = (peerId: string, scope: KickScope, minutes: number) => {
    if (scope === 'room') {
      onKickFromRoom?.(peerId, minutes);
      return;
    }
    const session = partyOf(peerId);
    if (session) onKickFromParty?.(session.partyId, peerId, minutes);
  };
  // O chat é sempre da sala. Lives, Watch Party e canais de voz não criam conversas próprias.
  const visibleChatMessages = messagesForChannel(chatMessages, 'room', true);
  const presentPeerIds = useMemo(() => peers.map((peer) => peer.id), [peers]);
  /**
   * O vídeo vai até a borda de baixo, com a barra do player nela. Fora disso (telas sem vídeo, live em
   * janela, tela estreita com a faixa do dock) o canto é livre e o ícone do chat não precisa sumir.
   */
  const chatOverPlayer = stageScreen === 'party'
    ? eventPlayerOpen && (wideRoom || isRoomFullscreen)
    : liveFull && (wideRoom || isRoomFullscreen);
  const ensureLivePipHost = () => {
    if (!pipHostRef.current) {
      const host = document.createElement('div');
      host.dataset.livePipHost = '';
      pipHostRef.current = host;
    }
    return pipHostRef.current;
  };
  useEffect(() => {
    onChatOpenChange?.(chatOpen);
  }, [chatOpen, onChatOpenChange]);

  return (
    <div ref={stageRef} className="w-full h-screen overflow-hidden relative flex flex-col bg-background">
      {roomComms && (
        <WebcamStrip
          myPeerId={myPeerId}
          peers={peers}
          localCamStream={roomComms.localCamStream}
          remoteCamStreams={roomComms.remoteCamStreams}
          remoteCommsState={roomComms.remoteCommsState}
          localSpeaking={roomComms.speaking}
        />
      )}
      {/* No celular o chat aberto cobre também o dock (z-40). */}
      <div className={`relative flex-1 flex min-h-0 w-full flex-col lg:flex-row ${chatOpen && phoneRoom ? 'z-[45]' : 'z-10'}`}>
        {/* Uma instância só: trilho à esquerda a partir de lg; faixa no topo abaixo disso. */}
        {(wideRoom || !(shortRoom && (liveShown || stageScreen === 'party'))) && (
        <div
          className={wideRoom
            ? `flex h-full ${sidebarExpanded ? 'w-60' : 'w-16'} min-h-0 shrink-0 overflow-hidden bg-background transition-[width] duration-medium ease-out`
            : 'relative z-30 w-full shrink-0 bg-background'}
        >
          <RoomParticipantsSidebar
            layout={wideRoom ? (sidebarExpanded ? 'expanded' : 'rail') : 'bar'}
            showDownloadButton={!wideRoom && showDesktopCta}
            myPeerId={myPeerId}
            myIsSharing={isSharing}
            peers={peers}
            watchingPeerIds={watchedPeerIds}
            subscribeStats={subscribeStats}
            // Já assistindo alguma live: a nova se junta às que estão no palco.
            onWatch={(peerId) => {
              if (peerId !== myPeerId && watchedPeerIds.length > 0 && !watchedPeerIds.includes(peerId)) {
                if (handleWatch(peerId)) {
                  setHideLiveMini(true);
                  setStageView('watch');
                }
                return;
              }
              openWatchedOrWatch(peerId);
            }}
            onStopWatching={handleStopWatchingPeer}
            streamPreviews={streamPreviews}
            resolveHoverStreamPreview={resolveHoverStreamPreview}
            onSwitchCapture={onSwitchCapture}
            onStopSharing={onStopSharing}
            roomCode={code}
            discordMode={discordMode}
            discordOffer={discordOffer}
            discordGuild={discordGuild}
            onSyncDiscord={onSyncDiscord}
            peerVoiceVolumes={roomComms?.peerVoiceVolumes}
            onPeerVoiceVolumeChange={onPeerVoiceVolumeChange}
            events={visibleParties.map((item) => ({ partyId: item.partyId, title: partyEventTitle(item) }))}
            currentEventId={party?.snapshot.joined ? party.snapshot.party?.partyId ?? null : null}
            onOpenEvent={openEvent}
            kickTargetsFor={kickTargetsFor}
            onKick={handleKick}
          />
        </div>
        )}

        <main className="flex-1 min-h-0 min-w-0 lg:h-full flex flex-col overflow-hidden relative">
          {isSharing && audioNotice && (
            <FeedbackBanner tone="warning" message={audioNotice} className="mb-2 shrink-0" />
          )}

          {streamLimitNotice && (
            <FeedbackBanner tone="warning" message={streamLimitNotice} className="mb-2 shrink-0" />
          )}

          {/* O convite de baixar o app abaixo de lg fica no botão da faixa; aqui só a dica, com 12 px de margem. */}
          {showDesktopStabilityHint && !desktopHintDismissed && showDesktopCta && (
            <div className="shrink-0 mb-2 mx-3 lg:hidden">
              <DesktopViewerHint onDismiss={() => setDesktopHintDismissed(true)} />
            </div>
          )}

          <div className={`relative flex-1 min-h-0 w-full h-full bg-background p-0 rounded-none overflow-hidden`}>
            <ScreenTransition
              screenKey={stageScreen}
              direction={stageDirection}
              plain={stagePlain}
              className={`absolute inset-0 overflow-hidden${stageScreen === 'watch' ? ' pointer-events-none z-20' : ''}`}
            >
            {stageScreen === 'home' ? (
              <div className="absolute inset-x-0 top-0 bottom-20 min-h-0 lg:bottom-0">
                <StageHome
                  liveCount={publicLives.length}
                  hasOpenLive={watchedPeerIds.length > 0}
                  parties={visibleParties}
                  inParty={Boolean(party?.snapshot.joined)}
                  hasParty={visibleParties.length > 0}
                  onOpen={(next) => {
                    if (next === 'party') openPartyStage('list');
                    else if (next === 'watch') {
                      setHideLiveMini(true);
                      setStageView('watch');
                    } else {
                      // Sem live aberta, o cartão abre a primeira da lista direto.
                      const first = choiceLives[0];
                      if (first) pickLive(first.peer.id);
                      else setStageView(next);
                    }
                  }}
                />
              </div>
            ) : stageScreen === 'party' && party ? (
              <div className="absolute inset-x-0 top-0 bottom-20 min-h-0 lg:bottom-0">
                <WatchPartyStage
                  embeddedInRoom
                  snapshot={{ ...party.snapshot, parties: visibleParties }}
                  actions={party.actions}
                  myPeerId={myPeerId}
                  forceMuted={appAudioMuted}
                  hidden={hidden}
                  onBack={() => {
                    if (petLockedAction) onPetLockedActionClose?.();
                    setStageView('home');
                  }}
                  onCloseFlow={isTauriDesktop() || petLockedAction ? () => {
                    if (petLockedAction) onPetLockedActionClose?.();
                    else if (isTauriDesktop()) void invoke('hide_main_window').catch(() => {});
                    setStageView('home');
                  } : undefined}
                  onOpenSettings={onOpenProfileSettings ? () => onOpenProfileSettings('party') : undefined}
                  roomPeers={peers}
                  roomCode={hideRoomCode ? undefined : code}
                  onKick={onKickFromParty}
                  entry={partyEntry}
                  onPlayerOpenChange={handlePlayerOpenChange}
                  onSidePanelChange={handlePartySidePanel}
                />
              </div>
            ) : stageScreen === 'lives' ? (
              <div className="absolute inset-x-0 top-0 bottom-20 min-h-0 lg:bottom-0">
                <LiveLobby lives={choiceLives} watchingIds={watchedPeerIds} onWatch={pickLive} onBack={backHomeFromLives} />
              </div>
            ) : null}
            </ScreenTransition>

            {/* Sem o cabeçalho, o palco vai até a borda. Abaixo de lg o dock flutua embaixo: a faixa mantém o fundo. */}
            {liveFull && !isRoomFullscreen && <div aria-hidden className="absolute inset-x-0 bottom-0 h-20 bg-background lg:hidden" />}

            {/* Fora da troca de telas: o mesmo nó de vídeo vai para o palco ou para a janela PiP. */}
            {liveShown && (
              <LivePipFrame
                host={ensureLivePipHost()}
                mini={liveMini}
                // No celular o chat ocupa a tela toda: a miniatura espera, sem parar de tocar.
                opening={pipOpening || videoPipActive || (chatOpen && phoneRoom)}
                chatWidth={chatOpen && !phoneRoom ? CHAT_CARD_WIDTH : 0}
                pipWindow={pipWindow}
                count={stageSlotCount}
                position={pipPosition}
                onPosition={setPipPosition}
                label={miniLiveLabel(watchedNames)}
                gain={pipLevel}
                muted={pipMuted}
                onGain={setLivePipGain}
                onToggleMute={togglePipMute}
                onClose={stopWatchingAll}
                onExpand={() => setStageView('watch')}
                onFullscreenChange={onPipFullscreen}
                stageClassName={stageViewportClass(isRoomFullscreen)}
              >
                <LiveStageGrid
                  peerIds={watchedPeerIds}
                  mini={liveMini}
                  fill={pipFill}
                  focusId={focusPeerId}
                  arrangement={stageArrangement}
                  aspects={liveAspects}
                  onAspect={setLiveAspect}
                  onSwap={swapWatchedPeers}
                  onMove={moveWatchedPeer}
                  renderLive={(peerId, fit) => {
                    void receiverStreamEpoch[peerId];
                    const active = remoteStreams.find((s) => s.peerId === peerId);
                    const playback =
                      getReceiverStream?.(peerId) ?? active?.stream ?? null;
                    const peer = peers.find((p) => p.id === peerId);
                    const displayName = active?.nickname ?? peer?.nickname ?? 'Transmissão';
                    const stageStream = playback ?? placeholderReceiverStreamForMount();
                    return (
                      <>
                        {!playback && (
                          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black px-3">
                            <p className={`truncate text-subtle ${liveMini ? 'text-caption' : 'text-body'}`}>
                              Conectando à live de {displayName}…
                            </p>
                          </div>
                        )}
                        <StreamViewer
                          key={peerId}
                          stream={stageStream}
                          stagePeerId={peerId}
                          nickname={displayName}
                          audienceViewers={collectStreamViewers(peers, peerId, myPeerId, watchedPeerIds)}
                          onClose={() => handleStopWatchingPeer(peerId)}
                          mouseInactive={mouseInactive}
                          volume={((liveMini && pipMuted) ? 0 : (volumeByPeer[peerId] ?? DEFAULT_LIVE_STREAM_GAIN)) * duckingFactor}
                          onVolumeChange={(level) => setPeerVolume(peerId, level)}
                          subscribeStats={
                            subscribeStats ? (cb) => subscribeStats(peerId, cb) : undefined
                          }
                          pushPlayback={
                            pushPlayback ? (sample) => pushPlayback(peerId, sample) : undefined
                          }
                          pushAudioPlayback={
                            pushAudioPlayback
                              ? (report) => pushAudioPlayback(peerId, report)
                              : undefined
                          }
                          onExportDiagnostics={
                            exportDiagnostics ? () => exportDiagnostics(peerId) : undefined
                          }
                          forceMuted={appAudioMuted}
                          onReconnect={
                            onReconnectStream ? () => onReconnectStream(peerId) : undefined
                          }
                          compact={liveMini}
                          liveSlots={stageSlotCount}
                          onPip={minimizeLives}
                          onToggleSpotlight={!liveMini && watchedPeerIds.length > 1 ? () => toggleStageFocus(peerId) : undefined}
                          spotlightActive={effectiveStageFocus(focusPeerId, watchedPeerIds) === peerId}
                          autoFit={fit.autoFit}
                          onAspect={fit.onAspect}
                        />
                      </>
                    );
                  }}
                />
              </LivePipFrame>
            )}
            {liveFull && (
              <LiveStageMenu
                outside={outsideLives}
                stage={stageLives}
                hidden={hidden}
                chatOpen={chatOpen}
                onAdd={handleWatch}
                onRemove={handleStopWatchingPeer}
                onReorder={reorderWatchedPeer}
                arrangement={stageArrangement}
                onArrangementChange={handleStageArrangement}
              />
            )}
          </div>

          {partyInvite && (
            <div key={partyInvite.key} className="absolute right-4 top-4 z-30 w-[min(92%,26rem)]">
              <InviteNotice
                icon="theaters"
                media={partyInvite.art.length ? <PartyThumb sources={partyInvite.art} className="absolute inset-0 h-full w-full object-cover" /> : undefined}
                title={partyInvite.title}
                message={partyInvite.blocked ? (showDesktopCta ? DESKTOP_ONLY_PARTY_MESSAGE : WINDOWS_ONLY_SESSION_MESSAGE) : 'Quer se juntar a esta sessão?'}
                actionLabel={partyInvite.blocked ? (showDesktopCta ? 'Baixar o app' : 'Entendi') : 'Entrar'}
                onAction={() => {
                  if (partyInvite.blocked) {
                    if (showDesktopCta) window.open(DESKTOP_APP_DOWNLOAD_URL, '_blank', 'noopener');
                    setDismissedInviteKey(partyInvite.key);
                    return;
                  }
                  if (partyInvite.partyId) party?.actions.join(partyInvite.partyId);
                  openPartyStage('session');
                  setDismissedInviteKey(partyInvite.key);
                }}
                onDismiss={() => setDismissedInviteKey(partyInvite.key)}
                timeoutMs={20_000}
              />
            </div>
          )}

          {noticeVisible && notice && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-30 max-w-[90%] flex items-center gap-2 px-3 py-2 rounded-xl bg-surface/95 backdrop-blur-xl border border-primary/30 shadow-modal">
              <Icon name="check_circle" size={16} className="text-primary shrink-0" />
              <span className="text-label text-on-surface leading-snug">{notice}</span>
            </div>
          )}

          {isSharing && (streamerNotice || captureReason) && (
            <FeedbackBanner
              tone="warning"
              className="absolute left-3 top-3 z-30"
              message={
                streamerNotice
                  ?? `A transmissão nativa não pôde ser usada (${captureReason ?? ''}). O app continua no modo compatível (VP9).`
              }
            />
          )}

          {showSenderStats && petLockedAction !== 'live-diagnostics' && (
            <div className="absolute top-3 right-3 z-30">
              <StatsPanel
                snapshot={selectedSender}
                onClose={() => {
                  setShowSenderStats(false);
                  if (petLockedAction === 'live-diagnostics') onPetLockedActionClose?.();
                }}
                onExport={() => exportSenderDiagnostics?.()}
                canExportWithoutSnapshot={nativeSharing ? true : !selectedSender}
                connections={senderConnections}
                selectedConnectionId={senderConnectionId ?? null}
                onSelectConnection={setSenderConnectionId}
                emptyHint="Nenhum espectador conectado. A codificação só é medida quando existe uma conexão WebRTC."
                captureLabel={captureLabel}
                captureReason={captureReason}
                nativeStream={nativeReport}
              />
            </div>
          )}

          <FloatingChat
            open={chatOpen}
            onOpenChange={setChatOpen}
            unread={chatUnread}
            overPlayer={chatOverPlayer}
            idle={mouseInactive}
            sidePanel={partySidePanel}
            hidden={hidden}
          >
            {({ full }) => (
              <ChatPanel
                messages={visibleChatMessages}
                myPeerId={myPeerId}
                myClientId={myClientId}
                myNickname={nickname}
                onSend={(payload) => onSendChat?.(payload, 'room')}
                onDownloadFile={onDownloadChatFile}
                onCancelDownload={onCancelChatDownload}
                presentPeerIds={presentPeerIds}
                onRetry={onRetryChat}
                open={chatOpen}
                onClose={() => setChatOpen(false)}
                roomCode={code}
                // Com a lista lateral na tela, o código já está nela.
                hideRoomCode={hideRoomCode || wideRoom}
                onLeaveRoom={onLeaveRoom}
                {...(full ? {
                  isSharing,
                  canShare,
                  shareTitle: canShare ? undefined : shareSlotsFull ? SHARE_SLOTS_FULL_NOTICE : screenShare.message,
                  onStartSharing: deviceSupport.screen ? onStartSharing : undefined,
                  onStopSharing: deviceSupport.screen || isSharing ? onStopSharing : undefined,
                  showDesktopCta,
                  showDesktopStabilityHint: showDesktopStabilityHint && !desktopHintDismissed && showDesktopCta,
                  onDismissDesktopHint: () => setDesktopHintDismissed(true),
                } : {})}
              />
            )}
          </FloatingChat>
        </main>

      </div>

      {/* Dock de transmissão e prévia do Pet */}
        <RoomMeetDock
          expanded={dockExpanded}
          attached={wideRoom && sidebarExpanded && dockExpanded}
          leftOffset={wideRoom ? (sidebarExpanded ? 240 + 12 : 64 + 12) : 12}
          hidden={hidden}
          isSharing={isSharing}
          shareSupported={deviceSupport.screen}
          canShare={canShare}
          shareTitle={canShare ? undefined : shareSlotsFull ? SHARE_SLOTS_FULL_NOTICE : screenShare.message}
          onStartSharing={onStartSharing}
          onStopSharing={onStopSharing}
          onSwitchCapture={onSwitchCapture}
          selfPipOpen={selfPipOpen}
          onToggleSelfPip={
            canSelfPip
              ? () => setSelfPipOpen((open) => !open)
              : undefined
          }
          selfPreview={
            dockPreviewOpen ? (
              <BroadcasterSelfPip
                variant="thumb"
                open
                onClose={() => {
                  setSelfPipOpen(false);
                  if (petLockedAction === 'live-preview') onPetLockedActionClose?.();
                }}
                onExpand={() => setSelfPipExpanded(true)}
                localStream={selfPreviewStream}
                nativeFrame={nativePipFrame}
                nativeMode={nativePipMode}
                fallbackFrame={streamPreviews[myPeerId] ?? null}
              />
            ) : undefined
          }
          appAudioMuted={appAudioMuted}
          onToggleAppAudioMute={() => setAppAudioMuted((m) => !m)}
          onDisconnectVoice={onLeaveRoom}
          inVoiceChannel={false}
          showConnection={false}
          onOpenSettings={onOpenProfileSettings}
          onTogglePet={isTauriDesktop() ? () => { void handleTogglePet(); } : undefined}
          petVisible={petVisible}
          onVoiceSettingsChanged={onVoiceSettingsChanged}
          micMuted={roomComms?.micMuted}
          onToggleMic={deviceSupport.mic ? onToggleCommsMic : undefined}
          camOn={roomComms?.camOn}
          onToggleCam={deviceSupport.camera ? onToggleCommsCam : undefined}
          pttEnabled={roomComms?.pttEnabled}
          pttActive={roomComms?.pttActive}
          showDiagnostics={isSharing && (nativeSharing || Boolean(localStream))}
          diagnosticsOpen={showSenderStats}
          diagnosticsLabel={nativeSharing ? 'Estatísticas da transmissão' : 'Diagnóstico'}
          onToggleDiagnostics={() => setShowSenderStats((open) => !open)}
          streamAudienceViewers={isSharing ? myStreamAudience : undefined}
          streamSharerNickname={nickname}
          avatarUrl={peers.find((p) => p.id === myPeerId)?.avatarUrl}
          nickname={nickname}
          speaking={roomComms?.speaking}
          peerPings={peerPings}
        />

      {dockPreviewOpen && selfPipExpanded && (
        <BroadcasterSelfPip
          variant="modal"
          open
          onClose={() => setSelfPipExpanded(false)}
          localStream={selfPreviewStream}
          nativeFrame={nativePipFrame}
          nativeMode={nativePipMode}
          fallbackFrame={streamPreviews[myPeerId] ?? null}
        />
      )}


      {webLimitNotice && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm animate-fade-in"
          onClick={() => onDismissWebLimitNotice?.()}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="web-limit-modal-title"
            className="animate-pop-in flex w-full max-w-md flex-col items-center gap-4 rounded-2xl border border-violet-400/35 bg-gradient-to-b from-violet-950/95 via-surface to-surface p-6 text-center shadow-modal shadow-violet-950/50"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-violet-400/30 bg-violet-500/15">
              <Icon name="devices" size={28} className="text-violet-300" />
            </div>
            <div className="flex flex-col gap-2">
              <h2 id="web-limit-modal-title" className="text-callout font-bold text-white">
                A live está cheia para navegador
              </h2>
              <p className="text-body leading-relaxed text-violet-100/90">
                {showDesktopCta ? webLimitNotice.message : 'Aguarde: quando abrir uma vaga, você entra sozinho, na ordem de chegada.'}
              </p>
            </div>
            <div className="flex w-full flex-col gap-3 pt-1 sm:flex-row">
              {showDesktopCta && (
                <a
                  href={DESKTOP_APP_DOWNLOAD_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-violet-500 px-4 py-3 text-body font-bold text-white shadow-float shadow-violet-500/25 transition-colors hover:bg-violet-400"
                >
                  Baixar o app
                </a>
              )}
              <button
                type="button"
                onClick={() => onDismissWebLimitNotice?.()}
                className="flex-1 cursor-pointer rounded-xl border border-overlay/15 px-4 py-3 text-body font-medium text-overlay/80 transition-colors hover:bg-overlay/10"
              >
                Esperar uma vaga
              </button>
            </div>
            <button
              type="button"
              onClick={() => onLeaveWebQueue?.(webLimitNotice.sharerId)}
              className="cursor-pointer text-body font-medium text-overlay/60 underline-offset-4 transition-colors hover:text-overlay hover:underline [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:items-center"
            >
              Sair da fila
            </button>
          </div>
        </div>
      )}

    </div>
  );
}
