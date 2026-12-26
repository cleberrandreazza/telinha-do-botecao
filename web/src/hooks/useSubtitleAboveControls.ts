import { useEffect, useRef, type RefObject } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { raiseAt, subtitleRaise } from '../lib/party/subtitleRaise';

/** Com os controles na tela, a legenda do mpv desliza para cima deles; sem controles, desce. */
export function useSubtitleAboveControls(
  bar: RefObject<HTMLElement | null>,
  video: RefObject<HTMLElement | null>,
  visible: boolean,
  /** Muda quando o player reabre: a posição precisa ser enviada de novo. */
  instance: string,
) {
  /** Onde a legenda está agora: trocar de sentido no meio continua daqui, sem pulo. */
  const placed = useRef({ instance: '', percent: 0 });

  useEffect(() => {
    let frame = 0;
    /** Cada deslize novo aposenta o anterior. */
    let turn = 0;
    if (placed.current.instance !== instance) placed.current = { instance, percent: 0 };
    const goal = () => (visible ? subtitleRaise(bar.current?.offsetHeight ?? 0, video.current?.clientHeight ?? 0) : 0);

    const slide = (instant: boolean) => {
      window.cancelAnimationFrame(frame);
      const mine = ++turn;
      const from = placed.current.percent;
      const to = goal();
      const began = performance.now();
      const step = async () => {
        const percent = instant ? to : raiseAt(from, to, performance.now() - began);
        placed.current.percent = percent;
        // Um pedido por vez: se o mpv demorar, pula posições em vez de formar fila.
        await invoke('native_mpv_set_sub_raise', { percent }).catch(() => undefined);
        if (mine === turn && percent !== to) frame = window.requestAnimationFrame(() => void step());
      };
      frame = window.requestAnimationFrame(() => void step());
    };

    // Anima mesmo com as animações do Windows desligadas, como o resto do app (main.tsx).
    slide(false);
    const onResize = () => slide(true);
    window.addEventListener('resize', onResize);
    return () => {
      turn += 1;
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', onResize);
    };
  }, [bar, video, visible, instance]);
}
