import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NATIVE_LEAD_MAX_S, NativeFillMeter, nativeLeadSeconds } from './nativeLead.ts';
import { nativeStartPosition, noteNativeSeekLanded, planNativeMpvSync, type NativeSyncInput } from './nativeMpvSync.ts';

/** Convidado que entra com a sala tocando em 200 s. `ratio`: internet dividida pelo peso do arquivo. */
function join(ratio: number, { setup = 1.5, totalS = 600 } = {}) {
  const meter = new NativeFillMeter();
  let room = 200;
  let pos = nativeStartPosition({ playing: true, ended: false, expected: room, baseRate: 1 })!;
  let cacheEnd = pos;
  let wait = setup;
  let need = 1;
  let buffering = true;
  let paused = false;
  let speed = 1;
  let last = { at: 0, target: pos, lead: pos - room };
  let pending: { startedAt: number; target: number } | null = { startedAt: 0, target: pos };
  let latency = 0;
  let seeks = 0;
  let synced = 0;
  let steps = 0;
  for (let at = 0; at < totalS; at += 0.5) {
    const now = at * 1000;
    room += 0.5;
    if (wait > 0) wait -= 0.5;
    else cacheEnd = Math.min(cacheEnd + 0.5 * ratio, pos + 120);
    if (buffering && cacheEnd - pos >= need) buffering = false;
    if (!buffering && !paused) {
      pos = Math.min(cacheEnd, pos + 0.5 * speed);
      if (pos >= cacheEnd) buffering = true;
    }
    meter.add(now, pos, cacheEnd);
    if (pending) {
      const took = noteNativeSeekLanded(pending, { timePos: pos, buffering }, now, latency);
      if (took !== null) { latency = took; pending = null; }
    }
    const plan = planNativeMpvSync({
      playing: true, ended: false, timePos: pos, duration: 7_200, buffering, cacheEnd, paused, expected: room, now,
      lastSeekAt: last.at, lastSeekTarget: last.target, lastSeekLead: last.lead,
      seekLatencyS: nativeLeadSeconds(latency, meter.rate, meter.chasing(now)), currentSpeed: speed, baseRate: 1,
    });
    if (plan.speed !== null) speed = plan.speed;
    if (plan.pause !== null) paused = plan.pause;
    if (plan.seek !== null) {
      seeks += 1;
      meter.syncSeek(now);
      meter.jumped();
      last = { at: now, target: plan.seek, lead: plan.seek - room };
      pending = { startedAt: now, target: plan.seek };
      if (plan.seek < pos || plan.seek > cacheEnd) { cacheEnd = plan.seek; wait = setup; buffering = true; }
      pos = plan.seek;
    }
    if (at >= 60) {
      steps += 1;
      if (!buffering && !paused && Math.abs(pos - room) <= 1.5) synced += 1;
    }
  }
  return { seeks, synced: synced / steps };
}

test('internet que acompanha o arquivo: entra no meio e fica com a sala', () => {
  for (const ratio of [1.2, 2, 5]) {
    const result = join(ratio);
    assert.ok(result.synced > 0.99, `${ratio}: ${JSON.stringify(result)}`);
    assert.ok(result.seeks <= 2, `${ratio}: ${JSON.stringify(result)}`);
  }
});

test('fonte que demora 30 s para responder: a folga passa dos 20 s e a entrada alinha', () => {
  const result = join(3, { setup: 30 });
  assert.ok(result.synced > 0.9, JSON.stringify(result));
  assert.ok(result.seeks <= 2, JSON.stringify(result));
});

test('internet mais lenta que o arquivo: junta video e salta poucas vezes', () => {
  for (const ratio of [0.3, 0.6, 0.85]) {
    const result = join(ratio);
    console.log(`internet a ${ratio} do arquivo: ${result.seeks} saltos em 10 min, ${Math.round(result.synced * 100)}% com a sala`);
    assert.ok(result.seeks <= 9, `${ratio}: ${JSON.stringify(result)}`);
    assert.ok(result.synced > ratio * 0.6, `${ratio}: ${JSON.stringify(result)}`);
  }
});

test('folga: tempo de carregar, e mais so depois de saltos repetidos com download lento', () => {
  assert.equal(nativeLeadSeconds(30, null, false), 30);
  assert.equal(nativeLeadSeconds(5, 0.5, false), 5);
  assert.equal(nativeLeadSeconds(5, 1.4, true), 5);
  assert.equal(nativeLeadSeconds(5, 0.5, true), 65);
  assert.equal(nativeLeadSeconds(5, 0.1, true), NATIVE_LEAD_MAX_S);
});

test('buffer cheio nao parece download lento', () => {
  const meter = new NativeFillMeter();
  for (let at = 0; at < 20; at += 1) meter.add(at * 500, at / 2, at * 5);
  const before = meter.rate;
  for (let at = 0; at < 60; at += 1) meter.add(10_000 + at * 500, 10, 95);
  assert.ok((before ?? 0) > 5);
  assert.ok((meter.rate ?? 0) > 5);
});

const parked: NativeSyncInput = {
  playing: true, ended: false, timePos: 180, duration: 7_200, buffering: false, paused: true, expected: 100, now: 10_000,
  lastSeekAt: 0, lastSeekTarget: 180, lastSeekLead: 90, seekLatencyS: 3, currentSpeed: 1, baseRate: 1,
};

test('espera longa a frente da sala, mas a volta do host nao deixa ninguem preso', () => {
  assert.deepEqual(planNativeMpvSync(parked), { pause: null, seek: null, speed: null });
  // Host voltou 40 s com a espera quase no fim: vai atrás dele em vez de aguardar parado.
  assert.equal(planNativeMpvSync({ ...parked, now: 80_000, expected: 130 }).seek, 133);
});
