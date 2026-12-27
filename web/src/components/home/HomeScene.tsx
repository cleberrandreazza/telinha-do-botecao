import { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import type { HomeEntry } from '../../lib/homeEntry';
import tvHover from '../../assets/pet/hover.webp';
import tvActive from '../../assets/pet/active.webp';
import girlSprite from '../../assets/pet/slot2/active.webp';
import astroSprite from '../../assets/pet/slot3/idle.webp';
import henSprite from '../../assets/pet/slot4/idle.webp';

/** A TV muda a cara conforme o modo; a fala acompanha. */
const TV_SPRITE: Record<HomeEntry, string> = { app: tvHover, web: tvActive };
const BALLOON: Record<HomeEntry, string> = {
  app: 'Baixa o app! Aí eu fico na sua área de trabalho.',
  web: 'Fechou! Pelo navegador também dá.',
};

interface HomeSceneProps {
  mode: HomeEntry;
}

/** Cena de pets ao lado do texto. Decorativa: fica escondida para leitores de tela. */
export default function HomeScene({ mode }: HomeSceneProps) {
  const reduceMotion = useReducedMotion();
  // Pulinho da TV a cada troca de modo (não no primeiro desenho).
  const [hop, setHop] = useState(0);
  const lastMode = useRef(mode);
  useEffect(() => {
    if (lastMode.current === mode) return;
    lastMode.current = mode;
    setHop((n) => n + 1);
  }, [mode]);

  return (
    <div aria-hidden="true" className="relative h-[520px] self-end max-[760px]:order-[2] max-[760px]:h-[166px] max-[760px]:w-full max-[760px]:self-stretch">
      <div className="absolute bottom-0 left-[4%] right-0 h-[420px] bg-[radial-gradient(closest-side,#ffb95f38,transparent)] max-[760px]:hidden" />

      <p className="absolute left-[44%] top-[66px] z-[4] w-max max-w-[330px] -translate-x-1/2 rounded-2xl bg-[#ffe9b8] px-5 py-3.5 text-center text-[17px] font-semibold leading-[23px] text-balance text-[#3a1d10] after:absolute after:-bottom-2.5 after:left-1/2 after:-ml-[11px] after:border-[11px] after:border-x-transparent after:border-b-0 after:border-t-[#ffe9b8] after:content-[''] min-[761px]:max-[1080px]:top-[136px] min-[761px]:max-[1080px]:text-[15px] max-[760px]:hidden">
        {BALLOON[mode]}
      </p>

      <div className="absolute bottom-[-14px] left-[44%] z-[2] -translate-x-1/2 max-[760px]:bottom-[-7px] max-[760px]:left-1/2">
        <motion.img
          key={hop}
          src={TV_SPRITE[mode]}
          alt=""
          className="h-[350px] max-w-none min-[761px]:max-[1080px]:h-[280px] max-[760px]:h-[150px]"
          animate={hop > 0 && !reduceMotion ? { y: [0, -18, 0] } : undefined}
          transition={{ duration: 0.35, ease: 'easeOut' }}
        />
      </div>

      <img
        src={girlSprite}
        alt=""
        className="absolute bottom-[-14px] left-0 z-[3] h-[196px] min-[761px]:max-[1080px]:hidden max-[760px]:bottom-[-7px] max-[760px]:h-24"
      />
      <img
        src={astroSprite}
        alt=""
        className="absolute bottom-[-14px] right-[9%] z-[1] -mr-[60px] h-[236px] min-[761px]:max-[1080px]:hidden max-[760px]:bottom-[-7px] max-[760px]:right-[20%] max-[760px]:h-28"
      />
      <img
        src={henSprite}
        alt=""
        className="absolute bottom-[-14px] right-[-34px] z-[3] h-[150px] max-[760px]:bottom-[-7px] max-[760px]:right-0 max-[760px]:h-20"
      />
    </div>
  );
}
