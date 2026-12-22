import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatFileStep, formatFileSize } from './chatFileView.ts';

const here = { own: false, senderPresent: true };

test('o cartao do arquivo diz em que etapa o download esta', () => {
  assert.equal(chatFileStep({}, here), 'idle');
  assert.equal(chatFileStep({ downloadActive: true }, here), 'connecting');
  assert.equal(chatFileStep({ downloadActive: true, downloadProgress: 0 }, here), 'downloading');
  assert.equal(chatFileStep({ downloadDone: true, downloadProgress: 100 }, here), 'done');
  assert.equal(chatFileStep({ downloadError: 'caiu' }, here), 'failed');
});

test('quem enviou saiu: indisponivel, mas o que ja baixou continua baixado', () => {
  const gone = { own: false, senderPresent: false };
  assert.equal(chatFileStep({}, gone), 'gone');
  assert.equal(chatFileStep({ downloadError: 'caiu' }, gone), 'gone');
  assert.equal(chatFileStep({ downloadDone: true }, gone), 'done');
});

test('arquivo proprio nao oferece download', () => {
  assert.equal(chatFileStep({}, { own: true, senderPresent: true }), 'own');
});

test('tamanho em portugues, sem zerar arquivo minusculo', () => {
  assert.equal(formatFileSize(2), '2 B');
  assert.equal(formatFileSize(86221), '84,2 KB');
  assert.equal(formatFileSize(50541363), '48,2 MB');
  assert.equal(formatFileSize(Number.NaN), '0 B');
});
