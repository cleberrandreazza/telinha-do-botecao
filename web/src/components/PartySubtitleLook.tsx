import type { ReactNode } from 'react';
import {
  DEFAULT_SUBTITLE_STYLE, SUBTITLE_BACKGROUNDS, SUBTITLE_COLORS, SUBTITLE_OPACITIES, SUBTITLE_SIZES,
  cssSubtitleStyle, isDefaultSubtitleStyle, type SubtitleStyle,
} from '../lib/party/subtitleStyle';
import Icon from './ui/Icon';

interface PartySubtitleLookProps {
  style: SubtitleStyle;
  onChange: (next: SubtitleStyle) => void;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1.5 sm:grid-cols-[5.5rem_minmax(0,1fr)] sm:items-center">
      <span className="text-body text-on-surface-variant">{label}</span>
      {children}
    </div>
  );
}

/** Bolinhas de cor, com "outra cor" no fim. `null` = sem fundo. */
function Swatches({ label, options, value, onPick }: {
  label: string;
  options: ReadonlyArray<{ value: string | null; label: string }>;
  value: string | null;
  onPick: (value: string | null) => void;
}) {
  const custom = value !== null && !options.some((option) => option.value === value);
  const ring = (active: boolean) => (active ? 'ring-2 ring-primary ring-offset-2 ring-offset-surface' : 'ring-1 ring-outline-variant hover:ring-outline');
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-3 p-1">
      {options.map((option) => (
        <button
          key={option.label}
          type="button"
          aria-label={option.label}
          aria-pressed={option.value === value}
          onClick={() => onPick(option.value)}
          className={`grid h-7 w-7 cursor-pointer place-items-center rounded-full bg-surface-container-high text-on-surface-variant ${ring(option.value === value)}`}
          style={option.value ? { backgroundColor: option.value } : undefined}
        >
          {option.value === null && <Icon name="close" size={14} />}
        </button>
      ))}
      <label className="flex cursor-pointer items-center gap-2 text-label text-on-surface-variant hover:text-on-surface">
        <span className={`relative grid h-7 w-7 place-items-center overflow-hidden rounded-full bg-surface-container-high focus-within:ring-2 focus-within:ring-primary ${ring(custom)}`} style={custom ? { backgroundColor: value } : undefined}>
          {!custom && <Icon name="add" size={14} />}
          <input
            type="color"
            aria-label={`${label}: outra cor`}
            value={value ?? '#000000'}
            onChange={(event) => onPick(event.target.value.toLowerCase())}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </span>
        Outra
      </label>
    </div>
  );
}

function Segments({ label, options, value, onPick }: {
  label: string;
  options: ReadonlyArray<{ value: number; label: string }>;
  value: number;
  onPick: (value: number) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex w-fit max-w-full flex-wrap gap-1 rounded-lg bg-surface-container-high p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onPick(option.value)}
          className={`h-7 cursor-pointer rounded-md px-3 text-label font-semibold transition-[background-color,color] duration-quick ease-out ${option.value === value ? 'bg-primary-container text-on-primary' : 'text-on-surface-variant hover:text-on-surface'}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** Cor, fundo e tamanho da legenda. Vale só para quem mexe e aparece na hora no filme. */
export default function PartySubtitleLook({ style, onChange }: PartySubtitleLookProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain">
      <div aria-hidden className="grid min-h-20 flex-1 place-items-center overflow-hidden rounded-xl bg-gradient-to-r from-slate-700 via-slate-400 to-amber-100 px-3 text-title">
        <span className="rounded px-2 py-0.5 text-center font-medium leading-snug" style={cssSubtitleStyle(style)}>Assim fica a sua legenda</span>
      </div>
      <Row label="Tamanho">
        <Segments label="Tamanho da legenda" options={SUBTITLE_SIZES} value={style.size} onPick={(size) => onChange({ ...style, size })} />
      </Row>
      <Row label="Cor">
        <Swatches label="Cor da legenda" options={SUBTITLE_COLORS} value={style.color} onPick={(color) => onChange({ ...style, color: color ?? style.color })} />
      </Row>
      <Row label="Fundo">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Swatches label="Fundo da legenda" options={SUBTITLE_BACKGROUNDS} value={style.background} onPick={(background) => onChange({ ...style, background })} />
          {style.background !== null && (
            <Segments label="Força do fundo" options={SUBTITLE_OPACITIES} value={style.opacity} onPick={(opacity) => onChange({ ...style, opacity })} />
          )}
        </div>
      </Row>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-caption text-subtle">Só muda para você.</p>
        <button
          type="button"
          disabled={isDefaultSubtitleStyle(style)}
          onClick={() => onChange(DEFAULT_SUBTITLE_STYLE)}
          className="h-7 rounded-lg px-2.5 text-label text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface disabled:pointer-events-none disabled:opacity-40"
        >
          Voltar ao padrão
        </button>
      </div>
    </div>
  );
}
