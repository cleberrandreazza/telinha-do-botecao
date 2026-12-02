import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RECEIVER_PATH_STALL_MS, receiverPathStalled } from './receiverIceStall.ts';

test('aviso de bloqueio P2P após 15 s com faixa muda ou ICE preso', () => {
  assert.equal(RECEIVER_PATH_STALL_MS, 15000);
  assert.equal(receiverPathStalled({
    trackMuted: true,
    iceConnectionState: 'connected',
    hasPicture: false,
    elapsedMs: 15000,
  }), false);
  assert.equal(receiverPathStalled({
    trackMuted: true,
    iceConnectionState: 'checking',
    hasPicture: false,
    elapsedMs: 15000,
  }), true);
  assert.equal(receiverPathStalled({
    trackMuted: false,
    iceConnectionState: 'checking',
    hasPicture: false,
    elapsedMs: 15000,
  }), true);
  assert.equal(receiverPathStalled({
    trackMuted: false,
    iceConnectionState: 'connected',
    hasPicture: true,
    elapsedMs: 15000,
  }), false);
});