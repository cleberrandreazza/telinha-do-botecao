import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { ChatMessage, ChatOutgoing, PeerInfo, StreamInfo, VoiceChannelInfo } from '../lib/types';
import { detectScreenShareSupport, readScreenShareEnvironment } from '../lib/screenShare';
import { DEFAULT_LIVE_STREAM_GAIN } from '../lib/streamVolumeGraph';
import StreamViewer from './StreamViewer';
import StatsPanel from './StatsPanel';
import ChatPanel from './ChatPanel';
import type { StreamResolution } from './ResolutionControl';
import type { StreamFrameRate } from './StreamSettings';
import { DesktopDownloadCapsule, DesktopViewerHint } from './DesktopAppPrompt';
import { SHARE_SLOTS_FULL_NOTICE, areShareSlotsFull } from '../lib/grid';
import type { AudioPlaybackReport, DiagnosticsSnapshot, PlaybackSample } from '../lib/diagnostics/index';
import { useHeldVisualDispatch } from '../lib/useHeldVisualUpdate';
import { chatIsVisible, loadRoomPanels, saveRoomPanels, WIDE_ROOM_QUERY } from '../lib/roomPanels';
import RoomParticipantsSidebar, {
  comparePeersByNameAndId,
  type PeerStreamMeta,
} from './RoomParticipantsSidebar';
import RoomMeetDock from './RoomMeetDock';
import { canSeeParty } from '../lib/party/partyAudience';
import { partyEventTitle } from '../lib/party/partyPoster';
import { titleNeedsYouTubeLookup, youtubeDisplayTitle, youtubeIdFromTitle, YOUTUBE_UNTITLED } from '../lib/party/youtube';
import { useYouTubeTitleResolver } from '../lib/party/youtubeTitles';
import { collectStreamViewers, viewerCanWatchStream } from '../lib/streamAudience';
import { DESKTOP_APP_DOWNLOAD_URL } from '../lib/desktopPrompt';
import StreamPreviewStage from './StreamPreviewStage';
import LiveLobby from './LiveLobby';
import { DESKTOP_ONLY_PARTY_MESSAGE, partyBlockedHere } from '../lib/party/browserSupport';
import { useEnterAnimation, type EnterDirection } from '../lib/motion';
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
import IconButton from './ui/IconButton';
import InviteNotice from './InviteNotice';
import { PartyThumb, sessionArt } from './PartySessions';
import StageHome from './StageHome';
import WatchPartyStage, { type WatchPartyActions } from './WatchPartyStage';
import type { PartySnapshot } from '../lib/party/partyTypes';
import type { KickScope, KickTargets } from './KickMenu';
import { DEFAULT_STAGE_VIEW, type StageView } from '../lib/stageMode';
import { liveGridColumns, miniLiveLabel, partyJoinClosesLives } from '../lib/liveMini';
import { useMorphAnimation } from '../lib/motion';
/** Área útil do palco: deixa o dock flutuante (`bottom-4`) livre embaixo. */
/** Profundidade de cada tela do palco: ir mais fundo entra pela direita, voltar entra pela esquerda. */
const STAGE_DEPTH = { home: 0, party: 1, lobby: 1, empty: 1, preview: 2, watch: 2 } as const;
type StageScreen = keyof typeof STAGE_DEPTH;

const STAGE_VIEWPORT =
  'absolute inset-x-0 top-0 bottom-20 min-h-0 p-0 rounded-none flex flex-col items-center justify-center';

function stageSlotShellClass(slotCount: number) {
  if (slotCount <= 1) {
    return 'relative w-full max-h-full aspect-video mx-auto my-auto overflow-hidden bg-black';
  }
  return 'relative w-full aspect-video max-h-full overflow-hidden bg-black';
}

/** Colunas da grade no palco (a partir de md) e no mini player. Classes literais para o Tailwind. */
const STAGE_GRID_COLS = { 1: 'md:grid-cols-1', 2: 'md:grid-cols-2', 3: 'md:grid-cols-3', 4: 'md:grid-cols-4' } as const;
const MINI_GRID_COLS = { 1: 'grid-cols-1', 2: 'grid-cols-2', 3: 'grid-cols-3', 4: 'grid-cols-4' } as const;

function stageSlotsLayoutClass(slotCount: number, mini: boolean) {
  const columns = liveGridColumns(slotCount);
  if (mini) return `grid ${MINI_GRID_COLS[columns]} gap-px w-full`;
  if (slotCount <= 1) return 'w-full h-full min-h-0 flex items-center justify-center';
  return `grid grid-cols-1 ${STAGE_GRID_COLS[columns]} gap-[2px] w-full max-h-full my-auto`;
}

/** Mini player: a live segue tocando no canto enquanto a pessoa vê o Palco, as lives ou a watch party. */
const MINI_LIVE_FRAME =
  'absolute right-4 bottom-24 z-30 w-[45%] max-w-[22rem] overflow-hidden rounded-xl border border-line bg-black shadow-modal lg:bottom-4';

interface RoomProps {
  code: string;
  hideRoomCode?: boolean;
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
  /** Latência (ms) até o servidor da sala; null enquanto não há medida. */
  latencyMs?: number | null;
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
  onSendChat?: (payload: ChatOutgoing) => void;
  onRetryChat?: (message: ChatMessage) => void;
  onDownloadChatFile?: (message: ChatMessage) => void;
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
  gridMode?: import('../lib/types').GridMode;
  onRequestStream?: (peerId: string) => void;
  onStreamRemoved?: (peerId: string) => void;
  onReconnectStream?: (peerId: string) => void;
  streamPreviews?: Record<string, StreamPreviewSnapshot>;
  showDesktopCta?: boolean;
  showDesktopStabilityHint?: boolean;
  qualityLimited?: boolean;
  desktopCapture?: boolean;
  onOpenProfileSettings?: (tab?: SectionId, anchor?: string) => void;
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
  code,
  hideRoomCode = false,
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
  latencyMs = null,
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
  onRetryChat,
  onDownloadChatFile,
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
  onRequestStream,
  onStreamRemoved,
  onReconnectStream,
  streamPreviews = {},
  showDesktopCta = false,
  showDesktopStabilityHint = false,
  desktopCapture = false,
  onOpenProfileSettings,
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
  const [stageView, setStageView] = useState<StageView>(DEFAULT_STAGE_VIEW);
  const [dismissedInviteKey, setDismissedInviteKey] = useState<string | null>(null);
  const prevWatchedCount = useRef(0);
  const [volumeByPeer, setVolumeByPeer] = useState<Record<string, number>>({});
  const [showSenderStats, setShowSenderStats] = useState(false);
  const [senderSnapshots, setSenderSnapshots] = useState<DiagnosticsSnapshot[]>([]);
  const [senderConnectionId, setSenderConnectionId] = useState<string | null>(null);
  const [mouseInactive, setMouseInactive] = useState(false);
  const [isRoomFullscreen, setIsRoomFullscreen] = useState(false);
  // Lista e chat lembram o último estado (nesta máquina) e voltam assim na próxima sala.
  const [leftCollapsed, setLeftCollapsed] = useState(() => loadRoomPanels().leftCollapsed);
  const [chatCollapsed, setChatCollapsed] = useState(() => loadRoomPanels().chatCollapsed);
  const [theaterMode, setTheaterMode] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [desktopHintDismissed, setDesktopHintDismissed] = useState(false);
  const [appAudioMuted, setAppAudioMuted] = useState(false);
  const duckingFactor = roomComms?.attenuationFactor ?? 1;
  const [watchedPeerIds, setWatchedPeerIds] = useState<string[]>([]);
  const [previewPeerId, setPreviewPeerId] = useState<string | null>(null);
  const initialStagePreviewConsumedRef = useRef(false);
  const [peerStreamMeta, setPeerStreamMeta] = useState<Record<string, PeerStreamMeta>>({});
  const [noticeVisible, setNoticeVisible] = useState(false);
  const [selfPipOpen, setSelfPipOpen] = useState(false);
  const [selfPipExpanded, setSelfPipExpanded] = useState(false);
  const [nativePipFrame, setNativePipFrame] = useState<NativePipFrame | null>(null);
  const [receiverStreamEpoch, setReceiverStreamEpoch] = useState<Record<string, number>>({});

  const nativePipMode = nativeSharing && desktopCapture && isTauriDesktop();
  const canSelfPip = isSharing && (nativePipMode || Boolean(localStream));

  const stageRef = useRef<HTMLDivElement>(null);
  const mouseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    saveRoomPanels({ leftCollapsed, chatCollapsed });
  }, [leftCollapsed, chatCollapsed]);

  const sidebarCollapsed = theaterMode || leftCollapsed;
  const chatRailCollapsed = theaterMode || chatCollapsed;

  const [wideRoom, setWideRoom] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(WIDE_ROOM_QUERY).matches
      : false,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(WIDE_ROOM_QUERY);
    const sync = () => setWideRoom(query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);

  // No computador o chat fica na coluna lateral; no celular, no painel por cima.
  // Os dois contam como "aberto" para zerar e não somar não lidas.
  // Fora de um canal de voz, e em Ausente, o chat nem é montado.
  const myVoiceChannelId = peers.find((peer) => peer.id === myPeerId)?.voiceChannelId ?? null;
  const myVoiceChannel = voiceChannels.find((channel) => channel.id === myVoiceChannelId) ?? null;
  const chatAvailable = myVoiceChannel != null && myVoiceChannel.kind !== 'away';
  const visibleParties = (party?.snapshot.parties ?? []).filter((item) => canSeeParty(item, myVoiceChannelId, voiceChannels));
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
      message: 'Quer se juntar a esta sessão?',
      channelId: null as string | null,
      received: false,
    }
    : null;
  // Convite que chegou pelo servidor: a sessão começou ou alguém chamou de propósito.
  const receivedInvite = party?.snapshot.invite ?? null;
  const receivedParty = receivedInvite
    ? party?.snapshot.parties.find((item) => item.partyId === receivedInvite.partyId) ?? null
    : null;
  const alreadyInReceivedParty = Boolean(
    receivedInvite && party?.snapshot.joined && party.snapshot.party?.partyId === receivedInvite.partyId,
  );
  const inviteCard = partyInvite ?? (receivedInvite && receivedParty && !alreadyInReceivedParty
    ? {
      key: `invite:${receivedInvite.partyId}:${receivedInvite.at}`,
      title: partyEventTitle(receivedParty),
      partyId: receivedInvite.partyId,
      art: sessionArt(receivedParty, 'card'),
      blocked: partyBlockedHere(receivedParty.source, isTauriDesktop()),
      message: receivedInvite.auto
        ? `${receivedInvite.byName} começou esta sessão. Quer entrar?`
        : `${receivedInvite.byName} chamou você para esta sessão.`,
      channelId: receivedInvite.channelId ?? null,
      received: true,
    }
    : null);
  useEffect(() => {
    if (dismissedInviteKey && dismissedInviteKey !== partyInviteKey) setDismissedInviteKey(null);
  }, [dismissedInviteKey, partyInviteKey]);
  const chatVisible = chatAvailable && chatIsVisible(wideRoom, chatRailCollapsed, chatOpen);
  useEffect(() => {
    onChatOpenChange?.(chatVisible);
  }, [chatVisible, onChatOpenChange]);

  useEffect(() => {
    onCommsAppAudioMuted?.(appAudioMuted);
  }, [appAudioMuted, onCommsAppAudioMuted]);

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

  // Abrir uma live (pela lista "Na sala" ou pelas Lives) leva o palco para ela, em tela cheia.
  // Fechar a última live na tela cheia volta para a lista de lives.
  useEffect(() => {
    if (watchedPeerIds.length > prevWatchedCount.current) setStageView('watch');
    else if (watchedPeerIds.length === 0) setStageView((view) => (view === 'watch' ? 'lives' : view));
    prevWatchedCount.current = watchedPeerIds.length;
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

  const firstLivePeer = useMemo(
    () =>
      peers
        .filter((p) => p.isSharing && p.id !== myPeerId && viewerCanWatchStream(p, myVoiceChannelId))
        .sort(comparePeersByNameAndId)[0] ?? null,
    [peers, myPeerId, myVoiceChannelId],
  );

  useEffect(() => {
    initialStagePreviewConsumedRef.current = false;
    setPreviewPeerId(null);
  }, [code]);

  useEffect(() => {
    if (initialStagePreviewConsumedRef.current) return;
    if (watchedPeerIds.length > 0) return;
    if (!firstLivePeer) {
      setPreviewPeerId(null);
      return;
    }
    setPreviewPeerId(firstLivePeer.id);
  }, [firstLivePeer?.id, watchedPeerIds.length]);

  const consumeInitialStagePreview = useCallback(() => {
    initialStagePreviewConsumedRef.current = true;
    setPreviewPeerId(null);
  }, []);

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
    if (!selfPipOpen) {
      void invoke('set_native_broadcast_preview', { active: false }).catch(() => {});
      setNativePipFrame(null);
      return;
    }
    void invoke('set_native_broadcast_preview', { active: true, expanded: selfPipExpanded }).catch(() => {});
    let unlisten: (() => void) | undefined;
    void listen<NativePipFrame>('broadcaster-preview', (event) => {
      setNativePipFrame(event.payload);
    }).then((dispose) => {
      unlisten = dispose;
    });
    return () => {
      unlisten?.();
      void invoke('set_native_broadcast_preview', { active: false }).catch(() => {});
    };
  }, [nativePipMode, selfPipOpen, selfPipExpanded]);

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
    if (!webLimitNotice) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onDismissWebLimitNotice?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [webLimitNotice, onDismissWebLimitNotice]);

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

  useEffect(() => {
    if (!subscribeStats) return;
    const unsubs = watchedPeerIds.map((peerId) =>
      subscribeStats(peerId, (snapshot) => {
        const inbound = snapshot.sample.inbound;
        const resolution =
          inbound?.frameWidth && inbound?.frameHeight
            ? `${inbound.frameWidth}×${inbound.frameHeight}`
            : null;
        const fps = inbound?.decodedFps ?? null;
        setPeerStreamMeta((prev) => ({
          ...prev,
          [peerId]: { resolution, fps },
        }));
      }),
    );
    return () => unsubs.forEach((unsub) => unsub());
  }, [watchedPeerIds, subscribeStats]);

  const setPeerVolume = useCallback((peerId: string, level: number) => {
    setVolumeByPeer((prev) => ({ ...prev, [peerId]: level }));
  }, []);

  const handleWatch = useCallback(
    (peerId: string) => {
      if (peerId === myPeerId) return;
      const peer = peers.find((p) => p.id === peerId);
      if (!peer?.isSharing) return;
      const mine = peers.find((item) => item.id === myPeerId);
      if (!viewerCanWatchStream(peer, mine?.voiceChannelId)) return;
      if (watchedPeerIds.includes(peerId)) return;
      if (blockedSharers.has(peerId)) return;

      installAudioUnlock();
      consumeInitialStagePreview();
      const nextWatched = [...watchedPeerIds, peerId];
      onRequestStream?.(peerId);
      setWatchedPeerIds(nextWatched);
      setVolumeByPeer((prev) => ({ ...prev, [peerId]: DEFAULT_LIVE_STREAM_GAIN }));
    },
    [myPeerId, peers, watchedPeerIds, blockedSharers, onRequestStream, consumeInitialStagePreview],
  );

  const handleStopWatchingPeer = useCallback(
    (peerId: string) => {
      consumeInitialStagePreview();
      const nextWatched = watchedPeerIds.filter((id) => id !== peerId);
      setWatchedPeerIds(nextWatched);
      setVolumeByPeer((prev) => {
        if (!(peerId in prev)) return prev;
        const next = { ...prev };
        delete next[peerId];
        return next;
      });
      onStreamRemoved?.(peerId);
    },
    [onStreamRemoved, watchedPeerIds, consumeInitialStagePreview],
  );

  const stopWatchingAll = useCallback(() => {
    if (watchedPeerIds.length === 0) return;
    consumeInitialStagePreview();
    const closing = watchedPeerIds;
    setWatchedPeerIds([]);
    setVolumeByPeer((prev) => {
      const next = { ...prev };
      for (const peerId of closing) delete next[peerId];
      return next;
    });
    for (const peerId of closing) onStreamRemoved?.(peerId);
  }, [watchedPeerIds, onStreamRemoved, consumeInitialStagePreview]);

  // Entrar numa sessão nova da watch party deixa as lives antigas para trás.
  const joinedSessionId = party?.snapshot.joined ? party.snapshot.party?.partyId ?? null : null;
  const prevJoinedSessionRef = useRef(joinedSessionId);
  useEffect(() => {
    const previous = prevJoinedSessionRef.current;
    prevJoinedSessionRef.current = joinedSessionId;
    if (partyJoinClosesLives(previous, joinedSessionId)) stopWatchingAll();
  }, [joinedSessionId, stopWatchingAll]);

  const previewPeer = previewPeerId ? peers.find((p) => p.id === previewPeerId) ?? null : null;
  const showSoloPreview = !isSharing
    && watchedPeerIds.length === 0
    && previewPeer != null
    && viewerCanWatchStream(previewPeer, myVoiceChannelId);

  // Trocas de tela do palco com direção, no mesmo padrão da watch party. A watch party cuida das
  // próprias entradas (e o YouTube não pode ter animação por cima do iframe), então fica de fora.
  const watching = watchedPeerIds.length > 0;
  /** Sem watch party na sala, o modo some e o palco cai nas lives. */
  const view: StageView = stageView === 'party' && !party ? 'lives' : stageView;
  const liveFull = watching && view === 'watch';
  /** A live aberta continua tocando no canto enquanto a pessoa navega pelo palco. */
  const liveMini = watching && !liveFull;
  const stageScreen: StageScreen =
    view === 'home' ? 'home'
      : view === 'party' ? 'party'
        : liveFull ? 'watch'
          : publicLives.length > 0 ? 'lobby'
            : showSoloPreview && previewPeer ? 'preview'
              : 'empty';
  const openWatchedOrWatch = useCallback((peerId: string) => {
    if (watchedPeerIds.includes(peerId)) setStageView('watch');
    else handleWatch(peerId);
  }, [watchedPeerIds, handleWatch]);
  const watchedNames = watchedPeerIds.map((id) => peers.find((p) => p.id === id)?.nickname ?? 'Transmissão');
  const liveFrameRef = useRef<HTMLDivElement>(null);
  useMorphAnimation(liveFrameRef, liveMini, watching);
  const stageScreenRef = useRef<HTMLDivElement>(null);
  const lastStageDepth = useRef<number | null>(null);
  useEnterAnimation(stageScreenRef, [stageScreen], stageScreen !== 'party', (): EnterDirection => {
    const depth = STAGE_DEPTH[stageScreen];
    const previous = lastStageDepth.current;
    lastStageDepth.current = depth;
    if (previous === null) return 'up';
    return depth < previous ? 'back' : 'forward';
  });

  const selectedSender =
    senderSnapshots.find((item) => item.sample.connectionId === senderConnectionId) ??
    senderSnapshots[0] ??
    null;

  useEffect(() => {
    const onFs = () => {
      const active = document.fullscreenElement !== null;
      setIsRoomFullscreen(active);
      document.body.classList.toggle('fullscreen-ui', active);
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

  const toggleTheater = useCallback(() => {
    setTheaterMode((prev) => !prev);
  }, []);

  const channelTitle = (channel: { name: string; partyId?: string | null }) => {
    const linked = channel.partyId
      ? party?.snapshot.parties.find((item) => item.partyId === channel.partyId)
      : undefined;
    const stored = channel.name.trim();
    if (linked && (youtubeIdFromTitle(stored) || stored === YOUTUBE_UNTITLED)) return partyEventTitle(linked);
    return youtubeDisplayTitle(stored);
  };
  const myVoiceChannelName = myVoiceChannel ? channelTitle(myVoiceChannel) : null;

  // Remover pessoas: o dono da sala tira da sala; quem criou uma sessão tira dela.
  const ownedParties = (party?.snapshot.parties ?? []).filter((item) => item.createdById === myPeerId);
  const partyOf = (peerId: string) => ownedParties.find((item) => item.participants.includes(peerId)) ?? null;
  const kickTargetsFor = (peerId: string): KickTargets | null => {
    const owned = partyOf(peerId);
    if (!roomOwner && !owned) return null;
    return {
      room: roomOwner,
      party: owned ? { partyId: owned.partyId, label: partyEventTitle(owned) } : null,
    };
  };
  const handleKick = (peerId: string, scope: KickScope, minutes: number) => {
    if (scope === 'room') {
      onKickFromRoom?.(peerId, minutes);
      return;
    }
    const owned = partyOf(peerId);
    if (owned) onKickFromParty?.(owned.partyId, peerId, minutes);
  };
  const chatLocked = !chatAvailable;

  return (
    <div ref={stageRef} className="w-full h-screen overflow-hidden relative flex flex-col bg-background">
      <div className="relative z-10 flex-1 flex min-h-0 w-full">
        <div
          className={`hidden lg:flex h-full min-h-0 shrink-0 overflow-hidden transition-[width] duration-medium ease-out ${
            sidebarCollapsed ? 'w-16' : 'w-60'
          }`}
        >
          <RoomParticipantsSidebar
            dockTall={Boolean(canSelfPip && selfPipOpen)}
            myPeerId={myPeerId}
            myNickname={nickname}
            myIsSharing={isSharing}
            peers={peers}
            collapsed={sidebarCollapsed}
            onCollapsedChange={(collapsed) => {
              setLeftCollapsed(collapsed);
              if (!collapsed) setTheaterMode(false);
            }}
            watchingPeerIds={watchedPeerIds}
            peerStreamMeta={peerStreamMeta}
            onWatch={openWatchedOrWatch}
            onStopWatching={handleStopWatchingPeer}
            streamPreviews={streamPreviews}
            resolveHoverStreamPreview={resolveHoverStreamPreview}
            onSwitchCapture={onSwitchCapture}
            onStopSharing={onStopSharing}
            roomCode={code}
            hideRoomCode={hideRoomCode}
            peerVoiceVolumes={roomComms?.peerVoiceVolumes}
            onPeerVoiceVolumeChange={onPeerVoiceVolumeChange}
            voiceChannels={voiceChannels}
            onCreateVoiceChannel={onCreateVoiceChannel}
            onJoinVoiceChannel={onJoinVoiceChannel}
            onRenameVoiceChannel={onRenameVoiceChannel}
            channelTitle={channelTitle}
            onLeaveRoom={onLeaveRoom}
            kickTargetsFor={kickTargetsFor}
            onKick={handleKick}
          />
        </div>

        <main className="flex-1 min-w-0 h-full flex flex-col overflow-hidden relative">
          {isSharing && audioNotice && (
            <div
              role="alert"
              className="shrink-0 mb-2 flex items-start gap-3 rounded-xl border border-amber-300/70 bg-amber-500 px-3 py-3 text-body font-semibold leading-snug text-amber-950"
            >
              <Icon name="volume_off" size={20} className="shrink-0" />
              <p className="min-w-0">{audioNotice}</p>
            </div>
          )}

          {streamLimitNotice && (
            <p className="shrink-0 mb-2 text-center text-label text-amber-200 px-2" role="status">
              {streamLimitNotice}
            </p>
          )}

          {showDesktopCta && (
            <div className="shrink-0 mb-2 lg:hidden">
              <DesktopDownloadCapsule />
            </div>
          )}
          {showDesktopStabilityHint && !desktopHintDismissed && (
            <div className="shrink-0 mb-2 lg:hidden">
              <DesktopViewerHint onDismiss={() => setDesktopHintDismissed(true)} />
            </div>
          )}

          <div className="relative flex-1 min-h-0 w-full h-full bg-background p-0 rounded-none overflow-hidden">
            <div ref={stageScreenRef} className="absolute inset-0">
            {stageScreen === 'home' ? (
              <div className="absolute inset-x-0 top-0 bottom-20 min-h-0 lg:bottom-0">
                <StageHome
                  liveCount={publicLives.length}
                  parties={visibleParties}
                  inParty={Boolean(party?.snapshot.joined)}
                  hasParty={visibleParties.length > 0}
                  onOpen={setStageView}
                />
              </div>
            ) : stageScreen === 'party' && party ? (
              <div className="absolute inset-x-0 top-0 bottom-20 min-h-0 lg:bottom-0">
                <WatchPartyStage
                  snapshot={{ ...party.snapshot, parties: visibleParties }}
                  actions={party.actions}
                  myPeerId={myPeerId}
                  forceMuted={appAudioMuted}
                  onBack={() => setStageView('home')}
                  onOpenSettings={onOpenProfileSettings ? () => onOpenProfileSettings('party') : undefined}
                  roomPeers={peers}
                  voiceChannels={voiceChannels}
                />
              </div>
            ) : stageScreen === 'lobby' ? (
              <div className="absolute inset-x-0 top-0 bottom-20 min-h-0 lg:bottom-0">
                <LiveLobby
                  lives={publicLives}
                  watchingIds={watchedPeerIds}
                  onWatch={openWatchedOrWatch}
                  onBack={() => setStageView('home')}
                />
              </div>
            ) : stageScreen === 'preview' && previewPeer ? (
              <div className={STAGE_VIEWPORT}>
                <StreamPreviewStage
                  peer={previewPeer}
                  preview={streamPreviews[previewPeer.id] ?? null}
                  viewerCount={collectStreamViewers(peers, previewPeer.id, myPeerId, watchedPeerIds).length}
                  canWatch={viewerCanWatchStream(previewPeer, myVoiceChannelId)}
                  onWatch={() => handleWatch(previewPeer.id)}
                />
              </div>
            ) : stageScreen === 'empty' ? (
              <div className={`${STAGE_VIEWPORT} flex items-center justify-center bg-background`}>
                <p className="text-body text-subtle">
                  {watching ? 'Nenhuma outra live aberta na sala' : 'Nenhuma transmissão aberta'}
                </p>
              </div>
            ) : null}
            </div>

            {/* Fora da troca de telas: trocar entre tela cheia e mini não remonta o player da live. */}
            {watching && (
              <div ref={liveFrameRef} className={liveMini ? MINI_LIVE_FRAME : STAGE_VIEWPORT}>
                <div className={stageSlotsLayoutClass(stageSlotCount, liveMini)}>
                {watchedPeerIds.map((peerId, index) => {
                  void receiverStreamEpoch[peerId];
                  const active = remoteStreams.find((s) => s.peerId === peerId);
                  const playback =
                    getReceiverStream?.(peerId) ?? active?.stream ?? null;
                  const peer = peers.find((p) => p.id === peerId);
                  const displayName = active?.nickname ?? peer?.nickname ?? 'Transmissão';
                  const slotClass = liveMini
                    ? 'relative w-full aspect-video overflow-hidden bg-black'
                    : stageSlotShellClass(stageSlotCount);
                  const stageStream = playback ?? placeholderReceiverStreamForMount();
                  return (
                    <div key={peerId} className={`${slotClass} animate-fade-in`}>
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
                        volume={(volumeByPeer[peerId] ?? DEFAULT_LIVE_STREAM_GAIN) * duckingFactor}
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
                        onToggleTheater={toggleTheater}
                        theater={theaterMode}
                        onReconnect={
                          onReconnectStream ? () => onReconnectStream(peerId) : undefined
                        }
                        compact={liveMini}
                        onBack={index === 0 && !isRoomFullscreen ? () => setStageView('lives') : undefined}
                      />
                    </div>
                  );
                })}
                </div>
                {liveMini && (
                  <>
                    <button
                      type="button"
                      onClick={() => setStageView('watch')}
                      aria-label={`Voltar para a live de ${miniLiveLabel(watchedNames)}`}
                      className="group absolute inset-0 z-30 cursor-pointer bg-gradient-to-b from-black/60 via-transparent to-transparent"
                    >
                      <span className="absolute left-2 top-2 flex max-w-[calc(100%-3rem)] items-center gap-1.5 rounded-md bg-black/60 px-2 py-0.5 text-left">
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-live" aria-hidden />
                        <span className="truncate text-caption font-semibold text-white">{miniLiveLabel(watchedNames)}</span>
                      </span>
                      <span
                        aria-hidden
                        className="absolute inset-0 m-auto flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white opacity-0 transition-opacity duration-fast group-hover:opacity-100 group-focus-visible:opacity-100"
                      >
                        <Icon name="fullscreen" size={18} />
                      </span>
                    </button>
                    <div className="absolute right-1.5 top-1.5 z-40">
                      <IconButton
                        icon="close"
                        label={watchedPeerIds.length > 1 ? 'Fechar as lives' : 'Fechar a live'}
                        variant="surface"
                        size="sm"
                        hintPlacement="top"
                        onClick={stopWatchingAll}
                      />
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          {view === 'lives' && (stageScreen === 'empty' || stageScreen === 'preview') && (
            <button
              type="button"
              onClick={() => setStageView('home')}
              className="absolute left-3 top-3 z-20 rounded-lg border border-line bg-surface/90 px-3 py-1 text-label text-on-surface-variant backdrop-blur-md hover:text-on-surface"
            >
              ← Palco
            </button>
          )}

          {roomComms && (
            <WebcamStrip
              myPeerId={myPeerId}
              peers={peers}
              localCamStream={roomComms.localCamStream}
              remoteCamStreams={roomComms.remoteCamStreams}
              remoteCommsState={roomComms.remoteCommsState}
              localSpeaking={roomComms.speaking}
              voiceChannelId={myVoiceChannelId}
            />
          )}

          {inviteCard && (
            <div key={inviteCard.key} className="absolute right-4 top-4 z-30 w-[min(92%,26rem)]">
              <InviteNotice
                icon="theaters"
                media={inviteCard.art.length ? <PartyThumb sources={inviteCard.art} className="absolute inset-0 h-full w-full object-cover" /> : undefined}
                title={inviteCard.title}
                message={inviteCard.blocked ? DESKTOP_ONLY_PARTY_MESSAGE : inviteCard.message}
                actionLabel={inviteCard.blocked ? 'Baixar o app' : 'Entrar'}
                onAction={() => {
                  const close = () => {
                    if (inviteCard.received) party?.actions.dismissInvite();
                    else setDismissedInviteKey(inviteCard.key);
                  };
                  if (inviteCard.blocked) {
                    window.open(DESKTOP_APP_DOWNLOAD_URL, '_blank', 'noopener');
                    close();
                    return;
                  }
                  // Sessão só do canal: entra no canal antes, senão o servidor recusa a entrada.
                  if (inviteCard.channelId && inviteCard.channelId !== myVoiceChannelId) onJoinVoiceChannel?.(inviteCard.channelId);
                  if (inviteCard.partyId) party?.actions.join(inviteCard.partyId);
                  setStageView('party');
                  close();
                }}
                onDismiss={() => {
                  if (inviteCard.received) party?.actions.dismissInvite();
                  else setDismissedInviteKey(inviteCard.key);
                }}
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
            <div
              className={`absolute left-1/2 -translate-x-1/2 z-30 max-w-[min(92%,40rem)] flex items-start gap-2 px-3 py-3 rounded-xl backdrop-blur-xl shadow-modal border ${
 streamerNoticeInformative
 ? 'top-3 bg-surface/95 border-outline-variant/50'
 : 'top-3 bg-amber-950/90 border-amber-500/40'
 }`}
              role="status"
            >
              <Icon
                name={streamerNoticeInformative ? 'info' : 'warning'}
                size={16}
                className={`mt-0.5 ${streamerNoticeInformative ? 'text-on-surface-variant' : 'text-amber-300'}`}
              />
              <span className="text-label text-on-surface leading-snug">
                {streamerNotice
                  ?? (captureReason
                    ? `A transmissão nativa não pôde ser usada (${captureReason}). O app continua no modo compatível (VP9).`
                    : null)}
              </span>
            </div>
          )}

          {showSenderStats && (
            <div className="absolute top-3 right-3 z-30">
              <StatsPanel
                snapshot={selectedSender}
                onClose={() => setShowSenderStats(false)}
                onExport={() => exportSenderDiagnostics?.()}
                canExportWithoutSnapshot={nativeSharing ? true : !selectedSender}
                connections={senderSnapshots.map((item, index) => ({
                  connectionId: item.sample.connectionId,
                  label: `Conexão ${index + 1}`,
                }))}
                selectedConnectionId={senderConnectionId ?? null}
                onSelectConnection={setSenderConnectionId}
                emptyHint="Nenhum espectador conectado. A codificação só é medida quando existe uma conexão WebRTC."
                captureLabel={captureLabel}
                captureReason={captureReason}
                nativeStream={nativeReport}
              />
            </div>
          )}


          {chatAvailable && (
          <button
            type="button"
            className="lg:hidden fixed bottom-20 right-3 z-50 w-11 h-11 rounded-full bg-surface-container-high border border-line-strong flex items-center justify-center text-on-surface shadow-modal"
            onClick={() => setChatOpen((o) => !o)}
            aria-label={chatOpen ? 'Fechar chat' : 'Abrir chat'}
          >
            <Icon name="chat" />
            {!chatOpen && chatUnread > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-primary text-on-primary text-micro font-bold flex items-center justify-center">
                {chatUnread > 99 ? '99+' : chatUnread}
              </span>
            )}
          </button>
          )}
        </main>

        {chatAvailable && (
        <div
          className={`hidden lg:flex h-full min-h-0 shrink-0 overflow-hidden transition-[width] duration-medium ease-out ${
            chatRailCollapsed ? 'w-14' : 'w-80'
          }`}
        >
          <ChatPanel
            messages={chatMessages}
            myPeerId={myPeerId}
            myClientId={myClientId}
            myNickname={nickname}
            onSend={(payload) => onSendChat?.(payload)}
            onDownloadFile={onDownloadChatFile}
            onRetry={onRetryChat}
            open
            onClose={() => setChatCollapsed(true)}
            roomCode={code}
            hideRoomCode={hideRoomCode}
            onLeaveRoom={onLeaveRoom}
            column
            collapsed={chatRailCollapsed}
            onCollapsedChange={(collapsed) => {
              if (collapsed) {
                setChatCollapsed(true);
              } else {
                setTheaterMode(false);
                setChatCollapsed(false);
              }
            }}
            dockChrome
            chatUnread={chatUnread}
            chatLocked={chatLocked}
            channelLabel={myVoiceChannelName}
          />
        </div>
        )}

        {chatAvailable && chatOpen && (
          <div className="lg:hidden">
            <ChatPanel
              messages={chatMessages}
              myPeerId={myPeerId}
              myClientId={myClientId}
              myNickname={nickname}
              onSend={(payload) => onSendChat?.(payload)}
            onDownloadFile={onDownloadChatFile}
              onRetry={onRetryChat}
              open={chatOpen}
              onClose={() => setChatOpen(false)}
              roomCode={code}
              hideRoomCode={hideRoomCode}
              onLeaveRoom={onLeaveRoom}
              isSharing={isSharing}
              canShare={canShare}
              shareTitle={canShare ? undefined : shareSlotsFull ? SHARE_SLOTS_FULL_NOTICE : screenShare.message}
              onStartSharing={onStartSharing}
              onStopSharing={onStopSharing}
              showDesktopCta={showDesktopCta}
              showDesktopStabilityHint={showDesktopStabilityHint && !desktopHintDismissed}
              onDismissDesktopHint={() => setDesktopHintDismissed(true)}
              chatUnread={chatUnread}
              chatLocked={chatLocked}
              channelLabel={myVoiceChannelName}
            />
          </div>
        )}
      </div>

      {/* Painel de voz (canto inferior esquerdo, modelo Discord) */}
        <RoomMeetDock
          isSharing={isSharing}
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
            canSelfPip && selfPipOpen ? (
              <BroadcasterSelfPip
                variant="thumb"
                open
                onClose={() => setSelfPipOpen(false)}
                onExpand={() => setSelfPipExpanded(true)}
                localStream={localStream}
                nativeFrame={nativePipFrame}
                nativeMode={nativePipMode}
                fallbackFrame={streamPreviews[myPeerId] ?? null}
              />
            ) : undefined
          }
          appAudioMuted={appAudioMuted}
          onToggleAppAudioMute={() => setAppAudioMuted((m) => !m)}
          onDisconnectVoice={() => onJoinVoiceChannel?.(null)}
          inVoiceChannel={Boolean(myVoiceChannelId)}
          showConnection={chatAvailable}
          onOpenSettings={onOpenProfileSettings}
          onVoiceSettingsChanged={onVoiceSettingsChanged}
          micMuted={roomComms?.micMuted}
          onToggleMic={onToggleCommsMic}
          camOn={roomComms?.camOn}
          onToggleCam={onToggleCommsCam}
          pttEnabled={roomComms?.pttEnabled}
          pttActive={roomComms?.pttActive}
          showDiagnostics={isSharing && (nativeSharing || Boolean(localStream))}
          diagnosticsOpen={showSenderStats}
          diagnosticsLabel={nativeSharing ? 'Estatísticas da transmissão' : 'Diagnóstico'}
          onToggleDiagnostics={() => setShowSenderStats((open) => !open)}
          streamAudienceViewers={isSharing ? myStreamAudience : undefined}
          streamSharerNickname={nickname}
          avatarUrl={peers.find((p) => p.id === myPeerId)?.avatarUrl}
          sidebarCollapsed={sidebarCollapsed}
          latencyMs={latencyMs}
          peerPings={peerPings}
        />

      {canSelfPip && selfPipOpen && selfPipExpanded && (
        <BroadcasterSelfPip
          variant="modal"
          open
          onClose={() => setSelfPipExpanded(false)}
          localStream={localStream}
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
                Limite de espectadores no navegador
              </h2>
              <p className="text-body leading-relaxed text-violet-100/90">{webLimitNotice.message}</p>
            </div>
            <div className="flex w-full flex-col gap-3 pt-1 sm:flex-row">
              <a
                href={DESKTOP_APP_DOWNLOAD_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-violet-500 px-4 py-3 text-body font-bold text-white shadow-float shadow-violet-500/25 transition-colors hover:bg-violet-400"
              >
                Baixar App Desktop (Windows)
              </a>
              <button
                type="button"
                onClick={() => onDismissWebLimitNotice?.()}
                className="cursor-pointer rounded-xl border border-overlay/15 px-4 py-3 text-body font-medium text-overlay/80 transition-colors hover:bg-overlay/10"
              >
                Entendi
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}