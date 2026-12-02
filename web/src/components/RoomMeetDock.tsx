import type { ReactNode } from 'react';
import { Activity } from 'lucide-react';
import type { PeerInfo } from '../lib/types';
import AvatarFace from './AvatarFace';
import { HoverHint } from './HoverHint';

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
  /** Nome acessível do botão que abre o painel. O host nativo usa o mesmo texto do player. */
  diagnosticsLabel?: string;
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
  hint,
  children,
}: {
  icon?: string;
  label: string;
  onClick: () => void;
  active?: boolean;
  danger?: boolean;
  highlight?: 'emerald' | 'red';
  disabled?: boolean;
  hint?: string;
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
  const hintText = hint ?? label;
  return (
    <HoverHint hint={hintText} className="shrink-0" hideHint={!hintText}>
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-label={label}
        className={`w-11 h-11 sm:w-12 sm:h-12 rounded-full border shadow-lg flex items-center justify-center transition-colors focus-visible:ring-2 focus-visible:ring-primary/60 disabled:cursor-not-allowed disabled:opacity-40 ${highlightClass} ${
          disabled ? '' : 'cursor-pointer'
        }`}
      >
        {children}
        {icon && <span className="material-symbols-outlined text-[22px]">{icon}</span>}
      </button>
    </HoverHint>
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
  diagnosticsLabel = 'Diagnóstico',
  streamAudienceViewers,
  streamSharerNickname = 'você',
}: RoomMeetDockProps) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-40 flex justify-center px-3">
      <div className="pointer-events-auto flex items-center gap-2 overflow-visible sm:gap-2.5 px-2 py-2 rounded-full bg-[#111318]/80 backdrop-blur-xl border border-[#272a37] shadow-2xl">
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
                hint="Trocar janela ou tela"
              />
            )}
            {onToggleSelfPip && (
              <DockButton
                icon="picture_in_picture_alt"
                label="Prévia da minha transmissão"
                onClick={onToggleSelfPip}
                active={selfPipOpen}
                hint="Prévia da minha transmissão"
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
            hint={!canShare ? shareTitle : undefined}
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
            hint={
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
            label={diagnosticsLabel}
            hint={diagnosticsLabel}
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

  return (
    <HoverHint
      align="center"
      className="shrink-0"
      heading={count === 0 ? 'Ninguém assistindo' : undefined}
      body={count === 0 ? 'A lista atualiza quando alguém assistir.' : undefined}
      content={
        count > 0 ? (
          <>
            <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-on-surface-variant">
              Assistindo ({count})
            </p>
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
          </>
        ) : undefined
      }
    >
      <button
        type="button"
        className="relative flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[#333842] bg-[#272B33] text-on-surface shadow-lg transition-colors hover:bg-[#323844] focus-visible:ring-2 focus-visible:ring-primary/60 sm:h-12 sm:w-12"
        aria-label={`${count} ${count === 1 ? 'pessoa assistindo' : 'pessoas assistindo'} a sua transmissão`}
      >
        <span className="material-symbols-outlined text-[22px]" aria-hidden>
          visibility
        </span>
        <span className="absolute -right-0.5 -top-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full border border-[#111318] bg-primary px-1 text-[10px] font-bold leading-none text-on-primary">
          {count > 99 ? '99+' : count}
        </span>
      </button>
    </HoverHint>
  );
}