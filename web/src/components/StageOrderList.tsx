import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { PeerInfo } from '../lib/types';
import { stageListDropIndex, stageListShift } from '../lib/stageInteraction';
import AvatarFace from './AvatarFace';
import Icon from './ui/Icon';
import IconButton from './ui/IconButton';

interface StageOrderListProps {
  stage: PeerInfo[];
  onReorder: (peerId: string, toIndex: number) => void;
  onRemove: (peerId: string) => void;
}

interface RowDrag {
  id: string;
  pointerId: number;
  startY: number;
  dy: number;
  /** Distância entre o topo de uma linha e o da próxima. */
  pitch: number;
}

/** Espaço entre as linhas (gap-1). */
const ROW_GAP_PX = 4;

/**
 * Lives do palco na ordem da grade. Arrastar a linha muda a ordem (no toque, pela alça, para a lista
 * continuar rolando); no teclado, seta para cima e para baixo na alça. O palco só muda ao soltar.
 */
export default function StageOrderList({ stage, onReorder, onRemove }: StageOrderListProps) {
  const [drag, setDrag] = useState<RowDrag | null>(null);
  const handles = useRef(new Map<string, HTMLButtonElement>());

  const from = drag ? stage.findIndex((peer) => peer.id === drag.id) : -1;
  const to = drag && from >= 0 ? stageListDropIndex(from, drag.dy, drag.pitch, stage.length) : -1;

  const start = (event: PointerEvent<HTMLLIElement>, id: string) => {
    if (drag || event.button !== 0 || stage.length < 2) return;
    const target = event.target as Element;
    const onHandle = target.closest('[data-order-handle]') !== null;
    if (!onHandle && (event.pointerType === 'touch' || target.closest('button'))) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ id, pointerId: event.pointerId, startY: event.clientY, dy: 0, pitch: event.currentTarget.offsetHeight + ROW_GAP_PX });
  };

  const move = (event: PointerEvent<HTMLLIElement>) => {
    if (drag?.pointerId !== event.pointerId) return;
    setDrag({ ...drag, dy: event.clientY - drag.startY });
  };

  const drop = (event: PointerEvent<HTMLLIElement>) => {
    if (drag?.pointerId !== event.pointerId) return;
    setDrag(null);
    if (from >= 0 && to !== from) onReorder(drag.id, to);
  };

  const cancel = (event: PointerEvent<HTMLLIElement>) => {
    if (drag?.pointerId === event.pointerId) setDrag(null);
  };

  const onKey = (event: KeyboardEvent, id: string, index: number) => {
    const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    if (step === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const next = index + step;
    if (next < 0 || next >= stage.length) return;
    onReorder(id, next);
    // A linha muda de lugar no DOM e pode perder o foco.
    requestAnimationFrame(() => handles.current.get(id)?.focus());
  };

  return (
    <ul className="grid gap-1">
      {stage.map((peer, index) => {
        const name = peer.nickname || 'Anônimo';
        const dragged = drag?.id === peer.id;
        const shift = drag && from >= 0 ? (dragged ? drag.dy : stageListShift(index, from, to) * drag.pitch) : 0;
        return (
          <li
            key={peer.id}
            data-order-row={peer.id}
            onPointerDown={(event) => start(event, peer.id)}
            onPointerMove={move}
            onPointerUp={drop}
            onPointerCancel={cancel}
            onLostPointerCapture={cancel}
            style={{ transform: shift ? `translateY(${shift}px)` : undefined }}
            className={`flex select-none items-center gap-1.5 rounded-xl px-1 py-1 ${
              stage.length > 1 ? (dragged ? 'cursor-grabbing' : 'cursor-grab') : ''
            } ${dragged ? 'relative z-10 bg-surface-container-highest shadow-float' : 'hover:bg-overlay/[0.06]'} ${
              drag && !dragged ? 'transition-transform duration-fast' : ''
            }`}
          >
            {stage.length > 1 && (
              <button
                ref={(node) => {
                  if (node) handles.current.set(peer.id, node);
                  else handles.current.delete(peer.id);
                }}
                type="button"
                data-order-handle
                aria-label={`Mudar a posição de ${name}: arraste ou use as setas para cima e para baixo`}
                onKeyDown={(event) => onKey(event, peer.id, index)}
                className="flex h-7 w-5 shrink-0 cursor-[inherit] touch-none items-center justify-center rounded-md text-on-surface-variant [@media(pointer:coarse)]:w-8"
              >
                <Icon name="drag_indicator" size={16} />
              </button>
            )}
            <AvatarFace nickname={peer.nickname} avatarUrl={peer.avatarUrl} className="h-7 w-7 shrink-0 rounded-full" />
            <span className="min-w-0 flex-1 truncate text-caption font-semibold text-on-surface">{name}</span>
            <IconButton icon="close" label={`Remover ${name} do palco`} size="sm" onClick={() => onRemove(peer.id)} />
          </li>
        );
      })}
    </ul>
  );
}
