import { useEffect, useRef, useState } from 'react';
import { vimeoEmbedUrl } from '../lib/party/vimeo';
import type { VimeoPlayerApi } from './PartyVimeoPlayer';

const WIDTH = 168;
/** Tamanho real do iframe. Menor que isso o Vimeo muda a interface; a escala acerta a miniatura. */
const FRAME_WIDTH = 426;
const STEP_TIMEOUT_MS = 3_000;

function settled(step: Promise<unknown> | undefined): Promise<unknown> {
  return Promise.race([
    Promise.resolve(step).catch(() => undefined),
    new Promise((resolve) => window.setTimeout(resolve, STEP_TIMEOUT_MS)),
  ]);
}

/**
 * Miniatura da barra quando o servidor não consegue a sprite do Vimeo (vídeos em que ele só
 * responde a navegador). Um segundo player, mudo e na menor qualidade, para no instante apontado.
 */
export default function VimeoSeekFrame({ videoId, hash, aspect, time, open }: {
  videoId: string;
  hash?: string;
  aspect: number;
  /** null: o mouse saiu da barra. */
  time: number | null;
  open: (iframe: HTMLIFrameElement) => Promise<VimeoPlayerApi>;
}) {
  const mountRef = useRef<HTMLDivElement>(null);
  const wantedRef = useRef(time);
  const seekRef = useRef<() => void>(() => undefined);
  const openRef = useRef(open);
  openRef.current = open;
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return undefined;
    let cancelled = false;
    let player: VimeoPlayerApi | null = null;
    let busy = false;
    let at: number | null = null;
    const iframe = document.createElement('iframe');
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.allow = 'autoplay; encrypted-media';
    iframe.title = 'Miniatura do Vimeo';
    iframe.tabIndex = -1;
    iframe.style.cssText = 'border:0;width:100%;height:100%';
    iframe.src = `${vimeoEmbedUrl(videoId, hash)}&muted=1&quality=240p`;
    mount.replaceChildren(iframe);

    // Um pulo por vez: enquanto ele acontece, só o último instante apontado interessa.
    const seek = async () => {
      if (busy || !player) return;
      busy = true;
      while (!cancelled && wantedRef.current !== null && wantedRef.current !== at) {
        at = wantedRef.current;
        await settled(player.setCurrentTime(at));
        if (!cancelled) setShown(true);
      }
      busy = false;
    };
    void openRef.current(iframe).then(async (api) => {
      if (cancelled) {
        void api.destroy().catch(() => undefined);
        return;
      }
      await settled(api.setMuted(true));
      // Antes do primeiro play o Vimeo pode não atender ao pulo.
      await settled(api.play());
      await settled(api.pause());
      if (cancelled) return;
      player = api;
      seekRef.current = () => void seek();
      seekRef.current();
    }).catch(() => undefined);
    return () => {
      cancelled = true;
      seekRef.current = () => undefined;
      void player?.destroy().catch(() => undefined);
      mount.replaceChildren();
    };
  }, [videoId, hash]);

  useEffect(() => {
    wantedRef.current = time;
    if (time !== null) seekRef.current();
  }, [time]);

  const height = Math.round(WIDTH / aspect);
  return (
    <div
      className={`overflow-hidden rounded-md border border-white/20 bg-black shadow-modal ${shown && time !== null ? '' : 'invisible'}`}
      style={{ width: WIDTH, height }}
    >
      <div ref={mountRef} style={{ width: FRAME_WIDTH, height: FRAME_WIDTH / aspect, transform: `scale(${WIDTH / FRAME_WIDTH})`, transformOrigin: '0 0' }} />
    </div>
  );
}
