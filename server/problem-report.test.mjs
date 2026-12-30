import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addIssueToProject,
  createGithubIssue,
  createProblemReportHandler,
  formatProblemIssueBody,
  sanitizeProblemReport,
} from './problem-report.mjs';

const ENV = { GITHUB_REPORT_TOKEN: 'token-falso', PUBLIC_WEB_URL: 'https://site.exemplo.com', GITHUB_REPORT_REPO: 'exemplo/repo' };
const ORIGIN = 'https://site.exemplo.com';

function fakeRes() {
  return {
    statusCode: null,
    headers: {},
    body: '',
    writeHead(status, headers = {}) { this.statusCode = status; Object.assign(this.headers, headers); },
    end(chunk = '') { this.body += chunk; },
  };
}

function fakeReq({ method = 'POST', origin = ORIGIN, ip = '203.0.113.7', body = '{}' } = {}) {
  const headers = { 'x-forwarded-for': ip, 'content-type': 'application/json' };
  if (origin !== undefined) headers.origin = origin;
  const listeners = {};
  const req = {
    method,
    headers,
    socket: { remoteAddress: '10.0.0.1' },
    destroy() {},
    on(event, fn) { (listeners[event] ||= []).push(fn); return req; },
  };
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  setTimeout(() => {
    for (const fn of listeners.data || []) fn(Buffer.from(text));
    for (const fn of listeners.end || []) fn();
  }, 0);
  return req;
}

async function call(handler, opts) {
  const req = fakeReq(opts);
  const res = fakeRes();
  await handler(req, res);
  return res;
}

function githubOk() {
  return { ok: true, json: async () => ({ number: 61, html_url: 'https://github.com/exemplo/repo/issues/61', node_id: 'I_kgDOteste' }) };
}

/** Responde REST de issue e GraphQL do projeto, guardando as chamadas. */
function githubProjectFetch({ graphqlOk = true } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const target = String(url);
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ url: target, body });
    if (target === 'https://api.github.com/graphql') {
      if (!graphqlOk) return { ok: false, status: 403, json: async () => ({ message: 'Resource not accessible' }) };
      if (body?.query?.includes('addProjectV2ItemById')) {
        return { ok: true, json: async () => ({ data: { addProjectV2ItemById: { item: { id: 'PVTI_item1' } } } }) };
      }
      return { ok: true, json: async () => ({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: 'PVTI_item1' } } } }) };
    }
    return githubOk();
  };
  return { fetchImpl, calls };
}

test('auto sem titulo usa o fallback com plataforma e versao', () => {
  const report = sanitizeProblemReport({ kind: 'auto', context: { platform: 'desktop', appVersion: '0.1.47' } });
  assert.equal(report.kind, 'auto');
  assert.equal(report.title, 'Relato de problema — desktop 0.1.47');
  assert.equal(sanitizeProblemReport({ kind: 'auto' }).title, 'Relato de problema');
});

test('manual sem titulo devolve erro', () => {
  const report = sanitizeProblemReport({ kind: 'manual', title: '   ', description: 'algo' });
  assert.equal(report.error, 'Informe um título.');
});

test('trunca titulo em 120 e descricao em 4000 e colapsa espacos', () => {
  const report = sanitizeProblemReport({ kind: 'manual', title: `  ${'a'.repeat(200)}  `, description: 'b'.repeat(5000) });
  assert.equal(report.title.length, 120);
  assert.equal(report.description.length, 4000);
  const spaced = sanitizeProblemReport({ kind: 'manual', title: '  meu    problema\n grave  ' });
  assert.equal(spaced.title, 'meu problema grave');
});

test('remove chaves sensiveis e redige IP em qualquer nivel', () => {
  const report = sanitizeProblemReport({
    kind: 'auto',
    context: {
      platform: 'web',
      Ip: '203.0.113.9',
      nested: {
        address: 'Rua X',
        peerId: 'abc',
        nickname: 'Fulano',
        token: 'segredo',
        sdp: 'v=0',
        keep: 'acesso 203.0.113.9 e 2001:0db8:0000::1 aqui',
        list: [{ password: 'p', ok: 1 }, { candidate: 'c', auth: 'x', Authorization: 'y', credential: 'z', ipAddress: '1.2.3.4' }],
      },
    },
  });
  const json = JSON.stringify(report.context);
  for (const bad of ['203.0.113.9', '2001:0db8', 'Fulano', 'segredo', 'peerId', 'nickname', 'password', 'candidate', 'Authorization', 'credential', 'ipAddress', 'Rua X']) {
    assert.equal(json.includes(bad), false, bad);
  }
  assert.ok(report.context.nested.keep.includes('[endereço]'));
  assert.deepEqual(report.context.nested.list[1], { auth: 'x' });
});

test('contexto gigante vira objeto reduzido valido com truncated e preview', () => {
  const report = sanitizeProblemReport({ kind: 'auto', context: { blob: 'x'.repeat(60_000) } });
  assert.ok(JSON.stringify(report.context).length <= 50_000);
  assert.equal(report.context.truncated, true);
  assert.equal(typeof report.context.preview, 'string');
});

test('formatProblemIssueBody com contexto perto do limite e muitos IPv4 gera bloco json parseavel', () => {
  const context = { ip: '203.0.113.7', ip2: '198.51.100.9', pad: 'x'.repeat(50_000) };
  const body = formatProblemIssueBody({ kind: 'auto', context });
  const match = body.match(/~~~json\n([\s\S]*?)\n~~~/);
  assert.ok(match, 'bloco ~~~json presente');
  assert.ok(match[1].length <= 50_000);
  const parsed = JSON.parse(match[1]);
  assert.equal(parsed.truncated, true);
  assert.equal(typeof parsed.preview, 'string');
  assert.equal(match[1].includes('203.0.113.7'), false);
  assert.equal(match[1].includes('198.51.100.9'), false);
});

test('formatProblemIssueBody monta o markdown com metadados e bloco json', () => {
  const body = formatProblemIssueBody({ kind: 'manual', description: 'Tela preta', context: { a: 1 } }, Date.UTC(2026, 0, 2, 3, 4, 5));
  assert.ok(body.startsWith('Tela preta\n\n---\n'));
  assert.ok(body.includes('Tipo: relato manual'));
  assert.ok(body.includes('Data: 2026-01-02T03:04:05.000Z'));
  assert.ok(body.includes('<details><summary>Contexto coletado</summary>'));
  assert.ok(body.includes('~~~json'));
  assert.ok(body.includes('"a": 1'));
  const empty = formatProblemIssueBody({ kind: 'auto', context: {} });
  assert.ok(empty.startsWith('_Sem descrição._'));
  assert.ok(empty.includes('Tipo: relato automático'));
});

test('createGithubIssue envia URL, cabecalhos e corpo corretos', async () => {
  let seen = null;
  const fetchImpl = async (url, init) => { seen = { url, init }; return githubOk(); };
  const issue = await createGithubIssue(
    { kind: 'manual', title: 'Bug', description: 'Detalhe', context: { x: 1 } },
    { token: 'tok', repo: 'exemplo/repo', fetchImpl, now: () => 0 },
  );
  assert.deepEqual(issue, { number: 61, url: 'https://github.com/exemplo/repo/issues/61', nodeId: 'I_kgDOteste' });
  assert.equal(seen.url, 'https://api.github.com/repos/exemplo/repo/issues');
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.headers.Authorization, 'Bearer tok');
  assert.equal(seen.init.headers.Accept, 'application/vnd.github+json');
  assert.equal(seen.init.headers['X-GitHub-Api-Version'], '2022-11-28');
  const payload = JSON.parse(seen.init.body);
  assert.equal(payload.title, 'Bug');
  assert.ok(payload.body.includes('Detalhe'));
});

test('createGithubIssue falha quando o GitHub responde erro', async () => {
  const fetchImpl = async () => ({ ok: false, status: 401, json: async () => ({ message: 'bad credentials' }) });
  await assert.rejects(() => createGithubIssue({ kind: 'auto', title: 'x', context: {} }, { token: 'tok', fetchImpl }));
});

test('addIssueToProject adiciona a issue e define Bugs ou Ideias', async () => {
  const auto = githubProjectFetch();
  assert.deepEqual(await addIssueToProject('I_1', 'auto', { token: 'tok', fetchImpl: auto.fetchImpl }), { itemId: 'PVTI_item1' });
  assert.equal(auto.calls.length, 2);
  assert.equal(auto.calls[0].url, 'https://api.github.com/graphql');
  assert.deepEqual(auto.calls[0].body.variables, { projectId: 'PVT_kwHOAZUP884BxXqI', contentId: 'I_1' });
  assert.equal(auto.calls[1].body.variables.itemId, 'PVTI_item1');
  assert.equal(auto.calls[1].body.variables.fieldId, 'PVTSSF_lAHOAZUP884BxXqIzhvP_2c');
  assert.equal(auto.calls[1].body.variables.optionId, '2c1ccf9a');

  const manual = githubProjectFetch();
  await addIssueToProject('I_2', 'manual', { token: 'tok', fetchImpl: manual.fetchImpl });
  assert.equal(manual.calls[1].body.variables.optionId, 'f75ad846');
});

test('addIssueToProject lança erro quando o GraphQL recusa', async () => {
  const failing = githubProjectFetch({ graphqlOk: false });
  await assert.rejects(() => addIssueToProject('I_1', 'auto', { token: 'tok', fetchImpl: failing.fetchImpl }));
  const errors = async () => ({ ok: true, json: async () => ({ errors: [{ message: 'nope' }] }) });
  await assert.rejects(() => addIssueToProject('I_1', 'auto', { token: 'tok', fetchImpl: errors }));
});

test('handler: OPTIONS responde 204 com CORS e sem cache', async () => {
  const handler = createProblemReportHandler({ env: ENV });
  const res = await call(handler, { method: 'OPTIONS' });
  assert.equal(res.statusCode, 204);
  assert.equal(res.headers['Access-Control-Allow-Origin'], ORIGIN);
  assert.equal(res.headers['Access-Control-Allow-Methods'], 'POST, OPTIONS');
  assert.equal(res.headers['Access-Control-Allow-Headers'], 'Content-Type');
  assert.equal(res.headers['Cache-Control'], 'no-store');
});

test('handler: origem invalida 403 e metodo errado 405', async () => {
  const handler = createProblemReportHandler({ env: ENV });
  assert.equal((await call(handler, { origin: 'https://outro.exemplo.com' })).statusCode, 403);
  assert.equal((await call(handler, { origin: null })).statusCode, 403);
  const wrong = await call(handler, { method: 'GET' });
  assert.equal(wrong.statusCode, 405);
  assert.equal(wrong.headers.Allow, 'POST, OPTIONS');
});

test('handler: sem token 503', async () => {
  const handler = createProblemReportHandler({ env: { PUBLIC_WEB_URL: 'https://site.exemplo.com' } });
  const res = await call(handler);
  assert.equal(res.statusCode, 503);
  assert.equal(JSON.parse(res.body).error, 'O envio de relatos não está configurado no servidor.');
});

test('handler: corpo invalido 400, manual sem titulo 400 e grande 413', async () => {
  const handler = createProblemReportHandler({ env: ENV, fetchImpl: async () => githubOk() });
  assert.equal((await call(handler, { body: '{quebrado' })).statusCode, 400);
  const noTitle = await call(handler, { body: { kind: 'manual', description: 'x' } });
  assert.equal(noTitle.statusCode, 400);
  assert.equal(JSON.parse(noTitle.body).error, 'Informe um título.');
  const huge = await call(handler, { body: JSON.stringify({ description: 'x'.repeat(140_000) }) });
  assert.equal(huge.statusCode, 413);
});

test('handler: fluxo 201 com fetch falso', async () => {
  const github = githubProjectFetch();
  const handler = createProblemReportHandler({ env: ENV, fetchImpl: github.fetchImpl });
  const res = await call(handler, { body: { kind: 'auto', description: 'travou', context: { platform: 'web', token: 'nao-enviar' } } });
  assert.equal(res.statusCode, 201);
  assert.equal(res.headers['Access-Control-Allow-Origin'], ORIGIN);
  assert.deepEqual(JSON.parse(res.body), {
    issue: { number: 61, url: 'https://github.com/exemplo/repo/issues/61' },
    projectAdded: true,
  });
  assert.equal(github.calls.length, 3);
  assert.equal(github.calls[0].url, 'https://api.github.com/repos/exemplo/repo/issues');
  assert.equal(github.calls[0].body.title, 'Relato de problema — web');
  assert.equal(JSON.stringify(github.calls[0].body).includes('nao-enviar'), false);
  assert.deepEqual(github.calls[1].body.variables, { projectId: 'PVT_kwHOAZUP884BxXqI', contentId: 'I_kgDOteste' });
  assert.equal(github.calls[2].body.variables.optionId, '2c1ccf9a');
});

test('handler: falha ao entrar no projeto ainda devolve a issue criada', async () => {
  const github = githubProjectFetch({ graphqlOk: false });
  const handler = createProblemReportHandler({ env: ENV, fetchImpl: github.fetchImpl });
  const res = await call(handler, { body: { kind: 'manual', title: 'Sugestão', description: 'algo' } });
  assert.equal(res.statusCode, 201);
  assert.deepEqual(JSON.parse(res.body), {
    issue: { number: 61, url: 'https://github.com/exemplo/repo/issues/61' },
    projectAdded: false,
  });
});

test('handler: falha do GitHub vira 502 sem vazar token', async () => {
  const fetchImpl = async () => ({ ok: false, status: 500, json: async () => ({ message: 'segredo-token' }) });
  const handler = createProblemReportHandler({ env: ENV, fetchImpl });
  const res = await call(handler, { body: { kind: 'auto' } });
  assert.equal(res.statusCode, 502);
  assert.equal(JSON.parse(res.body).error, 'Não foi possível criar a issue no GitHub.');
  assert.equal(res.body.includes('token-falso'), false);
});

test('handler: 429 apos 5 pedidos por IP e outro IP segue', async () => {
  const handler = createProblemReportHandler({ env: ENV, fetchImpl: async () => githubOk() });
  for (let i = 0; i < 5; i += 1) assert.equal((await call(handler, { body: { kind: 'auto' } })).statusCode, 201);
  const blocked = await call(handler, { body: { kind: 'auto' } });
  assert.equal(blocked.statusCode, 429);
  assert.ok(Number(blocked.headers['Retry-After']) > 0);
  assert.equal((await call(handler, { ip: '198.51.100.1', body: { kind: 'auto' } })).statusCode, 201);
});
