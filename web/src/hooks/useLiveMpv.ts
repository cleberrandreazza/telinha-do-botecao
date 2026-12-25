import { useEffect, useState, type RefObject } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { liveMpvHasPicture, liveMpvSurface, type LiveMpvStatus } from '../lib/liveMpv';
import { noteLiveMpvStatus } from '../lib/liveMpvStats';

/** Intervalo da consulta ao estado do mpv. */
const POLL_MS = 500;
/** Falhas seguidas da consulta antes de voltar ao `<video>`. */
const FAILURES_BEFORE_GIVE_UP = 3;

// Start e stop passam por uma fila só: o stop de uma montagem nunca corre junto com o start da seguinte.
let lifecycleQueue: Promise<unknown> = Promise.resolve();

function serializeLiveMpv(operation: () => Promise<void>): Promise<void> {
  const next = lifecycleQueue.then(operation, operation);
  lifecycleQueue = next.catch(() => undefined);
  return next;
}

export interface UseLiveMpvOptions {
  sharerId: string | undefined;
  containerRef: RefObject<HTMLElement>;
  wanted: boolean;
}

/** Mostra a live numa janela do mpv atrás do WebView2 enquanto `wanted` for verdadeiro. */
export function useLiveMpv({ sharerId, containerRef, wanted }: UseLiveMpvOptions): { showing: boolean } {
  const [showing, setShowing] = useState(false);
  const [opened, setOpened] = useState(false);
  const active = wanted && !!sharerId;

  // Abre, consulta e fecha a janela do mpv desta live.
  useEffect(() => {
    if (!active || !sharerId) return;
    const id = sharerId;
    let cancelled = false;
    let timer = 0;
    let failures = 0;

    const giveUp = (reason: unknown, what: string) => {
      cancelled = true;
      console.warn(`live no mpv: ${what}; volta ao <video>`, reason);
      noteLiveMpvStatus(id, null, Date.now());
      setShowing(false);
      setOpened(false);
      void serializeLiveMpv(() => invoke('live_mpv_stop')).catch(() => undefined);
    };

    const poll = () => {
      timer = window.setTimeout(async () => {
        if (cancelled) return;
        try {
          const status = await invoke<LiveMpvStatus | null>('live_mpv_status');
          if (cancelled) return;
          failures = 0;
          noteLiveMpvStatus(id, liveMpvHasPicture(status) ? status : null, Date.now());
          setShowing(liveMpvHasPicture(status));
        } catch (reason) {
          if (cancelled) return;
          failures += 1;
          if (failures >= FAILURES_BEFORE_GIVE_UP) {
            giveUp(reason, 'a consulta falhou');
            return;
          }
        }
        poll();
      }, POLL_MS);
    };

    void serializeLiveMpv(async () => {
      if (cancelled) return;
      try {
        await invoke('native_mpv_ensure_runtime');
        if (cancelled) return;
        await invoke('live_mpv_start', { sharerId: id });
      } catch (reason) {
        if (!cancelled) giveUp(reason, 'não abriu');
        return;
      }
      // Cancelou enquanto abria: o stop já está na fila atrás deste start.
      if (cancelled) return;
      setOpened(true);
      poll();
    });

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      noteLiveMpvStatus(id, null, Date.now());
      setShowing(false);
      setOpened(false);
      void serializeLiveMpv(() => invoke('live_mpv_stop')).catch(() => undefined);
    };
  }, [active, sharerId]);

  // Mantém a janela do mpv sobre o retângulo do container.
  useEffect(() => {
    const element = containerRef.current;
    if (!opened || !element) return;
    let frame = 0;
    const resize = () => {
      if (frame) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const rect = element.getBoundingClientRect();
        const scale = window.devicePixelRatio || 1;
        void invoke('live_mpv_resize', liveMpvSurface(rect, scale)).catch((reason) =>
          console.warn('live no mpv: posicionar falhou', reason),
        );
      });
    };
    resize();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    observer?.observe(element);
    window.addEventListener('resize', resize);
    window.addEventListener('scroll', resize, true);
    document.addEventListener('fullscreenchange', resize);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', resize);
      window.removeEventListener('scroll', resize, true);
      document.removeEventListener('fullscreenchange', resize);
    };
  }, [opened, containerRef]);

  // Deixa a página transparente enquanto o mpv aparece por trás.
  useEffect(() => {
    if (!showing) return;
    document.documentElement.classList.add('native-mpv-active');
    return () => document.documentElement.classList.remove('native-mpv-active');
  }, [showing]);

  return { showing: showing && active };
}
