import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** Distância entre o gatilho e o card (a seta ocupa parte desse vão). */
export const HOVER_HINT_GAP_PX = 10;
const VIEWPORT_MARGIN = 8;

export type HoverHintPlacement = 'top' | 'bottom';
type HoverHintAlign = 'center' | 'start' | 'end';

export interface HoverHintProps {
  children: ReactNode;
  /** Texto curto (equivalente ao antigo `title`). */
  hint?: string;
  /** Título em caps (estilo dock / audiência). */
  heading?: string;
  /** Corpo abaixo do heading. */
  body?: string;
  /** Conteúdo customizado no card. */
  content?: ReactNode;
  placement?: HoverHintPlacement;
  align?: HoverHintAlign;
  /** Se true, não mostra o card (só o filho). */
  hideHint?: boolean;
  className?: string;
  /** Mantido por compatibilidade; o card vai para o body com z-index fixo. */
  zIndexClass?: string;
}

/**
 * Há um menu/popover aberto (gatilho com `aria-haspopup` e `aria-expanded="true"`)? Enquanto houver,
 * os tooltips de fora ficam quietos: um card flutuando sobre o menu escondia e bloqueava os itens.
 * Os tooltips de dentro do próprio menu continuam valendo.
 */
function popoverOpenOutside(anchor: HTMLElement | null): boolean {
  if (typeof document === 'undefined') return false;
  const triggers = document.querySelectorAll('[aria-haspopup][aria-expanded="true"]');
  if (triggers.length === 0) return false;
  return !anchor?.closest('[role="menu"], [role="dialog"], [role="listbox"]');
}

interface TipPlace {
  top: number;
  left: number;
  /** Centro da seta, em px a partir da esquerda do card. */
  arrow: number;
  placement: HoverHintPlacement;
}

export function HoverHint({
  children,
  hint,
  heading,
  body,
  content,
  placement = 'top',
  align = 'center',
  hideHint = false,
  className = '',
}: HoverHintProps) {
  const tipId = useId();
  const anchorRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<TipPlace | null>(null);
  const hasHint = Boolean(content || heading || body || hint);

  const clearClose = () => {
    if (closeTimer.current !== null) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  const show = () => {
    clearClose();
    if (hideHint || popoverOpenOutside(anchorRef.current)) return;
    setOpen(true);
  };

  const hide = () => {
    clearClose();
    closeTimer.current = setTimeout(() => setOpen(false), 80);
  };

  // Escondido (ex.: menu do botão aberto): fecha de vez, para não reaparecer sozinho depois.
  useEffect(() => {
    if (!hideHint) return;
    clearClose();
    setOpen(false);
  }, [hideHint]);

  // Clique em qualquer lugar dispensa o tooltip (como em qualquer toolbar). Abrir um menu é um clique,
  // então o card que estava no ar some junto, antes de cobrir o menu.
  useEffect(() => {
    if (!open) return;
    const dismiss = () => {
      clearClose();
      setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [open]);

  const measure = useCallback(() => {
    const anchor = anchorRef.current;
    const tip = tipRef.current;
    if (!anchor || !tip) return;
    const rect = anchor.getBoundingClientRect();
    const tipWidth = tip.offsetWidth;
    const tipHeight = tip.offsetHeight;
    if (tipWidth === 0 || tipHeight === 0) return;

    let left =
      align === 'start'
        ? rect.left
        : align === 'end'
          ? rect.right - tipWidth
          : rect.left + rect.width / 2 - tipWidth / 2;
    left = Math.max(VIEWPORT_MARGIN, Math.min(left, window.innerWidth - tipWidth - VIEWPORT_MARGIN));

    let used: HoverHintPlacement = placement;
    let top = placement === 'top' ? rect.top - HOVER_HINT_GAP_PX - tipHeight : rect.bottom + HOVER_HINT_GAP_PX;
    if (placement === 'top' && top < VIEWPORT_MARGIN) {
      used = 'bottom';
      top = rect.bottom + HOVER_HINT_GAP_PX;
    } else if (placement === 'bottom' && top + tipHeight > window.innerHeight - VIEWPORT_MARGIN) {
      used = 'top';
      top = rect.top - HOVER_HINT_GAP_PX - tipHeight;
    }
    top = Math.max(VIEWPORT_MARGIN, Math.min(top, window.innerHeight - tipHeight - VIEWPORT_MARGIN));

    const anchorCenter = rect.left + rect.width / 2;
    const arrow = Math.max(14, Math.min(anchorCenter - left, tipWidth - 14));
    setPlace({ top, left, arrow, placement: used });
  }, [align, placement]);

  useLayoutEffect(() => {
    if (!open) {
      setPlace(null);
      return;
    }
    measure();
    const onMove = () => measure();
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  }, [open, measure, hint, heading, body]);

  if (!hasHint) {
    return <>{children}</>;
  }

  const setsDisplay = /(^|\s)(?:[\w-]+:)*(?:hidden|block|flex|inline-flex|inline-block|grid)(?:\s|$)/.test(className);
  const arrowOnTop = (place?.placement ?? placement) === 'bottom';

  return (
    <div
      ref={anchorRef}
      className={`relative ${setsDisplay ? '' : 'inline-flex'} ${className}`}
      // No toque o navegador emula mouseenter/mouseleave e a dica ficava presa por cima da tela seguinte.
      onPointerEnter={(event) => { if (event.pointerType !== 'touch') show(); }}
      onPointerLeave={(event) => { if (event.pointerType !== 'touch') hide(); }}
      // Só foco de teclado: o clique também dá foco e reabria a dica por cima da tela que ele abriu.
      onFocus={(event) => { if (event.target.matches(':focus-visible')) show(); }}
      onBlur={hide}
    >
      {children}
      {open && !hideHint &&
        createPortal(
          <div
            ref={tipRef}
            id={tipId}
            role="tooltip"
            style={{
              position: 'fixed',
              top: place?.top ?? 0,
              left: place?.left ?? 0,
              zIndex: 400,
              visibility: place ? 'visible' : 'hidden',
            }}
            className={`${content ? '' : 'pointer-events-none '}w-max min-w-0 max-w-[min(280px,calc(100vw-1rem))] rounded-xl border border-line bg-surface-container-low px-3 py-2 shadow-modal backdrop-blur-xl`}
            onPointerEnter={content ? (event) => { if (event.pointerType !== 'touch') show(); } : undefined}
            onPointerLeave={content ? (event) => { if (event.pointerType !== 'touch') hide(); } : undefined}
          >
            <span
              className={`pointer-events-none absolute block h-0 w-0 -translate-x-1/2 border-x-[7px] border-x-transparent ${
 arrowOnTop
 ? '-top-[7px] border-b-[7px] border-b-line'
 : '-bottom-[7px] border-t-[7px] border-t-line'
 }`}
              style={{ left: place?.arrow ?? '50%' }}
              aria-hidden
            />
            <span
              className={`pointer-events-none absolute block h-0 w-0 -translate-x-1/2 border-x-[6px] border-x-transparent ${
 arrowOnTop
 ? '-top-[6px] border-b-[6px] border-b-surface-container-low'
 : '-bottom-[6px] border-t-[6px] border-t-surface-container-low'
 }`}
              style={{ left: place?.arrow ?? '50%' }}
              aria-hidden
            />
            {content ?? (
              <>
                {heading ? (
                  <p className="text-micro font-semibold uppercase tracking-wider text-on-surface-variant">{heading}</p>
                ) : null}
                {body ? (
                  <p className={`text-caption text-on-surface-variant ${heading ? 'mt-1' : ''}`}>{body}</p>
                ) : null}
                {!heading && !body && hint ? (
                  <p className="text-caption leading-snug text-on-surface">{hint}</p>
                ) : null}
              </>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
