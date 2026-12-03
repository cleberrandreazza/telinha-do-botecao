import type { ReactNode } from 'react';
import type { PeerInfo } from '../lib/types';
import AvatarFace from './AvatarFace';
import { HoverHint } from './HoverHint';

import Icon from './ui/Icon';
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

type DockVariant = 'default' | 'active' | 'off' | 'danger';

/** Classes por variante — mesmas regras de ui/IconButton (sair é o único vermelho cheio). */
const DOCK_VARIANT: Record<DockVariant, string> = {
  default: 'bg-surface-container-high border-line-strong text-on-surface hover:bg-surface-container-highest',
  active: 'bg-primary-container border-primary-container text-on-primary hover:bg-primary-container-hover',
  off: 'bg-red-500/15 border-red-400/30 text-red-300 hover:bg-red-500/25',
  danger: 'bg-red-600 border-red-600 text-white hover:bg-red-500',
};

export const DOCK_BUTTON_CLASS =
  'relative w-11 h-11 rounded-full border flex items-center justify-center shrink-0 ' +
  'transition-[background-color,color,border-color,transform] duration-quick ease-out active:scale-[0.94] ' +
  'disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100';

function DockButton({
  icon,
  label,
  onClick,
  variant = 'default',
  disabled,
  hint,
  children,
}: {
  icon?: string;
  label: string;
  onClick: () => void;
  variant?: DockVariant;
  disabled?: boolean;
  hint?: string;
  children?: ReactNode;
}) {
  const hintText = hint ?? label;
  return (
    <HoverHint hint={hintText} className="shrink-0" hideHint={!hintText}>
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-label={label}
        className={`${DOCK_BUTTON_CLASS} ${DOCK_VARIANT[variant]} ${disabled ? '' : 'cursor-pointer'}`}
      >
        {children}
        {icon && <Icon name={icon} size={20} />}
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
      <div className="pointer-events-auto flex items-center gap-2 overflow-visible p-2 rounded-full bg-surface/80 backdrop-blur-xl border border-line shadow-float">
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
                variant={selfPipOpen ? 'active' : 'default'}
                hint="Prévia da minha transmissão"
              />
            )}
            <DockButton
              icon="stop_screen_share"
              label="Parar minha transmissão"
              onClick={onStopSharing}
              variant="off"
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
            variant={micMuted && !pttEnabled ? 'off' : 'default'}
          />
        )}

        {onToggleCam && (
          <DockButton
            icon={camOn ? 'videocam' : 'videocam_off'}
            label={camOn ? 'Desligar câmera' : 'Ligar câmera'}
            onClick={onToggleCam}
            variant={camOn ? 'active' : 'default'}
          />
        )}

        <DockButton
          icon={appAudioMuted ? 'volume_off' : 'volume_up'}
          label={appAudioMuted ? 'Desmutar todo o áudio recebido' : 'Mutar todo o áudio recebido'}
          onClick={onToggleAppAudioMute}
          variant={appAudioMuted ? 'off' : 'default'}
        />

        <DockButton
          icon={roomFullscreen ? 'fullscreen_exit' : 'fullscreen'}
          label={roomFullscreen ? 'Sair da tela cheia da sala' : 'Tela cheia da sala'}
          onClick={onToggleRoomFullscreen}
          variant={roomFullscreen ? 'active' : 'default'}
        />

        {showDiagnostics && onToggleDiagnostics && (
          <DockButton
            label={diagnosticsLabel}
            hint={diagnosticsLabel}
            onClick={onToggleDiagnostics}
            variant={diagnosticsOpen ? 'active' : 'default'}
          >
            <Icon name="activity" size={20} />
          </DockButton>
        )}

        {onOpenSettings && (
          <DockButton icon="settings" label="Configurações" onClick={onOpenSettings} />
        )}

        <DockButton icon="logout" label="Sair da sala" onClick={onLeaveRoom} variant="danger" />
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
            <p className="mb-2 text-caption font-semibold uppercase tracking-wider text-on-surface-variant">
              Assistindo ({count})
            </p>
            <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto">
              {viewers.map((viewer) => (
                <li key={viewer.id} className="flex min-w-0 items-center gap-2 text-label text-on-surface">
                  <AvatarFace
                    nickname={viewer.nickname}
                    avatarUrl={viewer.avatarUrl}
                    className="h-6 w-6 shrink-0 rounded-full"
                    initialsClassName="text-micro font-bold"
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
        className={`${DOCK_BUTTON_CLASS} ${DOCK_VARIANT.default} cursor-pointer`}
        aria-label={`${count} ${count === 1 ? 'pessoa assistindo' : 'pessoas assistindo'} a sua transmissão`}
      >
        <Icon name="visibility" size={20} />
        <span className="absolute -right-0.5 -top-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full border border-surface bg-primary px-1 text-micro font-bold leading-none text-on-primary">
          {count > 99 ? '99+' : count}
        </span>
      </button>
    </HoverHint>
  );
}