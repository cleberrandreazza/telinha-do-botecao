import { randomBytes } from 'node:crypto';

export const INVITE_TTL_MS = 30 * 60 * 1000;
const MAX_INVITES = 500;
/** A chave que a pessoa copia: prefixo reconhecível + token curto. */
export const INVITE_KEY_PREFIX = 'TLN-';
export function formatInviteKey(token) {
  return `${INVITE_KEY_PREFIX}${token}`;
}
export const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,32}$/;

/** Links únicos e curtos do /telinha. Ficam em memória: valem poucos minutos e só apontam para um código de sala. */
export function createInviteStore({ ttlMs = INVITE_TTL_MS, now = () => Date.now() } = {}) {
  const invites = new Map();

  function purge() {
    const at = now();
    for (const [token, invite] of invites) if (invite.expiresAt <= at) invites.delete(token);
  }

  return {
    create(roomCode) {
      purge();
      if (invites.size >= MAX_INVITES) invites.delete(invites.keys().next().value);
      const token = randomBytes(16).toString('base64url');
      invites.set(token, { roomCode, expiresAt: now() + ttlMs });
      return token;
    },
    resolve(token) {
      if (!INVITE_TOKEN_PATTERN.test(String(token || ''))) return null;
      const invite = invites.get(token);
      if (!invite) return null;
      if (invite.expiresAt <= now()) {
        invites.delete(token);
        return null;
      }
      return invite.roomCode;
    },
  };
}
