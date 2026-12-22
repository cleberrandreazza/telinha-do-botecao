import { liveGridColumns } from './liveMini.ts';
import { clampStreamGain, DEFAULT_LIVE_STREAM_GAIN } from './streamVolumeGraph.ts';

/** Pelo menos isto fica na tela para o painel continuar alcançável. */
export const PIP_MIN_VISIBLE = 48;

const PIP_CHROME_PX = 44;

export interface PipPoint {
  x: number;
  y: number;
}

export interface PipSize {
  width: number;
  height: number;
}

export interface DocumentPictureInPicture {
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
  readonly window: Window | null;
}

interface PipGlobal {
  documentPictureInPicture?: DocumentPictureInPicture;
}

/** API do navegador (Chrome/Edge). Firefox não tem; aí o PiP fica no próprio app. */
export function documentPictureInPicture(host?: PipGlobal): DocumentPictureInPicture | null {
  const target = host ?? (typeof window === 'undefined' ? undefined : (window as PipGlobal));
  const api = target?.documentPictureInPicture;
  if (!api || typeof api.requestWindow !== 'function') return null;
  return api;
}

/**
 * Tamanho da grade no PiP. Uma live fica 16:9; várias dividem a mesma janela.
 * A largura nunca passa da viewport (painel interno).
 */
export function livePipSize(count: number, viewportWidth: number): PipSize {
  const safe = Math.max(1, count);
  const columns = liveGridColumns(safe);
  const rows = Math.ceil(safe / columns);
  const maxWidth = Math.max(240, viewportWidth - 32);
  const preferred = columns === 1 ? 400 : columns * 220;
  const width = Math.round(Math.min(maxWidth, Math.max(280, preferred)));
  const gridHeight = rows * (width / columns) * (9 / 16);
  return { width, height: Math.round(gridHeight + PIP_CHROME_PX) };
}

/** Mantém o painel dentro da viewport, com uma faixa ainda clicável. */
export function clampPipPosition(point: PipPoint, frame: PipSize, viewport: PipSize): PipPoint {
  const minX = PIP_MIN_VISIBLE - frame.width;
  const minY = 0;
  const maxX = Math.max(minX, viewport.width - PIP_MIN_VISIBLE);
  const maxY = Math.max(minY, viewport.height - PIP_MIN_VISIBLE);
  return {
    x: Math.min(maxX, Math.max(minX, point.x)),
    y: Math.min(maxY, Math.max(minY, point.y)),
  };
}

/** O ícone do chat mora no canto: o mini player nasce acima dele. */
const CHAT_ICON_CLEARANCE_PX = 68;

/**
 * Canto inferior direito, como ponto de partida. Depois o arraste vale. `chatWidth`: com o chat
 * aberto, fica à esquerda dele (se couber).
 */
export function defaultPipPosition(frame: PipSize, viewport: PipSize, chatWidth = 0): PipPoint {
  if (chatWidth > 0 && viewport.width >= chatWidth + frame.width + 48) {
    return { x: viewport.width - chatWidth - frame.width - 24, y: viewport.height - frame.height - 12 };
  }
  return clampPipPosition(
    { x: viewport.width - frame.width - 16, y: viewport.height - frame.height - CHAT_ICON_CLEARANCE_PX },
    frame,
    viewport,
  );
}

/** Um slider para todas as lives da janela. Mudo zera a saída e guarda o nível. */
export function pipOutputGain(level: number, muted: boolean): number {
  if (muted) return 0;
  return clampStreamGain(level);
}

/** Nível inicial do slider: a média do que já estava tocando. */
export function initialPipGain(levels: readonly number[]): number {
  const usable = levels.filter((level) => Number.isFinite(level));
  if (usable.length === 0) return DEFAULT_LIVE_STREAM_GAIN;
  const mean = usable.reduce((sum, level) => sum + clampStreamGain(level), 0) / usable.length;
  return clampStreamGain(mean);
}

/**
 * Tela cheia do mini player (o próprio quadro) não pode ligar o modo de tela cheia da sala.
 * A tela cheia de um vídeo dentro do palco continua sendo a da sala.
 */
export function isLivePipElement(node: Element | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(node instanceof HTMLElement)) return false;
  return node.dataset.livePipHost != null;
}

/** Copia o CSS do app para a janela do Document PiP (ela não herda o documento). */
export function copyDocumentStyles(target: Document, source: Document = document): void {
  const base = target.createElement('style');
  base.textContent = 'html,body{margin:0;height:100%;background:#000;color-scheme:dark}';
  target.head.appendChild(base);
  for (const sheet of [...source.styleSheets]) {
    try {
      const css = [...sheet.cssRules].map((rule) => rule.cssText).join('\n');
      const style = target.createElement('style');
      style.textContent = css;
      target.head.appendChild(style);
    } catch {
      const node = sheet.ownerNode;
      if (node instanceof HTMLLinkElement && node.href) {
        const link = target.createElement('link');
        link.rel = 'stylesheet';
        link.href = node.href;
        target.head.appendChild(link);
      }
    }
  }
}

export function preparePipDocument(pipDocument: Document, title: string): void {
  pipDocument.documentElement.lang = 'pt-BR';
  pipDocument.title = title || 'Live';
  copyDocumentStyles(pipDocument);
  const { documentElement, body } = pipDocument;
  documentElement.style.height = '100%';
  documentElement.style.background = '#000';
  body.style.margin = '0';
  body.style.height = '100%';
  body.style.background = '#000';
  body.style.overflow = 'hidden';
}
