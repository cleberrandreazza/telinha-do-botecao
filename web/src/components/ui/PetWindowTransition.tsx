import type { ReactNode } from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { AnimatePresence, motion, useAnimationControls } from 'motion/react';
import {
  beginPetExit,
  cancelPetExit,
  completePetExit,
  createPetExitState,
  petContentState,
  petExitSignal,
  type PetExitTicket,
} from '../../lib/petWindowTransition';

interface PetWindowTransitionProps {
  isOpen: boolean;
  /** `request` identifica a saída que concluiu (ver petWindowTransition.ts). */
  onExited: (request?: number) => void;
  children: ReactNode;
  className?: string;
  enabled?: boolean;
  screenKey?: string;
  animateWhen?: boolean;
  /** Anima a visibilidade, mas mantém os filhos montados depois da saída. */
  keepMounted?: boolean;
  /** Pedido do PET dono da transição; invalida animações antigas. */
  exitRequest?: number;
}

const OPEN = { opacity: 1, scale: 1, y: 0 };
const HIDDEN_ENTER = { opacity: 0, scale: 0.96, y: 8 };
const HIDDEN_KEPT = { opacity: 0, scale: 0.96, y: 6 };
const EXIT = { opacity: 0, scale: 0.96, y: 6 };

export default function PetWindowTransition({
  isOpen,
  onExited,
  children,
  className = 'fixed inset-0',
  enabled = true,
  screenKey = 'pet-window-transition',
  animateWhen = true,
  keepMounted = false,
  exitRequest = 0,
}: PetWindowTransitionProps) {
  const controls = useAnimationControls();
  const exitStateRef = useRef(createPetExitState());
  const pendingTicketRef = useRef<PetExitTicket | null>(null);
  /** O conteúdo está (ou está indo) para o estado visível. */
  const visibleRef = useRef(isOpen);
  const previousOpenRef = useRef(isOpen);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const exitRequestRef = useRef(exitRequest);
  exitRequestRef.current = exitRequest;
  const onExitedRef = useRef(onExited);
  onExitedRef.current = onExited;
  const mountedRef = useRef(true);
  /** Conteúdo persistente (Room): `inert` enquanto escondido, sem desmontar. */
  const contentRef = useRef<HTMLDivElement>(null);
  const content = petContentState(isOpen, enabled, animateWhen);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // Desmontar durante a saída não pode deixar o App preso em
      // `petWindowClosing`. A conclusão usa o mesmo bilhete: um pedido novo ou
      // uma transição reaberta continua sendo recusado por `completePetExit`.
      const ticket = exitStateRef.current.active;
      if (!ticket) return;
      const result = completePetExit(
        exitStateRef.current,
        ticket,
        exitRequestRef.current,
        !isOpenRef.current,
      );
      exitStateRef.current = result.state;
      if (result.completed) onExitedRef.current(ticket.request);
    };
  }, []);

  const notifyExit = useCallback((ticket: PetExitTicket) => {
    const result = completePetExit(
      exitStateRef.current,
      ticket,
      exitRequestRef.current,
      !isOpenRef.current,
    );
    exitStateRef.current = result.state;
    if (result.completed && mountedRef.current) onExitedRef.current(ticket.request);
  }, []);

  // Entrada: um estado aberto cancela qualquer saída pendente. A ordem
  // `animateWhen` → animação continua valendo (esconde e espera a revelação).
  useLayoutEffect(() => {
    if (!isOpen) return;
    exitStateRef.current = cancelPetExit(exitStateRef.current);
    pendingTicketRef.current = null;
    if (!enabled) {
      if (keepMounted) {
        controls.set(OPEN);
        visibleRef.current = true;
      } else {
        visibleRef.current = true;
      }
      return;
    }
    // Conteúdo persistente que já está à vista não some para entrar de novo.
    if (keepMounted && animateWhen && previousOpenRef.current && visibleRef.current) return;
    controls.set(keepMounted ? HIDDEN_KEPT : HIDDEN_ENTER);
    if (!animateWhen) {
      visibleRef.current = false;
      return;
    }
    visibleRef.current = true;
    void controls.start({
      ...OPEN,
      transition: { duration: 0.18, ease: [0.16, 1, 0.3, 1] },
    });
  }, [animateWhen, controls, enabled, isOpen, keepMounted, screenKey]);

  // Saída: cada fechamento tem um bilhete próprio. Se a transição já estava
  // fechada, a conclusão é imediata; se anima, só o bilhete atual conclui.
  useLayoutEffect(() => {
    const wasOpen = previousOpenRef.current;
    previousOpenRef.current = isOpen;
    if (isOpen) return;

    const active = exitStateRef.current.active;
    if (active && active.request !== exitRequest) {
      // Pedido antigo: não pode finalizar a ação nova do PET.
      exitStateRef.current = cancelPetExit(exitStateRef.current);
      pendingTicketRef.current = null;
    }
    if (!wasOpen) return;

    const signal = petExitSignal({ enabled, visible: visibleRef.current, keepMounted });
    const started = beginPetExit(exitStateRef.current, exitRequest, signal !== 'none');
    exitStateRef.current = started.state;
    if (!started.ticket) return;
    if (started.complete) {
      visibleRef.current = false;
      notifyExit(started.ticket);
      return;
    }
    if (!started.animate) return;
    if (signal === 'controls') {
      const ticket = started.ticket;
      void controls.start({
        ...EXIT,
        transition: { duration: 0.13, ease: [0.4, 0, 1, 1] },
      }).then(() => notifyExit(ticket)).catch(() => {});
    } else if (signal === 'presence') {
      // O AnimatePresence mantém o filho montado durante a saída.
      pendingTicketRef.current = started.ticket;
    } else {
      // Já está fechado visualmente: não espera uma animação que não acontece.
      visibleRef.current = false;
      notifyExit(started.ticket);
    }
  }, [controls, enabled, exitRequest, isOpen, keepMounted, notifyExit]);

  const handleExitComplete = () => {
    const ticket = pendingTicketRef.current;
    pendingTicketRef.current = null;
    if (ticket) notifyExit(ticket);
  };

  // `inert` tira a Room escondida do foco sequencial, do foco programático e
  // da árvore de acessibilidade sem desmontar nada. React 18 não tipa o
  // atributo, então ele é aplicado pelo DOM (HTMLElement.inert).
  useLayoutEffect(() => {
    const node = contentRef.current;
    if (!keepMounted || !node) return;
    node.inert = content.hidden;
  }, [content.hidden, keepMounted]);

  if (keepMounted) {
    // Escondido à espera da revelação (`animateWhen` falso) também não pode
    // receber clique: a Room só fica interativa quando está de fato aberta.
    return (
      <motion.div
        ref={contentRef}
        initial={false}
        animate={controls}
        className={className}
        style={content.interactive ? undefined : { pointerEvents: 'none' }}
        aria-hidden={content.hidden}
      >
        {children}
      </motion.div>
    );
  }

  if (!enabled) return isOpen ? <>{children}</> : null;

  // O filho em saída mantém as props do último render aberto. Ali,
  // `animateWhen` falso significa que a entrada o deixou invisível à espera da
  // revelação: a saída precisa ser imediata, sem animação visual, e sem
  // interceptar clique enquanto o AnimatePresence o remove.
  const exitSignal = petExitSignal({ enabled, visible: animateWhen, keepMounted: false });

  return (
    <AnimatePresence onExitComplete={handleExitComplete}>
      {isOpen && (
        <motion.div
          initial={HIDDEN_ENTER}
          animate={controls}
          exit={exitSignal === 'none' ? undefined : {
            ...EXIT,
            transition: { duration: 0.13, ease: [0.4, 0, 1, 1] },
          }}
          style={exitSignal === 'none' ? { pointerEvents: 'none' } : undefined}
          className={className}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
