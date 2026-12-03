/**
 * Push-to-talk global (só no app desktop).
 *
 * O atalho do sistema engole a tecla em todos os apps, inclusive aqui: com a janela em
 * foco o `keydown` nunca chegaria ao WebView e a letra não seria digitada no chat. Por
 * isso o atalho global só fica registrado com a janela FORA de foco; em foco valem os
 * ouvintes normais de `roomComms`. Botões do mouse e teclas modificadoras sozinhas não
 * existem como atalho global e seguem só dentro da janela.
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
  let registered = false;
  // Serializa register/unregister: foco e desfoco rápidos não se atropelam.
  let queue: Promise<void> = Promise.resolve();

  const enqueue = (job: () => Promise<void>) => {
    queue = queue.then(job).catch((err) => {
      console.warn('[ptt-global]', err);
    });
  };

  const register = () =>
    enqueue(async () => {
      if (stopped || registered) return;
      const { register: reg } = await import('@tauri-apps/plugin-global-shortcut');
      await reg(shortcut, (event: ShortcutEvent) => {
        if (stopped) return;
        if (event.state === 'Pressed') handlers.onPress();
        else if (event.state === 'Released') handlers.onRelease();
      });
      registered = true;
      if (stopped || document.hasFocus()) await unregisterNow();
    });

  const unregisterNow = async () => {
    if (!registered) return;
    const { unregister } = await import('@tauri-apps/plugin-global-shortcut');
    registered = false;
    await unregister(shortcut);
  };

  const onBlur = () => register();
  const onFocus = () => enqueue(unregisterNow);

  window.addEventListener('blur', onBlur);
  window.addEventListener('focus', onFocus);
  if (!document.hasFocus()) register();

  return () => {
    stopped = true;
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('focus', onFocus);
    enqueue(unregisterNow);
  };
}
