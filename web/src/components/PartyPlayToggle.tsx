import { PARTY_VIEWER_TOGGLE_COOLDOWN_MS } from '../lib/party/partySteer';
import { PlayerButton } from './StreamControls';

/**
 * Play/pausa da sessão. Para quem só assiste, depois de cada clique o botão fica em espera e um
 * anel em volta dele esvazia até liberar de novo (evita flood de play/pausa na sala).
 */
export default function PartyPlayToggle({ playing, cooldownLeft, onToggle, disabled = false, disabledLabel }: {
  playing: boolean;
  cooldownLeft: number;
  onToggle: () => void;
  disabled?: boolean;
  disabledLabel?: string;
}) {
  const cooling = !disabled && cooldownLeft > 0;
  const fraction = Math.min(1, cooldownLeft / PARTY_VIEWER_TOGGLE_COOLDOWN_MS);
  const label = disabled
    ? (disabledLabel ?? 'Só quem criou o evento pode iniciar')
    : cooling
      ? `Aguarde ${Math.ceil(cooldownLeft / 1000)} s para ${playing ? 'pausar' : 'tocar'} de novo`
      : playing ? 'Pausar para todos' : 'Tocar para todos';
  // r = 16 em um quadrado de 36: o anel abraça o botão de 36 px.
  const circumference = 2 * Math.PI * 16;
  return (
    <span className="relative inline-flex shrink-0">
      <PlayerButton icon={playing ? 'pause' : 'play_arrow'} label={label} disabled={cooling || disabled} onClick={onToggle} />
      {cooling && (
        <svg aria-hidden viewBox="0 0 36 36" className="pointer-events-none absolute inset-0 h-9 w-9 -rotate-90">
          <circle cx="18" cy="18" r="16" fill="none" stroke="currentColor" strokeOpacity={0.18} strokeWidth={2} />
          <circle
            cx="18"
            cy="18"
            r="16"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - fraction)}
            className="transition-[stroke-dashoffset] duration-100 ease-linear"
          />
        </svg>
      )}
    </span>
  );
}
