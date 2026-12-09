/**
 * Push-to-talk global (só no app desktop).
 *
 * O atalho do sistema engole a tecla em todos os apps, inclusive aqui: com a janela em
 * foco o `keydown` nunca chegaria ao WebView e a letra não seria digitada no chat. Por
 * isso o atalho global só fica registrado com a janela FORA de foco; em foco valem os
 * ouvintes normais de `roomComms`. Botões do mouse e teclas modificadoras sozinhas não
 * existem como atalho global e seguem só dentro da janela.
 *
 * O registro é único por atalho: recriar `RoomCommsManager`/`WebRTCManager` não pode
 * chamar `register` de novo no plugin (o segundo registro falha com "HotKey already
 * registered"). Quem usa o atalho entra como dono temporário e o último a sair desliga.
 */

const GLOBAL_KEY = /^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-9]|2[0-4])|Numpad[0-9]|Arrow(Up|Down|Left|Right)|Space|Insert|Delete|Home|End|PageUp|PageDown)$/;

/** O `KeyboardEvent.code` guardado em `pttKeybind`, ou null se não dá para ser atalho global. */
export function globalShortcutForPttCode(code: string): string | null {
  return GLOBAL_KEY.test(code) ? code : null;
}

type ShortcutEvent = { state: 'Pressed' | 'Released' };

export type GlobalPttHandlers = {
  onPress: () => void;
  onRelease: () => void;
};

type ShortcutEntry = {
  /** Instâncias que querem o atalho registrado (janela fora de foco). */
  owners: Set<symbol>;
  handlers: Map<symbol, GlobalPttHandlers>;
  registered: boolean;
  queue: Promise<void>;
};

const shortcuts = new Map<string, ShortcutEntry>();

function entryFor(shortcut: string): ShortcutEntry {
  let entry = shortcuts.get(shortcut);
  if (!entry) {
    entry = { owners: new Set(), handlers: new Map(), registered: false, queue: Promise.resolve() };
    shortcuts.set(shortcut, entry);
  }
  return entry;
}

/** Sincroniza o plugin com os donos atuais, serializando register/unregister. */
function syncShortcut(shortcut: string, entry: ShortcutEntry) {
  entry.queue = entry.queue
    .then(async () => {
      const { register, unregister, isRegistered } = await import('@tauri-apps/plugin-global-shortcut');
      const want = entry.owners.size > 0;
      if (want && !entry.registered) {
        // Registro órfão de uma instância anterior (ou de antes do reload): o
        // plugin recusa um segundo `register`, então limpamos antes.
        const already = await isRegistered(shortcut).catch(() => false);
        if (already) await unregister(shortcut).catch(() => {});
        await register(shortcut, (event: ShortcutEvent) => {
          for (const [token, handlers] of entry.handlers) {
            if (!entry.owners.has(token)) continue;
            if (event.state === 'Pressed') handlers.onPress();
            else if (event.state === 'Released') handlers.onRelease();
          }
        });
        entry.registered = true;
      } else if (!want && entry.registered) {
        await unregister(shortcut).catch(() => {});
        entry.registered = false;
      }
    })
    .catch((err) => {
      console.warn('[ptt-global]', err);
    });
}

/**
 * Liga o PTT global para `code`. Devolve a função que desliga tudo. Sem Tauri, ou com um
 * código que não vira atalho global, não faz nada.
 */
export function startGlobalPtt(
  code: string,
  handlers: GlobalPttHandlers,
  isDesktop: () => boolean,
): () => void {
  const shortcut = globalShortcutForPttCode(code);
  if (!shortcut || !isDesktop() || typeof window === 'undefined') return () => {};

  let stopped = false;
  const token = Symbol(shortcut);
  const entry = entryFor(shortcut);

  const register = () => {
    if (stopped || document.hasFocus()) return;
    entry.owners.add(token);
    entry.handlers.set(token, handlers);
    syncShortcut(shortcut, entry);
  };

  const unregisterNow = () => {
    if (!entry.owners.has(token)) return;
    entry.owners.delete(token);
    entry.handlers.delete(token);
    syncShortcut(shortcut, entry);
  };

  const onBlur = () => register();
  const onFocus = () => unregisterNow();

  window.addEventListener('blur', onBlur);
  window.addEventListener('focus', onFocus);
  if (!document.hasFocus()) register();

  return () => {
    stopped = true;
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('focus', onFocus);
    unregisterNow();
  };
}
