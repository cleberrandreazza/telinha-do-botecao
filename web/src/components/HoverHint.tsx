import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** Distância entre o gatilho e o card (a seta ocupa parte desse vão). */
export const HOVER_HINT_GAP_PX = 10;
const VIEWPORT_MARGIN = 8;

type HoverHintPlacement = 'top' | 'bottom';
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
    setOpen(true);
  };

  const hide = () => {
    clearClose();
    closeTimer.current = setTimeout(() => setOpen(false), 80);
  };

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

  if (hideHint || !hasHint) {
    return <>{children}</>;
  }

  const setsDisplay = /(^|\s)(?:[\w-]+:)*(?:hidden|block|flex|inline-flex|inline-block|grid)(?:\s|$)/.test(className);
  const arrowOnTop = (place?.placement ?? placement) === 'bottom';

  return (
    <div
      ref={anchorRef}
      className={`relative max-w-full ${setsDisplay ? '' : 'inline-flex'} ${className}`}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
    >
      {children}
      {open &&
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
            className="w-max min-w-0 max-w-[min(280px,calc(100vw-1rem))] rounded-xl border border-[#272a37] bg-[#18191c]/98 px-3 py-2 shadow-2xl backdrop-blur-xl"
            onMouseEnter={show}
            onMouseLeave={hide}
          >
            <span
              className={`pointer-events-none absolute block h-0 w-0 -translate-x-1/2 border-x-[7px] border-x-transparent ${
                arrowOnTop
                  ? '-top-[7px] border-b-[7px] border-b-[#272a37]'
                  : '-bottom-[7px] border-t-[7px] border-t-[#272a37]'
              }`}
              style={{ left: place?.arrow ?? '50%' }}
              aria-hidden
            />
            <span
              className={`pointer-events-none absolute block h-0 w-0 -translate-x-1/2 border-x-[6px] border-x-transparent ${
                arrowOnTop
                  ? '-top-[6px] border-b-[6px] border-b-[#18191c]'
                  : '-bottom-[6px] border-t-[6px] border-t-[#18191c]'
              }`}
              style={{ left: place?.arrow ?? '50%' }}
              aria-hidden
            />
            {content ?? (
              <>
                {heading ? (
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-on-surface-variant">{heading}</p>
                ) : null}
                {body ? (
                  <p className={`text-[11px] text-on-surface-variant ${heading ? 'mt-1' : ''}`}>{body}</p>
                ) : null}
                {!heading && !body && hint ? (
                  <p className="text-[11px] leading-snug text-on-surface">{hint}</p>
                ) : null}
              </>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
