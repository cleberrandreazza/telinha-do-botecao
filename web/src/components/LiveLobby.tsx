import type { PeerInfo, StreamPreviewSnapshot } from '../lib/types';
import { splitLiveLobby } from '../lib/liveLobby';
import AvatarFace from './AvatarFace';
import PartyHeader from './PartyHeader';
import StreamPreviewStage from './StreamPreviewStage';
import ThumbLoader, { noteDecodedThumb, useThumbPhase } from './ThumbLoader';
import Button from './ui/Button';

export interface LobbyLive {
  peer: PeerInfo;
  preview: StreamPreviewSnapshot | null;
  viewerCount: number;
}

interface LiveLobbyProps {
  lives: LobbyLive[];
  onWatch: (peerId: string) => void;
  onBack: () => void;
  /** Lives que você já assiste (no mini player): o botão volta para elas. */
  watchingIds?: readonly string[];
}

function viewers(count: number): string {
  if (count === 0) return 'ninguém assistindo ainda';
  return count === 1 ? '1 assistindo' : `${count} assistindo`;
}

/** Prévia do destaque. Gira até o quadro chegar; se falhar, fica só o fundo do cartão. */
function LivePreviewCover({ src }: { src: string | undefined }) {
  const { phase, onLoad, onError } = useThumbPhase(src);
  return (
    <>
      {src && phase !== 'failed' && (
        <img
          src={src}
          alt=""
          draggable={false}
          ref={(node) => noteDecodedThumb(node, onLoad)}
          onLoad={onLoad}
          onError={onError}
          className={`absolute inset-0 h-full w-full animate-slow-zoom object-cover${phase === 'ready' ? '' : ' invisible'}`}
        />
      )}
      {phase === 'loading' && <ThumbLoader label="Carregando prévia" className="z-10" />}
    </>
  );
}

/** Lives da sala no mesmo padrão da watch party: a mais assistida em destaque e as outras abaixo, sem repetir. */
export default function LiveLobby({ lives, onWatch, onBack, watchingIds = [] }: LiveLobbyProps) {
  const { featured, rest } = splitLiveLobby(lives);
  return (
    <div className="flex h-full w-full flex-col overflow-auto px-6 pb-6 md:px-10">
      <PartyHeader embeddedInRoom backTo="Home" onBack={onBack} trail={['Home']} title="Lives" />

      {featured && (
        <section className="relative mt-5 flex aspect-video max-h-[62vh] max-md:aspect-auto max-md:max-h-none max-md:min-h-[50vw] max-md:p-6 [@media(max-height:499.98px)]:aspect-auto [@media(max-height:499.98px)]:max-h-none [@media(max-height:499.98px)]:p-6 w-full shrink-0 flex-col justify-end overflow-hidden rounded-3xl bg-gradient-to-br from-primary-container/60 via-surface-container-high to-surface-container-lowest p-8 md:p-10">
          <LivePreviewCover key={`${featured.peer.id}:hero`} src={featured.preview?.dataUrl} />
          <div className="absolute inset-0 bg-gradient-to-r from-background/90 via-background/60 to-background/10" />
          <div className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-background/80 to-transparent" />
          <div className="relative z-20 max-w-xl">
            <p className="inline-flex items-center gap-2 text-caption font-semibold uppercase tracking-wide text-on-surface-variant">
              <span className="h-2 w-2 rounded-full bg-live" aria-hidden />
              Ao vivo · em destaque na sala
            </p>
            <div className="mt-3 flex items-center gap-3">
              <AvatarFace
                nickname={featured.peer.nickname}
                avatarUrl={featured.peer.avatarUrl}
                className="h-12 w-12 shrink-0 rounded-full ring-2 ring-white/20"
                initialsClassName="text-callout font-bold"
              />
              <h2 className="min-w-0 truncate text-hero font-bold text-on-surface">{featured.peer.nickname}</h2>
            </div>
            <p className="mt-2 text-body text-on-surface-variant">{viewers(featured.viewerCount)}</p>
            <Button variant="primary" size="lg" icon="play_arrow" className="mt-6 rounded-full px-8" onClick={() => onWatch(featured.peer.id)}>
              {watchingIds.includes(featured.peer.id) ? 'Assistindo · voltar' : 'Assistir'}
            </Button>
          </div>
        </section>
      )}

      {rest.length > 0 && (
        <>
          <div className="mt-8 flex items-center gap-3">
            <h2 className="text-callout font-semibold text-on-surface">Outras lives</h2>
            <span className="rounded-full bg-surface-container-highest px-3 py-0.5 text-caption font-semibold text-on-surface-variant">{rest.length}</span>
          </div>
          <ul className="mt-3 columns-2 gap-3 sm:columns-3 lg:columns-4 xl:columns-5">
            {rest.map((live) => (
              <li key={live.peer.id} className="mb-3 break-inside-avoid">
                <StreamPreviewStage
                  layout="card"
                  peer={live.peer}
                  preview={live.preview}
                  viewerCount={live.viewerCount}
                  watching={watchingIds.includes(live.peer.id)}
                  onWatch={() => onWatch(live.peer.id)}
                />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
