import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { isLivePipElement, type PipPoint } from '../lib/livePip';
import { VOICE_SETTINGS_EVENT, loadVoiceSettings } from '../lib/voiceSettings';
import { DRAG_THRESHOLD_PX, clampInside, loadWebcamPosition, saveWebcamPosition } from '../lib/webcamPanel';
import type { RemoteCommsState } from '../lib/roomComms';
import type { PeerInfo } from '../lib/types';

import Icon from './ui/Icon';
interface WebcamStripProps {
  myPeerId: string;
  peers: PeerInfo[];
  localCamStream: MediaStream | null;
  remoteCamStreams: Record<string, MediaStream>;
  remoteCommsState: Record<string, RemoteCommsState>;
  localSpeaking?: boolean;
}

/** Câmeras da sala num painel que a pessoa arrasta para qualquer lugar do app. */
export default function WebcamStrip({
  myPeerId,
  peers,
  localCamStream,
  remoteCamStreams,
  remoteCommsState,
  localSpeaking = false,
}: WebcamStripProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [mirror, setMirror] = useState(() => loadVoiceSettings().camMirror);
  useEffect(() => {
    const sync = () => setMirror(loadVoiceSettings().camMirror);
    window.addEventListener(VOICE_SETTINGS_EVENT, sync);
    return () => window.removeEventListener(VOICE_SETTINGS_EVENT, sync);
  }, []);

  const tiles = useMemo(() => {
    const items: { id: string; label: string; stream: MediaStream; mirror: boolean; speaking: boolean }[] = [];
    const self = peers.find((p) => p.id === myPeerId);
    // A webcam vale para a sala inteira: a versão sem canais de voz não tem
    // assento por canal para filtrar quem aparece.
    if (localCamStream) {
      items.push({
        id: myPeerId,
        label: self?.nickname ? `${self.nickname} (você)` : 'Você',
        stream: localCamStream,
        mirror,
        speaking: localSpeaking,
      });
    }
    for (const [peerId, stream] of Object.entries(remoteCamStreams)) {
      const peer = peers.find((p) => p.id === peerId);
      const camOn = remoteCommsState[peerId]?.camOn === true || peer?.camOn === true;
      if (!camOn) continue;
      items.push({
        id: peerId,
        label: peer?.nickname ?? 'Participante',
        stream,
        mirror: false,
        speaking: remoteCommsState[peerId]?.speaking === true,
      });
    }
    return items;
  }, [localCamStream, remoteCamStreams, peers, myPeerId, remoteCommsState, localSpeaking, mirror]);

  const anchorRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  /** Onde a pessoa deixou. `null`: canto padrão. */
  const wantedRef = useRef<PipPoint | null>(loadWebcamPosition());
  const [host] = useState(() => {
    const node = document.createElement('div');
    // Acima do vídeo e do dock, abaixo do chat e dos modais.
    node.style.cssText = 'position:absolute;inset:0;z-index:42;pointer-events:none;overflow:hidden;';
    return node;
  });

  /** Janela menor ou painel maior: encosta na borda sem esquecer o lugar escolhido. */
  const place = () => {
    const panel = panelRef.current;
    if (!panel || !wantedRef.current) return;
    const point = clampInside(
      wantedRef.current,
      { width: panel.offsetWidth, height: panel.offsetHeight },
      { width: host.clientWidth, height: host.clientHeight },
    );
    panel.style.left = `${point.x}px`;
    panel.style.top = `${point.y}px`;
    panel.style.right = 'auto';
  };

  // Em tela cheia só aparece o que está dentro do elemento: o painel muda de pai junto.
  useLayoutEffect(() => {
    const attach = () => {
      const fullscreen = document.fullscreenElement;
      const parent = fullscreen && !isLivePipElement(fullscreen) ? fullscreen : anchorRef.current?.parentElement;
      if (!parent || host.parentElement === parent) return;
      parent.appendChild(host);
      host.querySelectorAll('video').forEach((video) => void video.play().catch(() => undefined));
    };
    attach();
    document.addEventListener('fullscreenchange', attach);
    return () => {
      document.removeEventListener('fullscreenchange', attach);
      host.remove();
    };
  }, [host]);

  const visible = tiles.length > 0;
  useLayoutEffect(() => {
    if (!visible || !panelRef.current) return;
    place();
    const observer = new ResizeObserver(place);
    observer.observe(host);
    observer.observe(panelRef.current);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, visible]);

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const panel = event.currentTarget;
    const pointerId = event.pointerId;
    const rect = panel.getBoundingClientRect();
    const start = { x: event.clientX, y: event.clientY };
    const grab = { x: start.x - rect.left, y: start.y - rect.top };
    let moved = false;
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      if (!moved) {
        if (Math.hypot(next.clientX - start.x, next.clientY - start.y) < DRAG_THRESHOLD_PX) return;
        moved = true;
        // Só agora: capturar no clique tiraria o clique do botão de recolher.
        panel.setPointerCapture(pointerId);
      }
      const area = host.getBoundingClientRect();
      wantedRef.current = clampInside(
        { x: next.clientX - area.left - grab.x, y: next.clientY - area.top - grab.y },
        { width: panel.offsetWidth, height: panel.offsetHeight },
        { width: area.width, height: area.height },
      );
      place();
    };
    const end = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (moved && wantedRef.current) saveWebcamPosition(wantedRef.current);
    };
    // Na janela: num puxão rápido o ponteiro sai do painel antes de o arraste começar.
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  const panel = visible && (
    <div
      ref={panelRef}
      onPointerDown={startDrag}
      className="pointer-events-auto absolute top-12 right-3 flex max-w-[min(92vw,20rem)] cursor-grab touch-none select-none flex-col items-end gap-1 active:cursor-grabbing"
    >
      <button
        type="button"
        onClick={() => setCollapsed((c) => !c)}
        aria-expanded={!collapsed}
        title="Arraste para mover"
        className="flex items-center gap-2 px-3 py-1 rounded-full bg-surface/90 border border-line text-caption text-on-surface cursor-pointer"
      >
        <Icon name="videocam" size={16} />
        Câmeras ({tiles.length})
        <Icon name={collapsed ? 'expand_more' : 'expand_less'} size={16} />
      </button>
      {!collapsed && (
        <div className="flex flex-col gap-2 p-2 rounded-xl bg-surface/90 border border-line backdrop-blur-md max-h-[40vh] overflow-y-auto">
          {tiles.map((tile) => (
            <div
              key={tile.id}
              className={`relative rounded-lg overflow-hidden bg-black aspect-video w-44 ring-2 ${
 tile.speaking ? 'ring-primary' : 'ring-transparent'
 }`}
            >
              <video
                autoPlay
                playsInline
                muted
                ref={(node) => {
                  if (!node) return;
                  if (node.srcObject !== tile.stream) {
                    node.srcObject = tile.stream;
                    void node.play().catch(() => undefined);
                  }
                }}
                className={`w-full h-full object-cover ${tile.mirror ? '-scale-x-100' : ''}`}
              />
              <span className="absolute bottom-1 left-1 text-micro px-2 py-0.5 rounded bg-black/70 text-white truncate max-w-[90%]">
                {tile.label}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <>
      <div ref={anchorRef} className="hidden" />
      {createPortal(panel, host)}
    </>
  );
}
