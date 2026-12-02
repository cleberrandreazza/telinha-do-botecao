import type { ReactNode } from 'react';
import { Activity } from 'lucide-react';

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
  onTogglePtt?: () => void;
  showDiagnostics?: boolean;
  diagnosticsOpen?: boolean;
  onToggleDiagnostics?: () => void;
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
  onTogglePtt,
  showDiagnostics = false,
  diagnosticsOpen = false,
  onToggleDiagnostics,
}: RoomMeetDockProps) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-40 flex justify-center px-3">
      <div className="pointer-events-auto flex items-center gap-2 sm:gap-2.5 px-2 py-2 rounded-full bg-[#111318]/80 backdrop-blur-xl border border-[#272a37] shadow-2xl">
        {isSharing ? (
          <>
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
            label={micMuted ? 'Ativar microfone' : 'Mutar microfone'}
            onClick={onToggleMic}
            active={!micMuted}
          />
        )}

        {onTogglePtt && (
          <DockButton
            icon={pttEnabled ? undefined : 'record_voice_over'}
            label={pttEnabled ? 'Desativar push-to-talk' : 'Ativar push-to-talk'}
            onClick={onTogglePtt}
            active={pttEnabled}
            highlight={pttActive ? 'emerald' : undefined}
            title={pttEnabled ? (pttActive ? 'Falando (PTT)' : 'PTT ativo') : undefined}
          >
            {pttEnabled ? (
              <span className="text-[10px] font-bold tracking-wide">PTT</span>
            ) : null}
          </DockButton>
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