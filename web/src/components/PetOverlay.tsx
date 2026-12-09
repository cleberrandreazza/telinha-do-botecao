import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { emitTo, listen } from '@tauri-apps/api/event';
import { currentMonitor, getCurrentWindow, PhysicalPosition } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { AnimatePresence, motion, type Variants } from 'motion/react';
import { Activity, AppWindow, ArrowDownToLine, Check, Clapperboard, Link2, LogIn, LogOut, MonitorUp, PictureInPicture2, Plus, Settings, Settings2, SquareStop, Users, X } from 'lucide-react';
import { readDiscordSessionToken } from '../lib/discordAccount';
import { loadPetSettings, type PetSettings } from '../lib/petSettings';
import { applyStoredTheme, applyTheme, THEME_KEY, type ThemeId } from '../lib/theme';
import activePetSprite from '../assets/pet/active.png';
import hoverPetSprite from '../assets/pet/hover.png';
import idlePetSprite from '../assets/pet/idle.png';

type PetMood = 'sleep' | 'idle' | 'alert' | 'active';
type PetAction = 'share' | 'party' | 'settings' | 'invite';
type PetLiveAction = 'switch-capture' | 'live-preview' | 'live-diagnostics' | 'live-settings' | 'stop-sharing';
type PetPerson = { id: string; nickname: string; status: 'live' | 'party' | 'idle'; partyId?: string; isSelf?: boolean };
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
  mood,
  onError,
  bouncing,
  skin,
  customSprite,
}: {
  mood: PetMood;
  onError: () => void;
  bouncing: boolean;
  skin: PetSettings['skin'];
  customSprite?: string | null;
}) {
  const [failedAsset, setFailedAsset] = useState<string | null>(null);
  const source =
    mood === 'sleep'
      ? idlePetSprite
      : mood === 'active'
        ? activePetSprite
        : mood === 'alert'
          ? hoverPetSprite
          : idlePetSprite;

  if (customSprite) {
    return (
      <motion.img
        src={customSprite}
        alt="Pet personalizado"
        draggable={false}
        animate={bouncing ? { y: [0, -3, 0] } : { y: 0 }}
        transition={bouncing ? { duration: 0.5, repeat: Infinity } : { duration: 0.15 }}
        className="h-[72px] w-[72px] select-none object-contain"
      />
    );
  }

  if (skin === 'minimal') {
    return (
      <motion.svg
        viewBox="0 0 96 96"
        role="img"
        aria-label="Pet da Telinha"
        animate={bouncing ? { y: [0, -3, 0] } : { y: 0 }}
        transition={bouncing ? { duration: 0.5, repeat: Infinity } : { duration: 0.15 }}
        className="h-[72px] w-[72px] overflow-visible"
      >
        <rect x="9" y="17" width="78" height="62" rx="18" fill="#252733" stroke="#a4a6b2" strokeWidth="4" />
        <rect x="17" y="25" width="62" height="46" rx="12" fill="#ffe6b1" />
        <circle cx="37" cy="45" r="3" fill="#41302c" />
        <circle cx="59" cy="45" r="3" fill="#41302c" />
        <path d="M40 56q8 7 16 0" fill="none" stroke="#41302c" strokeWidth="3" strokeLinecap="round" />
      </motion.svg>
    );
  }

  if (failedAsset !== source) {
    return (
      <motion.img
        src={source}
        alt="Pet da Telinha"
        draggable={false}
        onError={() => {
          setFailedAsset(source);
          onError();
        }}
        animate={bouncing ? { y: [0, -3, 0] } : { y: 0 }}
        transition={bouncing ? { duration: 0.5, repeat: Infinity } : { duration: 0.15 }}
        style={{ width: 72, height: 72 }}
        className="select-none object-contain [image-rendering:pixelated]"
      />
    );
  }

  return (
    <svg
      viewBox="0 0 96 96"
      role="img"
      aria-label="Pet da Telinha"
      className="h-[88px] w-[88px] overflow-visible [image-rendering:pixelated]"
    >
      <g shapeRendering="crispEdges">
        <path d="M37 20 27 7M59 20 69 7" stroke="#24212d" strokeWidth="5" strokeLinecap="square" />
        <rect x="12" y="21" width="72" height="58" rx="10" fill="#211f2a" />
        <rect x="17" y="25" width="62" height="48" rx="7" fill="#47444f" />
        <rect x="23" y="30" width="50" height="37" rx="5" fill="#ffc478" />
        <rect x="27" y="34" width="42" height="29" rx="4" fill="#ffe4aa" />
        {mood === 'sleep' ? (
          <>
            <path d="M34 46h7m14 0h7" stroke="#533329" strokeWidth="3" />
            <path d="M42 56h9" stroke="#533329" strokeWidth="2" />
            <text x="74" y="22" fill="#d7d4ec" fontSize="12" fontWeight="bold">
              Z
            </text>
          </>
        ) : (
          <>
            <rect x="34" y="42" width="5" height="8" rx="2" fill="#452d28" />
            <rect x="57" y="42" width="5" height="8" rx="2" fill="#452d28" />
            <path d="M42 55q7 7 14 0" fill="none" stroke="#59342c" strokeWidth="2.5" />
            <rect x="27" y="52" width="7" height="4" rx="2" fill="#ed9277" opacity=".7" />
            <rect x="62" y="52" width="7" height="4" rx="2" fill="#ed9277" opacity=".7" />
          </>
        )}
        <path d="M31 78v8h8v-8m19 0v8h8v-8" fill="#272530" />
      </g>
    </svg>
  );
}

export default function PetOverlay() {
  const [alert, setAlert] = useState(false);
  const [busyAction, setBusyAction] = useState<PetAction | null>(null);
  const [spriteFailed, setSpriteFailed] = useState(false);
  const [discordAuthenticated, setDiscordAuthenticated] = useState(() => Boolean(readDiscordSessionToken()));
  const [discordCallActive, setDiscordCallActive] = useState(false);
  const [roomActive, setRoomActive] = useState(false);
  const [discordRoom, setDiscordRoom] = useState(false);
  const [participants, setParticipants] = useState<PetPerson[]>([]);
  const [activePopover, setActivePopover] = useState<ActivePopover>(null);
  const [sharing, setSharing] = useState(false);
  const [inWatchParty, setInWatchParty] = useState(false);
  const [confirmedAction, setConfirmedAction] = useState<PetAction | null>(null);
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
  const [hovered, setHovered] = useState(false);
  const pointer = useRef<{ x: number; y: number; dragging: boolean } | null>(null);
  const window = getCurrentWindow();

  useEffect(() => {
    applyStoredTheme();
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
    void listen('telinha-pet-alert', () => {
      setAlert(true);
      globalThis.setTimeout(() => setAlert(false), 5000);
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
      listen<{ connected: boolean }>('telinha-discord-auth', (event) =>
        setDiscordAuthenticated(event.payload.connected)
      ),
      listen<{ active: boolean }>('telinha-discord-call-state', (event) =>
        setDiscordCallActive(event.payload.active)
      ),
      listen<{ active: boolean; discordRoom?: boolean; participants?: PetPerson[] }>(
        'telinha-pet-room-state',
        (event) => {
          setRoomActive(event.payload.active);
          setDiscordRoom(event.payload.discordRoom === true);
          setParticipants(event.payload.participants ?? []);
        }
      ),
      listen<{ sharing: boolean; watchParty: boolean; viewerCount?: number }>('telinha-pet-activity', (event) => {
        setSharing(event.payload.sharing);
        setInWatchParty(event.payload.watchParty);
      }),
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

  const startDrag = async (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    pointer.current = { x: event.clientX, y: event.clientY, dragging: false };
  };

  const movePet = async (event: PointerEvent<HTMLButtonElement>) => {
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

  const isDockVisible = hovered || activePopover !== null;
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
  void spriteFailed;
  void discordRoom;

  return (
    <div className={`pet-overlay-root pointer-events-none fixed inset-0 overflow-visible ${isDockVisible ? 'bg-black/[0.01]' : 'bg-transparent'}`}>
      <div className="pointer-events-none absolute inset-0">
        <div
          data-pet-overlay-control
          onMouseEnter={() => {
            setAlert(false);
            handleEnter();
          }}
          onMouseLeave={scheduleDockClose}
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
                  {[
                    { label: 'Copiar link da sala', icon: confirmedAction === 'invite' ? Check : Link2, run: copyRoomLink, danger: false, success: confirmedAction === 'invite' },
                    { label: 'Entrar em uma sala', icon: LogIn, run: () => runRoomAction('open-join-room'), danger: false },
                    ...(!roomActive
                      ? [{ label: 'Criar sala', icon: Plus, run: () => runRoomAction('create-room'), danger: false }]
                      : !discordRoom
                        ? [{ label: 'Desconectar', icon: LogOut, run: () => runRoomAction('leave-room'), danger: true }]
                        : []),
                  ].map((option, index) => (
                    <motion.button
                      key={option.label}
                      {...popoverItemMotion(index)}
                      type="button"
                      onClick={() => void option.run()}
                      className={`flex w-full items-center gap-2.5 rounded-xl bg-white/[0.004] px-2 py-2 text-left text-xs font-medium transition-colors ${option.danger ? 'text-red-300 hover:bg-red-500/10' : 'text-on-surface hover:bg-surface-container-highest'}`}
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

          <button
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
            className="relative z-0 flex h-[84px] w-[84px] cursor-grab items-center justify-center touch-none rounded-full bg-transparent active:cursor-grabbing"
          >
            <PetSprite
              customSprite={petSettings.customSprite}
              skin={petSettings.skin}
              bouncing={alert || hovered}
              mood={
                alert || hovered
                  ? 'alert'
                  : participants.some((participant) => participant.status === 'live')
                    ? 'active'
                    : discordCallActive || roomActive
                      ? 'idle'
                      : 'sleep'
              }
              onError={() => setSpriteFailed(true)}
            />
            {alert && (
              <span className="absolute right-1 top-1 h-3 w-3 rounded-full bg-red-500 ring-2 ring-[#1c1a22]" />
            )}
          </button>

          <motion.nav
            aria-label="Acesso rápido"
            initial="collapsed"
            animate={isDockVisible ? 'expanded' : 'collapsed'}
            variants={dockVariants}
            style={{ transformOrigin: 'center' }}
            className={`relative z-20 h-10 w-[220px] rounded-full border border-line bg-surface-container text-on-surface shadow-[0_2px_10px_rgba(0,0,0,.4)] ${!isDockVisible ? 'pointer-events-none' : ''}`}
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
                aria-label="Opções da sala"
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
                <ConfirmableIcon confirmed={confirmedAction === 'invite'}>
                  <Link2 size={15} />
                </ConfirmableIcon>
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
