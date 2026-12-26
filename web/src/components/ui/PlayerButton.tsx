import { HoverHint } from '../HoverHint';
import Icon from './Icon';

/**
 * Botão redondo da barra do player: 36px (ou 40px com `large`), ícone Lucide e HoverHint.
 * No toque, a área que recebe o dedo passa 2px de cada lado (40px) sem mudar o desenho.
 */
export function PlayerButton({
  icon,
  label,
  variant,
  onClick,
  disabled,
  large,
  ariaLabel,
  expanded,
}: {
  icon: string;
  label: string;
  variant?: string;
  onClick?: () => void;
  disabled?: boolean;
  large?: boolean;
  /** Quando o nome acessível precisa ser mais longo que o hint. */
  ariaLabel?: string;
  /** Botão que abre um painel: aberto, a dica some para não cobrir o conteúdo. */
  expanded?: boolean;
  size?: string;
  className?: string;
}) {
  return (
    <HoverHint hint={label} hideHint={expanded} zIndexClass="z-[120]">
      <button
        type="button"
        onClick={() => onClick?.()}
        aria-label={ariaLabel ?? label}
        aria-expanded={expanded}
        disabled={disabled}
        className={`${large ? 'h-10 w-10' : 'h-9 w-9'} relative [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-0.5 [@media(pointer:coarse)]:after:content-[''] flex items-center justify-center rounded-full cursor-pointer transition-[background-color,color,transform] duration-quick ease-out active:scale-[0.94] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent disabled:active:scale-100 ${
          variant === 'active'
            ? 'bg-white/15 text-white'
            : 'text-white/90 hover:bg-white/10 hover:text-white'
        }`}
      >
        <Icon name={icon} size={large ? 24 : 20} />
      </button>
    </HoverHint>
  );
}
