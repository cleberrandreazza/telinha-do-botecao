import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { emitTo, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { AnimatePresence, animate, motion, useIsPresent, useMotionValue, type Variants } from 'motion/react';
import { Activity, AppWindow, Check, Clapperboard, Link2, LogIn, LogOut, Loader2, MonitorUp, PictureInPicture2, Plus, MessageSquare, RefreshCw, Settings, Settings2, SquareStop, Users, X } from 'lucide-react';
import { readDiscordSessionToken } from '../lib/discordAccount';
import { DISCORD_SYNC_MESSAGES, type DiscordSyncResult } from '../lib/discordFollow';
import { loadPetSettings, type PetMood, type PetSettings } from '../lib/petSettings';
import { initialPetTransientMood, isPetAway, isStalePetGeneration, PET_SAD_DURATION_MS, reducePetTransientMood, resolvePetMood, type PetTransientMoodEvent } from '../lib/petMood';
import { applyStoredTheme, applyTheme, saveThemePreference, THEME_KEY, type ThemeId } from '../lib/theme';
import { loadSettings } from './SettingsModal';
import { HoverHint } from './HoverHint';
import { playSound, setSoundVolumes, setSoundsEnabled, voicePresenceSounds } from '../lib/sounds';
const petSprites = import.meta.glob('../assets/pet/*.png', { eager: true, import: 'default' }) as Record<string, string>;
const slotPetSprites = import.meta.glob('../assets/pet/{slot2,slot3,slot4}/*.png', {
  eager: true,
  import: 'default',
}) as Record<string, string>;
const moodFileName: Record<PetMood, string> = {
  alert: 'hover.png',
  active: 'active.png',
  away: 'away.png',
  sad: 'sad.png',
  surprise: 'surprise.png',
  idle: 'idle.png',
};

const idlePetSprite = petSprites['../assets/pet/idle.png'];
const petMoodSprites: Record<PetMood, string> = {
  alert: petSprites['../assets/pet/hover.png'] ?? idlePetSprite,
  active: petSprites['../assets/pet/active.png'] ?? idlePetSprite,
  away: petSprites['../assets/pet/away.png'] ?? idlePetSprite,
  sad: petSprites['../assets/pet/sad.png'] ?? idlePetSprite,
  surprise: petSprites['../assets/pet/surprise.png'] ?? idlePetSprite,
  idle: idlePetSprite,
};

function getSlotPetSprite(slot: 'slot2' | 'slot3' | 'slot4', mood: PetMood): string | undefined {
  return (
    slotPetSprites[`../assets/pet/${slot}/${moodFileName[mood]}`] ??
    slotPetSprites[`../assets/pet/${slot}/idle.png`]
  );
}

type PetAction = 'share' | 'party' | 'settings' | 'invite';
type PetLiveAction = 'switch-capture' | 'live-preview' | 'live-diagnostics' | 'live-settings' | 'stop-sharing';
type PetPerson = { id: string; nickname: string; status: 'live' | 'party' | 'idle'; partyId?: string; isSelf?: boolean; voiceChannelId?: string | null; voiceChannelKind?: string };
type ActivePopover = 'live' | 'room' | 'participants' | null;

// clipPath reveals the pill without stretching its border/blur like scaleX did.
const dockVariants: Variants = {
  collapsed: {
    opacity: 0,
    scale: 0.78,
    y: -6,
    transition: { delay: 0.16, duration: 0.24, ease: [0.4, 0, 0.2, 1] },
  },
  expanded: {
    opacity: 1,
    scale: 1,
    y: 0,
    transition: { type: 'spring', stiffness: 320, damping: 24 },
  },
};

const dockItemVariants: Variants = {
  collapsed: {
    opacity: 0,
    scale: 0.85,
    filter: 'blur(4px)',
    transition: { duration: 0.16, ease: 'easeIn' },
  },
  expanded: {
    opacity: 1,
    scale: 1,
    filter: 'blur(0px)',
    transition: { duration: 0.18, ease: 'easeOut' },
  },
};

const dockTrackVariants: Variants = {
  collapsed: {
    pointerEvents: 'none',
    transition: { staggerChildren: 0.035, staggerDirection: -1 },
  },
  expanded: {
    pointerEvents: 'auto',
    transition: { staggerChildren: 0.045, delayChildren: 0.08 },
  },
};

const DOCK_CLOSE_DELAY = 220;

const POPOVER_WIDTH = 230;
const MAX_VISIBLE_PARTICIPANTS = 3;

const CONFIRM_DURATION = 2000;

// Centro de cada ícone da dock em relação à borda esquerda do painel.
const POPOVER_ORIGIN_X: Record<Exclude<ActivePopover, null>, number> = { live: 18, room: 85, participants: 115 };

const popoverItemMotion = (index: number) => ({
  initial: { opacity: 0.4, y: 4 },
  animate: { opacity: 1, y: 0 },
  transition: { delay: index * 0.02, duration: 0.16, ease: [0.2, 0.8, 0.2, 1] },
}) as const;

type PopoverPanelContext = { isOpening: () => boolean; reportHeight: (height: number) => void };
const PopoverPanelContext = createContext<PopoverPanelContext>({ isOpening: () => true, reportHeight: () => {} });

// Painel único: abre já acima da dock e, ao trocar de menu, só ajusta a altura.
function DockPopoverPanel({ originX, below, onHeight, children }: { originX: number; below: boolean; onHeight: (height: number) => void; children: ReactNode }) {
  const height = useMotionValue(0);
  const targetHeight = useRef<number | null>(null);
  const [panel] = useState<PopoverPanelContext>(() => ({
    isOpening: () => targetHeight.current === null,
    reportHeight: (next) => {
      if (targetHeight.current === next) return;
      if (targetHeight.current === null) height.set(next);
      else animate(height, next, { type: 'spring', stiffness: 480, damping: 42 });
      targetHeight.current = next;
      onHeight(next);
    },
  }));
  return (
    <motion.div
      initial={{ y: below ? -6 : 6, scale: 0.97, opacity: 0, pointerEvents: 'none' }}
      animate={{
        y: 0,
        scale: 1,
        opacity: 1,
        pointerEvents: 'auto',
        transition: { type: 'spring', stiffness: 520, damping: 38, opacity: { duration: 0.12, ease: 'easeOut' } },
      }}
      exit={{ y: below ? -4 : 4, opacity: 0, pointerEvents: 'none', transition: { duration: 0.12, ease: 'easeOut' } }}
      style={{ width: POPOVER_WIDTH, height, borderRadius: 20, transformOrigin: `${originX}px ${below ? '0%' : '100%'}` }}
      className="pointer-events-auto relative col-start-1 row-start-1 self-end justify-self-center overflow-hidden border border-line bg-surface-container text-on-surface shadow-[0_8px_20px_rgba(0,0,0,.5)]"
    >
      <PopoverPanelContext.Provider value={panel}>
        <AnimatePresence>{children}</AnimatePresence>
      </PopoverPanelContext.Provider>
    </motion.div>
  );
}

// Conteúdo de um menu. Fica preso à base do painel, para as linhas não andarem quando a altura muda.
function DockPopover({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  const { isOpening, reportHeight } = useContext(PopoverPanelContext);
  const [opening] = useState(isOpening);
  const isPresent = useIsPresent();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !isPresent) return;
    const measure = () => reportHeight(element.offsetHeight + 2); // + bordas do painel
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [isPresent, reportHeight]);
  return (
    <motion.div
      ref={ref}
      id={id}
      role="dialog"
      aria-label={label}
      initial={{ opacity: opening ? 1 : 0 }}
      animate={{ opacity: 1, transition: { duration: 0.12 } }}
      exit={{ opacity: 0, transition: { duration: 0.08, ease: 'easeOut' } }}
      className={`absolute inset-x-0 bottom-0 flex flex-col p-2 ${isPresent ? '' : 'pointer-events-none'}`}
    >
      {children}
    </motion.div>
  );
}

function ConfirmableIcon({ confirmed, children }: { confirmed: boolean; children: ReactNode }) {
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      <motion.span
        key={confirmed ? 'check' : 'icon'}
        initial={{ opacity: 0, scale: 0.5, filter: 'blur(2px)' }}
        animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
        exit={{ opacity: 0, scale: 0.5, filter: 'blur(2px)' }}
        transition={{ type: 'spring', stiffness: 500, damping: 30 }}
        className="grid place-items-center"
      >
        {confirmed ? <Check size={15} strokeWidth={2.5} /> : children}
      </motion.span>
    </AnimatePresence>
  );
}

function PetSprite({
  alert,
  hovered,
  mood,
  onError,
  bouncing,
  skin,
  customSprite,
  facing,
  spriteSize,
}: {
  alert: boolean;
  hovered: boolean;
  mood: PetMood;
  onError: () => void;
  bouncing: boolean;
  skin: PetSettings['skin'];
  customSprite?: string | null;
  facing: 'left' | 'right';
  spriteSize: number;
}) {
  const [failedAsset, setFailedAsset] = useState<string | null>(null);
  const source = skin === 'retro' ? petMoodSprites[mood] ?? idlePetSprite : null;
  const spriteMotion = alert
    ? { y: [0, -10, 0, -6, 0] }
    : { y: hovered ? [0, -3, 0] : 0 };
  const spriteTransition = alert
    ? { duration: 0.65, repeat: Infinity, repeatDelay: 0.4 }
    : bouncing ? { duration: 0.5, repeat: Infinity } : { duration: 0.15 };

  if (skin === 'custom' && customSprite) {
    return (
      <motion.div initial={false} animate={spriteMotion} transition={spriteTransition} style={{ width: spriteSize, height: spriteSize }} className="shrink-0">
        <img src={customSprite} alt="Pet personalizado" draggable={false} style={{ width: spriteSize, height: spriteSize, transform: facing === 'left' ? 'scaleX(-1)' : 'scaleX(1)' }} className="select-none object-contain" />
      </motion.div>
    );
  }

  if (skin === 'custom') {
    return <span aria-label="Adicione uma imagem para o seu Pet" style={{ width: spriteSize, height: spriteSize }} className="grid place-items-center rounded-full border-2 border-dashed border-outline-variant/70 text-2xl text-on-surface-variant">＋</span>;
  }

  if (skin === 'slot2' || skin === 'slot3' || skin === 'slot4') {
    const slotSprite = getSlotPetSprite(skin, mood);
    return slotSprite
      ? <motion.div initial={false} animate={spriteMotion} transition={spriteTransition} style={{ width: spriteSize, height: spriteSize }} className="shrink-0"><img src={slotSprite} alt="Pet da Telinha" draggable={false} style={{ width: spriteSize, height: spriteSize, transform: facing === 'left' ? 'scaleX(-1)' : 'scaleX(1)' }} className="select-none object-contain [image-rendering:pixelated]" /></motion.div>
      : <span aria-label="Prévia do Pet em breve" style={{ width: spriteSize, height: spriteSize }} className="rounded-2xl border border-dashed border-outline-variant/60 bg-surface-container/50" />;
  }

  if (skin === 'none') return null;

  if (source && failedAsset !== source) {
    return (
      <motion.div initial={false} animate={spriteMotion} transition={spriteTransition} style={{ width: spriteSize, height: spriteSize }} className="shrink-0">
        <img src={source} alt="Pet da Telinha" draggable={false} onError={() => { setFailedAsset(source); onError(); }} style={{ width: spriteSize, height: spriteSize, transform: facing === 'left' ? 'scaleX(-1)' : 'scaleX(1)' }} className="select-none object-contain [image-rendering:pixelated]" />
      </motion.div>
    );
  }

  return <span aria-label="Prévia do Pet indisponível" style={{ width: spriteSize, height: spriteSize }} className="rounded-2xl border border-dashed border-outline-variant/60 bg-surface-container/50" />;
}

export default function PetOverlay() {
  const [alert, setAlert] = useState(false);
  const alertStartedAtRef = useRef(0);
  const [transientMood, setTransientMood] = useState(initialPetTransientMood);
  const sad = transientMood.sad;
  const transientMoodRef = useRef(transientMood);
  transientMoodRef.current = transientMood;
  const sadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const applyTransientMood = useCallback((event: PetTransientMoodEvent) => {
    setTransientMood((current) => reducePetTransientMood(current, event));
  }, []);
  useEffect(() => {
    if (!transientMood.sad) return;
    const token = transientMood.sadToken;
    if (sadTimerRef.current !== null) globalThis.clearTimeout(sadTimerRef.current);
    sadTimerRef.current = globalThis.setTimeout(() => {
      sadTimerRef.current = null;
      setTransientMood((current) => reducePetTransientMood(current, { type: 'sad-timeout', token }));
    }, PET_SAD_DURATION_MS);
    return () => {
      if (sadTimerRef.current !== null) {
        globalThis.clearTimeout(sadTimerRef.current);
        sadTimerRef.current = null;
      }
    };
  }, [transientMood.sad, transientMood.sadToken]);
  const [reconnecting, setReconnecting] = useState(false);
  /** A reconexão é de uma sala (e não só do servidor, na tela inicial). */
  const [reconnectingRoom, setReconnectingRoom] = useState(false);
  const previousReconnectingRef = useRef(false);
  const [away, setAway] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      const idleMs = await invoke<number | null>('system_idle_ms').catch(() => null);
      if (cancelled) return;
      const next = isPetAway(idleMs);
      setAway(next);
      // Ausente, olha mais vezes para acordar logo que a pessoa volta.
      timer = globalThis.setTimeout(() => void check(), next ? 1000 : 5000);
    };
    void check();
    return () => {
      cancelled = true;
      globalThis.clearTimeout(timer);
    };
  }, []);
  const [busyAction, setBusyAction] = useState<PetAction | null>(null);
  const [spriteFailed, setSpriteFailed] = useState(false);
  const [discordAuthenticated, setDiscordAuthenticated] = useState(() => Boolean(readDiscordSessionToken()));
  const [roomActive, setRoomActive] = useState(false);
  const [discordRoom, setDiscordRoom] = useState(false);
  const [participants, setParticipants] = useState<PetPerson[]>([]);
  const [activePopover, setActivePopover] = useState<ActivePopover>(null);
  const [sharing, setSharing] = useState(false);
  const [chatUnread, setChatUnread] = useState(0);
  const [inWatchParty, setInWatchParty] = useState(false);
  const [confirmedAction, setConfirmedAction] = useState<PetAction | null>(null);
  const [discordSync, setDiscordSync] = useState<'idle' | 'busy' | DiscordSyncResult>('idle');
  const discordSyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleDiscordSync = useCallback((result: DiscordSyncResult) => {
    if (discordSyncTimer.current) globalThis.clearTimeout(discordSyncTimer.current);
    setDiscordSync(result);
    discordSyncTimer.current = globalThis.setTimeout(() => setDiscordSync('idle'), result === 'ok' ? CONFIRM_DURATION : 4000);
  }, []);
  useEffect(() => () => {
    if (discordSyncTimer.current) globalThis.clearTimeout(discordSyncTimer.current);
  }, []);
  const [surprised, setSurprised] = useState(false);
  const surpriseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerSurprise = useCallback(() => {
    setSurprised(true);
    if (surpriseTimerRef.current) globalThis.clearTimeout(surpriseTimerRef.current);
    surpriseTimerRef.current = globalThis.setTimeout(() => setSurprised(false), 3500);
  }, []);
  useEffect(() => () => {
    if (surpriseTimerRef.current) globalThis.clearTimeout(surpriseTimerRef.current);
  }, []);

  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashConfirmed = useCallback((action: PetAction) => {
    if (confirmTimer.current) globalThis.clearTimeout(confirmTimer.current);
    setConfirmedAction(action);
    confirmTimer.current = globalThis.setTimeout(() => setConfirmedAction(null), CONFIRM_DURATION);
  }, []);
  useEffect(() => () => {
    if (confirmTimer.current) globalThis.clearTimeout(confirmTimer.current);
  }, []);
  const [petSettings, setPetSettings] = useState<PetSettings>(() => loadPetSettings());
  // Perto do topo da tela os menus abrem para baixo da dock (quem mede é o app).
  const [popoverBelow, setPopoverBelow] = useState(false);
  const [popoverHeight, setPopoverHeight] = useState(0);
  const justDragged = useRef(false);
  const spriteSize = Math.round(72 * Math.min(1.5, Math.max(0.7, petSettings.scale ?? 1)));
  const petVisibleRef = useRef(petSettings.visible);
  petVisibleRef.current = petSettings.visible;
  const previousParticipantsRef = useRef<PetPerson[] | null>(null);
  const previousRoomActiveRef = useRef<boolean | null>(null);
  const [hovered, setHovered] = useState(false);
  const [facing, setFacing] = useState<'left' | 'right'>('right');
  const pointer = useRef<{ x: number; y: number; dragging: boolean } | null>(null);
  const window = getCurrentWindow();

  useEffect(() => {
    applyStoredTheme();
  }, []);

  useEffect(() => {
    // O Pet tem perfil próprio do WebView2: este localStorage não é o da janela principal. As
    // preferências reais chegam por `telinha-sound-settings` (no telinha-pet-ready e ao salvar).
    const syncSoundSettings = () => {
      const saved = loadSettings();
      setSoundsEnabled(saved.eventSounds);
      setSoundVolumes(saved.soundVolumes);
    };
    syncSoundSettings();
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'botecao-settings' || event.key === null) syncSoundSettings();
    };
    globalThis.window.addEventListener('storage', onStorage);
    return () => {
      globalThis.window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void listen<'left' | 'right'>('telinha-pet-facing', ({ payload }) => setFacing(payload))
      .then((stop) => { if (cancelled) stop(); else unlisten = stop; })
      .catch(() => {});
    return () => { cancelled = true; unlisten?.(); };
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void listen<{ generation?: number } | undefined>('telinha-pet-sad', ({ payload }) => {
      const generation = payload?.generation;
      if (isStalePetGeneration(generation, transientMoodRef.current.activeGeneration)) return;
      if (petVisibleRef.current) playSound('pet-sad');
      applyTransientMood({ type: 'sad', generation });
    }).then((stop) => { if (cancelled) stop(); else unlisten = stop; }).catch(() => {});
    return () => { cancelled = true; unlisten?.(); };
  }, [applyTransientMood]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void window
      .onFocusChanged(({ payload: focused }) => {
        if (!focused) {
          setHovered(false);
          setActivePopover(null);
        } else {
          applyStoredTheme();
        }
      })
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch(() => { });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [window]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === THEME_KEY || event.key === null) applyStoredTheme();
    };
    globalThis.window.addEventListener('storage', onStorage);
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void listen<{ id: ThemeId; animate?: boolean }>('telinha-theme-changed', ({ payload }) => {
      saveThemePreference({ followSystem: false, id: payload.id });
      applyTheme(payload.id, { animate: payload.animate !== false });
    }).then((stop) => {
      if (cancelled) stop();
      else unlisten = stop;
    }).catch(() => {});
    return () => {
      cancelled = true;
      globalThis.window.removeEventListener('storage', onStorage);
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const closeOnOutsidePointer = (event: globalThis.PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.closest('[data-pet-overlay-control]')) {
        setHovered(false);
        setActivePopover(null);
      }
    };
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    return () => document.removeEventListener('pointerdown', closeOnOutsidePointer);
  }, []);

  useEffect(() => {
    if (!sharing) setActivePopover((active) => active === 'live' ? null : active);
  }, [sharing]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void listen<{ type?: string; showAlert?: boolean }>('telinha-pet-alert', ({ payload }) => {
      if (payload?.type === 'message' && petVisibleRef.current){  
        playSound('message');
      };
      triggerSurprise();
      if (payload?.showAlert === false) return;
      alertStartedAtRef.current = Date.now();
      setAlert(true);
      globalThis.setTimeout(() => setAlert(false), 4000);
    })
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch(() => { });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    void listen<PetSettings>('telinha-pet-settings', ({ payload }) => setPetSettings(payload))
      .then((unlisten) => {
        if (cancelled) unlisten();
        else stop = unlisten;
      })
      .catch(() => { });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    void invoke<Partial<PetSettings> | null>('load_pet_settings')
      .then((saved) => {
        if (!mounted || !saved) return;
        // Só sincroniza a UI. A visibilidade da janela nativa é decidida pela
        // política (sala ativa + preferência + esconde manual); `hide_pet_window`
        // é reservado ao esconde manual explícito.
        setPetSettings((current) => ({ ...current, ...saved }));
      })
      .catch(() => { });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const stops: Array<() => void> = [];
    void listen<{ url: string }>('telinha-room-invite-created', async ({ payload }) => {
      try {
        await navigator.clipboard.writeText(payload.url);
      } catch {
        const input = document.createElement('textarea');
        input.value = payload.url;
        input.style.position = 'fixed';
        input.style.opacity = '0';
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        input.remove();
      }
      if (petVisibleRef.current) playSound('pet-copy');
      flashConfirmed('invite');
    })
      .then((unlisten) => {
        if (cancelled) unlisten();
        else stops.push(unlisten);
      })
      .catch(() => { });
    return () => {
      cancelled = true;
      stops.forEach((unlisten) => unlisten());
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const stops: Array<() => void> = [];
    void Promise.all([
      // Registrado antes do telinha-pet-ready: a resposta da janela principal traz as preferências.
      listen<{ eventSounds?: unknown; soundVolumes?: unknown }>('telinha-sound-settings', ({ payload }) => {
        setSoundsEnabled(payload.eventSounds !== false);
        setSoundVolumes(payload.soundVolumes);
      }),
       listen<{ reconnecting: boolean; room?: boolean }>('telinha-pet-connection-state', ({ payload }) => {
        const nextReconnecting = payload.reconnecting === true;
        if (nextReconnecting && !previousReconnectingRef.current && petVisibleRef.current) {
          playSound('pet-sad');
        } else if (!nextReconnecting && previousReconnectingRef.current && petVisibleRef.current) {
          playSound('peer-joined');
        }
        previousReconnectingRef.current = nextReconnecting;
        setReconnecting(nextReconnecting);
        setReconnectingRoom(nextReconnecting && payload.room === true);
      }),
      listen<{ connected: boolean }>('telinha-discord-auth', (event) =>
        setDiscordAuthenticated(event.payload.connected)
      ),
      listen<{ result: DiscordSyncResult }>('telinha-pet-discord-sync', ({ payload }) => settleDiscordSync(payload.result)),
      listen<{ active: boolean; discordRoom?: boolean; participants?: PetPerson[]; generation?: number }>(
        'telinha-pet-room-state',
        (event) => {
          applyTransientMood({ type: 'room-state', active: event.payload.active, generation: event.payload.generation });
          const nextParticipants = event.payload.participants ?? [];
          const previousParticipants = previousParticipantsRef.current;
          if (previousParticipants && previousRoomActiveRef.current && event.payload.active && petVisibleRef.current) {
            const previousById = new Map(previousParticipants.map((person) => [person.id, person]));
            const nextById = new Map(nextParticipants.map((person) => [person.id, person]));
            for (const person of nextParticipants) {
              const previous = previousById.get(person.id);
              if (!previous) {
                if (!person.isSelf) {playSound('peer-joined'); triggerSurprise();}
              } else if (previous.voiceChannelId !== person.voiceChannelId) {
                const awayIds = new Set([previous, person].filter((item) => item.voiceChannelKind === 'away').map((item) => item.voiceChannelId).filter((id): id is string => Boolean(id)));
                for (const kind of voicePresenceSounds(previous.voiceChannelId, person.voiceChannelId, awayIds)) playSound(kind);
              }
              if (previous && previous.status !== 'live' && person.status === 'live') {playSound('stream-started'); triggerSurprise();}
            }
            for (const person of previousParticipants) {
              if (!person.isSelf && !nextById.has(person.id)) playSound('peer-left');
            }
          }
          previousParticipantsRef.current = nextParticipants;
          previousRoomActiveRef.current = event.payload.active;
          setRoomActive(event.payload.active);
          setDiscordRoom(event.payload.discordRoom === true);
          setParticipants(nextParticipants);
        }
      ),
      listen<{ sharing: boolean; watchParty: boolean; viewerCount?: number; chatUnread?: number }>('telinha-pet-activity', (event) => {
        setSharing(event.payload.sharing);
        setInWatchParty(event.payload.watchParty);
        if (typeof event.payload.chatUnread === 'number') setChatUnread(event.payload.chatUnread);
      }),
      listen<boolean>('telinha-pet-popover-below', ({ payload }) => setPopoverBelow(payload)),
      listen<{ unread: number }>('telinha-pet-chat-state', ({ payload }) => setChatUnread(payload.unread)),
    ])
      .then((listeners) => {
        if (cancelled) listeners.forEach((stop) => stop());
        else {
          stops.push(...listeners);
          void emitTo('main', 'telinha-pet-ready').catch(() => {});
        }
      })
      .catch(() => { });
    return () => {
      cancelled = true;
      stops.forEach((stop) => stop());
    };
  }, [applyTransientMood]);

  const startDrag = async (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    pointer.current = { x: event.clientX, y: event.clientY, dragging: false };
  };

  const movePet = async (event: PointerEvent<HTMLElement>) => {
    const start = pointer.current;
    if (!start || start.dragging) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return;
    start.dragging = true;
    try {
      // O app acompanha o mouse até soltar e segura o Pet dentro da tela pela parte visível dele.
      await invoke('drag_pet_window');
    } catch {
      /* arraste cancelado pelo sistema */
    } finally {
      // Solto fora da janela (Pet encostado na borda), o pointerup não chega aqui.
      if (pointer.current === start) pointer.current = null;
      justDragged.current = true;
      globalThis.setTimeout(() => { justDragged.current = false; }, 100);
    }
  };

  const finishDrag = () => {
    const dragged = pointer.current?.dragging ?? false;
    pointer.current = null;
    if (!dragged && !justDragged.current) {
      if (petSettings.visible && petSettings.skin !== 'none') playSound('pet-tap');
      void window.setFocus().catch(() => { });
      setHovered(true);
    }
  };

  const runAction = async (action: PetAction) => {
    setBusyAction(action);
    try {
      await emitTo('main', 'telinha-pet-action', { action });
    } catch {
      // Falhas permanecem silenciosas no overlay.
    } finally {
      setBusyAction(null);
    }
  };

  const hidePet = async () => {
    try {
      await invoke('hide_pet_window');
    } catch {
      // Falhas permanecem silenciosas no overlay.
    }
  };

  const noPet = petSettings.skin === 'none';
  const isDockVisible = noPet || reconnecting ||hovered || activePopover !== null;
  const openPopover = isDockVisible && (activePopover !== 'live' || sharing) ? activePopover : null;
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelDockClose = () => {
    if (closeTimer.current) globalThis.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  const scheduleDockClose = () => {
    cancelDockClose();
    closeTimer.current = globalThis.setTimeout(() => {
      setHovered(false);
      setActivePopover(null);
    }, DOCK_CLOSE_DELAY);
  };
  useEffect(() => cancelDockClose, []);
  // O app só deixa clicar no bicho e no que estiver aberto; o resto da janela passa o clique adiante.
  const openPopoverHeight = openPopover ? popoverHeight : 0;
  useEffect(() => {
    void invoke('set_pet_panel', { dockOpen: isDockVisible, popoverHeight: openPopoverHeight }).catch(() => {});
  }, [isDockVisible, openPopoverHeight]);
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void listen('telinha-pet-pointer-left', () => scheduleDockClose())
      .then((stop) => { if (cancelled) stop(); else unlisten = stop; })
      .catch(() => {});
    return () => { cancelled = true; unlisten?.(); };
  }, []);
  const handleEnter = () => {
    cancelDockClose();
    setHovered(true);
  };
  const closePopovers = () => setActivePopover(null);
  const runLiveAction = async (action: PetLiveAction) => {
    setActivePopover(null);
    try {
      await emitTo('main', 'telinha-pet-action', { action });
    } catch {
      // Falhas permanecem silenciosas no overlay.
    }
  };
  const runRoomAction = async (action: 'create-room' | 'leave-room' | 'open-join-room') => {
    setActivePopover(null);
    try {
      await emitTo('main', 'telinha-pet-action', { action });
    } catch {
      // Falhas permanecem silenciosas no overlay.
    }
  };
  const copyRoomLink = async () => {
    await runAction('invite');
  };
  // Mesma ação do topo do menu lateral; a janela principal responde com o resultado.
  const syncDiscordRoom = async () => {
    if (discordSync === 'busy') return;
    if (discordSyncTimer.current) globalThis.clearTimeout(discordSyncTimer.current);
    setDiscordSync('busy');
    // A principal desiste em 8 s; este prazo só cobre uma resposta que nunca chega.
    discordSyncTimer.current = globalThis.setTimeout(() => settleDiscordSync('failed'), 10_000);
    try {
      await emitTo('main', 'telinha-pet-action', { action: 'sync-discord' });
    } catch {
      settleDiscordSync('failed');
    }
  };
  const syncFailed = discordSync !== 'idle' && discordSync !== 'busy' && discordSync !== 'ok';
  const confirmClass = (action: PetAction, idleColor = 'text-on-surface') =>
    confirmedAction === action ? 'bg-emerald-500/15 text-emerald-400' : `${idleColor} hover:bg-surface-container-highest`;
  const liveOptions: Array<{ action: PetLiveAction; label: string; icon: typeof AppWindow; danger?: boolean }> = [
    { action: 'switch-capture', label: 'Trocar janela ou tela', icon: AppWindow },
    { action: 'live-preview', label: 'Prévia da minha transmissão', icon: PictureInPicture2 },
    { action: 'live-diagnostics', label: 'Diagnóstico', icon: Activity },
    { action: 'live-settings', label: 'Configurações de transmissão', icon: Settings2 },
    { action: 'stop-sharing', label: 'Fechar transmissão', icon: SquareStop, danger: true },
  ];
  const mood: PetMood = resolvePetMood({
    reconnecting,
    sad,
    surprised,
    hovered,
    sharing,
    away,
  });
  void spriteFailed;
  void discordRoom;

  return (
    <div className={`pet-overlay-root pointer-events-none fixed inset-0 overflow-visible ${isDockVisible ? 'bg-black/[0.01]' : 'bg-transparent'}`}>
      {/* 440px: o resto da janela, embaixo, é o espaço dos menus que abrem para baixo. */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[440px]">
        <div
          data-pet-overlay-control
          onMouseEnter={() => {
            if (Date.now() - alertStartedAtRef.current >= 1500) setAlert(false);
            handleEnter();
          }}
          onMouseLeave={scheduleDockClose}
          onMouseMove={(event) => {
            const button = event.currentTarget.querySelector('button[aria-label="Pet da Telinha"]');
            if (!button) return;
            const centerX = button.getBoundingClientRect().left + button.getBoundingClientRect().width / 2;
            setFacing(event.clientX < centerX ? 'left' : 'right');
          }}
          onPointerDown={noPet ? (event) => {
            if (event.button !== 0 || (event.target instanceof Element && event.target.closest('button'))) return;
            void startDrag(event);
          } : undefined}
          onPointerMove={noPet ? (event) => void movePet(event) : undefined}
          onPointerUp={noPet ? finishDrag : undefined}
          onPointerCancel={noPet ? () => { pointer.current = null; } : undefined}
          className="pointer-events-none absolute bottom-4 left-1/2 flex -translate-x-1/2 flex-col items-center gap-1.5"
        >
          {/* Popover lives inside the hover container so moving the cursor to it never closes it. */}
          <div
            className={`${activePopover !== null ? 'pointer-events-auto bg-black/[0.01]' : 'pointer-events-none'} absolute left-1/2 z-10 grid -translate-x-1/2 ${popoverBelow ? 'top-full pt-2' : 'bottom-10 pb-2'}`}
          >
            <AnimatePresence initial={false}>
              {openPopover && (
              <DockPopoverPanel key="pet-popover" onHeight={setPopoverHeight} below={popoverBelow} originX={POPOVER_ORIGIN_X[openPopover]}>
              {openPopover === 'live' && (
                <DockPopover
                  key="live-options-popover"
                  id="pet-live-options-popover"
                  label="Controles da transmissão"
                >
                  {liveOptions.map((option, index) => (
                    <motion.button
                      key={option.action}
                      {...popoverItemMotion(index)}
                      type="button"
                      onClick={() => void runLiveAction(option.action)}
                      className={`flex w-full items-center gap-2.5 rounded-xl bg-white/[0.004] px-2 py-2 text-left text-xs font-medium transition-colors ${option.danger ? 'text-red-300 hover:bg-red-500/10' : 'text-on-surface hover:bg-surface-container-highest'}`}
                    >
                      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full">
                        <option.icon size={14} />
                      </span>
                      <span className="min-w-0 flex-1 truncate">{option.label}</span>
                    </motion.button>
                  ))}
                </DockPopover>
              )}
              {openPopover === 'room' && (
                 <DockPopover
                    key="room-options-popover"
                    id="pet-room-options-popover"
                    label="Opções da sala"
                  >
                   {reconnecting && (
                    <div
                      aria-live="polite"
                      className="mb-1.5 flex items-center gap-2 rounded-xl bg-amber-500/10 last:mb-0 px-2.5 py-1.5 text-[11px] font-medium text-amber-300"
                    >
                      <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-amber-400" />
                      <span>{reconnectingRoom ? 'Reconectando à sala…' : 'Reconectando ao servidor…'}</span>
                    </div>
                  )}
                  {(reconnecting
                    ? reconnectingRoom
                      ? [{ label: 'Desconectar', icon: LogOut, run: () => runRoomAction('leave-room'), danger: true, disabled: false }]
                      : []
                    : [
                    discordAuthenticated ? {
                      key: 'sync-discord',
                      label: discordSync === 'idle' ? 'Sincronizar sala' : discordSync === 'busy' ? 'Sincronizando…' : DISCORD_SYNC_MESSAGES[discordSync],
                      icon: discordSync === 'ok' ? Check : syncFailed ? X : RefreshCw,
                      run: syncDiscordRoom,
                      danger: false,
                      success: discordSync === 'ok',
                      busy: discordSync === 'busy',
                      wrap: syncFailed,
                      disabled: false,
                    } : {
                      label: 'Copiar link da sala',
                      icon: confirmedAction === 'invite' ? Check : Link2,
                      run: copyRoomLink,
                      danger: false,
                      success: confirmedAction === 'invite',
                      disabled: !roomActive,
                    },
                    {
                      label: 'Entrar em uma sala',
                      icon: LogIn,
                      run: () => runRoomAction('open-join-room'),
                      danger: false,
                      disabled: false,
                    },
                    ...(!roomActive
                      ? [{ label: 'Criar sala', icon: Plus, run: () => runRoomAction('create-room'), danger: false, disabled: false }]
                      : !discordRoom
                        ? [{ label: 'Desconectar', icon: LogOut, run: () => runRoomAction('leave-room'), danger: true, disabled: false }]
                        : []),
                  ]).map((option, index) => (
                    <motion.button
                      key={'key' in option ? option.key : option.label}
                      aria-busy={'busy' in option && option.busy ? true : undefined}
                      {...popoverItemMotion(index)}
                      type="button"
                      disabled={option.disabled}
                      onClick={() => {
                        if (option.disabled) return;
                        void option.run();
                      }}
                      className={`flex w-full items-center gap-2.5 rounded-xl bg-white/[0.004] px-2 py-2 text-left text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${option.danger ? 'text-red-300 enabled:hover:bg-red-500/10' : 'text-on-surface enabled:hover:bg-surface-container-highest'}`}
                    >
                      <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-full ${option.danger ? 'bg-red-500/15 text-red-300' : option.success ? 'bg-emerald-500/15 text-emerald-400' : 'bg-surface-container-high text-on-surface'}`}>
                        <option.icon size={14} className={'busy' in option && option.busy ? 'animate-spin' : undefined} />
                      </span>
                      <span aria-live={'key' in option ? 'polite' : undefined} className={`min-w-0 flex-1 ${'wrap' in option && option.wrap ? '' : 'truncate'}`}>{option.label}</span>
                    </motion.button>
                  ))}

                </DockPopover>
              )}
              {openPopover === 'participants' && (
                <DockPopover
                  key="participants-popover"
                  id="pet-participants-popover"
                  label="Pessoas na sala"
                >
                  {participants.length === 0 ? (
                    <motion.p
                      {...popoverItemMotion(0)}
                      className="py-2 text-center text-xs text-on-surface-variant"
                    >
                      Sem participantes na sala
                    </motion.p>
                  ) : (
                    participants.slice(0, MAX_VISIBLE_PARTICIPANTS).map((participant, index) => (
                      <motion.button
                        {...popoverItemMotion(index)}
                        key={participant.id}
                        type="button"
                        disabled={participant.status === 'idle'}
                        onClick={() => {
                          if (participant.isSelf && participant.status === 'live') {
                            // Mesmo fluxo de "Prévia da minha transmissão".
                            void runLiveAction('live-preview');
                          } else {
                            void emitTo(
                              'main',
                              'telinha-pet-action',
                              participant.status === 'party'
                                ? { action: 'join-party', partyId: participant.partyId }
                                : { action: 'watch', peerId: participant.id }
                            );
                          }
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl bg-white/[0.004] px-2 py-2 text-left transition-colors hover:bg-surface-container-highest disabled:cursor-default disabled:hover:bg-transparent"
                      >
                        <span
                          aria-hidden
                          className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-surface-container-high text-[11px] font-semibold text-on-surface"
                        >
                          {(participant.nickname.trim()[0] || '?').toUpperCase()}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-xs font-medium text-on-surface">
                          {participant.nickname}
                        </span>
                        <span
                          className={`shrink-0 rounded-full px-2 py-1 text-[9px] font-semibold tracking-wide ${participant.status === 'live'
                            ? 'bg-red-500/15 text-red-300'
                            : participant.status === 'party'
                              ? 'bg-sky-500/15 text-sky-300'
                              : 'bg-surface-container-high text-on-surface-variant'
                            }`}
                        >
                          {participant.status === 'live'
                            ? 'AO VIVO'
                            : participant.status === 'party'
                              ? 'EM WATCH PARTY'
                              : 'NA SALA'}
                        </span>
                      </motion.button>
                    ))
                  )}
                  {participants.length > MAX_VISIBLE_PARTICIPANTS && (
                    <motion.button
                      type="button"
                      {...popoverItemMotion(MAX_VISIBLE_PARTICIPANTS)}
                      onClick={() => {
                        closePopovers();
                        void emitTo('main', 'telinha-pet-action', { action: 'show-participants' });
                      }}
                      className="mt-1 flex w-full items-center justify-center gap-1 rounded-xl border-t border-line bg-white/[0.004] px-2 py-2 text-[11px] font-medium text-on-surface-variant transition-colors hover:bg-surface-container-highest hover:text-on-surface"
                    >
                      Ver todos ({participants.length})
                    </motion.button>
                  )}
                </DockPopover>
              )}
              </DockPopoverPanel>
              )}
            </AnimatePresence>
          </div>

          {!noPet && <button
            type="button"
            aria-label="Pet da Telinha"
            onPointerDown={(event) => {
              event.preventDefault();
              void startDrag(event);
            }}
            onPointerMove={(event) => void movePet(event)}
            onPointerUp={finishDrag}
            onPointerCancel={() => {
              pointer.current = null;
            }}
            style={{ width: spriteSize + 12, height: spriteSize + 12 }}
            className={`pointer-events-auto relative z-0 flex shrink-0 cursor-grab items-center justify-center touch-none rounded-2xl bg-transparent active:cursor-grabbing ${isDockVisible ? "after:absolute after:inset-x-0 after:top-full after:h-1.5 after:content-['']" : ''}`}
          >
  
            <PetSprite
              alert={alert}
              customSprite={petSettings.skin === 'custom' ? petSettings.customSprites?.[mood] ?? petSettings.customSprites?.idle ?? petSettings.customSprite : null}
              facing={facing}
              hovered={hovered}
              spriteSize={spriteSize}
              skin={petSettings.skin}
              bouncing={alert || hovered}
              mood={mood}
              onError={() => setSpriteFailed(true)}
            />
          </button>}

          <motion.nav
            aria-label="Acesso rápido"
            initial="collapsed"
            animate={isDockVisible ? 'expanded' : 'collapsed'}
            variants={dockVariants}
            style={{ transformOrigin: 'center' }}
            className={`relative z-20 h-10 w-[252px] rounded-full border border-line bg-surface-container text-on-surface shadow-[0_2px_10px_rgba(0,0,0,.4)] ${isDockVisible ? 'pointer-events-auto' : 'pointer-events-none'}`}
          >
            <motion.div
              initial="collapsed"
              animate={isDockVisible ? 'expanded' : 'collapsed'}
              variants={dockTrackVariants}
              className="absolute inset-0 flex items-center justify-center gap-0.5 px-1.5"
            >
              <motion.button
                variants={dockItemVariants}
                aria-label={sharing ? 'Controles da transmissão' : 'Compartilhar tela'}
                aria-haspopup={sharing ? 'dialog' : undefined}
                aria-expanded={sharing ? activePopover === 'live' : undefined}
                aria-controls={sharing ? 'pet-live-options-popover' : undefined}
                onMouseEnter={() => {
                  handleEnter();
                  setActivePopover(sharing ? 'live' : null);
                }}
                disabled={Boolean(busyAction)}
                onClick={() => {
                  if (sharing) {
                    setActivePopover('live');
                  } else {
                    setActivePopover(null);
                    void runAction('share');
                  }
                }}
                className={`grid h-7 w-7 shrink-0 place-items-center rounded-full transition-colors duration-200 ${sharing ? 'text-red-400 hover:bg-red-500/10' : 'text-on-surface hover:bg-surface-container-highest'}`}
              >
                <MonitorUp size={15} />
              </motion.button>
              <motion.button
                variants={dockItemVariants}
                aria-label="Watch Party"
                onMouseEnter={() => {
                  handleEnter();
                  setActivePopover(null);
                }}
                disabled={Boolean(busyAction)}
                onClick={(event) => {
                  closePopovers();
                  event.currentTarget.blur();
                  void runAction('party');
                }}
                className={`grid h-7 w-7 shrink-0 place-items-center rounded-full transition-colors duration-200 ${inWatchParty ? 'text-primary' : 'text-on-surface'} hover:bg-surface-container-highest`}
              >
                <Clapperboard size={15} />
              </motion.button>
              <motion.span
                variants={dockItemVariants}
                aria-hidden
                className="mx-0.5 h-4 w-px shrink-0 bg-outline-variant/40"
              />
              <motion.button
                variants={dockItemVariants}
                aria-label={reconnecting ? 'Reconectando à sala…' : 'Opções da sala'}
                aria-haspopup="dialog"
                aria-expanded={activePopover === 'room'}
                aria-controls="pet-room-options-popover"
                onMouseEnter={() => {
                  handleEnter();
                  setActivePopover('room');
                }}
                onClick={() => {
                  handleEnter();
                  setActivePopover('room');
                }}
                className={`relative grid h-7 w-7 shrink-0 place-items-center rounded-full transition-colors duration-200 ${activePopover === 'room' ? 'bg-surface-container-high' : ''} ${confirmClass('invite')}`}
              >
                {reconnecting ? (
                  <Loader2 size={15} className="animate-spin text-amber-400" />
                ) : (
                  <ConfirmableIcon confirmed={confirmedAction === 'invite'}>
                    <Link2 size={15} />
                  </ConfirmableIcon>
                )}
              </motion.button>
              <motion.button
                variants={dockItemVariants}
                aria-label={`Pessoas na sala: ${participants.length}`}
                aria-haspopup="dialog"
                aria-expanded={activePopover === 'participants'}
                aria-controls="pet-participants-popover"
                onMouseEnter={() => {
                  handleEnter();
                  setActivePopover('participants');
                }}
                onClick={() => setActivePopover((active) => active === 'participants' ? null : 'participants')}
                className={`relative grid h-7 w-7 shrink-0 place-items-center rounded-full text-on-surface transition-colors duration-150 ${activePopover === 'participants' ? 'bg-surface-container-high' : 'hover:bg-surface-container-highest'}`}
              >
                <Users size={15} className="relative z-10" />
                {participants.length > 0 && (
                  <span className="absolute -right-0.5 -top-0.5 z-10 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-primary-container px-1 text-[8px] font-bold text-on-primary">
                    {participants.length}
                  </span>
                )}
              </motion.button>
              <motion.button
                variants={dockItemVariants}
                aria-label="Chat"
                onMouseEnter={() => { handleEnter(); setActivePopover(null); }}
                onClick={(event) => { closePopovers(); event.currentTarget.blur(); void emitTo('main', 'telinha-pet-action', { action: 'chat' }); }}
                className="relative grid h-7 w-7 shrink-0 place-items-center rounded-full text-on-surface transition-colors duration-150 hover:bg-surface-container-highest"
              >
                <MessageSquare size={15} />
                {chatUnread > 0 && <span className="absolute -right-0.5 -top-0.5 z-10 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-primary-container px-1 text-[8px] font-bold text-on-primary">{chatUnread > 99 ? '99+' : chatUnread}</span>}
              </motion.button>
              <motion.span
                variants={dockItemVariants}
                aria-hidden
                className="mx-0.5 h-4 w-px shrink-0 bg-outline-variant/40"
              />
              <motion.button
                variants={dockItemVariants}
                aria-label="Configurações"
                onMouseEnter={() => {
                  handleEnter();
                  setActivePopover(null);
                }}
                onClick={(event) => {
                  closePopovers();
                  event.currentTarget.blur();
                  void runAction('settings');
                }}
                className="relative grid h-7 w-7 shrink-0 place-items-center rounded-full text-on-surface transition-colors duration-200 hover:bg-surface-container-highest"
              >
                <Settings size={15} />
              </motion.button>
              <HoverHint hint="Esconder PET" placement="top" className="shrink-0">
                <motion.button
                  variants={dockItemVariants}
                  aria-label="Esconder PET"
                  onMouseEnter={handleEnter}
                  onClick={(event) => {
                    closePopovers();
                    event.currentTarget.blur();
                    void hidePet();
                  }}
                  className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-on-surface-variant transition-colors duration-150 hover:bg-surface-container-highest"
                >
                  <X size={15} />
                </motion.button>
              </HoverHint>
            </motion.div>
          </motion.nav>
        </div>

      </div>
    </div>
  );
}
