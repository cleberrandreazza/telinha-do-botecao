import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { diagnosticsExportWarning } from './exportWarning.ts';

test('contagem ausente nao avisa', () => {
  equal(diagnosticsExportWarning({ recording: false, saved: null }), null);
  equal(diagnosticsExportWarning({ recording: true, saved: null }), null);
});

test('com registro guardado nao avisa', () => {
  equal(diagnosticsExportWarning({ recording: false, saved: 3 }), null);
  equal(diagnosticsExportWarning({ recording: true, saved: 3 }), null);
});

test('coleta ligada com zero registros nao avisa', () => {
  equal(diagnosticsExportWarning({ recording: true, saved: 0 }), null);
});

test('coleta desligada com zero registros avisa que o ZIP sairia vazio', () => {
  equal(
    diagnosticsExportWarning({ recording: false, saved: 0 }),
    'A coleta está desligada e não há registros guardados: o ZIP sairia vazio. Ligue a coleta, repita a live e exporte de novo.',
  );
});
