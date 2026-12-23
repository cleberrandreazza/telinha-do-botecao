import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clearRoomSession,
  getClientId,
  loadRoomSession,
  saveRoomSession,
  CLIENT_ID_KEY,
  ROOM_SESSION_KEY,
} from './session.ts';
import type { RoomSession, StorageLike } from './session.ts';

/** Storage falso, em memória (Node não tem sessionStorage). */
class MemoryStorage implements StorageLike {
  private data = new Map<string, string>();

  getItem(key: string): string | null {
    return this.data.has(key) ? this.data.get(key)! : null;
  }

  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }
}

function makeSession(overrides: Partial<RoomSession> = {}): RoomSession {
  return {
    code: 'ABC123',
    nickname: 'Zé',
    wasSharing: false,
    savedAt: Date.now(),
    ...overrides,
  };
}

test('save e load fazem round-trip da sessao da sala', () => {
  const storage = new MemoryStorage();
  const session = makeSession({ code: 'ABC123', nickname: 'Ana', wasSharing: true });

  saveRoomSession(session, storage);
  const loaded = loadRoomSession(storage);

  assert.deepEqual(loaded, session);
});

test('load devolve null quando nao ha dado salvo', () => {
  const storage = new MemoryStorage();
  assert.equal(loadRoomSession(storage), null);
});

test('load devolve null quando o JSON esta corrompido', () => {
  const storage = new MemoryStorage();
  storage.setItem(ROOM_SESSION_KEY, '{isto nao e json');

  assert.equal(loadRoomSession(storage), null);
});

test('load devolve null quando o dado tem mais de 12 horas', () => {
  const storage = new MemoryStorage();
  const old = makeSession({ savedAt: Date.now() - 13 * 60 * 60 * 1000 });
  storage.setItem(ROOM_SESSION_KEY, JSON.stringify(old));

  assert.equal(loadRoomSession(storage), null);
});

test('load devolve null quando code ou nickname estao vazios', () => {
  const storage = new MemoryStorage();
  storage.setItem(ROOM_SESSION_KEY, JSON.stringify(makeSession({ code: '   ' })));
  assert.equal(loadRoomSession(storage), null);

  storage.setItem(ROOM_SESSION_KEY, JSON.stringify(makeSession({ nickname: '' })));
  assert.equal(loadRoomSession(storage), null);
});

test('clear remove a sessao salva', () => {
  const storage = new MemoryStorage();
  saveRoomSession(makeSession(), storage);
  assert.ok(loadRoomSession(storage) !== null);

  clearRoomSession(storage);
  assert.equal(loadRoomSession(storage), null);
  assert.equal(storage.getItem(ROOM_SESSION_KEY), null);
});

// ── clientId (identidade estável entre recargas) ───────

test('getClientId devolve o mesmo id em chamadas seguidas', () => {
  const storage = new MemoryStorage();

  const first = getClientId(storage);
  const second = getClientId(storage);

  assert.ok(first.length > 0);
  assert.equal(first, second);
});

test('getClientId sobrevive ao F5 (o id fica guardado no storage)', () => {
  const storage = new MemoryStorage();

  const before = getClientId(storage);
  // Simula o F5: a página recarrega, mas o sessionStorage continua.
  const after = getClientId(storage);

  assert.equal(before, after);
  assert.equal(storage.getItem(CLIENT_ID_KEY), before);
});

test('getClientId gera ids diferentes para storages diferentes', () => {
  const a = new MemoryStorage();
  const b = new MemoryStorage();

  assert.ok(getClientId(a) !== getClientId(b));
});

test('getClientId no desktop sobrevive a fechar e abrir o app; na web cada aba tem o seu', () => {
  const g = globalThis as Record<string, unknown>;
  const saved = ['window', 'localStorage', 'sessionStorage'].map((key) => [key, Object.getOwnPropertyDescriptor(g, key)] as const);
  const set = (key: string, value: unknown) => Object.defineProperty(g, key, { value, configurable: true, writable: true });
  try {
    set('localStorage', new MemoryStorage());
    set('sessionStorage', new MemoryStorage());
    set('window', { __TAURI_INTERNALS__: {} });
    const app = getClientId();
    set('sessionStorage', new MemoryStorage());
    assert.equal(getClientId(), app);

    set('window', {});
    const tab = getClientId();
    assert.ok(tab !== app);
    set('sessionStorage', new MemoryStorage());
    assert.ok(getClientId() !== tab);
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(g, key, descriptor);
      else delete g[key];
    }
  }
});

test('getClientId devolve string vazia sem storage', () => {
  assert.equal(getClientId(null), '');
});