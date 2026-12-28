import { useEffect, useMemo, useRef, useState, type PointerEvent, type KeyboardEvent, type ReactNode } from 'react';
import { stageLayout, stageTileFit, type StageArrangement } from '../lib/stageLayout';
import {
  STAGE_CONTROL_SELECTOR,
  effectiveStageFocus,
  stageDragAccepted,
  stageGestureMoved,
  stageKeyboardMove,
  type StagePoint,
} from '../lib/stageInteraction';
import { liveGridColumns } from '../lib/liveMini';
import type { AutoVideoFit } from '../lib/videoFit';

/** Proporção antes de o vídeo dizer a sua. */
const FALLBACK_ASPECT = 16 / 9;
/** Célula baixa (miniatura do destaque): o ícone do chat fica na altura do X, que então se afasta da borda. */
const SHORT_TILE_PX = 240;
const MINI_GRID_COLS = { 1: 'grid-cols-1', 2: 'grid-cols-2', 3: 'grid-cols-3', 4: 'grid-cols-4' } as const;
const PIP_GRID_ROWS = { 1: 'grid-rows-1', 2: 'grid-rows-2', 3: 'grid-rows-3', 4: 'grid-rows-4' } as const;

/** Grade do mini player (CSS). A ordem escolhida entra pela propriedade `order`. */
function miniGridClass(count: number, fill: boolean): string {
  const columns = liveGridColumns(count);
  if (!fill) return `grid ${MINI_GRID_COLS[columns]} gap-px w-full`;
  const rows = Math.min(4, Math.max(1, Math.ceil(count / columns))) as 1 | 2 | 3 | 4;
  return `grid h-full min-h-0 w-full ${MINI_GRID_COLS[columns]} ${PIP_GRID_ROWS[rows]} gap-px`;
}

export interface LiveSlotFit {
  /** Enquadramento automático da célula (só no palco; no mini a live fica em Ajustar). */
  autoFit?: AutoVideoFit;
  onAspect: (aspect: number) => void;
}

interface LiveStageGridProps {
  /** Ordem do palco (a da pessoa). */
  peerIds: string[];
  /** Mini player: grade CSS; palco: posições absolutas com rolagem quando passa da altura. */
  mini: boolean;
  fill: boolean;
  /** Live destacada. Pode vir sem validar: a grade só usa se ainda estiver no palco. */
  focusId: string | null;
  /** Ordenação escolhida pela pessoa ("Caber na tela" ou "Linha"); vale só fora do destaque/mini. */
  arrangement: StageArrangement;
  aspects: Record<string, number>;
  onAspect: (peerId: string, aspect: number) => void;
  onSwap: (a: string, b: string) => void;
  onMove: (peerId: string, direction: -1 | 1) => void;
  renderLive: (peerId: string, fit: LiveSlotFit) => ReactNode;
}

interface Gesture {
  id: string;
  el: HTMLElement;
  pointerId: number;
  start: StagePoint;
  canDrag: boolean;
  moved: boolean;
  dragging: boolean;
}

function slotIdAt(x: number, y: number): string | null {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  return el?.closest<HTMLElement>('[data-live-slot]')?.dataset.liveSlot ?? null;
}

/**
 * Grade das lives. Cada live tem um nó só: os vídeos não remontam nem mudam de lugar no DOM, que
 * fica sempre na ordem dos ids. A posição e a ordem visual vão por estilo.
 */
export default function LiveStageGrid({
  peerIds,
  mini,
  fill,
  focusId,
  arrangement,
  aspects,
  onAspect,
  onSwap,
  onMove,
  renderLive,
}: LiveStageGridProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [dragging, setDragging] = useState(false);
  const [dropId, setDropId] = useState<string | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const dropRef = useRef<string | null>(null);

  useEffect(() => {
    if (mini) return;
    const el = rootRef.current;
    if (!el) return;
    const measure = () => setBox({ width: el.clientWidth, height: el.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [mini]);

  const focus = effectiveStageFocus(focusId, peerIds);
  const indexById = useMemo(() => new Map(peerIds.map((id, index) => [id, index])), [peerIds]);
  const layout = useMemo(() => (mini ? null : stageLayout({
    aspects: peerIds.map((id) => aspects[id] ?? FALLBACK_ASPECT),
    width: box.width,
    height: box.height,
    gap: 2,
    focusIndex: focus === null ? null : indexById.get(focus) ?? null,
    arrangement,
  })), [mini, peerIds, aspects, box.width, box.height, focus, indexById, arrangement]);
  /** Ordem estável para o DOM: mudar a ordem do palco não move nenhum nó. */
  const domOrder = useMemo(() => [...peerIds].sort(), [peerIds]);

  // Escape cancela o arraste em andamento e devolve a live ao lugar.
  useEffect(() => {
    if (!dragging) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      cancelDrag();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dragging]);

  function cancelDrag() {
    const gesture = gestureRef.current;
    if (gesture) {
      gesture.dragging = false;
      if (gesture.el.hasPointerCapture?.(gesture.pointerId)) gesture.el.releasePointerCapture(gesture.pointerId);
    }
    dropRef.current = null;
    setDropId(null);
    setDragging(false);
  }

  const onPointerDown = (event: PointerEvent<HTMLDivElement>, id: string) => {
    const target = event.target as HTMLElement;
    gestureRef.current = {
      id,
      el: event.currentTarget,
      pointerId: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      canDrag: !mini && event.button === 0 && stageDragAccepted(event.pointerType)
        && !target.closest(STAGE_CONTROL_SELECTOR) && !target.closest('[data-zoomed]'),
      moved: false,
      dragging: false,
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const point = { x: event.clientX, y: event.clientY };
    if (!gesture.moved && stageGestureMoved(gesture.start, point)) gesture.moved = true;
    if (!gesture.moved || !gesture.canDrag) return;
    if (!gesture.dragging) {
      gesture.dragging = true;
      gesture.el.setPointerCapture?.(event.pointerId);
      setDragging(true);
    }
    const over = slotIdAt(point.x, point.y);
    const next = over && over !== gesture.id ? over : null;
    if (next !== dropRef.current) {
      dropRef.current = next;
      setDropId(next);
    }
  };

  const onPointerEnd = (event: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId || !gesture.dragging) return;
    if (!cancelled && dropRef.current) onSwap(gesture.id, dropRef.current);
    cancelDrag();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>, id: string) => {
    const direction = stageKeyboardMove(event.key, event.altKey);
    if (direction === null) return;
    event.preventDefault();
    onMove(id, direction);
  };

  const count = peerIds.length;
  return (
    <div
      ref={rootRef}
      className={mini
        ? `w-full min-h-0${fill ? ' h-full' : ''}`
        : 'relative h-full w-full min-h-0 overflow-y-auto overscroll-contain'}
    >
      <div
        className={mini ? miniGridClass(count, fill) : 'relative w-full'}
        style={layout ? { height: layout.contentHeight } : undefined}
      >
        {domOrder.map((id) => {
          const index = indexById.get(id) ?? 0;
          const tile = layout?.tiles[index];
          const aspect = aspects[id] ?? FALLBACK_ASPECT;
          const style = mini
            ? { order: index }
            : tile ? { left: tile.x, top: tile.y, width: tile.width, height: tile.height } : undefined;
          const highlight = !mini && dragging && dropId === id ? ' ring-2 ring-inset ring-primary' : '';
          const slotClass = mini
            ? `group/slot relative overflow-hidden bg-black animate-fade-in ${fill ? 'h-full min-h-0 w-full' : 'w-full aspect-video'}`
            : `group/slot absolute overflow-hidden bg-black animate-fade-in${highlight}`;
          const fit: LiveSlotFit = {
            autoFit: !mini && tile ? stageTileFit(aspect, tile.width, tile.height) : undefined,
            onAspect: (value) => onAspect(id, value),
          };
          return (
            <div
              key={id}
              data-live-slot={id}
              data-short={!mini && tile && tile.height < SHORT_TILE_PX ? '' : undefined}
              className={slotClass}
              style={style}
              onPointerDown={(event) => onPointerDown(event, id)}
              onPointerMove={onPointerMove}
              onPointerUp={(event) => onPointerEnd(event, false)}
              onPointerCancel={(event) => onPointerEnd(event, true)}
              onKeyDown={(event) => onKeyDown(event, id)}
            >
              {renderLive(id, fit)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
