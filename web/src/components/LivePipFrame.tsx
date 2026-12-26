import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { browserFullscreenMode, toggleFullscreen as toggleFullscreenFor } from '../lib/fullscreen';
import { createPortal } from 'react-dom';
import {
  clampPipPosition,
  defaultPipPosition,
  livePipSize,
  type PipPoint,
} from '../lib/livePip';
import {
  gainToPercent,
  percentToGain,
  STREAM_VIEWER_GAIN_MAX,
} from '../lib/streamVolumeGraph';
import Icon from './ui/Icon';
import VolumeSlider from './ui/VolumeSlider';

interface LivePipFrameProps {
  host: HTMLDivElement;
  mini: boolean;
  /** Document PiP ainda abrindo: o painel interno fica invisível para não piscar. */
  opening: boolean;
  pipWindow: Window | null;
  count: number;
  position: PipPoint | null;
  /** Largura do chat aberto no mesmo canto; 0 fechado. */
  chatWidth: number;
  onPosition: (point: PipPoint) => void;
  label: string;
  gain: number;
  muted: boolean;
  onGain: (gain: number) => void;
  onToggleMute: () => void;
  onClose: () => void;
  onExpand: () => void;
  onFullscreenChange: (fullscreen: boolean) => void;
  stageClassName: string;
  children: ReactNode;
}

function viewportSize(): { width: number; height: number } {
  return { width: window.innerWidth, height: window.innerHeight };
}

function resumeVideos(host: HTMLElement) {
  host.querySelectorAll('video').forEach((video) => {
    if (video.paused) void video.play().catch(() => {});
  });
}

function placeStage(host: HTMLDivElement, anchor: HTMLElement) {
  host.dataset.livePip = 'stage';
  host.style.cssText = 'position:relative;width:100%;height:100%;min-height:0;display:flex;flex-direction:column;opacity:1;pointer-events:auto;background:transparent;border-radius:0;box-shadow:none;';
  if (host.parentElement !== anchor) anchor.appendChild(host);
}

function placeDocument(host: HTMLDivElement, pip: Window) {
  host.dataset.livePip = 'document';
  host.style.cssText = 'position:relative;left:0;top:0;width:100%;height:100%;display:flex;flex-direction:column;opacity:1;pointer-events:auto;overflow:hidden;background:#000;border-radius:0;box-shadow:none;';
  const body = pip.document.body;
  if (host.parentElement !== body) body.appendChild(host);
  resumeVideos(host);
}

function placeFloating(host: HTMLDivElement, point: PipPoint, width: number, hidden: boolean) {
  host.dataset.livePip = 'float';
  host.style.cssText = [
    'position:fixed',
    `left:${point.x}px`,
    `top:${point.y}px`,
    `width:${width}px`,
    'height:auto',
    'z-index:70',
    'display:flex',
    'flex-direction:column',
    'overflow:hidden',
    'border-radius:12px',
    'border:1px solid rgb(255 255 255 / 0.14)',
    'background:#000',
    'box-shadow:0 12px 40px rgb(0 0 0 / 0.45)',
    `opacity:${hidden ? 0 : 1}`,
    `pointer-events:${hidden ? 'none' : 'auto'}`,
  ].join(';');
  if (host.parentElement !== document.body) document.body.appendChild(host);
}

function placeFullscreen(host: HTMLDivElement) {
  host.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:80;display:flex;flex-direction:column;opacity:1;pointer-events:auto;overflow:hidden;border-radius:0;background:#000';
}

function PipControl({
  icon,
  label,
  pressed,
  onClick,
}: {
  icon: string;
  label: string;
  pressed?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={`flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-white/90 transition hover:bg-white/10 ${pressed ? 'bg-white/15' : ''}`}
    >
      <Icon name={icon} size={18} />
    </button>
  );
}

/** Este navegador tem tela cheia para o mini player (div no desktop; no iPhone o botão some). */
const canFullscreen = browserFullscreenMode(false) !== 'none';

/**
 * Uma janela para a grade inteira. O mesmo nó de vídeo muda de pai (palco, painel ou
 * Document PiP) para não remontar o player.
 */
export default function LivePipFrame({
  host,
  mini,
  opening,
  pipWindow,
  count,
  position,
  chatWidth,
  onPosition,
  label,
  gain,
  muted,
  onGain,
  onToggleMute,
  onClose,
  onExpand,
  onFullscreenChange,
  stageClassName,
  children,
}: LivePipFrameProps) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const dragOrigin = useRef<{ dx: number; dy: number } | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [resizeTick, setResizeTick] = useState(0);
  const floating = mini && !pipWindow;
  const fill = mini && (pipWindow != null || fullscreen);
  const stretch = !mini || fill;
  const silenced = muted || gain <= 0;
  const volumeIcon = silenced ? 'volume_off' : gain < 0.5 ? 'volume_down' : 'volume_up';

  useLayoutEffect(() => {
    if (draggingRef.current) return;
    const anchor = anchorRef.current;
    const pipOpen = pipWindow && !pipWindow.closed ? pipWindow : null;
    const hostFullscreen = host.ownerDocument.fullscreenElement === host;

    if (mini && pipOpen) {
      if (hostFullscreen && host.ownerDocument === document) placeFullscreen(host);
      else placeDocument(host, pipOpen);
      return;
    }

    if (mini) {
      if (hostFullscreen) {
        placeFullscreen(host);
        return;
      }
      const size = livePipSize(Math.max(1, count), window.innerWidth);
      const view = viewportSize();
      let point = clampPipPosition(position ?? defaultPipPosition(size, view, chatWidth), size, view);
      placeFloating(host, point, size.width, opening);
      if (!opening && position == null) {
        const measured = host.offsetHeight;
        if (measured > 0) {
          point = defaultPipPosition({ width: size.width, height: measured }, view, chatWidth);
          host.style.top = `${point.y}px`;
          host.style.left = `${point.x}px`;
        }
      }
      return;
    }

    if (anchor) placeStage(host, anchor);
    if (pipOpen) pipOpen.close();
  }, [host, mini, opening, pipWindow, count, position, chatWidth, resizeTick, fullscreen]);

  useEffect(() => {
    if (!floating) return;
    const onResize = () => setResizeTick((tick) => tick + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [floating]);

  useEffect(() => {
    const doc = host.ownerDocument;
    const sync = () => setFullscreen(doc.fullscreenElement === host);
    doc.addEventListener('fullscreenchange', sync);
    sync();
    return () => doc.removeEventListener('fullscreenchange', sync);
  }, [host, pipWindow, mini]);

  useEffect(() => {
    onFullscreenChange(fullscreen);
  }, [fullscreen, onFullscreenChange]);

  useEffect(() => () => onFullscreenChange(false), [onFullscreenChange]);

  useLayoutEffect(() => () => {
    host.remove();
  }, [host]);

  useEffect(() => {
    if (!pipWindow || pipWindow.closed) return;
    pipWindow.document.title = label || 'Live';
  }, [pipWindow, label]);

  // Sem <video> próprio: o host é a div do mini player (lib/fullscreen.ts cuida das recusas).
  const toggleFullscreen = () => toggleFullscreenFor(host, null, host.ownerDocument);

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!floating || event.button !== 0) return;
    draggingRef.current = true;
    const rect = host.getBoundingClientRect();
    dragOrigin.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current || !dragOrigin.current) return;
    const size = { width: host.offsetWidth, height: host.offsetHeight };
    const next = clampPipPosition(
      { x: event.clientX - dragOrigin.current.dx, y: event.clientY - dragOrigin.current.dy },
      size,
      viewportSize(),
    );
    host.style.left = `${next.x}px`;
    host.style.top = `${next.y}px`;
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    dragOrigin.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const rect = host.getBoundingClientRect();
    onPosition(clampPipPosition({ x: rect.left, y: rect.top }, { width: rect.width, height: rect.height }, viewportSize()));
  };

  const sliderMax = Math.round(STREAM_VIEWER_GAIN_MAX * 100);

  return (
    <>
      <div ref={anchorRef} className={mini ? 'hidden' : stageClassName} />
      {createPortal(
        <div className={`flex w-full flex-col ${mini ? 'bg-black' : ''} ${stretch ? 'h-full min-h-0' : ''}`}>
          {mini && (
            <div className="flex shrink-0 items-center gap-1 bg-black px-2 py-1">
              <PipControl icon="fit_screen" label={label ? `Voltar para a live de ${label}` : 'Voltar para a live'} onClick={onExpand} />
              <div
                className={`flex min-w-0 flex-1 items-center gap-2 px-1 ${floating ? 'cursor-grab touch-none select-none active:cursor-grabbing' : ''}`}
                onPointerDown={floating ? startDrag : undefined}
                onPointerMove={floating ? moveDrag : undefined}
                onPointerUp={floating ? endDrag : undefined}
                onPointerCancel={floating ? endDrag : undefined}
              >
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-live" aria-hidden />
                <span className="truncate text-caption font-semibold text-white">{label || 'Live'}</span>
                {floating && <span className="sr-only">Arrastar mini player</span>}
              </div>
              <PipControl
                icon={volumeIcon}
                label={silenced ? 'Ativar áudio' : 'Mudo'}
                pressed={silenced}
                onClick={onToggleMute}
              />
              <VolumeSlider
                label="Volume"
                tone="overlay"
                className={silenced ? 'opacity-50' : ''}
                min={0}
                max={sliderMax}
                step={5}
                value={gainToPercent(gain)}
                gain={gain}
                gainMax={STREAM_VIEWER_GAIN_MAX}
                onChange={(next) => onGain(percentToGain(next))}
              />
              {canFullscreen && (
                <PipControl
                  icon={fullscreen ? 'fullscreen_exit' : 'fullscreen'}
                  label={fullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
                  pressed={fullscreen}
                  onClick={toggleFullscreen}
                />
              )}
              <PipControl icon="close" label="Fechar" onClick={onClose} />
            </div>
          )}
          <div className={stretch ? 'min-h-0 w-full flex-1' : 'w-full'}>{children}</div>
        </div>,
        host,
      )}
    </>
  );
}
