import { useEffect, useRef, useState, type ReactNode } from 'react';
import Icon from './Icon';

interface ScrollRailProps {
  /** Nome da fileira, para as setas ("Próximo em …"). */
  label: string;
  /** Quantidade de itens: muda, a fileira mede de novo se há o que rolar. */
  count: number;
  children: ReactNode;
  /** Classes do contorno (margens, como -mx-10 para ir de ponta a ponta). */
  className?: string;
  /** Classes da faixa que rola: recuo, espaço entre itens e folga para o hover. */
  trackClassName?: string;
  arrowLeft?: string;
  arrowRight?: string;
  /** Altura das setas na faixa (o meio da imagem, não do texto). */
  arrowTop?: string;
  /** Degradê nas bordas quando há mais para rolar. Desligue sobre fundo com imagem. */
  fades?: boolean;
}

/**
 * Fileira horizontal do catálogo: sem barra de rolagem, rolagem suave e setas redondas
 * que só aparecem quando há mais conteúdo daquele lado. Folga em cima e embaixo da faixa
 * para o item subir no hover e a sombra não ser recortada pela rolagem.
 */
export default function ScrollRail({
  label,
  count,
  children,
  className = '',
  trackClassName = 'gap-3 pb-6 pt-3',
  arrowLeft = 'left-2',
  arrowRight = 'right-2',
  arrowTop = 'top-[42%]',
  fades = true,
}: ScrollRailProps) {
  const scroller = useRef<HTMLUListElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const measure = () => {
      const max = node.scrollWidth - node.clientWidth;
      const left = node.scrollLeft > 4;
      const right = max - node.scrollLeft > 4;
      setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    node.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      node.removeEventListener('scroll', measure);
    };
  }, [count]);

  function move(direction: -1 | 1) {
    const node = scroller.current;
    if (!node) return;
    node.scrollBy({ left: direction * Math.max(node.clientWidth * 0.85, 160), behavior: 'smooth' });
  }

  const button = `absolute ${arrowTop} z-10 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-black/75 text-white shadow-modal transition-[opacity,transform] duration-200 hover:scale-105 hover:bg-black animate-fade-in`;
  const fade = 'pointer-events-none absolute inset-y-0 z-[5] w-16 transition-opacity duration-300';
  return (
    <div className={`relative ${className}`}>
      <ul ref={scroller} className={`flex items-start overflow-x-auto scroll-smooth [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${trackClassName}`}>
        {children}
      </ul>
      {fades && (
        <>
          <div aria-hidden className={`${fade} left-0 bg-gradient-to-r from-background to-transparent ${edges.left ? 'opacity-100' : 'opacity-0'}`} />
          <div aria-hidden className={`${fade} right-0 bg-gradient-to-l from-background to-transparent ${edges.right ? 'opacity-100' : 'opacity-0'}`} />
        </>
      )}
      {edges.left && (
        <button type="button" aria-label={`Anterior em ${label}`} onClick={() => move(-1)} className={`${button} ${arrowLeft}`}>
          <Icon name="chevron_left" size={22} />
        </button>
      )}
      {edges.right && (
        <button type="button" aria-label={`Próximo em ${label}`} onClick={() => move(1)} className={`${button} ${arrowRight}`}>
          <Icon name="chevron_right" size={22} />
        </button>
      )}
    </div>
  );
}
