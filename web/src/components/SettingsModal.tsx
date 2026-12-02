import { useMemo, useState } from 'react';
import DiscordAdminNotice from './DiscordAdminNotice';
import VoiceSettingsTab from './VoiceSettingsTab';
import { loadVoiceSettings, saveVoiceSettings, type VoiceSettings } from '../lib/voiceSettings';
import { loadProfile, saveProfile } from '../lib/profile';
import AvatarPicker from './AvatarPicker';
import { migrateAudioMode, type AudioMode } from '../lib/diagnostics/audio';
import { nativeStreamEnabled, nativeStreamToStore } from '../lib/nativeStreamSetting';
import { resolveEventSounds, setSoundsEnabled } from '../lib/sounds';
import { NATIVE_BETA_RESOLUTIONS, normalizeSettingsForSave } from '../lib/settingsModalEnv';
import { isTauriDesktop } from '../lib/utils';
const STORAGE_KEY = 'botecao-settings';

export interface BotecaoSettings {
  displayName: string;
  avatarUrl: string | null;
  resolution: '2160p' | '1080p' | '720p' | '480p';
  fps: 60 | 30 | 15 | 5;
  audioMode: AudioMode;
  /** Bipes curtos de evento da sala (mensagem, entrou, saiu, nova stream). */
  eventSounds: boolean;
  /** Não publica código nem botão de entrada no Discord. */
  hideDiscordActivity: boolean;
  /** Captura e encode nativos. Só o app desktop lê isto como ligado. */
  nativeStream: boolean;
}

const DEFAULT_SETTINGS: BotecaoSettings = {
  displayName: '',
  avatarUrl: null,
  resolution: '1080p',
  fps: 30,
  audioMode: 'source',
  eventSounds: true,
  hideDiscordActivity: false,
  nativeStream: false,
};

const DESKTOP_AUDIO_MODES: { key: AudioMode; label: string; desc: string }[] = [
  { key: 'off', label: 'Sem áudio', desc: 'Só vídeo.' },
  { key: 'source', label: 'Áudio da aba ou janela', desc: 'Padrão. Som só da guia ou do programa compartilhado, quando o navegador isola. Tela inteira sai sem áudio.' },
  { key: 'system', label: 'Áudio de todo o Windows', desc: 'Tela inteira ou janela. Leva todo o som do Windows.' },
];

const NATIVE_AUDIO_MODES: { key: AudioMode; label: string; desc: string }[] = [
  { key: 'off', label: 'Sem áudio', desc: 'Só vídeo.' },
  {
    key: 'system',
    label: 'Áudio da janela / sistema',
    desc: 'Loopback WASAPI: som da janela compartilhada ou de todo o sistema.',
  },
];

const ALL_RES_OPTIONS: { key: BotecaoSettings['resolution']; label: string; badge: string; desc: string }[] = [
  { key: '2160p', label: '4K', badge: '2160p', desc: 'Máxima qualidade' },
  { key: '1080p', label: 'Full HD', badge: '1080p', desc: 'Recomendado' },
  { key: '720p', label: 'HD', badge: '720p', desc: 'Economiza banda' },
  { key: '480p', label: 'SD', badge: '480p', desc: 'Conexão lenta' },
];

const WEB_FPS_OPTIONS: { key: BotecaoSettings['fps']; label: string; desc: string }[] = [
  { key: 60, label: '60 FPS', desc: 'Máximo' },
  { key: 30, label: '30 FPS', desc: 'Fluido' },
  { key: 15, label: '15 FPS', desc: 'Moderado' },
  { key: 5, label: '5 FPS', desc: 'Só apresentação' },
];

const DESKTOP_FPS_OPTIONS: { key: BotecaoSettings['fps']; label: string; desc: string }[] = [
  { key: 30, label: '30 FPS', desc: 'Fluido' },
  { key: 15, label: '15 FPS', desc: 'Moderado' },
  { key: 5, label: '5 FPS', desc: 'Só apresentação' },
];

export function loadSettings(): BotecaoSettings {
  const profile = loadProfile();
  const desktop = isTauriDesktop();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as BotecaoSettings & {
        audioMode?: unknown;
        shareAudio?: unknown;
        eventSounds?: unknown;
        hideDiscordActivity?: unknown;
        nativeStream?: unknown;
        fps?: unknown;
      };
      const fpsRaw = Number(parsed.fps);
      const fps: BotecaoSettings['fps'] =
        fpsRaw === 60 || fpsRaw === 30 || fpsRaw === 15 || fpsRaw === 5 ? fpsRaw : DEFAULT_SETTINGS.fps;
      const loaded: BotecaoSettings = {
        ...DEFAULT_SETTINGS,
        ...parsed,
        displayName: profile?.nickname || (typeof parsed.displayName === 'string' ? parsed.displayName : ''),
        avatarUrl: profile?.avatarImage ?? parsed.avatarUrl ?? null,
        fps,
        audioMode: migrateAudioMode(parsed),
        eventSounds: resolveEventSounds(parsed.eventSounds),
        hideDiscordActivity: parsed.hideDiscordActivity === true,
        nativeStream: nativeStreamEnabled(parsed.nativeStream, desktop),
      };
      return normalizeSettingsForSave(loaded, desktop);
    }
  } catch { /* ignore */ }
  return {
    ...DEFAULT_SETTINGS,
    displayName: profile?.nickname || '',
    avatarUrl: profile?.avatarImage ?? null,
  };
}

function storedNativeStreamFlag(): unknown {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    return (JSON.parse(raw) as { nativeStream?: unknown }).nativeStream;
  } catch {
    return false;
  }
}

function saveSettings(settings: BotecaoSettings) {
  const desktop = isTauriDesktop();
  const normalized = normalizeSettingsForSave(settings, desktop);
  const audioMode = migrateAudioMode(normalized);
  const eventSounds = resolveEventSounds(normalized.eventSounds);
  const nativeStream = nativeStreamToStore(normalized.nativeStream, storedNativeStreamFlag(), desktop);
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    ...normalized,
    audioMode,
    shareAudio: audioMode !== 'off',
    eventSounds,
    nativeStream,
  }));
}

/** Grava na hora o interruptor do Discord, sem esperar o Salvar do modal. */
export function setHideDiscordActivity(hidden: boolean): void {
  const next = { ...loadSettings(), hideDiscordActivity: hidden };
  saveSettings(next);
}

/** Grava na hora o interruptor da transmissão nativa. No site não faz nada. */
export function setNativeStream(enabled: boolean): void {
  if (!isTauriDesktop()) return;
  const next = normalizeSettingsForSave({ ...loadSettings(), nativeStream: enabled }, true);
  saveSettings(next);
}

interface SettingsModalProps {
  nickname: string;
  onClose: () => void;
  onSave: (settings: BotecaoSettings) => void;
  /** Some quando o Discord não está no pipe local. */
  showDiscordHide?: boolean;
  /** Discord elevado e este processo ainda no nível do usuário. */
  discordAdminRestart?: boolean;
}

export default function SettingsModal({ nickname, onClose, onSave, showDiscordHide = false, discordAdminRestart = false }: SettingsModalProps) {
  const desktop = isTauriDesktop();
  const [settingsTab, setSettingsTab] = useState<'general' | 'voice'>('general');
  const [voiceSettings, setVoiceSettings] = useState<VoiceSettings>(() => loadVoiceSettings());
  const [settings, setSettings] = useState<BotecaoSettings>(() => {
    const loaded = loadSettings();
    if (!loaded.displayName) loaded.displayName = nickname;
    return loaded;
  });

  const nativeOn = desktop && settings.nativeStream;

  const resOptions = useMemo(
    () => (nativeOn ? ALL_RES_OPTIONS.filter((o) => NATIVE_BETA_RESOLUTIONS.includes(o.key)) : ALL_RES_OPTIONS),
    [nativeOn],
  );

  const fpsOptions = useMemo(() => (desktop ? DESKTOP_FPS_OPTIONS : WEB_FPS_OPTIONS), [desktop]);

  const audioModes = nativeOn ? NATIVE_AUDIO_MODES : DESKTOP_AUDIO_MODES;

  const update = <K extends keyof BotecaoSettings>(key: K, value: BotecaoSettings[K]) => {
    setSettings((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'nativeStream' && value === true && desktop) {
        next.fps = 30;
        if (next.audioMode === 'source') next.audioMode = 'system';
        if (!NATIVE_BETA_RESOLUTIONS.includes(next.resolution)) next.resolution = '1080p';
      }
      return next;
    });
  };

  const handleSave = () => {
    const nick = (settings.displayName || nickname).trim();
    const normalized = normalizeSettingsForSave({ ...settings, displayName: nick }, desktop);
    saveProfile(nick, normalized.avatarUrl ?? null);
    saveSettings(normalized);
    saveVoiceSettings(voiceSettings);
    setSoundsEnabled(resolveEventSounds(normalized.eventSounds));
    onSave(normalized);
    onClose();
  };

  const switchClass = (on: boolean) =>
    `shrink-0 w-11 h-6 rounded-full transition-colors relative cursor-pointer ${
      on ? 'bg-primary' : 'bg-surface-container-high border border-outline-variant/40'
    }`;

  const switchKnob = (on: boolean) =>
    `absolute top-0.5 w-5 h-5 rounded-full transition-all ${on ? 'left-[22px] bg-on-primary' : 'left-0.5 bg-outline'}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-surface-container-lowest/80 backdrop-blur-md"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="relative w-full max-w-lg max-h-[90vh] rounded-2xl bg-[#18191c] border border-surface-container-highest shadow-2xl flex flex-col overflow-hidden">
        <div className="shrink-0 flex items-center justify-between p-6 pb-2">
          <div className="flex items-center gap-2 text-on-surface">
            <span className="material-symbols-outlined text-primary text-[22px]">tune</span>
            <h2 className="font-headline-md text-headline-md font-semibold tracking-tight text-white">Configurações</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors cursor-pointer"
          >
            <span className="material-symbols-outlined text-[20px]">close</span>
          </button>
        </div>

        <div className="shrink-0 flex gap-2 px-6 pb-3">
          {(['general', 'voice'] as const).map((tab) => {
            const active = settingsTab === tab;
            const label = tab === 'general' ? 'Geral & Live' : 'Voz & Áudio';
            return (
              <button
                key={tab}
                type="button"
                onClick={() => setSettingsTab(tab)}
                className={`flex-1 py-2 rounded-lg text-sm font-semibold cursor-pointer transition-colors ${
                  active
                    ? 'bg-primary/15 text-primary border border-primary/40'
                    : 'bg-surface-container text-on-surface-variant border border-transparent hover:border-outline-variant/40'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-6 pt-2 pb-2 scroll-pt-3">
          {settingsTab === 'voice' ? (
            <VoiceSettingsTab settings={voiceSettings} onChange={setVoiceSettings} />
          ) : (
          <div className="flex flex-col gap-4 pr-0.5">
            <div className="flex items-center gap-3 p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30 text-on-surface-variant">
              <span className="material-symbols-outlined text-[20px] text-primary shrink-0">security</span>
              <span className="font-body-sm text-[12px] leading-relaxed text-on-surface-variant">
                Todas as suas informações e preferências são salvas localmente no navegador, sem armazenamento em servidores.
              </span>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="font-label-md text-[11px] font-bold uppercase tracking-wider text-outline">NOME DE EXIBIÇÃO</label>
              <div className="relative flex items-center">
                <span className="material-symbols-outlined absolute left-3.5 text-outline text-[18px] pointer-events-none">badge</span>
                <input
                  className="w-full bg-surface-container border border-surface-container-high focus:border-primary rounded-xl pl-10 pr-3.5 py-2.5 text-on-surface font-body-md text-body-md placeholder:text-outline focus:outline-none transition-colors shadow-inner"
                  maxLength={30}
                  placeholder={nickname}
                  value={settings.displayName}
                  onChange={(e) => update('displayName', e.target.value)}
                  type="text"
                />
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="font-label-md text-[11px] font-bold uppercase tracking-wider text-outline">FOTO DE PERFIL</span>
              <div className="flex justify-center p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
                <AvatarPicker
                  nickname={settings.displayName || nickname}
                  avatarUrl={settings.avatarUrl}
                  onChange={(next) => update('avatarUrl', next)}
                  sizeClass="w-24 h-24"
                />
              </div>
            </div>

            {desktop && (
              <div className="flex items-center justify-between p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
                <div className="flex flex-col gap-0.5 pr-3">
                  <span className="font-body-md text-body-md text-on-surface font-medium leading-none">Transmissão nativa (beta)</span>
                  <span className="text-[11px] pt-0.5 text-on-surface-variant">Ligada, o seletor transmite pela captura deste app. Desligada, continua o modo atual.</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.nativeStream}
                  aria-label="Transmissão nativa (beta)"
                  onClick={() => update('nativeStream', !settings.nativeStream)}
                  className={switchClass(settings.nativeStream)}
                >
                  <span className={switchKnob(settings.nativeStream)} />
                </button>
              </div>
            )}

            <div className="flex flex-col gap-2">
              <span className="font-label-md text-[11px] font-bold uppercase tracking-wider text-outline">RESOLUÇÃO</span>
              <div className={`grid gap-2.5 ${nativeOn ? 'grid-cols-2' : 'grid-cols-2'}`}>
                {resOptions.map((opt) => {
                  const active = settings.resolution === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => update('resolution', opt.key)}
                      className={`flex flex-col items-start px-3.5 py-2.5 rounded-xl text-left transition-all cursor-pointer ${
                        active
                          ? 'bg-primary/10 border-2 border-primary shadow-sm'
                          : 'bg-surface-container border border-transparent hover:border-outline-variant'
                      }`}
                    >
                      <div className="flex items-center justify-between w-full">
                        <span className={`font-headline-sm text-body-lg font-medium ${active ? 'text-primary font-semibold' : 'text-on-surface'}`}>
                          {opt.label}
                        </span>
                        <span className={`text-[11px] font-label-mono ${active ? 'text-primary font-semibold' : 'text-on-surface-variant'}`}>
                          {opt.badge}
                        </span>
                      </div>
                      <span className={`text-body-sm pt-0.5 ${active ? 'text-on-surface font-medium' : 'text-on-surface-variant'}`}>
                        {opt.desc}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <span className="font-label-md text-[11px] font-bold uppercase tracking-wider text-outline">TAXA DE QUADROS</span>
              {nativeOn ? (
                <div className="px-3.5 py-2.5 rounded-xl bg-primary/10 border-2 border-primary text-center">
                  <span className="font-headline-sm text-primary font-semibold">30 FPS</span>
                  <span className="block text-[11px] pt-0.5 text-on-surface-variant">Fixo em 30 FPS na beta</span>
                </div>
              ) : (
                <div className={`grid gap-2.5 ${desktop ? 'grid-cols-3' : 'grid-cols-2 sm:grid-cols-4'}`}>
                  {fpsOptions.map((opt) => {
                    const active = settings.fps === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => update('fps', opt.key)}
                        className={`flex flex-col items-center justify-center py-2.5 px-3 rounded-xl text-center transition-all cursor-pointer ${
                          active
                            ? 'bg-primary/10 border-2 border-primary shadow-sm'
                            : 'bg-surface-container border border-transparent hover:border-outline-variant'
                        }`}
                      >
                        <span className={`font-headline-sm text-body-lg font-medium ${active ? 'text-primary font-semibold' : 'text-on-surface'}`}>
                          {opt.label}
                        </span>
                        <span className={`text-[11px] pt-0.5 ${active ? 'text-primary font-medium' : 'text-on-surface-variant'}`}>
                          {opt.desc}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {desktop && (
              <div className="flex flex-col gap-2">
                <span className="font-label-md text-[11px] font-bold uppercase tracking-wider text-outline">ÁUDIO</span>
                <div className="grid grid-cols-1 gap-2">
                  {audioModes.map((opt) => {
                    const active = settings.audioMode === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => update('audioMode', opt.key)}
                        className={`flex flex-col items-start px-3 py-2.5 rounded-xl text-left transition-all cursor-pointer ${
                          active
                            ? 'bg-primary/10 border-2 border-primary shadow-sm'
                            : 'bg-surface-container border border-transparent hover:border-outline-variant'
                        }`}
                      >
                        <span className={`font-body-md text-body-md font-medium ${active ? 'text-primary' : 'text-on-surface'}`}>{opt.label}</span>
                        <span className="text-[11px] pt-0.5 text-on-surface-variant">{opt.desc}</span>
                      </button>
                    );
                  })}
                </div>
                <span className="font-body-sm text-body-sm text-on-surface-variant">
                  Não captura microfone. Uma janela só leva o som de todo o Windows no modo separado.
                </span>
              </div>
            )}

            <div className="flex items-center justify-between p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
              <div className="flex flex-col gap-0.5 pr-3">
                <span className="font-body-md text-body-md text-on-surface font-medium leading-none">Sons de eventos</span>
                <span className="text-[11px] pt-0.5 text-on-surface-variant">Bipes curtos quando alguém entra, sai, começa a transmitir ou manda mensagem.</span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.eventSounds}
                onClick={() => update('eventSounds', !settings.eventSounds)}
                className={switchClass(settings.eventSounds)}
              >
                <span className={switchKnob(settings.eventSounds)} />
              </button>
            </div>

            {desktop && discordAdminRestart && <DiscordAdminNotice />}

            {desktop && showDiscordHide && (
              <div className="flex items-center justify-between p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
                <div className="flex flex-col gap-0.5 pr-3">
                  <span className="font-body-md text-body-md text-on-surface font-medium leading-none">Ocultar atividade no Discord</span>
                  <span className="text-[11px] pt-0.5 text-on-surface-variant">O status não mostra o código nem o botão de entrada. Sala com senha já fica oculta.</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.hideDiscordActivity}
                  aria-label="Ocultar atividade no Discord"
                  onClick={() => update('hideDiscordActivity', !settings.hideDiscordActivity)}
                  className={switchClass(settings.hideDiscordActivity)}
                >
                  <span className={switchKnob(settings.hideDiscordActivity)} />
                </button>
              </div>
            )}

            {!desktop && (
              <p className="text-[11px] leading-snug text-on-surface-variant pb-1">
                No navegador, o áudio da transmissão vem do seletor de compartilhamento de tela do próprio browser.
              </p>
            )}
          </div>
          )}
        </div>

        <div className="shrink-0 flex items-center justify-end gap-3 p-6 pt-3 border-t border-outline-variant/30">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg text-on-surface-variant hover:text-white font-label-lg text-label-lg transition-colors cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="px-5 py-2 rounded-lg bg-primary-container hover:bg-secondary-container text-on-primary-container font-label-lg text-label-lg font-semibold shadow-md transition-colors flex items-center gap-1.5 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[18px]">check</span>
            <span>Salvar</span>
          </button>
        </div>
      </div>
    </div>
  );
}