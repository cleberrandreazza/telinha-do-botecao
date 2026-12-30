import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, m } from 'motion/react';
import { slideMotion } from './motionSurfaces';
import type { PeerInfo, StreamPreviewSnapshot } from '../lib/types';
import AvatarFace from './AvatarFace';
import { viewerCanWatchStream } from '../lib/streamAudience';
import VolumeSlider from './ui/VolumeSlider';

import Icon from './ui/Icon';
import type { KickScope, KickTargets } from './KickMenu';
import RoomTopAction from './RoomTopAction';
import { DESKTOP_APP_DOWNLOAD_URL } from '../lib/desktopPrompt';
import type { DiscordSyncResult } from '../lib/discordFollow';
import type { DiscordGuild } from '../lib/discordGuild';
import { useStreamMetaLine, type SubscribeStats } from '../hooks/useStreamMetaLine';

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
  myPeerId: string;
  myAvatarUrl?: string;
  myIsSharing?: boolean;
  peers: PeerInfo[];
  watchingPeerIds: string[];
  /** Assinada só para a live que está sob o mouse. */
  subscribeStats?: SubscribeStats;
  streamPreviews?: Record<string, StreamPreviewSnapshot>;
  resolveHoverStreamPreview?: (peerId: string) => StreamPreviewSnapshot | null;
  onWatch: (peerId: string) => void;
  onStopWatching: (peerId: string) => void;
  onSwitchCapture?: () => void;
  onStopSharing?: () => void;
  roomCode?: string;
  /** Sala de um canal de voz do Discord: o topo sincroniza em vez de copiar o código. */
  discordMode?: boolean;
  /** Canal do Discord disponível numa sala temporária: aparece o botão de sincronizar acima do de copiar. */
  discordOffer?: boolean;
  discordGuild?: DiscordGuild | null;
  onSyncDiscord?: () => Promise<DiscordSyncResult>;
  peerVoiceVolumes?: Record<string, number>;
  onPeerVoiceVolumeChange?: (peerId: string, percent: number) => void;
  /** Sessões de watch party visíveis para esta pessoa. */
  events?: { partyId: string; title: string }[];
  /** Evento em que a pessoa está agora. */
  currentEventId?: string | null;
  /** Entra no evento e abre o player. */
  onOpenEvent?: (partyId: string) => void;
  /** rail: coluna fina à esquerda (desktop, a partir de lg). bar: faixa no topo (celular e janela estreita). expanded: coluna aberta de 60 (preferência de Aparência). */
  layout?: 'rail' | 'bar' | 'expanded';
  /** Só na faixa: botão "Baixar app" no fim. Quem chama decide se o aparelho pode rodar o .exe. */
  showDownloadButton?: boolean;
  /** Prévia da transmissão aberta no dock: reserva mais espaço no rodapé da coluna expandida. */
  dockTall?: boolean;
}

/** Painel da faixa: 16 rem, mas nunca mais largo que a tela menos 8 px de cada lado. */
const BAR_DRAWER_MAX_WIDTH = 256;
/** Entrada do painel da faixa: desce de cima, sem depender de `slideMotion` (que só anda na horizontal). */
const BAR_DRAWER_MOTION = {
  initial: { opacity: 0, y: -6 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -6 },
  transition: { duration: 0.16, ease: 'easeOut' as const },
};

/** Posição do painel abaixo do botão, presa à tela com 8 px de margem. */
function barDrawerStyle(rect: DOMRect): { left: number; top: number; width: number; maxHeight: number } {
  const viewportW = window.innerWidth;
  const viewportH = window.innerHeight;
  const width = Math.min(BAR_DRAWER_MAX_WIDTH, viewportW - 16);
  const left = Math.max(8, Math.min(rect.left, viewportW - 8 - width));
  const top = Math.max(8, rect.bottom + 8);
  return { left, top, width, maxHeight: Math.max(80, viewportH - top - 8) };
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


function PeerVoiceStatus({ peer }: { peer: PeerInfo }) {
  const micMuted = peer.micMuted !== false;
  const deafened = peer.deafened === true;
  if (!micMuted && !deafened) return null;
  return (
    <span className="flex shrink-0 items-center gap-1">
      {micMuted && (
        <span
          role="img"
          aria-label="Microfone mutado"
          title="Microfone mutado"
          className="inline-flex text-red-400"
        >
          <Icon name="mic_off" size={14} strokeWidth={2.25} />
        </span>
      )}
      {deafened && (
        <span
          role="img"
          aria-label="Áudio da sala desligado"
          title="Áudio da sala desligado"
          className="inline-flex text-red-400"
        >
          <Icon name="headset_off" size={14} strokeWidth={2.25} />
        </span>
      )}
    </span>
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
  myPeerId,
  myAvatarUrl,
  myIsSharing = false,
  peers,
  watchingPeerIds,
  subscribeStats,
  streamPreviews = {},
  onWatch,
  onStopWatching,
  onSwitchCapture,
  onStopSharing,
  roomCode = '',
  discordMode = false,
  discordOffer = false,
  discordGuild = null,
  onSyncDiscord,
  peerVoiceVolumes = {},
  onPeerVoiceVolumeChange,
  events = [],
  currentEventId = null,
  onOpenEvent,
  kickTargetsFor,
  onKick,
  layout = 'rail',
  showDownloadButton = false,
  dockTall = false,
}: RoomParticipantsSidebarProps) {
  const bar = layout === 'bar';
  const expanded = layout === 'expanded';
  const watchingSet = useMemo(() => new Set(watchingPeerIds), [watchingPeerIds]);
  const isWatching = useCallback((peerId: string) => watchingSet.has(peerId), [watchingSet]);
  const [hoverPeerId, setHoverPeerId] = useState<string | null>(null);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  const anchorByPeer = useRef<Map<string, HTMLElement>>(new Map());
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const selfPeer = useMemo(() => {
    const found = peers.find((p) => p.id === myPeerId);
    if (found) {
      return { ...found, isSharing: found.isSharing || myIsSharing };
    }
    return {
      id: myPeerId,
      nickname: 'Você',
      isSharing: myIsSharing,
      avatarUrl: myAvatarUrl,
    } satisfies PeerInfo;
  }, [peers, myPeerId, myAvatarUrl, myIsSharing]);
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
      if (peer.isSharing !== true) return false;
      return viewerCanWatchStream(peer, null);
    },
    [myPeerId, selfSharing],
  );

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
    // Captura: a lista rola dentro do painel, e o scroll não borbulha.
    window.addEventListener('scroll', updateAnchorRect, { capture: true, passive: true });
    window.addEventListener('resize', updateAnchorRect);
    return () => {
      window.removeEventListener('scroll', updateAnchorRect, { capture: true });
      window.removeEventListener('resize', updateAnchorRect);
    };
  }, [hoverPeerId, updateAnchorRect]);

  useEffect(() => () => clearCloseTimer(), [clearCloseTimer]);

  const hoveredPeer = hoverPeerId ? participants.find((p) => p.id === hoverPeerId) : null;
  const hoveredIsSelf = hoveredPeer?.id === myPeerId && selfSharing;
  const hoverMeta = useStreamMetaLine(hoverPeerId && isWatching(hoverPeerId) ? hoverPeerId : null, subscribeStats);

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
          meta={hoverMeta}
          preview={hoverPreview}
          onSwitchCapture={onSwitchCapture}
          onStopSharing={onStopSharing}
          onPointerEnter={clearCloseTimer}
          onPointerLeave={scheduleClose}
        />
      ) : hoveredPeer.isSharing && viewerCanWatchStream(hoveredPeer, null) ? (
        <LiveHoverPopover
          peer={hoveredPeer}
          anchorRect={anchorRect}
          selected={isWatching(hoveredPeer.id)}
          meta={hoverMeta}
          preview={hoverPreview}
          onWatch={onWatch}
          onStopWatching={onStopWatching}
          canWatch={viewerCanWatchStream(hoveredPeer, null)}
          voicePercent={voicePercentFor(hoveredPeer.id)}
          onVoiceVolumeChange={onPeerVoiceVolumeChange}
          onPointerEnter={clearCloseTimer}
          onPointerLeave={scheduleClose}
        />
      ) : null
    ) : null;

  const onStage = watchingPeerIds.length > 0;
  const personRow = (peer: PeerInfo, close: () => void) => {
    const live = peerLiveForHover(peer);
    const self = peer.id === myPeerId;
    const watching = !self && live && isWatching(peer.id);
    const content = (
      <>
        <PersonAvatar peer={peer} size="sm" showStatusDot={live} />
        <span className="min-w-0 flex-1 truncate">{peer.nickname}{self ? ' (você)' : ''}</span>
        <PeerVoiceStatus peer={peer} />
      </>
    );
    if (!live) {
      return <div key={peer.id} className="flex h-9 items-center gap-2 rounded-lg px-2 text-label text-on-surface">{content}</div>;
    }
    const action = self
      ? 'Ver minha transmissão'
      : watching
        ? `Voltar à live de ${peer.nickname}`
        : onStage
          ? `Adicionar a live de ${peer.nickname} ao palco`
          : `Assistir à live de ${peer.nickname}`;
    return (
      <div
        key={peer.id}
        ref={(node) => registerAnchor(peer.id, node, anchorByPeer.current)}
        // Na faixa (toque) o cartão de hover não abre: a própria linha já assiste.
        onMouseEnter={bar ? undefined : () => openHover(peer.id)}
        onMouseLeave={bar ? undefined : scheduleClose}
        className={`flex ${bar ? 'h-10' : 'h-9'} items-center rounded-lg text-label text-on-surface ${watching ? 'bg-primary-container/10' : 'hover:bg-overlay/[0.06]'}`}
      >
        {/* No trilho o painel continua aberto, para montar o palco com várias pessoas. Na faixa ele cobriria a live: fecha. */}
        <button
          type="button"
          aria-label={action}
          onClick={() => { onWatch(peer.id); if (bar) close(); }}
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 text-left"
        >
          {content}
          <span className={`flex shrink-0 items-center gap-1 rounded px-2 text-micro font-bold ${watching ? 'bg-surface-container-highest text-on-surface' : 'bg-red-500 text-white'}`}>
            {!self && !watching && onStage && <Icon name="add" size={10} strokeWidth={3} />}
            {watching ? 'ASSISTINDO' : 'AO VIVO'}
          </span>
        </button>
        {watching && (
          <button
            type="button"
            aria-label={`Deixar de assistir ${peer.nickname}`}
            title="Deixar de assistir"
            onClick={() => onStopWatching(peer.id)}
            className={`mr-1 grid shrink-0 cursor-pointer place-items-center rounded-md text-on-surface-variant hover:bg-overlay/[0.08] hover:text-on-surface ${bar ? 'h-10 w-10' : 'h-7 w-7'}`}
          >
            <Icon name="close" size={14} />
          </button>
        )}
      </div>
    );
  };

  const eventRow = (event: { partyId: string; title: string }, close: () => void) => {
    const here = event.partyId === currentEventId;
    return (
      <button
        key={event.partyId}
        type="button"
        aria-current={here ? 'true' : undefined}
        onClick={() => {
          onOpenEvent?.(event.partyId);
          close();
        }}
        className={`flex h-9 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-label text-on-surface ${here ? 'bg-primary-container/10' : 'hover:bg-overlay/[0.06]'}`}
      >
        <Icon name="theaters" size={16} className="shrink-0 text-on-surface-variant" />
        <span className="min-w-0 flex-1 truncate">{event.title}</span>
        {here && <span className="shrink-0 text-micro font-bold text-primary">Você está aqui</span>}
      </button>
    );
  };

  const flyouts = (
    <>
        <RailFlyout
          bar={bar}
          icon="group"
          label="Pessoas na sala"
          badge={participants.length}
          onClosed={() => {
            clearCloseTimer();
            setHoverPeerId(null);
            setAnchorRect(null);
          }}
        >
          {(close) => (
            <>
              {participants.map((peer) => personRow(peer, close))}
              {/* Filho do painel: o mouse em cima do cartão não fecha o painel. */}
              {hoverPopover}
            </>
          )}
        </RailFlyout>
        <RailFlyout bar={bar} icon="theaters" label="Eventos" badge={events.length}>
          {(close) => (events.length === 0
            ? <p className="px-2 py-2 text-label text-on-surface-variant">Nenhum evento aberto.</p>
            : events.map((event) => eventRow(event, close)))}
        </RailFlyout>
    </>
  );

  if (expanded) {
    return (
      <aside className="w-full h-full flex flex-col px-3 pt-3 border-r border-line bg-surface/95 backdrop-blur-xl min-h-0 animate-fade-in">
        <div className="shrink-0 pb-2 border-b border-line-soft">
          <RoomTopAction layout="bar" roomCode={roomCode} discordMode={discordMode} discordOffer={discordOffer} discordGuild={discordGuild} onSyncDiscord={onSyncDiscord} />
        </div>
        <div className={`flex-1 min-h-0 overflow-y-auto flex flex-col gap-1 pt-3 ${dockTall ? 'pb-72' : 'pb-40'}`}>
          <span className="px-2 py-1 text-caption font-semibold uppercase tracking-wider text-on-surface-variant">Pessoas na sala</span>
          <ul className="flex flex-col gap-0.5">{participants.map((peer) => personRow(peer, () => {}))}</ul>
          <span className="mt-3 px-2 py-1 text-caption font-semibold uppercase tracking-wider text-on-surface-variant">Eventos</span>
          {events.length === 0
            ? <p className="px-2 py-2 text-label text-on-surface-variant">Nenhum evento aberto.</p>
            : <ul className="flex flex-col gap-0.5">{events.map((event) => eventRow(event, () => {}))}</ul>}
        </div>
        {hoverPopover}
      </aside>
    );
  }

  if (bar) {
    return (
      <aside className="flex h-12 w-full shrink-0 items-center gap-1 border-b border-line bg-surface/95 px-2 backdrop-blur-xl animate-fade-in">
        <RoomTopAction layout="bar" roomCode={roomCode} discordMode={discordMode} discordOffer={discordOffer} discordGuild={discordGuild} onSyncDiscord={onSyncDiscord} />
        <nav aria-label="Sala" className="flex items-center gap-1">
          {flyouts}
        </nav>
        {showDownloadButton && (
          <a
            href={DESKTOP_APP_DOWNLOAD_URL}
            className="ml-auto inline-flex h-10 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-primary-container/35 px-2.5 text-caption font-semibold text-primary hover:border-primary/70 hover:bg-primary-container/[0.06]"
          >
            <Icon name="download" size={14} />
            Baixar app
          </a>
        )}
      </aside>
    );
  }

  return (
    <aside className="w-full h-full flex flex-col items-center px-3 pt-3 border-r border-line bg-surface/95 backdrop-blur-xl min-h-0 animate-fade-in">
      <div className="shrink-0 pb-2 border-b border-line-soft">
        <RoomTopAction roomCode={roomCode} discordMode={discordMode} discordOffer={discordOffer} discordGuild={discordGuild} onSyncDiscord={onSyncDiscord} />
      </div>
      <nav aria-label="Sala" className="flex flex-col items-center gap-2 pt-3">
        {flyouts}
      </nav>
    </aside>
  );
}

function RailDrawer({
  label,
  rect,
  bar = false,
  onEnter,
  onLeave,
  onFocus,
  onBlur,
  panelRef,
  children,
}: {
  label: string;
  rect: DOMRect;
  bar?: boolean;
  onEnter?: () => void;
  onLeave?: () => void;
  onFocus?: () => void;
  onBlur?: (event: React.FocusEvent<HTMLElement>) => void;
  panelRef: RefObject<HTMLDivElement>;
  children: ReactNode;
}) {
  // Na faixa o painel desce do botão e fica preso à tela; no trilho ele sai pela lateral.
  const placement = bar
    ? barDrawerStyle(rect)
    : { left: rect.right + 10, top: Math.max(8, Math.min(rect.top - 8, window.innerHeight - 380)) };
  return createPortal(
    <m.div
      {...(bar ? BAR_DRAWER_MOTION : slideMotion('left'))}
      ref={panelRef}
      // Marca o painel: toque dentro dele não conta como toque fora na faixa.
      data-rail-panel=""
      onFocus={onFocus}
      onBlur={onBlur}
      role="dialog"
      aria-label={label}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      style={bar ? placement : { left: placement.left, top: placement.top }}
      className={bar
        ? 'fixed z-[60] overflow-y-auto rounded-2xl border border-line bg-surface/95 p-2 shadow-float backdrop-blur-xl'
        : 'fixed z-[60] max-h-[70vh] w-64 overflow-y-auto rounded-2xl border border-line bg-surface/95 p-2 shadow-float backdrop-blur-xl'}
    >
      <p className="px-2 pb-1 pt-1 text-caption font-semibold uppercase tracking-wider text-on-surface-variant">{label}</p>
      {children}
    </m.div>,
    document.body,
  );
}

/**
 * Ícone da barra minimizada com contador. No trilho, passar o mouse, focar ou clicar abre um painel ao lado.
 * Na faixa (`bar`), só toque e teclado: tocar no botão abre, tocar de novo ou fora fecha.
 * O painel fica num portal (o container da barra corta o que sai dele).
 */
function RailFlyout({ icon, label, badge, onClosed, bar = false, children }: {
  icon: string;
  label: string;
  badge: number;
  onClosed?: () => void;
  bar?: boolean;
  children: (close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef(0);
  const panel = useRef<HTMLDivElement>(null);
  /** Mouse sobre o painel: um botão que perde o foco (ou some) ali dentro não o fecha. */
  const inside = useRef(false);
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;
  useEffect(() => {
    if (open) return;
    inside.current = false;
    onClosedRef.current?.();
  }, [open]);
  const blur = (event?: React.FocusEvent<HTMLElement>) => {
    if (bar) {
      // Foco indo para dentro do botão ou do painel não fecha.
      const next = event?.relatedTarget as Node | null | undefined;
      if (next && (button.current?.contains(next) || panel.current?.contains(next))) return;
      hide();
      return;
    }
    if (!inside.current) hide();
  };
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
      if (event.key !== 'Escape') return;
      if (panel.current?.contains(document.activeElement)) button.current?.focus({ preventScroll: true });
      close();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [open]);
  // Faixa: toque fora do botão e do painel fecha. O painel de cada ícone fica marcado com data-rail-panel.
  useEffect(() => {
    if (!open || !bar) return undefined;
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && (button.current?.contains(target) || panel.current?.contains(target))) return;
      if (target instanceof Element && target.closest('[data-rail-panel]')) return;
      close();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open, bar]);
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={badge > 0 ? `${label} (${badge})` : label}
        aria-expanded={open}
        aria-haspopup="dialog"
        onMouseEnter={bar ? undefined : show}
        onMouseLeave={bar ? undefined : hide}
        onFocus={bar ? undefined : show}
        onBlur={blur}
        onClick={(event) => {
          // Na faixa, o botão alterna: tocar de novo fecha.
          if (bar && open) {
            close();
            return;
          }
          show();
          // Enter ou Espaço (detail 0): o foco entra no painel, que fica fora da ordem do Tab.
          if (event.detail === 0) requestAnimationFrame(() => panel.current?.querySelector('button')?.focus({ preventScroll: true }));
        }}
        className={`relative grid h-10 w-10 place-items-center rounded-xl transition-colors duration-quick ${open ? 'bg-overlay/[0.08] text-on-surface' : 'text-on-surface-variant hover:bg-overlay/[0.06] hover:text-on-surface'}`}
      >
        <Icon name={icon} size={20} />
        {badge > 0 && (
          <span className={`absolute -right-1 -top-1 h-[18px] min-w-[18px] rounded-full px-1 text-center text-micro font-bold leading-[18px] bg-surface-container-highest text-on-surface`}>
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
            bar={bar}
            panelRef={panel}
            onEnter={bar ? undefined : () => {
              inside.current = true;
              show();
            }}
            onLeave={bar ? undefined : () => {
              inside.current = false;
              hide();
            }}
            onFocus={bar ? undefined : show}
            onBlur={blur}
          >
            {children(close)}
          </RailDrawer>
        )}
      </AnimatePresence>
    </>
  );
}
