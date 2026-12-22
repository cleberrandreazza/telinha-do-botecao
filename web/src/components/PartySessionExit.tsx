import { useEffect, useRef, type HTMLAttributes, type ReactNode } from 'react';
import { m } from 'motion/react';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import AvatarFace from './AvatarFace';
import { MODAL_TRANSITION, modalBackdrop, modalPanel } from './motionSurfaces';
import { PartyQueueButton, usePartySessionUi } from './PartySessionUi';
import { HoverHint } from './HoverHint';
import Button from './ui/Button';
import Icon from './ui/Icon';
import { isTauriDesktop } from '../lib/utils';

const TOP_BUTTON = 'flex h-9 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg px-2 text-label font-semibold transition-colors duration-quick';

/**
 * Topo do player da sessão: sair, o que está tocando, pessoas e o menu do anfitrião.
 * Aparece e some junto com a barra de baixo (`visible`), também em tela cheia.
 */
export function SessionPlayerHeader({
  title,
  onBack,
  canEnd = false,
  actions,
  visible = true,
  hold,
  queueButton = false,
}: {
  title: string;
  onBack: () => void;
  canEnd?: boolean;
  /** Controles da janela, quando a sessão não está dentro da sala. */
  actions?: ReactNode;
  visible?: boolean;
  /** Mantém os controles na tela com o mouse em cima (`chrome.bar`). */
  hold?: HTMLAttributes<HTMLElement>;
  /** Carregando ou com erro, a barra de baixo não existe: a fila vem para cá. */
  queueButton?: boolean;
}) {
  const ui = usePartySessionUi();
  const menuRef = useRef<HTMLDivElement>(null);
  const menuOpen = ui?.menuOpen ?? false;
  const setMenuOpen = ui?.setMenuOpen;
  useEffect(() => {
    if (!menuOpen) return undefined;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const close = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) setMenuOpen?.(false);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [menuOpen, setMenuOpen]);

  const lead = ui?.people.find((person) => person.leads);
  const detail = [ui?.heading.episode, lead ? (lead.me ? 'você conduz' : `${lead.nickname} conduz`) : ''].filter(Boolean).join(' · ');
  const peopleOpen = ui?.panel === 'people';
  const desktop = isTauriDesktop();
  return (
    <header
      data-session-player-header
      {...hold}
      {...(desktop ? { 'data-tauri-drag-region': true } : {})}
      onMouseDown={desktop ? (event) => {
        if (event.button === 0 && !(event.target as HTMLElement).closest('button, input, select, a, [data-no-drag]')) {
          void getCurrentWebviewWindow().startDragging();
        }
      } : undefined}
      className={`party-top player-scrim absolute inset-x-0 top-0 z-40 flex items-center gap-3 px-4 pb-10 pt-3 text-white ${visible ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
    >
      <button type="button" aria-label="Sair da sessão" onClick={onBack} className={`${TOP_BUTTON} bg-white/10 pr-3 hover:bg-white/20`}>
        <Icon name="arrow_back" size={18} />
        Sair
      </button>
      <div className="pointer-events-none min-w-0 flex-1">
        <p className="truncate text-callout font-semibold">{ui?.heading.main ?? title}</p>
        {detail && <p className="truncate text-caption text-white/75">{detail}</p>}
      </div>
      {queueButton && <PartyQueueButton />}
      {ui && (
        <HoverHint hint="Pessoas e permissões" placement="bottom">
          <button
            type="button"
            aria-expanded={peopleOpen}
            aria-label={`Pessoas e permissões, ${ui.people.length} na sessão`}
            onClick={() => ui.setPanel(peopleOpen ? null : 'people')}
            className={`${TOP_BUTTON} ${peopleOpen ? 'bg-white text-[#111318] [text-shadow:none]' : 'hover:bg-white/15'}`}
          >
            <span data-bar-optional className="flex -space-x-2">
              {ui.people.slice(0, 3).map((person) => (
                <span key={person.id} className="rounded-full bg-[#1b1d22] ring-2 ring-[#1b1d22]">
                  <AvatarFace nickname={person.nickname} avatarUrl={person.avatarUrl} className="h-7 w-7 rounded-full" initialsClassName="text-caption font-bold" />
                </span>
              ))}
            </span>
            <Icon name="group" size={18} />
            <span className="tabular-nums">{ui.people.length}</span>
          </button>
        </HoverHint>
      )}
      {ui && canEnd && (
        <div ref={menuRef} className="relative">
          <button
            type="button"
            aria-label="Mais opções da sessão"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => ui.setMenuOpen(!menuOpen)}
            className={`${TOP_BUTTON} w-9 ${menuOpen ? 'bg-white text-[#111318]' : 'hover:bg-white/15'}`}
          >
            <Icon name="more_horiz" size={18} />
          </button>
          {menuOpen && (
            <div role="menu" className="absolute right-0 top-full z-50 mt-2 w-60 animate-pop-in rounded-xl border border-line bg-surface-container-low p-1 text-on-surface shadow-modal [text-shadow:none]">
              <button type="button" role="menuitem" onClick={() => { ui.setMenuOpen(false); ui.setPanel('people'); }} className="flex h-9 w-full cursor-pointer items-center gap-3 rounded-lg px-3 text-left text-label hover:bg-surface-container-high">
                <Icon name="security" size={16} />
                Permissões da sessão
              </button>
              <hr className="mx-2 my-1 border-line" />
              <button type="button" role="menuitem" onClick={() => { ui.setMenuOpen(false); ui.askEnd(); }} className="flex h-9 w-full cursor-pointer items-center gap-3 rounded-lg px-3 text-left text-label text-red-300 hover:bg-surface-container-high">
                <Icon name="stop_circle" size={16} />
                Encerrar para todos
              </button>
            </div>
          )}
        </div>
      )}
      {actions}
    </header>
  );
}

/** Derruba a sessão de todo mundo: sempre pede confirmação. */
export function EndSessionDialog({ count, inside = true, onCancel, onConfirm }: { count: number; /** Quem encerra está na sessão. */ inside?: boolean; onCancel: () => void; onConfirm: () => void }) {
  return (
    <m.div
      key="end-session"
      className="absolute inset-0 z-[60] flex cursor-auto items-center justify-center bg-black/70 p-4"
      variants={modalBackdrop}
      initial="closed"
      animate="open"
      exit="closed"
      transition={MODAL_TRANSITION}
      onClick={onCancel}
    >
      <m.div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="end-session-title"
        variants={modalPanel}
        transition={MODAL_TRANSITION}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return;
          // Dois botões: o foco só alterna entre eles.
          event.preventDefault();
          const buttons = [...event.currentTarget.querySelectorAll('button')];
          buttons[(buttons.indexOf(document.activeElement as HTMLButtonElement) + 1) % buttons.length]?.focus();
        }}
        className="w-full max-w-sm rounded-2xl border border-line bg-surface p-5 text-on-surface shadow-modal"
      >
        <h2 id="end-session-title" className="text-title font-semibold">Encerrar a sessão para todos?</h2>
        <p className="mt-2 text-body text-on-surface-variant">
          {inside
            ? count > 1 ? `O vídeo para e as ${count} pessoas saem da sessão. Para sair só você, use “Sair”.` : 'O vídeo para e a sessão some da lista.'
            : count > 0 ? `${count === 1 ? '1 pessoa está' : `${count} pessoas estão`} assistindo e o vídeo para para todos.` : 'Ninguém está assistindo. A sessão some da lista.'}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" autoFocus onClick={onCancel}>Cancelar</Button>
          <Button variant="danger" onClick={onConfirm}>Encerrar para todos</Button>
        </div>
      </m.div>
    </m.div>
  );
}
