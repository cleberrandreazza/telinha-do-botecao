import { useCallback, useEffect, useRef, useState } from 'react';
import type { PartyState } from './partyTypes';

/** Intervalo entre play/pausa de quem só assiste. O servidor aplica a mesma regra (4,5 s). */
export const PARTY_VIEWER_TOGGLE_COOLDOWN_MS = 5000;

/**
 * Quem conduz o vídeo (avança, volta, velocidade): quem criou a sessão; se ele saiu dela, o host.
 * Espelha `canSteerParty` do servidor, que é quem decide de verdade.
 */
export function canSteerParty(party: Pick<PartyState, 'createdById' | 'hostId' | 'participants'>, myPeerId: string): boolean {
  if (!myPeerId) return false;
  if (party.createdById === myPeerId) return true;
  const creatorHere = Boolean(party.createdById && party.participants.includes(party.createdById));
  return !creatorHere && party.hostId === myPeerId;
}

/**
 * Trava de play/pausa para quem só assiste. `take()` devolve false enquanto o intervalo corre;
 * `left` é o tempo restante (ms), atualizado a cada 100 ms só enquanto há intervalo.
 */
export function usePartyToggleGate(canSteer: boolean) {
  const untilRef = useRef(0);
  const [left, setLeft] = useState(0);

  useEffect(() => {
    if (left <= 0) return undefined;
    const timer = window.setInterval(() => {
      const rest = Math.max(0, untilRef.current - performance.now());
      setLeft(rest);
      if (rest <= 0) window.clearInterval(timer);
    }, 100);
    return () => window.clearInterval(timer);
  }, [left > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const take = useCallback(() => {
    if (canSteer) return true;
    const now = performance.now();
    if (now < untilRef.current) return false;
    untilRef.current = now + PARTY_VIEWER_TOGGLE_COOLDOWN_MS;
    setLeft(PARTY_VIEWER_TOGGLE_COOLDOWN_MS);
    return true;
  }, [canSteer]);

  return { take, left: canSteer ? 0 : left };
}
