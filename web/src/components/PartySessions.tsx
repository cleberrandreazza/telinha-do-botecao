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

      <div className="mt-5 flex items-center gap-3">
        <h2 className="text-callout font-semibold text-on-surface">Sessões na sala</h2>
        {parties.length > 0 && (
          <span className="rounded-full bg-surface-container-highest px-3 py-0.5 text-caption font-semibold text-on-surface-variant">
            {parties.length} {parties.length === 1 ? 'aberta' : 'abertas'}
          </span>
        )}
      </div>

      {parties.length === 0 ? (
        <div className="mt-4 rounded-2xl border border-dashed border-line-strong px-6 py-10 text-center">
          <p className="text-body text-on-surface">Nenhuma sessão aberta.</p>
          <p className="mt-1 text-label text-on-surface-variant">Crie a primeira e a sala entra junto.</p>
        </div>
      ) : (
        <ul className="mt-4 flex flex-col gap-3">
          {parties.map((party) => {
            const position = expectedPosition(party, serverNow());
            return (
              <li
                key={party.partyId}
                className="flex items-center gap-4 rounded-2xl border border-line bg-surface-container px-4 py-3"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body font-semibold text-on-surface" title={party.source.title}>
                    {party.source.title}
                  </p>
                  <p className="mt-0.5 text-label text-on-surface-variant">
                    {party.byName} abriu · {party.participants.length} assistindo ·{' '}
                    {party.playing ? 'tocando' : 'pausado'} em {formatClock(position)}
                  </p>
                </div>
                <Button variant="primary" size="sm" onClick={() => onJoin(party.partyId)}>Entrar</Button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-auto pt-6 text-caption text-subtle">
        Quem entra depois numa sessão em andamento só assiste, no ponto em que ela está.
      </p>
    </div>
  );
}
