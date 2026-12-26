import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { formatClock } from '../lib/party/partyClock';
import { loadYouTubeStoryboard, parseStoryboardSpec, storyboardFrameAt, type StoryboardCrop, type StoryboardSpec } from '../lib/party/youtubeStoryboard';

interface SeekPreviewInput {
  /** Id do YouTube. Sem ele, não há quadros; o tempo aparece do mesmo jeito. */
  videoId: string | null;
  /** Falso (ex.: live) não busca quadros; o tempo continua aparecendo. */
  enabled: boolean;
  /** Duração da barra, em segundos. */
  duration: number;
}

export interface SeekPreview {
  onHover: (event: MouseEvent<HTMLDivElement>) => void;
  onHoverEnd: () => void;
  hover: ReactNode;
}

interface HoverState {
  time: number;
  left: number;
  crop: StoryboardCrop | null;
}

/** Miniatura e tempo ao passar o mouse na barra de tempo (quadros do storyboard do YouTube). */
export function useYouTubeSeekPreview({ videoId, enabled, duration }: SeekPreviewInput): SeekPreview {
  const [storyboard, setStoryboard] = useState<StoryboardSpec | null>(null);
  const [seekHover, setSeekHover] = useState<HoverState | null>(null);
  const [brokenSheets, setBrokenSheets] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    if (!enabled || !videoId) {
      setStoryboard(null);
      return;
    }
    let cancelled = false;
    void loadYouTubeStoryboard(videoId).then((spec) => {
      if (cancelled) return;
      setStoryboard(spec ? parseStoryboardSpec(spec) : null);
    });
    return () => {
      cancelled = true;
    };
  }, [videoId, enabled]);

  // Folha que não carrega: marca para não mostrar quadro quebrado.
  const hoverSheet = seekHover?.crop?.sheetUrl ?? '';
  useEffect(() => {
    if (!hoverSheet || brokenSheets.has(hoverSheet)) return;
    const image = new Image();
    image.onerror = () => {
      setBrokenSheets((current) => {
        if (current.has(hoverSheet)) return current;
        const next = new Set(current);
        next.add(hoverSheet);
        return next;
      });
    };
    image.src = hoverSheet;
  }, [hoverSheet, brokenSheets]);

  const hoverCrop = seekHover?.crop && !brokenSheets.has(seekHover.crop.sheetUrl) ? seekHover.crop : null;

  const onHover = (event: MouseEvent<HTMLDivElement>) => {
    if (duration <= 0) {
      setSeekHover(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const time = ratio * duration;
    const crop = !enabled || !storyboard ? null : storyboardFrameAt(storyboard, time, duration);
    const visible = crop && !brokenSheets.has(crop.sheetUrl) ? crop : null;
    const half = (visible?.width ?? 56) / 2;
    const left = Math.min(rect.width - half, Math.max(half, event.clientX - rect.left));
    setSeekHover({ time, left, crop: visible });
  };

  const hover = seekHover ? (
    <div
      aria-hidden
      className="pointer-events-none absolute bottom-full z-30 mb-2 flex -translate-x-1/2 flex-col items-center"
      style={{ left: seekHover.left }}
    >
      {hoverCrop && (
        <div
          className="overflow-hidden rounded-md border border-white/20 bg-black shadow-modal"
          style={{
            width: hoverCrop.width,
            height: hoverCrop.height,
            backgroundImage: `url("${hoverCrop.sheetUrl}")`,
            backgroundPosition: hoverCrop.backgroundPosition,
            backgroundSize: hoverCrop.backgroundSize,
            backgroundRepeat: 'no-repeat',
          }}
        />
      )}
      <span className="mt-1 rounded bg-black/80 px-2 py-0.5 text-label tabular-nums text-white">{formatClock(seekHover.time)}</span>
    </div>
  ) : null;

  return { onHover, onHoverEnd: () => setSeekHover(null), hover };
}
