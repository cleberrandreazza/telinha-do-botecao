import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ENTRY_LIMIT_MS, embedEntryStep, entryAligned, startPartyEntry, stepPartyEntry,
  type PartyEntryInput, type PartyEntryState,
} from './partyEntry.ts';

const base: PartyEntryInput = {
  now: 1_000, playing: true, ended: false, expected: 1_200, currentTime: 0, duration: 5_400,
  spans: [{ start: 0, end: 30 }], seeking: false, readyState: 4, baseRate: 1,
};

function seeked(): PartyEntryState {
  return stepPartyEntry(startPartyEntry(1_000), base).state;
}

test('quem entra no meio salta para o ponto da sala mesmo sem ele estar baixado', () => {
  const { step } = stepPartyEntry(startPartyEntry(1_000), base);
  assert.deepEqual(step, { action: 'seek', to: 1_201 });
});

test('fica parado ate ter folga baixada e o relogio da sala chegar no ponto', () => {
  const state = seeked();
  const at = { ...base, currentTime: 1_201 };
  assert.equal(stepPartyEntry(state, { ...at, now: 1_300, expected: 1_200.3, seeking: true, spans: [] }).step.action, 'wait');
  assert.equal(stepPartyEntry(state, { ...at, now: 1_500, expected: 1_200.5, spans: [{ start: 1_200, end: 1_201.5 }] }).step.action, 'wait');
  const loaded = [{ start: 1_200, end: 1_210 }];
  assert.equal(stepPartyEntry(state, { ...at, now: 1_600, expected: 1_200.6, spans: loaded }).step.action, 'wait');
  assert.deepEqual(stepPartyEntry(state, { ...at, now: 2_000, expected: 1_201, spans: loaded }).step, { action: 'enter', aligned: true });
});

test('sala passou do ponto: salta de novo com folga pelo tempo que levou', () => {
  const next = stepPartyEntry(seeked(), { ...base, now: 4_000, expected: 1_203, currentTime: 1_201, spans: [{ start: 1_200, end: 1_204 }] });
  assert.equal(next.step.action, 'seek');
  if (next.step.action === 'seek') assert.ok(next.step.to > 1_206 && next.step.to < 1_208, String(next.step.to));
});

test('ponto da sala ja baixado: o salto e curto', () => {
  const next = stepPartyEntry(seeked(), { ...base, now: 4_000, expected: 1_203, currentTime: 1_201, spans: [{ start: 1_200, end: 1_260 }] });
  assert.deepEqual(next.step, { action: 'seek', to: 1_203.4 });
});

test('ninguem fica preso: tres saltos ou o limite de tempo liberam a entrada', () => {
  const tired = { ...seeked(), seeks: 3 };
  const behind = { ...base, now: 9_000, expected: 1_208, currentTime: 1_201, spans: [{ start: 1_200, end: 1_204 }] };
  assert.deepEqual(stepPartyEntry(tired, behind).step, { action: 'enter', aligned: false });
  assert.deepEqual(stepPartyEntry(seeked(), { ...base, now: 1_000 + ENTRY_LIMIT_MS, seeking: true }).step, { action: 'enter', aligned: false });
});

test('sala pausada: para exatamente no ponto dela', () => {
  const paused = { ...base, playing: false, expected: 300 };
  const first = stepPartyEntry(startPartyEntry(1_000), paused);
  assert.deepEqual(first.step, { action: 'seek', to: 300 });
  assert.deepEqual(stepPartyEntry(first.state, { ...paused, currentTime: 300, spans: [{ start: 299, end: 305 }] }).step, { action: 'enter', aligned: true });
});

test('evento que ainda nao comecou entra direto, sem salto', () => {
  assert.deepEqual(stepPartyEntry(startPartyEntry(1_000), { ...base, playing: false, expected: 0 }).step, { action: 'enter', aligned: true });
  assert.equal(stepPartyEntry(startPartyEntry(1_000), { ...base, playing: false, expected: 0, spans: [], readyState: 1 }).step.action, 'wait');
});

test('anfitriao mudou o ponto durante a entrada: acompanha', () => {
  const next = stepPartyEntry(seeked(), { ...base, now: 1_500, expected: 60, currentTime: 1_201, spans: [{ start: 1_200, end: 1_210 }] });
  assert.deepEqual(next.step, { action: 'seek', to: 61 });
});

test('fim do video e filme encerrado nao esperam', () => {
  assert.equal(stepPartyEntry(startPartyEntry(1_000), { ...base, ended: true }).step.action, 'enter');
  const step = stepPartyEntry(startPartyEntry(1_000), { ...base, expected: 5_399.8 }).step;
  assert.deepEqual(step, { action: 'seek', to: 5_400 });
});

test('iframe: salta, mede o atraso do salto e so libera perto da sala', () => {
  const input = { now: 1_000, roomPlaying: true, advancing: true, expected: 1_200, currentTime: 0 };
  const first = embedEntryStep(startPartyEntry(0), input);
  assert.deepEqual(first.step, { action: 'seek', to: 1_200.5 });
  // Logo depois do salto o iframe ainda conta o tempo antigo: espera.
  assert.equal(embedEntryStep(first.state, { ...input, now: 1_250, expected: 1_200.25 }).step.action, 'wait');
  assert.equal(embedEntryStep(first.state, { ...input, now: 3_000, advancing: false, expected: 1_202, currentTime: 1_200.5 }).step.action, 'wait');
  // Voltou a tocar 2 s atrás: mira 2 s além.
  const second = embedEntryStep(first.state, { ...input, now: 3_500, expected: 1_202.5, currentTime: 1_200.5 });
  assert.deepEqual(second.step, { action: 'seek', to: 1_205 });
  assert.deepEqual(embedEntryStep(second.state, { ...input, now: 6_000, expected: 1_205, currentTime: 1_204.8 }).step, { action: 'enter', aligned: true });
  assert.deepEqual(embedEntryStep(second.state, { ...input, now: ENTRY_LIMIT_MS, advancing: false }).step, { action: 'enter', aligned: false });
});

test('iframe que passou da sala espera parado ela alcancar', () => {
  const state = { ...startPartyEntry(0), seeks: 1, seekAt: 1_000, lead: 4 };
  const input = { now: 5_000, roomPlaying: true, advancing: true, expected: 300, currentTime: 302 };
  const held = embedEntryStep(state, input);
  assert.equal(held.step.action, 'hold');
  const still = { ...input, advancing: false };
  assert.equal(embedEntryStep(held.state, { ...still, expected: 301 }).step.action, 'wait');
  const freed = embedEntryStep(held.state, { ...still, expected: 301.9 });
  assert.equal(freed.step.action, 'play');
  assert.equal(embedEntryStep(freed.state, { ...input, now: 7_500, expected: 302.3, currentTime: 302.2 }).step.action, 'enter');
  // A sala pausou ou voltou muito: a espera acaba e o ponto é recalculado.
  assert.deepEqual(embedEntryStep(held.state, { ...still, roomPlaying: false, expected: 301 }).step, { action: 'seek', to: 301 });
  assert.equal(embedEntryStep(held.state, { ...input, expected: 60 }).step.action, 'seek');
});

test('iframe com a sala pausada so aparece parado no ponto dela', () => {
  const input = { now: 1_000, roomPlaying: false, advancing: false, expected: 300, currentTime: 0 };
  const first = embedEntryStep(startPartyEntry(0), input);
  assert.deepEqual(first.step, { action: 'seek', to: 300 });
  const there = { ...input, now: 2_500, currentTime: 300 };
  // Saltar um vídeo parado faz o iframe carregar e tocar um instante.
  assert.equal(embedEntryStep(first.state, { ...there, busy: true }).step.action, 'wait');
  assert.equal(embedEntryStep(first.state, { ...there, advancing: true }).step.action, 'wait');
  assert.equal(embedEntryStep(first.state, there).step.action, 'enter');
  assert.equal(embedEntryStep(startPartyEntry(0), { ...input, expected: 0 }).step.action, 'enter');
});

test('player nativo so aparece alinhado e sem buffering', () => {
  const ok = { playing: true, ended: false, expected: 600, timePos: 599.2, buffering: false };
  assert.equal(entryAligned(ok), true);
  assert.equal(entryAligned({ ...ok, timePos: 0 }), false);
  assert.equal(entryAligned({ ...ok, buffering: true }), false);
  assert.equal(entryAligned({ ...ok, timePos: null }), false);
  assert.equal(entryAligned({ ...ok, playing: false }), false);
  assert.equal(entryAligned({ ...ok, playing: false, timePos: 599.9 }), true);
  assert.equal(entryAligned({ ...ok, ended: true, timePos: 0 }), true);
});
