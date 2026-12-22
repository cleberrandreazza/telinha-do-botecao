import { splitWatchTitle } from './titleShape.ts';
import type { PartyQueueItem, PartyState } from './partyTypes.ts';

/** O que a tela da sessão mostra sobre pessoas e fila, derivado do estado da sala. */

export type SessionRole = 'host' | 'lead' | 'admin' | null;

export interface SessionPerson {
  id: string;
  nickname: string;
  avatarUrl?: string;
  /** `host`: quem criou. `lead`: conduz porque quem criou saiu. */
  role: SessionRole;
  /** Conduz agora: quem criou ou, sem ele, quem assumiu (pode já ser administrador). */
  leads: boolean;
  me: boolean;
  /** Ainda carregando o vídeo. */
  loading: boolean;
  /** Carregando antes do primeiro play: a sala espera por esta pessoa. */
  holding: boolean;
}

type RoomPerson = { id: string; nickname: string; avatarUrl?: string };
type PeopleState = Pick<PartyState, 'createdById' | 'hostId' | 'participants' | 'admins' | 'readyPendingIds' | 'readyLateIds'>;

function leadsNow(party: PeopleState, id: string): boolean {
  const creatorHere = Boolean(party.createdById && party.participants.includes(party.createdById));
  return id === (creatorHere ? party.createdById : party.hostId);
}

function roleOf(party: PeopleState, id: string): SessionRole {
  if (party.createdById === id) return 'host';
  if (party.admins?.some((admin) => admin.peerId === id)) return 'admin';
  return leadsNow(party, id) ? 'lead' : null;
}

const ROLE_ORDER = { host: 0, lead: 0, admin: 1 } as const;

/** Quem está na sessão: quem conduz, administradores, você e os demais na ordem de chegada. */
export function sessionPeople(party: PeopleState, roomPeers: readonly RoomPerson[], myPeerId: string): SessionPerson[] {
  const known = new Map(roomPeers.map((peer) => [peer.id, peer]));
  const rank = (person: SessionPerson) => (person.role ? ROLE_ORDER[person.role] : person.me ? 2 : 3);
  return party.participants
    .map((id): SessionPerson => {
      const peer = known.get(id);
      return {
        id,
        nickname: peer?.nickname || (id === myPeerId ? 'Você' : 'Anônimo'),
        ...(peer?.avatarUrl ? { avatarUrl: peer.avatarUrl } : {}),
        role: roleOf(party, id),
        leads: leadsNow(party, id),
        me: id === myPeerId,
        loading: Boolean(party.readyPendingIds?.includes(id) || party.readyLateIds?.includes(id)),
        holding: party.readyPendingIds?.includes(id) ?? false,
      };
    })
    .sort((a, b) => rank(a) - rank(b));
}

/** Gente da sala fora desta sessão, mais administradores que saíram da sala: o anfitrião ainda decide sobre eles. */
export function peopleOutside(party: PeopleState, roomPeers: readonly RoomPerson[], myPeerId: string): SessionPerson[] {
  const inside = new Set([...party.participants, myPeerId]);
  const outside = roomPeers.filter((peer) => !inside.has(peer.id));
  const seen = new Set(outside.map((peer) => peer.id));
  const gone = (party.admins ?? [])
    .filter((admin) => !inside.has(admin.peerId) && !seen.has(admin.peerId))
    .map((admin) => ({ id: admin.peerId, nickname: 'Fora da sala' }));
  return [...outside, ...gone].map((peer) => ({
    ...peer,
    nickname: peer.nickname || 'Anônimo',
    role: roleOf(party, peer.id),
    leads: false,
    me: false,
    loading: false,
    holding: false,
  }));
}

/** O servidor recusa o resto: só o anfitrião tira um administrador, e ninguém tira o anfitrião. */
export function canRemovePerson(person: SessionPerson, myRole: SessionRole): boolean {
  if (person.me || person.role === 'host') return false;
  return myRole === 'host' || (myRole === 'admin' && person.role !== 'admin');
}

/** Título de episódio em duas partes: a série não pode comer o nome do episódio numa linha curta. */
export function watchHeading(title: string): { main: string; episode: string } {
  const split = splitWatchTitle(title);
  if (!split.kicker) return { main: title, episode: '' };
  const cut = title.lastIndexOf(` — ${split.kicker} - `);
  const episode = `${split.kicker} · ${split.title}`;
  return { main: cut > 0 ? title.slice(0, cut) : episode, episode: cut > 0 ? episode : '' };
}

/** Último item que outra pessoa pôs na fila entre dois estados da mesma sessão. */
export function addedByOthers(
  before: readonly PartyQueueItem[],
  after: readonly PartyQueueItem[],
  myPeerId: string,
): PartyQueueItem | null {
  const known = new Set(before.map((item) => item.id));
  const added = after.filter((item) => !known.has(item.id) && item.addedById !== myPeerId);
  return added.reduce<PartyQueueItem | null>((last, item) => (!last || item.addedAt >= last.addedAt ? item : last), null);
}

/** Lista com o item em outra posição (arrastar e setas). */
export function moveId(ids: readonly string[], id: string, toIndex: number): string[] {
  const rest = ids.filter((item) => item !== id);
  if (rest.length === ids.length) return [...ids];
  rest.splice(Math.max(0, Math.min(toIndex, rest.length)), 0, id);
  return rest;
}

/** Margem lateral da legenda no mpv (px de uma tela de 720 linhas) para o texto não passar sob o painel. */
export const SUBTITLE_MARGIN_DEFAULT = 25;
export function subtitleMarginFor(panelWidth: number, playerHeight: number): number {
  if (panelWidth <= 0 || playerHeight <= 0) return SUBTITLE_MARGIN_DEFAULT;
  return Math.min(300, Math.round((panelWidth * 720) / playerHeight) + SUBTITLE_MARGIN_DEFAULT);
}
