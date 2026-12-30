import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import type { PeerInfo } from '../lib/types';
import AvatarFace from './AvatarFace';
import DockShell from './DockShell';
import { HoverHint } from './HoverHint';
import Icon from './ui/Icon';
import PingMeter, { type PeerPingRow } from './PingMeter';
import VoiceSplitButton, { CameraQuickPanel, useClampPopoverX } from './VoiceQuickMenu';
import type { SectionId } from '../lib/settingsIndex';
import { dockBadges } from '../lib/dockBadges';

/**
 * Painel de voz no canto inferior esquerdo, no modelo do Discord.
 * - Linha de voz: status da conexão/transmissão + compartilhar tela, câmera, "mais" e desligar.
 * - Linha do usuário: avatar (o nome vai no tooltip) + microfone, áudio da sala e configurações.
 * Ações secundárias (trocar janela, prévia, diagnóstico, configurações de transmissão) ficam no menu
 * "mais" (setinha do compartilhar). Com a transmissão no ar, esses mesmos itens viram uma faixa de
 * ícones logo abaixo de câmera/compartilhar, e a setinha some. Diagnóstico e tela cheia da sala
 * continuam no menu quando não há transmissão.
 * Com a lista lateral aberta o painel fica encostado no rodapé dela (em telas pequenas, flutua como
 * um cartão). Recolhida, vira só a foto de perfil e o clique abre o cartão (`DockShell`).
 */
interface RoomMeetDockProps {
  /** Mostra o cartão de controles sempre aberto, como na versão antiga. */
  expanded?: boolean;
  /** Cola o cartão no rodapé da barra lateral expandida, ocupando a largura dela. */
  attached?: boolean;
  /** Distância da borda esquerda da janela quando o cartão flutua (px). */
  leftOffset?: number;
  isSharing: boolean;
  /** O navegador consegue compartilhar a tela. Sem isso (celular), o botão nem aparece. */
  shareSupported?: boolean;
  canShare: boolean;
  shareTitle?: string;
  onStartSharing: () => void;
  onStopSharing: () => void;
  onSwitchCapture?: () => void;
  selfPipOpen?: boolean;
  onToggleSelfPip?: () => void;
  appAudioMuted: boolean;
  onToggleAppAudioMute: () => void;
  /** Desconectar: sai da sala. Sem a ação o botão fica desabilitado. */
  onDisconnectVoice?: () => void;
  /** Há um canal de voz conectado. */
  inVoiceChannel?: boolean;
  /** Ping e status da transmissão só aparecem dentro de um canal de voz. */
  showConnection?: boolean;
  /** `anchor` rola até uma opção da seção (o `data-setting` dela). */
  onOpenSettings?: (tab?: SectionId, anchor?: string) => void;
  /** Alterna a visibilidade do Pet na sala (Desktop), sincronizado com as configuracoes. */
  onTogglePet?: () => void;
  /** Estado atual do Pet (aparecendo ou oculto) para o botao refletir o toggle. */
  petVisible?: boolean;
  /** Preferência de voz mudou pelo atalho rápido: a sala reaplica ao vivo. */
  onVoiceSettingsChanged?: () => void;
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
  /** Foto e nome do usuário: são o menu fechado quando a lista está recolhida. */
  avatarUrl?: string;
  nickname?: string;
  /** O usuário está falando agora (anel verde na foto). */
  speaking?: boolean;
  hideVoiceControls?: boolean;
  /** Miniatura da própria transmissão, entre o status e os botões (lado esquerdo). */
  selfPreview?: ReactNode;
  /** Ping até cada pessoa conectada (só RTT e nome). */
  peerPings?: PeerPingRow[];
  /** Room escondida pelo PET: sem atalhos de teclado próprios. */
  hidden?: boolean;
}

type PanelVariant = 'default' | 'active' | 'off' | 'danger' | 'plain';

const PANEL_VARIANT: Record<PanelVariant, string> = {
  default: 'text-on-surface-variant hover:text-on-surface hover:bg-overlay/[0.06]',
  active: 'bg-primary-container text-on-primary hover:bg-primary-container-hover',
  off: 'bg-red-500 text-white hover:bg-red-600',
  danger: 'text-red-300 hover:bg-red-600 hover:text-white',
  /** Dentro de um botão dividido: o fundo e o hover ficam no grupo. */
  plain: '',
};

export const PANEL_BUTTON_CLASS =
  'relative w-8 h-8 [@media(pointer:coarse)]:w-10 [@media(pointer:coarse)]:h-10 rounded-lg flex items-center justify-center shrink-0 cursor-pointer ' +
  'transition-[background-color,color,transform] duration-quick ease-out active:scale-[0.94] ' +
  'disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100';

function PanelButton({
  icon,
  label,
  onClick,
  variant = 'default',
  disabled,
  hint,
  children,
  buttonRef,
  expanded,
}: {
  icon?: string;
  label: string;
  onClick: () => void;
  variant?: PanelVariant;
  disabled?: boolean;
  hint?: string;
  children?: ReactNode;
  buttonRef?: Ref<HTMLButtonElement>;
  expanded?: boolean;
}) {
  return (
    <HoverHint hint={hint ?? label} className="shrink-0" placement="top">
      <button
        ref={buttonRef}
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-label={label}
        aria-expanded={expanded}
        className={`${PANEL_BUTTON_CLASS} ${PANEL_VARIANT[variant]}`}
      >
        {children}
        {icon && <Icon name={icon} size={18} />}
      </button>
    </HoverHint>
  );
}

const WIDE_VARIANT: Record<PanelVariant, string> = {
  default: 'bg-surface-container-high text-on-surface hover:bg-surface-container-highest',
  active: 'bg-primary-container text-on-primary hover:bg-primary-container-hover',
  off: 'bg-red-500 text-white hover:bg-red-600',
  danger: 'bg-red-600 text-white hover:bg-red-500',
  plain: '',
};

const WIDE_BUTTON_CLASS =
  'flex-1 h-8 [@media(pointer:coarse)]:h-10 rounded-lg flex items-center justify-center cursor-pointer ' +
  'transition-[background-color,color,transform] duration-quick ease-out active:scale-[0.96] ' +
  'disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100';

function WideButton({
  icon,
  label,
  onClick,
  variant = 'default',
  disabled,
  hint,
  expanded,
}: {
  icon: string;
  label: string;
  onClick: () => void;
  variant?: PanelVariant;
  disabled?: boolean;
  hint?: string;
  expanded?: boolean;
}) {
  return (
    <HoverHint hint={hint ?? label} className="flex flex-1 min-w-0" placement="top" hideHint={expanded}>
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-label={label}
        aria-expanded={expanded}
        className={`${WIDE_BUTTON_CLASS} ${WIDE_VARIANT[variant]}`}
      >
        <Icon name={icon} size={18} />
      </button>
    </HoverHint>
  );
}

interface MoreItem {
  icon: string;
  label: string;
  onClick: () => void;
  /** Definido nos itens que alternam (prévia, estatísticas): vira aria-pressed na faixa. */
  active?: boolean;
  /** Ícone usado só na faixa de transmissão, quando o do menu repetiria outro botão. */
  stripIcon?: string;
}

const QUICK_BUTTON_CLASS =
  'flex flex-1 min-w-0 h-8 [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:min-w-10 items-center justify-center rounded-md cursor-pointer ' +
  'transition-colors duration-quick ease-out disabled:cursor-not-allowed disabled:opacity-45';

/**
 * Faixa de ícones com as ações da transmissão (aparece só durante a live). Fundo mais escuro que o
 * painel; os botões não têm fundo em repouso e ganham o véu no hover.
 */
function StreamQuickRow({ items }: { items: MoreItem[] }) {
  return (
    <div role="group" aria-label="Ações da transmissão" className="mt-1.5 flex items-center gap-0.5 rounded-lg bg-surface-container-lowest p-1">
      {items.map((item) => (
        <HoverHint key={item.label} hint={item.label} className="flex flex-1 min-w-0" placement="top">
          <button
            type="button"
            onClick={item.onClick}
            aria-label={item.label}
            aria-pressed={item.active}
            className={`${QUICK_BUTTON_CLASS} ${
              item.active ? 'text-primary bg-primary-container/10' : 'text-on-surface-variant hover:bg-overlay/[0.06] hover:text-on-surface'
            }`}
          >
            <Icon name={item.stripIcon ?? item.icon} size={18} />
          </button>
        </HoverHint>
      ))}
    </div>
  );
}

/**
 * Botão de transmissão dividido, igual ao mic/fone: o ícone mantém a ação (iniciar/parar) e a
 * setinha, sempre visível, abre o menu com as ações da transmissão.
 */
function ShareSplitButton({
  items,
  children,
  variant,
  label = 'Opções da transmissão',
  panel,
}: {
  items: MoreItem[];
  children: ReactNode;
  variant: PanelVariant;
  label?: string;
  /** Painel próprio no lugar da lista de itens (ex.: webcam). Recebe `close`. */
  panel?: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuRef = useClampPopoverX<HTMLDivElement>(open && !panel);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!panel && items.length === 0) setOpen(false);
  }, [items.length, panel]);

  return (
    <div ref={wrapRef} className={`relative flex flex-1 min-w-0 h-8 [@media(pointer:coarse)]:h-10 rounded-lg transition-colors duration-quick ease-out ${WIDE_VARIANT[variant]}`}>
      {children}
      {(panel || items.length > 0) && (
        <>
          <span aria-hidden className="self-center h-4 w-px bg-current opacity-20" />
          <HoverHint hint={label} className="shrink-0" placement="top" hideHint={open}>
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              aria-label={label}
              aria-haspopup="menu"
              aria-expanded={open}
              className="flex h-8 w-5 [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-7 items-center justify-center rounded-r-lg cursor-pointer"
            >
              <Icon name="expand_more" size={14} className={`transition-transform duration-quick ${open ? 'rotate-180' : ''}`} />
            </button>
          </HoverHint>
        </>
      )}
      {open && panel && panel(() => setOpen(false))}
      {open && !panel && (
        <div
          ref={menuRef}
          role="menu"
          className="absolute bottom-[calc(100%+8px)] right-0 z-50 w-56 max-w-[calc(100vw-16px)] rounded-xl border border-line bg-surface-container-low p-1 shadow-modal animate-pop-in"
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              onClick={() => {
                item.onClick();
                setOpen(false);
              }}
              className={`w-full flex items-center gap-2 h-9 [@media(pointer:coarse)]:min-h-10 px-3 rounded-lg text-body text-left cursor-pointer transition-colors duration-quick ease-out ${
                item.active ? 'text-primary bg-primary-container/10' : 'text-on-surface hover:bg-overlay/[0.06]'
              }`}
            >
              <Icon name={item.icon} size={16} className={item.active ? 'text-primary' : 'text-on-surface-variant'} />
              <span className="min-w-0 truncate">{item.label}</span>
              {item.active && <Icon name="check" size={14} className="ml-auto text-primary" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function RoomMeetDock({
  isSharing,
  shareSupported = true,
  canShare,
  shareTitle,
  onStartSharing,
  onStopSharing,
  onSwitchCapture,
  selfPipOpen = false,
  onToggleSelfPip,
  appAudioMuted,
  onToggleAppAudioMute,
  onDisconnectVoice,
  inVoiceChannel = false,
  showConnection = false,
  onOpenSettings,
  onTogglePet,
  petVisible = false,
  onVoiceSettingsChanged,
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
  avatarUrl,
  nickname = '',
  speaking = false,
  hideVoiceControls = false,
  peerPings = [],
  selfPreview,
  hidden = false,
  expanded = true,
  attached = false,
  leftOffset = 12,
}: RoomMeetDockProps) {
  const micLabel = pttEnabled
    ? pttActive
      ? 'Falando (Push-to-Talk)'
      : 'Push-to-Talk ativo (segure o atalho para falar)'
    : micMuted
      ? 'Ativar microfone'
      : 'Mutar microfone';

  const moreItems: MoreItem[] = [];
  if (isSharing && onSwitchCapture) {
    moreItems.push({ icon: 'tab_unselected', label: 'Trocar janela ou tela', onClick: onSwitchCapture });
  }
  if (isSharing && onToggleSelfPip) {
    moreItems.push({ icon: 'picture_in_picture_alt', label: 'Prévia da minha transmissão', onClick: onToggleSelfPip, active: selfPipOpen });
  }
  if (showDiagnostics && onToggleDiagnostics) {
    moreItems.push({ icon: 'activity', label: diagnosticsLabel, onClick: onToggleDiagnostics, active: diagnosticsOpen });
  }

  if (onOpenSettings) {
    moreItems.push({ icon: 'settings', stripIcon: 'tune', label: 'Configurações de transmissão', onClick: () => onOpenSettings('stream') });
  }

  const status = isSharing ? (
    <DockStreamAudience viewers={streamAudienceViewers ?? []} sharerName={streamSharerNickname} />
  ) : (
    <PingMeter peerPings={peerPings} />
  );

  const statusAction = (
    <>
      {/* O medidor continua visível durante a live, só com as barras. */}
      {isSharing && <PingMeter compact peerPings={peerPings} />}
      <PanelButton
        icon="phone_off"
        label="Desconectar"
        onClick={() => onDisconnectVoice?.()}
        disabled={!onDisconnectVoice}
        variant="danger"
      />
    </>
  );

  const preview = selfPreview ? <div className="pt-2">{selfPreview}</div> : null;

  // Câmera e tela só dentro de um canal. A transmissão em curso continua parável.
  const showShare = shareSupported || isSharing;
  const mediaRow = !showShare && !onToggleCam ? (selfPreview ? null : <div className="h-2" />) : (
      <div className="p-2">
        <div className="flex items-center gap-2">
          {onToggleCam && (
            <ShareSplitButton
              items={[]}
              variant={camOn ? 'danger' : 'default'}
              label="Opções da câmera"
              panel={(close) => (
                <CameraQuickPanel
                  onChanged={onVoiceSettingsChanged}
                  onOpenVideoSettings={onOpenSettings ? () => { close(); onOpenSettings('video'); } : undefined}
                />
              )}
            >
              <WideButton
                icon={camOn ? 'videocam' : 'videocam_off'}
                label={camOn ? 'Desligar câmera' : 'Ligar câmera'}
                onClick={onToggleCam}
                variant="plain"
              />
            </ShareSplitButton>
          )}
          {showShare && <ShareSplitButton items={isSharing ? [] : moreItems} variant={isSharing ? 'off' : 'default'}>
            {isSharing ? (
              <WideButton icon="stop_screen_share" label="Parar minha transmissão" onClick={onStopSharing} variant="plain" />
            ) : (
              <WideButton
                icon="screen_share"
                label="Compartilhar tela"
                onClick={() => onStartSharing()}
                disabled={!canShare}
                hint={!canShare ? shareTitle : undefined}
                variant="plain"
              />
            )}
          </ShareSplitButton>}
        </div>
        {isSharing && moreItems.length > 0 && <StreamQuickRow items={moreItems} />}
        {showShare && !isSharing && !canShare && shareTitle && (
          <>
            <span className="sr-only [@media(pointer:coarse)]:hidden">{shareTitle}</span>
            {/* No toque não há hover: o motivo de não poder compartilhar fica visível abaixo dos botões. */}
            <p className="hidden [@media(pointer:coarse)]:block pt-1.5 text-caption leading-snug text-on-surface-variant">{shareTitle}</p>
          </>
        )}
      </div>
  );

  const userRow = (
       <div className="flex h-14 items-center border-t border-line-soft px-3">
        <div className="flex w-full items-center justify-around gap-0.5">
        {!hideVoiceControls && onToggleMic && (
          <VoiceSplitButton kind="input" hidden={hidden} tone={micMuted ? 'off' : 'default'} onChanged={onVoiceSettingsChanged} onOpenVoiceSettings={onOpenSettings ? () => onOpenSettings('voice') : undefined}>
            <PanelButton
              icon={micMuted ? 'mic_off' : 'mic'}
              label={micLabel}
              onClick={onToggleMic}
              variant="plain"
            />
          </VoiceSplitButton>
        )}
         <VoiceSplitButton kind="output" hidden={hidden} tone={appAudioMuted ? 'off' : 'default'} onChanged={onVoiceSettingsChanged} onOpenVoiceSettings={onOpenSettings ? () => onOpenSettings('voice', 'volumes') : undefined}>
          <PanelButton
            icon={appAudioMuted ? 'headset_off' : 'headset'}
            label={appAudioMuted ? 'Desmutar áudio da sala' : 'Mutar áudio da sala'}
            onClick={onToggleAppAudioMute}
            variant="plain"
          />
        </VoiceSplitButton>
        {onTogglePet && (
          <PanelButton
            icon="pets"
            label={petVisible ? 'Esconder Pet' : 'Exibir Pet'}
            onClick={onTogglePet}
            variant={petVisible ? 'active' : 'default'}
          />
        )}
        {onOpenSettings && <PanelButton icon="settings" label="Configurações" onClick={() => onOpenSettings()} />}
        </div>
      </div>
  );

  return (
    <DockShell
      alwaysOpen={expanded}
      attached={attached}
      leftOffset={leftOffset}
      nickname={nickname}
      avatarUrl={avatarUrl}
      speaking={speaking && !micMuted}
      badges={dockBadges({
        isSharing,
        camOn,
        micMuted: micMuted && !hideVoiceControls && Boolean(onToggleMic),
        audioMuted: appAudioMuted,
      })}
      pinned={Boolean(selfPreview)}
      hidden={hidden}
      status={status}
      statusAction={statusAction}
      rows={[<>{preview}{mediaRow}</>, userRow]}
    />
  );
}

/** Status "Transmitindo · N assistindo" com a lista de quem assiste no hover. */
function DockStreamAudience({
  viewers,
}: {
  viewers: PeerInfo[];
  sharerName: string;
}) {
  const count = viewers.length;

  return (
    <HoverHint
      align="start"
      placement="top"
      className="block min-w-0"
      body={count === 0 ? 'Ninguém assistindo ainda.' : undefined}
      content={
        count > 0 ? (
          <>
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
      <div
        tabIndex={0}
        className="min-w-0 cursor-default rounded-md"
        aria-label={`Transmitindo. ${count} ${count === 1 ? 'pessoa assistindo' : 'pessoas assistindo'}`}
      >
        <p className="flex items-center gap-1 text-label font-semibold text-red-300">
          <span className="h-2 w-2 rounded-full bg-live pulse-dot" aria-hidden />
          Transmitindo
        </p>
        <p className="flex items-center gap-1 text-caption text-subtle truncate">
          <Icon name="visibility" size={12} />
          {count === 1 ? '1 assistindo' : `${count} assistindo`}
        </p>
      </div>
    </HoverHint>
  );
}
