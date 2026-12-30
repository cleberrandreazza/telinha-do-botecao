import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { m } from 'motion/react';
import { MODAL_TRANSITION, modalBackdrop, modalPanel } from './motionSurfaces';
import VoiceSettingsTab from './VoiceSettingsTab';
import ThemeSettingsTab from './ThemeSettingsTab';
import LayoutSettingsSection from './LayoutSettingsSection';
import DesktopAppSection from './DesktopAppSection';
import DiscordAdminNotice from './DiscordAdminNotice';
import { useDiscordProfile } from '../hooks/useDiscordProfile';
import AvatarFace from './AvatarFace';
import DiscordAccountSection from './DiscordAccountSection';
import PartyPluginsSection from './PartyPluginsSection';
import ProblemReportDialog from './ProblemReportDialog';
import VideoMpvSettings from './VideoMpvSettings';
import { currentDeviceSupport } from '../lib/deviceSupport';
import { SECTIONS, SETTING_ITEMS, forPlatform, searchSettings, type SectionId, type SettingItem } from '../lib/settingsIndex';
import { applyTheme, effectiveThemeId, loadThemePreference, saveThemePreference, type ThemePreference } from '../lib/theme';
import { loadVoiceSettings, saveVoiceSettings, type VoiceSettings } from '../lib/voiceSettings';
import { loadProfile, saveProfile } from '../lib/profile';
import AvatarPicker from './AvatarPicker';
import { migrateAudioMode, type AudioMode } from '../lib/diagnostics/audio';
import { deleteArchivedDiagnosticReports, readArchivedDiagnosticReports } from '../lib/diagnostics/export';
import { diagnosticsExportWarning } from '../lib/diagnostics/exportWarning';
import { isDiagnosticsRecording, onDiagnosticsRecordingChange, setDiagnosticsRecording } from '../lib/diagnostics/recording';
import { readPartyLog } from '../lib/party/partyLog';
import { nativeStreamEnabled, nativeStreamToStore } from '../lib/nativeStreamSetting';
import { DEFAULT_SOUND_VOLUMES, normalizeSoundVolumes, resolveEventSounds, setSoundVolumes, setSoundsEnabled, type SoundVolumes } from '../lib/sounds';
import SoundVolumesBox from './SoundVolumesBox';
import { NATIVE_BETA_RESOLUTIONS, normalizeSettingsForSave } from '../lib/settingsModalEnv';
import { isTauriDesktop } from '../lib/utils';
import Icon from './ui/Icon';
import IconButton from './ui/IconButton';
import { AppTitlebar } from './ui/AppWindowControls';
import Button from './ui/Button';
import { FeedbackBanner } from './ui/FeedbackBanner';
import { useModalClose } from '../lib/useModalClose';
import { switchKnobClass, switchTrackClass } from './ui/switchStyles';
import { emitTo } from '@tauri-apps/api/event';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { loadPetSettings, savePetSettings, type PetMood, type PetSettings } from '../lib/petSettings';
import { peekDiscordProfile, readDiscordSessionToken } from '../lib/discordAccount';
import { DEFAULT_PET_APP, petAppOptions } from '../lib/petApps';
import retroPetPreview from '../assets/pet/idle.png';
const STORAGE_KEY = 'botecao-settings';
const slotPetSprites = import.meta.glob('../assets/pet/{slot2,slot3,slot4}/*.png', { eager: true, import: 'default' }) as Record<string, string>;
const slotPetPreviews = {
  slot2: slotPetSprites['../assets/pet/slot2/idle.png'],
  slot3: slotPetSprites['../assets/pet/slot3/idle.png'],
  slot4: slotPetSprites['../assets/pet/slot4/idle.png'],
};

export interface BotecaoSettings {
  displayName: string;
  avatarUrl: string | null;
  resolution: '2160p' | '1080p' | '720p' | '480p';
  fps: 60 | 30 | 15 | 5;
  audioMode: AudioMode;
  /** Bipes curtos de evento (mensagem, entrou no canal, saiu do canal, nova stream). */
  eventSounds: boolean;
  /** Volume de cada som de evento, em % do padrão (0 a 200). */
  soundVolumes: SoundVolumes;
  /** Não publica código nem botão de entrada no Discord. */
  hideDiscordActivity: boolean;
  /** Modo seguir o Discord: o app fica na sala do canal de voz em que estou. */
  discordFollow: boolean;
  /** Captura e encode nativos. Só o app desktop lê isto como ligado. */
  nativeStream: boolean;
  /** Barra da janela: 'app' (desenhada pelo app) ou 'native' (barra do Windows). */
  titlebar: 'app' | 'native';
  /** Barra lateral expandida (pessoas e eventos em coluna aberta, versão antiga). */
  sidebarExpanded: boolean;
  /** Controles da sala sempre abertos no canto (como na versão antiga). */
  dockExpanded: boolean;
}

const DEFAULT_SETTINGS: BotecaoSettings = {
  displayName: '',
  avatarUrl: null,
  resolution: '1080p',
  fps: 30,
  audioMode: 'source',
  eventSounds: true,
  soundVolumes: DEFAULT_SOUND_VOLUMES,
  hideDiscordActivity: false,
  discordFollow: false,
  nativeStream: false,
  titlebar: 'app',
  sidebarExpanded: false,
  dockExpanded: true,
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
        discordFollow?: unknown;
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
        soundVolumes: normalizeSoundVolumes((parsed as { soundVolumes?: unknown }).soundVolumes),
        hideDiscordActivity: parsed.hideDiscordActivity === true,
        discordFollow: parsed.discordFollow === true,
        nativeStream: nativeStreamEnabled(parsed.nativeStream, desktop),
        titlebar: parsed.titlebar === 'native' ? 'native' : 'app',
        sidebarExpanded: parsed.sidebarExpanded === true,
        dockExpanded: parsed.dockExpanded !== false,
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

/** O seletor do app grava a resolução aqui: a escolha é a mesma nos dois lugares. */
export function setShareResolutionPreference(resolution: '720p' | '1080p'): void {
  saveSettings({ ...loadSettings(), resolution });
}

/** O login Discord entra no canal de voz automaticamente por padrão. */
export function setDiscordFollowPreference(enabled: boolean): void {
  saveSettings({ ...loadSettings(), discordFollow: enabled });
}

interface SettingsModalProps {
  nickname: string;
  initialTab?: SectionId;
  /** Opção da seção para rolar e destacar ao abrir (o `data-setting` dela). */
  initialAnchor?: string | null;
  skipEntrance?: boolean;
  externalTransition?: boolean;
  onClose: () => void;
  onSave: (settings: BotecaoSettings) => void;
  /** Some quando o Discord não está no pipe local. */
  showDiscordHide?: boolean;
  /** Discord elevado e este processo ainda no nível do usuário. */
  discordAdminRestart?: boolean;
  onExportLogs: () => Promise<'saved' | 'downloaded' | 'cancelled' | 'cleanup-failed'>;
}

export default function SettingsModal({ nickname, initialTab = 'profile', initialAnchor = null, skipEntrance = false, externalTransition = false, onClose, onSave, showDiscordHide = false, discordAdminRestart = false, onExportLogs }: SettingsModalProps) {
  const desktop = isTauriDesktop();
  const [section, setSection] = useState<SectionId>(initialTab);
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  // Há mais seções para rolar na lista lateral (esmaecido no fim enquanto houver).
  const [navHasMore, setNavHasMore] = useState(false);
  const pendingAnchor = useRef<string | null>(initialAnchor);
  const [support] = useState(currentDeviceSupport);
  const visibleSections = forPlatform(SECTIONS, desktop, support);
  const currentSection = visibleSections.find((sec) => sec.id === section) ?? visibleSections[0];
  const searching = query.trim().length > 0;
  const results = useMemo(
    () => searchSettings(query, forPlatform(SETTING_ITEMS, desktop, support)),
    [query, desktop, support],
  );
  useEffect(() => {
    const el = navRef.current;
    if (!el) return;
    const update = () => {
      const moreY = el.scrollHeight - el.scrollTop - el.clientHeight > 2;
      const moreX = el.scrollWidth - el.scrollLeft - el.clientWidth > 2;
      setNavHasMore(moreY || moreX);
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    window.addEventListener('resize', update);
    return () => {
      el.removeEventListener('scroll', update);
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [visibleSections.length]);
  const sectionLabel = (id: SectionId) => SECTIONS.find((sec) => sec.id === id)?.label ?? '';
  const goToSection = (id: SectionId) => {
    setQuery('');
    setSection(id);
    scrollRef.current?.scrollTo({ top: 0 });
  };
  const openResult = (item: SettingItem) => {
    pendingAnchor.current = item.anchor;
    setQuery('');
    setSection(item.section);
  };
  // Depois de abrir a seção do resultado: rola até a opção e dá um destaque curto.
  useEffect(() => {
    const anchor = pendingAnchor.current;
    if (!anchor || searching) return;
    pendingAnchor.current = null;
    const frame = requestAnimationFrame(() => {
      const el = scrollRef.current?.querySelector<HTMLElement>(`[data-setting="${anchor}"]`);
      if (!el) return;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.remove('setting-flash');
      void el.offsetWidth;
      el.classList.add('setting-flash');
      window.setTimeout(() => el.classList.remove('setting-flash'), 1800);
    });
    return () => cancelAnimationFrame(frame);
  }, [section, searching]);
  const [themePref, setThemePref] = useState<ThemePreference>(() => loadThemePreference());
  const originalThemePref = useRef<ThemePreference>(loadThemePreference());
  const themeSaved = useRef(false);
  const systemLight = () => window.matchMedia?.('(prefers-color-scheme: light)').matches ?? false;
  const syncThemeToPet = (preference: ThemePreference, animate = true) => {
    if (!desktop) return;
    const payload = { id: effectiveThemeId(preference, systemLight()), animate };
    for (const target of ['pet', 'pet-tool-chat', 'pet-tool-preview', 'pet-tool-diagnostics']) {
      void emitTo(target, 'telinha-theme-changed', payload).catch(() => {});
    }
  };
  const changeTheme = (next: ThemePreference) => {
    setThemePref(next);
    saveThemePreference(next);
    applyTheme(effectiveThemeId(next, systemLight()), { animate: true });
    syncThemeToPet(next);
  };
  // Fechar sem salvar desfaz a pré-visualização.
  useEffect(() => () => {
    if (!themeSaved.current) {
      const savedPreference = originalThemePref.current;
      saveThemePreference(savedPreference);
      applyTheme(effectiveThemeId(savedPreference, systemLight()), { animate: true });
      syncThemeToPet(savedPreference);
    }
  }, []);
  const [voiceSettings, setVoiceSettings] = useState<VoiceSettings>(() => loadVoiceSettings());
  const [diagnosticsRecording, setDiagnosticsRecordingState] = useState(() => isDiagnosticsRecording());
  const [exportingLogs, setExportingLogs] = useState(false);
  const [confirmDeleteLogs, setConfirmDeleteLogs] = useState(false);
  const [deletingLogs, setDeletingLogs] = useState(false);
  const [exportLogsFeedback, setExportLogsFeedback] = useState('');
  const [reportMode, setReportMode] = useState<'auto' | 'manual' | null>(null);
  /** Registros guardados (arquivo + log da Watch Party); null = carregando ou leitura falhou. */
  const [savedLogCount, setSavedLogCount] = useState<number | null>(null);
  const savedLogRequest = useRef(0);
  const savedLogOpen = useRef(false);
  useEffect(() => onDiagnosticsRecordingChange(setDiagnosticsRecordingState), []);
  const refreshSavedLogCount = useCallback(async () => {
    if (!savedLogOpen.current) return;
    const request = savedLogRequest.current;
    setSavedLogCount(null);
    try {
      const reports = await readArchivedDiagnosticReports();
      const partyEntries = readPartyLog().length;
      if (request !== savedLogRequest.current) return;
      setSavedLogCount(reports.length + partyEntries);
    } catch {
      if (request !== savedLogRequest.current) return;
      setSavedLogCount(null);
    }
  }, []);
  useEffect(() => {
    if (section !== 'diagnostics') {
      savedLogOpen.current = false;
      savedLogRequest.current += 1;
      return;
    }
    savedLogOpen.current = true;
    savedLogRequest.current += 1;
    void refreshSavedLogCount();
    return () => {
      savedLogOpen.current = false;
      savedLogRequest.current += 1;
    };
  }, [section, diagnosticsRecording, refreshSavedLogCount]);

  /** Conta conectada: nome e foto vêm dela e o perfil local fica guardado, sem edição. */
  const discordProfile = useDiscordProfile();
  const [settings, setSettings] = useState<BotecaoSettings>(() => {
    const loaded = loadSettings();
    if (!loaded.displayName && !peekDiscordProfile()) loaded.displayName = nickname;
    return loaded;
  });
  const [petSettings, setPetSettings] = useState<PetSettings>(() => loadPetSettings(readDiscordSessionToken() ? 'discord' : 'free'));
  const petFileRef = useRef<HTMLInputElement>(null);
  const petUploadMoodRef = useRef<PetMood>('idle');
  const [petSpriteError, setPetSpriteError] = useState('');
  const [openApps, setOpenApps] = useState<string[]>([]);
  const [openAppsError, setOpenAppsError] = useState(false);
  const [showAllPetApps, setShowAllPetApps] = useState(false);
  const petApp = petSettings.targetApp ?? DEFAULT_PET_APP;

  useEffect(() => {
    if (section !== 'pet' || petSettings.behavior !== 'discord') return;
    let active = true;
    setOpenAppsError(false);
    void invoke<string[]>('list_open_apps').then((apps) => {
      if (active) setOpenApps(apps);
    }).catch(() => {
      if (active) setOpenAppsError(true);
    });
    return () => { active = false; };
  }, [section, petSettings.behavior]);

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

  const choosePetSprite = (mood: PetMood) => {
    petUploadMoodRef.current = mood;
    setPetSpriteError('');
    setPetSettings((current) => ({ ...current, skin: 'custom' }));
    petFileRef.current?.click();
  };

  const handlePetSpriteFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setPetSpriteError('A imagem pode ter no máximo 2 MB.');
      return;
    }
    const extension = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : file.type === 'image/gif' ? 'gif' : null;
    if (!extension) {
      setPetSpriteError('Escolha uma imagem PNG, WebP ou GIF.');
      return;
    }
    const mood = petUploadMoodRef.current;
    try {
      const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
      const path = await invoke<string>('save_pet_sprite', { mood, bytes, ext: extension });
      const sprite = convertFileSrc(path);
      setPetSettings((current) => ({
        ...current,
        skin: 'custom',
        customSprite: mood === 'idle' ? sprite : current.customSprite,
        customSprites: { ...current.customSprites, [mood]: sprite },
      }));
      setPetSpriteError('');
    } catch {
      setPetSpriteError('Não foi possível salvar a imagem do Pet.');
    }
  };

  const removePetSprite = async (mood: PetMood) => {
    try {
      await invoke('remove_pet_sprite', { mood });
      setPetSettings((current) => {
        const customSprites = { ...current.customSprites };
        delete customSprites[mood];
        return {
          ...current,
          customSprite: mood === 'idle' ? null : current.customSprite,
          customSprites,
        };
      });
      setPetSpriteError('');
    } catch {
      setPetSpriteError('Não foi possível remover a imagem do Pet.');
    }
  };

  const handleSave = () => {
    const nick = (settings.displayName || (discordProfile ? '' : nickname)).trim();
    const normalized = normalizeSettingsForSave({ ...settings, displayName: nick }, desktop);
    if (!discordProfile) saveProfile(nick, normalized.avatarUrl ?? null);
    saveSettings(normalized);
    saveVoiceSettings(voiceSettings);
    saveThemePreference(themePref);
    syncThemeToPet(themePref);
    if (desktop) {
      savePetSettings(petSettings);
      void invoke('apply_pet_settings', { settings: petSettings }).catch(() => {});
      void emitTo('pet', 'telinha-pet-settings', petSettings).catch(() => {});
    }
    themeSaved.current = true;
    setSoundsEnabled(resolveEventSounds(normalized.eventSounds));
    setSoundVolumes(normalized.soundVolumes);
    if (desktop) void emitTo('pet', 'telinha-sound-settings', {
      eventSounds: resolveEventSounds(normalized.eventSounds),
      soundVolumes: normalized.soundVolumes,
    }).catch(() => {});
    onSave(normalized);
    requestClose();
  };

  const handleExportLogs = async () => {
    if (exportingLogs) return;
    setExportingLogs(true);
    setExportLogsFeedback('');
    try {
      const result = await onExportLogs();
      if (result === 'saved') setExportLogsFeedback('ZIP salvo. Os registros exportados foram removidos da fila local.');
      else if (result === 'downloaded') setExportLogsFeedback('Download iniciado. O navegador não confirmou o salvamento; os registros foram mantidos.');
      else if (result === 'cleanup-failed') setExportLogsFeedback('ZIP salvo, mas não foi possível limpar os registros locais. Eles continuam disponíveis para uma nova exportação.');
      else setExportLogsFeedback('Exportação cancelada. Nenhum registro foi removido.');
    } catch (error) {
      setExportLogsFeedback(error instanceof Error ? error.message : 'Não foi possível exportar os registros.');
    } finally {
      setExportingLogs(false);
      void refreshSavedLogCount();
    }
  };

  const handleDeleteLogs = async () => {
    if (deletingLogs) return;
    setDeletingLogs(true);
    setExportLogsFeedback('');
    try {
      const records = await readArchivedDiagnosticReports();
      await deleteArchivedDiagnosticReports(records.map((record) => record.id));
      setExportLogsFeedback(records.length
        ? `${records.length === 1 ? '1 registro apagado' : `${records.length} registros apagados`} deste computador.`
        : 'Não havia registros salvos.');
    } catch (error) {
      setExportLogsFeedback(error instanceof Error ? error.message : 'Não foi possível apagar os registros.');
    } finally {
      setDeletingLogs(false);
      setConfirmDeleteLogs(false);
      void refreshSavedLogCount();
    }
  };

  const { closing, requestClose: requestAnimatedClose } = useModalClose(onClose);
  const requestClose = externalTransition ? onClose : requestAnimatedClose;
  const exportWarning = diagnosticsExportWarning({ recording: diagnosticsRecording, saved: savedLogCount });

  const switchClass = (on: boolean) => switchTrackClass(on);
  const switchKnob = (on: boolean) => switchKnobClass(on);

  return (
    <m.div
      className="fixed inset-0 z-50 flex items-center justify-center bg-surface-container-lowest/80 p-4 backdrop-blur-md"
      variants={externalTransition ? undefined : modalBackdrop}
      initial={externalTransition ? false : 'closed'}
      animate={externalTransition ? { opacity: 1, scale: 1, y: 0 } : closing ? 'closed' : 'open'}
      exit={externalTransition ? undefined : { opacity: 0 }}
      transition={externalTransition ? { duration: 0 } : MODAL_TRANSITION}
      onClick={(e) => { if (e.target === e.currentTarget) requestClose(); }}
    >
      <m.div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        variants={desktop ? undefined : modalPanel}
        initial={externalTransition ? false : desktop ? skipEntrance ? false : { opacity: 0, scale: 0.93, y: 14 } : undefined}
        animate={externalTransition
          ? { opacity: 1, scale: 1, y: 0 }
          : desktop
          ? closing
            ? { opacity: 0, scale: 0.96, y: 8 }
            : { opacity: 1, scale: 1, y: 0 }
          : closing ? 'closed' : 'open'}
        exit={externalTransition ? undefined : { opacity: 0, scale: 0.96, y: 8 }}
        transition={externalTransition ? { duration: 0 } : desktop ? { type: 'spring', stiffness: 360, damping: 28 } : MODAL_TRANSITION}
        className="relative flex h-[min(90dvh,680px)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-line bg-surface-container-low shadow-modal"
      >
        <AppTitlebar onClose={requestClose} showMinimize={false} showMaximize={false} className="shrink-0 gap-3 px-6 h-panel-head">
          <div className="flex items-center gap-2 text-on-surface shrink-0">
            <Icon name="tune" size={20} className="text-primary" />
            <h2 id="settings-title" className="font-headline-md text-title font-semibold tracking-tight text-on-surface">Configurações</h2>
          </div>
          <div className="relative flex-1 min-w-0 max-w-sm ml-auto">
            <Icon name="search" size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-outline pointer-events-none" />
            <input
              ref={searchRef}
              type="search"
              role="searchbox"
              aria-label="Pesquisar nas configurações"
              placeholder="Pesquisar configurações"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery(''); }
              }}
              className="w-full h-9 rounded-lg bg-surface-container border border-surface-container-high focus:border-primary pl-9 pr-3 text-body text-on-surface placeholder:text-outline focus:outline-none transition-colors [&::-webkit-search-cancel-button]:hidden"
            />
          </div>
          {!desktop && <IconButton icon="close" label="Fechar configurações" onClick={requestClose} size="md" />}
        </AppTitlebar>

        <div className="flex-1 min-h-0 flex flex-col sm:flex-row border-t border-line-soft">
          <div className="relative flex shrink-0 min-h-0 sm:w-52">
            <nav
              ref={navRef}
              aria-label="Seções das configurações"
              className="flex h-full w-full min-h-0 min-w-0 sm:flex-col gap-1 p-2 overflow-x-auto sm:overflow-y-auto overscroll-contain touch-pan-x sm:touch-pan-y [-webkit-overflow-scrolling:touch] border-b sm:border-b-0 sm:border-r border-line-soft"
            >
              {visibleSections.map((sec) => {
                const active = !searching && section === sec.id;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => goToSection(sec.id)}
                    className={`flex items-center gap-3 shrink-0 h-9 px-3 rounded-lg text-body font-medium text-left cursor-pointer whitespace-nowrap transition-[background-color,color,transform] duration-quick ease-out active:scale-[0.98] ${
                      active ? 'bg-primary/15 text-primary' : 'text-on-surface-variant hover:bg-overlay/[0.06] hover:text-on-surface'
                    }`}
                  >
                    <Icon name={sec.icon} size={16} className={active ? 'text-primary' : 'text-outline'} />
                    <span>{sec.label}</span>
                  </button>
                );
              })}
            </nav>
            {navHasMore && (
              <>
                {/* Esmaecido no fim da lista vertical (telas largas) e horizontal (celular em pé). */}
                <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 hidden h-8 bg-gradient-to-t from-surface-container-low via-surface-container-low/80 to-transparent sm:block" />
                <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-surface-container-low via-surface-container-low/80 to-transparent sm:hidden" />
              </>
            )}
          </div>

          <div ref={scrollRef} className="flex-1 min-w-0 min-h-0 overflow-y-auto overscroll-contain px-6 pt-5 pb-8 scroll-pt-3">
            {searching ? (
              <div className="flex flex-col gap-2 animate-rise-in" role="region" aria-label="Resultados da pesquisa" aria-live="polite">
                <p className="text-label text-on-surface-variant pb-1">
                  {results.length === 0 ? `Nenhuma opção encontrada para “${query.trim()}”.` : `${results.length} ${results.length === 1 ? 'resultado' : 'resultados'}`}
                </p>
                {results.map((item) => (
                  <button
                    key={`${item.anchor}-${item.title}`}
                    type="button"
                    onClick={() => openResult(item)}
                    className="flex items-center gap-3 px-3 py-3 rounded-xl text-left bg-surface-container/60 border border-outline-variant/30 hover:border-primary/50 cursor-pointer transition-[border-color,background-color] duration-quick ease-out"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-body font-medium text-on-surface truncate">{item.title}</span>
                      <span className="block text-caption text-on-surface-variant">{sectionLabel(item.section)}</span>
                    </span>
                    <Icon name="chevron_right" size={16} className="shrink-0 text-on-surface-variant" />
                  </button>
                ))}
              </div>
            ) : (
              <div key={section} className="flex flex-col gap-4 animate-rise-in">
                <div className="pb-1">
                  <h3 className="font-headline-md text-title font-semibold text-on-surface">{currentSection.label}</h3>
                  <p className="text-label text-on-surface-variant pt-0.5">{currentSection.id !== 'voice' || desktop || support.keyboard ? currentSection.description : support.mic ? 'Microfone, volumes e sensibilidade.' : 'Volume do som da sala.'}</p>
                </div>

                {section === 'profile' && (
                  <>
            <div data-setting="display-name" className="empty:hidden">
            <div className="flex flex-col gap-2">
              <label htmlFor="settings-display-name" className="font-label-md text-caption font-bold uppercase tracking-wider text-outline">NOME DE EXIBIÇÃO</label>
              <div className="relative flex items-center">
                <Icon name="badge" size={18} className="absolute left-3.5 text-outline pointer-events-none" />
                <input
                  id="settings-display-name"
                  className="w-full bg-surface-container border border-surface-container-high focus:border-primary rounded-xl pl-10 pr-3 py-3 text-on-surface font-body-md text-body placeholder:text-outline focus:outline-none transition-colors shadow-inner disabled:opacity-60"
                  maxLength={30}
                  placeholder={nickname}
                  disabled={Boolean(discordProfile)}
                  aria-describedby={discordProfile ? 'settings-discord-profile-hint' : undefined}
                  value={discordProfile ? discordProfile.username : settings.displayName}
                  onChange={(e) => update('displayName', e.target.value)}
                  type="text"
                />
              </div>
              {discordProfile && (
                <p id="settings-discord-profile-hint" className="text-caption text-on-surface-variant">
                  Nome e foto vêm da sua conta do Discord. Desconecte a conta para usar um perfil local.
                </p>
              )}
            </div>
            </div>
            <div data-setting="avatar" className="empty:hidden">
            <div className="flex flex-col gap-2">
              <span className="font-label-md text-caption font-bold uppercase tracking-wider text-outline">FOTO DE PERFIL</span>
              <div className="flex justify-center p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
                {discordProfile ? (
                  <AvatarFace nickname={discordProfile.username} avatarUrl={discordProfile.avatarUrl ?? undefined} className="w-24 h-24 rounded-full" initialsClassName="text-title font-bold" />
                ) : (
                  <AvatarPicker
                    nickname={settings.displayName || nickname}
                    avatarUrl={settings.avatarUrl}
                    onChange={(next) => update('avatarUrl', next)}
                    sizeClass="w-24 h-24"
                  />
                )}
              </div>
            </div>
            </div>
            <div className="flex items-center gap-3 p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30 text-on-surface-variant">
              <Icon name="security" size={20} className="text-primary shrink-0" />
              <span className="font-body-sm text-label leading-relaxed text-on-surface-variant">
                Todas as suas informações e preferências são salvas localmente no navegador, sem armazenamento em servidores.
              </span>
            </div>
                  </>
                )}

                {section === 'stream' && (
                  <>
            <div data-setting="resolution" className="empty:hidden">
            <div className="flex flex-col gap-2">
              <span className="font-label-md text-caption font-bold uppercase tracking-wider text-outline">RESOLUÇÃO</span>
              <div className="grid grid-cols-2 gap-3">
                {resOptions.map((opt) => {
                  const active = settings.resolution === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => update('resolution', opt.key)}
                      className={`flex flex-col items-start px-3 py-3 rounded-xl text-left transition-[background-color,border-color,transform] duration-fast ease-out hover:-translate-y-px active:scale-[0.98] cursor-pointer ${
 active
 ? 'bg-primary/10 border-2 border-primary animate-select-pop'
 : 'bg-surface-container border-2 border-transparent hover:border-outline-variant'
 }`}
                    >
                      <div className="flex items-center justify-between w-full">
                        <span className={`font-headline-sm text-callout font-medium ${active ? 'text-primary font-semibold' : 'text-on-surface'}`}>
                          {opt.label}
                        </span>
                        <span className={`text-caption font-label-mono ${active ? 'text-primary font-semibold' : 'text-on-surface-variant'}`}>
                          {opt.badge}
                        </span>
                      </div>
                      <span className={`text-label pt-0.5 ${active ? 'text-on-surface font-medium' : 'text-on-surface-variant'}`}>
                        {opt.desc}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
            </div>
            <div data-setting="fps" className="empty:hidden">
            <div className="flex flex-col gap-2">
              <span className="font-label-md text-caption font-bold uppercase tracking-wider text-outline">TAXA DE QUADROS</span>
              {nativeOn ? (
                <div className="px-3 py-3 rounded-xl bg-primary/10 border-2 border-primary text-center">
                  <span className="font-headline-sm text-primary font-semibold">No seletor</span>
                  <span className="block text-caption pt-0.5 text-on-surface-variant">Auto (60), 30 ou 60 FPS ao escolher a janela ou a tela</span>
                </div>
              ) : (
                <div className={`grid gap-3 ${desktop ? 'grid-cols-3' : 'grid-cols-2 sm:grid-cols-4'}`}>
                  {fpsOptions.map((opt) => {
                    const active = settings.fps === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => update('fps', opt.key)}
                        className={`flex flex-col items-center justify-start min-h-[76px] py-3 px-3 rounded-xl text-center transition-[background-color,border-color,transform] duration-fast ease-out hover:-translate-y-px active:scale-[0.98] cursor-pointer ${
 active
 ? 'bg-primary/10 border-2 border-primary animate-select-pop'
 : 'bg-surface-container border-2 border-transparent hover:border-outline-variant'
 }`}
                      >
                        <span className={`font-headline-sm text-callout font-medium ${active ? 'text-primary font-semibold' : 'text-on-surface'}`}>
                          {opt.label}
                        </span>
                        <span className={`text-caption pt-0.5 ${active ? 'text-primary font-medium' : 'text-on-surface-variant'}`}>
                          {opt.desc}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            </div>
            <div data-setting="audio-mode" className="empty:hidden">
            {desktop && (
              <div className="flex flex-col gap-2">
                <span className="font-label-md text-caption font-bold uppercase tracking-wider text-outline">ÁUDIO</span>
                <div className="grid grid-cols-1 gap-2">
                  {audioModes.map((opt) => {
                    const active = settings.audioMode === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => update('audioMode', opt.key)}
                        className={`flex flex-col items-start px-3 py-3 rounded-xl text-left transition-[background-color,border-color,transform] duration-fast ease-out hover:-translate-y-px active:scale-[0.98] cursor-pointer ${
 active
 ? 'bg-primary/10 border-2 border-primary animate-select-pop'
 : 'bg-surface-container border-2 border-transparent hover:border-outline-variant'
 }`}
                      >
                        <span className={`font-body-md text-body font-medium ${active ? 'text-primary' : 'text-on-surface'}`}>{opt.label}</span>
                        <span className="text-caption pt-0.5 text-on-surface-variant">{opt.desc}</span>
                      </button>
                    );
                  })}
                </div>
                <span className="font-body-sm text-label text-on-surface-variant">
                  Não captura microfone. Uma janela só leva o som de todo o Windows no modo separado.
                </span>
              </div>
            )}
            </div>
            {!desktop && (
              <p className="text-caption leading-snug text-on-surface-variant pb-1">
                No navegador, o áudio da transmissão vem do seletor de compartilhamento de tela do próprio browser.
              </p>
            )}
                  </>
                )}

                {section === 'voice' && <VoiceSettingsTab part="voice" settings={voiceSettings} onChange={setVoiceSettings} />}
                {section === 'video' && <VoiceSettingsTab part="video" settings={voiceSettings} onChange={setVoiceSettings} />}
                {section === 'video' && desktop && <VideoMpvSettings />}

                {section === 'sounds' && (
                  <>
            <div data-setting="event-sounds" className="empty:hidden">
            <div>
            <div className="flex items-center justify-between p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
              <div className="flex flex-col gap-0.5 pr-3">
                <span className="font-body-md text-body text-on-surface font-medium leading-none">Sons de eventos</span>
                <span className="text-caption pt-0.5 text-on-surface-variant">Bipes curtos quando alguém entra, sai, começa a transmitir ou manda mensagem.</span>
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
            <SoundVolumesBox
              open={settings.eventSounds}
              volumes={settings.soundVolumes}
              onChange={(soundVolumes) => update('soundVolumes', soundVolumes)}
            />
            </div>
            </div>
                  </>
                )}

                {section === 'pet' && desktop && <div className="flex flex-col gap-4">
                  <h3 className="font-headline-sm text-title-sm font-semibold text-on-surface">Seu Pet</h3>
                  <div data-setting="pet-visible" className="flex items-center justify-between rounded-xl border border-outline-variant/30 bg-surface-container/60 p-3">
                    <div><p className="font-body-md text-body font-medium">Exibir Pet na tela</p><p className="text-caption text-on-surface-variant">O app continua disponível na bandeja.</p></div>
                    <button type="button" role="switch" aria-checked={petSettings.visible} onClick={() => setPetSettings((p) => ({ ...p, visible: !p.visible }))} className={switchClass(petSettings.visible)}><span className={switchKnob(petSettings.visible)} /></button>
                  </div>
                  <div data-setting="pet-skin" className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {([
                      { id: 'none', title: 'Apenas Menu', description: 'Só a barra de acesso rápido, sem mascote.' },
                      { id: 'retro', title: 'TVzinha Retrô', description: 'Mascote clássico em pixel art do Telinha.' },
                      { id: 'slot2', title: 'Doomed', description: 'Vivendo o extraordinário.' },
                      { id: 'slot3', title: 'Aleq', description: 'Todo dia uma nova hitória. Mengo.' },
                      { id: 'slot4', title: 'Poteytos', description: 'Chora galo' },
                    ] as const).map((skin) => {
                      const preview = skin.id === 'retro' ? retroPetPreview : skin.id === 'none' ? null : slotPetPreviews[skin.id];
                      return <button key={skin.id} type="button" aria-pressed={petSettings.skin === skin.id} onClick={() => setPetSettings((p) => ({ ...p, skin: skin.id, customSprite: null }))} className={`flex flex-col items-center justify-center rounded-2xl border p-4 text-center ${petSettings.skin === skin.id ? 'border-primary bg-primary/10' : 'border-outline-variant/40 bg-surface-container/60'}`}>
                        {skin.id === 'none' ? <span aria-hidden className="mb-3 flex h-[72px] w-[88px] flex-col items-center justify-center gap-1 rounded-full border border-outline-variant/50 bg-surface-container-high px-2"><span className="h-1 w-12 rounded bg-primary/70" /><span className="h-1 w-16 rounded bg-on-surface-variant/50" /></span>
                          : preview ? <img src={preview} alt="" className="mb-3 h-[72px] w-[72px] select-none object-contain [image-rendering:pixelated]" />
                            : <span aria-hidden className="mb-3 grid h-[72px] w-[72px] place-items-center rounded-2xl border border-dashed border-outline-variant/60 bg-surface-container/50 text-caption text-on-surface-variant">Em breve</span>}
                        <span className="font-medium">{skin.title}</span><span className="mt-1 text-caption text-on-surface-variant">{skin.description}</span>
                      </button>;
                    })}
                    <div className={`flex flex-col items-center justify-center rounded-2xl border p-4 text-center ${petSettings.skin === 'custom' ? 'border-primary bg-primary/10' : 'border-outline-variant/40 bg-surface-container/60'}`}>
                      <button type="button" aria-pressed={petSettings.skin === 'custom'} onClick={() => setPetSettings((p) => ({ ...p, skin: 'custom' }))} className="flex w-full flex-col items-center">
                        {petSettings.customSprites?.idle ?? petSettings.customSprite ? <img src={petSettings.customSprites?.idle ?? petSettings.customSprite ?? ''} alt="Prévia do Pet personalizado" className="mb-3 h-[72px] w-[72px] select-none object-contain" />
                          : <span aria-hidden className="mb-3 grid h-[72px] w-[72px] place-items-center rounded-full border-2 border-dashed border-outline-variant/70 text-2xl text-on-surface-variant">＋</span>}
                        <span className="font-medium">Meu Pet</span><span className="mt-1 text-caption text-on-surface-variant">Envie sua própria imagem PNG, WebP ou GIF.</span>
                      </button>
                      <div className="mt-3 flex items-center gap-3">
                        <button type="button" onClick={() => choosePetSprite('idle')} className="text-caption font-medium text-primary">{petSettings.customSprites?.idle || petSettings.customSprite ? 'Trocar' : 'Escolher imagem'}</button>
                        {(petSettings.customSprites?.idle || petSettings.customSprite) && <button type="button" onClick={() => void removePetSprite('idle')} className="text-caption text-on-surface-variant">Remover</button>}
                      </div>
                    </div>
                    <input ref={petFileRef} type="file" accept="image/png,image/webp,image/gif" className="sr-only" onChange={(event) => void handlePetSpriteFile(event)} />
                  </div>
                  {petSettings.skin === 'custom' && <section data-setting="pet-custom-sprites" className="rounded-xl border border-outline-variant/30 bg-surface-container/40 p-3">
                    <h4 className="mb-3 font-body-md font-medium">Imagens por estado</h4>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                      {([
                        { mood: 'idle', title: 'Normal' }, { mood: 'alert', title: 'Hover' }, { mood: 'active', title: 'Transmitindo' },
                        { mood: 'away', title: 'Ausente' }, { mood: 'sad', title: 'Triste' }, { mood: 'surprise', title: 'Surpresa' },
                      ] as const).map(({ mood, title }) => {
                        const sprite = petSettings.customSprites?.[mood] ?? (mood === 'idle' ? petSettings.customSprite : null);
                        return <div key={mood} className="flex flex-col items-center gap-2 rounded-xl border border-outline-variant/30 bg-surface-container/60 p-3 text-center">
                          {sprite ? <img src={sprite} alt={`Pet ${title}`} className="h-14 w-14 select-none object-contain" /> : <span aria-hidden className="h-14 w-14 rounded-full border border-dashed border-outline-variant/60 bg-surface-container/50" />}
                          <span className="text-caption font-medium">{title} <span className="text-on-surface-variant">({mood})</span></span>
                          <div className="flex items-center gap-3">
                            <button type="button" onClick={() => choosePetSprite(mood)} className="text-caption font-medium text-primary">{sprite ? 'Trocar' : 'Enviar'}</button>
                            {sprite && <button type="button" onClick={() => void removePetSprite(mood)} className="text-caption text-on-surface-variant">Remover</button>}
                          </div>
                        </div>;
                      })}
                    </div>
                    <p className="mt-3 text-caption text-on-surface-variant">PNG, WebP ou GIF até 2 MB por estado.</p>
                    {petSpriteError && <p role="alert" className="mt-2 text-caption text-error">{petSpriteError}</p>}
                  </section>}
                  <section data-setting="pet-size-position" className="rounded-xl border border-outline-variant/30 bg-surface-container/40 p-4">
                    <div className="mb-3 flex items-center justify-between"><p className="font-body-md font-medium">Tamanho e posição</p><span className="text-caption text-on-surface-variant">{Math.round((petSettings.scale ?? 1) * 100)}%</span></div>
                    <div className="flex items-center gap-3"><input aria-label="Tamanho do Pet" type="range" min={70} max={150} step={5} value={Math.round((petSettings.scale ?? 1) * 100)} onChange={(event) => { const next = { ...petSettings, scale: Number(event.target.value) / 100 }; setPetSettings(next); savePetSettings(next); void invoke('apply_pet_settings', { settings: next }).catch(() => {}); void emitTo('pet', 'telinha-pet-settings', next).catch(() => {}); }} className="min-w-0 flex-1 accent-primary" /><button type="button" onClick={() => { const next = { ...petSettings, scale: 1 }; setPetSettings(next); savePetSettings(next); void invoke('apply_pet_settings', { settings: next }).catch(() => {}); void emitTo('pet', 'telinha-pet-settings', next).catch(() => {}); }} className="text-caption text-primary hover:underline">Restaurar 100%</button></div>
                    <p className="mb-2 mt-4 text-caption font-medium text-on-surface-variant">Posição rápida na tela</p>
                    <div className="grid grid-cols-2 gap-2">{([{id:'top-left',label:'Superior esquerdo'},{id:'top-right',label:'Superior direito'},{id:'bottom-left',label:'Inferior esquerdo'},{id:'bottom-right',label:'Inferior direito'}] as const).map((corner) => <button key={corner.id} type="button" aria-pressed={petSettings.position === corner.id} onClick={() => { const next = { ...petSettings, position: corner.id }; setPetSettings(next); savePetSettings(next); void invoke('move_pet_to_corner', { corner: corner.id }).catch(() => {}); void invoke('apply_pet_settings', { settings: next }).catch(() => {}); void emitTo('pet', 'telinha-pet-settings', next).catch(() => {}); }} className={`rounded-lg border px-3 py-2 text-left text-caption ${petSettings.position === corner.id ? 'border-primary bg-primary/10 text-primary' : 'border-outline-variant/40 bg-surface-container/60'}`}>{corner.label}</button>)}</div>
                  </section>
                  <div data-setting="pet-behavior"><p className="mb-2 font-body-md font-medium">Comportamento e posição</p><div className="grid gap-2">{([{id:'free',title:'Sempre no topo · livre na tela'},{id:'discord',title:'Acompanhar um app'},{id:'desktop',title:'Apenas na área de trabalho'}] as const).map((mode) => <button key={mode.id} type="button" onClick={() => setPetSettings((p) => ({ ...p, behavior: mode.id }))} className={`rounded-xl border p-3 text-left ${petSettings.behavior === mode.id ? 'border-primary bg-primary/10' : 'border-outline-variant/40 bg-surface-container/60'}`}>{mode.title}</button>)}</div>
                    {petSettings.behavior === 'discord' && <div className="mt-3 rounded-xl border border-outline-variant/30 bg-surface-container/50 p-3">
                      <div className="flex flex-col gap-2">
                        <label htmlFor="pet-target-app" className="text-caption font-medium">App para acompanhar</label>
                        <select id="pet-target-app" value={petApp} onChange={(event) => setPetSettings((p) => ({ ...p, targetApp: event.target.value }))} className="w-full rounded-lg border border-outline-variant/40 bg-surface-container-high px-3 py-2 text-sm text-on-surface">
                          {petAppOptions(openApps, petApp, showAllPetApps).map((app) => <option key={app.id} value={app.id}>{app.label}</option>)}
                        </select>
                        <div className="flex items-center justify-between gap-3">
                          <p className={`text-caption ${openAppsError ? 'text-error' : 'text-on-surface-variant'}`}>{openAppsError ? 'Não foi possível listar os apps abertos.' : 'O Pet aparece quando o app está aberto na tela.'}</p>
                          <button type="button" aria-pressed={showAllPetApps} onClick={() => setShowAllPetApps((all) => !all)} className="shrink-0 text-caption font-medium text-primary">{showAllPetApps ? 'Só apps comuns' : 'Mostrar todos'}</button>
                        </div>
                      </div>
                    </div>}
                  </div>
                </div>}
                {section === 'appearance' && (
                  <>
                    <div data-setting="theme" className="rounded-xl">
                      <ThemeSettingsTab preference={themePref} onChange={changeTheme} />
                    </div>
                    <LayoutSettingsSection
                      desktop={desktop}
                      titlebar={settings.titlebar}
                      sidebarExpanded={settings.sidebarExpanded}
                      onTitlebarChange={(titlebar) => update('titlebar', titlebar)}
                      onSidebarExpandedChange={(sidebarExpanded) => update('sidebarExpanded', sidebarExpanded)}
                      dockExpanded={settings.dockExpanded}
                      onDockExpandedChange={(dockExpanded) => update('dockExpanded', dockExpanded)}
                    />
                  </>
                )}

                {section === 'diagnostics' && (
                  <>
                    <div data-setting="diagnostics-recording" className="flex items-center justify-between gap-4 p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
                      <div className="flex flex-col gap-1 pr-2">
                        <span className="font-body-md text-body text-on-surface font-medium">Coleta automática de registros</span>
                        <span className="text-caption text-on-surface-variant">Registra métricas de transmissões e conexões P2P localmente. Essas métricas não vão para o servidor: ele só recebe se a live abriu e o tipo de rota, sem IP. Ao desativar, os registros já coletados continuam disponíveis para exportação.</span>
                        <span className="text-caption text-on-surface-variant">{diagnosticsRecording ? 'Ativada' : 'Desativada'}</span>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-label="Coleta automática de registros"
                        aria-checked={diagnosticsRecording}
                        disabled={exportingLogs}
                        onClick={() => setDiagnosticsRecording(!diagnosticsRecording)}
                        className={switchClass(diagnosticsRecording)}
                      >
                        <span className={switchKnob(diagnosticsRecording)} />
                      </button>
                    </div>
                    <div data-setting="export-logs" className="flex flex-col gap-2 p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
                      <div className="flex flex-col gap-1">
                        <span className="font-body-md text-body text-on-surface font-medium">Exportar registros</span>
                        <span className="text-caption text-on-surface-variant">Cria um ZIP com os relatórios armazenados e as conexões ainda abertas. A limpeza só acontece depois que o arquivo é salvo.</span>
                      </div>
                      {exportWarning && (
                        <div className="flex flex-col gap-2">
                          <FeedbackBanner tone="warning" message={exportWarning} />
                          <div>
                            <Button variant="secondary" onClick={() => setDiagnosticsRecording(true)}>Ligar coleta</Button>
                          </div>
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="primary"
                          icon="download"
                          onClick={() => void handleExportLogs()}
                          disabled={exportingLogs || deletingLogs || Boolean(exportWarning)}
                        >
                          {exportingLogs ? 'Preparando ZIP…' : 'Exportar logs ZIP'}
                        </Button>
                        <Button variant="ghost" icon="delete" data-setting="delete-logs" onClick={() => setConfirmDeleteLogs(true)} disabled={exportingLogs || confirmDeleteLogs}>
                          Apagar registros
                        </Button>
                      </div>
                      {confirmDeleteLogs && (
                        <div role="alertdialog" aria-label="Apagar registros" className="flex items-center justify-between gap-3 rounded-lg border border-red-400/30 bg-red-500/[0.06] px-3 py-2 animate-pop-in">
                          <span className="min-w-0 truncate text-label text-on-surface">Apagar todos os registros salvos?</span>
                          <div className="flex shrink-0 gap-2">
                            <Button variant="ghost" size="sm" onClick={() => setConfirmDeleteLogs(false)} disabled={deletingLogs}>Cancelar</Button>
                            <Button variant="danger" size="sm" icon="delete" onClick={() => void handleDeleteLogs()} disabled={deletingLogs}>
                              {deletingLogs ? 'Apagando…' : 'Apagar'}
                            </Button>
                          </div>
                        </div>
                      )}
                      {exportLogsFeedback && (
                        /não foi possível|falhou|Erro/i.test(exportLogsFeedback)
                          ? <FeedbackBanner tone="error" message={exportLogsFeedback} />
                          : <p role="status" className="text-caption text-on-surface-variant">{exportLogsFeedback}</p>
                      )}
                    </div>
                  </>
                )}

                {section === 'report' && (
                  <div className="flex flex-col gap-3">
                    <button
                      type="button"
                      data-setting="report-problem"
                      onClick={() => setReportMode('auto')}
                      className="flex items-center gap-3 rounded-xl border border-outline-variant/30 bg-surface-container/60 p-3 text-left cursor-pointer transition-[border-color,background-color,transform] duration-quick ease-out hover:border-primary/50 hover:bg-surface-container active:scale-[0.99]"
                    >
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-primary-container/30 bg-primary-container/10 text-primary">
                        <Icon name="warning" size={18} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-body font-medium text-on-surface">Encontrei um problema</span>
                        <span className="block pt-0.5 text-caption text-on-surface-variant">O app coleta versão, navegador e os últimos diagnósticos e abre uma issue. Você conta o que aconteceu.</span>
                      </span>
                      <Icon name="chevron_right" size={16} className="shrink-0 text-outline" />
                    </button>
                    <button
                      type="button"
                      data-setting="report-manual"
                      onClick={() => setReportMode('manual')}
                      className="flex items-center gap-3 rounded-xl border border-outline-variant/30 bg-surface-container/60 p-3 text-left cursor-pointer transition-[border-color,background-color,transform] duration-quick ease-out hover:border-primary/50 hover:bg-surface-container active:scale-[0.99]"
                    >
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-primary-container/30 bg-primary-container/10 text-primary">
                        <Icon name="edit" size={18} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-body font-medium text-on-surface">Criar issue manualmente</span>
                        <span className="block pt-0.5 text-caption text-on-surface-variant">Para sugerir uma melhoria ou descrever um bug com suas palavras.</span>
                      </span>
                      <Icon name="chevron_right" size={16} className="shrink-0 text-outline" />
                    </button>
                    <div className="flex items-start gap-3 rounded-xl border border-outline-variant/30 bg-surface-container/60 p-3 text-on-surface-variant">
                      <Icon name="security" size={20} className="mt-0.5 shrink-0 text-primary" />
                      <span className="text-label leading-relaxed">O relato não inclui imagem, som, IP nem apelido. Só o texto que você escrever e o contexto técnico aparecem na issue.</span>
                    </div>
                  </div>
                )}

                {section === 'party' && <PartyPluginsSection />}

                {section === 'app' && desktop && <DesktopAppSection />}

                {section === 'integrations' && (
                  <>
                    <DiscordAccountSection />
                    <div data-setting="discord-follow" className="rounded-xl">
                      <div className="flex items-center justify-between p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
                        <div className="flex flex-col gap-0.5 pr-3">
                          <span className="font-body-md text-body text-on-surface font-medium leading-none">Seguir o Discord</span>
                          <span className="text-caption pt-0.5 text-on-surface-variant">Com o modo ligado, o app fica sempre na sala do canal de voz do Discord em que você está: entra, troca e sai junto com você. Só vale com o Discord conectado. Quem sai da sala de propósito não é puxado de volta até mudar de canal.</span>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={settings.discordFollow}
                          aria-label="Seguir o Discord"
                          onClick={() => update('discordFollow', !settings.discordFollow)}
                          className={switchClass(settings.discordFollow)}
                        >
                          <span className={switchKnob(settings.discordFollow)} />
                        </button>
                      </div>
                    </div>
            {desktop && discordAdminRestart && <DiscordAdminNotice />}
            <div data-setting="discord-hide" className="empty:hidden rounded-xl">
            {desktop && showDiscordHide && (
              <div className="flex items-center justify-between p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
                <div className="flex flex-col gap-0.5 pr-3">
                  <span className="font-body-md text-body text-on-surface font-medium leading-none">Ocultar atividade no Discord</span>
                  <span className="text-caption pt-0.5 text-on-surface-variant">O status não mostra o código nem o botão de entrada. Sala com senha já fica oculta.</span>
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
            </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>


        {/* Rodapé fixo: o degradê indica que há mais conteúdo rolando por baixo. */}
        <div className="relative shrink-0 flex items-center justify-end gap-2 px-6 py-4 border-t border-line-soft bg-surface-container-low">
          <div aria-hidden className="pointer-events-none absolute inset-x-0 -top-8 h-8 bg-gradient-to-t from-surface-container-low to-transparent" />
          <Button variant="ghost" onClick={requestClose}>Cancelar</Button>
          <Button variant="primary" icon="check" onClick={handleSave}>Salvar</Button>
        </div>
      </m.div>
      {reportMode && <ProblemReportDialog mode={reportMode} onClose={() => setReportMode(null)} />}
    </m.div>
  );
}
