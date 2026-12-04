import { useEffect, useId, useRef, useState } from 'react';
import Icon from './Icon';

export interface SelectOption {
  value: string;
  label: string;
}

interface SelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  /** Nome para leitor de tela quando não há <label> em volta. */
  ariaLabel?: string;
  size?: 'sm' | 'md';
  disabled?: boolean;
  className?: string;
  /** Para menus colados embaixo da tela (barra do player): a lista abre para cima. */
  placement?: 'bottom' | 'top';
}

/**
 * Seleção do app, no mesmo visual do seletor de dispositivo das configurações de voz:
 * botão com seta e lista própria (o <select> nativo abria a lista do sistema, fora do tema).
 */
export default function Select({ value, options, onChange, ariaLabel, size = 'md', disabled = false, className = '', placement = 'bottom' }: SelectProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const current = options.find((option) => option.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const box = size === 'sm' ? 'h-8 px-2.5 text-label rounded-lg' : 'h-10 px-3 text-body rounded-xl';

  return (
    <div ref={rootRef} className={`relative min-w-0 ${className}`}>
      <button
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((next) => !next)}
        className={`flex w-full items-center justify-between gap-2 border bg-surface-container text-on-surface transition-colors duration-quick ${box} ${
          open ? 'border-primary' : 'border-line hover:border-line-strong'
        } disabled:cursor-not-allowed disabled:opacity-45`}
      >
        <span className="truncate text-left">{current?.label ?? ''}</span>
        <Icon name="expand_more" size={size === 'sm' ? 16 : 18} className={`shrink-0 text-on-surface-variant transition-transform duration-quick ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <ul
          id={listId}
          role="listbox"
          className={`absolute left-0 right-0 ${placement === 'top' ? 'bottom-[calc(100%+6px)]' : 'top-[calc(100%+6px)]'} z-50 flex max-h-56 animate-fade-in flex-col gap-0.5 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-modal`}
        >
          {options.map((option) => {
            const active = option.value === current?.value;
            return (
              <li key={option.value} role="option" aria-selected={active}>
                <button
                  type="button"
                  onClick={() => {
                    onChange(option.value);
                    setOpen(false);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left ${size === 'sm' ? 'text-label' : 'text-body'} transition-colors ${
                    active ? 'bg-primary/15 font-medium text-primary' : 'text-on-surface hover:bg-surface-container-high'
                  }`}
                >
                  <span className="truncate">{option.label}</span>
                  {active && <Icon name="check" size={16} className="shrink-0" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
