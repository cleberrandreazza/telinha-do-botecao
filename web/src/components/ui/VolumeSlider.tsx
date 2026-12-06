import type { InputHTMLAttributes } from 'react';
import { volumeSliderTrackStyle } from '../../lib/streamVolumeGraph';

type Layout = 'inline' | 'stack';
type Tone = 'surface' | 'overlay';

export interface VolumeSliderProps extends Pick<InputHTMLAttributes<HTMLInputElement>, 'id' | 'disabled' | 'tabIndex' | 'onPointerUp' | 'onKeyUp'> {
  /** Nome acessível. No layout empilhado, também aparece acima da faixa. */
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
  /**
   * Ganho ouvido (1 = 100%) para pintar a faixa.
   * Sem ele, um máximo até 2 trata `value` como ganho; acima disso, como porcentagem.
   */
  gain?: number;
  /** Teto do ganho. Acima de 1, a faixa passa de esmeralda para âmbar depois de 100%. */
  gainMax?: number;
  /** Texto do indicador. Padrão: `75%`. */
  valueLabel?: string;
  /** `inline` na barra do player; `stack` em configurações e listas. */
  layout?: Layout;
  /** `overlay` é o texto claro sobre o vídeo. */
  tone?: Tone;
  className?: string;
  inputClassName?: string;
}

function derivedGain(value: number, max: number): { gain: number; gainMax: number } {
  if (max <= 2) return { gain: value, gainMax: max };
  return { gain: value / 100, gainMax: max / 100 };
}

/**
 * Slider de volume único: thumb circular com contorno escuro, trilha inativa translúcida
 * e a porcentagem ao lado. A faixa vem de `volumeSliderTrackStyle`.
 */
export default function VolumeSlider({
  id,
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  disabled = false,
  tabIndex,
  gain,
  gainMax,
  valueLabel,
  layout = 'inline',
  tone = 'surface',
  className = '',
  inputClassName = '',
  onChange,
  onPointerUp,
  onKeyUp,
}: VolumeSliderProps) {
  const track = derivedGain(value, max);
  const heard = gain ?? track.gain;
  const ceiling = gainMax ?? track.gainMax;
  const shown = valueLabel ?? `${Math.round(heard * 100)}%`;
  const boosted = ceiling > 1 && heard > 1;
  const valueClass = boosted
    ? 'text-tertiary'
    : tone === 'overlay'
      ? 'text-white/85'
      : 'text-on-surface-variant';

  const field = (
    <input
      id={id}
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={disabled}
      tabIndex={tabIndex}
      aria-label={label}
      aria-valuetext={shown}
      onChange={(event) => onChange(Number(event.target.value))}
      onPointerUp={onPointerUp}
      onKeyUp={onKeyUp}
      style={{ background: volumeSliderTrackStyle(heard, ceiling) }}
      className={`h-1.5 cursor-pointer appearance-none rounded-full bg-transparent disabled:cursor-default ${
        layout === 'stack' || /(?:^|\s)(?:w-|flex-1)/.test(inputClassName) ? '' : 'w-16 shrink-0'
      } ${layout === 'stack' ? 'w-full' : ''} ${inputClassName}`}
    />
  );

  const figure = (
    <span className={`min-w-[2.25rem] shrink-0 text-right font-label-mono text-micro font-semibold tabular-nums leading-none ${valueClass}`}>
      {shown}
    </span>
  );

  if (layout === 'stack') {
    return (
      <div className={`flex flex-col gap-2 ${className}`}>
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={id} className="text-micro font-bold uppercase tracking-wider text-outline">
            {label}
          </label>
          {figure}
        </div>
        {field}
      </div>
    );
  }

  return (
    <div className={`flex items-center gap-2 ${className}`}>
      {field}
      {figure}
    </div>
  );
}
