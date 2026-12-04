import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { loadVoiceSettings, saveVoiceSettings, voicePercentToGain, type VoiceSettings } from '../lib/voiceSettings';
import { volumeSliderTrackStyle } from '../lib/streamVolumeGraph';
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
}

function deviceName(id: string, devices: MediaDeviceInfo[]): string {
  if (id === 'default') return 'Padrão do sistema';
  const found = devices.find((d) => d.deviceId === id);
  return found?.label || `Dispositivo ${id.slice(0, 6)}`;
}

export default function VoiceSplitButton({ kind, tone = 'default', children, onChanged, onOpenVoiceSettings }: VoiceSplitButtonProps) {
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
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  return (
    <div
      ref={wrapRef}
      className={`relative flex items-center shrink-0 rounded-lg transition-colors duration-quick ease-out ${
        tone === 'off'
          ? 'bg-red-500/15 text-red-300 hover:bg-red-500/25'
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
          className="h-8 w-5 rounded-r-lg flex items-center justify-center cursor-pointer active:scale-[0.94] transition-transform duration-quick ease-out"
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
  const input = kind === 'input';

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
    setSettings((prev) => {
      const merged = { ...prev, ...next };
      saveVoiceSettings(merged);
      return merged;
    });
    onChanged?.();
  }, [onChanged]);

  const deviceId = input ? settings.inputDeviceId : settings.outputDeviceId;
  const volume = input ? settings.inputVolume : settings.outputVolume;
  const volumeLabel = input ? 'Volume de entrada' : 'Volume de saída';
  const deviceTitle = input ? 'Dispositivo de entrada' : 'Dispositivo de saída';
  const gain = voicePercentToGain(volume);
  const options = [{ deviceId: 'default', label: 'Padrão do sistema' }, ...devices.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications')];

  return (
    <div
      id={id}
      role="dialog"
      aria-label={input ? 'Atalhos do microfone' : 'Atalhos de áudio da sala'}
      className="absolute bottom-[calc(100%+8px)] left-0 z-50 w-[272px] rounded-xl border border-line bg-surface-container-low p-1 shadow-modal animate-pop-in"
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
                  className={`w-full flex items-center gap-2 min-h-9 px-3 py-1.5 rounded-lg text-body text-left cursor-pointer transition-colors duration-quick ease-out ${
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
              <span className="block text-body font-medium text-on-surface leading-tight">{deviceTitle}</span>
              <span className="block truncate text-caption text-on-surface-variant pt-0.5">{deviceName(deviceId, devices)}</span>
            </span>
            <Icon name="chevron_right" size={16} className="shrink-0 text-on-surface-variant" />
          </button>

          <div className="px-3 py-2">
            <div className="flex items-center justify-between pb-2">
              <label htmlFor={`${id}-vol`} className="text-body font-medium text-on-surface">{volumeLabel}</label>
              <span className="text-caption font-label-mono text-on-surface-variant">{volume}%</span>
            </div>
            <input
              id={`${id}-vol`}
              type="range"
              min={0}
              max={200}
              value={volume}
              onChange={(e) => patch(input ? { inputVolume: Number(e.target.value) } : { outputVolume: Number(e.target.value) })}
              className="w-full h-1.5 rounded-full appearance-none cursor-pointer"
              style={{ background: volumeSliderTrackStyle(gain, 2) }}
            />
          </div>

          {input && (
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
    setSettings((prev) => {
      const merged = { ...prev, ...next };
      saveVoiceSettings(merged);
      return merged;
    });
    onChanged?.();
  };

  const options = [{ deviceId: 'default', label: 'Padrão do sistema' }, ...devices.filter((d) => d.deviceId !== 'default')];
  return (
    <div
      id={id}
      role="dialog"
      aria-label="Atalhos da webcam"
      className="absolute bottom-[calc(100%+8px)] left-0 z-50 w-[272px] rounded-xl border border-line bg-surface-container-low p-1 shadow-modal animate-pop-in"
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
                  onClick={() => { patch({ videoDeviceId: d.deviceId }); setView('main'); }}
                  className={`w-full flex items-center gap-2 min-h-9 px-3 py-1.5 rounded-lg text-body text-left cursor-pointer transition-colors duration-quick ease-out ${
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
