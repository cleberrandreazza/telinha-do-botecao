import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { levelFromRms } from '../lib/micLevel';

export { levelFromRms };

/** Quanto o marcador de pico fica parado antes de descer (ms). */
const PEAK_HOLD_MS = 1200;
/** Velocidade da descida do pico, em fração da barra por segundo. */
const PEAK_FALL_PER_S = 0.5;

export function meterStatus(
  level: number,
  active: boolean,
  thresholdPct: number | null = null,
): { text: string; tone: string } {
  if (!active) return { text: 'Pronto para testar', tone: 'text-subtle' };
  if (level < 0.05) return { text: 'Sem sinal. Fale algo', tone: 'text-subtle' };
  if (thresholdPct !== null && level * 100 < thresholdPct) {
    return { text: 'Abaixo do limite: isto não é transmitido', tone: 'text-subtle' };
  }
  if (level < 0.85) return { text: 'Nível bom', tone: 'text-primary' };
  return { text: 'Muito alto', tone: 'text-red-300' };
}

interface MicMeterProps {
  level: number;
  active: boolean;
  /** Limiar de sensibilidade em % da barra. Sem valor, o marcador não aparece. */
  threshold?: number | null;
  /** Com isto o marcador do limiar pode ser arrastado (ou movido pelas setas). */
  onThresholdChange?: (percent: number) => void;
}

/**
 * Medidor contínuo do microfone: barra fina, verde que passa a amarelo e a vermelho perto do
 * pico, com subida rápida, descida lenta e um marcador do pico recente. Opcionalmente mostra o
 * limiar de sensibilidade como marcador arrastável.
 */
export default function MicMeter({ level, active, threshold = null, onThresholdChange }: MicMeterProps) {
  const clamped = active ? Math.min(1, Math.max(0, level)) : 0;
  const [peak, setPeak] = useState(0);
  const peakRef = useRef({ value: 0, at: 0 });
  const prevRef = useRef(0);
  const rising = clamped >= prevRef.current;
  prevRef.current = clamped;
  const trackRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  // Subida do pico: na hora em que o nível passa dele.
  const levelRef = useRef(clamped);
  levelRef.current = clamped;
  useEffect(() => {
    const state = peakRef.current;
    if (!active) {
      state.value = 0;
      setPeak(0);
      return;
    }
    if (clamped >= state.value) {
      state.value = clamped;
      state.at = performance.now();
      setPeak(clamped);
    }
  }, [clamped, active]);
  // Queda do pico por relógio próprio: o teste só manda nível novo quando ele muda, então em
  // silêncio nada chegava e o pico ficava congelado no último ponto alto.
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => {
      const state = peakRef.current;
      const now = performance.now();
      const idle = now - state.at - PEAK_HOLD_MS;
      if (idle <= 0 || state.value <= levelRef.current) return;
      const fallen = Math.max(levelRef.current, state.value - (idle / 1000) * PEAK_FALL_PER_S);
      state.value = fallen;
      state.at = now - PEAK_HOLD_MS;
      setPeak(fallen);
    }, 50);
    return () => window.clearInterval(timer);
  }, [active]);

  const pct = Math.round(clamped * 1000) / 10;
  const peakPct = Math.round(peak * 1000) / 10;
  const adjustable = threshold !== null && onThresholdChange !== undefined;

  const setFromPointer = (event: PointerEvent<HTMLDivElement>) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || !onThresholdChange) return;
    const value = ((event.clientX - rect.left) / rect.width) * 100;
    onThresholdChange(Math.min(100, Math.max(0, Math.round(value))));
  };

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!adjustable || threshold === null) return;
    const step = event.shiftKey ? 10 : 1;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') onThresholdChange?.(Math.max(0, threshold - step));
    else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') onThresholdChange?.(Math.min(100, threshold + step));
    else return;
    event.preventDefault();
  };

  return (
    <div
      ref={trackRef}
      className={`relative flex h-5 w-full items-center ${adjustable ? 'cursor-ew-resize touch-none' : ''}`}
      onPointerDown={adjustable ? (e) => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); setFromPointer(e); } : undefined}
      onPointerMove={adjustable ? (e) => { if (dragging.current) setFromPointer(e); } : undefined}
      onPointerUp={adjustable ? (e) => { dragging.current = false; e.currentTarget.releasePointerCapture(e.pointerId); } : undefined}
      onPointerCancel={adjustable ? () => { dragging.current = false; } : undefined}
      // O Windows pode tirar o arraste (alt+tab, janela por cima): sem isto a alça ficava presa ao mouse.
      onLostPointerCapture={adjustable ? () => { dragging.current = false; } : undefined}
    >
      <div
        role="meter"
        aria-label="Nível do microfone"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(clamped * 100)}
        className="relative h-2 w-full rounded-full bg-surface-container-high overflow-hidden"
      >
        <div
          className={`absolute inset-0 rounded-full motion-reduce:transition-none ${
            rising ? 'duration-75' : 'duration-300'
          } transition-[clip-path] ease-out`}
          style={{
            clipPath: `inset(0 ${100 - pct}% 0 0)`,
            background: 'linear-gradient(90deg, rgb(var(--c-primary)) 0%, rgb(var(--c-primary)) 62%, rgb(var(--c-tertiary)) 82%, rgb(248 113 113) 100%)',
          }}
        />
        <div
          aria-hidden
          className={`absolute top-0 h-full w-0.5 bg-on-surface/90 transition-opacity duration-fast motion-reduce:transition-none ${
            active && peak > 0.02 ? 'opacity-100' : 'opacity-0'
          }`}
          style={{ left: `calc(${Math.min(peakPct, 99.5)}% - 1px)` }}
        />
      </div>
      {threshold !== null && (
        <div
          role={adjustable ? 'slider' : undefined}
          tabIndex={adjustable ? 0 : undefined}
          aria-label={adjustable ? 'Limite de sensibilidade do microfone' : undefined}
          aria-valuemin={adjustable ? 0 : undefined}
          aria-valuemax={adjustable ? 100 : undefined}
          aria-valuenow={adjustable ? threshold : undefined}
          onKeyDown={adjustable ? onKey : undefined}
          className={`absolute top-1/2 h-5 w-2 -translate-x-1/2 -translate-y-1/2 rounded-[3px] border border-surface bg-on-surface shadow-md ${
            adjustable ? 'hover:scale-110 focus-visible:scale-110 transition-transform duration-quick motion-reduce:transition-none' : 'opacity-70'
          }`}
          style={{ left: `${Math.min(100, Math.max(0, threshold))}%` }}
        />
      )}
    </div>
  );
}
