import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { m, type Transition } from 'motion/react';
import { usePlayerChromeShown } from '../hooks/usePlayerChrome';
import { CHAT_ICON_PX, floatingChatLayout } from '../lib/floatingChat';
import { isLivePipElement } from '../lib/livePip';
import { HoverHint } from './HoverHint';
import Icon from './ui/Icon';

const EASE: [number, number, number, number] = [0.2, 0.8, 0.2, 1];
/** Passa um pouco do tamanho final e volta. */
const SPRING: [number, number, number, number] = [0.3, 1.15, 0.45, 1];
const OPEN: Transition = { duration: 0.42, ease: SPRING };
const CLOSE: Transition = { duration: 0.26, ease: EASE, delay: 0.04 };

/** Mensagem nova com os controles escondidos: por quanto tempo o ícone volta para mostrar o número. */
const PING_MS = 5_000;

interface FloatingChatProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  unread: number;
  /** Tem vídeo com a barra do player na borda de baixo: o chat fica acima dela e some junto. */
  overPlayer: boolean;
  /** Mouse parado. Só vale sem player na tela: com player, o ícone segue os controles dele. */
  idle: boolean;
  /** Painel Fila/Pessoas aberto à direita do player. */
  sidePanel: { width: number; close: () => void } | null;
  /** Room escondida pelo PET: sem atalhos de teclado próprios. */
  hidden: boolean;
  children: (state: { full: boolean }) => ReactNode;
}

/**
 * Chat da sala: um ícone no canto inferior direito que cresce até virar um cartão pequeno por cima
 * do palco. O conteúdo nunca desmonta, então o rascunho e a rolagem sobrevivem a fechar e reabrir.
 */
export default function FloatingChat({ open, onOpenChange, unread, overPlayer, idle, sidePanel, hidden, children }: FloatingChatProps) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const iconRef = useRef<HTMLButtonElement>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  const [held, setHeld] = useState(false);
  const [ping, setPing] = useState(false);
  const [host] = useState(() => {
    const node = document.createElement('div');
    node.style.cssText = 'position:absolute;inset:0;z-index:46;pointer-events:none;overflow:hidden;';
    return node;
  });

  // Em tela cheia o navegador só mostra o que está dentro do elemento: o chat muda de pai junto,
  // sem remontar. O mini player em tela cheia fica sem chat.
  useLayoutEffect(() => {
    const place = () => {
      const fullscreen = document.fullscreenElement;
      const parent = fullscreen && !isLivePipElement(fullscreen) ? fullscreen : anchorRef.current;
      if (!parent || host.parentElement === parent) return;
      const log = host.querySelector('[role="log"]');
      const top = log?.scrollTop ?? 0;
      parent.appendChild(host);
      if (log) log.scrollTop = top;
    };
    place();
    document.addEventListener('fullscreenchange', place);
    const observer = new ResizeObserver(([entry]) => {
      setArea({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(host);
    // Rolar a conversa não pode dar zoom na live que está por baixo.
    const stop = (event: Event) => event.stopPropagation();
    host.addEventListener('wheel', stop);
    return () => {
      document.removeEventListener('fullscreenchange', place);
      observer.disconnect();
      host.removeEventListener('wheel', stop);
      host.remove();
    };
  }, [host]);

  const layout = floatingChatLayout({ area, aboveBar: overPlayer, sidePanel: sidePanel?.width ?? 0 });

  // Sem espaço para os dois, o que abriu por último fica.
  const crowded = open && sidePanel !== null && !layout.fitsBesidePanel;
  const lastOpened = useRef<'chat' | 'panel'>('chat');
  const wasOpen = useRef(open);
  if (open !== wasOpen.current) {
    if (open) lastOpened.current = 'chat';
    wasOpen.current = open;
  }
  const hadPanel = useRef(sidePanel !== null);
  if ((sidePanel !== null) !== hadPanel.current) {
    if (sidePanel) lastOpened.current = 'panel';
    hadPanel.current = sidePanel !== null;
  }
  useEffect(() => {
    if (!crowded) return;
    if (lastOpened.current === 'chat') sidePanel?.close();
    else onOpenChange(false);
  }, [crowded, sidePanel, onOpenChange]);

  const lastUnread = useRef(unread);
  useEffect(() => {
    const grew = unread > lastUnread.current;
    lastUnread.current = unread;
    if (unread === 0) setPing(false);
    if (!grew) return;
    setPing(true);
    const timer = window.setTimeout(() => setPing(false), PING_MS);
    return () => window.clearTimeout(timer);
  }, [unread]);

  const close = useCallback((returnFocus: boolean) => {
    onOpenChange(false);
    if (returnFocus) requestAnimationFrame(() => iconRef.current?.focus({ preventScroll: true }));
  }, [onOpenChange]);

  // React 18 não repassa `inert`: aplicado pelo DOM, como no DockShell. Antes dos efeitos comuns,
  // porque o ChatPanel foca o campo ao abrir e nada inerte recebe foco.
  useLayoutEffect(() => {
    if (cardRef.current) cardRef.current.inert = !open;
    if (iconRef.current) iconRef.current.inert = open;
    if (open) setHeld(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      // Foto ampliada e dicas vivem fora do cartão, mas fazem parte dele.
      if (rootRef.current?.contains(target) || target?.closest?.('[role="tooltip"], [data-chat-layer]')) return;
      close(false);
    };
    // Clique num iframe (YouTube, Vimeo) não chega ao documento: a janela só perde o foco.
    const onBlur = () => {
      if (document.activeElement?.tagName === 'IFRAME') close(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || hidden || event.isComposing) return;
      if (document.querySelector('[data-chat-layer]')) return;
      const focused = document.activeElement;
      // Esc com o foco em outra janela do app (Configurações, menus) é dela.
      if (focused && focused !== document.body && !rootRef.current?.contains(focused)) return;
      event.stopPropagation();
      close(true);
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [open, hidden, close]);

  const playerShown = usePlayerChromeShown() ?? !idle;
  const iconShown = layout.iconFits && (!overPlayer || playerShown || held || ping);
  const shown = open || iconShown;
  const full = open && layout.full;
  const count = unread > 99 ? '99+' : String(unread);

  return (
    <>
      <div ref={anchorRef} className="contents" />
      {createPortal(
        <div
          ref={rootRef}
          role="region"
          aria-label="Chat da sala"
          className={`absolute h-11 w-11 transition-[right,bottom,opacity] duration-medium ease-out ${shown ? 'pointer-events-auto opacity-100' : 'opacity-0'}`}
          style={{ right: full ? 0 : layout.right, bottom: full ? 0 : layout.bottom }}
          onPointerEnter={() => setHeld(true)}
          onPointerLeave={() => setHeld(false)}
          onFocus={(event) => { if (event.target.matches(':focus-visible')) setHeld(true); }}
          onBlur={() => setHeld(false)}
        >
          <m.div
            initial={false}
            animate={{
              width: open ? layout.width : CHAT_ICON_PX,
              height: open ? layout.height : CHAT_ICON_PX,
              borderRadius: open ? (layout.full ? 0 : 16) : CHAT_ICON_PX / 2,
            }}
            transition={open ? OPEN : CLOSE}
            className={`absolute bottom-0 right-0 overflow-hidden border shadow-float transition-colors duration-fast ${open ? 'border-line bg-surface' : 'border-line-strong bg-surface-container-high'}`}
          >
            <m.div
              ref={cardRef}
              initial={false}
              animate={open ? { opacity: 1, y: 0 } : { opacity: 0, y: 12 }}
              transition={open ? { duration: 0.3, ease: EASE, delay: 0.1 } : { duration: 0.12, ease: EASE }}
              // Tamanho final desde o início: o cartão revela o conteúdo em vez de espremer.
              style={{ width: Math.max(0, layout.width - 2), height: Math.max(0, layout.height - 2) }}
              className="absolute bottom-0 right-0"
            >
              {children({ full: layout.full })}
            </m.div>
          </m.div>

          <m.div
            initial={false}
            animate={open ? { opacity: 0, scale: 1.4 } : { opacity: 1, scale: 1 }}
            transition={open ? { duration: 0.18, ease: EASE } : { duration: 0.26, ease: EASE, delay: 0.12 }}
            className={`absolute inset-0 ${open ? 'pointer-events-none' : ''}`}
          >
            <HoverHint hint="Abrir chat" placement="top" align="end" hideHint={open} className="block">
              <button
                ref={iconRef}
                type="button"
                aria-expanded={open}
                aria-label={unread > 0 ? `Abrir chat, ${count} não lidas` : 'Abrir chat'}
                onClick={() => onOpenChange(true)}
                className="relative flex h-11 w-11 cursor-pointer items-center justify-center rounded-full text-on-surface transition-colors hover:bg-overlay/[0.08]"
              >
                <Icon name="chat" size={20} />
                {unread > 0 && (
                  <span aria-hidden className="absolute -right-1 -top-1 min-w-5 rounded-full bg-primary px-1.5 text-center text-caption font-bold leading-5 tabular-nums text-on-primary ring-2 ring-background">
                    {count}
                  </span>
                )}
              </button>
            </HoverHint>
          </m.div>
        </div>,
        host,
      )}
    </>
  );
}
