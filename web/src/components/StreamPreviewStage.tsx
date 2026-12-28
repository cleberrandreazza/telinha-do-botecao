import type { PeerInfo } from '../lib/types';
import type { StreamPreviewSnapshot } from '../lib/types';
import ThumbLoader, { noteDecodedThumb, useThumbPhase } from './ThumbLoader';

interface StreamPreviewStageProps {
  peer: PeerInfo;
  preview: StreamPreviewSnapshot | null;
  /** Quantas pessoas já assistem esta live. */
  viewerCount: number;
  onWatch: () => void;
  /** Live só do canal: quem está fora não recebe o botão de assistir. */
  canWatch?: boolean;
  /** Você já assiste esta live (ela está no mini player): o cartão volta para ela. */
  watching?: boolean;
  /** Clique abre a live. Falso deixa o cartaz visível, sem acrescentar ao palco. */
  opens?: boolean;
}

function viewersLine(viewerCount: number): string {
  if (viewerCount === 0) return 'ninguém assistindo ainda';
  return viewerCount === 1 ? '1 assistindo' : `${viewerCount} assistindo`;
}

/**
 * Prévia de uma live que você ainda não abriu.
 * Cartão da live na lista (menu do palco e tela de escolha): imagem, nome e público embaixo.
 * O cartão inteiro é o botão de assistir.
 */
export default function StreamPreviewStage({
  peer,
  preview,
  viewerCount,
  onWatch,
  canWatch = true,
  watching = false,
  opens = true,
}: StreamPreviewStageProps) {
  const previewSrc = preview?.dataUrl;
  const { phase, onLoad, onError } = useThumbPhase(previewSrc);
  const actionable = canWatch && opens;

  const poster = (
    <>
      <span className="relative block aspect-video w-full overflow-hidden rounded-xl bg-gradient-to-br from-surface-container-highest to-surface-container-lowest">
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
        {actionable && (
          <span
            aria-hidden
            className="absolute inset-0 z-10 grid place-items-center bg-black/55 text-label font-semibold text-white opacity-0 transition-opacity duration-fast group-hover/card:opacity-100 group-focus-visible/card:opacity-100"
          >
            {watching ? 'Voltar para a live' : '+ Assistir'}
          </span>
        )}
      </span>
      <span className="mt-1.5 block truncate text-label font-semibold text-on-surface">{peer.nickname || 'Anônimo'}</span>
      <span className="block text-caption text-on-surface-variant">{viewersLine(viewerCount)}</span>
    </>
  );
  if (!actionable) {
    return (
      <div className="block w-full text-left" aria-label={canWatch ? `${peer.nickname} está ao vivo` : `${peer.nickname} está transmitindo só no canal`}>
        {poster}
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={onWatch}
      aria-label={watching ? `Voltar para a live de ${peer.nickname}` : `Assistir a live de ${peer.nickname}`}
      className="group/card block w-full cursor-pointer rounded-xl text-left"
    >
      {poster}
    </button>
  );
}
