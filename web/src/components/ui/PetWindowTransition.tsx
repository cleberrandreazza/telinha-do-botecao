import type { ReactNode } from 'react';
import { useLayoutEffect } from 'react';
import { AnimatePresence, motion, useAnimationControls } from 'motion/react';

interface PetWindowTransitionProps {
  isOpen: boolean;
  onExited: () => void;
  children: ReactNode;
  className?: string;
  enabled?: boolean;
  screenKey?: string;
  animateWhen?: boolean;
}

export default function PetWindowTransition({ isOpen, onExited, children, className = 'fixed inset-0', enabled = true, screenKey = 'pet-window-transition', animateWhen = true }: PetWindowTransitionProps) {
  const controls = useAnimationControls();

  useLayoutEffect(() => {
    if (!enabled || !isOpen) return;
    controls.set({ opacity: 0, scale: 0.96, y: 8 });
    if (!animateWhen) return;
    void controls.start({
      opacity: 1,
      scale: 1,
      y: 0,
      transition: { duration: 0.18, ease: [0.16, 1, 0.3, 1] },
    });
  }, [animateWhen, controls, enabled, isOpen, screenKey]);

  if (!enabled) return isOpen ? <>{children}</> : null;

  return (
    <AnimatePresence onExitComplete={onExited}>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0, scale: 0.96, y: 8 }}
          animate={controls}
          exit={{
            opacity: 0,
            scale: 0.96,
            y: 6,
            transition: { duration: 0.13, ease: [0.4, 0, 1, 1] },
          }}
          className={className}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
