import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { AnimatePresence } from 'motion/react';
import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import type { ChatMessage, ChatOutgoing, PeerInfo, PetPartyNavigation, StreamInfo, VoiceChannelInfo } from '../lib/types';
import { detectScreenShareSupport, readScreenShareEnvironment } from '../lib/screenShare';
import { DEFAULT_LIVE_STREAM_GAIN, clampStreamGain } from '../lib/streamVolumeGraph';
import StreamViewer from './StreamViewer';
import StatsPanel from './StatsPanel';
import ChatPanel from './ChatPanel';
import type { StreamResolution } from './ResolutionControl';
import type { StreamFrameRate } from './StreamSettings';
import { DesktopDownloadCapsule, DesktopViewerHint } from './DesktopAppPrompt';
import { FeedbackBanner } from './ui/FeedbackBanner';
import { SHARE_SLOTS_FULL_NOTICE, areShareSlotsFull } from '../lib/grid';
import type { AudioPlaybackReport, DiagnosticsSnapshot, PlaybackSample } from '../lib/diagnostics/index';
import { useHeldVisualDispatch } from '../lib/useHeldVisualUpdate';
import { messagesForChannel } from '../lib/chat';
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

import AvatarFace from './AvatarFace';
import Icon from './ui/Icon';
import Select from './ui/Select';
import Button from './ui/Button';
import IconButton from './ui/IconButton';
import { AppTitlebar } from './ui/AppWindowControls';
import InviteNotice from './InviteNotice';
import { PartyThumb, sessionArt } from './PartySessions';
import PartyHeader from './PartyHeader';
import StageHome from './StageHome';
import WatchPartyStage, { type PartyStageEntry, type WatchPartyActions } from './WatchPartyStage';
import { canKickPartyViewer, isPartyAdmin } from '../lib/party/partySteer';
import type { PartySnapshot } from '../lib/party/partyTypes';
import type { KickScope, KickTargets } from './KickMenu';
import { DEFAULT_STAGE_VIEW, type StageView } from '../lib/stageMode';
import { liveGridColumns, miniLiveLabel, partyJoinClosesLives } from '../lib/liveMini';
import { isStalePetWatchSeq, petWatchAppendsToStage, shouldClosePendingPetWatch, watchedStageTransition, type PetWatchRequest } from '../lib/petWatchLifecycle';
import {
  documentPictureInPicture,
  initialPipGain,
  isLivePipElement,
  livePipSize,
  preparePipDocument,
  type PipPoint,
} from '../lib/livePip';
import LivePipFrame from './LivePipFrame';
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

const PIP_GRID_ROWS = { 1: 'grid-rows-1', 2: 'grid-rows-2', 3: 'grid-rows-3', 4: 'grid-rows-4' } as const;

function stageSlotsLayoutClass(slotCount: number, mini: boolean, fill = false) {
  const columns = liveGridColumns(slotCount);
  if (fill) {
    const rows = Math.min(4, Math.max(1, Math.ceil(slotCount / columns))) as 1 | 2 | 3 | 4;
    return `grid h-full min-h-0 w-full ${MINI_GRID_COLS[columns]} ${PIP_GRID_ROWS[rows]} ${mini ? 'gap-px' : 'gap-[2px]'}`;
  }
  if (mini) return `grid ${MINI_GRID_COLS[columns]} gap-px w-full`;
  if (slotCount <= 1) return 'w-full h-full min-h-0 flex items-center justify-center';
  return `grid grid-cols-1 ${STAGE_GRID_COLS[columns]} gap-[2px] w-full max-h-full my-auto`;
}

/** Lives do palco: acrescentar, tirar e mudar a ordem. Fechar não solta as transmissões. */
function StageLivesDialog({
  stage,
  available,
  onAdd,
  onRemove,
  onMove,
  onClose,
  hidden = false,
}: {
  stage: PeerInfo[];
  available: PeerInfo[];
  onAdd: (peerId: string) => void;
  onRemove: (peerId: string) => void;
  onMove: (peerId: string, direction: -1 | 1) => void;
  onClose: () => void;
  /** Room escondida pelo PET: o Escape pertence à interface visível. */
  hidden?: boolean;
}) {
  useEffect(() => {
    if (hidden) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, hidden]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="stage-lives-title"
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-[min(40rem,85vh)] w-full max-w-md animate-pop-in flex-col overflow-hidden rounded-3xl border border-line bg-surface shadow-modal"
      >
        <div className="flex items-start gap-3 border-b border-line-soft p-5">
          <div className="min-w-0 flex-1">
            <h2 id="stage-lives-title" className="text-title font-semibold text-on-surface">Lives no palco</h2>
            <p className="mt-1 text-caption text-on-surface-variant">Quem está nesta tela, e quem ainda pode entrar.</p>
          </div>
          <IconButton icon="close" label="Fechar" size="sm" onClick={onClose} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          <section aria-labelledby="stage-lives-current">
            <h3 id="stage-lives-current" className="px-2 pb-1 text-micro font-bold uppercase tracking-wider text-outline">No palco</h3>
            {stage.length === 0 ? (
              <p className="px-2 py-6 text-center text-body text-on-surface-variant">Nenhuma live no palco.</p>
            ) : (
              <ul className="grid gap-1">
                {stage.map((peer, index) => {
                  const name = peer.nickname || 'Anônimo';
                  return (
                    <li key={peer.id} className="flex items-center gap-2 rounded-xl px-2 py-2">
                      <AvatarFace nickname={peer.nickname} avatarUrl={peer.avatarUrl} className="h-8 w-8 shrink-0 rounded-full" />
                      <span className="min-w-0 flex-1 truncate text-label font-semibold text-on-surface">{name}</span>
                      <IconButton
                        icon="expand_less"
                        label={`Subir ${name}`}
                        size="sm"
                        disabled={index === 0}
                        onClick={() => onMove(peer.id, -1)}
                      />
                      <IconButton
                        icon="expand_more"
                        label={`Descer ${name}`}
                        size="sm"
                        disabled={index === stage.length - 1}
                        onClick={() => onMove(peer.id, 1)}
                      />
                      <IconButton icon="close" label={`Remover ${name} do palco`} size="sm" onClick={() => onRemove(peer.id)} />
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          <section aria-labelledby="stage-lives-available" className="mt-4 border-t border-line-soft pt-3">
            <h3 id="stage-lives-available" className="px-2 pb-1 text-micro font-bold uppercase tracking-wider text-outline">Ao vivo agora</h3>
            {available.length === 0 ? (
              <p className="px-2 py-6 text-center text-body text-on-surface-variant">Ninguém mais está ao vivo agora.</p>
            ) : (
              <ul className="grid gap-1">
                {available.map((peer) => (
                  <li key={peer.id}>
                    <button
                      type="button"
                      onClick={() => onAdd(peer.id)}
                      className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-surface-container-high"
                    >
                      <AvatarFace nickname={peer.nickname} avatarUrl={peer.avatarUrl} className="h-8 w-8 shrink-0 rounded-full" />
                      <span className="min-w-0 flex-1 truncate text-label font-semibold text-on-surface">{peer.nickname || 'Anônimo'}</span>
                      <span className="inline-flex shrink-0 items-center gap-2 text-caption font-semibold text-on-surface-variant">
                        <span className="h-1.5 w-1.5 rounded-full bg-live" aria-hidden />
                        Ao vivo
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

/** Canal de voz em que a live conversa. Ausente e Ausente não têm chat. */
function openVoiceChatChannel(
  peer: PeerInfo | null | undefined,
  channels: readonly VoiceChannelInfo[],
): VoiceChannelInfo | null {
  const id = peer?.voiceChannelId ?? null;
  if (!id) return null;
  const channel = channels.find((item) => item.id === id);
  if (!channel || channel.kind === 'away') return null;
  return channel;
}

/** Lives abertas no palco. Cada opção é o apelido; o fio da conversa é o canal de voz dessa live. */
function LiveChatPicker({
  options,
  value,
  onChange,
}: {
  options: { id: string; label: string }[];
  value: string;
  onChange: (id: string) => void;
}) {
  if (options.length < 2) return null;
  return (
    <div className="mb-2 flex flex-col gap-2">
      <span className="font-label-md text-caption font-bold uppercase tracking-wider text-outline">Canal</span>
      <Select
        size="sm"
        placement="top"
        ariaLabel="Canal"
        value={value}
        options={options.map((option) => ({ value: option.id, label: option.label }))}
        onChange={onChange}
      />
    </div>
  );
}

interface RoomProps {
  /** Room escondida pela transição do PET: sem foco e sem ações de teclado próprias. */
  hidden?: boolean;
  /**
   * A moldura nativa está confirmada na janela. Com ela, a barra própria some
   * para não duplicar controles; sem confirmação (ou sem moldura), ela fica como
   * reserva para nunca deixar a pessoa sem controles de janela.
   */
  nativeTitlebar?: boolean;
  code: string;
  hideRoomCode?: boolean;
  discordMode?: boolean;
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
  onSendChat?: (payload: ChatOutgoing, channelId?: string | null) => void;
  /** Pede o histórico do fio da live ou do evento. */
  onSyncChat?: (channelId: string) => void;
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
  hideDiscordActivity?: boolean;
  discordConnected?: boolean;
  discordAdminRestart?: boolean;
  onHideDiscordActivity?: (hidden: boolean) => void;
  onOpenProfileSettings?: (tab?: SectionId, anchor?: string) => void;
  petLockedAction?: string | null;
  petWatchPeerId?: string | null;
  petWatchSeq?: number;
  petPartyNavigation?: PetPartyNavigation | null;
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
  nativeTitlebar = false,
  code,
  hideRoomCode = false,
  discordMode = false,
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
  onSyncChat,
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
  hideDiscordActivity = false,
  discordConnected = false,
  discordAdminRestart = false,
  onHideDiscordActivity,
  onOpenProfileSettings,
  petLockedAction = null,
  petWatchPeerId = null,
  petWatchSeq = 0,
  petPartyNavigation = null,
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
    if (!petPartyNavigation || petPartyNavigation.destination !== 'party') return;
    if (petPartyNavigation.sequence <= petPartyNavConsumedRef.current) return;
    petPartyNavConsumedRef.current = petPartyNavigation.sequence;
    openPartyStage('new');
  }, [petPartyNavigation]);

  const [dismissedInviteKey, setDismissedInviteKey] = useState<string | null>(null);
  const prevWatchedCount = useRef(0);
  const [volumeByPeer, setVolumeByPeer] = useState<Record<string, number>>({});
  const [showSenderStats, setShowSenderStats] = useState(() => petLockedAction === 'live-diagnostics');
  const [senderSnapshots, setSenderSnapshots] = useState<DiagnosticsSnapshot[]>([]);
  const [senderConnectionId, setSenderConnectionId] = useState<string | null>(null);
  const [mouseInactive, setMouseInactive] = useState(false);
  const [isRoomFullscreen, setIsRoomFullscreen] = useState(false);
  // Lista e chat lembram o último estado (nesta máquina) e voltam assim na próxima sala.
  const [leftCollapsed, setLeftCollapsed] = useState(() => loadRoomPanels().leftCollapsed);
  const [chatCollapsed, setChatCollapsed] = useState(() => loadRoomPanels().chatCollapsed);
  const [theaterMode, setTheaterMode] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  /** Coluna fechada de vez ao sair da live ou do evento. Recolher continua sendo só a faixa estreita. */
  const [chatDismissed, setChatDismissed] = useState(false);
  /** Player do evento na tela. A lista e Nova sessão avisam falso. */
  const [eventPlayerOpen, setEventPlayerOpen] = useState(false);
  const [desktopHintDismissed, setDesktopHintDismissed] = useState(false);
  const [appAudioMuted, setAppAudioMuted] = useState(false);
  const duckingFactor = roomComms?.attenuationFactor ?? 1;
  const [watchedPeerIds, setWatchedPeerIds] = useState<string[]>([]);
  /** Live cujo chat está aberto quando há mais de uma no palco. */
  const [liveChatPeerId, setLiveChatPeerId] = useState<string | null>(null);
  const [eventChatPick, setEventChatPick] = useState<string | null>(null);
  const [addLiveOpen, setAddLiveOpen] = useState(false);
  /** Voltar da live não cria o mini player. O PiP é que pede a miniatura. */
  const [hideLiveMini, setHideLiveMini] = useState(false);
  const [pipWindow, setPipWindow] = useState<Window | null>(null);
  const [pipOpening, setPipOpening] = useState(false);
  const [pipLevel, setPipLevel] = useState(DEFAULT_LIVE_STREAM_GAIN);
  const [pipMuted, setPipMuted] = useState(false);
  const [pipPosition, setPipPosition] = useState<PipPoint | null>(null);
  const [pipFullscreen, setPipFullscreen] = useState(false);
  const [previewPeerId, setPreviewPeerId] = useState<string | null>(null);
  const initialStagePreviewConsumedRef = useRef(false);
  const [peerStreamMeta, setPeerStreamMeta] = useState<Record<string, PeerStreamMeta>>({});
  const [noticeVisible, setNoticeVisible] = useState(false);
  const [selfPipOpen, setSelfPipOpen] = useState(() => petLockedAction === 'live-preview');
  const [selfPipExpanded, setSelfPipExpanded] = useState(false);
  const [nativePipFrame, setNativePipFrame] = useState<NativePipFrame | null>(null);
  const [petPreviewWindowReady, setPetPreviewWindowReady] = useState(false);
  const [petDiagnosticsWindowReady, setPetDiagnosticsWindowReady] = useState(false);
  const [receiverStreamEpoch, setReceiverStreamEpoch] = useState<Record<string, number>>({});

  const nativePipMode = nativeSharing && desktopCapture && isTauriDesktop();
  const canSelfPip = isSharing && (nativePipMode || Boolean(localStream));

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
      void emitTo('pet', 'telinha-pet-room-state', {
        active: true,
        participants: peers.map((peer) => ({
          id: peer.id,
          nickname: peer.nickname,
          status: peer.isSharing ? 'live' : 'idle',
          isSelf: peer.id === myPeerId,
        })),
      }).catch(() => {});
      void emitTo('pet', 'telinha-pet-activity', {
        sharing: isSharing,
        watchParty: party?.snapshot.joined === true,
        viewerCount: collectStreamViewers(peers, myPeerId, myPeerId, watchedPeerIds).length,
      }).catch(() => {});
    }).then((unlisten) => { if (cancelled) unlisten(); else stopToolReady = unlisten; }).catch(() => {});
    void listen<{ tool: 'preview' | 'diagnostics' }>('telinha-pet-tool-close', ({ payload }) => {
      if (payload.tool === 'preview') {
        setPetPreviewWindowReady(false);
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
  const myVoiceChannelId = peers.find((peer) => peer.id === myPeerId)?.voiceChannelId ?? null;
  const myVoiceChannel = voiceChannels.find((channel) => channel.id === myVoiceChannelId) ?? null;
  const visibleParties = (party?.snapshot.parties ?? []).filter((item) => canSeeParty(item, myVoiceChannelId, voiceChannels, myPeerId));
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

  // A primeira live (lista da sala ou Lives) abre o palco. As seguintes só entram pelo botão do cabeçalho.
  // Fechar a última live de um watch do PET devolve o controle ao PET; fora do PET, volta para as Lives.
  const petLockedActionRef = useRef(petLockedAction);
  petLockedActionRef.current = petLockedAction;
  const onPetLockedActionCloseRef = useRef(onPetLockedActionClose);
  onPetLockedActionCloseRef.current = onPetLockedActionClose;
  useEffect(() => {
    const previous = prevWatchedCount.current;
    const next = watchedPeerIds.length;
    prevWatchedCount.current = next;
    const transition = watchedStageTransition(previous, next, petLockedActionRef.current === 'watch');
    if (transition === 'open') setStageView('watch');
    else if (transition === 'close-pet') onPetLockedActionCloseRef.current?.();
    else if (transition === 'back-to-lives') setStageView((view) => (view === 'watch' ? 'lives' : view));
  }, [watchedPeerIds.length]);
  useEffect(() => {
    setLiveChatPeerId((current) => (
      current && watchedPeerIds.includes(current) ? current : (watchedPeerIds[0] ?? null)
    ));
  }, [watchedPeerIds]);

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
    const previewActive = selfPipOpen || (petPreviewWindowReady && canSelfPip);
    if (!previewActive) {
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
  }, [canSelfPip, nativePipMode, selfPipOpen, selfPipExpanded, petPreviewWindowReady]);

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

  /** Abre a coluna ao entrar no detalhe. Não mexe no teatro de quem já está no palco. */
  const openDetailChat = useCallback(() => {
    setChatDismissed(false);
    setChatCollapsed(false);
    setChatOpen(true);
    setTheaterMode(false);
  }, []);

  const handleWatch = useCallback(
    (peerId: string): boolean => {
      if (peerId === myPeerId) return false;
      const peer = peers.find((p) => p.id === peerId);
      if (!peer?.isSharing) return false;
      const mine = peers.find((item) => item.id === myPeerId);
      if (!viewerCanWatchStream(peer, mine?.voiceChannelId)) return false;
      if (watchedPeerIds.includes(peerId)) return false;
      if (blockedSharers.has(peerId)) return false;

      installAudioUnlock();
      consumeInitialStagePreview();
      onRequestStream?.(peerId);
      // Funcional: dois pedidos seguidos do PET não se sobrescrevem.
      setWatchedPeerIds((prev) => (prev.includes(peerId) ? prev : [...prev, peerId]));
      setVolumeByPeer((prev) => ({ ...prev, [peerId]: DEFAULT_LIVE_STREAM_GAIN }));
      return true;
    },
    [myPeerId, peers, watchedPeerIds, blockedSharers, onRequestStream, consumeInitialStagePreview],
  );

  /** Na lista, entrar troca a seleção. Não empilha: empilhar continua no botão do palco. */
  const enterLiveFromList = useCallback(
    (peerId: string) => {
      if (peerId === myPeerId) return;
      const peer = peers.find((p) => p.id === peerId);
      if (!peer?.isSharing) return;
      const mine = peers.find((item) => item.id === myPeerId);
      if (!viewerCanWatchStream(peer, mine?.voiceChannelId)) return;
      if (blockedSharers.has(peerId)) return;

      installAudioUnlock();
      consumeInitialStagePreview();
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
      openDetailChat();
    },
    [myPeerId, peers, watchedPeerIds, blockedSharers, onRequestStream, onStreamRemoved, consumeInitialStagePreview, openDetailChat],
  );

  /** Fecha a conversa da live: a coluna some e a seleção do fio também. O assento de voz fica. */
  const leaveLiveChat = useCallback(() => {
    setLiveChatPeerId(null);
  }, []);

  const handleStopWatchingPeer = useCallback(
    (peerId: string) => {
      consumeInitialStagePreview();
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
    [onStreamRemoved, watchedPeerIds, consumeInitialStagePreview, leaveLiveChat],
  );

  /** A ordem de watchedPeerIds é a ordem da grade. */
  const moveWatchedPeer = useCallback((peerId: string, direction: -1 | 1) => {
    setWatchedPeerIds((prev) => {
      const index = prev.indexOf(peerId);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= prev.length) return prev;
      const next = prev.slice();
      const moved = next[index];
      if (moved === undefined) return prev;
      next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  }, []);

  /** Volta para a lista sem miniatura e sem soltar as transmissões. O PiP é que abre o mini player. */
  const backToLives = useCallback(() => {
    setAddLiveOpen(false);
    leaveLiveChat();
    const active = document.fullscreenElement;
    if (active && !isLivePipElement(active)) void document.exitFullscreen();
    setHideLiveMini(true);
    setStageView('lives');
  }, [leaveLiveChat]);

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
    // Fechar a janela no palco (voltar) não esconde a live. Fechar a janela fora do palco some com a miniatura.
    if (viewedStageRef.current !== 'watch') setHideLiveMini(true);
  }, []);

  /**
   * Abre o mini player da grade. Prefere uma janela de verdade (Document PiP);
   * se o navegador não tiver ou recusar, o painel flutua dentro da página.
   * O requestWindow precisa do clique, senão o browser recusa.
   */
  const minimizeLives = useCallback(() => {
    setAddLiveOpen(false);
    const active = document.fullscreenElement;
    if (active && !isLivePipElement(active)) void document.exitFullscreen();
    setHideLiveMini(false);
    setStageView('lives');

    if (pipWindowRef.current && !pipWindowRef.current.closed) {
      pipWindowRef.current.focus();
      return;
    }
    if (pipOpeningRef.current) return;

    const start = initialPipGain(watchedPeerIds.map((id) => volumeByPeer[id] ?? DEFAULT_LIVE_STREAM_GAIN));
    setPipLevel(start);
    setPipMuted(false);
    setVolumeByPeer((prev) => {
      const next = { ...prev };
      for (const id of watchedPeerIds) next[id] = start;
      return next;
    });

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
    consumeInitialStagePreview();
    const closing = watchedPeerIds;
    setWatchedPeerIds([]);
    setVolumeByPeer((prev) => {
      const next = { ...prev };
      for (const peerId of closing) delete next[peerId];
      return next;
    });
    for (const peerId of closing) onStreamRemoved?.(peerId);
  }, [watchedPeerIds, onStreamRemoved, consumeInitialStagePreview, leaveLiveChat]);

  /** Home a partir das Lives solta as selecionadas. Voltar para a lista não solta. */
  const backHomeFromLives = useCallback(() => {
    setAddLiveOpen(false);
    setHideLiveMini(true);
    if (watchedPeerIds.length > 0) stopWatchingAll();
    else setLiveChatPeerId(null);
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
  viewedStageRef.current = view;
  const liveFull = watching && view === 'watch';
  /** Mini player só no PiP (ou ao sair do palco por outro caminho). Voltar esconde a live sem miniatura. */
  const liveMini = watching && !liveFull && !hideLiveMini;
  const liveShown = liveFull || liveMini;
  useEffect(() => {
    if (liveShown) return;
    const pip = pipWindowRef.current;
    if (!pip || pip.closed) return;
    pip.close();
  }, [liveShown]);
  /** Um cabeçalho para o palco inteiro, com uma live ou várias. Some na tela cheia da sala. */
  const showLiveHeader = liveFull && !isRoomFullscreen;
  useEffect(() => {
    if (!liveFull) setAddLiveOpen(false);
  }, [liveFull]);
  const detailChatOpen = liveFull || eventPlayerOpen;
  const detailChatWasOpen = useRef(false);
  useEffect(() => {
    if (detailChatOpen && !detailChatWasOpen.current) openDetailChat();
    detailChatWasOpen.current = detailChatOpen;
  }, [detailChatOpen, openDetailChat]);
  useEffect(() => {
    if (view === 'watch') setHideLiveMini(false);
  }, [view]);
  const stageScreen: StageScreen =
    view === 'home' ? 'home'
      : view === 'party' ? 'party'
        : liveFull ? 'watch'
          : publicLives.length > 0 ? 'lobby'
            : showSoloPreview && previewPeer ? 'preview'
              : 'empty';
  /** Na lista, qualquer live abre. No palco cheio, outra live só entra pelo botão Adicionar. */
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
      // Um stream sintético vazio (ou sem faixa de vídeo viva) ainda não é a
      // live: pede de novo em vez de tratar como conexão pronta.
      const current = getReceiverStream?.(peerId);
      const hasLiveVideo = !!current
        && current.getVideoTracks().some((track) => track.readyState === 'live');
      if (!hasLiveVideo) onRequestStream?.(peerId);
      else onReconnectStream?.(peerId);
      openDetailChat();
      return true;
    }
    if (onStage) return false;
    enterLiveFromList(peerId);
    return true;
  }, [myPeerId, isSharing, stageView, watchedPeerIds, enterLiveFromList, openDetailChat, getReceiverStream, onRequestStream, onReconnectStream]);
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
  const addableLives = peers
    .filter((peer) =>
      peer.isSharing
      && peer.id !== myPeerId
      && !watchedPeerIds.includes(peer.id)
      && !blockedSharers.has(peer.id)
      && viewerCanWatchStream(peer, myVoiceChannelId),
    )
    .sort(comparePeersByNameAndId);
  const liveStageTitle = stageSlotCount > 1 ? 'Lives' : (watchedNames[0] ?? 'Transmissão');
  const liveStageTrail = stageSlotCount > 1 ? ['Home'] : ['Home', 'Lives'];
  const pipFill = liveMini && (pipWindow != null || pipFullscreen);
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
  // Chat só no palco cheio da live e no player do evento. Home, listas,
  // Nova sessão, o canal de voz sozinho e o mini player não abrem coluna.
  const liveDetailChat = liveFull;
  const eventDetailChat = stageScreen === 'party' && eventPlayerOpen;
  const showChatColumn = true;
  // Teatro recolhe o chat no palco da live também, no mesmo critério da sidebar.
  const chatColumnCollapsed = chatRailCollapsed;
  const selectedLiveId = liveChatPeerId && watchedPeerIds.includes(liveChatPeerId)
    ? liveChatPeerId
    : (watchedPeerIds[0] ?? null);
  const selectedLivePeer = peers.find((peer) => peer.id === selectedLiveId) ?? null;
  const seatChannel = myVoiceChannel && myVoiceChannel.kind !== 'away' ? myVoiceChannel : null;
  const seatChannelId = seatChannel?.id ?? null;
  const streamerChannel = liveDetailChat ? openVoiceChatChannel(selectedLivePeer, voiceChannels) : null;
  // Sem canal de voz, a live ainda conversa: o fio é dela, não o assento de quem assiste.
  const liveThreadId = liveDetailChat && selectedLiveId && !streamerChannel ? `live:${selectedLiveId}` : null;
  const liveChatChannelId = streamerChannel?.id ?? liveThreadId;
  const eventParty = eventDetailChat && party?.snapshot.joined ? party.snapshot.party ?? null : null;
  const eventVoice = eventParty?.channelId
    ? voiceChannels.find((channel) => channel.id === eventParty.channelId && channel.kind !== 'away') ?? null
    : null;
  const eventChatChannelId = eventParty ? (eventVoice?.id ?? `party:${eventParty.partyId}`) : null;
  // No evento, o seletor é o chat do próprio evento e o canal de voz em que a pessoa está.
  // Outros eventos e canais em que ela não está não entram.
  const eventSeatOption = seatChannel && seatChannel.kind === 'voice' && seatChannel.id !== eventChatChannelId
    ? [{ id: seatChannel.id, label: channelTitle(seatChannel) }]
    : [];
  const eventChatOptions = eventParty && eventChatChannelId
    ? [
      { id: eventChatChannelId, label: partyEventTitle(eventParty) },
      ...eventSeatOption,
    ]
    : [];
  const selectedEventChatId = eventChatPick && eventChatOptions.some((option) => option.id === eventChatPick)
    ? eventChatPick
    : eventChatChannelId;
  const detailChannelId = liveDetailChat ? liveChatChannelId : eventDetailChat ? selectedEventChatId : null;
  const outgoingChatChannel = detailChannelId ?? 'room';
  const visibleChatMessages = messagesForChannel(chatMessages, outgoingChatChannel, outgoingChatChannel === 'room');
  const chatChannelLabel = liveDetailChat
    ? (selectedLivePeer?.nickname?.trim() || (streamerChannel ? channelTitle(streamerChannel) : null))
    : eventDetailChat
      ? (eventChatOptions.find((option) => option.id === selectedEventChatId)?.label ?? (eventParty ? partyEventTitle(eventParty) : null))
      : myVoiceChannelName;
  const liveChatOptions = watchedPeerIds.map((id) => ({
    id,
    label: peers.find((peer) => peer.id === id)?.nickname?.trim() || 'Transmissão',
  }));
  const liveChatLeading = liveDetailChat && liveChatOptions.length > 1 ? (
    <LiveChatPicker options={liveChatOptions} value={selectedLiveId ?? ''} onChange={setLiveChatPeerId} />
  ) : eventDetailChat ? (
    <LiveChatPicker options={eventChatOptions} value={selectedEventChatId ?? ''} onChange={setEventChatPick} />
  ) : null;
  const chatLocked = false;
  const chatThreadKey = liveDetailChat
    ? (selectedLiveId ?? 'live')
    : eventDetailChat
      ? (selectedEventChatId ?? eventParty?.partyId ?? 'event')
      : 'room';
  useEffect(() => {
    if (!detailChannelId || detailChannelId === seatChannelId) return;
    onSyncChat?.(detailChannelId);
  }, [detailChannelId, seatChannelId, onSyncChat]);
  const chatVisible = showChatColumn
    && !(wideRoom && chatDismissed)
    && chatIsVisible(wideRoom, chatColumnCollapsed, chatOpen);
  const ensureLivePipHost = () => {
    if (!pipHostRef.current) {
      const host = document.createElement('div');
      host.dataset.livePipHost = '';
      pipHostRef.current = host;
    }
    return pipHostRef.current;
  };
  useEffect(() => {
    onChatOpenChange?.(chatVisible);
  }, [chatVisible, onChatOpenChange]);

  if (isTauriDesktop() && stageView === 'watch' && watchedPeerIds.length > 0) {
    return <div className="flex h-full w-full flex-col overflow-hidden bg-black">
      {/* Tela cheia esconde a barra; os modais da Room (z-50) cobrem a barra normal. */}
      {!isRoomFullscreen && <AppTitlebar tone="overlay" showControls={!nativeTitlebar} className="z-20 h-10 shrink-0 px-4">
        <div className="pointer-events-none min-w-0 truncate text-sm font-medium text-white/85">Sala {code} · AO VIVO</div>
        {addableLives.length > 0 && <button type="button" aria-label="Adicionar live ao palco" onClick={() => setAddLiveOpen(true)} className="group grid h-8 w-8 shrink-0 place-items-center rounded-full bg-black/60 text-white hover:bg-white/15">
          <Icon name="add" size={18} />
          <span role="tooltip" className="pointer-events-none absolute right-full mr-2 hidden whitespace-nowrap rounded bg-zinc-900 px-2 py-1 text-xs group-hover:block">Adicionar live</span>
        </button>}
      </AppTitlebar>}
      <div className={`${stageSlotsLayoutClass(stageSlotCount, false, true)} flex-1`}>
        {watchedPeerIds.map((peerId) => {
          void receiverStreamEpoch[peerId];
          const active = remoteStreams.find((stream) => stream.peerId === peerId);
          const peer = peers.find((item) => item.id === peerId);
          const stream = getReceiverStream?.(peerId) ?? active?.stream ?? null;
          return <div key={peerId} className="relative h-full min-h-0 w-full overflow-hidden bg-black">
            {!stream && <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black text-white/70">Conectando à live de {active?.nickname ?? peer?.nickname ?? 'Transmissão'}…</div>}
            <StreamViewer stream={stream ?? placeholderReceiverStreamForMount()} stagePeerId={peerId} nickname={active?.nickname ?? peer?.nickname ?? 'Transmissão'} audienceViewers={collectStreamViewers(peers, peerId, myPeerId, watchedPeerIds)} onClose={() => { const closingLast = watchedPeerIds.length <= 1; handleStopWatchingPeer(peerId); if (closingLast && !petLockedAction) void invoke('hide_main_window').catch(() => {}); }} mouseInactive={mouseInactive} volume={(volumeByPeer[peerId] ?? DEFAULT_LIVE_STREAM_GAIN) * duckingFactor} onVolumeChange={(level) => setPeerVolume(peerId, level)} forceMuted={appAudioMuted} onToggleTheater={toggleTheater} theater={theaterMode} onReconnect={onReconnectStream ? () => onReconnectStream(peerId) : undefined} subscribeStats={subscribeStats ? (cb) => subscribeStats(peerId, cb) : undefined} pushPlayback={pushPlayback ? (sample) => pushPlayback(peerId, sample) : undefined} pushAudioPlayback={pushAudioPlayback ? (report) => pushAudioPlayback(peerId, report) : undefined} onExportDiagnostics={exportDiagnostics ? () => exportDiagnostics(peerId) : undefined} />
          </div>;
        })}
      </div>
      {addLiveOpen && <StageLivesDialog stage={stageLives} available={addableLives} onAdd={handleWatch} onRemove={handleStopWatchingPeer} onMove={moveWatchedPeer} onClose={() => setAddLiveOpen(false)} hidden={hidden} />}
    </div>;
  }

  if (isTauriDesktop() && stageView === 'party' && party) {
    return <div className="h-screen w-screen overflow-hidden bg-black">
      <WatchPartyStage
        snapshot={{ ...party.snapshot, parties: visibleParties }}
        actions={party.actions}
        myPeerId={myPeerId}
        forceMuted={appAudioMuted}
        hidden={hidden}
        onBack={() => {
          if (petLockedAction) onPetLockedActionClose?.();
          setStageView('home');
        }}
        onCloseFlow={() => {
          if (petLockedAction) onPetLockedActionClose?.();
          else void invoke('hide_main_window').catch(() => {});
          setStageView('home');
        }}
        onOpenSettings={onOpenProfileSettings ? () => onOpenProfileSettings('party') : undefined}
        roomPeers={peers}
        voiceChannels={[]}
        entry={partyEntry}
        onPlayerOpenChange={handlePlayerOpenChange}
      />
    </div>;
  }

  return (
    <div ref={stageRef} className="w-full h-screen overflow-hidden relative flex flex-col bg-background">
      {/* Sem moldura do Windows, a própria sala precisa da faixa de arrasto e dos controles.
          Com a moldura nativa confirmada os controles já existem nela: a barra some
          para não duplicar, e volta sozinha se a moldura não se confirmar.
          Em tela cheia a barra some; z-20 fica acima do conteúdo (z-10) e abaixo dos modais (z-50). */}
      {isTauriDesktop() && !isRoomFullscreen && !nativeTitlebar && (
        <AppTitlebar className="relative z-20 h-9 shrink-0 border-b border-line-soft bg-background px-2" />
      )}
      <div className="relative z-10 flex-1 flex min-h-0 w-full">
        <div
          className={`hidden lg:flex h-full min-h-0 shrink-0 overflow-hidden transition-[width] duration-medium ease-out ${
            sidebarCollapsed ? 'w-16' : 'w-60'
          }`}
        >
          <RoomParticipantsSidebar
            dockTall={Boolean(canSelfPip && selfPipOpen)}
            myPeerId={myPeerId}
            myIsSharing={isSharing}
            peers={peers}
            collapsed={sidebarCollapsed}
            onCollapsedChange={(collapsed) => {
              setLeftCollapsed(collapsed);
              if (!collapsed) setTheaterMode(false);
            }}
            watchingPeerIds={watchedPeerIds}
            watchStageOpen={liveFull}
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
            events={visibleParties.map((item) => ({ partyId: item.partyId, title: partyEventTitle(item) }))}
            onCreateEvent={() => openPartyStage('new')}
            onOpenEvent={() => openPartyStage('list')}
            onLeaveRoom={onLeaveRoom}
            kickTargetsFor={kickTargetsFor}
            onKick={handleKick}
          />
        </div>

        <main className="flex-1 min-w-0 h-full flex flex-col overflow-hidden relative">
          {isSharing && audioNotice && (
            <FeedbackBanner tone="warning" message={audioNotice} className="mb-2 shrink-0" />
          )}

          {streamLimitNotice && (
            <FeedbackBanner tone="warning" message={streamLimitNotice} className="mb-2 shrink-0" />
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

          <div className={`relative flex-1 min-h-0 w-full h-full bg-background p-0 rounded-none overflow-hidden${showLiveHeader ? ' flex flex-col pb-20' : ''}`}>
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
                  parties={visibleParties}
                  inParty={Boolean(party?.snapshot.joined)}
                  hasParty={visibleParties.length > 0}
                  onOpen={(next) => {
                    if (next === 'party') openPartyStage('list');
                    else setStageView(next);
                  }}
                />
              </div>
            ) : stageScreen === 'party' && party ? (
              <div className="absolute inset-x-0 top-0 bottom-20 min-h-0 lg:bottom-0">
                <WatchPartyStage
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
                  voiceChannels={[]}
                  entry={partyEntry}
                  onPlayerOpenChange={handlePlayerOpenChange}
                />
              </div>
            ) : stageScreen === 'lobby' ? (
              <div className="absolute inset-x-0 top-0 bottom-20 min-h-0 lg:bottom-0">
                <LiveLobby
                  lives={publicLives}
                  watchingIds={watchedPeerIds}
                  onWatch={openWatchedOrWatch}
                  onBack={backHomeFromLives}
                />
              </div>
            ) : stageScreen === 'preview' && previewPeer ? (
              <div className="absolute inset-x-0 top-0 bottom-20 flex min-h-0 flex-col px-6 pb-6 md:px-10 lg:bottom-0">
                <PartyHeader backTo="Home" onBack={backHomeFromLives} trail={['Home']} title="Lives" />
                <div className="flex min-h-0 flex-1 items-center justify-center">
                  <StreamPreviewStage
                    peer={previewPeer}
                    preview={streamPreviews[previewPeer.id] ?? null}
                    viewerCount={collectStreamViewers(peers, previewPeer.id, myPeerId, watchedPeerIds).length}
                    canWatch={viewerCanWatchStream(previewPeer, myVoiceChannelId)}
                    onWatch={() => handleWatch(previewPeer.id)}
                  />
                </div>
              </div>
            ) : stageScreen === 'empty' ? (
              <div className="absolute inset-x-0 top-0 bottom-20 flex min-h-0 flex-col bg-background px-6 pb-6 md:px-10 lg:bottom-0">
                <PartyHeader backTo="Home" onBack={backHomeFromLives} trail={['Home']} title="Lives" />
                <div className="flex flex-1 items-center justify-center">
                  <p className="text-body text-subtle">
                    {watching ? 'Nenhuma outra live aberta na sala' : 'Nenhuma transmissão aberta'}
                  </p>
                </div>
              </div>
            ) : null}
            </ScreenTransition>

            {showLiveHeader && (
              <div className="relative z-30 shrink-0 px-6 md:px-10">
                <PartyHeader backTo="Lives" onBack={backToLives} trail={liveStageTrail} title={liveStageTitle}>
                  <Button variant="primary" icon="add" onClick={() => setAddLiveOpen(true)}>Adicionar</Button>
                </PartyHeader>
              </div>
            )}

            {/* Fora da troca de telas: o mesmo nó de vídeo vai para o palco ou para a janela PiP. */}
            {liveShown && (
              <LivePipFrame
                host={ensureLivePipHost()}
                mini={liveMini}
                opening={pipOpening}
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
                stageClassName={showLiveHeader ? 'relative z-10 flex min-h-0 w-full flex-1 flex-col items-center justify-center' : STAGE_VIEWPORT}
              >
                <div className={stageSlotsLayoutClass(stageSlotCount, liveMini, pipFill)}>
                {watchedPeerIds.map((peerId) => {
                  void receiverStreamEpoch[peerId];
                  const active = remoteStreams.find((s) => s.peerId === peerId);
                  const playback =
                    getReceiverStream?.(peerId) ?? active?.stream ?? null;
                  const peer = peers.find((p) => p.id === peerId);
                  const displayName = active?.nickname ?? peer?.nickname ?? 'Transmissão';
                  const slotClass = !liveMini
                    ? stageSlotShellClass(stageSlotCount)
                    : pipFill
                      ? 'relative h-full min-h-0 w-full overflow-hidden bg-black'
                      : 'relative w-full aspect-video overflow-hidden bg-black';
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
                        onToggleTheater={toggleTheater}
                        theater={theaterMode}
                        onReconnect={
                          onReconnectStream ? () => onReconnectStream(peerId) : undefined
                        }
                        compact={liveMini}
                        showNickname={stageSlotCount > 1}
                        onPip={minimizeLives}
                      />
                    </div>
                  );
                })}
                </div>
              </LivePipFrame>
            )}
          </div>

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
                  openPartyStage('session');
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


          {showChatColumn && (
          <button
            type="button"
            className={`${chatDismissed ? '' : 'lg:hidden '}fixed bottom-20 right-3 z-[60] w-11 h-11 rounded-full bg-surface-container-high border border-line-strong flex items-center justify-center text-on-surface shadow-modal`}
            onClick={() => {
              if (wideRoom && chatDismissed) {
                setChatDismissed(false);
                setTheaterMode(false);
                setChatCollapsed(false);
                return;
              }
              setChatOpen((open) => !open);
            }}
            aria-label={(!wideRoom && chatOpen) ? 'Fechar chat' : 'Abrir chat'}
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

        {showChatColumn && !chatDismissed && (
        <div
          className={`hidden lg:flex h-full min-h-0 shrink-0 overflow-hidden ${
            chatColumnCollapsed ? 'w-14' : 'w-80'
          }`}
        >
          <AnimatePresence initial={false}>
          <ChatPanel
            key={chatColumnCollapsed ? 'chat-rail' : 'chat-column'}
            messages={visibleChatMessages}
            myPeerId={myPeerId}
            myClientId={myClientId}
            myNickname={nickname}
            onSend={(payload) => onSendChat?.(payload, outgoingChatChannel)}
            onDownloadFile={onDownloadChatFile}
            onRetry={onRetryChat}
            open
            onClose={() => setChatDismissed(true)}
            roomCode={code}
            hideRoomCode={hideRoomCode}
            onLeaveRoom={onLeaveRoom}
            column
            collapsed={chatColumnCollapsed}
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
            channelLabel={chatChannelLabel}
            threadKey={chatThreadKey}
            leading={liveChatLeading}
          />
          </AnimatePresence>
        </div>
        )}

        <AnimatePresence>
        {showChatColumn && chatOpen && (
          <div key="chat-overlay" className="lg:hidden">
            <ChatPanel
              messages={visibleChatMessages}
              myPeerId={myPeerId}
              myClientId={myClientId}
              myNickname={nickname}
              onSend={(payload) => onSendChat?.(payload, outgoingChatChannel)}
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
              channelLabel={chatChannelLabel}
              threadKey={chatThreadKey}
              leading={liveChatLeading}
            />
          </div>
        )}
        </AnimatePresence>
      </div>

      {/* Dock de transmissão e prévia do Pet */}
        {!discordMode && <RoomMeetDock
          hidden={hidden}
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
            canSelfPip && selfPipOpen && petLockedAction !== 'live-preview' ? (
              <BroadcasterSelfPip
                variant="thumb"
                open
                onClose={() => {
                  setSelfPipOpen(false);
                  if (petLockedAction === 'live-preview') onPetLockedActionClose?.();
                }}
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
          onDisconnectVoice={undefined}
          inVoiceChannel={false}
          showConnection={false}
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
        />}

      {canSelfPip && selfPipOpen && selfPipExpanded && petLockedAction !== 'live-preview' && (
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

      {addLiveOpen && liveFull && (
        <StageLivesDialog
          stage={stageLives}
          available={addableLives}
          onAdd={handleWatch}
          onRemove={handleStopWatchingPeer}
          onMove={moveWatchedPeer}
          onClose={() => setAddLiveOpen(false)}
          hidden={hidden}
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
