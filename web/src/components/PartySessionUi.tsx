import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { addedByOthers, type SessionPerson } from '../lib/party/partySessionView';
import type { PartyQueueItem, PartyState } from '../lib/party/partyTypes';
import AvatarFace from './AvatarFace';
import { SCREEN_EASE } from './ScreenTransition';
import { HoverHint } from './HoverHint';
import Button from './ui/Button';
import Icon from './ui/Icon';

export type PartyPanel = 'queue' | 'people';

/** Largura do painel (px). O recuo dos controles em index.css (`--party-panel`) usa o mesmo valor. */
export const PARTY_PANEL_WIDTH = 360;

/**
 * Estado da tela da sessão, igual para os quatro players. O palco preenche; cada player só
 * encaixa o cabeçalho, o botão da fila e a camada por cima do próprio vídeo. A camada fica
 * dentro do player porque, em tela cheia, o navegador só mostra o que está dentro dele.
 */
export interface PartySessionUiValue {
  heading: { main: string; episode: string };
  people: SessionPerson[];
  queue: PartyQueueItem[];
  panel: PartyPanel | null;
  setPanel: (panel: PartyPanel | null) => void;
  menuOpen: boolean;
  setMenuOpen: (open: boolean) => void;
  askEnd: () => void;
  canEditQueue: boolean;
  selectContent: () => void;
  /** Sequência da sala no fim do vídeo, confirmada pelo servidor. Nulo: nada de contagem. */
  endedSeq: number | null;
  playNextAfter: (endedSeq: number) => void;
  /** Menu ou confirmação aberta: os controles não somem. */
  pinned: boolean;
  /** Painel, avisos e confirmação. */
  overlay: ReactNode;
}

export const PartySessionUiContext = createContext<PartySessionUiValue | null>(null);

export function usePartySessionUi(): PartySessionUiValue | null {
  return useContext(PartySessionUiContext);
}

/** Classe do contêiner do player: liga o recuo dos controles quando o painel abre. */
export function partyPlayerClass(ui: PartySessionUiValue | null): string {
  return `party-player ${ui?.panel ? 'is-panel-open' : ''}`;
}

/** Botão da barra do player que abre a fila, com quantos vídeos esperam. */
export function PartyQueueButton() {
  const ui = usePartySessionUi();
  if (!ui) return null;
  const open = ui.panel === 'queue';
  return (
    <HoverHint hint="Fila da sala">
      <button
        type="button"
        aria-expanded={open}
        aria-label={`Fila da sala, ${ui.queue.length} ${ui.queue.length === 1 ? 'vídeo' : 'vídeos'}`}
        onClick={() => ui.setPanel(open ? null : 'queue')}
        className={`flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-3 text-label font-semibold transition-colors duration-quick ${open ? 'bg-white text-[#111318] [text-shadow:none]' : 'text-white hover:bg-white/15'}`}
      >
        <Icon name="queue" size={18} />
        Fila
        {ui.queue.length > 0 && (
          <span className={`min-w-5 rounded-full px-1 text-center text-caption leading-5 tabular-nums ${open ? 'bg-black/10' : 'bg-white/20'}`}>{ui.queue.length}</span>
        )}
      </button>
    </HoverHint>
  );
}

/** Quem ainda está carregando, com nome: a sala sabe por quem espera. */
export function PartyWaitingPeople({ className = '' }: { className?: string }) {
  const ui = usePartySessionUi();
  const waiting = ui?.people.filter((person) => person.holding && !person.me) ?? [];
  if (waiting.length === 0) return null;
  const shown = waiting.slice(0, 4);
  return (
    <div role="status" className={`flex flex-col items-center gap-3 text-center text-white ${className}`}>
      <p className="flex items-center gap-2 text-callout font-semibold">
        <Icon name="progress_activity" size={18} className="shrink-0 animate-spin" />
        {waiting.length === 1 ? 'Esperando 1 pessoa carregar' : `Esperando ${waiting.length} pessoas carregarem`}
      </p>
      <ul className="flex max-w-xl flex-wrap justify-center gap-2">
        {shown.map((person) => (
          <li key={person.id} className="flex h-8 max-w-56 items-center gap-2 rounded-full bg-surface/80 pl-1 pr-3 text-label text-on-surface">
            <AvatarFace nickname={person.nickname} avatarUrl={person.avatarUrl} className="h-6 w-6 rounded-full" initialsClassName="text-micro font-bold" />
            <span className="truncate">{person.nickname}</span>
          </li>
        ))}
        {waiting.length > shown.length && <li className="flex h-8 items-center rounded-full bg-surface/80 px-3 text-label text-on-surface">e mais {waiting.length - shown.length}</li>}
      </ul>
    </div>
  );
}

export interface PartyNotice {
  key: string;
  icon: string;
  text: string;
  action?: { label: string; run: () => void };
}

/** Painel lateral encostado na borda, na altura toda, por cima do vídeo. */
export function PartyOverlay({ panel, notice, dialog, onClosePanel }: { onClosePanel: () => void; panel: ReactNode; notice: PartyNotice | null; dialog: ReactNode }) {
  return (
    <>
      {/* Com o painel aberto, clicar no vídeo fecha o painel em vez de pausar a sala. */}
      {panel && <div aria-hidden className="absolute inset-0 z-[15] cursor-auto" onClick={onClosePanel} />}
      <AnimatePresence>
        {notice && (
          <m.div
            key={notice.key}
            role="status"
            initial={{ opacity: 0, y: -6, x: '-50%' }}
            animate={{ opacity: 1, y: 0, x: '-50%' }}
            exit={{ opacity: 0, x: '-50%' }}
            transition={{ duration: 0.2, ease: SCREEN_EASE }}
            className="party-notice absolute top-16 z-[42] flex min-h-11 w-max items-center gap-3 rounded-xl border border-line bg-surface px-4 py-2 text-label text-on-surface shadow-modal"
          >
            <Icon name={notice.icon} size={18} className="shrink-0" />
            <span className="min-w-0 break-words">{notice.text}</span>
            {notice.action && <Button size="sm" variant="secondary" className="shrink-0" onClick={notice.action.run}>{notice.action.label}</Button>}
          </m.div>
        )}
      </AnimatePresence>
      {/* `initial={false}`: trocar de player com o painel aberto não repete a entrada. */}
      <AnimatePresence initial={false}>
        {panel && (
          <m.aside
            key="party-panel"
            aria-label="Fila e pessoas da sessão"
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ duration: 0.28, ease: SCREEN_EASE }}
            style={{ width: PARTY_PANEL_WIDTH }}
            className="absolute inset-y-0 right-0 z-[45] flex max-w-full cursor-auto flex-col border-l border-line bg-surface text-on-surface"
          >
            {panel}
          </m.aside>
        )}
      </AnimatePresence>
      <AnimatePresence>{dialog}</AnimatePresence>
    </>
  );
}

/** Some depois de `ms`; uma mensagem nova recomeça a contagem. */
function useTimed<T>(ms: number): [T | null, (value: T | null) => void] {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    if (value === null) return undefined;
    const timer = window.setTimeout(() => setValue(null), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return [value, setValue];
}

/** O que mudou na sessão por ação de outra pessoa: fila, seu cargo e quem conduz. */
export function usePartyChanges(party: PartyState | null, myPeerId: string, people: SessionPerson[]) {
  const [added, setAdded] = useTimed<PartyQueueItem>(6_000);
  const [notice, setNotice] = useTimed<{ key: string; kind: 'admin' | 'lead'; text: string }>(6_000);
  const previous = useRef<PartyState | null>(null);
  // Tudo que já esteve na fila: um item devolvido pelo "Desfazer" não é novidade.
  const seen = useRef(new Set<string>());
  const hostName = useRef('');
  const host = people.find((person) => person.role === 'host');
  if (host) hostName.current = host.nickname;

  useEffect(() => {
    const before = previous.current;
    previous.current = party;
    const known = seen.current;
    if (!party || !before || before.partyId !== party.partyId) {
      seen.current = new Set(party?.queue?.map((entry) => entry.id));
      if (added) setAdded(null);
      return;
    }
    const item = addedByOthers(before.queue ?? [], party.queue ?? [], myPeerId);
    if (item && !known.has(item.id)) setAdded(item);
    party.queue?.forEach((entry) => known.add(entry.id));
    const wasAdmin = before.admins?.some((admin) => admin.peerId === myPeerId) ?? false;
    const isAdmin = party.admins?.some((admin) => admin.peerId === myPeerId) ?? false;
    if (!wasAdmin && isAdmin) setNotice({ key: `admin-${party.seq}`, kind: 'admin', text: 'Agora você é administrador desta sessão.' });
  });

  // Quem criou pode só estar reconectando (F5): espera antes de avisar.
  const partyId = party?.partyId;
  const creatorHere = Boolean(party?.createdById && party.participants.includes(party.createdById));
  const leadId = party?.hostId;
  const peopleRef = useRef(people);
  peopleRef.current = people;
  const sawCreator = useRef<string | null>(null);
  useEffect(() => {
    if (!partyId) return undefined;
    if (creatorHere) {
      sawCreator.current = partyId;
      return undefined;
    }
    if (sawCreator.current !== partyId) return undefined;
    const timer = window.setTimeout(() => {
      sawCreator.current = null;
      const lead = peopleRef.current.find((person) => person.leads);
      const who = hostName.current || 'O anfitrião';
      setNotice({
        key: `lead-${partyId}-${leadId}`,
        kind: 'lead',
        text: lead ? `${who} saiu. ${lead.me ? 'Você conduz' : `${lead.nickname} conduz`} a sessão agora.` : `${who} saiu da sessão.`,
      });
    }, 5_000);
    return () => window.clearTimeout(timer);
  }, [partyId, creatorHere, leadId]); // eslint-disable-line react-hooks/exhaustive-deps

  return { added, clearAdded: () => setAdded(null), notice, clearNotice: () => setNotice(null) };
}
