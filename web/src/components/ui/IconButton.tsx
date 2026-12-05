import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import Icon from './Icon';
import { HoverHint, type HoverHintPlacement } from '../HoverHint';

/**
 * Botão só com ícone. `label` é obrigatório (vira aria-label e dica).
 * Variantes:
 * - ghost: sem fundo (cabeçalhos, barras).
 * - surface: fundo cinza (dock, controles).
 * - active: ligado/compartilhando (verde, texto escuro).
 * - off: mudo/desligado (vermelho translúcido, nunca cheio — não confundir com sair).
 * - danger: sair da sala (único vermelho cheio).
 */
export type IconButtonVariant = 'ghost' | 'surface' | 'active' | 'off' | 'danger';
export type IconButtonSize = 'sm' | 'md' | 'lg';

const VARIANT: Record<IconButtonVariant, string> = {
  ghost: 'bg-transparent text-on-surface-variant hover:text-on-surface hover:bg-overlay/[0.06]',
  surface: 'bg-surface-container-high text-on-surface hover:bg-surface-container-highest',
  active: 'bg-primary-container text-on-primary hover:bg-primary-container-hover',
  off: 'bg-red-500/15 text-red-300 hover:bg-red-500/25 ring-1 ring-inset ring-red-400/30',
  danger: 'bg-red-600 text-white hover:bg-red-500',
};

const SIZE: Record<IconButtonSize, { box: string; icon: number }> = {
  sm: { box: 'w-7 h-7 rounded-lg', icon: 16 },
  md: { box: 'w-9 h-9 rounded-lg', icon: 18 },
  lg: { box: 'w-11 h-11 rounded-full', icon: 20 },
};

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  icon: string;
  label: string;
  variant?: IconButtonVariant;
  size?: IconButtonSize;
  /** Conteúdo extra sobreposto (ex.: contador de não lidas). */
  badge?: ReactNode;
  /** Mostra a dica do app (HoverHint) com o `label` ao passar o mouse (padrão: sim). Nunca o `title` nativo. */
  showTitle?: boolean;
  /** Lado da dica. */
  hintPlacement?: HoverHintPlacement;
  /** Classes do contorno da dica: posicionamento (absolute, margens) vai aqui, não no botão. */
  wrapperClassName?: string;
}

const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon, label, variant = 'ghost', size = 'md', badge, showTitle = true, hintPlacement = 'bottom', wrapperClassName = '', className = '', type = 'button', ...rest },
  ref,
) {
  const s = SIZE[size];
  const button = (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      className={`relative inline-flex items-center justify-center shrink-0 cursor-pointer select-none transition-[background-color,color,transform] duration-quick ease-out active:scale-[0.94] disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100 ${VARIANT[variant]} ${s.box} ${className}`}
      {...rest}
    >
      <Icon name={icon} size={s.icon} />
      {badge}
    </button>
  );
  if (!showTitle) return wrapperClassName ? <span className={wrapperClassName}>{button}</span> : button;
  return (
    <HoverHint hint={label} placement={hintPlacement} className={`shrink-0 ${wrapperClassName}`}>
      {button}
    </HoverHint>
  );
});

export default IconButton;
