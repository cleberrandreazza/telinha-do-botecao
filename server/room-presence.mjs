const NAME_LIMIT = 30;

function cleanName(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, NAME_LIMIT);
}

/** Apelido enviado pelo cliente; vazio vira Anônimo. */
export function roomNickname(clientNickname) {
  return cleanName(clientNickname) || 'Anônimo';
}

/** clientId do navegador. Formato inesperado vira vazio e a chave cai no peer. */
export function readClientId(value) {
  if (typeof value !== 'string') return '';
  const id = value.trim().slice(0, 64);
  return /^[A-Za-z0-9_-]{8,64}$/.test(id) ? id : '';
}

/** O F5 muda o peerId. O clientId é o que continua igual. */
export function presenceKey({ clientId, peerId }) {
  return clientId || peerId;
}

export function presenceNoticeLabel(nickname, notice) {
  const name = cleanName(nickname) || 'Anônimo';
  return notice === 'leave' ? `${name} saiu` : `${name} entrou`;
}

export function appendRoomNotice(history, entry, limit = 50) {
  const notice = entry.notice === 'leave' ? 'leave' : 'join';
  const record = {
    id: entry.id,
    from: entry.from,
    nickname: cleanName(entry.nickname) || 'Anônimo',
    text: presenceNoticeLabel(entry.nickname, notice),
    ts: entry.ts,
    clientId: entry.clientId || null,
    notice,
  };
  history.push(record);
  if (history.length > limit) history.splice(0, history.length - limit);
  return record;
}

export function roomNoticePayload(entry) {
  const payload = {
    type: 'room-notice',
    id: entry.id,
    from: entry.from,
    nickname: entry.nickname,
    text: entry.text,
    ts: entry.ts,
    notice: entry.notice,
  };
  if (entry.clientId) payload.clientId = entry.clientId;
  return payload;
}

/**
 * A saída entra no chat na hora. graceMs só existe para um teste segurar
 * o aviso e cancelar se a mesma pessoa voltar antes.
 */
export function createPresenceTracker({ graceMs = 0, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const pending = new Map();
  const slot = (roomCode, key) => `${roomCode}:${key}`;

  return {
    noteJoin(roomCode, key) {
      const waiting = pending.get(slot(roomCode, key));
      if (!waiting) return 'arrived';
      clearTimer(waiting.timer);
      pending.delete(slot(roomCode, key));
      return 'reconnect';
    },
    noteLeave(roomCode, key, commit) {
      const id = slot(roomCode, key);
      const previous = pending.get(id);
      if (previous) clearTimer(previous.timer);
      if (!(graceMs > 0)) {
        pending.delete(id);
        commit();
        return;
      }
      const timer = setTimer(() => {
        if (pending.get(id)?.timer !== timer) return;
        pending.delete(id);
        commit();
      }, graceMs);
      if (typeof timer?.unref === 'function') timer.unref();
      pending.set(id, { timer });
    },
    clearRoom(roomCode) {
      const prefix = `${roomCode}:`;
      for (const [id, waiting] of pending) {
        if (!id.startsWith(prefix)) continue;
        clearTimer(waiting.timer);
        pending.delete(id);
      }
    },
  };
}
