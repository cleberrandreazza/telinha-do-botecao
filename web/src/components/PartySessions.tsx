import { useEffect, useRef, useState } from 'react';
import { partyEventTitle } from '../lib/party/partyPoster';
import { DESKTOP_ONLY_PARTY_MESSAGE, partyBlockedHere } from '../lib/party/browserSupport';
import { DESKTOP_APP_DOWNLOAD_URL } from '../lib/desktopPrompt';
import { isTauriDesktop } from '../lib/utils';
import { currentDeviceCanRunDesktopApp, WINDOWS_ONLY_SESSION_MESSAGE } from '../lib/devicePlatform';
import { youtubeThumbSources } from '../lib/party/youtube';
import type { PartyState } from '../lib/party/partyTypes';
import PartyHeader from './PartyHeader';
import ThumbLoader, { THUMB_GIVE_UP_MS, type ThumbPhase } from './ThumbLoader';
import { AnimatePresence } from 'motion/react';
import { EndSessionDialog } from './PartySessionExit';
import Button from './ui/Button';
import IconButton from './ui/IconButton';
import Icon from './ui/Icon';

export function sessionArt(party: PartyState, slot: 'hero' | 'card'): string[] {
  const videoId = party.source.kind === 'youtube' ? party.source.videoId : undefined;
  const listed = youtubeThumbSources(party.poster, videoId, slot);
  if (slot === 'hero' && party.background) {
    return [party.background, ...listed.filter((url) => url !== party.background)];
  }
  if (listed.length) return listed;
  return party.background ? [party.background] : [];
}

/** Quadro cinza de 120 px que o YouTube devolve no lugar de uma capa que ainda não existe. */
const YOUTUBE_FRAME = /(?:i\.ytimg\.com|img\.youtube\.com)\/vi\//;
const REAL_THUMB_MIN = 320;

function youtubePlaceholderFrame(src: string, width: number): boolean {
  return width > 0 && width < REAL_THUMB_MIN && YOUTUBE_FRAME.test(src);
}

export function PartyThumb({
  sources,
  className,
  loaderClassName = '',
}: {
  sources: string[];
  className: string;
  /** Quando um véu cobre o cartão (o destaque), o giro precisa ficar por cima dele. */
  loaderClassName?: string;
}) {
  const listKey = sources.join('\n');
  const [index, setIndex] = useState(0);
  const [phase, setPhase] = useState<ThumbPhase>(sources.length ? 'loading' : 'failed');
  const [tracked, setTracked] = useState(listKey);
  const settled = useRef('');
  if (tracked !== listKey) {
    settled.current = '';
    setTracked(listKey);
    setIndex(0);
    setPhase(sources.length ? 'loading' : 'failed');
  }

  const src = sources[index];
  const showImage = Boolean(src) && phase !== 'failed';

  const settle = (width: number) => {
    if (!src || settled.current === src) return;
    settled.current = src;
    const tiny = width > 0 && width < REAL_THUMB_MIN;
    if ((tiny || width === 0) && index + 1 < sources.length) {
      setIndex((current) => current + 1);
      return;
    }
    // A marca cinza do YouTube não é capa: o cartão fica quieto, sem girar.
    if (width === 0 || youtubePlaceholderFrame(src, width)) {
      setPhase('failed');
      return;
    }
    setPhase('ready');
  };

  useEffect(() => {
    if (phase !== 'loading') return;
    const timer = window.setTimeout(() => {
      setPhase((current) => (current === 'loading' ? 'failed' : current));
    }, THUMB_GIVE_UP_MS);
    return () => window.clearTimeout(timer);
  }, [phase, listKey]);

  if (!showImage && phase !== 'loading') return null;

  return (
    <>
      {showImage && src && (
        <img
          key={src}
          src={src}
          alt=""
          referrerPolicy="no-referrer"
          className={`${className}${phase === 'ready' ? '' : ' invisible'}`}
          ref={(node) => {
            if (node?.complete && node.naturalWidth > 0) settle(node.naturalWidth);
          }}
          onLoad={(event) => settle(event.currentTarget.naturalWidth)}
          onError={() => settle(0)}
        />
      )}
      {phase === 'loading' && <ThumbLoader label="Carregando capa" className={loaderClassName} />}
    </>
  );
}

interface PartySessionsProps {
  parties: PartyState[];
  onBack: () => void;
  onCreate: () => void;
  onJoin: (partyId: string) => void;
  /** Quem pode encerrar vê o botão em cada sessão. */
  canEnd: (party: PartyState) => boolean;
  onEnd: (partyId: string) => void;
  myPeerId: string;
  /** App desktop? No navegador, sessões de torrent ficam bloqueadas. */
  desktop?: boolean;
  /** Dentro da Room, que já tem a barra da janela. */
  embeddedInRoom?: boolean;
}

/** Sessões abertas na sala: entrar numa ou criar outra. */
export default function PartySessions({ parties, onBack, onCreate, onJoin, canEnd, onEnd, myPeerId, desktop = isTauriDesktop(), embeddedInRoom = false }: PartySessionsProps) {
  /** Só Windows de PC tem o app para baixar; fora disso a sessão de torrent não abre e o botão some. */
  const canDownloadApp = !desktop && currentDeviceCanRunDesktopApp();
  const blockedMessage = canDownloadApp ? DESKTOP_ONLY_PARTY_MESSAGE : WINDOWS_ONLY_SESSION_MESSAGE;
  // A mais assistida vai para o destaque e não se repete na lista de baixo.
  const [featured, ...others] = [...parties].sort((x, y) => y.participants.length - x.participants.length);
  const [endingId, setEndingId] = useState<string | null>(null);
  const ending = parties.find((party) => party.partyId === endingId && canEnd(party));
  return (
    <div className="relative h-full w-full">
    <AnimatePresence>
      {ending && (
        <EndSessionDialog
          count={ending.participants.length}
          inside={ending.participants.includes(myPeerId)}
          onCancel={() => setEndingId(null)}
          onConfirm={() => {
            setEndingId(null);
            onEnd(ending.partyId);
          }}
        />
      )}
    </AnimatePresence>
    <div className="flex h-full w-full flex-col overflow-auto px-6 pb-6 md:px-10">
      <PartyHeader embeddedInRoom={embeddedInRoom} backTo="Home" onBack={onBack} trail={['Home']} title="Watch party" showControls={false}>
        {/* Abaixo de sm (celular estreito) sobra só o ícone: o título "Watch party" não pode ser cortado. */}
        <Button variant="primary" icon="add" aria-label="Criar nova sessão" onClick={onCreate} className="max-sm:px-2.5">
          <span className="hidden sm:inline">Criar nova sessão</span>
        </Button>
      </PartyHeader>

      {featured && (() => {
        return (
          <section className="relative mt-5 flex aspect-video max-h-[62vh] max-md:aspect-auto max-md:max-h-none max-md:min-h-[50vw] max-md:p-6 [@media(max-height:499.98px)]:aspect-auto [@media(max-height:499.98px)]:max-h-none [@media(max-height:499.98px)]:p-6 w-full shrink-0 flex-col justify-end overflow-hidden rounded-3xl bg-gradient-to-br from-primary-container/80 via-surface-container-high to-surface-container-lowest p-8 md:p-10">
            <PartyThumb
              key={`${featured.partyId}:hero`}
              sources={sessionArt(featured, 'hero')}
              loaderClassName="z-10"
              className="absolute inset-0 h-full w-full origin-center animate-slow-zoom object-cover will-change-transform"
            />
            <div className="absolute inset-0 bg-gradient-to-r from-background/90 via-background/70 to-background/25" />
            <div className="relative z-20 max-w-xl">
              <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-variant">Em destaque na sala</p>
              <h2 className="mt-2 break-words text-hero font-bold text-on-surface">{partyEventTitle(featured)}</h2>
              <p className="mt-2 text-label text-on-surface-variant">
                {featured.byName} abriu · {featured.participants.length} assistindo
              </p>
              {partyBlockedHere(featured.source, desktop) ? (
                <div className="mt-6">
                  <p className="flex items-center gap-2 text-label font-semibold text-on-surface">
                    <Icon name="lock" size={16} />
                    {blockedMessage}
                  </p>
                  {canDownloadApp && (
                    <Button variant="primary" size="lg" icon="download" className="mt-3 rounded-full px-8" onClick={() => window.open(DESKTOP_APP_DOWNLOAD_URL, '_blank', 'noopener')}>
                      Baixar o app desktop
                    </Button>
                  )}
                </div>
              ) : (
                <Button variant="primary" size="lg" icon="play_arrow" className="mt-6 rounded-full px-8" onClick={() => onJoin(featured.partyId)}>
                  Entrar na sessão
                </Button>
              )}
              {canEnd(featured) && (
                <Button variant="danger" size="lg" icon="stop_circle" className="ml-3 mt-3 rounded-full px-6" onClick={() => setEndingId(featured.partyId)}>
                  Encerrar
                </Button>
              )}
            </div>
          </section>
        );
      })()}

      {(parties.length === 0 || others.length > 0) && (
      <div className="mt-8 flex items-center gap-3">
        <h2 className="text-callout font-semibold text-on-surface">{featured ? 'Outras sessões' : 'Sessões na sala'}</h2>
        {others.length > 0 && (
          <span className="rounded-full bg-surface-container-highest px-3 py-0.5 text-caption font-semibold text-on-surface-variant">
            {others.length}
          </span>
        )}
      </div>
      )}

      {parties.length === 0 ? (
        <div className="mt-4 rounded-3xl border border-dashed border-line-strong px-6 py-14 text-center">
          <p className="text-callout font-semibold text-on-surface">Nenhuma sessão aberta.</p>
          <p className="mt-1 text-label text-on-surface-variant">Use “Criar nova sessão” no topo; quem estiver na sala pode entrar junto.</p>
        </div>
      ) : others.length > 0 && (
        <ul className="mt-3 columns-2 gap-3 sm:columns-3 lg:columns-4 xl:columns-5">
          {others.map((party) => {
            const blocked = partyBlockedHere(party.source, desktop);
            return (
            <li key={party.partyId} className="relative mb-3 break-inside-avoid">
              <button
                type="button"
                aria-disabled={blocked || undefined}
                onClick={() => { if (!blocked) onJoin(party.partyId); }}
                aria-label={blocked ? `${partyEventTitle(party)} — ${blockedMessage}` : partyEventTitle(party)}
                className={`relative block aspect-video w-full overflow-hidden rounded-xl border border-line bg-gradient-to-br from-surface-container-highest to-surface-container-lowest text-left transition-[transform,box-shadow] duration-300 ease-out ${blocked ? 'cursor-not-allowed' : 'hover:-translate-y-1 hover:shadow-float focus-visible:-translate-y-1'}`}
              >
                <PartyThumb
                  key={`${party.partyId}:card`}
                  sources={sessionArt(party, 'card')}
                  className={`absolute inset-0 h-full w-full object-cover ${blocked ? 'opacity-40 grayscale' : ''}`}
                />
                {blocked && (
                  <span className="absolute left-2 top-2 z-10 flex items-center gap-1 whitespace-nowrap rounded-full bg-black/75 px-2 py-0.5 text-caption font-semibold text-white">
                    <Icon name="lock" size={12} />
                    {canDownloadApp ? 'Só no app desktop' : 'Só no Windows'}
                  </span>
                )}
                <span className="absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/85 to-transparent p-2 pt-6">
                  <span className="line-clamp-2 block text-label font-semibold text-white">{partyEventTitle(party)}</span>
                  <span className="block text-caption text-white/70">{party.participants.length} assistindo</span>
                </span>
              </button>
              {canEnd(party) && (
                <span className="absolute right-2 top-2 z-20">
                <IconButton
                  icon="close"
                  label={`Encerrar ${partyEventTitle(party)}`}
                  size="sm"
                  className="bg-black/75 text-white"
                  onClick={() => setEndingId(party.partyId)}
                />
                </span>
              )}
            </li>
            );
          })}
        </ul>
      )}
    </div>
    </div>
  );
}
