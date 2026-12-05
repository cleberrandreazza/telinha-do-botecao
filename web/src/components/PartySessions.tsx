import { useRef, useState } from 'react';
import { useEnterAnimation, type EnterDirection } from '../lib/motion';
import { partyEventTitle } from '../lib/party/partyPoster';
import { DESKTOP_ONLY_PARTY_MESSAGE, partyBlockedHere } from '../lib/party/browserSupport';
import { DESKTOP_APP_DOWNLOAD_URL } from '../lib/desktopPrompt';
import { isTauriDesktop } from '../lib/utils';
import { youtubeThumbSources } from '../lib/party/youtube';
import type { PartyState } from '../lib/party/partyTypes';
import PartyHeader from './PartyHeader';
import Button from './ui/Button';
import Icon from './ui/Icon';
import ScrollRail from './ui/ScrollRail';

export function sessionArt(party: PartyState, slot: 'hero' | 'card'): string[] {
  const videoId = party.source.kind === 'youtube' ? party.source.videoId : undefined;
  const listed = youtubeThumbSources(party.poster, videoId, slot);
  if (slot === 'hero' && party.background) {
    return [party.background, ...listed.filter((url) => url !== party.background)];
  }
  if (listed.length) return listed;
  return party.background ? [party.background] : [];
}

export function PartyThumb({ sources, className }: { sources: string[]; className: string }) {
  const [index, setIndex] = useState(0);
  const src = sources[index];
  if (!src) return null;
  // Todas as opções falharam: some, em vez de mostrar a imagem quebrada.
  return (
    <img
      src={src}
      alt=""
      referrerPolicy="no-referrer"
      className={className}
      onLoad={(event) => {
        const width = event.currentTarget.naturalWidth;
        if (width > 0 && width < 320 && index + 1 < sources.length) setIndex((current) => current + 1);
      }}
      onError={() => setIndex((current) => current + 1)}
    />
  );
}

interface PartySessionsProps {
  parties: PartyState[];
  onBack: () => void;
  onCreate: () => void;
  onJoin: (partyId: string) => void;
  /** De onde a tela entra: voltando da nova sessão, ela vem pela esquerda. */
  enter?: EnterDirection;
  /** App desktop? No navegador, sessões de torrent ficam bloqueadas. */
  desktop?: boolean;
}

/** Sessões abertas na sala: entrar numa ou criar outra. */
export default function PartySessions({ parties, onBack, onCreate, onJoin, enter = 'up', desktop = isTauriDesktop() }: PartySessionsProps) {
  const root = useRef<HTMLDivElement>(null);
  useEnterAnimation(root, [], true, enter);
  // A mais assistida vai para o destaque e não se repete na lista de baixo.
  const [featured, ...others] = [...parties].sort((x, y) => y.participants.length - x.participants.length);
  return (
    <div ref={root} className="flex h-full w-full flex-col overflow-auto px-6 pb-6 pt-8 md:px-10">
      <PartyHeader backTo="Palco" onBack={onBack} trail={['Palco']} title="Watch party">
        <Button variant="primary" icon="add" onClick={onCreate}>Criar nova sessão</Button>
      </PartyHeader>

      {featured && (() => {
        return (
          <section className="relative mt-5 flex aspect-video max-h-[62vh] w-full flex-col justify-end overflow-hidden rounded-3xl bg-gradient-to-br from-primary-container/80 via-surface-container-high to-surface-container-lowest p-8 md:p-10">
            <PartyThumb
              key={`${featured.partyId}:hero`}
              sources={sessionArt(featured, 'hero')}
              className="absolute inset-0 h-full w-full origin-center animate-slow-zoom object-cover will-change-transform"
            />
            <div className="absolute inset-0 bg-gradient-to-r from-background/90 via-background/70 to-background/25" />
            <div className="relative max-w-xl">
              <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-variant">Em destaque na sala</p>
              <h2 className="mt-2 break-words text-hero font-bold text-on-surface">{partyEventTitle(featured)}</h2>
              <p className="mt-2 text-label text-on-surface-variant">
                {featured.byName} abriu · {featured.participants.length} assistindo
              </p>
              {partyBlockedHere(featured.source, desktop) ? (
                <div className="mt-6">
                  <p className="flex items-center gap-2 text-label font-semibold text-on-surface">
                    <Icon name="lock" size={16} />
                    {DESKTOP_ONLY_PARTY_MESSAGE}
                  </p>
                  <Button variant="primary" size="lg" icon="download" className="mt-3 rounded-full px-8" onClick={() => window.open(DESKTOP_APP_DOWNLOAD_URL, '_blank', 'noopener')}>
                    Baixar o app desktop
                  </Button>
                </div>
              ) : (
                <Button variant="primary" size="lg" icon="play_arrow" className="mt-6 rounded-full px-8" onClick={() => onJoin(featured.partyId)}>
                  Entrar na sessão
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
        <ScrollRail
          label="Outras sessões"
          count={others.length}
          className="-mx-6 -mb-4 mt-1 md:-mx-10"
          trackClassName="scroll-px-6 gap-3 px-6 pb-7 pt-3 md:scroll-px-10 md:px-10"
          arrowLeft="left-6 md:left-10"
          arrowRight="right-6 md:right-10"
          arrowTop="top-[45%]"
        >
          {others.map((party) => {
            const portrait = party.source.kind !== 'youtube' && Boolean(party.poster);
            const blocked = partyBlockedHere(party.source, desktop);
            return (
            <li key={party.partyId} className={portrait ? 'w-36 shrink-0' : 'w-64 shrink-0'}>
              <button
                type="button"
                aria-disabled={blocked || undefined}
                onClick={() => { if (!blocked) onJoin(party.partyId); }}
                aria-label={blocked ? `${partyEventTitle(party)} — ${DESKTOP_ONLY_PARTY_MESSAGE}` : partyEventTitle(party)}
                className={`relative block w-full overflow-hidden rounded-xl border border-line bg-gradient-to-br from-surface-container-highest to-surface-container-lowest text-left transition-[transform,box-shadow] duration-300 ease-out ${blocked ? 'cursor-not-allowed' : 'hover:-translate-y-1 hover:shadow-float focus-visible:-translate-y-1'} ${portrait ? 'aspect-[2/3]' : 'aspect-video'}`}
              >
                <PartyThumb
                  key={`${party.partyId}:card`}
                  sources={sessionArt(party, 'card')}
                  className={`absolute inset-0 h-full w-full object-cover ${blocked ? 'opacity-40 grayscale' : ''}`}
                />
                {blocked && (
                  <span className="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-black/75 px-2 py-0.5 text-caption font-semibold text-white">
                    <Icon name="lock" size={12} />
                    Só no app desktop
                  </span>
                )}
                <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent p-2 pt-6">
                  <span className="line-clamp-2 block text-label font-semibold text-white">{partyEventTitle(party)}</span>
                  <span className="block text-caption text-white/70">{party.participants.length} assistindo</span>
                </span>
              </button>
            </li>
            );
          })}
        </ScrollRail>
      )}
    </div>
  );
}
