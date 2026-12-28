import { useEffect, useState } from 'react';
import type { PartyAdmin, PartyState } from '../lib/party/partyTypes';
import { canRemovePerson, type SessionPerson, type SessionRole } from '../lib/party/partySessionView';
import AvatarFace from './AvatarFace';
import { togglePartyAdmin } from './PartyAdminPicker';
import Button from './ui/Button';
import Icon from './ui/Icon';
import IconButton from './ui/IconButton';
import { switchKnobClass, switchTrackClass } from './ui/switchStyles';

/** A partir daqui a lista ganha busca. */
const SEARCH_FROM = 9;
/** Tirar sem banir: o menor prazo que o servidor aceita. */
const KICK_MINUTES = 1;

const ROLE_COPY: Record<Exclude<SessionRole, null>, { label: string; icon: string }> = {
  host: { label: 'Anfitrião', icon: 'crown' },
  lead: { label: 'Conduzindo', icon: 'crown' },
  admin: { label: 'Administrador', icon: 'security' },
};

export function AccessSwitch({ checked, label, hint, onChange }: { checked: boolean; label: string; hint: string; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full cursor-pointer items-center gap-3 rounded-xl p-2 text-left text-body hover:bg-surface-container-low"
    >
      <span className="min-w-0 flex-1">
        {label}
        <span className="block text-caption text-subtle">{hint}</span>
      </span>
      <span className={switchTrackClass(checked, 'sm')}><span className={switchKnobClass(checked, 'sm')} /></span>
    </button>
  );
}

function RemovePerson({ person, onCancel, onConfirm }: { person: SessionPerson; onCancel: () => void; onConfirm: (ban: boolean) => void }) {
  const [ban, setBan] = useState(false);
  return (
    <li role="alertdialog" aria-label={`Tirar ${person.nickname} da sessão`} className="my-1 rounded-xl border border-line bg-surface-container-low p-3">
      <p className="break-words text-callout font-semibold">Tirar {person.nickname} da sessão?</p>
      <p className="mt-1 text-label text-on-surface-variant">
        {ban ? 'A pessoa continua na sala, mas não volta até esta sessão acabar.' : 'A pessoa continua na sala e pode voltar em 1 minuto.'}
      </p>
      <label className="mt-3 flex cursor-pointer items-center gap-2 text-label">
        <input type="checkbox" className="h-4 w-4 accent-primary" checked={ban} onChange={(event) => setBan(event.target.checked)} />
        Não deixar voltar a esta sessão
      </label>
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" autoFocus onClick={onCancel}>Cancelar</Button>
        <Button variant="danger" onClick={() => onConfirm(ban)}>Tirar da sessão</Button>
      </div>
    </li>
  );
}

interface PartyPeoplePanelProps {
  party: PartyState;
  people: SessionPerson[];
  outside: SessionPerson[];
  roomCode?: string;
  onAdmins: (admins: PartyAdmin[]) => void;
  onAccess: (patch: { viewersCanPlay?: boolean; viewersCanQueue?: boolean; queueAutoplay?: boolean }) => void;
  onKick?: (peerId: string, minutes: number) => void;
}

/** Aba "Pessoas" do painel: quem está na sessão e o que cada um pode fazer. */
export default function PartyPeoplePanel({ party, people, outside, roomCode, onAdmins, onAccess, onKick }: PartyPeoplePanelProps) {
  const [search, setSearch] = useState('');
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const myRole = people.find((person) => person.me)?.role ?? null;
  const host = myRole === 'host';
  const staff = host || myRole === 'admin';
  const admins = party.admins ?? [];

  useEffect(() => {
    if (!menuFor) return undefined;
    const close = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest('[data-person-menu]')) setMenuFor(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setMenuFor(null);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [menuFor]);

  const query = search.trim().toLocaleLowerCase('pt-BR');
  const matches = (person: SessionPerson) => person.nickname.toLocaleLowerCase('pt-BR').includes(query);
  const shown = people.filter(matches);
  const shownOutside = host ? outside.filter(matches) : [];

  const row = (person: SessionPerson, inSession: boolean) => {
    if (removing === person.id) {
      return (
        <RemovePerson
          key={person.id}
          person={person}
          onCancel={() => setRemoving(null)}
          onConfirm={(ban) => {
            setRemoving(null);
            onKick?.(person.id, ban ? -1 : KICK_MINUTES);
          }}
        />
      );
    }
    const canPromote = host && !person.me && person.role !== 'host';
    const canRemove = inSession && Boolean(onKick) && canRemovePerson(person, myRole);
    const isAdmin = admins.some((admin) => admin.peerId === person.id);
    const role = person.role ? ROLE_COPY[person.role] : null;
    const open = menuFor === person.id;
    return (
      <li key={person.id} className="rounded-xl hover:bg-surface-container-low">
        <div className="flex min-h-11 items-center gap-3 py-1 pl-2 pr-1">
          <AvatarFace nickname={person.nickname} avatarUrl={person.avatarUrl} className="h-7 w-7 shrink-0 rounded-full" initialsClassName="text-caption font-bold" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-label font-medium" title={person.nickname}>{person.nickname}{person.me && person.nickname !== 'Você' ? ' (você)' : ''}</p>
            {person.loading && <p className="text-caption text-subtle">Carregando o vídeo…</p>}
          </div>
          {role && <span className="flex shrink-0 items-center gap-1 text-caption text-primary"><Icon name={role.icon} size={14} />{role.label}</span>}
          {(canPromote || canRemove) && (
            <span data-person-menu>
              <IconButton icon="more_horiz" label={`Opções de ${person.nickname}`} size="sm" aria-expanded={open} onClick={() => setMenuFor(open ? null : person.id)} />
            </span>
          )}
        </div>
        {open && (
          // Abre dentro da linha: um menu flutuante seria cortado pela rolagem no fim da lista.
          <div data-person-menu className="flex flex-wrap gap-2 px-2 pb-2 pl-12">
            {canPromote && (
              <Button size="sm" variant="secondary" icon="security" onClick={() => { setMenuFor(null); onAdmins(togglePartyAdmin(admins, person.id)); }}>
                {isAdmin ? 'Deixar de ser administrador' : 'Tornar administrador'}
              </Button>
            )}
            {canRemove && (
              <Button size="sm" variant="danger" icon="person_remove" onClick={() => { setMenuFor(null); setRemoving(person.id); }}>Tirar da sessão</Button>
            )}
          </div>
        )}
      </li>
    );
  };

  const can: Array<[boolean, string]> = [
    [true, 'Ajustar seu volume, áudio e legenda'],
    [party.viewersCanPlay === true || myRole === 'lead', 'Tocar, pausar e avançar'],
    [party.viewersCanQueue === true || myRole === 'lead', 'Mexer na fila'],
  ];

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {staff ? (
          <section>
            <h3 className="mb-1 px-1 text-caption font-semibold text-subtle">Participantes podem</h3>
            <AccessSwitch checked={party.viewersCanPlay === true} label="Tocar, pausar e avançar" hint="Vale para a sala inteira" onChange={(next) => onAccess({ viewersCanPlay: next })} />
            <AccessSwitch checked={party.viewersCanQueue === true} label="Mexer na fila" hint="Adicionar, tirar e mudar a ordem" onChange={(next) => onAccess({ viewersCanQueue: next })} />
          </section>
        ) : (
          <section>
            <h3 className="mb-1 px-1 text-caption font-semibold text-subtle">O que você pode fazer</h3>
            <ul className="grid gap-2 rounded-xl bg-surface-container-low p-3 text-label">
              {can.map(([allowed, label]) => (
                <li key={label} className={`flex items-center gap-2 ${allowed ? '' : 'text-subtle'}`}>
                  <Icon name={allowed ? 'check' : 'lock'} size={16} className={allowed ? 'text-primary' : ''} />
                  {allowed ? label : `${label}: só quem conduz`}
                </li>
              ))}
            </ul>
          </section>
        )}
        <h3 className="mb-1 mt-4 px-1 text-caption font-semibold text-subtle">Na sessão · {people.length}</h3>
        {people.length + (host ? outside.length : 0) >= SEARCH_FROM && (
          <label className="mb-2 flex h-9 items-center gap-2 rounded-lg border border-line bg-surface-container-low px-3 focus-within:border-primary">
            <Icon name="search" size={16} className="shrink-0 text-subtle" />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Buscar pessoa"
              aria-label="Buscar pessoa"
              className="min-w-0 flex-1 bg-transparent text-label outline-none placeholder:text-placeholder"
            />
          </label>
        )}
        <ul>{shown.map((person) => row(person, true))}</ul>
        {shownOutside.length > 0 && (
          <>
            <h3 className="mb-1 mt-4 px-1 text-caption font-semibold text-subtle">Na sala, fora desta sessão · {shownOutside.length}</h3>
            <ul>{shownOutside.map((person) => row(person, false))}</ul>
          </>
        )}
        {query && shown.length + shownOutside.length === 0 && <p className="px-6 py-8 text-center text-label text-on-surface-variant">Ninguém com esse nome.</p>}
        {!query && people.length < 2 && (
          <div className="px-6 py-10 text-center">
            <Icon name="person_add" size={28} className="mx-auto text-subtle" />
            <p className="mt-3 text-callout font-semibold">Só você por aqui</p>
            <p className="mt-1 text-label text-on-surface-variant">{roomCode ? 'Mande o código da sala para chamar alguém.' : 'Quem entrar na sessão aparece aqui.'}</p>
            {roomCode && (
              <Button
                className="mt-4"
                icon={copied ? 'check' : 'content_copy'}
                onClick={() => {
                  void navigator.clipboard.writeText(roomCode).then(() => {
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 2_000);
                  }).catch(() => undefined);
                }}
              >
                {copied ? 'Código copiado' : 'Copiar código da sala'}
              </Button>
            )}
          </div>
        )}
      </div>
      {host && (
        <footer className="shrink-0 border-t border-line-soft p-3 text-label text-on-surface-variant">
          Administradores fazem tudo que o anfitrião faz, menos encerrar a sessão.
        </footer>
      )}
    </>
  );
}
