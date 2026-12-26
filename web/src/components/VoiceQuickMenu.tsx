import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { loadVoiceSettings, saveVoiceSettings, withCamera, type VoiceSettings } from '../lib/voiceSettings';
import { currentDeviceSupport } from '../lib/deviceSupport';
import VolumeSlider from './ui/VolumeSlider';
import { HoverHint } from './HoverHint';
import Icon from './ui/Icon';
import { switchKnobClass, switchTrackClass } from './ui/switchStyles';

/**
 * Atalho rápido ao lado do botão de microfone e do fone (modelo Discord): uma setinha abre um
 * popover com dispositivo, volume e, no microfone, Push-to-Talk. Usa as mesmas preferências da
 * aba "Voz & Áudio" (mesma chave salva), então os dois lugares sempre mostram o mesmo valor.
 */
export type QuickKind = 'input' | 'output';

interface VoiceSplitButtonProps {
  kind: QuickKind;
  /** `off` (mutado): o fundo vermelho cobre o botão e a setinha juntos. */
  tone?: 'default' | 'off';
  /** O botão principal (mutar/ativar), sem fundo próprio. */
  children: ReactNode;
  /** Chamado depois de gravar uma preferência, para a sala reaplicar ao vivo. */
  onChanged?: () => void;
  /** Abre as configurações de voz. */
  onOpenVoiceSettings?: () => void;
  /** Room escondida pelo PET: sem atalhos de teclado próprios. */
  hidden?: boolean;
}

/**
 * Mantém o painel aberto dentro da tela na horizontal (margem de 8px de cada lado).
 * Em telas estreitas como 320px o painel sairia pela direita; mede ao abrir e desloca com `left`.
 */
export function useClampPopoverX<T extends HTMLElement>(active: boolean) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    if (!active) return;
    const el = ref.current;
    if (!el) return;
    const MARGIN = 8;
    const adjust = () => {
      // Zera o deslocamento anterior para medir a posição natural do CSS.
      el.style.left = '';
      const parent = el.offsetParent as HTMLElement | null;
      const parentLeft = parent ? parent.getBoundingClientRect().left + parent.clientLeft : 0;
      // Usa a geometria de layout (offsetLeft/offsetWidth): getBoundingClientRect incluiria o
      // scale/translate da animação de entrada e o cálculo sairia alguns pixels curto.
      const left = parentLeft + el.offsetLeft;
      const width = el.offsetWidth;
      let dx = 0;
      if (left + width > window.innerWidth - MARGIN) dx = window.innerWidth - MARGIN - (left + width);
      if (left + dx < MARGIN) dx = MARGIN - left;
      // Soma à posição natural: painéis presos pela direita não partem de zero.
      if (dx !== 0) el.style.left = `${el.offsetLeft + dx}px`;
    };
    adjust();
    window.addEventListener('resize', adjust);
    return () => window.removeEventListener('resize', adjust);
  }, [active]);
  return ref;
}

function deviceName(id: string, devices: MediaDeviceInfo[]): string {
  if (id === 'default') return 'Padrão do sistema';
  const found = devices.find((d) => d.deviceId === id);
  return found?.label || `Dispositivo ${id.slice(0, 6)}`;
}

export default function VoiceSplitButton({ kind, tone = 'default', children, onChanged, onOpenVoiceSettings, hidden = false }: VoiceSplitButtonProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const chevronRef = useRef<HTMLButtonElement>(null);
  const popoverId = useId();
  const label = kind === 'input' ? 'Opções de entrada' : 'Opções de saída';

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        chevronRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    // Escondida pelo PET, a Room não captura o Escape da interface visível.
    if (!hidden) document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, hidden]);

  return (
    <div
      ref={wrapRef}
      className={`relative flex items-center shrink-0 rounded-lg transition-colors duration-quick ease-out ${
        tone === 'off'
          ? 'bg-red-500 text-white hover:bg-red-600'
          : `text-on-surface-variant hover:text-on-surface hover:bg-overlay/[0.06] ${open ? 'bg-overlay/[0.06] text-on-surface' : ''}`
      }`}
    >
      {children}
      <span aria-hidden className="h-4 w-px shrink-0 bg-current opacity-20" />
      <HoverHint hint={label} className="shrink-0" placement="top" hideHint={open}>
        <button
          ref={chevronRef}
          type="button"
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? popoverId : undefined}
          onClick={() => setOpen((v) => !v)}
          className="h-8 w-5 [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-7 rounded-r-lg flex items-center justify-center cursor-pointer active:scale-[0.94] transition-transform duration-quick ease-out"
        >
          <Icon name="expand_more" size={14} className={`transition-transform duration-fast ease-out ${open ? 'rotate-180' : ''}`} />
        </button>
      </HoverHint>
      {open && (
        <QuickPopover
          id={popoverId}
          kind={kind}
          onChanged={onChanged}
          onOpenVoiceSettings={onOpenVoiceSettings ? () => { setOpen(false); onOpenVoiceSettings(); } : undefined}
        />
      )}
    </div>
  );
}

function QuickPopover({
  id,
  kind,
  onChanged,
  onOpenVoiceSettings,
}: {
  id: string;
  kind: QuickKind;
  onChanged?: () => void;
  onOpenVoiceSettings?: () => void;
}) {
  const [settings, setSettings] = useState<VoiceSettings>(() => loadVoiceSettings());
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [view, setView] = useState<'main' | 'devices'>('main');
  const popoverRef = useClampPopoverX<HTMLDivElement>(true);
  const input = kind === 'input';
  const [support] = useState(currentDeviceSupport);
  const canPick = input ? support.mic : support.output;

  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      try {
        const list = await navigator.mediaDevices.enumerateDevices();
        if (alive) setDevices(list.filter((d) => d.kind === (input ? 'audioinput' : 'audiooutput')));
      } catch { /* sem permissão: mostra só o padrão */ }
    };
    void refresh();
    navigator.mediaDevices?.addEventListener?.('devicechange', refresh);
    return () => {
      alive = false;
      navigator.mediaDevices?.removeEventListener?.('devicechange', refresh);
    };
  }, [input]);

  const patch = useCallback((next: Partial<VoiceSettings>) => {
    // Grava antes de avisar: dentro do setState podia ficar para depois, e a sala relia o valor antigo.
    const merged = { ...loadVoiceSettings(), ...next };
    saveVoiceSettings(merged);
    setSettings(merged);
    onChanged?.();
  }, [onChanged]);

  const deviceId = input ? settings.inputDeviceId : settings.outputDeviceId;
  const volume = input ? settings.inputVolume : settings.outputVolume;
  const volumeLabel = input ? 'Volume de entrada' : 'Volume de saída';
  const deviceTitle = input ? 'Dispositivo de entrada' : 'Dispositivo de saída';
  const options = [{ deviceId: 'default', label: 'Padrão do sistema' }, ...devices.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications')];

  return (
    <div
      ref={popoverRef}
      id={id}
      role="dialog"
      aria-label={input ? 'Atalhos do microfone' : 'Atalhos de áudio da sala'}
      className="absolute bottom-[calc(100%+8px)] left-0 z-50 w-[272px] max-w-[calc(100vw-16px)] rounded-xl border border-line bg-surface-container-low p-1 shadow-modal animate-pop-in"
    >
      {view === 'devices' ? (
        <div role="listbox" aria-label={deviceTitle}>
          <button
            type="button"
            onClick={() => setView('main')}
            className="w-full flex items-center gap-2 h-9 px-3 rounded-lg text-label font-semibold uppercase tracking-wider text-outline hover:bg-overlay/[0.06] cursor-pointer transition-colors duration-quick ease-out"
          >
            <Icon name="arrow_back" size={14} />
            <span>{deviceTitle}</span>
          </button>
          <div className="max-h-56 overflow-y-auto overscroll-contain">
            {options.map((d) => {
              const active = d.deviceId === deviceId;
              return (
                <button
                  key={d.deviceId}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => { patch(input ? { inputDeviceId: d.deviceId } : { outputDeviceId: d.deviceId }); setView('main'); }}
                  className={`w-full flex items-center gap-2 min-h-9 px-3 py-2 rounded-lg text-body text-left cursor-pointer transition-colors duration-quick ease-out ${
                    active ? 'text-primary bg-primary-container/10' : 'text-on-surface hover:bg-overlay/[0.06]'
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate">{d.deviceId === 'default' ? d.label : deviceName(d.deviceId, devices)}</span>
                  {active && <Icon name="check" size={14} className="shrink-0 text-primary" />}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <>
          {canPick && <button
            type="button"
            onClick={() => setView('devices')}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-left cursor-pointer hover:bg-overlay/[0.06] transition-colors duration-quick ease-out"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-body font-medium text-on-surface leading-tight">{deviceTitle}</span>
              <span className="block truncate text-caption text-on-surface-variant pt-0.5">{deviceName(deviceId, devices)}</span>
            </span>
            <Icon name="chevron_right" size={16} className="shrink-0 text-on-surface-variant" />
          </button>}

          <div className="px-3 py-2">
            <VolumeSlider
              id={`${id}-vol`}
              layout="stack"
              label={volumeLabel}
              min={0}
              max={200}
              value={volume}
              onChange={(next) => patch(input ? { inputVolume: next } : { outputVolume: next })}
            />
          </div>

          {input && (support.keyboard || settings.pttEnabled) && (
            <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg">
              <span id={`${id}-ptt`} className="text-body font-medium text-on-surface">Push-to-Talk</span>
              <button
                type="button"
                role="switch"
                aria-labelledby={`${id}-ptt`}
                aria-checked={settings.pttEnabled}
                onClick={() => patch({ pttEnabled: !settings.pttEnabled })}
                className={switchTrackClass(settings.pttEnabled, 'sm')}
              >
                <span className={switchKnobClass(settings.pttEnabled, 'sm')} />
              </button>
            </div>
          )}

          {onOpenVoiceSettings && (
            <>
              <div className="my-1 h-px bg-line-soft" />
              <button
                type="button"
                onClick={onOpenVoiceSettings}
                className="w-full flex items-center gap-2 h-9 px-3 rounded-lg text-body text-on-surface hover:bg-overlay/[0.06] cursor-pointer transition-colors duration-quick ease-out"
              >
                <span className="flex-1 text-left">{input ? 'Configurações de voz' : 'Configurações de áudio'}</span>
                <Icon name="settings" size={16} className="text-on-surface-variant" />
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
}

/** Painel rápido da webcam: dispositivo e atalho para as configurações de vídeo. Mesmas preferências da aba Vídeo. */
export function CameraQuickPanel({
  onChanged,
  onOpenVideoSettings,
}: {
  onChanged?: () => void;
  onOpenVideoSettings?: () => void;
}) {
  const id = useId();
  const [settings, setSettings] = useState<VoiceSettings>(() => loadVoiceSettings());
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [view, setView] = useState<'main' | 'devices'>('main');
  const popoverRef = useClampPopoverX<HTMLDivElement>(true);

  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      try {
        const list = await navigator.mediaDevices.enumerateDevices();
        if (alive) setDevices(list.filter((d) => d.kind === 'videoinput'));
      } catch { /* sem permissão: mostra só o padrão */ }
    };
    void refresh();
    navigator.mediaDevices?.addEventListener?.('devicechange', refresh);
    return () => {
      alive = false;
      navigator.mediaDevices?.removeEventListener?.('devicechange', refresh);
    };
  }, []);

  const patch = (next: Partial<VoiceSettings>) => {
    // Grava antes de avisar: dentro do setState podia ficar para depois, e a sala relia o valor antigo.
    const merged = { ...loadVoiceSettings(), ...next };
    saveVoiceSettings(merged);
    setSettings(merged);
    onChanged?.();
  };

  const options = [{ deviceId: 'default', label: 'Padrão do sistema' }, ...devices.filter((d) => d.deviceId !== 'default')];
  return (
    <div
      ref={popoverRef}
      id={id}
      role="dialog"
      aria-label="Atalhos da webcam"
      className="absolute bottom-[calc(100%+8px)] left-0 z-50 w-[272px] max-w-[calc(100vw-16px)] rounded-xl border border-line bg-surface-container-low p-1 shadow-modal animate-pop-in"
    >
      {view === 'devices' ? (
        <div role="listbox" aria-label="Câmera">
          <button
            type="button"
            onClick={() => setView('main')}
            className="w-full flex items-center gap-2 h-9 px-3 rounded-lg text-label font-semibold uppercase tracking-wider text-outline hover:bg-overlay/[0.06] cursor-pointer transition-colors duration-quick ease-out"
          >
            <Icon name="arrow_back" size={14} />
            <span>Câmera</span>
          </button>
          <div className="max-h-56 overflow-y-auto overscroll-contain">
            {options.map((d) => {
              const active = d.deviceId === settings.videoDeviceId;
              return (
                <button
                  key={d.deviceId}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => { patch(withCamera(settings, d.deviceId)); setView('main'); }}
                  className={`w-full flex items-center gap-2 min-h-9 px-3 py-2 rounded-lg text-body text-left cursor-pointer transition-colors duration-quick ease-out ${
                    active ? 'text-primary bg-primary-container/10' : 'text-on-surface hover:bg-overlay/[0.06]'
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate">{d.deviceId === 'default' ? d.label : deviceName(d.deviceId, devices)}</span>
                  {active && <Icon name="check" size={14} className="shrink-0 text-primary" />}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <>
          <button
            type="button"
            onClick={() => setView('devices')}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-left cursor-pointer hover:bg-overlay/[0.06] transition-colors duration-quick ease-out"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-body font-medium text-on-surface leading-tight">Câmera</span>
              <span className="block truncate text-caption text-on-surface-variant pt-0.5">{deviceName(settings.videoDeviceId, devices)}</span>
            </span>
            <Icon name="chevron_right" size={16} className="shrink-0 text-on-surface-variant" />
          </button>
          {onOpenVideoSettings && (
            <>
              <div className="my-1 h-px bg-line-soft" />
              <button
                type="button"
                onClick={onOpenVideoSettings}
                className="w-full flex items-center gap-2 h-9 px-3 rounded-lg text-body text-on-surface hover:bg-overlay/[0.06] cursor-pointer transition-colors duration-quick ease-out"
              >
                <span className="flex-1 text-left">Configurações de vídeo</span>
                <Icon name="settings" size={16} className="text-on-surface-variant" />
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
}
