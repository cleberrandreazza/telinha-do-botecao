import type { PeerInfo } from '../lib/types';
import type { StreamPreviewSnapshot } from '../lib/types';
import AvatarFace from './AvatarFace';
import Icon from './ui/Icon';

interface StreamPreviewStageProps {
  peer: PeerInfo;
  preview: StreamPreviewSnapshot | null;
  /** Quantas pessoas já assistem esta live. */
  viewerCount: number;
  onWatch: () => void;
  /** Live só do canal: quem está fora não recebe o botão de assistir. */
  canWatch?: boolean;
  /** `card` entra numa lista; `stage` ocupa o palco inteiro. */
  layout?: 'stage' | 'card';
  /** Você já assiste esta live (ela está no mini player): o cartão volta para ela. */
  watching?: boolean;
}

function metaLine(preview: StreamPreviewSnapshot | null, viewerCount: number): string {
  const parts: string[] = [];
  if (preview?.fps != null && Number.isFinite(preview.fps)) parts.push(`${Math.round(preview.fps)} fps`);
  parts.push(viewerCount === 0 ? 'ninguém assistindo ainda' : viewerCount === 1 ? '1 assistindo' : `${viewerCount} assistindo`);
  return parts.join(' · ');
}

/**
 * Prévia de uma live que você ainda não abriu. A miniatura (320×180) fica num
 * cartão no tamanho em que continua nítida, em vez de esticada no palco todo.
 * O cartão inteiro é o botão de assistir.
 */
export default function StreamPreviewStage({
  peer,
  preview,
  viewerCount,
  onWatch,
  canWatch = true,
  layout = 'stage',
  watching = false,
}: StreamPreviewStageProps) {
  const cardClass = `group relative w-full rounded-2xl border border-surface-border bg-surface-card shadow-modal overflow-hidden text-left animate-pop-in transition-colors duration-fast ${
    layout === 'stage' ? 'max-w-[480px]' : ''
  }`;
  const card = (
    <>
      <div className="relative aspect-video bg-surface-lowest">
        {preview?.dataUrl ? (
          <img src={preview.dataUrl} alt="" className="absolute inset-0 h-full w-full object-cover" draggable={false} />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center">
            <AvatarFace
              nickname={peer.nickname}
              avatarUrl={peer.avatarUrl}
              className="w-16 h-16 rounded-full ring-2 ring-white/15"
              initialsClassName="text-title font-bold"
            />
          </div>
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-transparent" aria-hidden />
        <span className="absolute top-3 left-3 inline-flex items-center gap-1.5 rounded-lg bg-black/60 px-2 py-1 text-micro font-bold uppercase tracking-wider text-white">
          <span className="h-1.5 w-1.5 rounded-full bg-live" aria-hidden />
          Ao vivo
        </span>
        {canWatch ? (
          <span
            aria-hidden
            className="absolute inset-0 m-auto flex h-16 w-16 items-center justify-center rounded-full bg-primary-container/95 text-on-primary shadow-float transition-transform duration-fast ease-out group-hover:scale-105"
          >
            <Icon name="play_arrow" size={28} />
          </span>
        ) : null}
      </div>
      <div className="flex items-center gap-3 px-4 py-3.5">
        <AvatarFace
          nickname={peer.nickname}
          avatarUrl={peer.avatarUrl}
          className="w-10 h-10 shrink-0 rounded-full"
          initialsClassName="text-body font-bold"
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-callout font-semibold text-on-surface">{peer.nickname} está transmitindo</span>
          <span className="truncate font-label-mono text-caption text-on-surface-variant">{metaLine(preview, viewerCount)}</span>
        </span>
        {canWatch ? (
          <span className="shrink-0 inline-flex h-10 items-center rounded-xl bg-primary-container px-4 text-body font-semibold text-on-primary transition-colors group-hover:bg-primary-container-hover">
            {watching ? 'Voltar' : 'Assistir'}
          </span>
        ) : null}
      </div>
    </>
  );
  const frame = canWatch ? (
    <button
      type="button"
      onClick={onWatch}
      aria-label={watching ? `Voltar para a live de ${peer.nickname}` : `Assistir a live de ${peer.nickname}`}
      className={`${cardClass} cursor-pointer hover:border-line-strong`}
    >
      {card}
    </button>
  ) : (
    <div className={cardClass} aria-label={`${peer.nickname} está transmitindo só no canal`}>
      {card}
    </div>
  );

  if (layout === 'card') return frame;

  return (
    <div className="relative h-full w-full min-h-0 overflow-hidden bg-background flex items-center justify-center p-6">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_60%_55%_at_50%_45%,rgba(16,185,129,0.07),transparent)]"
      />
      {frame}
    </div>
  );
}
