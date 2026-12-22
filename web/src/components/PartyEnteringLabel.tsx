import { useEffect, useState } from 'react';
import { expectedPosition, formatClock } from '../lib/party/partyClock';
import type { PartyState } from '../lib/party/partyTypes';

/** Entrada com o evento rolando: diz para onde a pessoa está indo, com o tempo da sala andando. */
export function PartyEnteringLabel({ party, serverNow, className = '' }: { party: PartyState; serverNow: () => number; className?: string }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((count) => count + 1), 500);
    return () => window.clearInterval(timer);
  }, []);
  const at = expectedPosition(party, serverNow());
  // No comecinho não há "ponto da sala" para anunciar.
  if (at < 5) return null;
  return (
    <p className={`text-label text-white/80 ${className}`}>
      <span role="status">Entrando no ponto da sala</span>
      <span aria-hidden className="tabular-nums"> · {formatClock(at)}</span>
    </p>
  );
}
