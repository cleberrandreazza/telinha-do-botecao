import { formatClock, expectedPosition } from '../lib/party/partyClock';
import type { PartyState } from '../lib/party/partyTypes';
import Button from './ui/Button';

interface PartySessionsProps {
  parties: PartyState[];
  serverNow: () => number;
  onBack: () => void;
  onCreate: () => void;
  onJoin: (partyId: string) => void;
}

/** Sessões abertas na sala: entrar numa ou criar outra. */
export default function PartySessions({ parties, serverNow, onBack, onCreate, onJoin }: PartySessionsProps) {
  return (
    <div className="flex h-full w-full flex-col overflow-auto px-6 pb-6 pt-8 md:px-10">
      <div className="flex items-center gap-4">
        <button type="button" onClick={onBack} className="text-label text-on-surface-variant hover:text-on-surface">
          ← Palco
        </button>
        <h1 className="text-title font-semibold text-on-surface">Watch party</h1>
        <div className="flex-1" />
        <Button variant="primary" onClick={onCreate}>＋ Criar nova sessão</Button>
      </div>

      {parties.length > 0 && (() => {
        const featured = [...parties].sort((x, y) => y.participants.length - x.participants.length)[0];
        const position = expectedPosition(featured, serverNow());
        return (
          <section className="relative mt-5 overflow-hidden rounded-3xl bg-gradient-to-br from-primary-container/80 via-surface-container-high to-surface-container-lowest p-8 md:p-10">
            <div className="absolute inset-0 bg-gradient-to-r from-background/80 via-background/30 to-transparent" />
            <div className="relative max-w-xl">
              <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-variant">Em destaque na sala</p>
              <h2 className="mt-2 break-words text-hero font-bold text-on-surface">{featured.source.title}</h2>
              <p className="mt-2 text-label text-on-surface-variant">
                {featured.byName} abriu · {featured.participants.length} assistindo · {featured.playing ? 'tocando' : 'pausado'} em {formatClock(position)}
              </p>
              <button
                type="button"
                onClick={() => onJoin(featured.partyId)}
                className="mt-5 rounded-full bg-white px-7 py-2.5 text-body font-bold text-black transition-transform duration-quick hover:scale-[1.03]"
              >
                ▶ Entrar na sessão
              </button>
            </div>
          </section>
        );
      })()}

      <div className="mt-6 flex items-center gap-3">
        <h2 className="text-callout font-semibold text-on-surface">Sessões na sala</h2>
        {parties.length > 0 && (
          <span className="rounded-full bg-surface-container-highest px-3 py-0.5 text-caption font-semibold text-on-surface-variant">
            {parties.length} {parties.length === 1 ? 'aberta' : 'abertas'}
          </span>
        )}
      </div>

      {parties.length === 0 ? (
        <div className="mt-4 rounded-3xl border border-dashed border-line-strong px-6 py-14 text-center">
          <p className="text-callout font-semibold text-on-surface">Nenhuma sessão aberta.</p>
          <p className="mt-1 text-label text-on-surface-variant">Crie a primeira e a sala entra junto.</p>
          <div className="mt-5 flex justify-center">
            <button type="button" onClick={onCreate} className="rounded-full bg-white px-6 py-2.5 text-body font-bold text-black">＋ Criar nova sessão</button>
          </div>
        </div>
      ) : (
        <ul className="mt-3 flex gap-3 overflow-x-auto pb-2">
          {parties.map((party) => (
            <li key={party.partyId} className="w-44 shrink-0">
              <button
                type="button"
                onClick={() => onJoin(party.partyId)}
                title={party.source.title}
                className="relative block aspect-[2/3] w-full overflow-hidden rounded-xl border border-line bg-gradient-to-br from-surface-container-highest to-surface-container-lowest text-left transition-transform duration-quick hover:scale-[1.04]"
              >
                <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent p-3 pt-10">
                  <span className="line-clamp-2 block text-label font-semibold text-white">{party.source.title}</span>
                  <span className="block text-caption text-white/70">{party.participants.length} assistindo</span>
                </span>
              </button>
            </li>
          ))}
          <li className="w-44 shrink-0">
            <button
              type="button"
              onClick={onCreate}
              className="grid aspect-[2/3] w-full place-items-center rounded-xl border-2 border-dashed border-line-strong text-label font-semibold text-on-surface-variant hover:text-on-surface"
            >
              ＋ Criar nova sessão
            </button>
          </li>
        </ul>
      )}
      <p className="mt-auto pt-6 text-caption text-subtle">
        Quem entra depois numa sessão em andamento só assiste, no ponto em que ela está.
      </p>
    </div>
  );
}
