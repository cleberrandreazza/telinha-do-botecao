import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import Icon from './Icon';

/**
 * Botão padrão do app. Quatro variantes, três tamanhos.
 * - primary: a próxima ação da tela (uma por tela). Verde com texto escuro (contraste 5,2:1).
 * - secondary: ação de apoio ao lado da principal.
 * - ghost: sem fundo, para barras e cabeçalhos com vários botões.
 * - danger: encerra algo (sair, parar transmissão).
 * Estados: hover, pressionado (escala), foco (anel global do index.css), desabilitado, carregando (mantém a largura).
 */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

const VARIANT: Record<ButtonVariant, string> = {
  primary: 'bg-primary-container text-on-primary hover:bg-primary-container-hover',
  secondary: 'bg-surface-container-high text-on-surface border border-line hover:border-line-strong hover:bg-surface-container-highest',
  ghost: 'bg-transparent text-on-surface-variant hover:text-on-surface hover:bg-overlay/[0.06]',
  danger: 'bg-red-500/15 text-red-300 hover:bg-red-600 hover:text-white',
};

const SIZE: Record<ButtonSize, string> = {
  sm: 'h-7 px-3 gap-2 text-label rounded-lg',
  md: 'h-9 px-4 gap-2 text-body rounded-lg',
  lg: 'h-11 px-5 gap-2 text-callout rounded-xl',
};

const ICON_SIZE: Record<ButtonSize, number> = { sm: 14, md: 16, lg: 18 };

export const BUTTON_BASE =
  'relative inline-flex items-center justify-center font-semibold whitespace-nowrap select-none cursor-pointer ' +
  'transition-[background-color,color,border-color,transform,opacity] duration-quick ease-out active:scale-[0.97] ' +
  'disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100';

export function buttonClasses(variant: ButtonVariant = 'secondary', size: ButtonSize = 'md', extra = '') {
  return `${BUTTON_BASE} ${VARIANT[variant]} ${SIZE[size]} ${extra}`.trim();
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Ícone à esquerda (nome do mapa de ui/Icon). */
  icon?: string;
  /** Ícone à direita. */
  iconRight?: string;
  loading?: boolean;
  fullWidth?: boolean;
  children?: ReactNode;
}

const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon, iconRight, loading = false, fullWidth = false, className = '', children, disabled, type = 'button', ...rest },
  ref,
) {
  const is = ICON_SIZE[size];
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={buttonClasses(variant, size, `${fullWidth ? 'w-full' : ''} ${className}`)}
      {...rest}
    >
      <span className={`inline-flex items-center justify-center gap-[inherit] ${loading ? 'invisible' : ''}`}>
        {icon && <Icon name={icon} size={is} />}
        {children}
        {iconRight && <Icon name={iconRight} size={is} />}
      </span>
      {loading && (
        <span className="absolute inset-0 flex items-center justify-center" aria-hidden>
          <Icon name="sync" size={is} className="animate-spin" />
        </span>
      )}
    </button>
  );
});

export default Button;
