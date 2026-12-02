import type { ClientMessage } from './types';

export const PREVIEW_WIDTH = 80;
export const PREVIEW_HEIGHT = 45;
export const PREVIEW_JPEG_QUALITY = 0.45;
export const PREVIEW_INTERVAL_MS = 30_000;
export const PREVIEW_INITIAL_DELAY_MS = 1_000;

export type StreamPreviewSend = (msg: ClientMessage) => void;

export type StreamPreviewControls = {
  stop: () => void;
  /** Dispara um preview antes do ciclo de 30 s (ex.: peer entrou na sala). */
  publishBurst: (delayMs?: number) => void;
};

/** Só envia preview se há outro na sala que ainda não pediu/assiste a live. */
export function streamPreviewCaptureNeeded(
  myPeerId: string,
  roomPeerIds: ReadonlySet<string>,
  watchingPeerIds: ReadonlySet<string>,
): boolean {
  if (!myPeerId) return false;
  let otherCount = 0;
  for (const id of roomPeerIds) {
    if (id === myPeerId) continue;
    otherCount += 1;
    if (!watchingPeerIds.has(id)) return true;
  }
  return false;
}

function previewFps(stream: MediaStream): number | null {
  const fps = stream.getVideoTracks()[0]?.getSettings().frameRate;
  return typeof fps === 'number' && Number.isFinite(fps) ? Math.round(fps) : null;
}

/** Captura quadros leves em canvas oculto e envia `stream-preview` (sem WebRTC). */
export function startLocalStreamPreview(
  send: StreamPreviewSend,
  stream: MediaStream,
  shouldCapture?: () => boolean,
): StreamPreviewControls {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.style.cssText = 'position:fixed;left:-9999px;width:1px;height:1px;opacity:0;pointer-events:none';
  document.body.appendChild(video);
  video.srcObject = stream;
  void video.play().catch(() => {});

  const canvas = document.createElement('canvas');
  canvas.width = PREVIEW_WIDTH;
  canvas.height = PREVIEW_HEIGHT;
  const ctx = canvas.getContext('2d');

  const publish = () => {
    if (shouldCapture && !shouldCapture()) return;
    if (!ctx || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    ctx.drawImage(video, 0, 0, PREVIEW_WIDTH, PREVIEW_HEIGHT);
    let dataUrl: string;
    try {
      dataUrl = canvas.toDataURL('image/jpeg', PREVIEW_JPEG_QUALITY);
    } catch {
      return;
    }
    if (dataUrl.length < 32) return;
    send({
      type: 'stream-preview',
      dataUrl,
      width: PREVIEW_WIDTH,
      height: PREVIEW_HEIGHT,
      fps: previewFps(stream),
    });
  };

  let burstTimer = 0;
  const publishBurst = (delayMs = PREVIEW_INITIAL_DELAY_MS) => {
    if (burstTimer) window.clearTimeout(burstTimer);
    burstTimer = window.setTimeout(publish, delayMs);
  };

  publishBurst(PREVIEW_INITIAL_DELAY_MS);
  const intervalTimer = window.setInterval(publish, PREVIEW_INTERVAL_MS);

  return {
    stop: () => {
      if (burstTimer) window.clearTimeout(burstTimer);
      window.clearInterval(intervalTimer);
      video.pause();
      video.srcObject = null;
      video.remove();
    },
    publishBurst,
  };
}