import { forwardRef, useEffect, useRef, type ReactNode } from 'react';
import { AnimatePresence, m, useIsPresent, usePresenceData } from 'motion/react';
import { screenDirection, type ScreenDirection } from '../lib/screenDirection';

/** 280 ms, curva única da Seção 8. Só transform e opacity. */
export const SCREEN_EASE: [number, number, number, number] = [0.2, 0, 0, 1];
const SCREEN_SHIFT = 16;
const SCREEN_TRANSITION = { duration: 0.28, ease: SCREEN_EASE };

/**
 * Guarda a profundidade anterior e devolve 1 (avançar) ou -1 (voltar).
 * O valor é lido no render da troca; o efeito só memoriza depois, para o
 * Strict Mode não inverter o sentido no segundo render.
 */
export function useScreenDirection(depth: number): ScreenDirection {
  const previous = useRef<number | null>(null);
  const direction = screenDirection(previous.current, depth);
  useEffect(() => {
    previous.current = depth;
  }, [depth]);
  return direction;
}

const ScreenPane = forwardRef<HTMLDivElement, { plain?: boolean; children: ReactNode }>(
  function ScreenPane({ plain = false, children }, ref) {
    const presence = usePresenceData();
    const present = useIsPresent();
    const direction: ScreenDirection = presence === -1 ? -1 : 1;
    const shift = direction * SCREEN_SHIFT;
    const stack = present
      ? { zIndex: 1 }
      : { zIndex: 0, pointerEvents: 'none' as const };
    if (plain) {
      return (
        <m.div
          ref={ref}
          className="absolute inset-0 h-full w-full"
          style={stack}
          initial={false}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: 0 }}
          transition={{ duration: 0 }}
        >
          {children}
        </m.div>
      );
    }
    return (
      <m.div
        ref={ref}
        className="absolute inset-0 h-full w-full"
        style={stack}
        initial={{ opacity: 0, x: shift }}
        animate={{ opacity: 1, x: 0 }}
        exit={{ opacity: 0, x: -shift }}
        transition={SCREEN_TRANSITION}
      >
        {children}
      </m.div>
    );
  },
);

/**
 * Troca de tela com as duas pontas ao mesmo tempo.
 * `plain` é a tela do iframe (YouTube/Vimeo): a anterior sai por completo
 * e o player entra parado, sem transform nem fade por cima do iframe.
 */
export default function ScreenTransition({
  screenKey,
  direction,
  plain = false,
  className = 'relative h-full w-full overflow-hidden',
  children,
}: {
  screenKey: string;
  direction: ScreenDirection;
  plain?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className}>
      <AnimatePresence mode={plain ? 'wait' : 'sync'} initial={false} custom={direction}>
        <ScreenPane key={screenKey} plain={plain}>
          {children}
        </ScreenPane>
      </AnimatePresence>
    </div>
  );
}

/**
 * Abre o detalhe por cima da lista sem desmontar a lista.
 * Avançar: a lista sai para a esquerda e o detalhe entra pela direita.
 * Fechar: o detalhe sai para a direita e a lista volta da esquerda.
 */
export function DetailPush({
  open,
  direction,
  list,
  detail,
}: {
  open: boolean;
  direction: ScreenDirection;
  list: ReactNode;
  detail: ReactNode;
}) {
  return (
    <div className="relative h-full w-full overflow-hidden">
      <m.div
        className="h-full w-full"
        initial={false}
        animate={{ x: open ? -SCREEN_SHIFT : 0, opacity: open ? 0 : 1 }}
        transition={SCREEN_TRANSITION}
        style={{ pointerEvents: open ? 'none' : 'auto' }}
        aria-hidden={open}
      >
        {list}
      </m.div>
      <AnimatePresence custom={direction} initial={false}>
        {open ? <ScreenPane key="detail">{detail}</ScreenPane> : null}
      </AnimatePresence>
    </div>
  );
}
