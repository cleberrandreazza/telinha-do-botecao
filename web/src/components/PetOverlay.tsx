import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { emitTo, listen } from '@tauri-apps/api/event';
import { currentMonitor, getCurrentWindow, PhysicalPosition } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { AnimatePresence, motion, type Variants } from 'motion/react';
import { Activity, AppWindow, ArrowDownToLine, Check, Clapperboard, Link2, LogIn, LogOut, Loader2, MonitorUp, PictureInPicture2, Plus, MessageSquare, Settings, Settings2, SquareStop, Users, X } from 'lucide-react';
import { readDiscordSessionToken } from '../lib/discordAccount';
import { loadPetSettings, type PetMood, type PetSettings } from '../lib/petSettings';
import { applyStoredTheme, applyTheme, saveThemePreference, THEME_KEY, type ThemeId } from '../lib/theme';
import { loadSettings } from './SettingsModal';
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
type ActivePopover = 'live' | 'room' | 'participants' | 'close' | null;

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

const CLOSE_POPOVER_WIDTH = 196;
const CONFIRM_DURATION = 2000;

const popoverItemMotion = (index: number) => ({
  initial: { opacity: 0, y: 20 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, transition: { duration: 0.15, ease: 'easeOut' } },
  transition: { delay: 0.12 + index * 0.04, type: 'spring', stiffness: 200, damping: 20 },
}) as const;

// Slides up behind the dock while keeping the full popover shadow visible.
function DockPopover({
  id,
  label,
  width,
  children,
}: {
  id: string;
  label: string;
  width: number;
  children: ReactNode;
}) {
  return (
    <motion.div
      id={id}
      role="dialog"
      aria-label={label}
      initial={{ y: '105%', scale: 0.94, opacity: 0, pointerEvents: 'none' }}
      animate={{
        y: 0,
        scale: 1,
        opacity: 1,
        pointerEvents: 'auto',
        transition: { type: 'spring', stiffness: 360, damping: 28, opacity: { duration: 0.14 } },
      }}
      exit={{
        y: '105%',
        scale: 0.94,
        opacity: 0,
        pointerEvents: 'none',
        transition: { duration: 0.12, ease: 'easeIn' },
      }}
      style={{ width, borderRadius: 20, transformOrigin: 'bottom center' }}
      className="pointer-events-auto col-start-1 row-start-1 self-end justify-self-center overflow-hidden border border-line bg-surface-container text-on-surface shadow-[0_8px_20px_rgba(0,0,0,.5)]"
    >
      <div className="flex flex-col p-2">
        {children}
      </div>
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
    ? { y: [0, -10, 0, -6, 0], rotate: [0, -5, 5, -3, 0] }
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
  const [sad, setSad] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const previousReconnectingRef = useRef(false);
  const [away, setAway] = useState(false);
  const [busyAction, setBusyAction] = useState<PetAction | null>(null);
  const [spriteFailed, setSpriteFailed] = useState(false);
  const [discordAuthenticated, setDiscordAuthenticated] = useState(() => Boolean(readDiscordSessionToken()));
  const [discordCallActive, setDiscordCallActive] = useState(false);
  const [roomActive, setRoomActive] = useState(false);
  const [discordRoom, setDiscordRoom] = useState(false);
  const [participants, setParticipants] = useState<PetPerson[]>([]);
  const [activePopover, setActivePopover] = useState<ActivePopover>(null);
  const [sharing, setSharing] = useState(false);
  const [chatUnread, setChatUnread] = useState(0);
  const [inWatchParty, setInWatchParty] = useState(false);
  const [confirmedAction, setConfirmedAction] = useState<PetAction | null>(null);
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
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void listen<{ eventSounds?: unknown; soundVolumes?: unknown }>('telinha-sound-settings', ({ payload }) => {
      setSoundsEnabled(payload.eventSounds !== false);
      setSoundVolumes(payload.soundVolumes);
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
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void listen<'left' | 'right'>('telinha-pet-facing', ({ payload }) => setFacing(payload))
      .then((stop) => { if (cancelled) stop(); else unlisten = stop; })
      .catch(() => {});
    return () => { cancelled = true; unlisten?.(); };
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void listen('telinha-pet-sad', () => {
      setSad(true);
      if (petVisibleRef.current) playSound('pet-sad');
      if (timer) globalThis.clearTimeout(timer);
      timer = globalThis.setTimeout(() => setSad(false), 6000);
    }).then((stop) => { if (cancelled) stop(); else unlisten = stop; }).catch(() => {});
    return () => { cancelled = true; unlisten?.(); if (timer) globalThis.clearTimeout(timer); };
  }, []);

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
        setPetSettings((current) => ({ ...current, ...saved }));
        if (saved.visible === false) void invoke('hide_pet_window').catch(() => { });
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
       listen<{ reconnecting: boolean }>('telinha-pet-connection-state', ({ payload }) => {
        const nextReconnecting = payload.reconnecting === true;
        if (nextReconnecting && !previousReconnectingRef.current && petVisibleRef.current) {
          playSound('pet-sad');
        } else if (!nextReconnecting && previousReconnectingRef.current && petVisibleRef.current) {
          playSound('peer-joined');
        }
        previousReconnectingRef.current = nextReconnecting;
        setReconnecting(nextReconnecting);
      }),
      listen<{ connected: boolean }>('telinha-discord-auth', (event) =>
        setDiscordAuthenticated(event.payload.connected)
      ),
      listen<{ active: boolean }>('telinha-discord-call-state', (event) =>
        setDiscordCallActive(event.payload.active)
      ),
      listen<{ active: boolean; discordRoom?: boolean; participants?: PetPerson[] }>(
        'telinha-pet-room-state',
        (event) => {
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
      listen<{ sharing: boolean; watchParty: boolean; away?: boolean; viewerCount?: number; chatUnread?: number }>('telinha-pet-activity', (event) => {
        setSharing(event.payload.sharing);
        setInWatchParty(event.payload.watchParty);
        setAway(event.payload.away === true);
        if (typeof event.payload.chatUnread === 'number') setChatUnread(event.payload.chatUnread);
      }),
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
  }, []);

  const clampToMonitor = useCallback(async () => {
    try {
      const [monitor, position, size] = await Promise.all([
        currentMonitor(),
        window.outerPosition(),
        window.outerSize(),
      ]);
      if (!monitor) return;
      const area = monitor.workArea;
      const x = Math.min(
        Math.max(position.x, area.position.x),
        area.position.x + area.size.width - size.width
      );
      const y = Math.min(
        Math.max(position.y, area.position.y),
        area.position.y + area.size.height - size.height
      );
      await window.setPosition(new PhysicalPosition(x, y));
    } catch {
      /* monitor pode não estar disponível durante troca de desktop */
    }
  }, [window]);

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
      await window.startDragging();
    } catch {
      /* arraste cancelado pelo sistema */
    }
  };

  const finishDrag = () => {
    const dragged = pointer.current?.dragging ?? false;
    pointer.current = null;
    if (dragged) {
      globalThis.setTimeout(() => {
        void clampToMonitor();
      }, 100);
    } else {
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

  const closeProgram = async () => {
    try {
      await invoke('exit_application');
    } catch {
      // Falhas permanecem silenciosas no overlay.
    }
  };

  const noPet = petSettings.skin === 'none';
  const isDockVisible = noPet || reconnecting ||hovered || activePopover !== null;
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
  const confirmClass = (action: PetAction, idleColor = 'text-on-surface') =>
    confirmedAction === action ? 'bg-emerald-500/15 text-emerald-400' : `${idleColor} hover:bg-surface-container-highest`;
  const closeOptions = [
    { id: 'tray', label: 'Fechar na bandeja', icon: ArrowDownToLine, run: hidePet, danger: false },
    { id: 'exit', label: 'Sair', icon: LogOut, run: closeProgram, danger: true },
  ];
  const liveOptions: Array<{ action: PetLiveAction; label: string; icon: typeof AppWindow; danger?: boolean }> = [
    { action: 'switch-capture', label: 'Trocar janela ou tela', icon: AppWindow },
    { action: 'live-preview', label: 'Prévia da minha transmissão', icon: PictureInPicture2 },
    { action: 'live-diagnostics', label: 'Diagnóstico', icon: Activity },
    { action: 'live-settings', label: 'Configurações de transmissão', icon: Settings2 },
    { action: 'stop-sharing', label: 'Fechar transmissão', icon: SquareStop, danger: true },
  ];
   const mood: PetMood = reconnecting || sad
    ? 'sad'
    : surprised
      ? 'surprise'
      : hovered
        ? 'alert'
        : sharing
          ? 'active'
          : away || (!discordCallActive && !roomActive)
            ? 'away'
            : 'idle';
  void spriteFailed;
  void discordRoom;

  return (
    <div className={`pet-overlay-root pointer-events-none fixed inset-0 overflow-visible ${isDockVisible ? 'bg-black/[0.01]' : 'bg-transparent'}`}>
      <div className="pointer-events-none absolute inset-0">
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
          className={`pointer-events-auto absolute bottom-4 left-1/2 flex -translate-x-1/2 flex-col items-center gap-1.5 px-3 ${isDockVisible ? 'bg-black/[0.01]' : ''}`}
        >
          {/* Popover lives inside the hover container so moving the cursor to it never closes it. */}
          <div
            className={`${activePopover !== null ? 'pointer-events-auto bg-black/[0.01]' : 'pointer-events-none'} absolute bottom-10 left-1/2 z-10 grid -translate-x-1/2 px-3 pb-2`}
          >
            <AnimatePresence initial={false}>
              {isDockVisible && sharing && activePopover === 'live' && (
                <DockPopover
                  key="live-options-popover"
                  id="pet-live-options-popover"
                  label="Controles da transmissão"
                  width={POPOVER_WIDTH}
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
              {isDockVisible && activePopover === 'room' && (
                 <DockPopover
                    key="room-options-popover"
                    id="pet-room-options-popover"
                    label="Opções da sala"
                    width={POPOVER_WIDTH}
                  >
                   {reconnecting && (
                    <div
                      aria-live="polite"
                      className="mb-1.5 flex items-center gap-2 rounded-xl bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-medium text-amber-300"
                    >
                      <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-amber-400" />
                      <span>Reconectando à sala…</span>
                    </div>
                  )}
                  {[
                    {
                      label: 'Copiar link da sala',
                      icon: confirmedAction === 'invite' ? Check : Link2,
                      run: copyRoomLink,
                      danger: false,
                      success: confirmedAction === 'invite',
                      disabled: reconnecting || !roomActive,
                    },
                    {
                      label: 'Entrar em uma sala',
                      icon: LogIn,
                      run: () => runRoomAction('open-join-room'),
                      danger: false,
                      disabled: reconnecting,
                    },
                    ...(!roomActive
                      ? [{ label: 'Criar sala', icon: Plus, run: () => runRoomAction('create-room'), danger: false, disabled: reconnecting }]
                      : !discordRoom
                        ? [{ label: 'Desconectar', icon: LogOut, run: () => runRoomAction('leave-room'), danger: true, disabled: reconnecting }]
                        : []),
                  ].map((option, index) => (
                    <motion.button
                      key={option.label}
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
                        <option.icon size={14} />
                      </span>
                      <span className="min-w-0 flex-1 truncate">{option.label}</span>
                    </motion.button>
                  ))}

                </DockPopover>
              )}
              {isDockVisible && activePopover === 'participants' && (
                <DockPopover
                  key="participants-popover"
                  id="pet-participants-popover"
                  label="Pessoas na sala"
                  width={POPOVER_WIDTH}
                >
                  {participants.length === 0 ? (
                    <motion.p
                      initial={{ opacity: 0, y: 12 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: 0.15, type: 'spring', stiffness: 200, damping: 20 }}
                      className="py-2 text-center text-xs text-on-surface-variant"
                    >
                      Sem participantes na sala
                    </motion.p>
                  ) : (
                    participants.slice(0, MAX_VISIBLE_PARTICIPANTS).map((participant, index) => (
                      <motion.button
                        initial={{ opacity: 0, y: 20 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, transition: { duration: 0.15, ease: 'easeOut' } }}
                        transition={{ delay: 0.12 + index * 0.04, type: 'spring', stiffness: 200, damping: 20 }}
                        key={participant.id}
                        type="button"
                        disabled={participant.status === 'idle'}
                        onClick={() => {
                          if (participant.isSelf && participant.status === 'live') {
                            void emitTo('main', 'telinha-pet-action', { action: 'live-preview' });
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
                      initial={{ opacity: 0, y: 20 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{
                        delay: 0.12 + MAX_VISIBLE_PARTICIPANTS * 0.04,
                        type: 'spring',
                        stiffness: 200,
                        damping: 20,
                      }}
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
              {isDockVisible && activePopover === 'close' && (
                <DockPopover
                  key="close-popover"
                  id="pet-close-popover"
                  label="Opções para fechar"
                  width={CLOSE_POPOVER_WIDTH}
                >
                  {closeOptions.map((option, index) => (
                    <motion.button
                      key={option.id}
                      type="button"
                      {...popoverItemMotion(index)}
                      onClick={() => void option.run()}
                      className={`flex w-full items-center gap-2.5 rounded-xl bg-white/[0.004] px-2 py-2 text-left transition-colors ${option.danger ? 'hover:bg-red-500/10' : 'hover:bg-surface-container-highest'
                        }`}
                    >
                      <span
                        aria-hidden
                        className={`grid h-7 w-7 shrink-0 place-items-center rounded-full ${option.danger ? 'bg-red-500/15 text-red-300' : 'bg-surface-container-high text-on-surface'
                          }`}
                      >
                        <option.icon size={14} />
                      </span>
                      <span
                        className={`min-w-0 flex-1 truncate text-xs font-medium ${option.danger ? 'text-red-300' : 'text-on-surface'
                          }`}
                      >
                        {option.label}
                      </span>
                    </motion.button>
                  ))}
                </DockPopover>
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
            className="relative z-0 flex shrink-0 cursor-grab items-center justify-center touch-none rounded-full bg-transparent active:cursor-grabbing"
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
            {alert && <motion.span aria-hidden initial={false} animate={{ scale: [1, 1.35, 1], opacity: [0.65, 1, 0.65] }} transition={{ duration: 0.8, repeat: Infinity }} className="absolute right-2 top-2 h-2.5 w-2.5 rounded-full bg-primary-container ring-2 ring-black/40" />}
          </button>}

          <motion.nav
            aria-label="Acesso rápido"
            initial="collapsed"
            animate={isDockVisible ? 'expanded' : 'collapsed'}
            variants={dockVariants}
            style={{ transformOrigin: 'center' }}
            className={`relative z-20 h-10 w-[252px] rounded-full border border-line bg-surface-container text-on-surface shadow-[0_2px_10px_rgba(0,0,0,.4)] ${!isDockVisible ? 'pointer-events-none' : ''}`}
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
              <motion.button
                variants={dockItemVariants}
                aria-label="Opções para fechar"
                aria-haspopup="dialog"
                aria-expanded={activePopover === 'close'}
                aria-controls="pet-close-popover"
                onMouseEnter={() => {
                  handleEnter();
                  setActivePopover('close');
                }}
                onClick={() => setActivePopover((active) => active === 'close' ? null : 'close')}
                className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-on-surface-variant transition-colors duration-150 ${activePopover === 'close' ? 'bg-surface-container-high' : 'hover:bg-surface-container-highest'}`}
              >
                <X size={15} />
              </motion.button>
            </motion.div>
          </motion.nav>
        </div>

      </div>
    </div>
  );
}
