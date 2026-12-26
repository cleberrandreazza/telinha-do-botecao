import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_PTT_KEYBIND,
  applyCamAdjust,
  CAM_RESOLUTIONS,
  formatPttKeybind,
  readCamCapabilities,
  type CamAdjust,
  type CamCapabilities,
  type CamFps,
  type CamRange,
  type CamResolution,
  mediaConstraintsForProfile,
  mouseButtonToPttCode,
  type VoiceSettings,
  restoredCamAdjust,
  videoConstraintsForDevice,
  withCamAdjust,
  withCamera,
  voicePercentToGain,
} from '../lib/voiceSettings';
import { globalShortcutForPttCode } from '../lib/globalPtt';
import { isTauriDesktop } from '../lib/utils';
import { volumeSliderTrackStyle } from '../lib/streamVolumeGraph';
import VolumeSlider from './ui/VolumeSlider';

import Icon from './ui/Icon';
import Button from './ui/Button';
import { FeedbackBanner } from './ui/FeedbackBanner';
import { currentDeviceSupport } from '../lib/deviceSupport';
import MicMeter, { levelFromRms, meterStatus } from './MicMeter';
import { switchKnobClass, switchTrackClass } from './ui/switchStyles';
interface VoiceSettingsTabProps {
  settings: VoiceSettings;
  onChange: (next: VoiceSettings) => void;
  /** 'voice' = microfone, saída, PTT; 'video' = webcam; 'all' = tudo junto. */
  part?: 'voice' | 'video' | 'all';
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
    <div className="flex flex-col gap-2">
      <div className="flex justify-between items-center">
        <span className="font-label-md text-caption font-bold uppercase tracking-wider text-outline">{label}</span>
        <span className="text-caption font-label-mono text-on-surface-variant">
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

/** Texto de erro de getUserMedia, em português claro. */
function mediaErrorText(cause: unknown, kind: 'mic' | 'cam'): string {
  const name = cause instanceof DOMException || cause instanceof Error ? cause.name : '';
  const thing = kind === 'mic' ? 'microfone' : 'câmera';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return `Sem permissão para usar o ${thing}. Libere o acesso nas permissões do app ou do navegador e tente de novo.`;
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return kind === 'mic'
      ? 'Nenhum microfone encontrado. Conecte um ou escolha outro dispositivo acima.'
      : 'Nenhuma câmera encontrada. Conecte uma ou escolha outro dispositivo acima.';
  }
  if (name === 'NotReadableError' || name === 'AbortError') {
    return `O ${thing} está em uso por outro programa. Feche-o e tente de novo.`;
  }
  return `Não foi possível acessar o ${thing}.`;
}

/** Cabeçalho comum dos cards de teste: ícone e título à esquerda, ao vivo e Testar/Parar à direita. */
function SegmentedRow<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-body text-on-surface">{label}</span>
      <div role="radiogroup" aria-label={label} className="flex gap-1 p-0.5 rounded-lg bg-surface-container-high">
        {options.map((opt) => {
          const active = opt.value === value;
          return (
            <button
              key={String(opt.value)}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onChange(opt.value)}
              className={`h-7 min-w-[52px] px-3 rounded-md text-label font-semibold cursor-pointer transition-[background-color,color] duration-quick ease-out ${
                active ? 'bg-primary-container text-on-primary' : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function CamSlider({
  label,
  range,
  value,
  onChange,
}: {
  label: string;
  range: CamRange;
  value: number;
  onChange: (v: number) => void;
}) {
  const id = `cam-${label}`;
  const pct = Math.round(((value - range.min) / (range.max - range.min)) * 100);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex justify-between items-center">
        <label htmlFor={id} className="text-body text-on-surface">{label}</label>
        <span className="text-caption font-label-mono text-on-surface-variant">{pct}%</span>
      </div>
      <input
        id={id}
        type="range"
        min={range.min}
        max={range.max}
        step={range.step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full h-1.5 rounded-full appearance-none cursor-pointer"
        style={{ background: volumeSliderTrackStyle(pct / 100, 1) }}
      />
    </div>
  );
}

function TestCardHeader({
  icon,
  title,
  live,
  busy,
  onToggle,
}: {
  icon: string;
  title: string;
  live: boolean;
  busy: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 min-h-9">
      <div className="flex items-center gap-2 min-w-0 text-body font-medium text-on-surface">
        <Icon name={icon} size={18} className="text-primary" />
        <span className="truncate">{title}</span>
      </div>
      <div className="flex items-center gap-3 shrink-0">
        {live && (
          <span className="flex items-center gap-2 text-caption font-semibold uppercase tracking-wider text-red-300">
            <span className="relative flex h-2 w-2" aria-hidden>
              <span className="absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-60 animate-ping motion-reduce:animate-none" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-red-400" />
            </span>
            Ao vivo
          </span>
        )}
        <Button
          size="sm"
          variant={live ? 'danger' : 'secondary'}
          icon={live ? 'stop_circle' : 'play_arrow'}
          loading={busy}
          onClick={onToggle}
          className="min-w-[88px]"
        >
          {live ? 'Parar' : 'Testar'}
        </Button>
      </div>
    </div>
  );
}

function TestError({ text }: { text: string }) {
  return <FeedbackBanner tone="error" message={text} />;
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
    <div ref={rootRef} className="relative flex flex-col gap-2 min-w-0">
      <span className="font-label-md text-caption font-bold uppercase tracking-wider text-outline">{label}</span>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-2 bg-surface-container border border-surface-container-high hover:border-outline-variant focus:border-primary rounded-xl px-3 py-3 text-body text-on-surface transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary/30"
      >
        <span className="truncate text-left">{deviceLabel(deviceId, devices)}</span>
        <Icon
          name="expand_more"
          size={20}
          className={`text-on-surface-variant transition-transform duration-fast ease-out ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open && (
        <ul
          role="listbox"
          className="absolute left-0 right-0 top-[calc(100%+6px)] z-50 max-h-56 overflow-y-auto rounded-xl bg-surface border border-line shadow-modal p-1 flex flex-col gap-0.5"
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
                  className={`w-full px-3 py-2 rounded-lg text-left text-body flex items-center justify-between gap-2 cursor-pointer transition-colors ${
 active
 ? 'bg-primary/15 text-primary font-medium'
 : 'text-on-surface hover:bg-surface-container-high'
 }`}
                >
                  <span className="truncate">{opt.name}</span>
                  {active && (
                    <Icon name="check" size={18} className="shrink-0" />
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
      <span className="text-body text-on-surface">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={switchTrackClass(checked)}
      >
        <span className={switchKnobClass(checked)} />
      </button>
    </div>
  );
}

export default function VoiceSettingsTab({ settings, onChange, part = 'all' }: VoiceSettingsTabProps) {
  const showVoice = part !== 'video';
  const showVideo = part !== 'voice';
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [recordingKey, setRecordingKey] = useState(false);
  const [micTesting, setMicTesting] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [camPreview, setCamPreview] = useState(false);
  const [micBusy, setMicBusy] = useState(false);
  const [camBusy, setCamBusy] = useState(false);
  const [camCaps, setCamCaps] = useState<CamCapabilities>({});
  const [camCurrent, setCamCurrent] = useState<{ brightness?: number; contrast?: number; zoom?: number; focusMode?: string }>({});
  const [micError, setMicError] = useState<string | null>(null);
  const [camError, setCamError] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // Push to Talk depende de teclado ou mouse: sem ponteiro fino (celular/tablet) o bloco some.
  /** Esconde o que este navegador não oferece (microfone, câmera, escolher a saída). */
  const [support] = useState(currentDeviceSupport);
  const [finePointer, setFinePointer] = useState(() =>
    typeof window === 'undefined' || typeof window.matchMedia !== 'function'
      ? true
      : window.matchMedia('(any-pointer: fine)').matches,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(any-pointer: fine)');
    const update = () => setFinePointer(media.matches);
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);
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
      // Esc cancela e mantém o atalho atual.
      if (e.code === 'Escape') {
        setRecordingKey(false);
        return;
      }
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

  const runCamPreview = async (restart = false) => {
    if (camPreview && !restart) {
      stopCamPreview();
      return;
    }
    if (restart) stopCamPreview();
    setCamError(null);
    setCamBusy(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraintsForDevice(settings.videoDeviceId, settings),
        audio: false,
      });
      await refreshDevices();
      const track = stream.getVideoTracks()[0];
      await applyCamAdjust(track, settings.camAdjust);
      setCamCaps(readCamCapabilities(track));
      setCamCurrent(track?.getSettings() as typeof camCurrent ?? {});
      camStreamRef.current = stream;
      setCamPreview(true);
    } catch (cause) {
      stopCamPreview();
      setCamError(mediaErrorText(cause, 'cam'));
    } finally {
      setCamBusy(false);
    }
  };

  // Trocar câmera, resolução ou quadros com a prévia ligada reabre a câmera já com o novo valor.
  const camQualityKey = `${settings.videoDeviceId}/${settings.camResolution}/${settings.camFps}`;
  const camQualityRef = useRef(camQualityKey);
  useEffect(() => {
    if (camQualityRef.current === camQualityKey) return;
    camQualityRef.current = camQualityKey;
    if (camStreamRef.current) void runCamPreview(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camQualityKey]);

  const setCamAdjust = (patch: Partial<CamAdjust>) => {
    const { focusMode, ...current } = camCurrent;
    onChange(withCamAdjust(settings, patch, { ...current, autoFocus: focusMode ? focusMode !== 'manual' : undefined }));
    void applyCamAdjust(camStreamRef.current?.getVideoTracks()[0], patch);
  };

  const camRestored = restoredCamAdjust(settings, camCaps);
  const camAdjusted = (Object.keys(settings.camAdjust) as (keyof CamAdjust)[]).some((key) => settings.camAdjust[key] !== camRestored[key]);
  // Os valores originais ficam salvos: só esquecer os ajustes deixava a câmera como estava.
  const restoreCam = () => {
    onChange({ ...settings, camAdjust: camRestored });
    void applyCamAdjust(camStreamRef.current?.getVideoTracks()[0], camRestored);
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
    setMicError(null);
    setMicBusy(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: mediaConstraintsForProfile(settings, settings.inputDeviceId),
      });
      await refreshDevices();
      const ctx = new AudioContext({ latencyHint: 'interactive' });
      // Criado depois de aguardas: o navegador pode deixá-lo suspenso (sem áudio e sem nível).
      await ctx.resume().catch(() => undefined);
      const source = ctx.createMediaStreamSource(stream);
      const gain = ctx.createGain();
      gain.gain.value = voicePercentToGain(settings.inputVolume);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      source.connect(gain);
      // Retorno direto no grafo de áudio (sem <audio> + MediaStream no meio, que picota
      // quando a interface repinta). Só o volume de saída, limitado a 100%.
      const out = ctx.createGain();
      out.gain.value = Math.min(1, voicePercentToGain(settings.outputVolume));
      gain.connect(out);
      out.connect(ctx.destination);
      const ctxWithSink = ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
      if (settings.outputDeviceId !== 'default' && typeof ctxWithSink.setSinkId === 'function') {
        try { await ctxWithSink.setSinkId(settings.outputDeviceId); } catch { /* noop */ }
      }
      testStreamRef.current = stream;
      testCtxRef.current = ctx;
      setMicTesting(true);
      const buf = new Float32Array(analyser.fftSize);
      let lastPaint = 0;
      let shown = -1;
      const track = stream.getAudioTracks()[0];
      // O Windows pode desligar o microfone (troca de dispositivo, outro programa com uso
      // exclusivo): o teste para e avisa, em vez de deixar a barra parada.
      track?.addEventListener('ended', () => {
        if (testStreamRef.current !== stream) return;
        stopMicTest();
        setMicError('O microfone parou de enviar áudio. Confira o dispositivo e teste de novo.');
      });
      let lastResume = 0;
      const tick = (now: number) => {
        // ~30 quadros por segundo, e só repinta se o nível mudou: não disputa a thread de áudio.
        if (now - lastPaint >= 33) {
          lastPaint = now;
          // Áudio suspenso pelo sistema (o analisador só devolve zero): retoma, no máximo 1x/s.
          if (ctx.state !== 'running' && ctx.state !== 'closed' && now - lastResume > 1000) {
            lastResume = now;
            void ctx.resume().catch(() => undefined);
          }
          analyser.getFloatTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
          const level = levelFromRms(Math.sqrt(sum / buf.length));
          if (Math.abs(level - shown) > 0.004) {
            shown = level;
            setMicLevel(level);
          }
        }
        testRafRef.current = requestAnimationFrame(tick);
      };
      testRafRef.current = requestAnimationFrame(tick);
    } catch (cause) {
      stopMicTest();
      setMicError(mediaErrorText(cause, 'mic'));
    } finally {
      setMicBusy(false);
    }
  };

  const micStatus = meterStatus(micLevel, micTesting, settings.sensitivityAuto ? null : settings.sensitivityThreshold);

  const profileCards: { key: VoiceSettings['inputProfile']; title: string; desc: string }[] = [
    { key: 'isolation', title: 'Isolamento de Voz', desc: 'Corta ruído e eco, com ganho automático' },
    { key: 'studio', title: 'Estúdio', desc: 'Áudio puro, sem processamento' },
    { key: 'custom', title: 'Personalizado', desc: 'Controles individuais abaixo' },
  ];

  return (
    <div className="flex flex-col gap-4">
      {showVoice && (
      <>
      {(support.mic || support.output) && <div data-setting="devices" className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {support.mic && <DevicePicker
          label="Microfone"
          deviceId={settings.inputDeviceId}
          devices={inputs}
          onChange={(inputDeviceId) => onChange({ ...settings, inputDeviceId })}
        />}
        {support.output && <DevicePicker
          label="Saída de Áudio (Alto-falante)"
          deviceId={settings.outputDeviceId}
          devices={outputs}
          onChange={(outputDeviceId) => onChange({ ...settings, outputDeviceId })}
        />}
      </div>}

      <div data-setting="volumes" className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {support.mic && <VolumeSlider
          layout="stack"
          label="Volume do Microfone"
          min={0}
          max={200}
          value={settings.inputVolume}
          onChange={(inputVolume) => onChange({ ...settings, inputVolume })}
        />}
        <VolumeSlider
          layout="stack"
          label="Volume de Saída"
          min={0}
          max={200}
          value={settings.outputVolume}
          onChange={(outputVolume) => onChange({ ...settings, outputVolume })}
        />
      </div>

      {support.mic && <div data-setting="mic-test" className="flex flex-col gap-3 p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
        <TestCardHeader
          icon="mic"
          title="Testar microfone"
          live={micTesting}
          busy={micBusy}
          onToggle={() => void runMicTest()}
        />
        <MicMeter
          level={micLevel}
          active={micTesting}
          threshold={settings.sensitivityAuto ? null : settings.sensitivityThreshold}
          onThresholdChange={(sensitivityThreshold) => onChange({ ...settings, sensitivityThreshold })}
        />
        {micError ? (
          <TestError text={micError} />
        ) : (
          <p className={`text-label leading-snug ${micStatus.tone}`}>
            {micTesting ? micStatus.text : 'Fale algo: a barra mostra o nível e você se ouve na saída escolhida.'}
          </p>
        )}
        <div className="flex flex-col gap-2 pt-3 border-t border-line-soft">
          <ToggleRow
            label="Ajustar sensibilidade automaticamente"
            checked={settings.sensitivityAuto}
            onChange={(sensitivityAuto) => onChange({ ...settings, sensitivityAuto })}
          />
          <p className="text-caption leading-snug text-on-surface-variant">
            {settings.sensitivityAuto
              ? 'O app acompanha o ruído da sala e só transmite quando você fala.'
              : 'Arraste o marcador na barra: só o som acima dele é transmitido. Com PTT ligado, a tecla manda.'}
          </p>
        </div>
      </div>}
      </>
      )}

      {showVideo && (
      <div data-setting="webcam" className="flex flex-col gap-2 pt-1">
        {part !== 'video' && <span className="font-label-md text-caption font-bold uppercase tracking-wider text-outline">Vídeo / Webcam</span>}
        <DevicePicker
          label="Câmera"
          deviceId={settings.videoDeviceId}
          devices={cameras}
          onChange={(videoDeviceId) => onChange(withCamera(settings, videoDeviceId))}
        />
        <div className="flex flex-col gap-3 p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
          <TestCardHeader
            icon="videocam"
            title="Testar câmera"
            live={camPreview}
            busy={camBusy}
            onToggle={() => void runCamPreview()}
          />
          <div className="relative aspect-video w-full rounded-xl overflow-hidden bg-surface border border-outline-variant/30">
            {camPreview ? (
              <>
                <video
                  ref={videoPreviewRef}
                  autoPlay
                  playsInline
                  muted
                  className={`w-full h-full object-cover animate-fade-in ${settings.camMirror ? '-scale-x-100' : ''}`}
                />
              </>
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center gap-2 px-6 text-center text-on-surface-variant text-label">
                <Icon name={camError ? 'videocam_off' : 'videocam'} size={28} className={camError ? 'text-red-300' : 'text-outline'} />
                <span>{camError ?? 'A prévia da câmera aparece aqui'}</span>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-3 pt-1">
            <SegmentedRow<CamResolution>
              label="Resolução"
              value={settings.camResolution}
              options={(Object.keys(CAM_RESOLUTIONS) as CamResolution[]).map((key) => ({ value: key, label: key }))}
              onChange={(camResolution) => onChange({ ...settings, camResolution })}
            />
            <SegmentedRow<CamFps>
              label="Quadros por segundo"
              value={settings.camFps}
              options={[{ value: 15, label: '15 fps' }, { value: 30, label: '30 fps' }]}
              onChange={(camFps) => onChange({ ...settings, camFps })}
            />
            <ToggleRow label="Espelhar minha câmera (só para você)" checked={settings.camMirror} onChange={(camMirror) => onChange({ ...settings, camMirror })} />
            {camPreview && camCaps.brightness && (
              <CamSlider
                label="Brilho"
                range={camCaps.brightness}
                value={settings.camAdjust.brightness ?? camCurrent.brightness ?? camCaps.brightness.min}
                onChange={(brightness) => setCamAdjust({ brightness })}
              />
            )}
            {camPreview && camCaps.contrast && (
              <CamSlider
                label="Contraste"
                range={camCaps.contrast}
                value={settings.camAdjust.contrast ?? camCurrent.contrast ?? camCaps.contrast.min}
                onChange={(contrast) => setCamAdjust({ contrast })}
              />
            )}
            {camPreview && camCaps.zoom && (
              <CamSlider
                label="Zoom"
                range={camCaps.zoom}
                value={settings.camAdjust.zoom ?? camCurrent.zoom ?? camCaps.zoom.min}
                onChange={(zoom) => setCamAdjust({ zoom })}
              />
            )}
            {camPreview && camCaps.focus && (
              <ToggleRow
                label="Foco automático"
                checked={settings.camAdjust.autoFocus ?? camCurrent.focusMode !== 'manual'}
                onChange={(autoFocus) => setCamAdjust({ autoFocus })}
              />
            )}
            {camPreview && camAdjusted && (
              <button
                type="button"
                onClick={restoreCam}
                className="self-start text-label font-semibold text-primary cursor-pointer hover:underline"
              >
                Restaurar ajustes da câmera
              </button>
            )}
            {!camPreview && (
              <span className="text-caption text-on-surface-variant">
                Ligue a prévia para ver os ajustes que a sua câmera aceita (brilho, contraste, zoom e foco). Resolução e quadros valem também para a câmera na sala.
              </span>
            )}
          </div>
        </div>
      </div>
      )}

      {showVoice && (
      <>
      {support.mic && <div data-setting="input-profile" className="flex flex-col gap-2">
        <span className="font-label-md text-caption font-bold uppercase tracking-wider text-outline">Perfil de Entrada</span>
        <div className="grid gap-2">
          {profileCards.map((opt) => {
            const active = settings.inputProfile === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => onChange({ ...settings, inputProfile: opt.key })}
                className={`flex flex-col items-start px-3 py-3 rounded-xl text-left transition-[background-color,border-color,transform] duration-fast ease-out hover:-translate-y-px active:scale-[0.98] cursor-pointer ${
 active
 ? 'bg-primary/10 border-2 border-primary animate-select-pop'
 : 'bg-surface-container border-2 border-transparent hover:border-outline-variant'
 }`}
              >
                <span className={`font-body-md text-body font-medium ${active ? 'text-primary' : 'text-on-surface'}`}>{opt.title}</span>
                <span className="text-caption pt-0.5 text-on-surface-variant">{opt.desc}</span>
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
      </div>}

      {support.mic && (finePointer || settings.pttEnabled) && <div data-setting="ptt" className="flex flex-col gap-2 p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
        <span className="font-label-md text-caption font-bold uppercase tracking-wider text-outline">Push to Talk</span>
        {finePointer ? (
          <>
            <ToggleRow label="Ativar PTT" checked={settings.pttEnabled} onChange={(pttEnabled) => onChange({ ...settings, pttEnabled })} />
            <ToggleRow
              label="Manter ícone do microfone aberto"
              checked={settings.pttKeepMicIconOpen}
              onChange={(pttKeepMicIconOpen) => onChange({ ...settings, pttKeepMicIconOpen })}
            />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setRecordingKey((recording) => !recording)}
                aria-live="polite"
                className={`flex-1 min-w-0 h-10 rounded-lg border text-body font-medium cursor-pointer transition-colors duration-quick ease-out ${
 recordingKey ? 'border-primary text-primary bg-primary-container/10' : 'border-outline-variant/40 text-on-surface hover:bg-surface-container-high'
 }`}
              >
                {recordingKey ? 'Pressione uma tecla ou botão do mouse…' : `Atalho: ${formatPttKeybind(settings.pttKeybind)}`}
              </button>
              {recordingKey ? (
                <Button size="sm" variant="ghost" onClick={() => setRecordingKey(false)} className="shrink-0">Cancelar (Esc)</Button>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={settings.pttKeybind === DEFAULT_PTT_KEYBIND}
                  onClick={() => onChange({ ...settings, pttKeybind: DEFAULT_PTT_KEYBIND })}
                  className="shrink-0"
                >
                  Restaurar padrão ({formatPttKeybind(DEFAULT_PTT_KEYBIND)})
                </Button>
              )}
            </div>
            {isTauriDesktop() && globalShortcutForPttCode(settings.pttKeybind) ? (
              <p className="text-caption text-outline leading-snug">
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
          </>
        ) : (
          <>
            {/* Só chega aqui quem já tinha o PTT ligado: fica o interruptor para poder desligar. */}
            <p className="text-caption text-on-surface-variant leading-snug">
              Push to Talk precisa de teclado ou mouse. No celular, use o botão do microfone.
            </p>
            <ToggleRow label="Ativar PTT" checked={settings.pttEnabled} onChange={(pttEnabled) => onChange({ ...settings, pttEnabled })} />
          </>
        )}
      </div>}

      <button
        type="button"
        onClick={() => setAdvancedOpen((o) => !o)}
        className="flex items-center justify-between w-full py-2 text-left text-caption font-bold uppercase tracking-wider text-outline cursor-pointer"
      >
        Configurações Avançadas de Voz
        <Icon name={advancedOpen ? 'expand_less' : 'expand_more'} size={18} />
      </button>
      {advancedOpen && (
        <div className="flex flex-col gap-2 pl-1">
          <PercentSlider
            label="Intensidade da Atenuação (Ducking)"
            value={settings.attenuationStrength}
            max={100}
            onChange={(attenuationStrength) => onChange({ ...settings, attenuationStrength })}
          />
          {support.mic && <ToggleRow
            label="Quando eu falo"
            checked={settings.attenuateWhenISpeak}
            onChange={(attenuateWhenISpeak) => onChange({ ...settings, attenuateWhenISpeak })}
          />}
          <ToggleRow
            label="Quando outros falam"
            checked={settings.attenuateWhenOthersSpeak}
            onChange={(attenuateWhenOthersSpeak) => onChange({ ...settings, attenuateWhenOthersSpeak })}
          />
        </div>
      )}
      </>
      )}
    </div>
  );
}