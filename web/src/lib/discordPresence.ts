/** Teto mostrado no Discord. A árvore do desktop também para em 50. */
export const DISCORD_MAX_PEERS = 50;

export interface DiscordPresenceState {
  /** Publicação desativada pelo usuário: limpa a atividade do Discord. */
  enabled: boolean;
  inRoom: boolean;
  roomCode: string;
  isPrivate: boolean;
  isStreaming: boolean;
  viewerCount: number;
  maxPeers: number;
}

export interface PresenceInput {
  inRoom: boolean;
  roomCode: string;
  /** Senha da sala ou sala criada como privada no Discord. */
  roomPrivate: boolean;
  /** Interruptor "Ocultar atividade no Discord". */
  hideActivity: boolean;
  isStreaming: boolean;
  viewerCount: number;
  maxPeers?: number;
}

/**
 * Senha, sala marcada como privada ou o interruptor local.
 * O estado de ocultação desativa toda a presença, inclusive fora da sala.
 */
export function presenceIsPrivate(input: Pick<PresenceInput, 'inRoom' | 'roomPrivate' | 'hideActivity'>): boolean {
  return input.inRoom && (input.roomPrivate || input.hideActivity);
}

/**
 * Estado enviado ao desktop. Sala privada sai sem código:
 * o Rust também descarta party e botão quando `isPrivate` é verdadeiro.
 */
export function buildPresence(input: PresenceInput): DiscordPresenceState {
  const isPrivate = presenceIsPrivate(input);
  return {
    enabled: !input.hideActivity,
    inRoom: input.inRoom,
    roomCode: input.inRoom && !isPrivate ? input.roomCode : '',
    isPrivate,
    isStreaming: input.inRoom && input.isStreaming,
    viewerCount: input.inRoom ? input.viewerCount : 0,
    maxPeers: input.maxPeers && input.maxPeers > 0 ? input.maxPeers : DISCORD_MAX_PEERS,
  };
}

export interface DiscordRpcStatus {
  connected: boolean;
  /** O pipe existe, mas o Discord elevado devolveu acesso negado. */
  adminRequired: boolean;
  /** Este processo já está elevado. */
  isElevated: boolean;
}

const DISCORD_DOWN: DiscordRpcStatus = { connected: false, adminRequired: false, isElevated: false };

/** O interruptor só existe no app, com o pipe do Discord aceitando o handshake. */
export function discordHideSwitchVisible(desktop: boolean, connected: boolean): boolean {
  return desktop && connected;
}

/** Reinício com UAC só quando o Discord está elevado e este processo não. */
export function discordAdminRestartVisible(desktop: boolean, status: DiscordRpcStatus): boolean {
  return desktop && status.adminRequired && !status.isElevated;
}

async function invokeDiscord<T>(command: string, args?: Record<string, unknown>): Promise<T | null> {
  const desktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  if (!desktop) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<T>(command, args);
  } catch {
    return null;
  }
}

/** Fila de uma tarefa por vez. Uma falha não segura as seguintes. */
export function inOrder(): <T>(task: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (task) => {
    const next = last.then(task, task);
    last = next;
    return next;
  };
}

/** O comando roda fora da thread principal do app: sem fila, um estado antigo podia chegar por último. */
const presenceInOrder = inOrder();

/** No site não há IPC. Falha do Discord não volta para a tela. */
export async function pushDiscordPresence(state: DiscordPresenceState): Promise<boolean> {
  const connected = await presenceInOrder(() => invokeDiscord<boolean>('update_discord_presence', { state }));
  return connected === true;
}

/** Handshake e se a falha foi o Discord elevado. Fora do app, tudo fica desligado. */
export async function readDiscordRpcStatus(): Promise<DiscordRpcStatus> {
  const status = await invokeDiscord<DiscordRpcStatus>('get_discord_rpc_status');
  if (!status || typeof status.connected !== 'boolean') return DISCORD_DOWN;
  return {
    connected: status.connected === true,
    adminRequired: status.adminRequired === true,
    isElevated: status.isElevated === true,
  };
}

/** `null` quando o Windows aceitou e o processo atual vai fechar. Texto quando o UAC foi cancelado. */
export async function restartAsAdmin(): Promise<string | null> {
  const desktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  if (!desktop) return 'Disponível só no aplicativo.';
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('restart_as_admin');
    return null;
  } catch (error) {
    if (typeof error === 'string' && error.trim()) return error;
    if (error instanceof Error && error.message) return error.message;
    return 'O Windows não abriu o Telinha como Administrador.';
  }
}
