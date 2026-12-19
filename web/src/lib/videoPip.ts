import { liveGridColumns } from './liveMini.ts';

/**
 * Mini player fora do app no desktop. O WebView2 tem a API de Document PiP mas recusa a
 * janela ("no window"); o PiP de vídeo funciona e abre uma janela do sistema, sempre por
 * cima. As lives assistidas são desenhadas em grade num canvas, e o vídeo do canvas vai
 * para o PiP. O som continua saindo do app (o vídeo do PiP é mudo).
 */

export interface PipCell {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Retângulos da grade no canvas, na mesma ordem das lives. */
export function videoPipCells(count: number, width: number, height: number): PipCell[] {
  if (count <= 0 || width <= 0 || height <= 0) return [];
  const columns = liveGridColumns(count);
  const rows = Math.ceil(count / columns);
  const cellWidth = width / columns;
  const cellHeight = height / rows;
  return Array.from({ length: count }, (_, index) => ({
    x: Math.round((index % columns) * cellWidth),
    y: Math.round(Math.floor(index / columns) * cellHeight),
    width: Math.round(cellWidth),
    height: Math.round(cellHeight),
  }));
}

/** Encaixa o quadro (videoWidth×videoHeight) dentro da célula sem distorcer. */
export function fitInCell(cell: PipCell, videoWidth: number, videoHeight: number): PipCell {
  if (!(videoWidth > 0) || !(videoHeight > 0)) return cell;
  const scale = Math.min(cell.width / videoWidth, cell.height / videoHeight);
  const width = Math.round(videoWidth * scale);
  const height = Math.round(videoHeight * scale);
  return {
    x: cell.x + Math.round((cell.width - width) / 2),
    y: cell.y + Math.round((cell.height - height) / 2),
    width,
    height,
  };
}

/** O PiP de vídeo existe e está liberado nesta página. */
export function videoPipAvailable(): boolean {
  return typeof document !== 'undefined' && document.pictureInPictureEnabled === true;
}

const CANVAS_WIDTH = 1280;
const CANVAS_HEIGHT = 720;
const FRAME_MS = 33;

/**
 * Abre o PiP de vídeo com as lives que `sources()` devolve (lida a cada quadro, então
 * lives que entram ou saem aparecem sem reabrir). Precisa vir de um clique.
 * Devolve a função que fecha. `onClose` roda quando o PiP fecha por qualquer motivo.
 */
export async function openVideoPip(
  sources: () => Array<{ stream: MediaStream | null; label: string }>,
  onClose: () => void,
): Promise<() => void> {
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_WIDTH;
  canvas.height = CANVAS_HEIGHT;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas 2D indisponível');

  const hidden = 'position:fixed;left:-10000px;top:0;width:2px;height:2px;opacity:0;pointer-events:none;';
  const feeds = new Map<MediaStream, HTMLVideoElement>();
  const feedFor = (stream: MediaStream) => {
    let video = feeds.get(stream);
    if (!video) {
      video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.style.cssText = hidden;
      video.srcObject = stream;
      document.body.appendChild(video);
      void video.play().catch(() => {});
      feeds.set(stream, video);
    }
    return video;
  };

  const draw = () => {
    const list = sources();
    context.fillStyle = '#000';
    context.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    const cells = videoPipCells(list.length, CANVAS_WIDTH, CANVAS_HEIGHT);
    const used = new Set<MediaStream>();
    list.forEach((item, index) => {
      const cell = cells[index]!;
      const video = item.stream ? feedFor(item.stream) : null;
      if (item.stream) used.add(item.stream);
      if (video && video.readyState >= 2 && video.videoWidth > 0) {
        const box = fitInCell(cell, video.videoWidth, video.videoHeight);
        context.drawImage(video, box.x, box.y, box.width, box.height);
      } else {
        context.fillStyle = '#9ca3af';
        context.font = '28px sans-serif';
        context.textAlign = 'center';
        context.fillText(`Conectando à live de ${item.label}…`, cell.x + cell.width / 2, cell.y + cell.height / 2);
      }
      if (list.length > 1 && item.label) {
        context.font = 'bold 22px sans-serif';
        context.textAlign = 'left';
        const textWidth = context.measureText(item.label).width;
        context.fillStyle = 'rgba(0,0,0,0.55)';
        context.fillRect(cell.x + 10, cell.y + 10, textWidth + 20, 34);
        context.fillStyle = '#fff';
        context.fillText(item.label, cell.x + 20, cell.y + 35);
      }
    });
    for (const [stream, video] of feeds) {
      if (used.has(stream)) continue;
      video.srcObject = null;
      video.remove();
      feeds.delete(stream);
    }
  };

  draw();
  // Timer, não requestAnimationFrame: com o app minimizado o rAF para e o PiP congelaria.
  const timer = window.setInterval(draw, FRAME_MS);
  const output = document.createElement('video');
  output.muted = true;
  output.playsInline = true;
  output.style.cssText = hidden;
  output.srcObject = canvas.captureStream(30);
  document.body.appendChild(output);

  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    window.clearInterval(timer);
    for (const video of feeds.values()) {
      video.srcObject = null;
      video.remove();
    }
    feeds.clear();
    for (const track of (output.srcObject as MediaStream | null)?.getTracks() ?? []) track.stop();
    output.srcObject = null;
    output.remove();
    onClose();
  };
  output.addEventListener('leavepictureinpicture', cleanup, { once: true });

  try {
    await output.play();
    await output.requestPictureInPicture();
  } catch (error) {
    output.removeEventListener('leavepictureinpicture', cleanup);
    closed = true;
    window.clearInterval(timer);
    for (const video of feeds.values()) { video.srcObject = null; video.remove(); }
    feeds.clear();
    output.srcObject = null;
    output.remove();
    throw error;
  }

  return () => {
    if (closed) return;
    if (document.pictureInPictureElement === output) void document.exitPictureInPicture().catch(() => cleanup());
    else cleanup();
  };
}
