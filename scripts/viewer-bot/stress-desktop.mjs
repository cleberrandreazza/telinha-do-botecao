/**
 * Teste de estresse, etapa 1: K clientes DESKTOP reais (o .exe do app) num runner
 * Windows, todos assistindo a uma live que já está no ar (a sua, do PC).
 *
 * Cada cliente: perfil próprio do WebView2 (TELINHA_PROFILE) + porta CDP própria,
 * como o relay-bot. Entra na sala, clica em "Assistir live" e, a cada 2 s, lê o
 * getStats() da página (fps, bitrate, perda, jitter, RTT, travadas, tipo de
 * candidato) e se mostra "Via Nó Relay IA". O runner também mede CPU e memória.
 *
 * Variáveis de ambiente (nada de código de sala em argumento de linha de comando):
 *   STRESS_SALA        código da sala descartável, sem senha (obrigatório)
 *   STRESS_EXE         caminho do .exe
 *   STRESS_CLIENTS     clientes neste runner (padrão 3)
 *   STRESS_MINUTES     minutos assistindo depois de todos entrarem (padrão 3)
 *   STRESS_JOB         rótulo do runner, usado nos arquivos (padrão "r1")
 *   STRESS_PROFILE     perfil de rede aplicado pelo workflow (só rotula o relatório)
 *   STRESS_SHAPING     "ok" se o clumsy subiu, "falhou" ou "nenhum"
 *   STRESS_STAGGER_MS  intervalo entre entradas (padrão 3000)
 *
 * Saída: reports/stress-<job>.json
 */

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { cpus, totalmem, freemem } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOM_ALPHABET = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const reportsDir = join(repoRoot, 'reports');

const JOB = String(process.env.STRESS_JOB || 'r1').replace(/[^\w-]/g, '');
const CLIENTS = Math.max(1, Math.min(8, Number(process.env.STRESS_CLIENTS || 3)));
const MINUTES = Math.max(1, Math.min(30, Number(process.env.STRESS_MINUTES || 3)));
const STAGGER_MS = Number(process.env.STRESS_STAGGER_MS || 3000);
const SAMPLE_MS = 2000;
const CDP_BASE = 9300;
const JOIN_WAIT_MS = 45_000;
const LIVE_WAIT_MS = 120_000;
const exeRaw = process.env.STRESS_EXE?.trim()
  || join(repoRoot, 'src-tauri', 'target', 'debug', 'Telinha do Botecão.exe');
const exePath = isAbsolute(exeRaw) ? exeRaw : resolve(repoRoot, exeRaw);

const children = [];
let shuttingDown = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function roomFromEnv() {
  const code = String(process.env.STRESS_SALA || '').replace(/[-\s]/g, '').toUpperCase();
  if (!ROOM_ALPHABET.test(code)) {
    throw new Error('STRESS_SALA precisa ter 6 caracteres, sem I, O, 0 ou 1.');
  }
  console.log(`::add-mask::${code}`);
  return code;
}

// Estado de CPU do runner (todas as CPUs somadas).
function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const c of cpus()) {
    for (const v of Object.values(c.times)) total += v;
    idle += c.times.idle;
  }
  return { idle, total };
}

function startMachineSampler(out) {
  let prev = cpuTimes();
  const timer = setInterval(() => {
    const now = cpuTimes();
    const dTotal = now.total - prev.total;
    const dIdle = now.idle - prev.idle;
    prev = now;
    if (dTotal <= 0) return;
    out.push({
      t: Date.now(),
      cpu: Math.round((1 - dIdle / dTotal) * 1000) / 10,
      memUsedMb: Math.round((totalmem() - freemem()) / 1048576),
    });
  }, SAMPLE_MS);
  return () => clearInterval(timer);
}

// Mantém a lista de RTCPeerConnection da página e os eventos de sinalização.
const INIT_SCRIPT = `
(() => {
  window.__stress = { pcs: [], limit: '' };
  const OrigPC = window.RTCPeerConnection;
  if (OrigPC) {
    function Wrapped(...args) {
      const pc = new OrigPC(...args);
      window.__stress.pcs.push(pc);
      return pc;
    }
    Wrapped.prototype = OrigPC.prototype;
    Object.setPrototypeOf(Wrapped, OrigPC);
    window.RTCPeerConnection = Wrapped;
  }
})();
`;

async function waitForCdp(port, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return;
    } catch { /* WebView2 ainda não abriu a porta */ }
    await sleep(500);
  }
  throw new Error(`CDP ${port} não respondeu em ${timeoutMs / 1000}s`);
}

function launchApp(id, cdpPort) {
  const child = spawn(exePath, [], {
    env: { ...process.env, TELINHA_PROFILE: `stress-${JOB}-${id}`, TELINHA_CDP_PORT: String(cdpPort) },
    detached: true,
    stdio: 'ignore',
  });
  children.push(child);
  child.on('exit', (code) => {
    if (code !== 0 && code !== null && !shuttingDown) console.error(`[stress] app ${id} saiu com código ${code}`);
  });
}

async function dismissModals(page) {
  for (const name of ['Agora não', 'Depois', 'Fechar', 'Fechar aviso do app desktop']) {
    const button = page.getByRole('button', { name });
    try { if (await button.first().isVisible()) await button.first().click(); } catch { /* ausente */ }
  }
}

// Lê o apelido confirmado na Home ("Entrando como <nome>") em qualquer elemento, não só <p>.
async function readSavedNickname(page) {
  return page.evaluate(() => {
    const match = (document.body?.innerText || '').match(/Entrando como\s+([^\n]+)/i);
    return match ? match[1].trim() : '';
  });
}

async function fillNickname(page, nickname) {
  const field = page.locator('#home-nickname');
  const editButton = page.getByRole('button', { name: 'Trocar apelido' });
  // Perfis guardam o apelido: com um salvo a Home mostra "Entrando como ..." e o campo some.
  if (!(await field.isVisible().catch(() => false))) {
    await field.or(editButton).first().waitFor({ state: 'visible', timeout: JOIN_WAIT_MS });
    if (!(await field.isVisible().catch(() => false))) {
      if ((await readSavedNickname(page)) === nickname) return;
      await editButton.click({ timeout: JOIN_WAIT_MS });
    }
  }
  await field.waitFor({ state: 'visible', timeout: JOIN_WAIT_MS });
  await field.fill(nickname, { timeout: JOIN_WAIT_MS });
  await field.press('Enter');
  // O Enter confirma o apelido e volta a exibir "Entrando como <nome>".
  await page.waitForFunction((name) => {
    const match = (document.body?.innerText || '').match(/Entrando como\s+([^\n]+)/i);
    return match ? match[1].trim() === name : false;
  }, nickname, { timeout: 5000 });
}

async function videoIsLive(page) {
  return page.evaluate(() => [...document.querySelectorAll('video')]
    .some((v) => v.readyState >= 2 && v.videoWidth > 0 && !v.ended));
}

async function relayBadge(page) {
  return page.evaluate(() => document.body?.textContent?.toLowerCase().includes('via nó relay ia') ?? false);
}

// Soma o que o getStats das conexões da página enxerga. Devolve valores brutos;
// as taxas saem da diferença entre amostras no Node.
async function readStats(page) {
  return page.evaluate(async () => {
    const out = { t: Date.now(), bytes: 0, frames: 0, lost: 0, packets: 0, fps: null, jitterMs: null,
      freezes: 0, rttMs: null, width: 0, height: 0, candidate: '' };
    for (const pc of window.__stress?.pcs ?? []) {
      if (pc.connectionState === 'closed') continue;
      let report;
      try { report = await pc.getStats(); } catch { continue; }
      report.forEach((s) => {
        if (s.type === 'inbound-rtp' && s.kind === 'video') {
          out.bytes += s.bytesReceived || 0;
          out.frames += s.framesDecoded || 0;
          out.lost += s.packetsLost || 0;
          out.packets += s.packetsReceived || 0;
          out.freezes += s.freezeCount || 0;
          if (typeof s.framesPerSecond === 'number') out.fps = s.framesPerSecond;
          if (typeof s.jitter === 'number') out.jitterMs = Math.round(s.jitter * 1000);
          out.width = s.frameWidth || out.width;
          out.height = s.frameHeight || out.height;
        }
        if (s.type === 'candidate-pair' && s.state === 'succeeded' && s.nominated
            && typeof s.currentRoundTripTime === 'number') {
          out.rttMs = Math.round(s.currentRoundTripTime * 1000);
          const local = report.get(s.localCandidateId);
          const remote = report.get(s.remoteCandidateId);
          out.candidate = `${local?.candidateType ?? '?'}/${remote?.candidateType ?? '?'}`;
        }
      });
    }
    return out;
  });
}

async function runClient(id, roomCode) {
  const cdp = CDP_BASE + id;
  const result = { id, joined: false, firstFrameMs: null, error: '', samples: [], relayBadge: false };
  launchApp(id, cdp);
  let browser;
  try {
    await waitForCdp(cdp);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
    const context = browser.contexts()[0] ?? await browser.newContext();
    const page = context.pages().find((p) => !p.isClosed()) ?? await context.newPage();
    await page.addInitScript(INIT_SCRIPT);
    await page.reload({ waitUntil: 'networkidle' });
    await dismissModals(page);

    await fillNickname(page, `stress-${JOB}-${id}`);
    const codeField = page.locator('#join-code');
    await codeField.waitFor({ state: 'visible', timeout: JOIN_WAIT_MS });
    await codeField.fill(roomCode, { timeout: JOIN_WAIT_MS });
    const joinAt = Date.now();
    await page.getByRole('button', { name: /^Entrar( na Sala)?$/i }).click();
    // Entrou: a sala abre no palco de opções ("O que vamos fazer?").
    await page.getByRole('heading', { name: 'O que vamos fazer?' }).waitFor({ timeout: JOIN_WAIT_MS });
    result.joined = true;

    // A sala abre na lista de opções do palco; as lives ficam atrás do cartão "Lives".
    const lives = page.getByRole('button', { name: /^Lives/ });
    if (await lives.isVisible({ timeout: 3000 }).catch(() => false)) await lives.click();
    // O cartão da live agora se chama "Assistir a live de <nome>".
    const watch = page.getByRole('button', { name: /^Assistir( a)?( live( de .+)?)?$/ }).first();
    await watch.waitFor({ state: 'visible', timeout: 60_000 });
    await watch.click();
    const deadline = Date.now() + LIVE_WAIT_MS;
    while (Date.now() < deadline) {
      await dismissModals(page);
      if (await videoIsLive(page)) { result.firstFrameMs = Date.now() - joinAt; break; }
      await sleep(500);
    }
    if (result.firstFrameMs === null) throw new Error('nenhum vídeo vivo em 120s');
    console.log(`[stress] cliente ${id}: primeira imagem em ${result.firstFrameMs} ms`);
    return { result, page, browser };
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
    console.error(`[stress] cliente ${id}: ${result.error}`);
    return { result, page: null, browser };
  }
}

function summarize(samples) {
  // fps, jitter e RTT vêm direto; bitrate e perda saem da diferença entre amostras.
  const rate = [];
  let lossPct = null;
  for (let i = 1; i < samples.length; i += 1) {
    const dt = (samples[i].t - samples[i - 1].t) / 1000;
    if (dt > 0) rate.push(((samples[i].bytes - samples[i - 1].bytes) * 8) / dt / 1000);
  }
  if (samples.length > 1) {
    const a = samples[0];
    const b = samples[samples.length - 1];
    const packets = b.packets - a.packets;
    const lost = b.lost - a.lost;
    if (packets + lost > 0) lossPct = Math.round((lost / (packets + lost)) * 10000) / 100;
  }
  const pick = (key) => samples.map((s) => s[key]).filter((v) => typeof v === 'number');
  const pct = (arr, p) => {
    if (!arr.length) return null;
    const sorted = [...arr].sort((x, y) => x - y);
    return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  };
  const last = samples[samples.length - 1];
  return {
    fpsP50: pct(pick('fps'), 0.5), fpsP5: pct(pick('fps'), 0.05),
    kbpsP50: pct(rate, 0.5) === null ? null : Math.round(pct(rate, 0.5)),
    lossPct,
    rttP50: pct(pick('rttMs'), 0.5), rttP95: pct(pick('rttMs'), 0.95),
    jitterP95: pct(pick('jitterMs'), 0.95),
    freezes: last ? last.freezes : 0,
    resolution: last ? `${last.width}x${last.height}` : '',
    candidate: last?.candidate || '',
  };
}

function killAll() {
  shuttingDown = true;
  for (const child of children) {
    try {
      if (child.pid && process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(child.pid), '/f', '/t'], { stdio: 'ignore' });
      } else child.kill('SIGTERM');
    } catch { /* ignore */ }
  }
}

async function main() {
  const roomCode = roomFromEnv();
  await mkdir(reportsDir, { recursive: true });
  const hardMs = (MINUTES + 12 + Math.ceil((CLIENTS * STAGGER_MS) / 60_000)) * 60_000;
  setTimeout(() => { console.error('[stress] tempo total esgotado'); killAll(); setTimeout(() => process.exit(1), 2000); }, hardMs).unref();

  const machine = [];
  const stopMachine = startMachineSampler(machine);
  const startedAt = new Date().toISOString();
  const clients = [];

  // Entradas escalonadas, uma a uma, para não medir o próprio pico de abertura dos apps.
  for (let id = 1; id <= CLIENTS; id += 1) {
    clients.push(await runClient(id, roomCode));
    if (id < CLIENTS) await sleep(STAGGER_MS);
  }

  const live = clients.filter((c) => c.page);
  console.log(`[stress] ${live.length}/${CLIENTS} clientes com vídeo; coletando por ${MINUTES} min`);
  const endAt = Date.now() + MINUTES * 60_000;
  while (Date.now() < endAt) {
    await Promise.all(live.map(async (c) => {
      try {
        c.result.samples.push(await readStats(c.page));
        if (await relayBadge(c.page)) c.result.relayBadge = true;
      } catch { /* página ocupada: perde só esta amostra */ }
    }));
    await sleep(SAMPLE_MS);
  }
  for (const c of live) c.result.stillLive = await videoIsLive(c.page).catch(() => false);
  stopMachine();

  const cpuVals = machine.map((m) => m.cpu).sort((a, b) => a - b);
  const report = {
    job: JOB,
    startedAt,
    profile: process.env.STRESS_PROFILE || 'nenhum',
    shaping: process.env.STRESS_SHAPING || 'nenhum',
    clientsRequested: CLIENTS,
    minutes: MINUTES,
    machine: {
      cpuAvg: cpuVals.length ? Math.round((cpuVals.reduce((a, b) => a + b, 0) / cpuVals.length) * 10) / 10 : null,
      cpuP95: cpuVals.length ? cpuVals[Math.floor(cpuVals.length * 0.95)] : null,
      cpuMax: cpuVals.length ? cpuVals[cpuVals.length - 1] : null,
      memMaxMb: machine.length ? Math.max(...machine.map((m) => m.memUsedMb)) : null,
    },
    clients: clients.map((c) => ({
      id: c.result.id,
      joined: c.result.joined,
      firstFrameMs: c.result.firstFrameMs,
      error: c.result.error,
      stillLive: c.result.stillLive ?? false,
      relayBadge: c.result.relayBadge,
      ...summarize(c.result.samples),
    })),
  };
  await writeFile(join(reportsDir, `stress-${JOB}.json`), JSON.stringify(report, null, 2));
  console.log(`[stress] relatório salvo: reports/stress-${JOB}.json`);

  for (const c of clients) await c.browser?.close().catch(() => {});
  killAll();
  await sleep(1500);
  // Falha o job só se nenhum cliente chegou a ver vídeo; o resto é dado do relatório.
  process.exit(live.length === 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  killAll();
  process.exit(1);
});
