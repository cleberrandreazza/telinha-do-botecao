/**
 * Preferência persistente de coleta. O painel de diagnóstico não controla mais
 * o ciclo de vida dos registros.
 */
type Listener = (recording: boolean) => void;

const STORAGE_KEY = 'botecao-diagnostics-recording';
let enabled = readInitialPreference();
const listeners = new Set<Listener>();

function readInitialPreference(): boolean {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    // Coleta ativada por padrão para não perder uma sessão antes da primeira configuração.
    return value === null ? true : value === 'true';
  } catch {
    return true;
  }
}

function notify() {
  for (const listener of listeners) listener(enabled);
}

export function isDiagnosticsRecording(): boolean {
  return enabled;
}

export function setDiagnosticsRecording(next: boolean): void {
  if (enabled === next) return;
  enabled = next;
  try {
    localStorage.setItem(STORAGE_KEY, String(next));
  } catch {
    // A preferência continua valendo durante esta execução.
  }
  notify();
}

export function onDiagnosticsRecordingChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Sincroniza a preferência quando outra janela altera o armazenamento. */
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY || event.newValue === null) return;
    const next = event.newValue === 'true';
    if (enabled === next) return;
    enabled = next;
    notify();
  });
}

/** Só para testes: volta ao padrão ativado. */
export function resetDiagnosticsRecordingForTests(): void {
  enabled = true;
  listeners.clear();
}
