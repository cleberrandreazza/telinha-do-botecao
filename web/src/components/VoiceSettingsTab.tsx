import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  formatPttKeybind,
  mediaConstraintsForProfile,
  mouseButtonToPttCode,
  type VoiceSettings,
  videoConstraintsForDevice,
  voicePercentToGain,
} from '../lib/voiceSettings';
import { globalShortcutForPttCode } from '../lib/globalPtt';
import { isTauriDesktop } from '../lib/utils';
import { volumeSliderTrackStyle } from '../lib/streamVolumeGraph';

interface VoiceSettingsTabProps {
  settings: VoiceSettings;
  onChange: (next: VoiceSettings) => void;
}

function PercentSlider({
  label,
  value,
  max,
  onChange,
}: {
  label: string;
  value: number;
  max: number;
  onChange: (v: number) => void;
}) {
  const gain = max === 200 ? voicePercentToGain(value) : value / max;
  const trackMax = max === 200 ? 2 : 1;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex justify-between items-center">
        <span className="font-label-md text-[11px] font-bold uppercase tracking-wider text-outline">{label}</span>
        <span className="text-[11px] font-label-mono text-on-surface-variant">
          {max === 1000 ? `${value} ms` : `${value}%`}
        </span>
      </div>
      <input
        type="range"
        min={0}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full h-1.5 rounded-full appearance-none cursor-pointer"
        style={{ background: volumeSliderTrackStyle(gain, trackMax) }}
      />
    </div>
  );
}

function deviceLabel(id: string, devices: MediaDeviceInfo[]): string {
  if (id === 'default') return 'Padrão do sistema';
  const found = devices.find((d) => d.deviceId === id);
  if (found?.label) return found.label;
  return `Dispositivo ${id.slice(0, 6)}`;
}

function DevicePicker({
  label,
  deviceId,
  devices,
  onChange,
}: {
  label: string;
  deviceId: string;
  devices: MediaDeviceInfo[];
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const options = useMemo(
    () => [
      { id: 'default', name: 'Padrão do sistema' },
      ...devices.map((d) => ({
        id: d.deviceId,
        name: d.label || `Dispositivo ${d.deviceId.slice(0, 6)}`,
      })),
    ],
    [devices],
  );

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative flex flex-col gap-1.5 min-w-0">
      <span className="font-label-md text-[11px] font-bold uppercase tracking-wider text-outline">{label}</span>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-2 bg-surface-container border border-surface-container-high hover:border-outline-variant focus:border-primary rounded-xl px-3.5 py-2.5 text-sm text-on-surface transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary/30"
      >
        <span className="truncate text-left">{deviceLabel(deviceId, devices)}</span>
        <span
          className={`material-symbols-outlined text-[20px] text-on-surface-variant shrink-0 transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        >
          expand_more
        </span>
      </button>
      {open && (
        <ul
          role="listbox"
          className="absolute left-0 right-0 top-[calc(100%+6px)] z-50 max-h-56 overflow-y-auto rounded-xl bg-[#111318] border border-[#272a37] shadow-2xl p-1 flex flex-col gap-0.5"
        >
          {options.map((opt) => {
            const active = opt.id === deviceId;
            return (
              <li key={opt.id} role="option" aria-selected={active}>
                <button
                  type="button"
                  onClick={() => {
                    onChange(opt.id);
                    setOpen(false);
                  }}
                  className={`w-full px-3 py-2 rounded-lg text-left text-sm flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                    active
                      ? 'bg-primary/15 text-primary font-medium'
                      : 'text-on-surface hover:bg-surface-container-high'
                  }`}
                >
                  <span className="truncate">{opt.name}</span>
                  {active && (
                    <span className="material-symbols-outlined text-[18px] shrink-0">check</span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function ToggleRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-sm text-on-surface">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`shrink-0 w-11 h-6 rounded-full transition-colors relative cursor-pointer ${
          checked ? 'bg-primary' : 'bg-surface-container-high border border-outline-variant/40'
        }`}
      >
        <span
          className={`absolute top-0.5 w-5 h-5 rounded-full transition-all ${checked ? 'left-[22px] bg-on-primary' : 'left-0.5 bg-outline'}`}
        />
      </button>
    </div>
  );
}

export default function VoiceSettingsTab({ settings, onChange }: VoiceSettingsTabProps) {
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [recordingKey, setRecordingKey] = useState(false);
  const [micTesting, setMicTesting] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [camPreview, setCamPreview] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const testStreamRef = useRef<MediaStream | null>(null);
  const testCtxRef = useRef<AudioContext | null>(null);
  const testRafRef = useRef<number | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const videoPreviewRef = useRef<HTMLVideoElement>(null);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setInputs(list.filter((d) => d.kind === 'audioinput'));
      setOutputs(list.filter((d) => d.kind === 'audiooutput'));
      setCameras(list.filter((d) => d.kind === 'videoinput'));
    } catch {
      // permissão negada
    }
  }, []);

  useEffect(() => {
    void refreshDevices();
    navigator.mediaDevices?.addEventListener('devicechange', refreshDevices);
    return () => navigator.mediaDevices?.removeEventListener('devicechange', refreshDevices);
  }, [refreshDevices]);

  useEffect(() => {
    if (!recordingKey) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      onChange({ ...settings, pttKeybind: e.code });
      setRecordingKey(false);
    };
    const onMouse = (e: MouseEvent) => {
      if (e.button < 1) return;
      const code = mouseButtonToPttCode(e.button);
      if (!code) return;
      e.preventDefault();
      onChange({ ...settings, pttKeybind: code });
      setRecordingKey(false);
    };
    window.addEventListener('keydown', onKey, { capture: true });
    window.addEventListener('mousedown', onMouse, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKey, { capture: true } as EventListenerOptions);
      window.removeEventListener('mousedown', onMouse, { capture: true } as EventListenerOptions);
    };
  }, [recordingKey, onChange, settings]);

  const stopMicTest = useCallback(() => {
    if (testRafRef.current !== null) cancelAnimationFrame(testRafRef.current);
    testRafRef.current = null;
    testStreamRef.current?.getTracks().forEach((t) => t.stop());
    testStreamRef.current = null;
    void testCtxRef.current?.close();
    testCtxRef.current = null;
    setMicTesting(false);
    setMicLevel(0);
  }, []);

  const stopCamPreview = useCallback(() => {
    camStreamRef.current?.getTracks().forEach((t) => t.stop());
    camStreamRef.current = null;
    if (videoPreviewRef.current) videoPreviewRef.current.srcObject = null;
    setCamPreview(false);
  }, []);

  useEffect(() => {
    if (!camPreview || !videoPreviewRef.current || !camStreamRef.current) return;
    videoPreviewRef.current.srcObject = camStreamRef.current;
    void videoPreviewRef.current.play().catch(() => undefined);
  }, [camPreview]);

  const runCamPreview = async () => {
    if (camPreview) {
      stopCamPreview();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraintsForDevice(settings.videoDeviceId),
        audio: false,
      });
      await refreshDevices();
      camStreamRef.current = stream;
      setCamPreview(true);
    } catch {
      stopCamPreview();
    }
  };

  useEffect(() => () => {
    stopMicTest();
    stopCamPreview();
  }, [stopMicTest, stopCamPreview]);

  const runMicTest = async () => {
    if (micTesting) {
      stopMicTest();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: mediaConstraintsForProfile(settings, settings.inputDeviceId),
      });
      await refreshDevices();
      const ctx = new AudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const gain = ctx.createGain();
      gain.gain.value = voicePercentToGain(settings.inputVolume);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      source.connect(gain);
      const dest = ctx.createMediaStreamDestination();
      gain.connect(dest);
      const monitor = new Audio();
      monitor.srcObject = dest.stream;
      monitor.volume = Math.min(1, voicePercentToGain(settings.outputVolume));
      if (settings.outputDeviceId !== 'default' && 'setSinkId' in monitor) {
        try {
          await (monitor as HTMLAudioElement & { setSinkId: (id: string) => Promise<void> })
            .setSinkId(settings.outputDeviceId);
        } catch { /* noop */ }
      }
      void monitor.play().catch(() => undefined);
      testStreamRef.current = stream;
      testCtxRef.current = ctx;
      setMicTesting(true);
      const buf = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteFrequencyData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i];
        setMicLevel(Math.min(1, sum / (buf.length * 180)));
        testRafRef.current = requestAnimationFrame(tick);
      };
      testRafRef.current = requestAnimationFrame(tick);
    } catch {
      stopMicTest();
    }
  };

  const segmentCount = 12;
  const litSegments = Math.round(micLevel * segmentCount);

  const profileCards: { key: VoiceSettings['inputProfile']; title: string; desc: string }[] = [
    { key: 'isolation', title: 'Isolamento de Voz', desc: 'Corte de ruído, eco e filtro passa-alta' },
    { key: 'studio', title: 'Estúdio', desc: 'Áudio puro, sem processamento' },
    { key: 'custom', title: 'Personalizado', desc: 'Controles individuais abaixo' },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <DevicePicker
          label="Microfone"
          deviceId={settings.inputDeviceId}
          devices={inputs}
          onChange={(inputDeviceId) => onChange({ ...settings, inputDeviceId })}
        />
        <DevicePicker
          label="Saída de Áudio (Alto-falante)"
          deviceId={settings.outputDeviceId}
          devices={outputs}
          onChange={(outputDeviceId) => onChange({ ...settings, outputDeviceId })}
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <PercentSlider
          label="Volume do Microfone"
          value={settings.inputVolume}
          max={200}
          onChange={(inputVolume) => onChange({ ...settings, inputVolume })}
        />
        <PercentSlider
          label="Volume de Saída"
          value={settings.outputVolume}
          max={200}
          onChange={(outputVolume) => onChange({ ...settings, outputVolume })}
        />
      </div>

      <div className="flex flex-col gap-2 p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
        <button type="button" onClick={() => void runMicTest()} className="flex items-center gap-2 text-sm font-medium text-on-surface cursor-pointer">
          <span className="material-symbols-outlined text-[18px] text-primary">{micTesting ? 'stop_circle' : 'mic'}</span>
          {micTesting ? 'Parar teste' : 'Testar Mic'}
        </button>
        <div className="flex gap-1 mt-1">
          {Array.from({ length: segmentCount }, (_, i) => (
            <div
              key={i}
              className={`h-6 flex-1 rounded-sm ${i < litSegments ? 'bg-emerald-400' : 'bg-surface-container-high'}`}
            />
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-2 pt-1">
        <span className="font-label-md text-[11px] font-bold uppercase tracking-wider text-outline">Vídeo / Webcam</span>
        <DevicePicker
          label="Câmera"
          deviceId={settings.videoDeviceId}
          devices={cameras}
          onChange={(videoDeviceId) => onChange({ ...settings, videoDeviceId })}
        />
        <div className="flex flex-col gap-2 p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
          <button
            type="button"
            onClick={() => void runCamPreview()}
            className="flex items-center gap-2 text-sm font-medium text-on-surface cursor-pointer"
          >
            <span className="material-symbols-outlined text-[18px] text-primary">{camPreview ? 'stop_circle' : 'videocam'}</span>
            {camPreview ? 'Parar prévia' : 'Testar Câmera'}
          </button>
          <div className="aspect-video w-full rounded-xl overflow-hidden bg-[#111318] border border-outline-variant/30">
            {camPreview ? (
              <video
                ref={videoPreviewRef}
                autoPlay
                playsInline
                muted
                className="w-full h-full object-cover -scale-x-100"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-on-surface-variant text-xs">
                Prévia da câmera aparece aqui
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <span className="font-label-md text-[11px] font-bold uppercase tracking-wider text-outline">Perfil de Entrada</span>
        <div className="grid gap-2">
          {profileCards.map((opt) => {
            const active = settings.inputProfile === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => onChange({ ...settings, inputProfile: opt.key })}
                className={`flex flex-col items-start px-3.5 py-2.5 rounded-xl text-left transition-all cursor-pointer ${
                  active
                    ? 'bg-primary/10 border-2 border-primary'
                    : 'bg-surface-container border border-transparent hover:border-outline-variant'
                }`}
              >
                <span className={`font-body-md text-body-md font-medium ${active ? 'text-primary' : 'text-on-surface'}`}>{opt.title}</span>
                <span className="text-[11px] pt-0.5 text-on-surface-variant">{opt.desc}</span>
              </button>
            );
          })}
        </div>
        {settings.inputProfile === 'custom' && (
          <div className="grid gap-2 pl-1">
            <ToggleRow label="Supressão de Ruído" checked={settings.customNoiseSuppression} onChange={(customNoiseSuppression) => onChange({ ...settings, customNoiseSuppression })} />
            <ToggleRow label="Cancelamento de Eco" checked={settings.customEchoCancellation} onChange={(customEchoCancellation) => onChange({ ...settings, customEchoCancellation })} />
            <ToggleRow label="Controle Automático de Ganho" checked={settings.customAutoGainControl} onChange={(customAutoGainControl) => onChange({ ...settings, customAutoGainControl })} />
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2 p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
        <span className="font-label-md text-[11px] font-bold uppercase tracking-wider text-outline">Push to Talk</span>
        <ToggleRow label="Ativar PTT" checked={settings.pttEnabled} onChange={(pttEnabled) => onChange({ ...settings, pttEnabled })} />
        <ToggleRow
          label="Manter ícone do microfone aberto"
          checked={settings.pttKeepMicIconOpen}
          onChange={(pttKeepMicIconOpen) => onChange({ ...settings, pttKeepMicIconOpen })}
        />
        <button
          type="button"
          onClick={() => setRecordingKey(true)}
          className={`w-full py-2 rounded-lg border text-sm font-medium cursor-pointer ${
            recordingKey ? 'border-emerald-400 text-emerald-300 bg-emerald-500/10' : 'border-outline-variant/40 text-on-surface hover:bg-surface-container-high'
          }`}
        >
          {recordingKey ? 'Pressione uma tecla ou botão do mouse…' : `Atalho: ${formatPttKeybind(settings.pttKeybind)}`}
        </button>
        {isTauriDesktop() && globalShortcutForPttCode(settings.pttKeybind) ? (
          <p className="text-[11px] text-outline leading-snug">
            No app desktop o atalho também funciona com a janela fora de foco (jogando). Nesse caso o
            Windows reserva a tecla e ela não chega ao jogo; prefira uma tecla que você não usa, como F8.
          </p>
        ) : null}
        <PercentSlider
          label="Atraso ao Soltar"
          value={settings.pttReleaseDelayMs}
          max={1000}
          onChange={(pttReleaseDelayMs) => onChange({ ...settings, pttReleaseDelayMs })}
        />
      </div>

      <button
        type="button"
        onClick={() => setAdvancedOpen((o) => !o)}
        className="flex items-center justify-between w-full py-2 text-left text-[11px] font-bold uppercase tracking-wider text-outline cursor-pointer"
      >
        Configurações Avançadas de Voz
        <span className="material-symbols-outlined text-[18px]">{advancedOpen ? 'expand_less' : 'expand_more'}</span>
      </button>
      {advancedOpen && (
        <div className="flex flex-col gap-2 pl-1">
          <PercentSlider
            label="Intensidade da Atenuação (Ducking)"
            value={settings.attenuationStrength}
            max={100}
            onChange={(attenuationStrength) => onChange({ ...settings, attenuationStrength })}
          />
          <ToggleRow
            label="Quando eu falo"
            checked={settings.attenuateWhenISpeak}
            onChange={(attenuateWhenISpeak) => onChange({ ...settings, attenuateWhenISpeak })}
          />
          <ToggleRow
            label="Quando outros falam"
            checked={settings.attenuateWhenOthersSpeak}
            onChange={(attenuateWhenOthersSpeak) => onChange({ ...settings, attenuateWhenOthersSpeak })}
          />
        </div>
      )}
    </div>
  );
}