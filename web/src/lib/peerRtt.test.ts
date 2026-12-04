import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectedPairRttMs } from './peerRtt.ts';

function report(stats: Record<string, unknown>[]) {
  return { forEach: (cb: (s: Record<string, unknown>) => void) => stats.forEach(cb) };
}

test('lê o RTT do par escolhido pelo transport, em ms', () => {
  const ms = selectedPairRttMs(report([
    { type: 'transport', selectedCandidatePairId: 'p2' },
    { type: 'candidate-pair', id: 'p1', currentRoundTripTime: 0.5 },
    { type: 'candidate-pair', id: 'p2', currentRoundTripTime: 0.0426 },
    { type: 'remote-candidate', id: 'r1', address: '203.0.113.7' },
  ]));
  assert.equal(ms, 43);
});

test('sem par escolhido ou sem RTT devolve null', () => {
  assert.equal(selectedPairRttMs(report([])), null);
  assert.equal(selectedPairRttMs(report([{ type: 'candidate-pair', id: 'a', state: 'waiting' }])), null);
});

test('o resultado é só um número: nenhum endereço escapa', () => {
  const out = selectedPairRttMs(report([
    { type: 'candidate-pair', id: 'a', selected: true, currentRoundTripTime: 0.02, address: '198.51.100.9', relatedAddress: '10.0.0.2' },
  ]));
  assert.equal(typeof out, 'number');
  assert.ok(!JSON.stringify(out).includes('.'));
});
