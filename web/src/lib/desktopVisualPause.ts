/** Mesma condição de `isTauriDesktop`, sem importar `utils` (o teste roda no Node). */
function runningInTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** A interface deixa de desenhar quando a janela do app não tem foco ou está minimizada. */
export function shouldPauseDesktopVisuals(focused: boolean, minimized: boolean): boolean {
  return !focused || minimized;
}

export interface DesktopVisualFlags {
  focused: boolean;
  minimized: boolean;
}

export type DesktopVisualEvent =
  | { type: 'tauri-focus'; focused: boolean }
  | { type: 'tauri-resized'; minimized: boolean }
  /** `minimized: null` é leitura que falhou: não deixa a interface presa pausada. */
  | { type: 'dom-focus'; minimized: boolean | null };

export function reduceDesktopVisualFlags(current: DesktopVisualFlags, event: DesktopVisualEvent): DesktopVisualFlags {
  if (event.type === 'tauri-focus') {
    return { focused: event.focused, minimized: current.minimized };
  }
  if (event.type === 'tauri-resized') {
    return { focused: current.focused, minimized: event.minimized };
  }
  return { focused: true, minimized: event.minimized === true };
}

export interface HeldVisual<T> {
  dirty: boolean;
  value: T | undefined;
}

/** `true` quando o valor deve ir para o React agora. Pausado, fica só o mais recente. */
export function queueVisualUpdate<T>(held: HeldVisual<T>, paused: boolean, value: T): boolean {
  if (paused) {
    held.dirty = true;
    held.value = value;
    return false;
  }
  held.dirty = false;
  held.value = undefined;
  return true;
}

/** Devolve o valor retido ao sair da pausa. Sem valor novo, não há o que renderizar. */
export function takeHeldVisual<T>(
  held: HeldVisual<T>,
  paused: boolean,
): { ok: true; value: T } | { ok: false } {
  if (paused || !held.dirty) return { ok: false };
  held.dirty = false;
  const value = held.value as T;
  held.value = undefined;
  return { ok: true, value };
}

const PAUSE_CLASS = 'visual-pause';

let flags: DesktopVisualFlags = { focused: true, minimized: false };
let paused = false;
const listeners = new Set<() => void>();

export function isDesktopVisualPaused(): boolean {
  return paused;
}

export function subscribeDesktopVisualPause(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function applyFlags(next: DesktopVisualFlags) {
  flags = next;
  const nextPaused = shouldPauseDesktopVisuals(next.focused, next.minimized);
  if (nextPaused === paused) return;
  paused = nextPaused;
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle(PAUSE_CLASS, paused);
  }
  for (const listener of [...listeners]) listener();
}

function applyEvent(event: DesktopVisualEvent) {
  applyFlags(reduceDesktopVisualFlags(flags, event));
}

/**
 * Liga foco e minimização da janela do Tauri. No site não faz nada:
 * `visibilityState` não serve no desktop porque as flags do WebView2
 * mantêm a página como visible atrás do jogo.
 *
 * O `focus` do `window` do DOM reforça a volta. Se o evento do Tauri se
 * perder, a interface não fica pausada.
 */
export function startDesktopVisualPause(): () => void {
  if (!runningInTauri()) return () => {};
  let stopped = false;
  const stops: Array<() => void> = [];
  let win: import('@tauri-apps/api/window').Window | null = null;

  const onDomFocus = () => {
    applyEvent({ type: 'dom-focus', minimized: flags.minimized });
    if (!win) return;
    void win.isMinimized().then((minimized) => {
      if (!stopped) applyEvent({ type: 'dom-focus', minimized });
    }).catch(() => {
      if (!stopped) applyEvent({ type: 'dom-focus', minimized: null });
    });
  };
  window.addEventListener('focus', onDomFocus);

  void (async () => {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    if (stopped) return;
    win = getCurrentWindow();
    try {
      const [tauriFocused, minimized] = await Promise.all([win.isFocused(), win.isMinimized()]);
      // A janela nasce oculta e só depois aparece. O Tauri ainda responde "sem foco"
      // nesse instante, e o evento de focus já pode ter passado. O documento sabe.
      const focused = tauriFocused || document.hasFocus();
      if (!stopped) applyFlags({ focused, minimized });
    } catch { /* a leitura inicial falhou: o próximo evento corrige */ }
    if (stopped) return;
    const unlistenFocus = await win.onFocusChanged(({ payload }) => {
      applyEvent({ type: 'tauri-focus', focused: payload });
    });
    if (stopped) {
      unlistenFocus();
      return;
    }
    stops.push(unlistenFocus);
    const unlistenResize = await win.onResized(() => {
      void win?.isMinimized().then((minimized) => {
        if (!stopped) applyEvent({ type: 'tauri-resized', minimized });
      });
    });
    if (stopped) {
      unlistenResize();
      return;
    }
    stops.push(unlistenResize);
  })();

  return () => {
    stopped = true;
    window.removeEventListener('focus', onDomFocus);
    for (const stop of stops.splice(0)) stop();
    win = null;
    flags = { focused: true, minimized: false };
    if (!paused) return;
    paused = false;
    if (typeof document !== 'undefined') document.documentElement.classList.remove(PAUSE_CLASS);
    for (const listener of [...listeners]) listener();
  };
}
