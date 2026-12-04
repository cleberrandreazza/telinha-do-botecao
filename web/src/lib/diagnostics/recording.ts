/**
 * Gravação do diagnóstico: só existe enquanto algum painel de diagnóstico está aberto.
 * Cada painel montado segura uma referência; quando o último fecha, os históricos são apagados.
 * A coleta leve (última amostra para o ABR e o detector de imagem travada) não depende disto.
 */
type Listener = (recording: boolean) => void;

let holders = 0;
const listeners = new Set<Listener>();

function notify(recording: boolean) {
  for (const listener of listeners) listener(recording);
}

export function isDiagnosticsRecording(): boolean {
  return holders > 0;
}

/** Liga a gravação. Devolve a função que solta esta referência (chamar mais de uma vez não tem efeito). */
export function acquireDiagnosticsRecording(): () => void {
  holders += 1;
  if (holders === 1) notify(true);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders -= 1;
    if (holders === 0) notify(false);
  };
}

export function onDiagnosticsRecordingChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Só para testes: volta ao estado inicial. */
export function resetDiagnosticsRecordingForTests(): void {
  holders = 0;
  listeners.clear();
}
