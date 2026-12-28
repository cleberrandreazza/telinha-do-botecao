import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { PeerInfo } from '../lib/types';
import { useRelayTopology } from '../lib/relayStatus';
import AvatarFace from './AvatarFace';
import { HoverHint } from './HoverHint';
import Icon from './ui/Icon';
import { PlayerButton } from './ui/PlayerButton';
import { PlayerControlsBar } from './ui/PlayerControlsBar';
import VolumeSlider from './ui/VolumeSlider';
import type { AutoVideoFit, VideoFitId } from '../lib/videoFit';

export { PlayerButton } from './ui/PlayerButton';

/**
 * Controles da live em cima da barra única (`PlayerControlsBar`).
 * Zoom, audiência e diagnóstico entram como extras; o desenho da barra não mora aqui.
 * A largura que vale é a da live, não a da janela: o que não cabe vai para o menu "⋯"
 * (faixas `live-controls` em index.css).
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
  /** `<video>` desta live. O enquadramento começa em Ajustar. */
  fitVideo?: HTMLVideoElement | null;
  /** Enquadramento inicial até a pessoa clicar. */
  fitAuto?: AutoVideoFit;
  /** Avisa o modo de enquadramento em vigor. */
  onFitMode?: (id: VideoFitId) => void;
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
  /** Destaca esta live no palco (só existe com 2+ lives). Sem ele, o botão não aparece. */
  onToggleSpotlight?: () => void;
  /** Esta live está destacada no palco? */
  spotlightActive?: boolean;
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
  /** Badge ● AO VIVO • apelido, no grupo esquerdo. */
  showLiveBadge?: boolean;
  /** Modo teatro: recolhe a lista da sala. */
  onToggleTheater?: () => void;
  theater?: boolean;
  /** Leva a grade inteira para o mini player. Um controle só, na barra de baixo. */
  onPip?: () => void;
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
  fitVideo = null,
  fitAuto,
  onFitMode,
  paused,
  onTogglePause,
  zoom = 1,
  onZoomChange,
  onToggleFullscreen,
  fullscreen = false,
  onShowStats,
  statsActive,
  onToggleSpotlight,
  spotlightActive = false,
  onShowSettings,
  settingsActive,
  settingsNotice,
  settingsPanel,
  onStopWatching,
  onStopSharing,
  showLiveBadge = false,
  onToggleTheater,
  theater = false,
  onPip,
  hidePlayback = false,
  audienceViewers,
}: StreamControlsProps) {
  const topology = useRelayTopology();
  const zoomIndex = Math.max(0, ZOOM_LEVELS.findIndex((level) => level === zoom));
  const lastIndex = ZOOM_LEVELS.length - 1;
  const hasVolume = Boolean(onToggleMute && onVolumeChange);
  const zoomControl = onZoomChange ? (
    <div className="flex shrink-0 items-center">
      <PlayerButton
        icon="remove"
        label="Diminuir zoom"
        disabled={zoomIndex === 0}
        onClick={() => onZoomChange(ZOOM_LEVELS[Math.max(0, zoomIndex - 1)]!)}
      />
      <HoverHint hint="Voltar ao 100%">
        <button
          type="button"
          onClick={() => onZoomChange(1)}
          aria-label={`Zoom ${zoomPercent(zoom)}. Voltar ao 100%`}
          className="inline-flex h-8 min-w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg px-0.5 font-label-mono text-caption font-semibold leading-none text-white/90 hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/70"
        >
          {zoomPercent(zoom)}
        </button>
      </HoverHint>
      <PlayerButton
        icon="add"
        label="Aumentar zoom"
        disabled={zoomIndex === lastIndex}
        onClick={() => onZoomChange(ZOOM_LEVELS[Math.min(lastIndex, zoomIndex + 1)]!)}
      />
    </div>
  ) : null;
  const statsControl = onShowStats ? (
    <PlayerButton
      icon="info"
      label="Estatísticas"
      ariaLabel={`Estatísticas da transmissão de ${nickname}`}
      variant={statsActive ? 'active' : 'ghost'}
      onClick={onShowStats}
    />
  ) : null;
  const pipControl = onPip ? <PlayerButton icon="picture_in_picture_alt" label="Abrir mini player" onClick={onPip} /> : null;
  const spotlightControl = onToggleSpotlight ? (
    <PlayerButton
      icon="spotlight"
      label={spotlightActive ? 'Tirar o destaque do palco' : 'Destacar no palco'}
      ariaLabel={spotlightActive ? `Tirar o destaque da transmissão de ${nickname}` : `Destacar a transmissão de ${nickname} no palco`}
      variant={spotlightActive ? 'active' : 'ghost'}
      onClick={onToggleSpotlight}
    />
  ) : null;

  const [moreOpen, setMoreOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const hasMore = Boolean(zoomControl || statsControl || pipControl || spotlightControl || hasVolume);
  useEffect(() => {
    if (!moreOpen) return undefined;
    const onDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setMoreOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMoreOpen(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [moreOpen]);

  return (
    <div ref={rootRef} className="live-controls w-full min-w-0">
    <PlayerControlsBar
      isLive
      playing={!paused}
      showPlay={!hidePlayback}
      onTogglePlay={onTogglePause}
      playLabel={paused ? `Reproduzir transmissão de ${nickname}` : `Pausar transmissão de ${nickname}`}
      showFit
      fitVideo={fitVideo}
      fitAuto={fitAuto}
      onFitMode={onFitMode}
      top={settingsActive && settingsPanel ? (
        <div className="mb-2 mr-2 max-h-[min(40rem,75vh)] min-h-0 self-end overflow-y-auto">
          {settingsPanel}
        </div>
      ) : moreOpen ? (
        <div role="group" aria-label="Mais controles" className="live-ctl-menu max-w-full flex-col items-end gap-1 self-end rounded-xl border border-white/10 bg-black/80 p-1">
          {hasVolume && (
            <div className="live-ctl-menu-volume h-9 items-center px-2">
              <VolumeSlider
                label={`Volume de ${nickname}`}
                tone="overlay"
                min={0}
                max={volumeGainMax}
                step={volumeGainMax > 1 ? 0.05 : 0.02}
                value={muted ? 0 : volume}
                gain={muted ? 0 : volume}
                gainMax={volumeGainMax}
                inputClassName="w-28"
                onChange={onVolumeChange!}
              />
            </div>
          )}
          <div className="flex items-center">
            {zoomControl}
            <div className="live-ctl-menu-volume">
              {statsControl}
              {spotlightControl}
              {pipControl}
            </div>
          </div>
        </div>
      ) : undefined}
      volume={hasVolume ? {
        muted,
        value: volume,
        gainMax: volumeGainMax,
        label: `Volume de ${nickname}`,
        muteLabel: `Silenciar áudio de ${nickname}`,
        unmuteLabel: `Ativar áudio de ${nickname}`,
        onToggleMute: onToggleMute!,
        onChange: onVolumeChange!,
      } : undefined}
      fullscreen={onToggleFullscreen ? { active: fullscreen, onToggle: onToggleFullscreen } : undefined}
      extras={(
        <>
          {onStopWatching && (
            <PlayerButton
              icon="stop_circle"
              label={`Parar de assistir a transmissão de ${nickname}`}
              onClick={onStopWatching}
            />
          )}
          {showLiveBadge && (
            <div className="live-ctl-full h-8 max-w-[9rem] shrink-0 items-center gap-2 rounded-lg border border-white/10 bg-black/35 px-2">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-red-500 motion-safe:animate-pulse" aria-hidden />
              <span className="shrink-0 text-micro font-semibold uppercase text-white/90">Ao vivo</span>
              <span className="truncate text-caption text-white">{nickname}</span>
            </div>
          )}
          {topology.mode === 'ai-relay' && (
            <HoverHint hint={topology.text} className="live-ctl-full shrink-0" placement="top">
              <div className="flex shrink-0 items-center whitespace-nowrap rounded-lg border border-violet-300/25 bg-violet-500/15 px-2 py-0.5">
                <span className="whitespace-nowrap text-micro font-semibold uppercase tracking-wider text-violet-100">
                  Via Nó Relay IA
                </span>
              </div>
            </HoverHint>
          )}
          {audienceViewers && audienceViewers.length > 0 ? (
            <StreamAudienceStrip viewers={audienceViewers} sharerName={nickname} className="live-ctl-audience shrink-0" />
          ) : null}
          {zoomControl && <div className="live-ctl-mid">{zoomControl}</div>}
          {statsControl && <div className="live-ctl-wide">{statsControl}</div>}
          {spotlightControl && <div className="live-ctl-wide">{spotlightControl}</div>}
          {onShowSettings && (
            <div className="relative">
              <PlayerButton
                icon="settings"
                label="Configurações"
                ariaLabel="Configurações da transmissão"
                variant={settingsActive ? 'active' : 'ghost'}
                onClick={onShowSettings}
              />
              {settingsNotice && (
                <span className="pointer-events-none absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-amber-400" />
              )}
            </div>
          )}
          {pipControl && <div className="live-ctl-wide">{pipControl}</div>}
          {hasMore && (
            <div className="live-ctl-more">
              <PlayerButton icon="more_horiz" label="Mais controles" expanded={moreOpen} variant={moreOpen ? 'active' : 'ghost'} onClick={() => setMoreOpen((open) => !open)} />
            </div>
          )}
          {onToggleTheater && (
            <PlayerButton
              icon={theater ? 'view_sidebar' : 'theaters'}
              label={theater ? 'Sair do modo teatro' : 'Modo teatro'}
              variant={theater ? 'active' : 'ghost'}
              onClick={onToggleTheater}
            />
          )}
          {onStopSharing && (
            <PlayerButton icon="stop_screen_share" label="Parar transmissão" onClick={onStopSharing} />
          )}
        </>
      )}
    />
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
  return (
    <HoverHint
      className={className}
      content={
        <>
          <p className="mb-2 text-micro font-semibold uppercase tracking-wider text-on-surface-variant">
            Assistindo {count}
          </p>
          <ul className="max-h-36 overflow-y-auto flex flex-col gap-2">
            {viewers.map((viewer) => (
              <li key={viewer.id} className="flex min-w-0 items-center gap-2 text-label text-on-surface">
                <AvatarFace
                  nickname={viewer.nickname}
                  avatarUrl={viewer.avatarUrl}
                  className="h-5 w-5 shrink-0 rounded-full"
                  initialsClassName="text-micro font-bold"
                />
                <span className="min-w-0 truncate">{viewer.nickname}</span>
              </li>
            ))}
          </ul>
        </>
      }
    >
      <button
        type="button"
        className="flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-white/10 bg-black/35 px-2 text-caption font-medium text-white/90 hover:bg-black/50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
        aria-label={`${count} ${count === 1 ? 'pessoa assistindo' : 'pessoas assistindo'} a live de ${sharerName}`}
      >
        <Icon name="visibility" size={16} />
        <span className="font-label-mono tabular-nums">{count}</span>
        <span className="live-ctl-word text-white/65">assistindo</span>
      </button>
    </HoverHint>
  );
}
