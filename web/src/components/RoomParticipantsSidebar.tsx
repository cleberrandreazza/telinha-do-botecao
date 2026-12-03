import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PeerInfo, StreamPreviewSnapshot } from '../lib/types';
import AvatarFace from './AvatarFace';
import RoomCodeCopyButton from './RoomCodeCopyButton';
import { voicePercentToGain } from '../lib/voiceSettings';
import { volumeSliderTrackStyle } from '../lib/streamVolumeGraph';

import Icon from './ui/Icon';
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

function clampHoverPopoverTop(anchorRect: DOMRect, estimatedHeight: number): number {
  const centerY = anchorRect.top + anchorRect.height / 2;
  const half = estimatedHeight / 2;
  const minCenter = POPOVER_MIN_TOP + half;
  const maxCenter =
    typeof window !== 'undefined'
      ? window.innerHeight - POPOVER_VIEWPORT_EDGE - half
      : centerY;
  return Math.min(Math.max(centerY, minCenter), maxCenter);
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
}: {
  peer: PeerInfo;
  showStatusDot?: boolean;
}) {
  const speaking = peer.speaking === true;
  return (
    <div className="relative shrink-0">
      <AvatarFace
        nickname={peer.nickname}
        avatarUrl={peer.avatarUrl}
        className={`w-8 h-8 rounded-full ${speaking ? 'ring-2 ring-primary' : ''}`}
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

function CommsIcons({ peer }: { peer: PeerInfo }) {
  const muted = peer.micMuted !== false;
  return (
    <span className="flex shrink-0 items-center justify-end gap-1 text-on-surface-variant">
      {peer.camOn && <Icon name="videocam" size={14} />}
      {muted && <Icon name="mic_off" size={14} className="text-on-surface" title="Microfone mutado" />}
      {peer.deafened === true && <Icon name="headset_off" size={14} className="text-on-surface" title="Não está ouvindo" />}
    </span>
  );
}

/** Selo de status da linha: mesmo formato para AO VIVO e Assistindo. */
function StatusPill({ kind }: { kind: 'live' | 'watching' }) {
  return (
    <span
      className={`inline-flex h-5 shrink-0 items-center rounded-full px-2 text-micro font-bold uppercase tracking-wider ${
 kind === 'live' ? 'bg-live text-on-primary' : 'bg-primary-container text-on-primary'
 }`}
    >
      {kind === 'live' ? 'Ao vivo' : 'Assistindo'}
    </span>
  );
}

const ROW_BASE =
  'w-full flex items-center gap-2 h-10 px-2 rounded-lg transition-colors duration-quick ease-out';

function metaLine(meta?: PeerStreamMeta): string | null {
  const parts: string[] = [];
  if (meta?.resolution) parts.push(meta.resolution);
  if (meta?.fps != null && Number.isFinite(meta.fps)) parts.push(`${Math.round(meta.fps)} fps`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

function SidebarHeader({
  title,
  onCollapse,
  collapseGlyph,
  collapseLabel,
}: {
  title: string;
  onCollapse: () => void;
  collapseGlyph: string;
  collapseLabel: string;
}) {
  return (
    <div className="shrink-0 h-panel-head flex items-center justify-between gap-2 border-b border-line-soft">
      <span className="text-caption uppercase tracking-wider text-on-surface-variant font-semibold truncate">
        {title}
      </span>
      <IconButton
        icon={collapseGlyph === '|<' ? 'dock_to_left' : 'dock_to_right'}
        label={collapseLabel}
        onClick={onCollapse}
        size="sm"
      />
    </div>
  );
}

function PopoverSideArrow() {
  return (
    <>
      <span
        className="absolute top-1/2 -left-[7px] -translate-y-1/2 block w-0 h-0 border-y-[7px] border-y-transparent border-r-[7px] border-r-line pointer-events-none"
        aria-hidden
      />
      <span
        className="absolute top-1/2 -left-[6px] -translate-y-1/2 block w-0 h-0 border-y-[6px] border-y-transparent border-r-[6px] border-r-surface-container-low pointer-events-none"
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
  const gain = voicePercentToGain(value);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex justify-between items-center gap-2">
        <span className="text-micro font-bold uppercase tracking-wider text-outline">Volume da Voz</span>
        <span className="text-micro font-label-mono text-on-surface-variant">{value}%</span>
      </div>
      <input
        type="range"
        min={0}
        max={200}
        value={value}
        onChange={(e) => onChange(peerId, Number(e.target.value))}
        className="w-full h-1.5 rounded-full appearance-none cursor-pointer"
        style={{ background: volumeSliderTrackStyle(gain, 2) }}
      />
    </div>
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
  voicePercent: number;
  onVoiceVolumeChange?: (peerId: string, percent: number) => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}

function LiveHoverPopover({
  peer,
  anchorRect,
  selected,
  meta,
  preview,
  onWatch,
  onStopWatching,
  voicePercent,
  onVoiceVolumeChange,
  onPointerEnter,
  onPointerLeave,
}: LiveHoverPopoverProps) {
  const top = clampHoverPopoverTop(anchorRect, 300);
  const left = anchorRect.right + POPOVER_GAP;
  const maxLeft = typeof window !== 'undefined' ? window.innerWidth - POPOVER_WIDTH - 8 : left;
  const safeLeft = Math.min(left, maxLeft);

  return createPortal(
    <div
      role="tooltip"
      className="fixed z-[200]"
      style={{
        width: POPOVER_WIDTH,
        top,
        left: safeLeft,
        transform: 'translateY(-50%)',
      }}
      onMouseEnter={onPointerEnter}
      onMouseLeave={onPointerLeave}
    >
      <div className="relative rounded-xl border border-line bg-surface-container-low backdrop-blur-xl shadow-modal p-3 flex flex-col gap-3">
        <PopoverSideArrow />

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
        ) : (
          <button
            type="button"
            onClick={() => onWatch(peer.id)}
            className="w-full py-2 rounded-lg bg-primary-container hover:bg-primary-container-hover text-on-primary text-label font-semibold cursor-pointer transition-colors"
          >
            Assistir live
          </button>
        )}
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
}

function VoiceHoverPopover({
  peer,
  anchorRect,
  voicePercent,
  onVoiceVolumeChange,
  onPointerEnter,
  onPointerLeave,
}: VoiceHoverPopoverProps) {
  const top = clampHoverPopoverTop(anchorRect, 130);
  const left = anchorRect.right + POPOVER_GAP;
  const maxLeft = typeof window !== 'undefined' ? window.innerWidth - POPOVER_WIDTH - 8 : left;
  const safeLeft = Math.min(left, maxLeft);

  return createPortal(
    <div
      role="tooltip"
      className="fixed z-[200]"
      style={{
        width: POPOVER_WIDTH,
        top,
        left: safeLeft,
        transform: 'translateY(-50%)',
      }}
      onMouseEnter={onPointerEnter}
      onMouseLeave={onPointerLeave}
    >
      <div className="relative rounded-xl border border-line bg-surface-container-low backdrop-blur-xl shadow-modal p-3 flex flex-col gap-3">
        <PopoverSideArrow />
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
}: RoomParticipantsSidebarProps) {
  const watchingSet = useMemo(() => new Set(watchingPeerIds), [watchingPeerIds]);
  const isWatching = useCallback((peerId: string) => watchingSet.has(peerId), [watchingSet]);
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

  const peerLiveForHover = useCallback(
    (peer: PeerInfo) => {
      if (peer.id === myPeerId) return selfSharing;
      return peer.isSharing === true;
    },
    [myPeerId, selfSharing],
  );

  const participantRow = (peer: PeerInfo) => {
    const isSelf = peer.id === myPeerId;
    const isLive = peer.isSharing === true;
    const watching = !isSelf && isWatching(peer.id);
    const selected = !isSelf && isLive && watching;
    const liveInteractive = peerLiveForHover(peer);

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
            onClick={engageHover}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                engageHover();
              }
            }}
            onMouseLeave={scheduleClose}
            className={`${ROW_BASE} cursor-pointer ${rowSurface}`}
          >
            <PersonAvatar peer={peer} showStatusDot={isLive} />
            <span className="min-w-0 flex-1 truncate text-body font-medium text-on-surface">{peer.nickname}</span>
            {isLive && <StatusPill kind={!isSelf && selected ? 'watching' : 'live'} />}
            <CommsIcons peer={peer} />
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
            className={`${ROW_BASE} cursor-pointer hover:bg-overlay/[0.04]`}
          >
            <PersonAvatar peer={peer} />
            <span className="min-w-0 flex-1 truncate text-body font-medium text-on-surface">{peer.nickname}</span>
            <CommsIcons peer={peer} />
          </div>
        </li>
      );
    }

    return (
      <li key={peer.id} className={ROW_BASE}>
        <PersonAvatar peer={peer} />
        <span className="min-w-0 flex-1 truncate text-body font-medium text-on-surface">{peer.nickname}</span>
        <CommsIcons peer={peer} />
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
      ) : hoveredPeer.isSharing ? (
        <LiveHoverPopover
          peer={hoveredPeer}
          anchorRect={anchorRect}
          selected={isWatching(hoveredPeer.id)}
          meta={metaLine(peerStreamMeta[hoveredPeer.id])}
          preview={hoverPreview}
          onWatch={onWatch}
          onStopWatching={onStopWatching}
          voicePercent={voicePercentFor(hoveredPeer.id)}
          onVoiceVolumeChange={onPeerVoiceVolumeChange}
          onPointerEnter={clearCloseTimer}
          onPointerLeave={scheduleClose}
        />
      ) : hoveredPeer.id !== myPeerId ? (
        <VoiceHoverPopover
          peer={hoveredPeer}
          anchorRect={anchorRect}
          voicePercent={voicePercentFor(hoveredPeer.id)}
          onVoiceVolumeChange={onPeerVoiceVolumeChange}
          onPointerEnter={clearCloseTimer}
          onPointerLeave={scheduleClose}
        />
      ) : null
    ) : null;

  if (collapsed) {
    return (
      <>
        <aside key="rail" className="w-full h-full flex flex-col px-3 pt-3 border-r border-line bg-surface/95 backdrop-blur-xl min-h-0 animate-fade-in">
          <button
            type="button"
            onClick={() => onCollapsedChange(false)}
            className="shrink-0 h-9 flex items-center justify-center text-on-surface-variant hover:text-primary border-b border-line-soft cursor-pointer -mx-3 px-3"
            aria-label="Expandir lista NA SALA"
          >
            <Icon name="panel_left_open" size={18} />
          </button>
          {!hideRoomCode && roomCode && (
            <div className="shrink-0 flex justify-center py-2 border-b border-line-soft -mx-3 px-3">
              <RoomCodeCopyButton roomCode={roomCode} compact showHint={false} />
            </div>
          )}
          <div
            ref={scrollRef}
            className={`flex-1 min-h-0 overflow-y-auto pt-3 ${dockTall ? 'pb-72' : 'pb-36'} flex flex-col items-center gap-3`}
          >
            {participants.map((peer) => {
              const isSelf = peer.id === myPeerId;
              const isLive = peer.isSharing === true;
              const liveInteractive = peerLiveForHover(peer);
              if (liveInteractive) {
                const engageHover = () => openHover(peer.id);
                return (
                  <div
                    key={peer.id}
                    ref={(node) => registerAnchor(peer.id, node, anchorByPeer.current)}
                    onMouseEnter={engageHover}
                    onFocus={engageHover}
                    onClick={engageHover}
                    onMouseLeave={scheduleClose}
                    className="rounded-full cursor-pointer"
                    aria-label={peer.nickname}
                  >
                    <PersonAvatar peer={peer} showStatusDot={isLive} />
                  </div>
                );
              }
              return (
                <div key={peer.id} className="rounded-full" aria-label={peer.nickname}>
                  <PersonAvatar peer={peer} />
                </div>
              );
            })}
          </div>
        </aside>
        {hoverPopover}
      </>
    );
  }

  return (
    <>
      <aside key="list" className="w-60 min-w-60 h-full flex flex-col px-3 border-r border-line bg-surface/95 backdrop-blur-xl min-h-0 animate-fade-in">
        <SidebarHeader title="NA SALA" collapseLabel="Recolher" onCollapse={() => onCollapsedChange(true)} collapseGlyph="|<" />

        {!hideRoomCode && roomCode && (
          <div className="shrink-0 py-3 border-b border-line-soft">
            <RoomCodeCopyButton roomCode={roomCode} />
          </div>
        )}

        <div ref={scrollRef} className={`flex-1 min-h-0 overflow-y-auto overflow-x-visible pt-2 ${dockTall ? 'pb-72' : 'pb-32'} flex flex-col gap-2`}>
          <ul className="flex flex-col gap-1">
            {participants.map((peer) => participantRow(peer))}
          </ul>
        </div>
      </aside>
      {hoverPopover}
    </>
  );
}