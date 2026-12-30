// Relatos de problema: o navegador/app envia o diagnóstico e o servidor cria a
// issue no GitHub com um token que nunca sai do ambiente do servidor.
import { createTurnRateLimiter, turnAllowedOrigins, turnClientIp } from './turn-credentials.mjs';

const RATE_LIMIT = 5;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_BODY_BYTES = 128 * 1024;
const MAX_TITLE = 120;
const MAX_DESCRIPTION = 4000;
const MAX_CONTEXT_JSON = 50_000;
const DEFAULT_REPO = 'cleberrandreazza/telinha-do-botecao';
/** Quadro "Telinha do Botecão" (Projects #1): itens criados pelo relato entram já classificados. */
const DEFAULT_PROJECT = {
  id: 'PVT_kwHOAZUP884BxXqI',
  statusFieldId: 'PVTSSF_lAHOAZUP884BxXqIzhvP_2c',
  bugOptionId: '2c1ccf9a',
  ideaOptionId: 'f75ad846',
};
const ADD_PROJECT_ITEM = `mutation($projectId: ID!, $contentId: ID!) {
  addProjectV2ItemById(input: { projectId: $projectId, contentId: $contentId }) {
    item { id }
  }
}`;
const SET_PROJECT_STATUS = `mutation($projectId: ID!, $itemId: ID!, $fieldId: ID!, $optionId: String!) {
  updateProjectV2ItemFieldValue(input: {
    projectId: $projectId,
    itemId: $itemId,
    fieldId: $fieldId,
    value: { singleSelectOptionId: $optionId }
  }) {
    projectV2Item { id }
  }
}`;
const SENSITIVE_KEY = /^(ip|address|ipaddress|candidate|password|token|authorization|credential|nickname|peerid|sdp)$/i;
const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const IPV6 = /(?:[0-9a-f]{1,4}:){3,}[0-9a-f]{0,4}|::(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{1,4}/gi;
const REDACTED_ADDRESS = '[endereço]';

function collapse(value) {
  return String(value).replace(/\s+/g, ' ').trim();
}

function redactText(value) {
  return value.replace(IPV4, REDACTED_ADDRESS).replace(IPV6, REDACTED_ADDRESS);
}

/** Remove chaves sensíveis e endereços IP, recursivamente. */
function sanitizeValue(value) {
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, inner] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(key)) continue;
      out[key] = sanitizeValue(inner);
    }
    return out;
  }
  if (typeof value === 'string') return redactText(value);
  return value;
}

/** Objeto reduzido válido que caiba em MAX_CONTEXT_JSON depois de serializar. */
function truncatedContext(json) {
  const out = { truncated: true, preview: json };
  while (JSON.stringify(out).length > MAX_CONTEXT_JSON && out.preview.length > 0) {
    out.preview = out.preview.slice(0, Math.floor(out.preview.length / 2));
  }
  return out;
}

function sanitizeContext(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const clean = sanitizeValue(raw);
  const json = JSON.stringify(clean);
  if (json.length <= MAX_CONTEXT_JSON) return clean;
  return truncatedContext(json);
}

/** JSON válido e <= MAX_CONTEXT_JSON para o bloco da issue, sem fatiar serialização. */
function contextJsonForBody(context) {
  let json = JSON.stringify(context, null, 2);
  if (json.length > MAX_CONTEXT_JSON) json = JSON.stringify(context);
  if (json.length > MAX_CONTEXT_JSON) json = JSON.stringify(truncatedContext(json));
  const escaped = json.replace(/~~~/g, '~ ~ ~');
  if (escaped.length <= MAX_CONTEXT_JSON) return escaped;
  let reduced = truncatedContext(json);
  while (JSON.stringify(reduced).replace(/~~~/g, '~ ~ ~').length > MAX_CONTEXT_JSON && reduced.preview.length > 0) {
    reduced = { truncated: true, preview: reduced.preview.slice(0, Math.floor(reduced.preview.length / 2)) };
  }
  return JSON.stringify(reduced).replace(/~~~/g, '~ ~ ~');
}

/**
 * Normaliza e limpa o relato. Devolve `{ error }` quando o manual vem sem título
 * ou `{ kind, title, description, context }`.
 */
export function sanitizeProblemReport(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const kind = source.kind === 'manual' ? 'manual' : 'auto';
  const context = sanitizeContext(source.context);
  const description = typeof source.description === 'string' ? source.description.trim().slice(0, MAX_DESCRIPTION) : '';
  let title = typeof source.title === 'string' ? collapse(source.title).slice(0, MAX_TITLE) : '';
  if (!title) {
    if (kind === 'manual') return { error: 'Informe um título.' };
    const platform = typeof context.platform === 'string' ? collapse(context.platform).slice(0, 24) : '';
    const version = typeof context.appVersion === 'string' ? collapse(context.appVersion).slice(0, 32) : '';
    title = platform
      ? collapse(`Relato de problema — ${platform}${version ? ` ${version}` : ''}`).slice(0, MAX_TITLE)
      : 'Relato de problema';
  }
  return { kind, title, description, context };
}

/** Corpo markdown da issue, com o contexto sanitizado em bloco de código. */
export function formatProblemIssueBody(report, now = Date.now()) {
  const context = sanitizeContext(report?.context);
  const json = contextJsonForBody(context);
  const description = typeof report?.description === 'string' && report.description.trim()
    ? report.description.trim()
    : '_Sem descrição._';
  const tipo = report?.kind === 'manual' ? 'relato manual' : 'relato automático';
  const data = new Date(now).toISOString();
  return [
    description,
    '',
    '---',
    '',
    `Tipo: ${tipo}`,
    `Data: ${data}`,
    '',
    '<details><summary>Contexto coletado</summary>',
    '',
    '~~~json',
    json,
    '~~~',
    '</details>',
    '',
  ].join('\n');
}

/** Cria a issue no GitHub. Lança erro em qualquer falha, sem expor token ou corpo. */
export async function createGithubIssue(report, { token, repo = DEFAULT_REPO, fetchImpl = fetch, now = Date.now } = {}) {
  const response = await fetchImpl(`https://api.github.com/repos/${repo}/issues`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ title: report.title, body: formatProblemIssueBody(report, typeof now === 'function' ? now() : now) }),
  });
  if (!response?.ok) throw new Error('Falha ao criar issue no GitHub.');
  const data = await response.json().catch(() => null);
  const number = Number(data?.number);
  const url = typeof data?.html_url === 'string' ? data.html_url : '';
  const nodeId = typeof data?.node_id === 'string' ? data.node_id : '';
  if (!Number.isFinite(number) || !url || !nodeId) throw new Error('Resposta inválida do GitHub.');
  return { number, url, nodeId };
}

async function githubGraphql(query, variables, { token, fetchImpl }) {
  const response = await fetchImpl('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!response?.ok) throw new Error('Falha ao falar com o GitHub.');
  const payload = await response.json().catch(() => null);
  if (Array.isArray(payload?.errors) && payload.errors.length > 0) throw new Error('O GitHub recusou a alteração no projeto.');
  return payload?.data ?? null;
}

/** Adiciona a issue ao quadro do projeto e define a coluna (Bugs ou Ideias). */
export async function addIssueToProject(issueNodeId, kind, { token, fetchImpl = fetch, project = DEFAULT_PROJECT } = {}) {
  const added = await githubGraphql(ADD_PROJECT_ITEM, { projectId: project.id, contentId: issueNodeId }, { token, fetchImpl });
  const itemId = added?.addProjectV2ItemById?.item?.id;
  if (typeof itemId !== 'string' || !itemId) throw new Error('Item do projeto inválido.');
  const optionId = kind === 'manual' ? project.ideaOptionId : project.bugOptionId;
  await githubGraphql(SET_PROJECT_STATUS, {
    projectId: project.id,
    itemId,
    fieldId: project.statusFieldId,
    optionId,
  }, { token, fetchImpl });
  return { itemId };
}

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];
    const fail = (code) => {
      if (settled) return;
      settled = true;
      reject(Object.assign(new Error('corpo inválido'), { code }));
    };
    const declared = Number(req.headers?.['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      fail('too_large');
      return;
    }
    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      size += buf.length;
      if (size > maxBytes) {
        fail('too_large');
        req.destroy?.();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', () => fail('error'));
  });
}

/** Handler de POST /api/problem-report. `env`, `fetchImpl` e `now` entram para teste. */
export function createProblemReportHandler({ env = process.env, fetchImpl = fetch, now = Date.now } = {}) {
  const limiter = createTurnRateLimiter({ now, limit: RATE_LIMIT, windowMs: RATE_WINDOW_MS });
  return async function handleProblemReport(req, res) {
    const origin = String(req.headers?.origin || '');
    const method = req.method;
    if (method !== 'POST' && method !== 'OPTIONS') {
      res.writeHead(405, { Allow: 'POST, OPTIONS', 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Método não permitido.' }));
      return;
    }
    const vary = { Vary: 'Origin' };
    if (!origin || !turnAllowedOrigins(env).has(origin)) {
      sendJson(res, 403, { error: 'Origem não autorizada.' }, vary);
      return;
    }
    const cors = { ...vary, 'Access-Control-Allow-Origin': origin };
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        ...cors,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
        'Cache-Control': 'no-store',
      });
      res.end();
      return;
    }
    const verdict = limiter.take(turnClientIp(req));
    if (!verdict.allowed) {
      sendJson(res, 429, { error: 'Muitos pedidos. Tente de novo em alguns minutos.' }, { ...cors, 'Retry-After': String(verdict.retryAfterSec) });
      return;
    }
    const token = String(env.GITHUB_REPORT_TOKEN || '').trim();
    if (!token) {
      sendJson(res, 503, { error: 'O envio de relatos não está configurado no servidor.' }, cors);
      return;
    }
    let raw;
    try {
      raw = await readBody(req, MAX_BODY_BYTES);
    } catch (error) {
      if (error?.code === 'too_large') {
        sendJson(res, 413, { error: 'Relato muito grande.' }, cors);
        return;
      }
      sendJson(res, 400, { error: 'Não foi possível ler o relato.' }, cors);
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      sendJson(res, 400, { error: 'Corpo JSON inválido.' }, cors);
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      sendJson(res, 400, { error: 'Corpo JSON inválido.' }, cors);
      return;
    }
    const report = sanitizeProblemReport(parsed);
    if (report.error) {
      sendJson(res, 400, { error: report.error }, cors);
      return;
    }
    const repo = String(env.GITHUB_REPORT_REPO || '').trim() || DEFAULT_REPO;
    try {
      const issue = await createGithubIssue(report, { token, repo, fetchImpl, now });
      let projectAdded = false;
      try {
        await addIssueToProject(issue.nodeId, report.kind, { token, fetchImpl });
        projectAdded = true;
      } catch (error) {
        console.warn('[report] issue criada, mas não entrou no projeto:', error?.message || error);
      }
      sendJson(res, 201, { issue: { number: issue.number, url: issue.url }, projectAdded }, cors);
    } catch {
      sendJson(res, 502, { error: 'Não foi possível criar a issue no GitHub.' }, cors);
    }
  };
}
