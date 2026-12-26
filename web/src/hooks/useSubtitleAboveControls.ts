import { useEffect, type RefObject } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { subtitleRaise } from '../lib/party/subtitleRaise';

/** Com os controles na tela, a legenda do mpv sobe a altura deles; sem controles, volta. */
export function useSubtitleAboveControls(
  bar: RefObject<HTMLElement | null>,
  video: RefObject<HTMLElement | null>,
  visible: boolean,
  /** Muda quando o player reabre: a posição precisa ser enviada de novo. */
  instance: string,
) {
  useEffect(() => {
    const send = () => {
      const percent = visible ? subtitleRaise(bar.current?.offsetHeight ?? 0, video.current?.clientHeight ?? 0) : 0;
      void invoke('native_mpv_set_sub_raise', { percent }).catch(() => undefined);
    };
    send();
    window.addEventListener('resize', send);
    return () => window.removeEventListener('resize', send);
  }, [bar, video, visible, instance]);
}
