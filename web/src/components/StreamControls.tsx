import type { ReactNode } from 'react';
import type { PeerInfo } from '../lib/types';
import { gainToPercent, volumeSliderTrackStyle } from '../lib/streamVolumeGraph';
import { useRelayTopology } from '../lib/relayStatus';
import AvatarFace from './AvatarFace';

/**
 * Barra inferior do player, no arranjo do YouTube.
 *
 * Esquerda: reproduzir e volume (o slider abre ao lado do alto-falante).
 * Direita: relay IA (se houver), quem assiste, zoom, estatísticas e, por último, tela cheia.
 * O preview e a grade usam a mesma barra; cada um só liga os botões que tem.
 */

/** Níveis de zoom: 100% → 125% → 150% → 175% → 200%. */
export const ZOOM_LEVELS = [1, 1.25, 1.5, 1.75, 2] as const;

interface StreamControlsProps {
  /** Apelido de quem transmite (usado nos rótulos acessíveis). */
  nickname: string;
  /** O áudio está mudo? */
  muted?: boolean;
  /** Ganho de áudio (1 = 100%). Com volumeGainMax > 1, aceita até 200%. */
  volume?: number;
  onVolumeChange?: (volume: number) => void;
  /** Teto do slider (2 = 0–200% no player assistido). Padrão 1. */
  volumeGainMax?: number;
  /** Liga/desliga o áudio (o volume continua o último escolhido). Sem ele, não há botão de som. */
  onToggleMute?: () => void;
  /** A imagem está pausada? */
  paused: boolean;
  onTogglePause: () => void;
  /** Fator de zoom atual (1 = 100%). Sem onZoomChange, o preview não mostra zoom. */
  zoom?: number;
  onZoomChange?: (zoom: number) => void;
  /** Entra/sai da tela cheia do player. Sem ele, o botão não aparece. */
  onToggleFullscreen?: () => void;
  /** O player deste botão já está em tela cheia. */
  fullscreen?: boolean;
  /** Abre o diagnóstico (só quando o player tem subscribeStats). */
  onShowStats?: () => void;
  /** O painel de diagnóstico está aberto? */
  statsActive?: boolean;
  /** Abre/fecha as configurações da transmissão (só no preview). */
  onShowSettings?: () => void;
  /** As configurações estão abertas? */
  settingsActive?: boolean;
  /** Há um aviso da captura: ponto âmbar no ícone de configurações. */
  settingsNotice?: boolean;
  /** Conteúdo das configurações, mostrado acima da barra quando abertas. */
  settingsPanel?: ReactNode;
  /** Para de assistir (só na grade): fecha o receiver daquele peer. */
  onStopWatching?: () => void;
  /** Encerra a própria transmissão (só no preview). */
  onStopSharing?: () => void;
  /** Fecha o player (só no modo 1 tela). */
  onClose?: () => void;
  /** Badge ● AO VIVO • apelido, no grupo esquerdo. */
  showLiveBadge?: boolean;
  /** Modo teatro: recolhe sidebars da sala. */
  onToggleTheater?: () => void;
  theater?: boolean;
  /** Esconde play/pause (player sob demanda usa só Parar de assistir). */
  hidePlayback?: boolean;
  /** Espectadores desta live (contagem + lista no hover). */
  audienceViewers?: PeerInfo[];
}

function zoomPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export default function StreamControls({
  nickname,
  muted = false,
  volume = 0,
  onVolumeChange,
  volumeGainMax = 1,
  onToggleMute,
  paused,
  onTogglePause,
  zoom = 1,
  onZoomChange,
  onToggleFullscreen,
  fullscreen = false,
  onShowStats,
  statsActive,
  onShowSettings,
  settingsActive,
  settingsNotice,
  settingsPanel,
  onStopWatching,
  onStopSharing,
  onClose,
  showLiveBadge = false,
  onToggleTheater,
  theater = false,
  hidePlayback = false,
  audienceViewers,
}: StreamControlsProps) {
  const topology = useRelayTopology();
  const isMuted = muted || volume <= 0;
  const volumeIcon = isMuted
    ? 'volume_off'
    : volumeGainMax > 1 && volume > 1
      ? 'campaign'
      : volume < 0.5
        ? 'volume_down'
        : 'volume_up';
  const zoomIndex = Math.max(0, ZOOM_LEVELS.findIndex((level) => level === zoom));
  const lastIndex = ZOOM_LEVELS.length - 1;
  const shownGain = isMuted ? 0 : volume;
  const sliderMaxPercent = Math.round(volumeGainMax * 100);
  const sliderStep = volumeGainMax > 1 ? 5 : 0.05;
  const sliderValue = volumeGainMax > 1
    ? gainToPercent(shownGain)
    : shownGain;
  const sliderMin = volumeGainMax > 1 ? 0 : 0;
  const sliderMax = volumeGainMax > 1 ? sliderMaxPercent : 1;
  const boosted = volumeGainMax > 1 && shownGain > 1;

  return (
    <div data-player-controls className="flex w-full min-w-0 flex-col justify-end">
      {settingsActive && settingsPanel && (
        <div className="mb-2 mr-2 max-h-[min(40rem,75vh)] min-h-0 self-end overflow-y-auto">
          {settingsPanel}
        </div>
      )}

      <div className="flex w-full items-center justify-between gap-2 pb-1.5 pl-2 pr-2 pt-1 sm:pl-3 sm:pr-3">
        <div className="flex min-w-0 items-center gap-0.5">
          {!hidePlayback && (
            <ControlButton
              icon={paused ? 'play_arrow' : 'pause'}
              title={paused ? 'Reproduzir' : 'Pausar'}
              ariaLabel={paused ? `Reproduzir transmissão de ${nickname}` : `Pausar transmissão de ${nickname}`}
              onClick={onTogglePause}
              large
            />
          )}

          {onStopWatching && (
            <ControlButton
              icon="stop_circle"
              title="Parar de assistir"
              ariaLabel={`Parar de assistir a transmissão de ${nickname}`}
              onClick={onStopWatching}
              large
            />
          )}

          {onToggleMute && onVolumeChange && (
            <div className="group/volume flex items-center">
              <ControlButton
                icon={volumeIcon}
                title={isMuted ? 'Ativar áudio' : 'Silenciar'}
                ariaLabel={isMuted ? `Ativar áudio de ${nickname}` : `Silenciar áudio de ${nickname}`}
                onClick={onToggleMute}
              />
              <div
                className={`max-w-0 overflow-visible opacity-0 transition-all duration-200 ease-out group-hover:opacity-100 group-hover/volume:opacity-100 group-focus-within/volume:opacity-100 ${
                  volumeGainMax > 1
                    ? 'group-hover:max-w-[11rem] group-hover/volume:max-w-[11rem] group-focus-within/volume:max-w-[11rem]'
                    : 'group-hover:max-w-28 group-hover/volume:max-w-28 group-focus-within/volume:max-w-28'
                }`}
              >
                <div
                  className={`mx-1.5 flex items-center gap-1.5 py-0.5 ${
                    volumeGainMax > 1 ? 'min-w-[10.25rem]' : 'min-w-[4.75rem]'
                  }`}
                >
                  <input
                    type="range"
                    min={sliderMin}
                    max={sliderMax}
                    step={sliderStep}
                    value={sliderValue}
                    onChange={(event) => {
                      const raw = Number(event.target.value);
                      onVolumeChange(volumeGainMax > 1 ? raw / 100 : raw);
                    }}
                    aria-valuetext={volumeGainMax > 1 ? `${gainToPercent(shownGain)}%` : undefined}
                    aria-label={`Volume de ${nickname}`}
                    className={`volume-slider block shrink-0 cursor-pointer appearance-none rounded-full ${
                      volumeGainMax > 1 ? 'w-[5.5rem]' : 'w-16'
                    }`}
                    style={{
                      background: volumeGainMax > 1
                        ? volumeSliderTrackStyle(shownGain, volumeGainMax)
                        : `linear-gradient(to right, rgb(16, 185, 129) ${shownGain * 100}%, rgba(255,255,255,0.35) ${shownGain * 100}%)`,
                    }}
                  />
                  {volumeGainMax > 1 && (
                    <span
                      className={`min-w-[2.25rem] text-right font-label-mono text-[10px] font-semibold leading-none ${
                        boosted ? 'text-amber-300' : 'text-white/85'
                      }`}
                    >
                      {gainToPercent(shownGain)}%
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}

          {showLiveBadge && (
            <div className="hidden sm:flex items-center gap-1.5 ml-1 px-2 h-8 rounded-lg bg-black/35 border border-white/10 max-w-[11rem]">
              <span className="w-1.5 h-1.5 rounded-full bg-red-500 motion-safe:animate-pulse shrink-0" aria-hidden />
              <span className="text-[11px] font-semibold uppercase text-white/90 shrink-0">Ao vivo</span>
              <span className="text-[12px] text-white truncate" title={nickname}>
                {nickname}
              </span>
            </div>
          )}

        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {(topology.mode === 'ai-relay' || (audienceViewers && audienceViewers.length > 0)) && (
            <div className="mr-1 flex items-center gap-2 shrink-0">
              {topology.mode === 'ai-relay' && (
                <div
                  className="hidden md:flex shrink-0 items-center px-2 h-8 rounded-lg border border-violet-300/25 bg-violet-500/15 whitespace-nowrap"
                  title={topology.text}
                >
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-violet-100 whitespace-nowrap">
                    Via Nó Relay IA
                  </span>
                </div>
              )}
              {audienceViewers && audienceViewers.length > 0 ? (
                <StreamAudienceStrip viewers={audienceViewers} sharerName={nickname} className="shrink-0" />
              ) : null}
            </div>
          )}

          {onZoomChange && (
            <div className="mr-1 flex items-center">
              <ControlButton
                icon="remove"
                title="Diminuir zoom"
                ariaLabel="Diminuir zoom"
                onClick={() => onZoomChange(ZOOM_LEVELS[Math.max(0, zoomIndex - 1)])}
                disabled={zoomIndex === 0}
              />
              <button
                type="button"
                onClick={() => onZoomChange(1)}
                title="Voltar ao 100%"
                aria-label={`Zoom ${zoomPercent(zoom)}. Voltar ao 100%`}
                className="inline-flex h-8 min-w-12 items-center justify-center rounded-md px-1 font-label-mono text-[12px] font-semibold leading-none text-white/90 hover:bg-white/10 hover:text-white cursor-pointer focus-visible:ring-2 focus-visible:ring-white/70"
              >
                {zoomPercent(zoom)}
              </button>
              <ControlButton
                icon="add"
                title="Aumentar zoom"
                ariaLabel="Aumentar zoom"
                onClick={() => onZoomChange(ZOOM_LEVELS[Math.min(lastIndex, zoomIndex + 1)])}
                disabled={zoomIndex === lastIndex}
              />
            </div>
          )}

          {onShowStats && (
            <ControlButton
              icon="info"
              title="Estatísticas"
              ariaLabel={`Estatísticas da transmissão de ${nickname}`}
              onClick={onShowStats}
              active={statsActive}
            />
          )}

          {onShowSettings && (
            <div className="relative">
              <ControlButton
                icon="settings"
                title="Configurações"
                ariaLabel="Configurações da transmissão"
                onClick={onShowSettings}
                active={settingsActive}
              />
              {settingsNotice && (
                <span className="pointer-events-none absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-amber-400" />
              )}
            </div>
          )}

          {onToggleTheater && (
            <ControlButton
              icon={theater ? 'view_sidebar' : 'theaters'}
              title={theater ? 'Sair do modo teatro' : 'Modo teatro'}
              ariaLabel={theater ? 'Sair do modo teatro' : 'Modo teatro'}
              onClick={onToggleTheater}
              active={theater}
            />
          )}

          {onStopSharing && (
            <ControlButton
              icon="stop_screen_share"
              title="Parar transmissão"
              ariaLabel="Parar transmissão"
              onClick={onStopSharing}
              danger
            />
          )}

          {onToggleFullscreen && (
            <ControlButton
              icon={fullscreen ? 'fullscreen_exit' : 'fullscreen'}
              title={fullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
              ariaLabel={fullscreen ? 'Sair da tela cheia' : 'Tela cheia da transmissão'}
              onClick={onToggleFullscreen}
              active={fullscreen}
            />
          )}

          {onClose && (
            <ControlButton
              icon="close"
              title="Fechar transmissão"
              ariaLabel="Fechar transmissão"
              onClick={onClose}
              danger
            />
          )}
        </div>
      </div>
    </div>
  );
}

function StreamAudienceStrip({
  viewers,
  sharerName,
  className = '',
}: {
  viewers: PeerInfo[];
  sharerName: string;
  className?: string;
}) {
  const count = viewers.length;
  const tipId = `audience-tip-${sharerName.replace(/\s/g, '-')}`;
  return (
    <div className={`group/audience relative ${className}`}>
        <button
          type="button"
          className="flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-black/35 px-2 text-[11px] font-medium text-white/90 hover:bg-black/50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
          aria-describedby={tipId}
          aria-label={`${count} ${count === 1 ? 'pessoa assistindo' : 'pessoas assistindo'} a live de ${sharerName}`}
        >
          <span className="material-symbols-outlined text-[16px] leading-none" aria-hidden>
            visibility
          </span>
          <span className="font-label-mono tabular-nums">{count}</span>
          <span className="hidden text-white/65 sm:inline">assistindo</span>
        </button>

        <div
          id={tipId}
          role="tooltip"
          className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 w-max min-w-[140px] max-w-[220px] -translate-x-1/2 rounded-xl border border-[#272a37] bg-[#18191c]/98 px-3 py-2 opacity-0 shadow-2xl backdrop-blur-xl transition-opacity duration-150 group-hover/audience:pointer-events-auto group-hover/audience:opacity-100 group-focus-within/audience:pointer-events-auto group-focus-within/audience:opacity-100"
        >
          <span
            className="pointer-events-none absolute -bottom-[7px] left-1/2 block h-0 w-0 -translate-x-1/2 border-x-[7px] border-x-transparent border-t-[7px] border-t-[#272a37]"
            aria-hidden
          />
          <span
            className="pointer-events-none absolute -bottom-[6px] left-1/2 block h-0 w-0 -translate-x-1/2 border-x-[6px] border-x-transparent border-t-[6px] border-t-[#18191c]"
            aria-hidden
          />
          <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-on-surface-variant">
            Assistindo {count}
          </p>
          <ul className="max-h-36 overflow-y-auto flex flex-col gap-1.5">
            {viewers.map((viewer) => (
              <li key={viewer.id} className="flex min-w-0 items-center gap-2 text-xs text-on-surface">
                <AvatarFace
                  nickname={viewer.nickname}
                  avatarUrl={viewer.avatarUrl}
                  className="h-5 w-5 shrink-0 rounded-full"
                  initialsClassName="text-[9px] font-bold"
                />
                <span className="min-w-0 truncate">{viewer.nickname}</span>
              </li>
            ))}
          </ul>
        </div>
    </div>
  );
}

function ControlButton({
  icon,
  title,
  ariaLabel,
  onClick,
  active,
  danger,
  disabled,
  large,
}: {
  icon: string;
  title: string;
  ariaLabel: string;
  onClick: () => void;
  active?: boolean;
  danger?: boolean;
  disabled?: boolean;
  large?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={ariaLabel}
      disabled={disabled}
      className={`${large ? 'h-10 w-10' : 'h-8 w-8'} flex items-center justify-center rounded-full transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-white/70 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent ${
        danger
          ? 'text-white/90 hover:bg-white/10 hover:text-white'
          : active
            ? 'bg-white/15 text-white'
            : 'text-white/90 hover:bg-white/10 hover:text-white'
      }`}
    >
      <span className={`material-symbols-outlined ${large ? 'text-[28px]' : 'text-[22px]'}`}>{icon}</span>
    </button>
  );
}
