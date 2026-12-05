import { PARTY_VIEWER_TOGGLE_COOLDOWN_MS } from '../lib/party/partySteer';
import { PlayerButton } from './StreamControls';

/**
 * Play/pausa da sessão. Para quem só assiste, depois de cada clique o botão fica em espera e um
 * anel em volta dele esvazia até liberar de novo (evita flood de play/pausa na sala).
 */
export default function PartyPlayToggle({ playing, cooldownLeft, onToggle }: {
  playing: boolean;
  cooldownLeft: number;
  onToggle: () => void;
}) {
  const cooling = cooldownLeft > 0;
  const fraction = Math.min(1, cooldownLeft / PARTY_VIEWER_TOGGLE_COOLDOWN_MS);
  const label = cooling
    ? `Aguarde ${Math.ceil(cooldownLeft / 1000)} s para ${playing ? 'pausar' : 'tocar'} de novo`
    : playing ? 'Pausar para todos' : 'Tocar para todos';
  // r = 18 em um quadrado de 40: o anel abraça o botão de 40 px.
  const circumference = 2 * Math.PI * 18;
  return (
    <span className="relative inline-flex shrink-0">
      <PlayerButton icon={playing ? 'pause' : 'play_arrow'} label={label} large disabled={cooling} onClick={onToggle} />
      {cooling && (
        <svg aria-hidden viewBox="0 0 40 40" className="pointer-events-none absolute inset-0 h-10 w-10 -rotate-90">
          <circle cx="20" cy="20" r="18" fill="none" stroke="currentColor" strokeOpacity={0.18} strokeWidth={2} />
          <circle
            cx="20"
            cy="20"
            r="18"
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
