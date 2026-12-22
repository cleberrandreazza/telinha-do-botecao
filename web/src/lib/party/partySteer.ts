import { useCallback, useEffect, useRef, useState } from 'react';
import type { PartyState } from './partyTypes';

/** Intervalo entre play/pausa de quem só assiste. O servidor aplica a mesma regra (4,5 s). */
export const PARTY_VIEWER_TOGGLE_COOLDOWN_MS = 5000;

type PartyPowers = Pick<PartyState, 'createdById' | 'hostId' | 'participants' | 'admins' | 'viewersCanPlay' | 'viewersCanQueue'>;

/** Anfitrião ou administrador. O host temporário, se o criador saiu, não entra. */
export function isPartyStaff(party: Pick<PartyState, 'createdById' | 'admins'>, peerId: string): boolean {
  if (!peerId) return false;
  return party.createdById === peerId || isPartyAdmin(party, peerId);
}

export function isPartyAdmin(party: Pick<PartyState, 'admins'>, peerId: string): boolean {
  return Boolean(peerId && party.admins?.some((admin) => admin.peerId === peerId));
}

/**
 * Quem criou encerra para todo mundo. Se essa pessoa saiu da sala e não há mais ninguém
 * na sessão, qualquer um da sala encerra: o evento não fica preso na lista.
 * Espelha `canEndParty` do servidor.
 */
export function canEndParty(
  party: Pick<PartyState, 'createdById' | 'participants'>,
  myPeerId: string,
  roomPeerIds: readonly string[],
): boolean {
  if (!myPeerId) return false;
  if (party.createdById === myPeerId) return true;
  if (party.createdById && roomPeerIds.includes(party.createdById)) return false;
  return !party.participants.some((id) => id !== myPeerId);
}

/**
 * Play, pause e seek. Anfitrião, administrador, ou viewer se a sessão liberou.
 * Se quem criou saiu, o host da sessão ainda conduz.
 * Espelha `canSteerParty` do servidor.
 */
export function canSteerParty(party: PartyPowers, myPeerId: string): boolean {
  if (!myPeerId) return false;
  if (party.createdById === myPeerId || isPartyAdmin(party, myPeerId)) return true;
  if (party.viewersCanPlay === true && party.participants.includes(myPeerId)) return true;
  const creatorHere = Boolean(party.createdById && party.participants.includes(party.createdById));
  return !creatorHere && party.hostId === myPeerId;
}

/** Trocar o vídeo, pular e tocar agora: anfitrião, host ou administrador da fila. */
export function canManagePartyQueue(party: PartyPowers, myPeerId: string): boolean {
  if (!myPeerId) return false;
  if (party.createdById === myPeerId || party.hostId === myPeerId) return true;
  return isPartyAdmin(party, myPeerId);
}

/** Adicionar, tirar e reordenar. Com a flag, qualquer pessoa da sessão. */
export function canEditPartyQueue(party: PartyPowers, myPeerId: string): boolean {
  if (!myPeerId) return false;
  if (canManagePartyQueue(party, myPeerId)) return true;
  return party.viewersCanQueue === true && party.participants.includes(myPeerId);
}

/** Expulsar ou banir da sessão. Encerrar continua só com o anfitrião. */
export function canKickPartyViewer(party: Pick<PartyState, 'createdById' | 'admins'>, myPeerId: string): boolean {
  if (!myPeerId) return false;
  return party.createdById === myPeerId || isPartyAdmin(party, myPeerId);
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
