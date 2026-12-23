import { DISCORD_SESSION_KEY, normalizeDiscordCode, readStoredDiscordSession } from './roomLink';
import { readStoredDiscordProfile, storeDiscordProfile, type DiscordProfile } from './discordProfile';
import { getSignalingHttpOrigin, isTauriDesktop } from './utils';

/** Mesmo código reservado do servidor (`ACCOUNT_ROOM`): o retorno do login avulso não entra em sala. */
export const DISCORD_ACCOUNT_ROOM = 'ACCT22';
/** Disparado quando conecta ou desconecta, para a tela e o App relerem a sessão. */
export const DISCORD_ACCOUNT_EVENT = 'telinha-discord-account';

/** Disparado quando o nome ou a foto da conta conectada chega ou muda. */
export const DISCORD_PROFILE_EVENT = 'telinha-discord-profile';

export type { DiscordProfile };

export function readDiscordSessionToken(): string {
  try {
    return readStoredDiscordSession(window.localStorage, window.sessionStorage);
  } catch {
    return '';
  }
}

/** Último perfil lido, para a tela abrir já com a conta em vez de piscar "Verificando…" a cada visita. */
let cachedProfile: { token: string; profile: DiscordProfile } | null = null;

/** Perfil já conhecido desta sessão (sem rede), ou `null`. */
export function peekDiscordProfile(): DiscordProfile | null {
  const token = readDiscordSessionToken();
  if (!token) return null;
  if (cachedProfile?.token === token) return cachedProfile.profile;
  try {
    const profile = readStoredDiscordProfile(window.localStorage, token);
    if (profile) cachedProfile = { token, profile };
    return profile;
  } catch {
    return null;
  }
}

function storeToken(token: string | null) {
  cachedProfile = null;
  // Cada storage por si: o local cheio não pode perder o login que cabe no da aba.
  for (const storage of [() => window.localStorage, () => window.sessionStorage]) {
    try {
      if (token) storage().setItem(DISCORD_SESSION_KEY, token);
      else storage().removeItem(DISCORD_SESSION_KEY);
    } catch { /* storage indisponível */ }
  }
  if (!token) {
    try { storeDiscordProfile(window.localStorage, '', null); } catch { /* storage indisponível */ }
  }
  window.dispatchEvent(new CustomEvent(DISCORD_ACCOUNT_EVENT));
}

async function postJson(path: string, body: Record<string, unknown>): Promise<Response> {
  return fetch(new URL(path, getSignalingHttpOrigin()), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

let profileFetchTurn = 0;
let profileAppliedTurn = 0;

/** Perfil da conta conectada. `null` quando não há sessão ou ela expirou (a sessão local é limpa). */
export async function fetchDiscordProfile(): Promise<DiscordProfile | null> {
  const token = readDiscordSessionToken();
  if (!token) return null;
  const turn = ++profileFetchTurn;
  try {
    const response = await postJson('/discord/me', { sessionToken: token });
    // Desconectou ou trocou de conta durante a busca: um 401 atrasado apagaria a conta nova.
    if (readDiscordSessionToken() !== token) return peekDiscordProfile();
    if (response.status === 401) {
      storeToken(null);
      return null;
    }
    // Servidor fora do ar (ex.: acordando): mantém o perfil já conhecido em vez de mostrar "Conectar".
    if (!response.ok) return peekDiscordProfile();
    const profile = await response.json() as DiscordProfile;
    // Desconectou, trocou de conta ou uma busca mais nova já respondeu.
    if (readDiscordSessionToken() !== token || turn < profileAppliedTurn) return peekDiscordProfile();
    profileAppliedTurn = turn;
    const previous = peekDiscordProfile();
    cachedProfile = { token, profile };
    try { storeDiscordProfile(window.localStorage, token, profile); } catch { /* storage indisponível */ }
    if (previous?.username !== profile.username || (previous?.avatarUrl ?? null) !== (profile.avatarUrl ?? null)) {
      window.dispatchEvent(new CustomEvent(DISCORD_PROFILE_EVENT));
    }
    return profile;
  } catch {
    return peekDiscordProfile();
  }
}

/** App desktop: abre o navegador padrão e o retorno chega por `telinha://`. Web: vai e volta na mesma aba. */
export async function startDiscordLogin(): Promise<void> {
  if (isTauriDesktop()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('open_external_url', { url: new URL('/discord/login?target=desktop', getSignalingHttpOrigin()).toString() });
    return;
  }
  window.location.assign(new URL('/discord/login?target=browser', getSignalingHttpOrigin()).toString());
}

/** Troca o código de uso único (vindo do retorno do login) pela sessão e guarda. */
export async function completeDiscordLogin(code: string): Promise<void> {
  const normalized = normalizeDiscordCode(code);
  if (!normalized) throw new Error('Código de acesso inválido.');
  const response = await postJson('/discord/exchange', { code: normalized, roomCode: DISCORD_ACCOUNT_ROOM });
  if (!response.ok) throw new Error((await response.text()) || 'Não foi possível conectar o Discord.');
  const data = await response.json() as { sessionToken?: string };
  const token = normalizeDiscordCode(data.sessionToken);
  if (!token) throw new Error('Sessão Discord inválida.');
  storeToken(token);
}

/** Encerra no servidor (revoga a autorização) e limpa a sessão local, mesmo que o servidor não responda. */
export async function disconnectDiscord(): Promise<void> {
  const token = readDiscordSessionToken();
  storeToken(null);
  if (!token) return;
  try {
    await postJson('/discord/logout', { sessionToken: token });
  } catch { /* offline: a sessão local já foi limpa */ }
}
