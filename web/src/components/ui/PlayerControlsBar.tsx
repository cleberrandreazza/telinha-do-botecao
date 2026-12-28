import { useEffect, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { formatClock } from '../../lib/party/partyClock';
import { PENDING_SEEK_TIMEOUT_MS } from '../../lib/party/pendingSeek';
import { nextSeekHold, seekPercent } from '../../lib/playerSeek';
import VolumeSlider from './VolumeSlider';
import { PlayerButton } from './PlayerButton';
import { VideoFitButton } from './VideoFitButton';
import type { AutoVideoFit, VideoFitId } from '../../lib/videoFit';

export interface PlayerSeekControl {
  /** Tempo mostrado quando ninguém está arrastando. */
  value: number;
  max: number;
  /** Trecho já carregado, de 0 a 1. */
  buffered?: number;
  disabled?: boolean;
  label: string;
  onPreview: (value: number) => void;
  onCommit: (value: number) => void;
  onHover?: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onHoverEnd?: () => void;
  /** Prévia do quadro, por cima da barra. */
  hover?: ReactNode;
}

export interface PlayerVolumeControl {
  muted: boolean;
  /** Ganho ouvido. 1 = 100%. */
  value: number;
  gainMax?: number;
  disabled?: boolean;
  label?: string;
  muteLabel?: string;
  unmuteLabel?: string;
  onToggleMute: () => void;
  onChange: (value: number) => void;
}

export interface PlayerControlsBarProps {
  playing: boolean;
  onTogglePlay: () => void;
  playLabel?: string;
  playDisabled?: boolean;
  /** Substitui o play padrão (anel de espera da sessão, por exemplo). */
  play?: ReactNode;
  showPlay?: boolean;
  /** Relógio. Recebe o tempo travado no arraste, para o texto não piscar. */
  time?: ReactNode | ((shown: number) => ReactNode);
  currentTime?: number;
  duration?: number;
  /**
   * Transmissão ao vivo. A pílula entra no lugar do relógio.
   * Sem DVR (seek desligado ou sem duração), a faixa fica cheia e não arrasta.
   */
  isLive?: boolean;
  /** Alias de `isLive`. */
  live?: boolean;
  seek?: PlayerSeekControl;
  onSeekingChange?: (seeking: boolean) => void;
  /** Legendas, velocidade, qualidade, zoom e o que a fonte tiver. */
  extras?: ReactNode;
  /** Logo depois do play (próximo da fila). */
  afterPlay?: ReactNode;
  /** Antes da tela cheia, separado dos controles da fonte (fila da sessão). */
  trailing?: ReactNode;
  /** `<video>` que recebe o enquadramento. Sem isto, o botão não aparece (iframe). */
  fitVideo?: HTMLVideoElement | null;
  showFit?: boolean;
  /** Enquadramento inicial até a pessoa clicar (ex.: `cover` para corte pequeno). */
  fitAuto?: AutoVideoFit;
  /** Avisa o modo em vigor do enquadramento. */
  onFitMode?: (id: VideoFitId) => void;
  volume?: PlayerVolumeControl;
  fullscreen?: { active: boolean; onToggle: () => void };
  /** Painel aberto acima da barra (configurações da transmissão). */
  top?: ReactNode;
  /**
   * Controla a exibição do botão de mute. Se `false`, apenas o controle de volume fica visível.
   * O valor padrão é `true` para manter o comportamento atual.
   */
  showMute?: boolean;
}

function seekTrack(value: number, max: number, loaded: number): string {
  const played = seekPercent(value, max);
  const buffered = Math.min(100, Math.max(played, (Number.isFinite(loaded) ? loaded : 0) * 100));
  const color = 'rgb(var(--c-primary-container))';
  return `linear-gradient(to right, ${color} ${played}%, rgba(255,255,255,0.55) ${played}%, rgba(255,255,255,0.55) ${buffered}%, rgba(255,255,255,0.22) ${buffered}%)`;
}

function useSeekHold(value: number, onSeekingChange?: (seeking: boolean) => void) {
  const [drag, setDrag] = useState<{ value: number; dragging: boolean } | null>(null);
  const displayed = drag?.value ?? value;

  useEffect(() => {
    setDrag((current) => {
      if (!current) return null;
      return nextSeekHold(current.value, value, current.dragging) === null ? null : current;
    });
  }, [value, drag?.dragging, drag?.value]);

  useEffect(() => {
    if (!drag || drag.dragging) return;
    const timer = window.setTimeout(() => setDrag(null), PENDING_SEEK_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [drag]);

  const begin = (next: number) => {
    setDrag({ value: next, dragging: true });
    onSeekingChange?.(true);
  };
  const move = (next: number) => {
    setDrag({ value: next, dragging: true });
  };
  const end = (next: number) => {
    setDrag({ value: next, dragging: false });
    onSeekingChange?.(false);
  };

  return { displayed, begin, move, end };
}

/**
 * Barra única dos players: progresso na linha de cima.
 * À esquerda, play, volume e o relógio (ou a pílula ao vivo).
 * À direita, os controles da fonte e a tela cheia por último.
 */
export function PlayerControlsBar({
  playing,
  onTogglePlay,
  playLabel,
  playDisabled = false,
  play,
  showPlay = true,
  time,
  currentTime = 0,
  duration = 0,
  isLive = false,
  live = false,
  seek,
  onSeekingChange,
  extras,
  afterPlay,
  trailing,
  fitVideo = null,
  showFit = false,
  fitAuto,
  onFitMode,
  volume,
  fullscreen,
  top,
  showMute = true,
}: PlayerControlsBarProps) {
  const reported = seek?.value ?? currentTime;
  const hold = useSeekHold(reported, onSeekingChange);
  const shown = hold.displayed;
  const max = seek && seek.max > 0 ? seek.max : 0;
  const liveNow = isLive || live;
  const seekable = Boolean(seek) && !seek?.disabled && max > 0;
  const liveLocked = liveNow && !seekable;
  const disabled = liveLocked || !seek || seek.disabled || max <= 0;
  const trackValue = liveLocked ? 1 : seek ? Math.min(shown, max) : 0;
  const trackMax = liveLocked ? 1 : seek ? max : 1;
  // Mesma conta da faixa: quem só assiste (barra travada) também vê a bolinha no tempo certo.
  const knob = seekPercent(trackValue, trackMax);
  const silenced = Boolean(volume && (volume.muted || volume.value <= 0));
  const gainMax = volume?.gainMax ?? 1;
  const heard = !volume || silenced ? 0 : volume.value;
  const volumeIcon = silenced
    ? 'volume_off'
    : gainMax > 1 && heard > 1
      ? 'campaign'
      : heard < 0.5
        ? 'volume_down'
        : 'volume_up';
  const clock = liveNow
    ? null
    : typeof time === 'function'
      ? time(shown)
      : time ?? (duration > 0 ? `${formatClock(shown)} / ${formatClock(duration)}` : null);

  return (
    <div data-player-controls className="flex w-full min-w-0 flex-col gap-1 px-3 pb-2 pt-6 text-white">
      {top}
      <div
        className={`relative h-3 w-full ${!disabled && seek ? 'cursor-pointer' : 'cursor-default'}`}
        onMouseMove={seek?.onHover}
        onMouseLeave={seek?.onHoverEnd}
      >
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full"
          style={{ background: seekTrack(trackValue, trackMax, seek?.buffered ?? 0) }}
        />
        {!liveLocked && (
          <div
            aria-hidden
            className="pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-primary-container"
            style={{ left: `${knob}%` }}
          />
        )}
        {seek && !liveLocked && (
          <input
            type="range"
            aria-label={seek.label}
            min={0}
            max={max || 0}
            step={0.1}
            value={max > 0 ? Math.min(shown, max) : 0}
            disabled={disabled}
            // Chromium/WebView2 entrega pointerdown/pointerup mesmo com o input desabilitado:
            // sem esta guarda, clicar na barra com o vídeo ainda abrindo virava seek para 0
            // (mpv sem arquivo: código -12) e um comando para a sala inteira.
            onPointerDown={() => {
              if (disabled) return;
              hold.begin(shown);
              seek.onPreview(shown);
            }}
            onChange={(event) => {
              const next = Number(event.target.value);
              hold.move(next);
              seek.onPreview(next);
            }}
            onPointerUp={(event) => {
              if (disabled) return;
              const next = Number((event.target as HTMLInputElement).value);
              hold.end(next);
              seek.onCommit(next);
            }}
            onPointerCancel={(event) => {
              if (disabled) return;
              const next = Number((event.target as HTMLInputElement).value);
              hold.end(next);
              seek.onCommit(next);
            }}
            onKeyUp={(event) => {
              if (disabled) return;
              if (event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End') {
                const next = Number((event.target as HTMLInputElement).value);
                hold.end(next);
                seek.onCommit(next);
              }
            }}
            className="player-seek"
          />
        )}
        {seek?.hover}
      </div>

      <div data-bar-row className="flex w-full min-w-0 items-center justify-between gap-3">
        <div className="flex shrink-0 items-center gap-3">
          {showPlay && (play ?? (
            <PlayerButton
              icon={playing ? 'pause' : 'play_arrow'}
              label={playLabel ?? (playing ? 'Pausar' : 'Reproduzir')}
              disabled={playDisabled}
              onClick={onTogglePlay}
            />
          ))}
          {afterPlay}
          {volume && (
            <>
      {showMute && (
        <PlayerButton
          icon={volumeIcon}
          label={silenced ? (volume.unmuteLabel ?? 'Ligar o som') : (volume.muteLabel ?? 'Silenciar')}
          disabled={volume.disabled}
          onClick={volume.onToggleMute}
        />
      )}
              <span data-bar-optional className="flex">
              <VolumeSlider
                label={volume.label ?? 'Volume'}
                tone="overlay"
                min={0}
                max={gainMax}
                step={gainMax > 1 ? 0.05 : 0.02}
                value={heard}
                gain={heard}
                gainMax={gainMax}
                disabled={volume.disabled}
                inputClassName="w-20"
                onChange={volume.onChange}
              />
              </span>
            </>
          )}
          {liveNow ? (
            <span data-bar-live className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full bg-white/10 px-3 py-1 text-xs font-medium text-white">
              <span className="h-2 w-2 rounded-full bg-rose-500" aria-hidden />
              Ao vivo
            </span>
          ) : clock != null ? (
            <span className="shrink-0 whitespace-nowrap text-xs font-medium tabular-nums text-white">{clock}</span>
          ) : null}
        </div>

        <div className="flex min-w-0 items-center justify-end gap-3">
          {extras}
          {showFit && <span data-bar-fit className="flex"><VideoFitButton video={fitVideo} auto={fitAuto} onMode={onFitMode} /></span>}
          {trailing && (
            <>
              <span aria-hidden className="h-5 w-px shrink-0 bg-white/25" />
              {trailing}
            </>
          )}
          {fullscreen && (
            <PlayerButton
              icon={fullscreen.active ? 'fullscreen_exit' : 'fullscreen'}
              label={fullscreen.active ? 'Sair da tela cheia' : 'Tela cheia'}
              onClick={fullscreen.onToggle}
            />
          )}
        </div>
      </div>
    </div>
  );
}
