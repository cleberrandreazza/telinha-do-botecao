import {
  currentBrowser,
  readArchivedDiagnosticReports,
  reportAppVersion,
  reportPlatform,
  sanitize,
} from './diagnostics/export.ts';
import { isDiagnosticsRecording } from './diagnostics/recording.ts';
import { getSignalingHttpOrigin } from './utils.ts';

const MAX_TITLE = 120;
const MAX_LINE = 80;
const ARCHIVED_LIMIT = 10;
const ARCHIVED_BUDGET = 45_000;
const MAX_CONTEXT_CHARS = 50_000;

export interface ReportContext {
  platform: string;
  appVersion: string | null;
  browser: unknown;
  collectedAt: string;
  diagnosticsRecording: boolean;
  archivedDiagnostics: unknown[];
}

export interface ReportContextDeps {
  platform?: () => string;
  appVersion?: () => string | null;
  browser?: () => unknown;
  recording?: () => boolean;
  archived?: () => Promise<unknown[]>;
  sanitize?: <T>(value: T) => T;
  now?: () => Date;
}

interface ArchivedLike { report?: unknown }

function archivedReport(record: unknown): unknown {
  if (record && typeof record === 'object' && 'report' in record) return (record as ArchivedLike).report;
  return record;
}

const HEAVY_REPORT_KEYS = [
  'history', 'playback', 'timeline', 'events', 'diagnoses', 'audio', 'capture',
  'encoder', 'nativePipeline', 'streamConfig', 'resolution', 'ice', 'limitations',
];

/** Compacta um relatório grande demais para o orçamento, sem perder a identificação. */
function compactArchivedReport(record: unknown, budget: number): unknown {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    const text = JSON.stringify(record) ?? 'null';
    return { truncated: true, preview: text.slice(0, Math.max(0, budget - 64)) };
  }
  const out: Record<string, unknown> = { ...(record as Record<string, unknown>), truncated: true };
  for (const key of HEAVY_REPORT_KEYS) {
    const value = out[key];
    if (Array.isArray(value)) {
      const tail = key === 'events' || key === 'timeline' ? 5 : 3;
      out[key] = value.slice(Math.max(0, value.length - tail));
    } else {
      delete out[key];
    }
  }
  const keep = new Set(['platform', 'appVersion', 'browser']);
  while (JSON.stringify(out).length > budget) {
    const droppable = Object.entries(out)
      .filter(([key, value]) => !keep.has(key) && !(key === 'history' && Array.isArray(value) && value.length <= 1))
      .sort((a, b) => (JSON.stringify(b[1]) ?? '').length - (JSON.stringify(a[1]) ?? '').length);
    if (!droppable.length) break;
    const [key, value] = droppable[0];
    if (Array.isArray(value) && value.length > 1) {
      out[key] = value.slice(Math.ceil(value.length / 2));
    } else {
      delete out[key];
    }
  }
  if (JSON.stringify(out).length > budget) {
    return { truncated: true, platform: out.platform ?? null, appVersion: out.appVersion ?? null, browser: out.browser ?? null };
  }
  return out;
}

/** Seleciona diagnósticos do mais recente para o mais antigo dentro do orçamento. */
function pickArchivedDiagnostics(recent: unknown[], clean: <T>(value: T) => T): unknown[] {
  const picked: unknown[] = [];
  let used = 2;
  for (const raw of [...recent].reverse()) {
    let candidate: unknown = clean(archivedReport(raw));
    let text = JSON.stringify(candidate) ?? '';
    const cost = text.length + (picked.length ? 1 : 0);
    if (used + cost <= ARCHIVED_BUDGET) {
      picked.push(candidate);
      used += cost;
      continue;
    }
    if (picked.length > 0) continue;
    candidate = compactArchivedReport(candidate, ARCHIVED_BUDGET - 2);
    text = JSON.stringify(candidate) ?? '';
    picked.push(candidate);
    used = 2 + text.length;
  }
  return picked;
}

/** Junta os dados técnicos que vão junto com o relato, sem dados pessoais. */
export async function buildReportContext(deps: ReportContextDeps = {}): Promise<ReportContext> {
  const platform = deps.platform ?? reportPlatform;
  const appVersion = deps.appVersion ?? reportAppVersion;
  const browser = deps.browser ?? currentBrowser;
  const recording = deps.recording ?? isDiagnosticsRecording;
  const archivedReader = deps.archived ?? (() => readArchivedDiagnosticReports());
  const clean = deps.sanitize ?? sanitize;
  const now = deps.now ?? (() => new Date());
  let records: unknown[] = [];
  try {
    records = await archivedReader();
  } catch {
    records = [];
  }
  const recent = Array.isArray(records) ? records.slice(-ARCHIVED_LIMIT) : [];
  const context: ReportContext = {
    platform: platform(),
    appVersion: appVersion(),
    browser: browser(),
    collectedAt: now().toISOString(),
    diagnosticsRecording: recording(),
    archivedDiagnostics: pickArchivedDiagnostics(recent, clean),
  };
  while (context.archivedDiagnostics.length > 1 && JSON.stringify(context).length > MAX_CONTEXT_CHARS) {
    context.archivedDiagnostics.pop();
  }
  return context;
}

/** Título do relato automático: primeira linha da descrição ou o fallback técnico. */
export function autoReportTitle(description: string, context: { platform?: string; appVersion?: string | null }): string {
  const line = String(description || '')
    .split(/\r?\n/)
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .find((part) => part.length > 0);
  if (line) {
    const clipped = line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1)}…` : line;
    return `Relato: ${clipped}`.slice(0, MAX_TITLE).trim();
  }
  const platform = String(context?.platform || '').trim();
  const version = String(context?.appVersion || '').trim();
  if (!platform) return 'Relato de problema';
  return `Relato de problema — ${platform}${version ? ` ${version}` : ''}`.slice(0, MAX_TITLE);
}

export interface SubmitProblemReportInput {
  kind: 'auto' | 'manual';
  title?: string;
  description?: string;
  context?: unknown;
}

export interface SubmitProblemReportDeps {
  fetchImpl?: typeof fetch;
  origin?: string;
}

/** Envia o relato para o servidor, que cria a issue no GitHub. */
export async function submitProblemReport(
  input: SubmitProblemReportInput,
  deps: SubmitProblemReportDeps = {},
): Promise<{ number: number; url: string; projectAdded: boolean }> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const origin = (deps.origin ?? getSignalingHttpOrigin()).replace(/\/+$/, '');
  const response = await fetchImpl(`${origin}/api/problem-report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await response.json().catch(() => null) as
    | { issue?: { number?: unknown; url?: unknown }; projectAdded?: unknown; error?: unknown }
    | null;
  if (!response.ok) {
    const message = typeof data?.error === 'string' && data.error.trim()
      ? data.error
      : 'Não foi possível criar a issue.';
    throw new Error(message);
  }
  const number = Number(data?.issue?.number);
  const url = typeof data?.issue?.url === 'string' ? data.issue.url : '';
  if (!Number.isFinite(number) || !url) throw new Error('Resposta inválida do servidor.');
  return { number, url, projectAdded: data?.projectAdded === true };
}
