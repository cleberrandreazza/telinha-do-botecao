import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createDiscordGateway, createVoiceStateTracker, GATEWAY_INTENTS } from './discord-gateway.mjs';

const GUILD = '111111111111111111';
const OTHER_GUILD = '222222222222222222';
const CHANNEL = '333333333333333333';
const OTHER_CHANNEL = '444444444444444444';
const USER = '555555555555555555';

function tracked() {
  const changes = [];
  const tracker = createVoiceStateTracker({ onChange: (userId, state) => changes.push([userId, state]) });
  return { tracker, changes };
}

test('GUILD_CREATE registra quem já está em call', () => {
  const { tracker, changes } = tracked();
  tracker.apply('GUILD_CREATE', { id: GUILD, voice_states: [{ user_id: USER, channel_id: CHANNEL }] });
  assert.deepEqual(tracker.get(USER), { guildId: GUILD, channelId: CHANNEL });
  assert.deepEqual(changes, [[USER, { guildId: GUILD, channelId: CHANNEL }]]);
});

test('VOICE_STATE_UPDATE sem troca de canal não avisa de novo', () => {
  const { tracker, changes } = tracked();
  tracker.apply('VOICE_STATE_UPDATE', { guild_id: GUILD, user_id: USER, channel_id: CHANNEL });
  tracker.apply('VOICE_STATE_UPDATE', { guild_id: GUILD, user_id: USER, channel_id: CHANNEL, self_mute: true });
  assert.equal(changes.length, 1);
});

test('troca e saída de canal avisam', () => {
  const { tracker, changes } = tracked();
  tracker.apply('VOICE_STATE_UPDATE', { guild_id: GUILD, user_id: USER, channel_id: CHANNEL });
  tracker.apply('VOICE_STATE_UPDATE', { guild_id: GUILD, user_id: USER, channel_id: OTHER_CHANNEL });
  tracker.apply('VOICE_STATE_UPDATE', { guild_id: GUILD, user_id: USER, channel_id: null });
  assert.equal(tracker.get(USER), null);
  assert.deepEqual(changes.map(([, state]) => state?.channelId ?? null), [CHANNEL, OTHER_CHANNEL, null]);
});

test('saída antiga de outro servidor não apaga a call atual', () => {
  const { tracker } = tracked();
  tracker.apply('VOICE_STATE_UPDATE', { guild_id: GUILD, user_id: USER, channel_id: CHANNEL });
  tracker.apply('VOICE_STATE_UPDATE', { guild_id: OTHER_GUILD, user_id: USER, channel_id: null });
  assert.deepEqual(tracker.get(USER), { guildId: GUILD, channelId: CHANNEL });
});

test('GUILD_CREATE depois de reconectar remove quem saiu durante a queda', () => {
  const { tracker } = tracked();
  tracker.apply('GUILD_CREATE', { id: GUILD, voice_states: [{ user_id: USER, channel_id: CHANNEL }] });
  tracker.reset();
  assert.equal(tracker.ready, false);
  tracker.apply('READY', {});
  tracker.apply('GUILD_CREATE', { id: GUILD, voice_states: [] });
  assert.equal(tracker.ready, true);
  assert.equal(tracker.get(USER), null);
});

test('bot removido do servidor encerra as calls daquele servidor', () => {
  const { tracker } = tracked();
  tracker.apply('VOICE_STATE_UPDATE', { guild_id: GUILD, user_id: USER, channel_id: CHANNEL });
  tracker.apply('GUILD_DELETE', { id: GUILD });
  assert.equal(tracker.get(USER), null);
});

class FakeSocket extends EventEmitter {
  static last = null;
  constructor(url) {
    super();
    this.url = url;
    this.readyState = 1;
    this.sent = [];
    FakeSocket.last = this;
  }
  send(text) { this.sent.push(JSON.parse(text)); }
  close(code) { this.emit('close', code); }
  terminate() { this.emit('close', 1006); }
  receive(packet) { this.emit('message', Buffer.from(JSON.stringify(packet))); }
}

function fakeTimers() {
  const timeouts = [];
  return {
    timeouts,
    setTimer: (fn, ms) => { const t = { fn, ms }; timeouts.push(t); return t; },
    clearTimer: () => {},
    setRepeat: (fn, ms) => ({ fn, ms }),
    clearRepeat: () => {},
  };
}

test('HELLO dispara IDENTIFY com as intents de voz e repassa os eventos', () => {
  const events = [];
  const statuses = [];
  const timers = fakeTimers();
  const gateway = createDiscordGateway({
    token: 'bot-token',
    onDispatch: (type, data) => events.push([type, data]),
    onStatus: (up) => statuses.push(up),
    WebSocketImpl: FakeSocket,
    log: {},
    ...timers,
  });
  gateway.start();
  const socket = FakeSocket.last;
  socket.receive({ op: 10, d: { heartbeat_interval: 1000 } });
  assert.equal(socket.sent[0].op, 2);
  assert.equal(socket.sent[0].d.token, 'bot-token');
  assert.equal(socket.sent[0].d.intents, GATEWAY_INTENTS);
  socket.receive({ op: 0, s: 1, t: 'READY', d: {} });
  socket.receive({ op: 0, s: 2, t: 'VOICE_STATE_UPDATE', d: { user_id: USER } });
  assert.deepEqual(events.map(([type]) => type), ['READY', 'VOICE_STATE_UPDATE']);
  assert.deepEqual(statuses, [true]);
  socket.receive({ op: 1 });
  assert.deepEqual(socket.sent.at(-1), { op: 1, d: 2 });
  gateway.stop();
});

test('queda comum reconecta e token recusado para de tentar', () => {
  const timers = fakeTimers();
  const gateway = createDiscordGateway({ token: 't', onDispatch: () => {}, WebSocketImpl: FakeSocket, log: {}, ...timers });
  gateway.start();
  FakeSocket.last.emit('close', 1006);
  assert.equal(timers.timeouts.length, 1);
  timers.timeouts[0].fn();
  FakeSocket.last.emit('close', 4004);
  assert.equal(timers.timeouts.length, 1);
});

test('guarda nome e foto do servidor antes de avisar a call', () => {
  let seen = null;
  const tracker = createVoiceStateTracker({ onChange: () => { seen = tracker.guild(GUILD); } });
  tracker.apply('GUILD_CREATE', { id: GUILD, name: 'Botecão', icon: 'a1b2c3d4', voice_states: [{ user_id: USER, channel_id: CHANNEL }] });
  const expected = { name: 'Botecão', iconUrl: `https://cdn.discordapp.com/icons/${GUILD}/a1b2c3d4.png?size=96` };
  assert.deepEqual(seen, expected);
  // A queda do gateway não apaga a foto; quem entra na sala durante a queda ainda a recebe.
  tracker.reset();
  assert.deepEqual(tracker.guild(GUILD), expected);
});

test('troca de foto, servidor sem foto e bot removido', () => {
  const { tracker } = tracked();
  tracker.apply('GUILD_CREATE', { id: GUILD, name: 'Botecão', icon: 'a1b2c3d4' });
  tracker.apply('GUILD_UPDATE', { id: GUILD, name: 'Boteco', icon: null });
  assert.deepEqual(tracker.guild(GUILD), { name: 'Boteco' });
  tracker.apply('GUILD_UPDATE', { id: GUILD, name: 'Boteco', icon: '../x' });
  assert.deepEqual(tracker.guild(GUILD), { name: 'Boteco' });
  tracker.apply('GUILD_DELETE', { id: GUILD });
  assert.equal(tracker.guild(GUILD), null);
  assert.equal(tracker.guild(null), null);
});
