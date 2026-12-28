import { useEffect, useId, useRef, useState } from 'react';
import { AnimatePresence, m } from 'motion/react';
import type { PeerInfo, StreamPreviewSnapshot } from '../lib/types';
import { STAGE_CONTROL_SELECTOR } from '../lib/stageInteraction';
import type { StageArrangement } from '../lib/stageLayout';
import { usePlayerChromeShown } from '../hooks/usePlayerChrome';
import { useMediaQuery } from '../hooks/useMediaQuery';
import StageOrderList from './StageOrderList';
import StreamPreviewStage from './StreamPreviewStage';
import Icon from './ui/Icon';

export interface StageMenuLive {
  peer: PeerInfo;
  preview: StreamPreviewSnapshot | null;
  viewerCount: number;
}

interface LiveStageMenuProps {
  /** Lives que podem entrar no palco (fora dele, incluindo as bloqueadas pelo limite do site). */
  outside: StageMenuLive[];
  /** Lives no palco: a seção para arrastar e remover aparece com mais de uma (no toque, sempre). */
  stage: PeerInfo[];
  /** Room escondida pelo PET: o Escape não é deste menu. */
  hidden: boolean;
  /** Chat aberto como cartão na direita: o menu fica fechado para não se sobrepor. */
  chatOpen: boolean;
  onAdd: (peerId: string) => void;
  onRemove: (peerId: string) => void;
  onReorder: (peerId: string, toIndex: number) => void;
  /** Ordenação do palco em vigor ("Caber na tela" ou "Linha"). */
  arrangement: StageArrangement;
  /** Troca a ordenação; a sala salva a escolha para a próxima abertura. */
  onArrangementChange: (next: StageArrangement) => void;
}

/** Opções do seletor de ordenação, na ordem em que aparecem. */
const ARRANGEMENT_OPTIONS: readonly (readonly [StageArrangement, string])[] = [
  ['fit', 'Caber na tela'],
  ['line', 'Linha'],
];

/** Largura do painel, que é também a distância do deslize. */
const PANEL_WIDTH = 236;
const PANEL_CLASS =
  'pointer-events-auto flex min-h-0 w-[236px] flex-col overflow-hidden rounded-l-2xl border border-r-0 border-line bg-surface/95 shadow-float backdrop-blur-md';
const SLIDE = { duration: 0.3, ease: 'easeOut' } as const;

/**
 * Aba na borda direita do palco com as outras lives. Abaixo de `lg` ela fica na faixa livre do dock,
 * sem cobrir vídeo. Abre um painel que acrescenta lives ao palco
 * e organiza as que já estão nele.
 */
export default function LiveStageMenu({ outside, stage, hidden, chatOpen, onAdd, onRemove, onReorder, arrangement, onArrangementChange }: LiveStageMenuProps) {
  const [open, setOpen] = useState(false);
  const [tabFocused, setTabFocused] = useState(false);
  /** Mouse na aba: ele saiu do player, que esconde os controles, mas a aba não pode sumir embaixo dele. */
  const [tabHovered, setTabHovered] = useState(false);
  /** O deslize de fechar terminou: só então o painel sai da tela. */
  const [settledClosed, setSettledClosed] = useState(true);
  const tabRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const chromeShown = usePlayerChromeShown();
  const wide = useMediaQuery('(min-width: 1024px)');
  const coarse = useMediaQuery('(pointer: coarse)');

  // Lives para abrir ou mais de uma no palco (é por aqui que se troca a ordem).
  const useful = outside.length > 0 || stage.length > 1;
  const showStage = stage.length > 1 || (coarse && stage.length > 0);
  const shown = !chatOpen && (useful || open);
  const isOpen = open && !chatOpen;

  useEffect(() => {
    if (chatOpen) setOpen(false);
  }, [chatOpen]);

  // Sobrou uma live só, sem outras para abrir: com mouse não há nada para fazer no menu.
  useEffect(() => {
    if (!useful && !coarse) setOpen(false);
  }, [useful, coarse]);

  useEffect(() => {
    if (!isOpen || hidden) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      tabRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, hidden]);

  // Clique fora fecha. Na imagem de uma live, esse clique só fecha: não destaca a live junto.
  useEffect(() => {
    if (!isOpen || hidden) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (tabRef.current?.contains(target) || document.getElementById(panelId)?.contains(target)) return;
      setOpen(false);
      if (!target.closest('[data-live-slot]') || target.closest(STAGE_CONTROL_SELECTOR)) return;
      const swallow = (click: MouseEvent) => click.stopPropagation();
      window.addEventListener('click', swallow, { capture: true, once: true });
      // O clique vem logo depois de soltar; sem ele (arraste), o próximo clique não pode ser engolido.
      const release = () => {
        window.removeEventListener('pointerup', release, true);
        window.removeEventListener('pointercancel', release, true);
        window.setTimeout(() => window.removeEventListener('click', swallow, true), 50);
      };
      window.addEventListener('pointerup', release, true);
      window.addEventListener('pointercancel', release, true);
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [isOpen, hidden, panelId]);

  if (!shown) return null;

  // Fechado, a aba segue os controles do player; com foco de teclado ela aparece.
  const tabVisible = isOpen || chromeShown !== false || tabFocused || tabHovered;

  const tab = (
    <button
      ref={tabRef}
      type="button"
      aria-expanded={isOpen}
      aria-controls={panelId}
      aria-label={isOpen ? 'Fechar menu do palco' : outside.length > 0 ? `Abrir outras lives (${outside.length})` : 'Organizar o palco'}
      onClick={() => {
        setSettledClosed(false);
        setOpen((value) => !value);
      }}
      onMouseEnter={() => setTabHovered(true)}
      onMouseLeave={() => setTabHovered(false)}
      onFocus={(event) => setTabFocused(event.currentTarget.matches(':focus-visible'))}
      onBlur={() => setTabFocused(false)}
      className={`flex cursor-pointer items-center gap-1 border border-line bg-surface/95 text-on-surface shadow-float backdrop-blur-md transition-opacity duration-fast max-lg:h-10 max-lg:rounded-full max-lg:px-4 lg:flex-col lg:rounded-l-xl lg:border-r-0 lg:px-1.5 lg:py-3 ${
        tabVisible ? 'opacity-100' : 'lg:pointer-events-none lg:opacity-0'
      }`}
    >
      {outside.length > 0 ? (
        <>
          <span className="h-2 w-2 rounded-full bg-live" aria-hidden />
          <span className="text-caption font-bold tabular-nums">{outside.length}</span>
        </>
      ) : (
        <Icon name="grid_view" size={18} />
      )}
      <Icon name={isOpen ? 'chevron_right' : 'chevron_left'} size={18} className="max-lg:rotate-90" />
    </button>
  );

  const content = (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
      {showStage && (
        <section aria-label="No palco" className="mb-3">
          <h2 className="px-1 pb-1 text-label font-semibold text-on-surface">No palco</h2>
          <div className="mb-2 grid grid-cols-2 gap-1" role="group" aria-label="Ordenação do palco">
            {ARRANGEMENT_OPTIONS.map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={arrangement === value}
                onClick={() => onArrangementChange(value)}
                className={`cursor-pointer rounded-lg border px-2 py-1.5 text-caption font-medium transition-colors ${arrangement === value ? 'border-primary bg-primary/10 text-primary' : 'border-outline-variant/40 bg-surface-container/60 text-on-surface hover:bg-surface-container'}`}
              >
                {label}
              </button>
            ))}
          </div>
          <StageOrderList stage={stage} onReorder={onReorder} onRemove={onRemove} />
        </section>
      )}
      {(outside.length > 0 || !showStage) && (
        <h2 className="px-1 pb-2 text-label font-semibold text-on-surface">Outras lives</h2>
      )}
      {outside.length === 0 ? (
        <p className="px-1 py-2 text-center text-caption text-on-surface-variant">Todas já estão no palco.</p>
      ) : (
          <ul className="grid gap-3">
            {outside.map((live) => (
              <li key={live.peer.id}>
                <StreamPreviewStage
                  peer={live.peer}
                  preview={live.preview}
                  viewerCount={live.viewerCount}
                  onWatch={() => onAdd(live.peer.id)}
                />
              </li>
            ))}
          </ul>
      )}
    </div>
  );

  // Aba e painel são uma peça só: um único deslize, então nunca abre vão entre os dois.
  // A aba fica a 40% da faixa e o painel cresce em volta desse ponto, por isso ela encosta nele com qualquer altura.
  if (wide) {
    return (
      <m.div
        className="pointer-events-none absolute bottom-36 right-0 top-[70px] z-30 flex w-[236px] flex-col"
        initial={false}
        animate={{ x: isOpen ? 0 : PANEL_WIDTH }}
        transition={SLIDE}
        onAnimationComplete={() => setSettledClosed(!isOpen)}
      >
        <div className="pointer-events-auto absolute right-full top-[40%] -translate-y-1/2">{tab}</div>
        <div className="flex-[40_0_0%]" />
        {(isOpen || !settledClosed) && (
          <div id={panelId} role="region" aria-label="Menu do palco" className={PANEL_CLASS}>
            {content}
          </div>
        )}
        <div className="flex-[60_0_0%]" />
      </m.div>
    );
  }

  return (
    <>
      <div className="absolute bottom-5 left-1/2 z-30 -translate-x-1/2">{tab}</div>
      <AnimatePresence>
        {isOpen && (
          <div key="panel" className="pointer-events-none absolute bottom-24 right-0 top-3 z-30 flex flex-col">
            <m.div
              id={panelId}
              role="region"
              aria-label="Menu do palco"
              className={PANEL_CLASS}
              initial={{ x: PANEL_WIDTH }}
              animate={{ x: 0 }}
              exit={{ x: PANEL_WIDTH }}
              transition={SLIDE}
            >
              {content}
            </m.div>
          </div>
        )}
      </AnimatePresence>
    </>
  );
}
