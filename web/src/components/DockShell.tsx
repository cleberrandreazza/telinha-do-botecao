import { useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { m, type Transition } from 'motion/react';
import AvatarFace from './AvatarFace';
import Icon from './ui/Icon';
import type { DockBadges } from '../lib/dockBadges';

const AVATAR_PX = 40;
const CARD_WIDTH_PX = 232;
/** Em ponteiro grosso os botões crescem para caber no toque; o cartão acompanha. */
const CARD_WIDTH_COARSE_PX = 280;
/** Colado no rodapé da barra lateral expandida: mesma largura dela (w-60). */
const ATTACHED_WIDTH_PX = 240;
const COARSE_QUERY = '(pointer: coarse)';
/** Altura do cartão sem a miniatura da transmissão; vale até a primeira medição. */
const CARD_HEIGHT_PX = 146;
const BORDER_PX = 2;

const EASE: [number, number, number, number] = [0.2, 0.8, 0.2, 1];
/** Passa um pouco do tamanho final e volta. */
const SPRING: [number, number, number, number] = [0.3, 1.3, 0.45, 1];

const OPEN_SHELL: Transition = { duration: 0.48, ease: SPRING, height: { duration: 0.48, ease: SPRING, delay: 0.04 } };
const CLOSE_SHELL: Transition = { duration: 0.31, ease: EASE, delay: 0.06 };

interface DockShellProps {
  nickname: string;
  avatarUrl?: string;
  speaking: boolean;
  badges: DockBadges;
  /** Conteúdo que não deve sumir com um clique fora (miniatura da transmissão). */
  pinned: boolean;
  /** Room escondida pelo PET: sem atalhos de teclado próprios. */
  hidden: boolean;
  /** Linhas do cartão, de cima para baixo. A primeira (status) recolhe o menu ao clicar. */
  status: ReactNode;
  statusAction: ReactNode;
  rows: ReactNode[];
  /** Cartão sempre aberto, sem foto recolhida nem fechar por clique fora/Esc. */
  alwaysOpen?: boolean;
  /** Colado no rodapé da barra lateral expandida (largura 240, sem cantos). */
  attached?: boolean;
  /** Distância da borda esquerda da janela quando flutua (px). */
  leftOffset?: number;
}

/**
 * Menu inferior: fechado é só a foto de perfil, dentro dos 64px da
 * barra; o clique faz a foto crescer até virar o cartão de controles. Fecha com clique fora, Esc
 * ou clique no status. Com `alwaysOpen`, o cartão fica sempre expandido.
 */
export default function DockShell({
  nickname,
  avatarUrl,
  speaking,
  badges,
  pinned,
  hidden,
  status,
  statusAction,
  rows,
  alwaysOpen = false,
  attached = false,
  leftOffset = 12,
}: DockShellProps) {
  const [open, setOpen] = useState(false);
  const isOpen = alwaysOpen || attached || open;
  const fixedOpen = alwaysOpen || attached;
  const attachedOpen = attached && isOpen;
  // O cartão só recorta o conteúdo enquanto cresce ou encolhe: parado, os menus das setinhas saem dele.
  // No modo sempre aberto já nasce parado (sem animação de montagem, `onAnimationComplete` não vem).
  const [settled, setSettled] = useState(alwaysOpen || attached);
  const [contentHeight, setContentHeight] = useState(CARD_HEIGHT_PX - BORDER_PX);
  const [coarse, setCoarse] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(COARSE_QUERY).matches,
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const avatarRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(COARSE_QUERY);
    const update = () => setCoarse(media.matches);
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);

  const cardWidth = coarse ? CARD_WIDTH_COARSE_PX : CARD_WIDTH_PX;

  const toggle = (next: boolean) => {
    setSettled(false);
    setOpen(next);
  };

  // React 18 não repassa `inert`: aplicado pelo DOM, como no PetWindowTransition.
  useEffect(() => {
    if (panelRef.current) panelRef.current.inert = !isOpen;
    if (avatarRef.current) avatarRef.current.inert = isOpen;
  }, [isOpen]);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    let last = CARD_HEIGHT_PX - BORDER_PX;
    const observer = new ResizeObserver(() => {
      const height = panel.offsetHeight;
      if (height === last) return;
      last = height;
      // A miniatura muda a altura na hora e o cartão vem animando: recorta até ele alcançar.
      // Síncrono: sem isso um ou dois quadros saem com o conteúdo fora do cartão.
      flushSync(() => {
        setSettled(false);
        setContentHeight(height);
      });
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!isOpen || fixedOpen) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      // Os tooltips do dock vivem no body, mas fazem parte dele.
      if (pinned || rootRef.current?.contains(target) || target?.closest?.('[role="tooltip"]')) return;
      toggle(false);
    };
    // Clique num iframe (YouTube, Vimeo) não chega ao documento: a janela só perde o foco.
    const onBlur = () => {
      if (!pinned && document.activeElement?.tagName === 'IFRAME') toggle(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || hidden) return;
      // Com um menu do dock aberto, o Esc é dele.
      if (rootRef.current?.querySelector('[aria-haspopup][aria-expanded="true"]')) return;
      const hadFocus = rootRef.current?.contains(document.activeElement);
      toggle(false);
      if (hadFocus) requestAnimationFrame(() => avatarRef.current?.focus({ preventScroll: true }));
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [isOpen, fixedOpen, pinned, hidden]);

  /** As linhas sobem em sequência, de baixo para cima; ao fechar somem juntas, antes do cartão. */
  const total = rows.length + 1;
  const rowMotion = (index: number) => {
    const delay = 0.1 + (total - 1 - index) * 0.07;
    return {
      initial: false as const,
      animate: isOpen ? { opacity: 1, y: 0 } : { opacity: 0, y: 18 },
      transition: (isOpen
        ? { duration: 0.4, ease: SPRING, delay, opacity: { duration: 0.28, ease: EASE, delay } }
        : { duration: 0.13, ease: EASE }) as Transition,
    };
  };

  return (
    <div
      ref={rootRef}
      className="absolute z-40"
      style={attachedOpen
        ? { bottom: 0, left: 0, width: ATTACHED_WIDTH_PX }
        : { left: leftOffset, bottom: 'calc(0.75rem + env(safe-area-inset-bottom, 0px))' }}
      role="region"
      aria-label="Controles da sala"
    >
      <m.div
        initial={false}
        animate={{
          width: attachedOpen ? ATTACHED_WIDTH_PX : isOpen ? cardWidth : AVATAR_PX,
          height: isOpen ? contentHeight + BORDER_PX : AVATAR_PX,
          borderRadius: attachedOpen ? 0 : isOpen ? 16 : AVATAR_PX / 2,
        }}
        transition={isOpen ? OPEN_SHELL : CLOSE_SHELL}
        onAnimationComplete={() => setSettled(true)}
        className={`absolute bottom-0 left-0 ${attachedOpen
          ? 'border-t border-r border-line bg-surface-container-low'
          : 'border border-line bg-surface shadow-float'} ${isOpen && settled ? '' : 'overflow-hidden'}`}
      >
        <div
          ref={panelRef}
          tabIndex={-1}
          className={`absolute bottom-0 left-0 outline-none ${attachedOpen ? 'w-[239px]' : 'w-[230px] [@media(pointer:coarse)]:w-[278px]'}`}
        >
          <m.div {...rowMotion(0)} className="flex items-center gap-2 pl-3 pr-2 pt-2">
            <div className={`min-w-0 flex-1${fixedOpen ? '' : ' cursor-pointer'}`} onClick={fixedOpen ? undefined : () => toggle(false)}>{status}</div>
            {statusAction}
          </m.div>
          {rows.map((row, index) => (
            <m.div key={index} {...rowMotion(index + 1)}>{row}</m.div>
          ))}
        </div>
      </m.div>

      {!fixedOpen && (
      <m.div
        initial={false}
        animate={open ? { opacity: 0, scale: 1.5 } : { opacity: 1, scale: 1 }}
        transition={open
          ? { duration: 0.28, ease: EASE, opacity: { duration: 0.2, ease: EASE } }
          : { duration: 0.34, ease: SPRING, delay: 0.17, opacity: { duration: 0.2, ease: EASE, delay: 0.19 } }}
        className={`absolute bottom-0 left-0 h-10 w-10 ${open ? 'pointer-events-none' : ''}`}
      >
        <button
          ref={avatarRef}
          type="button"
          aria-label={badges.label}
          aria-expanded={open}
          onClick={(event) => {
            toggle(true);
            // Aberto pelo teclado, o foco segue para o cartão.
            if (event.detail === 0) requestAnimationFrame(() => panelRef.current?.focus({ preventScroll: true }));
          }}
          className="relative block h-10 w-10 cursor-pointer rounded-full transition-[filter] duration-quick ease-out hover:brightness-110 focus-visible:!outline-offset-[5px] focus-visible:!outline-on-surface"
        >
          <AvatarFace
            nickname={nickname}
            avatarUrl={avatarUrl}
            className={`h-10 w-10 rounded-full transition-shadow duration-quick ease-out ${
              speaking ? 'shadow-[0_0_0_2px_rgb(var(--c-surface)),0_0_0_4px_rgb(var(--c-primary))]' : ''
            }`}
            initialsClassName="text-callout font-bold"
          />
          {badges.top && (
            <Badge className="-top-1 bg-live" icon={badges.top === 'sharing' ? 'screen_share' : 'videocam'} />
          )}
          {badges.bottom && (
            <Badge className="-bottom-1 bg-red-500" icon={badges.bottom === 'audio' ? 'headset_off' : 'mic_off'} />
          )}
        </button>
      </m.div>
      )}
    </div>
  );
}

function Badge({ icon, className }: { icon: string; className: string }) {
  return (
    <span aria-hidden className={`absolute -right-1 flex h-[18px] w-[18px] items-center justify-center rounded-full text-white ring-2 ring-surface ${className}`}>
      <Icon name={icon} size={11} strokeWidth={2.25} />
    </span>
  );
}
