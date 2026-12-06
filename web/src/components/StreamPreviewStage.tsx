import type { PeerInfo } from '../lib/types';
import type { StreamPreviewSnapshot } from '../lib/types';
import AvatarFace from './AvatarFace';
import ThumbLoader, { noteDecodedThumb, useThumbPhase } from './ThumbLoader';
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
  /** Clique abre a live. Falso deixa o cartaz visível, sem acrescentar ao palco. */
  opens?: boolean;
}

function viewersLine(viewerCount: number): string {
  if (viewerCount === 0) return 'ninguém assistindo ainda';
  return viewerCount === 1 ? '1 assistindo' : `${viewerCount} assistindo`;
}

function metaLine(preview: StreamPreviewSnapshot | null, viewerCount: number): string {
  const parts: string[] = [];
  if (preview?.fps != null && Number.isFinite(preview.fps)) parts.push(`${Math.round(preview.fps)} fps`);
  parts.push(viewersLine(viewerCount));
  return parts.join(' · ');
}

/**
 * Prévia de uma live que você ainda não abriu.
 * `card` é o cartaz da lista, no mesmo desenho das outras sessões.
 * `stage` mantém a miniatura num cartão nítido, no centro do palco.
 * Nos dois, o cartão inteiro é o botão de assistir.
 */
export default function StreamPreviewStage({
  peer,
  preview,
  viewerCount,
  onWatch,
  canWatch = true,
  layout = 'stage',
  watching = false,
  opens = true,
}: StreamPreviewStageProps) {
  const previewSrc = preview?.dataUrl;
  const { phase, onLoad, onError } = useThumbPhase(previewSrc);
  const actionable = canWatch && opens;
  if (layout === 'card') {
    const posterClass = `relative block aspect-video w-full overflow-hidden rounded-xl border border-line bg-gradient-to-br from-surface-container-highest to-surface-container-lowest text-left transition-[transform,box-shadow] duration-300 ease-out ${
      actionable ? 'cursor-pointer hover:-translate-y-1 hover:shadow-float focus-visible:-translate-y-1' : ''
    }`;
    const poster = (
      <>
        {previewSrc && phase !== 'failed' && (
          <img
            src={previewSrc}
            alt=""
            draggable={false}
            ref={(node) => noteDecodedThumb(node, onLoad)}
            onLoad={onLoad}
            onError={onError}
            className={`absolute inset-0 h-full w-full object-cover${phase === 'ready' ? '' : ' invisible'}`}
          />
        )}
        {phase === 'loading' && <ThumbLoader label="Carregando prévia" />}
        <span className="absolute left-2 top-2 z-10 flex items-center gap-1 rounded-full bg-black/75 px-2 py-0.5 text-caption font-semibold text-white">
          <span className="h-1.5 w-1.5 rounded-full bg-live" aria-hidden />
          AO VIVO
        </span>
        <span className="absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/85 to-transparent p-2 pt-6">
          <span className="flex items-center gap-2">
            <AvatarFace
              nickname={peer.nickname}
              avatarUrl={peer.avatarUrl}
              className="h-8 w-8 shrink-0 rounded-full ring-1 ring-white/50"
              initialsClassName="text-caption font-bold"
            />
            <span className="min-w-0">
              <span className="line-clamp-2 block text-label font-semibold text-white">{peer.nickname}</span>
              <span className="block text-caption text-white/70">{viewersLine(viewerCount)}</span>
            </span>
          </span>
        </span>
      </>
    );
    if (!actionable) {
      return (
        <div className={posterClass} aria-label={canWatch ? `${peer.nickname} está ao vivo` : `${peer.nickname} está transmitindo só no canal`}>
          {poster}
        </div>
      );
    }
    return (
      <button
        type="button"
        onClick={onWatch}
        aria-label={watching ? `Voltar para a live de ${peer.nickname}` : `Assistir a live de ${peer.nickname}`}
        className={posterClass}
      >
        {poster}
      </button>
    );
  }

  const cardClass = 'group relative w-full max-w-[480px] rounded-2xl border border-surface-border bg-surface-card shadow-modal overflow-hidden text-left animate-pop-in transition-colors duration-fast';
  const card = (
    <>
      <div className="relative aspect-video bg-surface-lowest">
        {previewSrc && phase !== 'failed' && (
          <img
            src={previewSrc}
            alt=""
            className={`absolute inset-0 h-full w-full object-cover${phase === 'ready' ? '' : ' invisible'}`}
            draggable={false}
            ref={(node) => noteDecodedThumb(node, onLoad)}
            onLoad={onLoad}
            onError={onError}
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-transparent" aria-hidden />
        {phase === 'loading' && <ThumbLoader label="Carregando prévia" />}
        {phase === 'failed' && (
          <div className="absolute inset-0 flex items-center justify-center">
            <AvatarFace
              nickname={peer.nickname}
              avatarUrl={peer.avatarUrl}
              className="w-16 h-16 rounded-full ring-2 ring-white/15"
              initialsClassName="text-title font-bold"
            />
          </div>
        )}
        <span className="absolute top-3 left-3 z-10 inline-flex items-center gap-2 rounded-lg bg-black/60 px-2 py-1 text-micro font-bold uppercase tracking-wider text-white">
          <span className="h-1.5 w-1.5 rounded-full bg-live" aria-hidden />
          Ao vivo
        </span>
        {actionable && phase !== 'loading' ? (
          <span
            aria-hidden
            className="absolute inset-0 m-auto flex h-16 w-16 items-center justify-center rounded-full bg-primary-container/95 text-on-primary shadow-float transition-transform duration-fast ease-out group-hover:scale-105"
          >
            <Icon name="play_arrow" size={28} />
          </span>
        ) : null}
      </div>
      <div className="flex items-center gap-3 px-4 py-3">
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
        {actionable ? (
          <span className="shrink-0 inline-flex h-10 items-center rounded-xl bg-primary-container px-4 text-body font-semibold text-on-primary transition-colors group-hover:bg-primary-container-hover">
            {watching ? 'Voltar' : 'Assistir'}
          </span>
        ) : null}
      </div>
    </>
  );
  const frame = actionable ? (
    <button
      type="button"
      onClick={onWatch}
      aria-label={watching ? `Voltar para a live de ${peer.nickname}` : `Assistir a live de ${peer.nickname}`}
      className={`${cardClass} cursor-pointer hover:border-line-strong`}
    >
      {card}
    </button>
  ) : (
    <div className={cardClass} aria-label={canWatch ? `${peer.nickname} está ao vivo` : `${peer.nickname} está transmitindo só no canal`}>
      {card}
    </div>
  );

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
