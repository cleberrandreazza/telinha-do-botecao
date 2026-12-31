import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autoReportTitle, buildReportContext, submitProblemReport } from './problemReport.ts';

test('autoReportTitle usa a primeira linha nao vazia da descricao', () => {
  assert.equal(autoReportTitle('\n  tela travou no inicio  \nmais detalhes', { platform: 'web' }), 'Relato: tela travou no inicio');
});

test('autoReportTitle limita a linha e o titulo', () => {
  const title = autoReportTitle('x'.repeat(300), { platform: 'web' });
  assert.ok(title.length <= 120);
  assert.ok(title.startsWith('Relato: '));
  const longLine = autoReportTitle('a'.repeat(100), {});
  assert.ok(longLine.length <= 120);
  assert.ok(longLine.includes('…'));
});

test('autoReportTitle cai no fallback com plataforma e versao', () => {
  assert.equal(autoReportTitle('   ', { platform: 'desktop', appVersion: '0.1.47' }), 'Relato de problema — desktop 0.1.47');
  assert.equal(autoReportTitle('', { platform: 'web', appVersion: null }), 'Relato de problema — web');
  assert.equal(autoReportTitle('', {}), 'Relato de problema');
});

test('buildReportContext usa readers injetados e sanitiza diagnosticos arquivados', async () => {
  const records = Array.from({ length: 12 }, (_, index) => ({
    id: `r${index}`,
    report: { index, ip: '203.0.113.9', token: 'segredo', nested: { peerId: 'p', address: '10.0.0.5', note: 'host 198.51.100.3' } },
  }));
  const context = await buildReportContext({
    platform: () => 'desktop',
    appVersion: () => '0.1.47',
    browser: () => ({ name: 'Chrome', version: '1' }),
    recording: () => true,
    archived: async () => records,
    now: () => new Date('2026-01-02T03:04:05.000Z'),
  });
  assert.equal(context.platform, 'desktop');
  assert.equal(context.appVersion, '0.1.47');
  assert.deepEqual(context.browser, { name: 'Chrome', version: '1' });
  assert.equal(context.collectedAt, '2026-01-02T03:04:05.000Z');
  assert.equal(context.diagnosticsRecording, true);
  assert.equal(context.archivedDiagnostics.length, 10);
  const json = JSON.stringify(context.archivedDiagnostics);
  assert.ok(json.includes('"index":2'));
  assert.ok(json.includes('"index":11'));
  assert.equal(json.includes('"index":0'), false);
  assert.equal(json.includes('203.0.113.9'), false);
  assert.equal(json.includes('198.51.100.3'), false);
  assert.equal(json.includes('segredo'), false);
  assert.equal(json.includes('"peerId"'), false);
  assert.equal(json.includes('10.0.0.5'), false);
});

test('buildReportContext tolera leitura arquivada que falha', async () => {
  const context = await buildReportContext({
    platform: () => 'web',
    appVersion: () => null,
    browser: () => ({}),
    recording: () => false,
    archived: async () => { throw new Error('sem IndexedDB'); },
    now: () => new Date(0),
  });
  assert.deepEqual(context.archivedDiagnostics, []);
  assert.equal(context.diagnosticsRecording, false);
});

test('buildReportContext mantem o contexto abaixo de 50 mil chars com relatorios gigantes', async () => {
  const bigHistory = Array.from({ length: 4000 }, (_, i) => ({ t: i, rtt: i * 3, fps: 60, jitter: i / 7, note: 'amostra de diagnostico' }));
  const records = Array.from({ length: 10 }, (_, index) => ({
    id: `big${index}`,
    recordedAt: index,
    report: {
      schemaVersion: 3,
      platform: 'desktop',
      appVersion: '0.1.47',
      browser: { name: 'Chrome', version: '1' },
      index,
      history: bigHistory,
      playback: bigHistory,
      timeline: bigHistory,
    },
  }));
  const context = await buildReportContext({
    platform: () => 'desktop',
    appVersion: () => '0.1.47',
    browser: () => ({ name: 'Chrome', version: '1' }),
    recording: () => true,
    archived: async () => records,
    now: () => new Date('2026-01-02T03:04:05.000Z'),
  });
  assert.ok(JSON.stringify(context).length <= 50_000);
  assert.ok(context.archivedDiagnostics.length >= 1);
  const first = context.archivedDiagnostics[0] as Record<string, unknown>;
  assert.equal(first.index, 9, 'o mais recente continua representado');
  assert.equal(first.platform, 'desktop');
  assert.equal(first.appVersion, '0.1.47');
  assert.deepEqual(first.browser, { name: 'Chrome', version: '1' });
  assert.equal(first.truncated, true);
  assert.ok(Array.isArray(first.history) && (first.history as unknown[]).length > 0, 'history mantem o final util');
  const firstHistory = first.history as Array<Record<string, unknown>>;
  assert.equal(firstHistory[firstHistory.length - 1].t, 3999);
  assert.equal(context.platform, 'desktop');
  assert.equal(context.appVersion, '0.1.47');
});

test('buildReportContext mantem o diagnostico mais recente com resumo no formato do card 73', async () => {
  const audio = () => ({ samples: 'a'.repeat(2000), level: 0.5, peak: 0.9, note: 'objeto de audio grande' });
  const makeSample = (i: number) => ({ t: i, rtt: i * 2, fps: 60, audio: audio() });
  const recent = Array.from({ length: 15 }, (_, i) => makeSample(i));
  const older = Array.from({ length: 6 }, (_, i) => makeSample(i));
  const records = [
    { id: 'old', recordedAt: 1, report: { schemaVersion: 3, platform: 'desktop', appVersion: '0.1.46', browser: { name: 'Chrome', version: '1' }, index: 1, history: older } },
    { id: 'new', recordedAt: 2, report: { schemaVersion: 3, platform: 'desktop', appVersion: '0.1.47', browser: { name: 'Chrome', version: '1' }, index: 99, ip: '203.0.113.9', history: recent } },
  ];
  const context = await buildReportContext({
    platform: () => 'desktop',
    appVersion: () => '0.1.47',
    browser: () => ({ name: 'Chrome', version: '1' }),
    recording: () => true,
    archived: async () => records,
    now: () => new Date('2026-01-02T03:04:05.000Z'),
  });
  assert.ok(JSON.stringify(context).length <= 50_000);
  const first = context.archivedDiagnostics[0] as Record<string, unknown>;
  assert.equal(first.index, 99, 'o relato mais recente tem prioridade');
  assert.equal(first.platform, 'desktop');
  assert.equal(first.appVersion, '0.1.47');
  assert.ok(Array.isArray(first.history) && (first.history as unknown[]).length > 0);
  const firstHistory = first.history as Array<Record<string, unknown>>;
  assert.equal(firstHistory[firstHistory.length - 1].t, 14, 'history termina na ultima amostra');
  assert.equal(JSON.stringify(context).includes('203.0.113.9'), false);
});

test('submitProblemReport envia para a origem certa e devolve a issue', async () => {
  const seen: { url?: string; init?: RequestInit } = {};
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    seen.url = String(url);
    seen.init = init;
    return new Response(JSON.stringify({ issue: { number: 61, url: 'https://github.com/exemplo/repo/issues/61' }, projectAdded: true }), { status: 201 });
  }) as typeof fetch;
  const issue = await submitProblemReport(
    { kind: 'manual', title: 'Bug', description: 'Detalhe', context: { platform: 'web' } },
    { fetchImpl, origin: 'https://servidor.exemplo.com/' },
  );
  assert.deepEqual(issue, { number: 61, url: 'https://github.com/exemplo/repo/issues/61', projectAdded: true });
  assert.equal(seen.url, 'https://servidor.exemplo.com/api/problem-report');
  assert.equal(seen.init?.method, 'POST');
  assert.deepEqual(seen.init?.headers, { 'Content-Type': 'application/json' });
  assert.deepEqual(JSON.parse(String(seen.init?.body)), {
    kind: 'manual',
    title: 'Bug',
    description: 'Detalhe',
    context: { platform: 'web' },
  });
});

async function rejectsWith(task: Promise<unknown>, pattern: RegExp): Promise<void> {
  let failure: unknown = null;
  try {
    await task;
  } catch (error) {
    failure = error;
  }
  if (!(failure instanceof Error)) throw new Error('o pedido deveria ter falhado');
  const message = failure.message;
  assert.ok(pattern.test(message), `esperava ${pattern}, veio: ${message}`);
}

test('submitProblemReport usa a mensagem de erro do servidor', async () => {
  const fetchImpl = (async () => new Response(JSON.stringify({ error: 'Informe um título.' }), { status: 400 })) as typeof fetch;
  await rejectsWith(
    submitProblemReport({ kind: 'manual' }, { fetchImpl, origin: 'https://servidor.exemplo.com' }),
    /Informe um título\./,
  );
});

test('submitProblemReport usa fallback quando o servidor nao manda erro legivel', async () => {
  const fetchImpl = (async () => new Response('erro', { status: 500 })) as typeof fetch;
  await rejectsWith(
    submitProblemReport({ kind: 'auto' }, { fetchImpl, origin: 'https://servidor.exemplo.com' }),
    /Não foi possível criar a issue\./,
  );
});

test('submitProblemReport rejeita resposta sem issue valida', async () => {
  const fetchImpl = (async () => new Response(JSON.stringify({ issue: { number: 1 } }), { status: 201 })) as typeof fetch;
  await rejectsWith(
    submitProblemReport({ kind: 'auto' }, { fetchImpl, origin: 'https://servidor.exemplo.com' }),
    /Resposta inválida/,
  );
});
