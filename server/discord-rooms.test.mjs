import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cancelRoomHold, ensureVoiceRoom, holdEmptyRoom, restoreVoiceRoom, roomForVoice } from './discord-rooms.mjs';

const VOICE = '123456789012345678';
const GUILD = '987654321098765432';

test('cria uma sala vinculada ao servidor e canal de voz, sem privacidade Discord', () => {
  const rooms = new Map();
  const { room, created } = ensureVoiceRoom(rooms, VOICE, GUILD);
  assert.equal(created, true);
  assert.equal(room.voiceChannelId, VOICE);
  assert.equal(room.guildId, GUILD);
  assert.equal(room.password, null);
  assert.equal(room.discordPrivate, false);
  assert.equal(room.discordRestricted, true);
});

test('reutiliza a sala do mesmo canal e servidor', () => {
  const rooms = new Map();
  const first = ensureVoiceRoom(rooms, VOICE, GUILD);
  const second = ensureVoiceRoom(rooms, VOICE, GUILD);
  assert.equal(second.created, false);
  assert.equal(second.room.code, first.room.code);
});

test('não mistura canais ou servidores diferentes', () => {
  const rooms = new Map();
  const first = ensureVoiceRoom(rooms, VOICE, GUILD);
  const otherChannel = ensureVoiceRoom(rooms, '111111111111111111', GUILD);
  const otherGuild = ensureVoiceRoom(rooms, VOICE, '222222222222222222');
  assert.notEqual(first.room.code, otherChannel.room.code);
  assert.notEqual(first.room.code, otherGuild.room.code);
  assert.equal(roomForVoice(rooms, VOICE, GUILD).code, first.room.code);
});

test('sala removida não reaproveita o código antigo', () => {
  const rooms = new Map();
  const first = ensureVoiceRoom(rooms, VOICE, GUILD);
  rooms.delete(first.room.code);
  const next = ensureVoiceRoom(rooms, VOICE, GUILD);
  assert.equal(next.created, true);
  assert.notEqual(next.room.code, first.room.code);
});

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('sala recuperada do banco some se ninguém entrar', async () => {
  const rooms = new Map();
  let released = 0;
  const room = restoreVoiceRoom(rooms, 'ABC234', VOICE, GUILD);
  holdEmptyRoom(rooms, room, 10, () => { released += 1; });
  holdEmptyRoom(rooms, room, 10, () => { released += 1; });
  await wait(40);
  assert.equal(rooms.size, 0);
  assert.equal(released, 1);
});

test('sala com gente ou com o prazo cancelado continua de pé', async () => {
  const rooms = new Map();
  const busy = restoreVoiceRoom(rooms, 'ABC234', VOICE, GUILD);
  holdEmptyRoom(rooms, busy, 10);
  busy.peers.set('p1', {});
  const back = restoreVoiceRoom(rooms, 'DEF567', VOICE, GUILD);
  holdEmptyRoom(rooms, back, 10);
  cancelRoomHold(back);
  await wait(40);
  assert.equal(rooms.size, 2);
});

test('prazo antigo não apaga a sala nova com o mesmo código', async () => {
  const rooms = new Map();
  holdEmptyRoom(rooms, restoreVoiceRoom(rooms, 'ABC234', VOICE, GUILD), 10);
  rooms.delete('ABC234');
  const next = restoreVoiceRoom(rooms, 'ABC234', VOICE, GUILD);
  await wait(40);
  assert.equal(rooms.get('ABC234'), next);
});
