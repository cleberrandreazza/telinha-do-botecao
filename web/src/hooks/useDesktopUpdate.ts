import { useCallback, useEffect, useRef, useState } from 'react';
import { isLinuxDesktop } from '../lib/utils';

export interface DesktopUpdate {
  version: string;
  assetName: string;
}

interface UpdateProgress {
  received: number;
  total: number | null;
}

function updateError(cause: unknown): string {
  if (typeof cause === 'string' && cause.trim()) return cause;
  if (cause instanceof Error && cause.message.trim()) return cause.message;
  return 'Não foi possível atualizar.';
}

function tauriShell(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Atualização obrigatória do app desktop. Falha ao consultar o GitHub na abertura
 * não bloqueia o uso. Falha no meio do download fica no modal, com nova tentativa.
 */
export function useDesktopUpdate(): {
  active: boolean;
  update: DesktopUpdate | null;
  currentVersion: string;
  installing: boolean;
  progress: number | null;
  error: string | null;
  blocking: boolean;
  require: () => void;
  retry: () => void;
  /** Só no Linux, onde instalar pede a senha: fecha o aviso até abrir o app de novo. */
  postpone: (() => void) | null;
} {
  const active = tauriShell();
  const currentVersion = __DESKTOP_VERSION__;
  const [update, setUpdate] = useState<DesktopUpdate | null>(null);
  const [serverRequired, setServerRequired] = useState(false);
  const [installing, setInstalling] = useState(false);
  const installingRef = useRef(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [postponed, setPostponed] = useState(false);

  const lookForUpdate = useCallback(async (demanded: boolean) => {
    if (!tauriShell()) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const found = await invoke<DesktopUpdate | null>('check_for_update');
      if (found) {
        setUpdate(found);
        setError(null);
        return;
      }
      if (demanded) setError('Não encontrei uma versão mais nova para baixar.');
    } catch (cause) {
      if (demanded) setError(updateError(cause));
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const stops: Array<() => void> = [];

    void (async () => {
      const { listen } = await import('@tauri-apps/api/event');
      if (cancelled) return;
      const stopAvailable = await listen<DesktopUpdate>('desktop-update-available', (event) => {
        setUpdate(event.payload);
        setError(null);
      });
      if (cancelled) {
        stopAvailable();
        return;
      }
      stops.push(stopAvailable);
      const stopProgress = await listen<UpdateProgress>('desktop-update-progress', (event) => {
        const { received, total } = event.payload;
        setProgress(total && total > 0 ? received / total : null);
      });
      if (cancelled) {
        stopProgress();
        return;
      }
      stops.push(stopProgress);
      if (!cancelled) void lookForUpdate(false);
    })();

    return () => {
      cancelled = true;
      for (const stop of stops) stop();
    };
  }, [active, lookForUpdate]);

  const install = useCallback(() => {
    if (!active || installingRef.current) return;
    installingRef.current = true;
    setInstalling(true);
    setError(null);
    setProgress(null);
    void (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('install_portable_update');
      } catch (cause) {
        installingRef.current = false;
        setInstalling(false);
        setError(updateError(cause));
      }
    })();
  }, [active]);

  useEffect(() => {
    if (!update || installing || error) return;
    install();
  }, [update, installing, error, install]);

  const require = useCallback(() => {
    setServerRequired(true);
    setError(null);
    void lookForUpdate(true);
  }, [lookForUpdate]);

  const retry = useCallback(() => {
    setError(null);
    if (!update) void lookForUpdate(true);
  }, [lookForUpdate, update]);

  return {
    active,
    update,
    currentVersion,
    installing,
    progress,
    error,
    blocking: active && ((update !== null && !postponed) || serverRequired),
    require,
    retry,
    postpone: isLinuxDesktop() && !serverRequired ? () => setPostponed(true) : null,
  };
}
