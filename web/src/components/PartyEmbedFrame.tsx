import type { RefObject } from 'react';
import { m, type Transition } from 'motion/react';

/** Quanto o quadro sobe para a legenda ficar acima da linha do tempo. */
const CAPTION_LIFT_PX = 56;
/** Os mesmos tempos e curvas que o YouTube usa para subir e descer a legenda com a barra. */
const LIFT: Transition = { duration: 0.25, ease: [0, 0, 0.2, 1] };
const DROP: Transition = { duration: 0.1, ease: [0.4, 0, 1, 1] };

/**
 * Lugar do iframe do YouTube e do Vimeo. A legenda é desenhada dentro do iframe, então não dá para
 * mover só ela: com a legenda ligada, o quadro sobe junto com a barra de controles.
 */
export default function PartyEmbedFrame({ mountRef, lifted }: { mountRef: RefObject<HTMLDivElement>; lifted: boolean }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-black">
      <m.div
        ref={mountRef}
        initial={false}
        animate={{ y: lifted ? -CAPTION_LIFT_PX : 0 }}
        transition={lifted ? LIFT : DROP}
        className="absolute inset-0 overflow-hidden"
      />
    </div>
  );
}
