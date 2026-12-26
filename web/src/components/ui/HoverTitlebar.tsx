import { useEffect, useRef, useState } from 'react';
import { AppTitlebar } from './AppWindowControls';
import {
  CORNER_SCAN_Y, HIDE_DELAY_MS, SHOW_DELAY_MS, TRIGGER_HEIGHT,
  cornerTaken, isTopExit, type ControlRect,
} from '../../lib/hoverTitlebar';

/** Controles de janela de outra tela que ocupam o canto superior direito (a própria faixa não conta). */
function cornerBlocked(bar: HTMLElement | null): boolean {
  const rects: ControlRect[] = [];
  document.querySelectorAll<HTMLElement>('[data-window-controls]').forEach((el) => {
    if (bar?.contains(el)) return;
    const r = el.getBoundingClientRect();
    rects.push({ top: r.top, right: r.right, width: r.width, height: r.height });
  });
  return cornerTaken(rects, window.innerWidth);
}

/**
 * Faixa de janela (estilo Zen): desce por cima do conteúdo ao encostar no topo e
 * some ao sair. O gatilho é um elemento: sobre o iframe do YouTube o mousemove da
 * janela não chega. Os auxiliares só leem refs e setState estável, por isso os
 * listeners, montados uma vez, podem usá-los.
 */
export function HoverTitlebar() {
  const [open, setOpen] = useState(false);
  const [triggerOff, setTriggerOff] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const openRef = useRef(false);
  const overTrigger = useRef(false);
  const overBar = useRef(false);
  const dragging = useRef(false);
  const showTimer = useRef<number | null>(null);
  const hideTimer = useRef<number | null>(null);

  const setShown = (value: boolean) => {
    openRef.current = value;
    setOpen(value);
  };
  const cancelShow = () => {
    if (showTimer.current !== null) window.clearTimeout(showTimer.current);
    showTimer.current = null;
  };
  const cancelHide = () => {
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = null;
  };
  const show = () => {
    cancelShow();
    cancelHide();
    if (openRef.current || document.fullscreenElement || cornerBlocked(barRef.current)) return;
    setShown(true);
  };
  const pointerInside = () => overTrigger.current || overBar.current || dragging.current;
  // Some 300 ms depois de o ponteiro sair da faixa e do gatilho; voltar antes cancela.
  const scheduleHide = () => {
    cancelHide();
    if (pointerInside()) return;
    hideTimer.current = window.setTimeout(() => {
      hideTimer.current = null;
      if (!pointerInside()) setShown(false);
    }, HIDE_DELAY_MS);
  };
  // Arrastar: o mouseup pode não chegar à página, então o próximo movimento também encerra.
  const endDrag = () => {
    if (!dragging.current) return;
    dragging.current = false;
    scheduleHide();
  };

  // Escondida: fora do Tab e sem interação. React 18 não repassa `inert`, então vai pelo DOM.
  useEffect(() => {
    if (barRef.current) barRef.current.inert = !open;
  }, [open]);

  useEffect(() => {
    const onMouseMove = (event: MouseEvent) => {
      endDrag();
      if (event.clientY < CORNER_SCAN_Y) setTriggerOff(cornerBlocked(barRef.current));
    };
    const onMouseOut = (event: MouseEvent) => {
      // Saiu pela borda de cima: mostra e deixa a contagem de 300 ms para quem voltar.
      if (isTopExit(event.relatedTarget, event.clientY)) {
        show();
        scheduleHide();
      }
    };
    const onFullscreen = () => {
      if (!document.fullscreenElement) return;
      cancelShow();
      cancelHide();
      setShown(false);
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', endDrag);
    document.addEventListener('mouseout', onMouseOut);
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', endDrag);
      document.removeEventListener('mouseout', onMouseOut);
      document.removeEventListener('fullscreenchange', onFullscreen);
      cancelShow();
      cancelHide();
    };
  }, []);

  return (
    <>
      {/* Gatilho: 10 px transparentes no topo. Some do clique quando o canto tem outro controle. */}
      <div
        aria-hidden="true"
        className="fixed inset-x-0 top-0 z-[210]"
        style={{ height: TRIGGER_HEIGHT, pointerEvents: triggerOff ? 'none' : undefined }}
        onMouseEnter={() => {
          overTrigger.current = true;
          cancelHide();
          if (!openRef.current && showTimer.current === null) {
            showTimer.current = window.setTimeout(() => {
              showTimer.current = null;
              show();
            }, SHOW_DELAY_MS);
          }
        }}
        onMouseLeave={() => {
          overTrigger.current = false;
          cancelShow();
          scheduleHide();
        }}
      />
      <div
        ref={barRef}
        aria-hidden={open ? undefined : true}
        onMouseEnter={() => {
          overBar.current = true;
          cancelHide();
        }}
        onMouseLeave={() => {
          overBar.current = false;
          scheduleHide();
        }}
        onMouseDown={() => {
          dragging.current = true;
        }}
        style={{
          transform: open ? 'translateY(0)' : 'translateY(-100%)',
          transition: open ? 'transform 180ms ease-out' : 'transform 140ms ease-in',
          pointerEvents: open ? undefined : 'none',
        }}
        className="fixed inset-x-0 top-0 z-[210] h-9 bg-background shadow-md"
      >
        <AppTitlebar className="h-full px-2" />
      </div>
    </>
  );
}
