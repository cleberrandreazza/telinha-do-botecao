import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, m } from 'motion/react';
import { slideMotion } from './motionSurfaces';
import type { PeerInfo, StreamPreviewSnapshot, VoiceChannelInfo } from '../lib/types';
import { HoverHint } from './HoverHint';
import AvatarFace from './AvatarFace';
import { viewerCanWatchStream } from '../lib/streamAudience';
import { youtubeDisplayTitle } from '../lib/party/youtube';
import VolumeSlider from './ui/VolumeSlider';

import Icon from './ui/Icon';
import KickMenu, { type KickScope, type KickTargets } from './KickMenu';
import IconButton from './ui/IconButton';
export interface PeerStreamMeta {
  resolution?: string | null;
  fps?: number | null;
}

/** Ordem estável: apelido (pt-BR) e depois id. */
export function comparePeersByNameAndId(a: PeerInfo, b: PeerInfo): number {
  const byName = a.nickname.localeCompare(b.nickname, 'pt-BR', { sensitivity: 'base' });
  if (byName !== 0) return byName;
  return a.id.localeCompare(b.id);
}

interface RoomParticipantsSidebarProps {
  /** O que o dono (da sala ou de uma sessão) pode fazer com cada pessoa. Ausente: ninguém remove. */
  kickTargetsFor?: (peerId: string) => KickTargets | null;
  onKick?: (peerId: string, scope: KickScope, minutes: number) => void;
  /** O painel de voz está mais alto (miniatura da transmissão): reserva mais espaço no fim da lista. */
  dockTall?: boolean;
  myPeerId: string;
  myNickname: string;
  myAvatarUrl?: string;
  myIsSharing?: boolean;
  peers: PeerInfo[];
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  watchingPeerIds: string[];
  /** Palco cheio aberto. Na lista, dá para entrar numa live mesmo com outra já selecionada. */
  watchStageOpen?: boolean;
  peerStreamMeta?: Record<string, PeerStreamMeta>;
  streamPreviews?: Record<string, StreamPreviewSnapshot>;
  resolveHoverStreamPreview?: (peerId: string) => StreamPreviewSnapshot | null;
  onWatch: (peerId: string) => void;
  onStopWatching: (peerId: string) => void;
  onSwitchCapture?: () => void;
  onStopSharing?: () => void;
  roomCode?: string;
  hideRoomCode?: boolean;
  peerVoiceVolumes?: Record<string, number>;
  onPeerVoiceVolumeChange?: (peerId: string, percent: number) => void;
  voiceChannels?: VoiceChannelInfo[];
  onCreateVoiceChannel?: (name: string) => void;
  onJoinVoiceChannel?: (channelId: string | null) => void;
  onRenameVoiceChannel?: (channelId: string, name: string) => void;
  /** Nome mostrado no lugar do ID do YouTube, quando o canal ainda guarda esse fallback. */
  channelTitle?: (channel: VoiceChannelInfo) => string;
  /** Sessões de watch party visíveis para esta pessoa. */
  events?: { partyId: string; title: string }[];
  /** Abre a criação de um evento. */
  onCreateEvent?: () => void;
  /** Abre a lista do evento no palco. */
  onOpenEvent?: (partyId: string) => void;
  onLeaveRoom?: () => void;
}

const HOVER_CLOSE_MS = 150;
const POPOVER_WIDTH = 236;
const POPOVER_GAP = 8;
const POPOVER_VIEWPORT_EDGE = 8;
/** Margem extra abaixo da titlebar para o card hover não ser cortado. */
const POPOVER_MIN_TOP = POPOVER_VIEWPORT_EDGE + 36;
/** Altura estimada do card “minha live” (evita empurrar o topo para baixo no clamp). */
const SELF_LIVE_CARD_EST_HEIGHT = 288;
/** Sobe alguns px após centralizar na linha, para o card não “pendurar” abaixo do avatar. */
const SELF_LIVE_POPOVER_LIFT = 12;

/** Centraliza o card na linha e sobe um pouco; seta fica no meio do avatar. */
function selfLiveHoverPopoverTop(anchorRect: DOMRect, cardHeight: number): number {
  if (typeof window === 'undefined') return anchorRect.top;
  const rowCenterY = anchorRect.top + anchorRect.height / 2;
  const centeredTop = rowCenterY - cardHeight / 2 - SELF_LIVE_POPOVER_LIFT;
  const maxTop = window.innerHeight - cardHeight - POPOVER_VIEWPORT_EDGE;
  return Math.max(40, Math.min(centeredTop, maxTop));
}

/** O card fica ao lado da linha. Se a janela cortar, ele desliza, mas a seta continua na pessoa. */
function placePopover(anchorRect: DOMRect, cardHeight: number): { top: number; arrowTop: number } {
  const rowCenter = anchorRect.top + anchorRect.height / 2;
  const viewport = typeof window !== 'undefined' ? window.innerHeight : rowCenter + cardHeight;
  const maxTop = viewport - cardHeight - POPOVER_VIEWPORT_EDGE;
  const top = Math.max(POPOVER_MIN_TOP, Math.min(rowCenter - cardHeight / 2, maxTop));
  const arrowTop = Math.min(Math.max(rowCenter - top, 18), Math.max(18, cardHeight - 18));
  return { top, arrowTop };
}

function usePopoverPlacement(anchorRect: DOMRect) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setHeight(node.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return { ref, ...placePopover(anchorRect, height || 240) };
}

function HoverPreviewThumb({
  peer,
  preview,
  className = 'relative w-full aspect-video rounded-lg overflow-hidden bg-surface-container-low',
}: {
  peer: PeerInfo;
  preview: StreamPreviewSnapshot | null;
  className?: string;
}) {
  return (
    <div className={className}>
      {preview?.dataUrl ? (
        <img
          src={preview.dataUrl}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
          draggable={false}
        />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center bg-surface-container-low">
          <AvatarFace
            nickname={peer.nickname}
            avatarUrl={peer.avatarUrl}
            className="w-10 h-10 rounded-full opacity-95 ring-1 ring-overlay/10"
            initialsClassName="text-label font-semibold"
          />
        </div>
      )}
    </div>
  );
}

function PersonAvatar({
  peer,
  showStatusDot = false,
  size = 'md',
}: {
  peer: PeerInfo;
  showStatusDot?: boolean;
  size?: 'sm' | 'md';
}) {
  const speaking = peer.speaking === true;
  const box = size === 'sm' ? 'w-6 h-6' : 'w-8 h-8';
  return (
    <div className="relative shrink-0">
      <AvatarFace
        nickname={peer.nickname}
        avatarUrl={peer.avatarUrl}
        className={`${box} rounded-full ${speaking ? 'ring-2 ring-primary' : ''}`}
      />
      {showStatusDot && peer.isSharing && (
        <span
          className="absolute -right-px -bottom-px w-2 h-2 rounded-full bg-rose-500 ring-2 ring-background"
          aria-hidden
        />
      )}
    </div>
  );
}

function CommsIcons({ peer, showCam }: { peer: PeerInfo; showCam: boolean }) {
  const muted = peer.micMuted !== false;
  return (
    <span className="flex shrink-0 items-center justify-end gap-1 text-on-surface-variant">
      {showCam && peer.camOn && <Icon name="videocam" size={14} />}
      {muted && (
        <HoverHint hint="Microfone mutado">
          <Icon name="mic_off" size={14} className="text-on-surface" title="Microfone mutado" />
        </HoverHint>
      )}
      {peer.deafened === true && (
        <HoverHint hint="Não está ouvindo">
          <Icon name="headset_off" size={14} className="text-on-surface" title="Não está ouvindo" />
        </HoverHint>
      )}
    </span>
  );
}

/** Selo de status da linha: mesmo formato para AO VIVO e Assistindo. */
function StatusPill({ kind }: { kind: 'live' | 'watching' }) {
  return (
    <span
        className={`inline-flex h-5 shrink-0 items-center rounded-full px-2 text-micro font-bold tracking-wide text-white ${
 kind === 'live' ? 'bg-rose-500' : 'bg-emerald-500'
 }`}
    >
      {kind === 'live' ? 'AO VIVO' : 'Assistindo'}
    </span>
  );
}

function metaLine(meta?: PeerStreamMeta): string | null {
  const parts: string[] = [];
  if (meta?.resolution) parts.push(meta.resolution);
  if (meta?.fps != null && Number.isFinite(meta.fps)) parts.push(`${Math.round(meta.fps)} fps`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

function RoomOptionsMenu({
  roomCode,
  hideRoomCode,
  onLeaveRoom,
}: {
  roomCode: string;
  hideRoomCode: boolean;
  onLeaveRoom?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const canCopy = !hideRoomCode && roomCode.trim().length > 0;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(roomCode);
      setCopied(true);
      window.setTimeout(() => {
        setCopied(false);
        setOpen(false);
      }, 1200);
    } catch {
      setOpen(false);
    }
  };

  return (
    <div ref={rootRef} className="relative min-w-0 flex-1">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full min-w-0 items-center gap-1 rounded-md px-1 py-1 text-left text-caption font-semibold uppercase tracking-wider text-on-surface-variant hover:bg-overlay/[0.06] hover:text-on-surface"
      >
        <span className="min-w-0 truncate">Sala temporária</span>
        <Icon name={open ? 'expand_less' : 'expand_more'} size={16} className="shrink-0" />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Opções da sala"
          className="absolute left-0 top-full z-30 mt-1 w-56 rounded-xl border border-line bg-surface-container-low py-1 shadow-modal"
        >
          {canCopy && (
            <button
              type="button"
              role="menuitem"
              onClick={() => void copyCode()}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-label text-on-surface hover:bg-overlay/[0.06]"
            >
              <Icon name={copied ? 'check' : 'content_copy'} size={16} className="text-on-surface-variant" />
              {copied ? 'Código copiado' : 'Copiar código da sala'}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onLeaveRoom?.();
            }}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-label text-error hover:bg-overlay/[0.06]"
          >
            <Icon name="logout" size={16} />
            Sair da sala
          </button>
        </div>
      )}
    </div>
  );
}

function SidebarHeader({
  onCollapse,
  collapseGlyph,
  collapseLabel,
  roomCode,
  hideRoomCode,
  onLeaveRoom,
}: {
  onCollapse: () => void;
  collapseGlyph: string;
  collapseLabel: string;
  roomCode: string;
  hideRoomCode: boolean;
  onLeaveRoom?: () => void;
}) {
  return (
    <div className="shrink-0 h-panel-head flex items-center justify-between gap-2 border-b border-line-soft">
      <RoomOptionsMenu roomCode={roomCode} hideRoomCode={hideRoomCode} onLeaveRoom={onLeaveRoom} />
      <IconButton
        icon={collapseGlyph === '|<' ? 'dock_to_left' : 'dock_to_right'}
        label={collapseLabel}
        onClick={onCollapse}
        size="sm"
      />
    </div>
  );
}

function PopoverSideArrow({ top }: { top: number }) {
  return (
    <>
      <span
        className="absolute -left-[7px] -translate-y-1/2 block w-0 h-0 border-y-[7px] border-y-transparent border-r-[7px] border-r-line pointer-events-none"
        style={{ top }}
        aria-hidden
      />
      <span
        className="absolute -left-[6px] -translate-y-1/2 block w-0 h-0 border-y-[6px] border-y-transparent border-r-[6px] border-r-surface-container-low pointer-events-none"
        style={{ top }}
        aria-hidden
      />
    </>
  );
}

function VoiceVolumeSlider({
  peerId,
  value,
  onChange,
}: {
  peerId: string;
  value: number;
  onChange?: (peerId: string, percent: number) => void;
}) {
  if (!onChange) return null;
  return (
    <VolumeSlider
      layout="stack"
      label="Volume da Voz"
      min={0}
      max={200}
      value={value}
      onChange={(next) => onChange(peerId, next)}
    />
  );
}

interface LiveHoverPopoverProps {
  peer: PeerInfo;
  anchorRect: DOMRect;
  selected: boolean;
  meta: string | null;
  preview: StreamPreviewSnapshot | null;
  onWatch: (peerId: string) => void;
  onStopWatching: (peerId: string) => void;
  canWatch?: boolean;
  /** Falso quando o palco já tem lives: acrescentar fica só no botão do cabeçalho. */
  allowAdd?: boolean;
  voicePercent: number;
  onVoiceVolumeChange?: (peerId: string, percent: number) => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  footer?: React.ReactNode;
}

function LiveHoverPopover({
  peer,
  anchorRect,
  selected,
  meta,
  preview,
  onWatch,
  onStopWatching,
  canWatch = true,
  allowAdd = true,
  voicePercent,
  onVoiceVolumeChange,
  onPointerEnter,
  onPointerLeave,
  footer,
}: LiveHoverPopoverProps) {
  const { ref, top, arrowTop } = usePopoverPlacement(anchorRect);
  const left = anchorRect.right + POPOVER_GAP;
  const maxLeft = typeof window !== 'undefined' ? window.innerWidth - POPOVER_WIDTH - 8 : left;
  const safeLeft = Math.min(left, maxLeft);

  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      className="fixed z-[200]"
      style={{
        width: POPOVER_WIDTH,
        top,
        left: safeLeft,
      }}
      onMouseEnter={onPointerEnter}
      onMouseLeave={onPointerLeave}
    >
      <div className="relative rounded-xl border border-line bg-surface-container-low backdrop-blur-xl shadow-modal p-3 flex flex-col gap-3">
        <PopoverSideArrow top={arrowTop} />

        <div className="relative w-full">
          <HoverPreviewThumb peer={peer} preview={preview} />
          <div className="absolute inset-0 bg-black/25 pointer-events-none rounded-lg" aria-hidden />
          <span className="absolute top-1.5 left-1.5 flex items-center gap-1 rounded-lg bg-black/55 px-2 py-0.5 text-micro font-bold uppercase tracking-wider text-white">
            <span className="text-rose-400" aria-hidden>
              ●
            </span>
            AO VIVO
          </span>
        </div>

        {meta && <p className="text-caption font-label-mono text-on-surface-variant">{meta}</p>}
        <VoiceVolumeSlider
          peerId={peer.id}
          value={voicePercent}
          onChange={onVoiceVolumeChange}
        />
        {selected ? (
          <button
            type="button"
            onClick={() => onStopWatching(peer.id)}
            className="w-full py-2 rounded-lg border border-line bg-surface-container-high/50 hover:bg-surface-container-high text-on-surface text-label font-semibold cursor-pointer transition-colors"
          >
            Parar de assistir
          </button>
        ) : canWatch && allowAdd ? (
          <button
            type="button"
            onClick={() => onWatch(peer.id)}
            className="w-full py-2 rounded-lg bg-primary-container hover:bg-primary-container-hover text-on-primary text-label font-semibold cursor-pointer transition-colors"
          >
            Assistir live
          </button>
        ) : null}
        {footer}
      </div>
    </div>,
    document.body,
  );
}

interface VoiceHoverPopoverProps {
  peer: PeerInfo;
  anchorRect: DOMRect;
  voicePercent: number;
  onVoiceVolumeChange?: (peerId: string, percent: number) => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  footer?: React.ReactNode;
}

function VoiceHoverPopover({
  peer,
  anchorRect,
  voicePercent,
  onVoiceVolumeChange,
  onPointerEnter,
  onPointerLeave,
  footer,
}: VoiceHoverPopoverProps) {
  const { ref, top, arrowTop } = usePopoverPlacement(anchorRect);
  const left = anchorRect.right + POPOVER_GAP;
  const maxLeft = typeof window !== 'undefined' ? window.innerWidth - POPOVER_WIDTH - 8 : left;
  const safeLeft = Math.min(left, maxLeft);

  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      className="fixed z-[200]"
      style={{
        width: POPOVER_WIDTH,
        top,
        left: safeLeft,
      }}
      onMouseEnter={onPointerEnter}
      onMouseLeave={onPointerLeave}
    >
      <div className="relative rounded-xl border border-line bg-surface-container-low backdrop-blur-xl shadow-modal p-3 flex flex-col gap-3">
        <PopoverSideArrow top={arrowTop} />
        <div className="flex items-center gap-3 min-w-0">
          <AvatarFace
            nickname={peer.nickname}
            avatarUrl={peer.avatarUrl}
            className="w-10 h-10 rounded-full shrink-0"
            initialsClassName="text-label font-semibold"
          />
          <div className="min-w-0 flex-1">
            <p className="text-label font-semibold text-on-surface truncate">{peer.nickname}</p>
          </div>
        </div>
        <VoiceVolumeSlider peerId={peer.id} value={voicePercent} onChange={onVoiceVolumeChange} />
        {footer}
      </div>
    </div>,
    document.body,
  );
}

interface SelfLiveHoverPopoverProps {
  peer: PeerInfo;
  anchorRect: DOMRect;
  meta: string | null;
  preview: StreamPreviewSnapshot | null;
  onSwitchCapture?: () => void;
  onStopSharing?: () => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}

function SelfLiveHoverPopover({
  peer,
  anchorRect,
  meta,
  preview,
  onSwitchCapture,
  onStopSharing,
  onPointerEnter,
  onPointerLeave,
}: SelfLiveHoverPopoverProps) {
  const top = selfLiveHoverPopoverTop(anchorRect, SELF_LIVE_CARD_EST_HEIGHT);
  const left = anchorRect.right + POPOVER_GAP;
  const maxLeft = typeof window !== 'undefined' ? window.innerWidth - POPOVER_WIDTH - 8 : left;
  const safeLeft = Math.min(left, maxLeft);
  const arrowTop = anchorRect.top + anchorRect.height / 2 - top;

  return createPortal(
    <div
      role="tooltip"
      className="fixed z-[200]"
      style={{
        width: POPOVER_WIDTH,
        top,
        left: safeLeft,
      }}
      onMouseEnter={onPointerEnter}
      onMouseLeave={onPointerLeave}
    >
      <div className="relative rounded-xl border border-line bg-surface-container-low shadow-modal p-3 flex flex-col gap-3">
        <span
          className="absolute -left-[7px] block w-0 h-0 -translate-y-1/2 border-y-[7px] border-y-transparent border-r-[7px] border-r-line pointer-events-none"
          style={{ top: arrowTop }}
          aria-hidden
        />
        <span
          className="absolute -left-[6px] block w-0 h-0 -translate-y-1/2 border-y-[6px] border-y-transparent border-r-[6px] border-r-surface-container-low pointer-events-none"
          style={{ top: arrowTop }}
          aria-hidden
        />

        {meta ? <p className="text-micro font-label-mono text-on-surface-variant px-0.5">{meta}</p> : null}

        <HoverPreviewThumb peer={peer} preview={preview} />

        <div className="flex flex-col gap-2">
          {onSwitchCapture && (
            <button
              type="button"
              onClick={onSwitchCapture}
              className="w-full py-2 rounded-lg border border-line bg-surface-container-high/50 hover:bg-surface-container-high text-on-surface text-label font-semibold cursor-pointer transition-colors"
            >
              Trocar fonte
            </button>
          )}
          {onStopSharing && (
            <button
              type="button"
              onClick={onStopSharing}
              className="w-full py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-label font-semibold cursor-pointer transition-colors"
            >
              Parar transmissão
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function registerAnchor(
  peerId: string,
  node: HTMLElement | null,
  map: Map<string, HTMLElement>,
) {
  if (node) map.set(peerId, node);
  else map.delete(peerId);
}

export default function RoomParticipantsSidebar({
  dockTall = false,
  myPeerId,
  myNickname,
  myAvatarUrl,
  myIsSharing = false,
  peers,
  collapsed,
  onCollapsedChange,
  watchingPeerIds,
  watchStageOpen,
  peerStreamMeta = {},
  streamPreviews = {},
  onWatch,
  onStopWatching,
  onSwitchCapture,
  onStopSharing,
  roomCode = '',
  hideRoomCode = false,
  peerVoiceVolumes = {},
  onPeerVoiceVolumeChange,
  voiceChannels = [],
  onCreateVoiceChannel,
  onJoinVoiceChannel,
  onRenameVoiceChannel,
  channelTitle,
  events = [],
  onCreateEvent,
  onOpenEvent,
  onLeaveRoom,
  kickTargetsFor,
  onKick,
}: RoomParticipantsSidebarProps) {
  const [renamingChannelId, setRenamingChannelId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const renameCancelRef = useRef(false);
  const watchingSet = useMemo(() => new Set(watchingPeerIds), [watchingPeerIds]);
  const isWatching = useCallback((peerId: string) => watchingSet.has(peerId), [watchingSet]);
  const stageOpen = watchStageOpen ?? watchingPeerIds.length > 0;
  const [hoverPeerId, setHoverPeerId] = useState<string | null>(null);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  const anchorByPeer = useRef<Map<string, HTMLElement>>(new Map());
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const selfPeer = useMemo(() => {
    const found = peers.find((p) => p.id === myPeerId);
    if (found) {
      return { ...found, isSharing: found.isSharing || myIsSharing };
    }
    return {
      id: myPeerId,
      nickname: myNickname,
      isSharing: myIsSharing,
      avatarUrl: myAvatarUrl,
    } satisfies PeerInfo;
  }, [peers, myPeerId, myNickname, myAvatarUrl, myIsSharing]);
  const selfSharing = Boolean(selfPeer.isSharing);
  const roomOthers = useMemo(
    () => peers.filter((p) => p.id !== myPeerId),
    [peers, myPeerId],
  );
  const participants = useMemo(
    () => [selfPeer, ...roomOthers].sort(comparePeersByNameAndId),
    [selfPeer, roomOthers],
  );
  const aloneInOwnVoice = useMemo(() => {
    const current = voiceChannels.find((channel) => channel.id === selfPeer.voiceChannelId);
    if (current?.kind !== 'voice') return false;
    return participants.filter((peer) => peer.voiceChannelId === current.id).length <= 1;
  }, [participants, selfPeer.voiceChannelId, voiceChannels]);

  const peerLiveForHover = useCallback(
    (peer: PeerInfo) => {
      if (peer.id === myPeerId) return selfSharing;
      if (peer.isSharing !== true) return false;
      return viewerCanWatchStream(peer, selfPeer.voiceChannelId);
    },
    [myPeerId, selfSharing, selfPeer.voiceChannelId],
  );

  const participantRow = (peer: PeerInfo, away = false) => {
    const isSelf = peer.id === myPeerId;
    const isLive = peerLiveForHover(peer);
    const watching = !isSelf && isWatching(peer.id);
    const selected = !isSelf && isLive && watching;
    const liveInteractive = peerLiveForHover(peer);
    const label = away && isSelf ? 'você' : peer.nickname;
    const rowClass = 'w-full flex items-center gap-2 h-8 px-2 rounded-md transition-colors duration-quick ease-out';
    const trailing = away
      ? <Icon name="mic_off" size={14} className="shrink-0 text-rose-400" />
      : ((peer.voiceChannelId != null && peer.voiceChannelId === selfPeer.voiceChannelId && peer.camOn) || peer.deafened === true || peer.micMuted === true)
        ? <CommsIcons peer={peer} showCam={peer.voiceChannelId != null && peer.voiceChannelId === selfPeer.voiceChannelId} />
        : null;

    if (liveInteractive) {
      const engageHover = () => openHover(peer.id);
      const rowSurface = selected ? 'bg-primary-container/10' : 'hover:bg-overlay/[0.04]';
      return (
        <li key={peer.id}>
          <div
            ref={(node) => registerAnchor(peer.id, node, anchorByPeer.current)}
            role="button"
            tabIndex={0}
            onMouseEnter={engageHover}
            onFocus={engageHover}
            onClick={() => (isSelf ? onWatch(peer.id) : engageHover())}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                if (isSelf) onWatch(peer.id);
                else engageHover();
              }
            }}
            onMouseLeave={scheduleClose}
            className={`${rowClass} cursor-pointer ${rowSurface}`}
          >
            <PersonAvatar peer={peer} showStatusDot={isLive} size="sm" />
            <span className="min-w-0 flex-1 truncate text-label font-medium text-on-surface">{label}</span>
            {isLive && <StatusPill kind={!isSelf && selected ? 'watching' : 'live'} />}
            {trailing}
          </div>
        </li>
      );
    }

    if (!isSelf) {
      const engageHover = () => openHover(peer.id);
      return (
        <li key={peer.id}>
          <div
            ref={(node) => registerAnchor(peer.id, node, anchorByPeer.current)}
            role="button"
            tabIndex={0}
            onMouseEnter={engageHover}
            onFocus={engageHover}
            onClick={engageHover}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                engageHover();
              }
            }}
            onMouseLeave={scheduleClose}
            className={`${rowClass} cursor-pointer hover:bg-overlay/[0.04]`}
          >
            <PersonAvatar peer={peer} size="sm" />
            <span className="min-w-0 flex-1 truncate text-label font-medium text-on-surface">{label}</span>
            {trailing}
          </div>
        </li>
      );
    }

    return (
      <li key={peer.id} className={rowClass}>
        <PersonAvatar peer={peer} size="sm" />
        <span className="min-w-0 flex-1 truncate text-label font-medium text-on-surface">{label}</span>
        {trailing}
      </li>
    );
  };

  const clearCloseTimer = useCallback(() => {
    if (closeTimer.current !== null) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimer.current = setTimeout(() => {
      setHoverPeerId(null);
      setAnchorRect(null);
    }, HOVER_CLOSE_MS);
  }, [clearCloseTimer]);

  const openHover = useCallback(
    (peerId: string) => {
      clearCloseTimer();
      const el = anchorByPeer.current.get(peerId);
      if (!el) return;
      setHoverPeerId(peerId);
      setAnchorRect(el.getBoundingClientRect());
    },
    [clearCloseTimer],
  );

  const updateAnchorRect = useCallback(() => {
    if (!hoverPeerId) return;
    const el = anchorByPeer.current.get(hoverPeerId);
    if (!el) return;
    setAnchorRect(el.getBoundingClientRect());
  }, [hoverPeerId]);

  useEffect(() => {
    if (!hoverPeerId) return;
    updateAnchorRect();
    const scrollEl = scrollRef.current;
    scrollEl?.addEventListener('scroll', updateAnchorRect, { passive: true });
    window.addEventListener('resize', updateAnchorRect);
    return () => {
      scrollEl?.removeEventListener('scroll', updateAnchorRect);
      window.removeEventListener('resize', updateAnchorRect);
    };
  }, [hoverPeerId, collapsed, updateAnchorRect]);

  useEffect(() => () => clearCloseTimer(), [clearCloseTimer]);

  const hoveredPeer = hoverPeerId ? participants.find((p) => p.id === hoverPeerId) : null;
  const hoveredIsSelf = hoveredPeer?.id === myPeerId && selfSharing;

  const hoverPreview = useMemo(() => {
    if (!hoverPeerId) return null;
    const snapshot = streamPreviews[hoverPeerId];
    return snapshot?.dataUrl ? snapshot : null;
  }, [hoverPeerId, streamPreviews]);

  const voicePercentFor = (peerId: string) => peerVoiceVolumes[peerId] ?? 100;

  const kickTargets = hoveredPeer && hoveredPeer.id !== myPeerId ? kickTargetsFor?.(hoveredPeer.id) ?? null : null;
  const kickFooter = hoveredPeer && kickTargets && onKick ? (
    <KickMenu
      key={hoveredPeer.id}
      nickname={hoveredPeer.nickname}
      targets={kickTargets}
      onKick={(scope, minutes) => {
        onKick(hoveredPeer.id, scope, minutes);
        setHoverPeerId(null);
        setAnchorRect(null);
      }}
    />
  ) : null;

  const hoverPopover =
    hoveredPeer && anchorRect ? (
      hoveredIsSelf ? (
        <SelfLiveHoverPopover
          peer={hoveredPeer}
          anchorRect={anchorRect}
          meta={metaLine(peerStreamMeta[hoveredPeer.id])}
          preview={hoverPreview}
          onSwitchCapture={onSwitchCapture}
          onStopSharing={onStopSharing}
          onPointerEnter={clearCloseTimer}
          onPointerLeave={scheduleClose}
        />
      ) : hoveredPeer.isSharing && viewerCanWatchStream(hoveredPeer, selfPeer.voiceChannelId) ? (
        <LiveHoverPopover
          peer={hoveredPeer}
          anchorRect={anchorRect}
          selected={isWatching(hoveredPeer.id)}
          meta={metaLine(peerStreamMeta[hoveredPeer.id])}
          preview={hoverPreview}
          onWatch={onWatch}
          onStopWatching={onStopWatching}
          canWatch={viewerCanWatchStream(hoveredPeer, selfPeer.voiceChannelId)}
          allowAdd={!stageOpen}
          voicePercent={voicePercentFor(hoveredPeer.id)}
          onVoiceVolumeChange={onPeerVoiceVolumeChange}
          onPointerEnter={clearCloseTimer}
          onPointerLeave={scheduleClose}
          footer={kickFooter}
        />
      ) : hoveredPeer.id !== myPeerId ? (
        <VoiceHoverPopover
          peer={hoveredPeer}
          anchorRect={anchorRect}
          voicePercent={voicePercentFor(hoveredPeer.id)}
          onVoiceVolumeChange={onPeerVoiceVolumeChange}
          onPointerEnter={clearCloseTimer}
          onPointerLeave={scheduleClose}
          footer={kickFooter}
        />
      ) : null
    ) : null;

  if (collapsed) {
    // Minimizada (opção C): seções com contador; o detalhe abre num painel por cima do palco.
    const titleOf = (channel: VoiceChannelInfo) => channelTitle?.(channel) ?? channel.name;
    const membersOf = (channelId: string) => participants.filter((peer) => peer.voiceChannelId === channelId);
    const voiceList = voiceChannels.filter((channel) => channel.kind === 'voice');
    const partyList = voiceChannels.filter((channel) => channel.kind === 'party');
    const inVoice = voiceList.reduce((total, channel) => total + membersOf(channel.id).length, 0);
    const livePeers = participants.filter((peer) => peerLiveForHover(peer));
    const personRow = (peer: PeerInfo, close: () => void) => {
      const live = peerLiveForHover(peer);
      const watching = watchingSet.has(peer.id);
      const self = peer.id === myPeerId;
      return (
        <button
          key={peer.id}
          type="button"
          disabled={!live || self || (live && !watching && stageOpen)}
          onClick={() => {
            if (watching) onStopWatching(peer.id);
            else if (!stageOpen) onWatch(peer.id);
            close();
          }}
          className="flex h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-label text-on-surface enabled:hover:bg-overlay/[0.06] disabled:cursor-default"
        >
          <PersonAvatar peer={peer} size="sm" showStatusDot={live} />
          <span className="min-w-0 flex-1 truncate">{peer.nickname}{self ? ' (você)' : ''}</span>
          {live && (
            <span className={`shrink-0 rounded px-2 text-micro font-bold ${watching ? 'bg-surface-container-highest text-on-surface' : 'bg-red-500 text-white'}`}>
              {watching ? 'ASSISTINDO' : 'AO VIVO'}
            </span>
          )}
        </button>
      );
    };
    const channelBlock = (channel: VoiceChannelInfo, close: () => void, icon: 'volume_up' | 'theaters') => {
      const members = membersOf(channel.id);
      const joined = selfPeer.voiceChannelId === channel.id;
      return (
        <div key={channel.id} className="mb-1">
          <button
            type="button"
            disabled={joined && icon !== 'theaters'}
            onClick={() => {
              if (!joined) onJoinVoiceChannel?.(channel.id);
              if (icon === 'theaters' && channel.partyId) onOpenEvent?.(channel.partyId);
              close();
            }}
            className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-label transition-colors duration-quick ${joined ? 'bg-overlay/[0.06] text-on-surface' : 'text-on-surface-variant hover:bg-overlay/[0.06] hover:text-on-surface'}`}
          >
            <Icon name={icon} size={16} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">{titleOf(channel)}</span>
            <span className="shrink-0 text-caption text-subtle">{joined ? 'Você está aqui' : members.length}</span>
          </button>
          {members.length > 0 && <div className="ml-4">{members.map((peer) => personRow(peer, close))}</div>}
        </div>
      );
    };
    return (
      <>
        <aside key="rail" className="w-full h-full flex flex-col items-center px-3 pt-3 border-r border-line bg-surface/95 backdrop-blur-xl min-h-0 animate-fade-in">
          <button
            type="button"
            onClick={() => onCollapsedChange(false)}
            className="shrink-0 h-9 w-full flex items-center justify-center text-on-surface-variant hover:text-primary border-b border-line-soft cursor-pointer"
            aria-label="Expandir sala"
          >
            <Icon name="panel_left_open" size={18} />
          </button>
          <nav aria-label="Sala" className="flex flex-col items-center gap-2 pt-3">
            <RailFlyout icon="volume_up" label="Canais de voz" badge={inVoice}>
              {(close) => (voiceList.length > 0
                ? voiceList.map((channel) => channelBlock(channel, close, 'volume_up'))
                : <p className="px-2 py-2 text-label text-on-surface-variant">Nenhum canal de voz aberto.</p>)}
            </RailFlyout>
            <RailFlyout icon="screen_share" label="Ao vivo" badge={livePeers.length} tone="live">
              {(close) => (livePeers.length > 0
                ? livePeers.map((peer) => personRow(peer, close))
                : <p className="px-2 py-2 text-label text-on-surface-variant">Ninguém transmitindo agora.</p>)}
            </RailFlyout>
            <RailFlyout icon="theaters" label="Eventos" badge={partyList.length + events.filter((event) => !partyList.some((channel) => channel.partyId === event.partyId)).length}>
              {(close) => {
                const loose = events.filter((event) => !partyList.some((channel) => channel.partyId === event.partyId));
                if (partyList.length === 0 && loose.length === 0) {
                  return <p className="px-2 py-2 text-label text-on-surface-variant">Nenhum evento aberto.</p>;
                }
                return (
                  <>
                    {partyList.map((channel) => channelBlock(channel, close, 'theaters'))}
                    {loose.map((event) => (
                      <button
                        key={event.partyId}
                        type="button"
                        onClick={() => {
                          onOpenEvent?.(event.partyId);
                          close();
                        }}
                        className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-label text-on-surface-variant hover:bg-overlay/[0.06] hover:text-on-surface"
                      >
                        <Icon name="theaters" size={16} className="shrink-0" />
                        <span className="min-w-0 flex-1 truncate">{event.title}</span>
                      </button>
                    ))}
                  </>
                );
              }}
            </RailFlyout>
          </nav>
        </aside>
        {hoverPopover}
      </>
    );
  }

  return (
    <>
      <aside key="list" className="w-60 min-w-60 h-full flex flex-col px-3 border-r border-line bg-surface/95 backdrop-blur-xl min-h-0 animate-fade-in">
        <SidebarHeader
          collapseLabel="Recolher"
          onCollapse={() => onCollapsedChange(true)}
          collapseGlyph="|<"
          roomCode={roomCode}
          hideRoomCode={hideRoomCode}
          onLeaveRoom={onLeaveRoom}
        />

        <div ref={scrollRef} className={`flex-1 min-h-0 overflow-y-auto overflow-x-visible ${dockTall ? 'pb-72' : 'pb-32'} flex flex-col gap-1`}>
          <div className="flex items-center gap-1 px-2 py-1">
            <span className="min-w-0 flex-1 truncate text-caption font-semibold uppercase tracking-wider text-on-surface-variant">
              Canais de voz
            </span>
            <HoverHint hint={aloneInOwnVoice ? 'Você já está sozinho neste canal' : 'Criar canal de voz'} placement="bottom" align="end">
              <button
                type="button"
                aria-label="Criar canal de voz"
                disabled={aloneInOwnVoice}
                onClick={() => {
                  if (aloneInOwnVoice) return;
                  const who = myNickname.trim() || 'Anônimo';
                  const name = `Canal do ${who}`.slice(0, 32);
                  const emptySame = voiceChannels.find((channel) => (
                    channel.kind === 'voice'
                    && channel.name === name
                    && participants.every((peer) => peer.voiceChannelId !== channel.id)
                  ));
                  if (emptySame) {
                    onJoinVoiceChannel?.(emptySame.id);
                    return;
                  }
                  onCreateVoiceChannel?.(name);
                }}
                className={`flex h-7 w-7 items-center justify-center rounded-md text-on-surface-variant hover:bg-overlay/[0.06] hover:text-on-surface disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-on-surface-variant`}
              >
                <Icon name="add" size={16} />
              </button>
            </HoverHint>
          </div>
          <div className="flex flex-col gap-0.5">
              {voiceChannels.filter((channel) => channel.kind === 'voice').map((channel) => {
                const members = participants.filter((peer) => peer.voiceChannelId === channel.id);
                const joined = selfPeer.voiceChannelId === channel.id;
                const renaming = renamingChannelId === channel.id;
                const commitRename = () => {
                  if (renameCancelRef.current) {
                    renameCancelRef.current = false;
                    setRenamingChannelId(null);
                    return;
                  }
                  const next = renameDraft.trim();
                  if (next && next !== channel.name) onRenameVoiceChannel?.(channel.id, next);
                  setRenamingChannelId(null);
                };
                return (
                  <div key={channel.id} className="flex flex-col">
                    <div
                      className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-label transition-colors duration-quick ease-out ${
                        joined ? 'bg-overlay/10 text-on-surface' : 'text-on-surface-variant hover:bg-overlay/[0.04]'
                      }`}
                    >
                      <Icon name={channel.kind === 'party' ? 'theaters' : 'volume_up'} size={15} className="shrink-0" />
                      {renaming ? (
                        <form
                          className="min-w-0 flex-1"
                          onSubmit={(event) => {
                            event.preventDefault();
                            commitRename();
                          }}
                        >
                          <input
                            autoFocus
                            value={renameDraft}
                            onChange={(event) => setRenameDraft(event.target.value)}
                            onBlur={commitRename}
                            onKeyDown={(event) => {
                              if (event.key !== 'Escape') return;
                              event.preventDefault();
                              renameCancelRef.current = true;
                              setRenamingChannelId(null);
                            }}
                            maxLength={32}
                            aria-label="Novo nome do canal"
                            className="w-full bg-transparent text-label text-on-surface outline-none"
                          />
                        </form>
                      ) : (
                        <button
                          type="button"
                          aria-pressed={joined}
                          onClick={() => {
                            if (!joined) onJoinVoiceChannel?.(channel.id);
                          }}
                          className="min-w-0 flex-1 truncate text-left"
                        >
                          {(channelTitle?.(channel) || youtubeDisplayTitle(channel.name))}
                        </button>
                      )}
                      {channel.ownerId === myPeerId && !renaming && (
                        <HoverHint hint="Alterar nome do canal" placement="bottom" align="end">
                          <button
                            type="button"
                            aria-label="Alterar nome do canal"
                            onClick={() => {
                              setRenamingChannelId(channel.id);
                              setRenameDraft(channelTitle?.(channel) || youtubeDisplayTitle(channel.name));
                            }}
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-on-surface-variant hover:bg-overlay/[0.06] hover:text-on-surface"
                          >
                            <Icon name="settings" size={14} />
                          </button>
                        </HoverHint>
                      )}
                    </div>
                    {members.length > 0 && (
                      <ul className="ml-4 flex flex-col">
                        {members.map((peer) => participantRow(peer))}
                      </ul>
                    )}
                  </div>
                );
              })}
              {voiceChannels.filter((channel) => channel.kind === 'away').map((channel) => {
                  const members = participants.filter((peer) => peer.voiceChannelId === channel.id);
                  if (members.length === 0) return null;
                  const joined = selfPeer.voiceChannelId === channel.id;
                  return (
                    <div key={channel.id} className="flex flex-col">
                      <div
                        className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-label ${
                          joined ? 'bg-overlay/10 text-on-surface' : 'text-on-surface-variant'
                        }`}
                      >
                        <Icon name="bedtime" size={15} className="shrink-0" />
                        <span className="min-w-0 flex-1 truncate text-left">{channel.name}</span>
                      </div>
                      <ul className="ml-4 flex flex-col">
                        {members.map((peer) => participantRow(peer, true))}
                      </ul>
                    </div>
                  );
                })}
          </div>

          <div className="mt-3 flex items-center gap-1 px-2 py-1">
            <span className="min-w-0 flex-1 truncate text-caption font-semibold uppercase tracking-wider text-on-surface-variant">
              Eventos
            </span>
            <HoverHint hint="Criar evento" placement="bottom" align="end">
              <button
                type="button"
                aria-label="Criar evento"
                onClick={() => onCreateEvent?.()}
                className="flex h-7 w-7 items-center justify-center rounded-md text-on-surface-variant hover:bg-overlay/[0.06] hover:text-on-surface"
              >
                <Icon name="add" size={16} />
              </button>
            </HoverHint>
          </div>
          <div className="flex flex-col gap-0.5">
            {voiceChannels.filter((channel) => channel.kind === 'party').map((channel) => {
              const members = participants.filter((peer) => peer.voiceChannelId === channel.id);
              const joined = selfPeer.voiceChannelId === channel.id;
              const title = channelTitle?.(channel) || youtubeDisplayTitle(channel.name);
              return (
                <div key={channel.id} className="flex flex-col">
                  <button
                    type="button"
                    aria-pressed={joined}
                    onClick={() => {
                      if (!joined) onJoinVoiceChannel?.(channel.id);
                      if (channel.partyId) onOpenEvent?.(channel.partyId);
                    }}
                    className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-label transition-colors duration-quick ease-out ${
                      joined ? 'bg-overlay/10 text-on-surface' : 'text-on-surface-variant hover:bg-overlay/[0.04]'
                    }`}
                  >
                    <Icon name="theaters" size={15} className="shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{title}</span>
                  </button>
                  {members.length > 0 && (
                    <ul className="ml-4 flex flex-col">
                      {members.map((peer) => participantRow(peer))}
                    </ul>
                  )}
                </div>
              );
            })}
            {events.filter((event) => !voiceChannels.some((channel) => channel.kind === 'party' && channel.partyId === event.partyId)).map((event) => (
              <button
                key={event.partyId}
                type="button"
                onClick={() => onOpenEvent?.(event.partyId)}
                className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-label text-on-surface-variant transition-colors duration-quick ease-out hover:bg-overlay/[0.04]"
              >
                <Icon name="theaters" size={15} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate">{event.title}</span>
              </button>
            ))}
          </div>
        </div>
      </aside>
      {hoverPopover}
    </>
  );
}
function RailDrawer({
  label,
  rect,
  onEnter,
  onLeave,
  children,
}: {
  label: string;
  rect: DOMRect;
  onEnter: () => void;
  onLeave: () => void;
  children: ReactNode;
}) {
  return createPortal(
    <m.div
      {...slideMotion('left')}
      role="dialog"
      aria-label={label}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      style={{ left: rect.right + 10, top: Math.max(8, Math.min(rect.top - 8, window.innerHeight - 380)) }}
      className="fixed z-[60] max-h-[70vh] w-64 overflow-y-auto rounded-2xl border border-line bg-surface/95 p-2 shadow-float backdrop-blur-xl"
    >
      <p className="px-2 pb-1 pt-1 text-caption font-semibold uppercase tracking-wider text-on-surface-variant">{label}</p>
      {children}
    </m.div>,
    document.body,
  );
}

/**
 * Ícone da barra minimizada com contador. Passar o mouse, focar ou clicar abre um painel ao lado,
 * por cima do palco (portal: o container da barra corta o que sai dele).
 */
function RailFlyout({ icon, label, badge, tone = 'neutral', children }: {
  icon: string;
  label: string;
  badge: number;
  tone?: 'neutral' | 'live';
  children: (close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef(0);
  const show = () => {
    window.clearTimeout(closeTimer.current);
    if (button.current) setRect(button.current.getBoundingClientRect());
    setOpen(true);
  };
  const hide = () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen(false), HOVER_CLOSE_MS);
  };
  const close = () => {
    window.clearTimeout(closeTimer.current);
    setOpen(false);
  };
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);
  useEffect(() => {
    if (!open) return undefined;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [open]);
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={badge > 0 ? `${label} (${badge})` : label}
        aria-expanded={open}
        aria-haspopup="dialog"
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        onClick={() => (open ? close() : show())}
        className={`relative grid h-10 w-10 place-items-center rounded-xl transition-colors duration-quick ${open ? 'bg-overlay/[0.08] text-on-surface' : 'text-on-surface-variant hover:bg-overlay/[0.06] hover:text-on-surface'}`}
      >
        <Icon name={icon} size={20} />
        {badge > 0 && (
          <span className={`absolute -right-1 -top-1 h-[18px] min-w-[18px] rounded-full px-1 text-center text-micro font-bold leading-[18px] ${tone === 'live' ? 'bg-red-500 text-white' : 'bg-surface-container-highest text-on-surface'}`}>
            {badge}
          </span>
        )}
      </button>
      <AnimatePresence>
        {open && rect && (
          <RailDrawer
            key={label}
            label={label}
            rect={rect}
            onEnter={show}
            onLeave={hide}
          >
            {children(close)}
          </RailDrawer>
        )}
      </AnimatePresence>
    </>
  );
}
