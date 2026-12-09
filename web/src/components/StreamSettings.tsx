import { useEffect, useState } from 'react';
import { m } from 'motion/react';
import type { AudioMode } from '../lib/diagnostics/audio';
import { clampBrowserStreamPreset } from '../lib/desktopPrompt';
import { isTauriDesktop } from '../lib/utils';
import { loadSettings, type BotecaoSettings } from './SettingsModal';
import Icon from './ui/Icon';
import { AppTitlebar } from './ui/AppWindowControls';
export interface StreamConfig {
  resolution: '2160' | '1080' | '720' | '480';
  frameRate: 60 | 30 | 15 | 5;
  audio: boolean;
  audioMode: AudioMode;
  audience?: 'room' | 'channel';
}

/** Taxas de quadros aceitas pelo encoder. */
export type StreamFrameRate = 30 | 60 | 15 | 5;

const AUDIO_MODES: { value: AudioMode; label: string; desc: string }[] = [
  { value: 'off', label: 'Sem áudio', desc: 'Só vídeo.' },
  { value: 'source', label: 'Áudio da aba ou janela', desc: 'Padrão. Som só da guia ou do programa compartilhado, quando o navegador isola. Tela inteira sai sem áudio.' },
  { value: 'system', label: 'Áudio de todo o Windows', desc: 'Tela inteira ou janela. Leva todo o som do Windows.' },
];

/** Lista de resoluções — reutilizada pelo ResolutionControl (troca durante a live). */
export const RESOLUTIONS = [
  { value: '2160', label: '4K', desc: '2160p' },
  { value: '1080', label: 'Full HD', desc: '1080p' },
  { value: '720', label: 'HD', desc: '720p' },
  { value: '480', label: 'SD', desc: '480p' },
] as const;

/** Taxas de quadros — reusada pela barra do streamer (troca durante a live). */
export const FRAMERATES = [
  { value: 60, label: '60 FPS', desc: 'Máximo' },
  { value: 30, label: '30 FPS', desc: 'Fluido' },
  { value: 15, label: '15 FPS', desc: 'Moderado' },
  { value: 5, label: '5 FPS', desc: 'Slides' },
] as const;

/** Map SettingsModal resolution format to StreamConfig format */
function settingsResToStreamRes(res: BotecaoSettings['resolution']): StreamConfig['resolution'] {
  return res.replace('p', '') as StreamConfig['resolution'];
}

interface StreamSettingsProps {
  onStart: (config: StreamConfig) => void;
  onCancel: () => void;
  skipEntrance?: boolean;
  externalTransition?: boolean;
  /** Sem relay desktop: o preset não passa de 720p / 30 fps. */
  qualityLimited?: boolean;
}

export default function StreamSettings({ onStart, onCancel, qualityLimited = false, skipEntrance = false, externalTransition = false }: StreamSettingsProps) {
  const [closing, setClosing] = useState(false);
  const desktop = isTauriDesktop();
  const saved = loadSettings();
  const savedRes = settingsResToStreamRes(saved.resolution);
  const initial = desktop
    ? { resolution: savedRes, frameRate: saved.fps as StreamConfig['frameRate'] }
    : clampBrowserStreamPreset(savedRes, saved.fps, qualityLimited);
  const [resolution, setResolution] = useState<StreamConfig['resolution']>(initial.resolution);
  const [frameRate, setFrameRate] = useState<StreamConfig['frameRate']>(initial.frameRate);
  const [audioMode, setAudioMode] = useState<AudioMode>(saved.audioMode);
  const [audience, setAudience] = useState<'room' | 'channel'>('room');
  const resolutions = desktop
    ? RESOLUTIONS
    : qualityLimited
      ? RESOLUTIONS.filter((item) => item.value === '720' || item.value === '480')
      : RESOLUTIONS.filter((item) => item.value !== '2160');
  const framerates = desktop ? FRAMERATES : FRAMERATES.filter((item) => item.value !== 60);
  const requestClose = () => {
    if (externalTransition) onCancel();
    else setClosing(true);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !closing) requestClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closing, externalTransition, onCancel]);

  useEffect(() => {
    if (desktop) return;
    const capped = clampBrowserStreamPreset(resolution, frameRate, qualityLimited);
    if (capped.resolution !== resolution) setResolution(capped.resolution);
    if (capped.frameRate !== frameRate) setFrameRate(capped.frameRate);
  }, [desktop, qualityLimited, resolution, frameRate]);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <m.div
        initial={skipEntrance ? false : { opacity: 0, scale: 0.93, y: 14 }}
        animate={closing ? { opacity: 0, scale: 0.96, y: 8 } : { opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 8 }}
        transition={{ type: 'spring', stiffness: 360, damping: 28 }}
        onAnimationComplete={() => { if (closing && !externalTransition) onCancel(); }}
        className="bg-surface-container border border-outline-variant/30 rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto mx-4 p-5 shadow-modal"
      >
        {/* Header */}
        <AppTitlebar onClose={requestClose} className="mb-4">
          <div className="w-9 h-9 rounded-xl bg-primary/10 border border-primary/30 flex items-center justify-center">
            <Icon name="screen_share" size={20} className="text-primary" />
          </div>
          <div>
            <h2 className="text-callout font-sans font-semibold text-on-surface">Configurar transmissão</h2>
            <p className="text-outline font-body text-label">Ajuste antes de compartilhar sua tela</p>
          </div>
        </AppTitlebar>

        {/* Resolution */}
        <div className="mb-4">
          <label className="block text-label font-body font-semibold text-on-surface-variant uppercase tracking-wider mb-2">
            Resolução
          </label>
          <div className={`grid gap-2 ${desktop ? 'grid-cols-4' : qualityLimited ? 'grid-cols-2' : 'grid-cols-3'}`}>
            {resolutions.map((r) => (
              <button
                key={r.value}
                onClick={() => setResolution(r.value)}
                className={`px-2 py-3 rounded-xl border text-center transition-[background-color,border-color,transform] duration-fast ease-out hover:-translate-y-px active:scale-[0.98] cursor-pointer ${
 resolution === r.value
 ? 'border-primary bg-primary/10 text-primary'
 : 'border-outline-variant/20 bg-surface-container-high/40 text-on-surface hover:bg-surface-container-high hover:border-outline-variant/40'
 }`}
              >
                <span className="block text-body font-sans font-semibold">{r.label}</span>
                <span className="block text-micro font-body opacity-60 mt-0.5">{r.desc}</span>
              </button>
            ))}
          </div>
          {qualityLimited && (
            <p className="mt-2 text-caption leading-snug text-outline">
              Sem app desktop na sala, o navegador fica em até 720p / 30 fps.
            </p>
          )}
        </div>

        {/* Frame rate */}
        <div className="mb-4">
          <label className="block text-label font-body font-semibold text-on-surface-variant uppercase tracking-wider mb-2">
            Taxa de quadros
          </label>
          <div className={`grid gap-2 ${desktop ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
            {framerates.map((f) => (
              <button
                key={f.value}
                onClick={() => setFrameRate(f.value)}
                className={`px-2 py-3 rounded-xl border text-center transition-[background-color,border-color,transform] duration-fast ease-out hover:-translate-y-px active:scale-[0.98] cursor-pointer ${
 frameRate === f.value
 ? 'border-primary bg-primary/10 text-primary'
 : 'border-outline-variant/20 bg-surface-container-high/40 text-on-surface hover:bg-surface-container-high hover:border-outline-variant/40'
 }`}
              >
                <span className="block text-body font-sans font-semibold">{f.label}</span>
                <span className="block text-micro font-body opacity-60 mt-0.5">{f.desc}</span>
              </button>
            ))}
          </div>
          {!desktop && (
            <p className="mt-2 text-caption leading-snug text-outline">
              4K e 60 FPS estão disponíveis no App Desktop (Windows).
            </p>
          )}
        </div>

        <div className="mb-5">
          <span className="mb-2 block text-label font-body font-semibold uppercase tracking-wider text-on-surface-variant">Quem assiste</span>
          <div className="grid grid-cols-2 gap-2">
            {([
              ['room', 'Toda a sala'],
              ['channel', 'Só este canal'],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setAudience(value)}
                className={`rounded-xl border px-3 py-3 text-left text-body font-medium ${
                  audience === value
                    ? 'border-primary bg-primary/10 text-on-surface'
                    : 'border-outline-variant/20 bg-surface-container-high/40 text-on-surface-variant hover:bg-surface-container-high'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-caption leading-snug text-outline">Quem está em outro canal não vê a transmissão nem a prévia.</p>
        </div>

        <div className="mb-5 flex flex-col gap-2">
          <span className="text-caption font-bold uppercase tracking-wider text-outline">Áudio</span>
          {AUDIO_MODES.map((opt) => {
            const active = audioMode === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setAudioMode(opt.value)}
                className={`flex flex-col items-start w-full px-3 py-3 rounded-xl text-left transition-[background-color,border-color,transform] duration-fast ease-out hover:-translate-y-px active:scale-[0.98] cursor-pointer ${
 active
 ? 'border-2 border-primary bg-primary/10 animate-select-pop'
 : 'border-2 border-outline-variant/20 bg-surface-container-high/40 hover:bg-surface-container-high'
 }`}
              >
                <span className="block text-body font-body font-medium text-on-surface">{opt.label}</span>
                <span className="block text-caption font-body text-outline">{opt.desc}</span>
              </button>
            );
          })}
          <p className="text-caption leading-snug text-outline">
            Aba: marque “Compartilhar áudio da guia”. Janela: sai o som só do programa se o navegador isolar; senão o vídeo sai sem áudio. O som de todo o Windows só vai no modo separado.
          </p>
        </div>

        {/* Action buttons */}
        <div className="flex gap-3">
          <button
            onClick={requestClose}
            className="flex-1 px-4 py-3 rounded-xl border border-outline-variant/20 text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition text-body font-body font-medium cursor-pointer"
          >
            Cancelar
          </button>
          <button
            onClick={() => {
              const capped = desktop
                ? { resolution, frameRate }
                : clampBrowserStreamPreset(resolution, frameRate, qualityLimited);
              onStart({ resolution: capped.resolution, frameRate: capped.frameRate, audio: audioMode !== 'off', audioMode, audience });
            }}
            className="flex-1 px-4 py-3 rounded-xl bg-primary hover:bg-primary-container text-on-primary-container transition text-body font-body font-semibold cursor-pointer "
          >
            Compartilhar
          </button>
        </div>
      </m.div>
    </div>
  );
}
