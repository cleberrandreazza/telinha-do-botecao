import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  appendRoomNotice,
  applyProfileUpdate,
  assignProfile,
  createPresenceTracker,
  discordAvatarUrl,
  presenceKey,
  presenceNoticeLabel,
  readClientId,
  roomNickname,
} from './room-presence.mjs';

test('a sala do Discord usa o nome da conta', () => {
  assert.equal(roomNickname('Anônimo', 'zk'), 'zk');
  assert.equal(roomNickname('apelido local', '  fabinhoo  '), 'fabinhoo');
});

test('sem nome do Discord continua o apelido enviado', () => {
  assert.equal(roomNickname('Zé', ''), 'Zé');
  assert.equal(roomNickname('   ', null), 'Anônimo');
});

test('o nome cabe em 30 caracteres e perde controle', () => {
  assert.equal(roomNickname('x', `ab\u0000${'c'.repeat(40)}`), `ab${'c'.repeat(28)}`);
});

test('a foto do Discord usa o hash e, sem ele, o avatar padrão', () => {
  assert.equal(
    discordAvatarUrl('1576204543526703144', 'a1b2c3d4e5'),
    'https://cdn.discordapp.com/avatars/1576204543526703144/a1b2c3d4e5.png?size=64',
  );
  assert.equal(
    discordAvatarUrl('1576204543526703144', 'a_a1b2c3d4'),
    'https://cdn.discordapp.com/avatars/1576204543526703144/a_a1b2c3d4.png?size=64',
  );
  const fallback = discordAvatarUrl('1576204543526703144', '');
  assert.equal(fallback.startsWith('https://cdn.discordapp.com/embed/avatars/'), true);
  assert.equal(fallback.endsWith('.png'), true);
  assert.equal(discordAvatarUrl('nao-e-id', 'a1b2c3d4'), '');
  assert.equal(discordAvatarUrl('1576204543526703144', 'javascript:alert(1)').includes('embed/avatars/'), true);
});

test('clientId estranho não vira chave de presença', () => {
  assert.equal(readClientId('abc12345'), 'abc12345');
  assert.equal(readClientId('curto'), '');
  assert.equal(readClientId('com espaço válido'), '');
  assert.equal(presenceKey({ clientId: 'abc12345', peerId: 'p9' }), 'abc12345');
  assert.equal(presenceKey({ clientId: '', peerId: 'p9' }), 'p9');
});

test('as linhas do chat dizem quem entrou e quem saiu', () => {
  assert.equal(presenceNoticeLabel('zk', 'join'), 'zk entrou');
  assert.equal(presenceNoticeLabel('zk', 'leave'), 'zk saiu');
});

test('o histórico guarda o aviso e respeita o teto', () => {
  const history = [];
  const entry = appendRoomNotice(history, {
    id: 'm1',
    from: 'p1',
    nickname: 'zk',
    notice: 'join',
    ts: 10,
    clientId: 'abc12345',
  }, 1);
  appendRoomNotice(history, {
    id: 'm2',
    from: 'p2',
    nickname: 'Ana',
    notice: 'leave',
    ts: 11,
    clientId: null,
  }, 1);
  assert.equal(entry.text, 'zk entrou');
  assert.equal(history.length, 1);
  assert.equal(history[0].text, 'Ana saiu');
  assert.equal(history[0].notice, 'leave');
});

test('F5 dentro da espera não escreve saída nem nova entrada', () => {
  const timers = [];
  const tracker = createPresenceTracker({
    graceMs: 12_000,
    setTimer(fn, ms) {
      const handle = { fn, ms };
      timers.push(handle);
      return handle;
    },
    clearTimer(handle) {
      handle.cleared = true;
    },
  });
  let committed = 0;
  tracker.noteLeave('AB234C', 'abc12345', () => { committed += 1; });
  assert.equal(tracker.noteJoin('AB234C', 'abc12345'), 'reconnect');
  assert.equal(timers[0].cleared, true);
  timers[0].fn();
  assert.equal(committed, 0);
  assert.equal(tracker.noteJoin('AB234C', 'abc12345'), 'arrived');
});

test('a saída entra no chat na hora', () => {
  let committed = 0;
  const tracker = createPresenceTracker({ graceMs: 0, setTimer() { throw new Error('não espera'); } });
  tracker.noteLeave('AB234C', 'abc12345', () => { committed += 1; });
  assert.equal(committed, 1);
  assert.equal(tracker.noteJoin('AB234C', 'abc12345'), 'arrived');
});

test('a saída vira aviso quando a espera acaba', () => {
  let fire = null;
  const tracker = createPresenceTracker({
    graceMs: 12_000,
    setTimer(fn) {
      fire = fn;
      return { unref() {} };
    },
    clearTimer() {},
  });
  let committed = 0;
  tracker.noteLeave('AB234C', 'abc12345', () => { committed += 1; });
  assert.equal(committed, 0);
  fire();
  assert.equal(committed, 1);
});

test('apagar a sala cancela a saída pendente', () => {
  const timers = [];
  const tracker = createPresenceTracker({
    graceMs: 12_000,
    setTimer(fn) {
      const handle = { fn };
      timers.push(handle);
      return handle;
    },
    clearTimer(handle) {
      handle.cleared = true;
    },
  });
  tracker.noteLeave('AB234C', 'abc12345', () => {});
  tracker.noteLeave('ZZZZZZ', 'outro123', () => {});
  tracker.clearRoom('AB234C');
  assert.equal(timers[0].cleared, true);
  assert.equal(timers[1].cleared, undefined);
});

const DISCORD = { discordUserId: '1', username: 'zk', avatarUrl: 'https://cdn.discordapp.com/embed/avatars/1.png' };
const LOCAL_AVATAR = 'data:image/webp;base64,QUJD';

test('entrar com o Discord conectado ignora nick e foto locais', () => {
  const peer = {};
  assignProfile(peer, { nickname: 'local', avatarUrl: LOCAL_AVATAR }, DISCORD);
  assert.equal(peer.nickname, 'zk');
  assert.equal(peer.avatarUrl, DISCORD.avatarUrl);
});

test('salvar o perfil local não sobrescreve o do Discord', () => {
  const peer = {};
  assignProfile(peer, { nickname: 'local' }, DISCORD);
  applyProfileUpdate(peer, { nickname: 'local', avatarUrl: LOCAL_AVATAR });
  assert.equal(peer.nickname, 'zk');
  assert.equal(peer.avatarUrl, DISCORD.avatarUrl);
  applyProfileUpdate(peer, { nickname: 'local', avatarUrl: null });
  assert.equal(peer.avatarUrl, DISCORD.avatarUrl);
});

test('conectar o Discord já dentro da sala troca a identidade', () => {
  const peer = {};
  assignProfile(peer, { nickname: 'local', avatarUrl: LOCAL_AVATAR }, null);
  applyProfileUpdate(peer, {}, DISCORD);
  assert.equal(peer.nickname, 'zk');
  assert.equal(peer.avatarUrl, DISCORD.avatarUrl);
});

test('sem Discord o perfil local continua editável, inclusive depois de sair da conta', () => {
  const peer = {};
  assignProfile(peer, { nickname: 'local' }, DISCORD);
  assignProfile(peer, { nickname: 'local', avatarUrl: LOCAL_AVATAR }, null);
  assert.equal(peer.nickname, 'local');
  applyProfileUpdate(peer, { nickname: 'novo', avatarUrl: null });
  assert.equal(peer.nickname, 'novo');
  assert.equal(peer.avatarUrl, '');
});
