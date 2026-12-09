import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_SOUND_VOLUMES, areSoundsEnabled, normalizeSoundVolumes, playSound, resolveEventSounds, setSoundsEnabled, soundForEvent, soundGainFor, voicePresenceSounds,
} from './sounds.ts';

test('entrar no canal de voz toca o som de entrada', () => {
  assert.deepEqual(voicePresenceSounds(null, 'vc1'), ['peer-joined']);
  assert.deepEqual(voicePresenceSounds('vc1', 'vc2'), ['peer-joined']);
  assert.deepEqual(voicePresenceSounds('away', 'vc1', new Set(['away'])), ['peer-joined']);
});

test('sair do canal de voz toca o som de saída', () => {
  assert.deepEqual(voicePresenceSounds('vc1', null), ['peer-left']);
  assert.deepEqual(voicePresenceSounds('vc1', 'away', new Set(['away'])), ['peer-left']);
  assert.deepEqual(voicePresenceSounds(null, 'away', new Set(['away'])), []);
  assert.deepEqual(voicePresenceSounds('vc1', 'vc1'), []);
});

test('começar a transmitir toca o som de nova stream', () => {
  assert.equal(soundForEvent({ type: 'sharing-started' }), 'stream-started');
});

test('mensagem de outro toca o som de mensagem', () => {
  assert.equal(
    soundForEvent({ type: 'chat-message', own: false, history: false }),
    'message',
  );
});

test('mensagem própria não toca som', () => {
  assert.equal(
    soundForEvent({ type: 'chat-message', own: true, history: false }),
    null,
  );
});

test('histórico do chat não toca som', () => {
  assert.equal(
    soundForEvent({ type: 'chat-message', own: false, history: true }),
    null,
  );
});

test('contexto suspenso é retomado e agenda o som', async () => {
  const started: string[] = [];
  const fake = {
    state: 'suspended' as AudioContextState,
    currentTime: 0,
    destination: {},
    resume() {
      this.state = 'running';
      return Promise.resolve();
    },
    createOscillator() {
      return {
        type: 'sine' as OscillatorType,
        frequency: { setValueAtTime() {} },
        connect() {},
        start() { started.push('start'); },
        stop() {},
      };
    },
    createGain() {
      return {
        gain: { setValueAtTime() {}, linearRampToValueAtTime() {} },
        connect() {},
      };
    },
  };
  const previous = globalThis.window;
  Object.assign(globalThis, {
    window: { AudioContext: function AudioContext() { return fake; } },
  });
  playSound('peer-joined');
  assert.deepEqual(started, ['start', 'start']);
  await Promise.resolve();
  assert.deepEqual(started, ['start', 'start']);
  if (previous === undefined) {
    delete (globalThis as { window?: unknown }).window;
  } else {
    Object.assign(globalThis, { window: previous });
  }
});

test('tocar som sem browser não quebra nada', () => {
  // Sem window não há AudioContext: a chamada precisa sair em silêncio.
  playSound('message');
  assert.equal(areSoundsEnabled(), true);
});

test('os sons podem ser desligados e religados', () => {
  setSoundsEnabled(false);
  assert.equal(areSoundsEnabled(), false);
  playSound('message');
  setSoundsEnabled(true);
  assert.equal(areSoundsEnabled(), true);
});

test('preferência ausente (config antiga) mantém os sons ligados', () => {
  assert.equal(resolveEventSounds(undefined), true);
  assert.equal(resolveEventSounds(null), true);
  assert.equal(resolveEventSounds('lixo'), true);
});

test('preferência salva desliga só quando é false de fato', () => {
  assert.equal(resolveEventSounds(false), false);
  assert.equal(resolveEventSounds(true), true);
});

test('volumes por som: padrão 100%, valores limitados a 0–200 e lixo vira padrão', () => {
  assert.deepEqual(normalizeSoundVolumes(undefined), DEFAULT_SOUND_VOLUMES);
  assert.equal(normalizeSoundVolumes({ message: 50 }).message, 50);
  assert.equal(normalizeSoundVolumes({ message: 500 }).message, 200);
  assert.equal(normalizeSoundVolumes({ message: -3 })['peer-left'], 100);
  assert.equal(normalizeSoundVolumes({ message: -3 }).message, 0);
  assert.equal(normalizeSoundVolumes({ message: 'alto' }).message, 100);
  assert.equal(normalizeSoundVolumes({ 'peer-joined': null })['peer-joined'], 100);
});

test('ganho do som: proporcional ao padrão, zero muda e teto de segurança', () => {
  assert.equal(soundGainFor('message', 100), 0.1);
  assert.equal(soundGainFor('message', 0), 0);
  assert.ok(Math.abs(soundGainFor('peer-joined', 50) - 0.11) < 1e-9);
  assert.equal(soundGainFor('stream-started', 200), 0.48);
  assert.equal(soundGainFor('stream-started', 1000), 0.6);
});
