// Som do PC da transmissão nativa. Quem captura é o Rust, mas o nó virtual é desta casca
// (system-audio.mjs): ele precisa existir antes de a live abrir o som e sair quando ela acaba.

/**
 * Embrulha `handle` dos comandos. `ended()` deve ser chamado quando a live cai sozinha.
 * @param {{ retain: () => Promise<{ ok: boolean }>, release: () => void }} systemAudio
 */
export function createNativeShare(systemAudio) {
  let holding = false;
  // Sobe a cada recarga: uma live que ainda estava abrindo não pode sobrar sem página.
  let page = 0;

  async function hold() {
    if (!holding) holding = (await systemAudio.retain()).ok;
    return holding;
  }

  function ended() {
    if (!holding) return;
    holding = false;
    systemAudio.release();
  }

  /** O nó caiu junto com a página (recarregar): não há mais o que soltar. */
  function forget() {
    holding = false;
    page += 1;
  }

  async function handle(cmd, args, run) {
    if (cmd === 'start_native_transmission' || cmd === 'switch_native_capture') {
      // Sem o nó a live segue muda, em vez de falhar.
      const opened = page;
      const captureAudio = args.captureAudio === true && await hold();
      if (opened !== page) {
        ended();
        throw new Error('A página recarregou.');
      }
      try {
        await run({ ...args, captureAudio });
        if (!captureAudio) ended();
        // Os dois comandos não devolvem nada no Rust; a interface usa isto para avisar.
        return { missingAudio: args.captureAudio === true && !captureAudio };
      } catch (error) {
        // Na troca que falhou, a live antiga continua usando o som dela.
        if (cmd === 'start_native_transmission') ended();
        throw error;
      }
    }
    if (cmd !== 'stop_native_transmission') return run(args);
    const value = await run(args);
    ended();
    return value;
  }

  return { handle, ended, forget };
}
