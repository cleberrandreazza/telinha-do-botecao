import type { ReactNode } from 'react';
import { Activity } from 'lucide-react';
import type { PeerInfo } from '../lib/types';
import AvatarFace from './AvatarFace';

interface RoomMeetDockProps {
  isSharing: boolean;
  canShare: boolean;
  shareTitle?: string;
  onStartSharing: () => void;
  onStopSharing: () => void;
  onSwitchCapture?: () => void;
  selfPipOpen?: boolean;
  onToggleSelfPip?: () => void;
  appAudioMuted: boolean;
  onToggleAppAudioMute: () => void;
  onToggleRoomFullscreen: () => void;
  roomFullscreen: boolean;
  onLeaveRoom: () => void;
  onOpenSettings?: () => void;
  micMuted?: boolean;
  onToggleMic?: () => void;
  camOn?: boolean;
  onToggleCam?: () => void;
  pttEnabled?: boolean;
  pttActive?: boolean;
  showDiagnostics?: boolean;
  diagnosticsOpen?: boolean;
  onToggleDiagnostics?: () => void;
  /** Espectadores da transmissão local (contagem + lista no hover). */
  streamAudienceViewers?: PeerInfo[];
  streamSharerNickname?: string;
}

function DockButton({
  icon,
  label,
  onClick,
  active,
  danger,
  highlight,
  disabled,
  title,
  children,
}: {
  icon?: string;
  label: string;
  onClick: () => void;
  active?: boolean;
  danger?: boolean;
  highlight?: 'emerald' | 'red';
  disabled?: boolean;
  title?: string;
  children?: ReactNode;
}) {
  const highlightClass =
    highlight === 'emerald'
      ? 'bg-[#10B981] hover:bg-[#059669] text-white border-[#10B981]'
      : highlight === 'red'
        ? 'bg-red-600 hover:bg-red-700 text-white border-red-500'
        : active
          ? 'bg-surface-container-high border-outline-variant/40 text-primary'
          : 'bg-[#272B33] border-[#333842] text-on-surface hover:bg-[#323844]';
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={title ?? label}
      className={`w-11 h-11 sm:w-12 sm:h-12 rounded-full border shadow-lg flex items-center justify-center transition-colors focus-visible:ring-2 focus-visible:ring-primary/60 disabled:cursor-not-allowed disabled:opacity-40 ${highlightClass} ${
        disabled ? '' : 'cursor-pointer'
      }`}
    >
      {children}
      {icon && <span className="material-symbols-outlined text-[22px]">{icon}</span>}
    </button>
  );
}

export default function RoomMeetDock({
  isSharing,
  canShare,
  shareTitle,
  onStartSharing,
  onStopSharing,
  onSwitchCapture,
  selfPipOpen = false,
  onToggleSelfPip,
  appAudioMuted,
  onToggleAppAudioMute,
  onToggleRoomFullscreen,
  roomFullscreen,
  onLeaveRoom,
  onOpenSettings,
  micMuted = true,
  onToggleMic,
  camOn = false,
  onToggleCam,
  pttEnabled = false,
  pttActive = false,
  showDiagnostics = false,
  diagnosticsOpen = false,
  onToggleDiagnostics,
  streamAudienceViewers,
  streamSharerNickname = 'você',
}: RoomMeetDockProps) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-40 flex justify-center px-3">
      <div className="pointer-events-auto flex items-center gap-2 sm:gap-2.5 px-2 py-2 rounded-full bg-[#111318]/80 backdrop-blur-xl border border-[#272a37] shadow-2xl">
        {isSharing ? (
          <>
            {streamAudienceViewers && (
              <DockStreamAudience
                viewers={streamAudienceViewers}
                sharerName={streamSharerNickname}
              />
            )}
            {onSwitchCapture && (
              <DockButton
                icon="tab_unselected"
                label="Trocar janela ou tela"
                onClick={onSwitchCapture}
                title="Trocar janela ou tela"
              />
            )}
            {onToggleSelfPip && (
              <DockButton
                icon="picture_in_picture_alt"
                label="Prévia da minha transmissão"
                onClick={onToggleSelfPip}
                active={selfPipOpen}
                title="Prévia da minha transmissão"
              />
            )}
            <DockButton
              icon="stop_screen_share"
              label="Parar minha transmissão"
              onClick={onStopSharing}
              highlight="red"
            />
          </>
        ) : (
          <DockButton
            icon="screen_share"
            label="Compartilhar Tela"
            onClick={() => onStartSharing()}
            disabled={!canShare}
            title={!canShare ? shareTitle : undefined}
          />
        )}
        {!isSharing && !canShare && shareTitle && (
          <span className="sr-only">{shareTitle}</span>
        )}

        {onToggleMic && (
          <DockButton
            icon={micMuted ? 'mic_off' : 'mic'}
            label={
              pttEnabled
                ? pttActive
                  ? 'Falando (Push-to-Talk)'
                  : 'Push-to-Talk ativo (segure o atalho para falar)'
                : micMuted
                  ? 'Ativar microfone'
                  : 'Mutar microfone'
            }
            title={
              pttEnabled
                ? 'Push-to-Talk ativo (segure o atalho para falar)'
                : micMuted
                  ? 'Ativar microfone'
                  : 'Mutar microfone'
            }
            onClick={onToggleMic}
          />
        )}

        {onToggleCam && (
          <DockButton
            icon={camOn ? 'videocam' : 'videocam_off'}
            label={camOn ? 'Desligar câmera' : 'Ligar câmera'}
            onClick={onToggleCam}
            active={camOn}
          />
        )}

        <DockButton
          icon={appAudioMuted ? 'volume_off' : 'volume_up'}
          label={appAudioMuted ? 'Desmutar todo o áudio recebido' : 'Mutar todo o áudio recebido'}
          onClick={onToggleAppAudioMute}
          active={appAudioMuted}
        />

        <DockButton
          icon={roomFullscreen ? 'fullscreen_exit' : 'fullscreen'}
          label={roomFullscreen ? 'Sair da tela cheia da sala' : 'Tela cheia da sala'}
          onClick={onToggleRoomFullscreen}
          active={roomFullscreen}
        />

        {showDiagnostics && onToggleDiagnostics && (
          <DockButton
            label="Diagnóstico"
            title="Diagnóstico"
            onClick={onToggleDiagnostics}
            active={diagnosticsOpen}
          >
            <Activity className="w-[22px] h-[22px]" strokeWidth={2} aria-hidden />
          </DockButton>
        )}

        {onOpenSettings && (
          <DockButton icon="settings" label="Configurações" onClick={onOpenSettings} />
        )}

        <DockButton icon="logout" label="Sair da sala" onClick={onLeaveRoom} highlight="red" />
      </div>
    </div>
  );
}

function DockStreamAudience({
  viewers,
  sharerName,
}: {
  viewers: PeerInfo[];
  sharerName: string;
}) {
  const count = viewers.length;
  const tipId = `dock-audience-${sharerName.replace(/\s/g, '-')}`;

  return (
    <div className="group/dock-audience relative">
      <button
        type="button"
        className="relative flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[#333842] bg-[#272B33] text-on-surface shadow-lg transition-colors hover:bg-[#323844] focus-visible:ring-2 focus-visible:ring-primary/60 sm:h-12 sm:w-12"
        aria-describedby={tipId}
        aria-label={`${count} ${count === 1 ? 'pessoa assistindo' : 'pessoas assistindo'} a sua transmissão`}
      >
        <span className="material-symbols-outlined text-[22px]" aria-hidden>
          visibility
        </span>
        <span className="absolute -right-0.5 -top-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full border border-[#111318] bg-primary px-1 text-[10px] font-bold leading-none text-on-primary">
          {count > 99 ? '99+' : count}
        </span>
      </button>

      <div
        id={tipId}
        role="tooltip"
        className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 w-max min-w-[160px] max-w-[240px] -translate-x-1/2 rounded-xl border border-[#272a37] bg-[#18191c]/98 px-3 py-2 opacity-0 shadow-2xl backdrop-blur-xl transition-opacity duration-150 group-hover/dock-audience:pointer-events-auto group-hover/dock-audience:opacity-100 group-focus-within/dock-audience:pointer-events-auto group-focus-within/dock-audience:opacity-100"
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
          {count === 0 ? 'Ninguém assistindo' : `Assistindo (${count})`}
        </p>
        {count > 0 ? (
          <ul className="flex max-h-40 flex-col gap-1.5 overflow-y-auto">
            {viewers.map((viewer) => (
              <li key={viewer.id} className="flex min-w-0 items-center gap-2 text-xs text-on-surface">
                <AvatarFace
                  nickname={viewer.nickname}
                  avatarUrl={viewer.avatarUrl}
                  className="h-6 w-6 shrink-0 rounded-full"
                  initialsClassName="text-[9px] font-bold"
                />
                <span className="min-w-0 truncate">{viewer.nickname}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[11px] text-on-surface-variant">A lista atualiza quando alguém assistir.</p>
        )}
      </div>
    </div>
  );
}