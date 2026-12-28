import type { PartyState } from '../lib/party/partyTypes';
import type { StageView } from '../lib/stageMode';
import Icon from './ui/Icon';

interface StageHomeProps {
  liveCount: number;
  /** Já há live aberta no palco: o cartão volta direto para ela. Sem nenhuma, abre a primeira da lista. */
  hasOpenLive: boolean;
  parties: PartyState[];
  /** A pessoa já está numa sessão. O cartão abre a lista mesmo assim. */
  inParty: boolean;
  onOpen: (view: Exclude<StageView, 'home'>) => void;
  hasParty: boolean;
}

/** Ao entrar na sala o palco lista o que dá para fazer. Cada cartão abre um modo. */
export default function StageHome({
  liveCount,
  hasOpenLive,
  parties,
  inParty,
  onOpen,
  hasParty,
}: StageHomeProps) {
  return (
    <div className="flex h-full w-full flex-col overflow-auto px-6 pb-6 pt-8 md:px-10">
      <h1 className="text-title font-semibold text-on-surface">O que vamos fazer?</h1>
      <p className="mt-1 text-body text-on-surface-variant">
        Escolha o que a sala vai usar no palco. Dá para trocar a qualquer momento.
      </p>
      <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2">
        <button
          type="button"
          disabled={!hasOpenLive && liveCount === 0}
          onClick={() => onOpen(hasOpenLive ? 'watch' : 'lives')}
          className="flex gap-4 rounded-2xl border border-line bg-surface-container p-5 text-left transition-colors duration-quick hover:border-line-strong hover:bg-surface-container-high disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-line disabled:hover:bg-surface-container"
        >
          <span className="grid h-14 w-14 shrink-0 place-items-center rounded-xl bg-surface-container-highest">
            <Icon name="screen_share" size={26} />
          </span>
          <span className="min-w-0">
            <span className="block text-callout font-semibold text-on-surface">Lives</span>
            <span className="mt-1 line-clamp-2 block min-h-[2lh] text-label text-on-surface-variant">
              Assista às transmissões de quem está na sala.
            </span>
            <span
              className={`mt-3 inline-block rounded-full px-3 py-1 text-caption font-semibold ${
                liveCount > 0 ? 'bg-primary/15 text-primary' : 'bg-surface-container-highest text-on-surface-variant'
              }`}
            >
              {liveCount > 0 ? `${liveCount} ao vivo agora` : 'Nenhuma live agora'}
            </span>
          </span>
        </button>

        <button
          type="button"
          onClick={() => onOpen('party')}
          className="flex gap-4 rounded-2xl border border-line bg-surface-container p-5 text-left transition-colors duration-quick hover:border-line-strong hover:bg-surface-container-high"
        >
          <span className="grid h-14 w-14 shrink-0 place-items-center rounded-xl bg-surface-container-highest">
            <Icon name="theaters" size={26} />
          </span>
          <span className="min-w-0">
            <span className="block text-callout font-semibold text-on-surface">Watch party</span>
            <span className="mt-1 line-clamp-2 block min-h-[2lh] text-label text-on-surface-variant">
              Escolham um filme e assistam juntos, em sincronia.
            </span>
            <span
              className={`mt-3 inline-block rounded-full px-3 py-1 text-caption font-semibold ${
                hasParty ? 'bg-primary/15 text-primary' : 'bg-surface-container-highest text-on-surface-variant'
              }`}
            >
              {inParty
                ? 'Você está numa sessão'
                : parties.length > 0
                  ? `${parties.length} ${parties.length === 1 ? 'sessão aberta' : 'sessões abertas'}`
                  : 'Nenhuma sessão aberta'}
            </span>
          </span>
        </button>
      </div>
    </div>
  );
}
