import { useState } from 'react';
import Button from './ui/Button';
import Icon from './ui/Icon';

/** O que o dono pode fazer com esta pessoa. Sem nenhum dos dois, o menu não aparece. */
export interface KickTargets {
  /** Dono da sala: pode tirar da sala. */
  room: boolean;
  /** Sessão de watch party criada por mim em que a pessoa está. */
  party: { partyId: string; label: string } | null;
}

export type KickScope = 'room' | 'party';

const ROOM_DURATIONS: { minutes: number; label: string }[] = [
  { minutes: 0, label: 'Só remover' },
  { minutes: 5, label: '5 min' },
  { minutes: 30, label: '30 min' },
  { minutes: 60, label: '1 hora' },
  { minutes: 1440, label: '24 horas' },
];

/** Sessão de visualização: prazo ou banimento até a sessão acabar (`minutes` -1). */
const PARTY_DURATIONS: { minutes: number; label: string }[] = [
  { minutes: 1, label: '1 minuto' },
  { minutes: 5, label: '5 minutos' },
  { minutes: 10, label: '10 minutos' },
  { minutes: 30, label: '30 minutos' },
  { minutes: 60, label: '1 hora' },
  { minutes: -1, label: 'Banir' },
];

/**
 * Remover alguém (dono da sala ou de uma sessão). Fechado é uma linha discreta; aberto escolhe
 * de onde (quando há as duas opções) e por quanto tempo fica sem poder voltar.
 */
export default function KickMenu({ nickname, targets, onKick }: {
  nickname: string;
  targets: KickTargets;
  onKick: (scope: KickScope, minutes: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<KickScope>(targets.party && !targets.room ? 'party' : 'room');
  const [minutes, setMinutes] = useState(0);
  if (!targets.room && !targets.party) return null;
  const effectiveScope: KickScope = scope === 'party' && !targets.party ? 'room' : scope === 'room' && !targets.room ? 'party' : scope;
  const durations = effectiveScope === 'party' ? PARTY_DURATIONS : ROOM_DURATIONS;
  const selectedMinutes = durations.some((option) => option.minutes === minutes) ? minutes : durations[0].minutes;
  const placeLabel = effectiveScope === 'room' ? 'da sala' : 'da sessão';

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-label font-medium text-on-surface-variant transition-colors duration-quick hover:bg-red-500/10 hover:text-red-300"
      >
        <Icon name="person_remove" size={16} />
        Remover…
      </button>
    );
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface-container/60 p-3 animate-pop-in">
      {targets.room && targets.party && (
        <div role="radiogroup" aria-label="Remover de onde" className="grid grid-cols-2 gap-1 rounded-lg bg-overlay/[0.05] p-0.5">
          {([['room', 'Sala'], ['party', 'Sessão']] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={effectiveScope === value}
              onClick={() => setScope(value)}
              className={`truncate rounded-md px-2 py-1 text-caption font-semibold transition-colors duration-quick ${
                effectiveScope === value ? 'bg-surface text-on-surface shadow-sm' : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {effectiveScope === 'party' && targets.party && (
        <p className="truncate text-caption text-on-surface-variant">{targets.party.label}</p>
      )}
      <div role="radiogroup" aria-label="Tempo sem poder voltar" className="flex flex-wrap gap-1">
        {durations.map((option) => (
          <button
            key={option.minutes}
            type="button"
            role="radio"
            aria-checked={selectedMinutes === option.minutes}
            onClick={() => setMinutes(option.minutes)}
            className={`whitespace-nowrap rounded-full border px-2 py-0.5 text-caption font-medium transition-colors duration-quick ${
              selectedMinutes === option.minutes
                ? 'border-red-400/60 bg-red-500/15 text-red-200'
                : 'border-line text-on-surface-variant hover:text-on-surface'
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
      <p className="text-caption text-on-surface-variant">
        {selectedMinutes < 0
          ? `${nickname} sai da sessão e não volta até ela acabar.`
          : selectedMinutes === 0
            ? `${nickname} sai ${placeLabel} e pode voltar na hora.`
            : `${nickname} sai ${placeLabel} e só volta depois do prazo.`}
      </p>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>Cancelar</Button>
        <Button
          variant="danger"
          size="sm"
          onClick={() => {
            setOpen(false);
            onKick(effectiveScope, selectedMinutes);
          }}
        >
          {selectedMinutes < 0 ? 'Banir' : effectiveScope === 'party' ? 'Expulsar' : 'Remover'}
        </Button>
      </div>
    </div>
  );
}
