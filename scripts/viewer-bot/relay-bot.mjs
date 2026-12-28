/**
 * Validação E2E da Fase 3b: relay nativo zero-transcoding.
 *
 * Modo isolado (sem --sala / RELAY_BOT_SALA vazio): host + RELAY_BOT_VIEWERS espectadores
 * (padrão 4: dois troncos e dois filhos), server local :3001. Todos pedem a live juntos;
 * depois da convergência o teste exige até 3 envios no host, quadros em todas as telas e,
 * com RELAY_BOT_KILL=1, mata um nó que tem filhos e mede em quanto tempo eles voltam
 * (RELAY_BOT_KILL=freeze congela o processo, sem ele sair da sala).
 * RELAY_BOT_STILL=1 (com TELINHA_SYNTHETIC_STILL_AFTER_S) para a imagem do host depois da
 * convergência, como uma tela parada, e exige que a árvore não se desfaça.
 * RELAY_BOT_WEB=1 acrescenta um espectador no Edge (folha). TELINHA_QA_RELAY_FANOUT=1
 * limita os filhos por nó e aprofunda a árvore com poucas máquinas.
 * Modo sala externa: p1 + p2 + p3 entram na sala já transmitindo (sinalização do build).
 *
 * Plano B (RELAY_BOT_BLACKHOLE=1, só no modo isolado): os espectadores sobem com
 * TELINHA_QA_RELAY_BLACKHOLE=1, o nó relay descarta o elo com os filhos (imita o
 * NAT entre espectadores em redes diferentes) e o teste exige que todos
 * continuem recebendo quadros novos — pelo envio direto do host.
 *
 * Uso:
 *   node scripts/viewer-bot/relay-bot.mjs
 *   RELAY_BOT_BLACKHOLE=1 node scripts/viewer-bot/relay-bot.mjs
 *   node scripts/viewer-bot/relay-bot.mjs --sala AB234C
 *
 * Um papel por máquina (relay-validation.yml, modo maquinas-separadas). Exige exe
 * compilado com VITE_RELAY_TREE=1; NÃO liga `__telinhaRelayQa`, então a eleição do
 * relay usa CPU e upload reais:
 *   RELAY_BOT_ROLE=host    cria a sala, grava o código em RELAY_BOT_ROOM_FILE e
 *                          transmite até RELAY_BOT_STOP_FILE existir (ou RELAY_BOT_HOST_MS)
 *   RELAY_BOT_ROLE=viewer  entra em RELAY_BOT_SALA como RELAY_BOT_ID (p2 a p4), mede
 *                          RELAY_BOT_WATCH_MS e grava reports/result-<id>.json
 *   RELAY_BOT_PRIVATE=1    sem screenshots (a live é a tela de uma pessoa)
 */

import { createWriteStream } from 'node:fs';
import { createServer } from 'node:http';
import { access, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOM_ALPHABET = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
const FORBIDDEN = new Set(['--password', '--senha', '--senha-sala', '--ticket']);

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const reportsDir = join(repoRoot, 'reports');
const SIGNAL_PORT = String(process.env.RELAY_BOT_SIGNAL_PORT || '3001').trim();
const CONVERGE_MS = Number(process.env.RELAY_BOT_CONVERGE_MS || 25_000);
const LIVE_WAIT_MS = 120_000;
const BLACKHOLE = String(process.env.RELAY_BOT_BLACKHOLE || '').trim() === '1';
/** Prazo, após a convergência, para quem ficou sem relay voltar a receber quadros. */
const BLACKHOLE_RECOVERY_MS = 60_000;
/** Maior intervalo aceito sem quadro novo no espectador folha durante a troca. */
const MAX_FRAME_GAP_MS = 3_000;
const JOIN_WAIT_MS = 45_000;
const PAGE_READY_MS = 15_000;
const CDP_PORTS = { a: 9222, b: 9223, c: 9224 };

const VIEWERS = Math.min(8, Math.max(3, Number(process.env.RELAY_BOT_VIEWERS || 4)));
/** '1' encerra o app do nó; 'freeze' só o congela: ele some sem sair da sala. */
const KILL_RELAY = String(process.env.RELAY_BOT_KILL || '').trim();
const STILL = process.env.RELAY_BOT_STILL === '1';
const WITH_WEB = process.env.RELAY_BOT_WEB === '1';
const WEB_PORT = 3002;
/** '1' põe duas lives na sala e todos assistem às duas. A segunda sai em outro FPS: é o que as distingue. */
const DUAL = process.env.RELAY_BOT_DUAL === '1';
const DUAL_FPS = { host: 30, host2: 12 };
/** Envios simultâneos do host com a árvore estável (`HOST_SLOTS`). */
const HOST_UPLOADS = 3;
/** Prazo para os filhos de um nó que morreu voltarem a ter imagem. */
const REPARENT_MS = 4_000;

const ISOLATED_PROFILES = [
  { id: 'host', cdp: CDP_PORTS.a, log: 'console-host.log' },
  ...Array.from({ length: VIEWERS }, (_, index) => ({
    id: `p${index + 2}`,
    cdp: CDP_PORTS.a + 1 + index,
    log: `console-p${index + 2}.log`,
  })),
  ...(DUAL ? [{ id: 'host2', cdp: CDP_PORTS.a + 1 + VIEWERS, log: 'console-host2.log' }] : []),
];

const EXTERNAL_PROFILES = [
  { id: 'p1', cdp: CDP_PORTS.a, log: 'console-p1.log' },
  { id: 'p2', cdp: CDP_PORTS.b, log: 'console-p2.log' },
  { id: 'p3', cdp: CDP_PORTS.c, log: 'console-p3.log' },
];

const defaultExe = join(repoRoot, 'src-tauri', 'target', 'release', 'Telinha do Botecão.exe');
const exePath = process.env.RELAY_BOT_EXE?.trim() || defaultExe;
const resolvedExePath = isAbsolute(exePath) ? exePath : resolve(repoRoot, exePath);

const DEV_APP_DEVURL = 'http://127.0.0.1:3000';
const DEV_MODE_FAIL_MESSAGE =
  'o executável está em modo dev; rode npm --prefix web run dev ou compile com npx tauri build --debug --no-bundle';

const ROLE = String(process.env.RELAY_BOT_ROLE || '').trim();
const BOT_ID = String(process.env.RELAY_BOT_ID || 'p2').trim();
const ROLE_CDP = Number(process.env.RELAY_BOT_CDP || CDP_PORTS.a);
const WATCH_MS = Number(process.env.RELAY_BOT_WATCH_MS || 180_000);
const LINGER_MS = Number(process.env.RELAY_BOT_LINGER_MS || 60_000);
/** Papel host: depois deste tempo com relay no ar, piora a latência dele para forçar a troca. */
const DEMOTE_MS = Number(process.env.RELAY_BOT_DEMOTE_MS || 0);
/** Espectador: após N ms de medição, sai da live e volta (0 = não faz). */
const REWATCH_MS = Number(process.env.RELAY_BOT_REWATCH_MS || 0);
/** Intervalo entre amostras de quadros; menor que 1000 mede cortes curtos. */
const SAMPLE_MS = Number(process.env.RELAY_BOT_SAMPLE_MS || 1000);
const REWATCH_AWAY_MS = Number(process.env.RELAY_BOT_REWATCH_AWAY_MS || 5000);
const HOST_MS = Number(process.env.RELAY_BOT_HOST_MS || 20 * 60_000);
const ROOM_FILE = process.env.RELAY_BOT_ROOM_FILE?.trim() || join(repoRoot, 'handoff', 'sala.txt');
const STOP_FILE = process.env.RELAY_BOT_STOP_FILE?.trim() || join(repoRoot, 'handoff', 'encerrar');
const NO_SCREENSHOTS = process.env.RELAY_BOT_PRIVATE === '1';

const failures = [];
const children = [];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Depois do shutdown os filhos morrem de propósito (taskkill); o código de saída deles não é falha. */
let shuttingDown = false;
const desktopPids = new Map();
/** Perfis que o teste matou de propósito. */
const expectedExits = new Set();

function noteFailure(message) {
  failures.push(message);
  console.error(`[relay-bot] FALHA: ${message}`);
}

function parseArgs(argv) {
  const args = { sala: '', help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (FORBIDDEN.has(arg)) {
      throw new Error('O relay-bot não entra em sala com senha. Use uma sala descartável e aberta.');
    }
    const next = argv[i + 1];
    if (arg === '--sala') {
      args.sala = String(next || '');
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else {
      throw new Error(`Argumento desconhecido: ${arg}`);
    }
  }
  if (!args.sala && process.env.RELAY_BOT_SALA) {
    args.sala = process.env.RELAY_BOT_SALA;
  }
  return args;
}

function normalizeRoom(raw) {
  return String(raw || '').replace(/[-\s]/g, '').toUpperCase();
}

function resolveRoomCode(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const code = normalizeRoom(trimmed);
  if (!ROOM_ALPHABET.test(code)) {
    throw new Error('O código da sala precisa ter 6 caracteres, sem I, O, 0 ou 1.');
  }
  return code;
}

function maskRoom(code) {
  console.log(`::add-mask::${code}`);
}

function qaInitScript() {
  return `
    (() => {
      const STORAGE_KEY = 'botecao-settings';
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const base = raw ? JSON.parse(raw) : {};
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...base, nativeStream: true }));
      } catch { /* ignore */ }
      const bot = { roomCode: '', peerId: '', plans: [], telemetry: [] };
      window.__relayBot = bot;
      ${ROLE ? '' : "window.__telinhaRelayQa = { roomCode: '' };"}
      const Original = window.WebSocket;
      function Wrapped(address, protocols) {
        // O site cai na porta padrão do servidor: aqui ela é a do teste, nunca a de quem desenvolve.
        const url = String(address).replace(/^ws:\\/\\/127\\.0\\.0\\.1:4000/, 'ws://127.0.0.1:${SIGNAL_PORT}');
        const socket = protocols === undefined ? new Original(url) : new Original(url, protocols);
        const send = socket.send.bind(socket);
        socket.send = (data) => {
          if (typeof data === 'string' && data.includes('"relay-plan"')) {
            try { bot.sentPlan = JSON.parse(data); } catch { /* ignore */ }
          }
          if (typeof data === 'string' && data.includes('"start-sharing"')) bot.sharing = true;
          send(data);
        };
        socket.addEventListener('message', (event) => {
          if (typeof event.data !== 'string') return;
          let message;
          try { message = JSON.parse(event.data); } catch { return; }
          if (!message || typeof message !== 'object') return;
          if (message.type === 'room-created' || message.type === 'room-joined') {
            if (typeof message.code === 'string') bot.roomCode = message.code;
            if (typeof message.peerId === 'string') bot.peerId = message.peerId;
          }
          if (message.type === 'peer-telemetry' && bot.telemetry.length < 3000) {
            // Entrada da eleição do relay: explica por que o plano trocou de pai.
            bot.telemetry.push({ t: Date.now(), from: message.from, cpu: message.cpuPercent, upload: message.uploadKbps, children: message.activeChildren, relayed: message.activeRelayedStreams, ready: message.relayReadyLinks, failed: message.relayFailedLinks });
          }
          if (message.type === 'relay-plan') {
            bot.plans.push({ t: Date.now(), sharerId: message.from, primaryRelayId: message.primaryRelayId ?? null, hops: message.hops ?? [] });
          }
        });
        return socket;
      }
      Wrapped.prototype = Original.prototype;
      Wrapped.CONNECTING = Original.CONNECTING;
      Wrapped.OPEN = Original.OPEN;
      Wrapped.CLOSING = Original.CLOSING;
      Wrapped.CLOSED = Original.CLOSED;
      window.WebSocket = Wrapped;
    })();
  `;
}

async function waitForCdp(port, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return;
    } catch {
      // WebView2 ainda não abriu a porta.
    }
    await sleep(500);
  }
  throw new Error(`CDP em 127.0.0.1:${port} não respondeu em ${timeoutMs / 1000}s`);
}

function spawnLogged(command, args, options) {
  const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  child.stdout?.on('data', (chunk) => process.stdout.write(`[${command}] ${chunk}`));
  child.stderr?.on('data', (chunk) => process.stderr.write(`[${command}] ${chunk}`));
  child.on('exit', (code, signal) => {
    if (code !== 0 && code !== null && !shuttingDown) {
      noteFailure(`${command} encerrou com código ${code}${signal ? ` (${signal})` : ''}`);
    }
  });
  return child;
}

function startSignalingServer() {
  const serverDir = join(repoRoot, 'server');
  return spawnLogged(process.execPath, ['index.mjs'], {
    cwd: serverDir,
    // Vazio (e não ausente) impede o server/.env local de ligar banco e Discord no teste.
    env: {
      ...process.env,
      PORT: SIGNAL_PORT,
      DATABASE_URL: '',
      DISCORD_CLIENT_ID: '',
      DISCORD_CLIENT_SECRET: '',
      DISCORD_BOT_TOKEN: '',
    },
    detached: false,
  });
}

const RUST_PROCESS_LOG = {
  host: 'rust-host.log',
  p2: 'rust-p2.log',
  p3: 'rust-p3.log',
  p1: 'rust-p1.log',
};

function launchDesktop(profile, cdpPort, extraEnv = {}) {
  const logName = RUST_PROCESS_LOG[profile] ?? `rust-${profile}.log`;
  const logPath = join(reportsDir, logName);
  const stream = createWriteStream(logPath, { flags: 'a' });
  const env = {
    ...process.env,
    TELINHA_PROFILE: profile,
    TELINHA_CDP_PORT: String(cdpPort),
    ...extraEnv,
  };
  const child = spawn(resolvedExePath, [], {
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  desktopPids.set(profile, child.pid);
  const writeChunk = (prefix, chunk) => {
    const text = String(chunk);
    stream.write(`[${profile}:${prefix}] ${text}`);
    if (prefix === 'stderr') process.stderr.write(`[exe:${profile}] ${text}`);
    else process.stdout.write(`[exe:${profile}] ${text}`);
  };
  child.stdout?.on('data', (chunk) => writeChunk('stdout', chunk));
  child.stderr?.on('data', (chunk) => writeChunk('stderr', chunk));
  child.on('exit', (code, signal) => {
    stream.end();
    if (code !== 0 && code !== null && !shuttingDown && !expectedExits.has(profile)) {
      noteFailure(`${profile}.exe encerrou com código ${code}${signal ? ` (${signal})` : ''}`);
    }
  });
  return child;
}

function attachPageLogs(page, logPath) {
  const stream = createWriteStream(logPath, { flags: 'a' });
  page.on('console', (msg) => {
    stream.write(`${new Date().toISOString().slice(11, 23)} [${msg.type()}] ${msg.text()}\n`);
  });
  page.on('pageerror', (error) => {
    stream.write(`[pageerror] ${error?.message || error}\n`);
  });
  return () => stream.end();
}

function isUsableAppUrl(url) {
  const trimmed = String(url || '').trim();
  return trimmed.length > 0 && trimmed !== 'about:blank';
}

function isDevAppUrl(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname === 'localhost' ? '127.0.0.1' : parsed.hostname;
    return host === '127.0.0.1' && parsed.port === '3000';
  } catch {
    return false;
  }
}

async function devServerReachable() {
  try {
    const res = await fetch(DEV_APP_DEVURL, { signal: AbortSignal.timeout(2500) });
    return res.status > 0;
  } catch {
    return false;
  }
}

async function reloadPageWithDiagnostics(profileId, page) {
  const url = page.url();
  console.log(`[relay-bot] ${profileId}: exe=${resolvedExePath} url=${url}`);
  if (isDevAppUrl(url)) {
    const up = await devServerReachable();
    if (!up) {
      throw new Error(DEV_MODE_FAIL_MESSAGE);
    }
  }
  await page.reload({ waitUntil: 'networkidle' });
}

/**
 * Label Tauri da janela: o Pet usa a mesma URL (`index.html`) da principal. Com TELINHA_PROFILE a
 * principal é recriada como `main-<perfil>`.
 */
function isMainLabel(label) {
  return label === 'main' || (typeof label === 'string' && label.startsWith('main-'));
}

async function windowLabel(page) {
  try {
    return await page.evaluate(() => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? null);
  } catch {
    return null;
  }
}

async function findReadyPage(browser) {
  for (const context of browser.contexts()) {
    for (const page of context.pages()) {
      if (page.isClosed() || !isUsableAppUrl(page.url())) continue;
      if (isMainLabel(await windowLabel(page))) return page;
    }
  }
  return null;
}

async function pickMainPage(browser) {
  const deadline = Date.now() + PAGE_READY_MS;
  while (Date.now() < deadline) {
    const page = await findReadyPage(browser);
    if (page) return page;
    await sleep(250);
  }
  const fallback = await findReadyPage(browser);
  if (fallback) return fallback;
  for (const context of browser.contexts()) {
    for (const page of context.pages()) {
      if (!page.isClosed()) return page;
    }
  }
  const context = browser.contexts()[0] ?? await browser.newContext();
  return context.newPage();
}

async function connectProfile(cdpPort) {
  await waitForCdp(cdpPort);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
  const page = await pickMainPage(browser);
  page.on('close', () => console.log(`[relay-bot] cdp ${cdpPort}: página fechou (${page.url()})`));
  browser.on('disconnected', () => console.log(`[relay-bot] cdp ${cdpPort}: navegador desconectou`));
  await page.addInitScript(qaInitScript());
  return { browser, page };
}

async function dismissPrompts(page) {
  const closeHint = page.getByRole('button', { name: 'Fechar aviso do app desktop' });
  const count = await closeHint.count();
  for (let i = 0; i < count; i += 1) {
    const button = closeHint.nth(i);
    if (await button.isVisible()) await button.click();
  }
}

async function dismissStartupModals(page) {
  // Só dentro de diálogos: a barra de título tem um botão "Fechar" (AppWindowControls) que, com
  // TELINHA_PROFILE (janela `main-<perfil>`), fecha a janela de verdade.
  for (const name of ['Agora não', 'Depois', 'Fechar']) {
    const button = page.getByRole('dialog').getByRole('button', { name, exact: true }).first();
    try {
      if (await button.isVisible()) await button.click();
    } catch {
      // overlay ausente
    }
  }
  await dismissPrompts(page);
}

// Lê o apelido confirmado na Home ("Entrando como <nome>") em qualquer elemento, não só <p>.
async function readSavedNickname(page) {
  return page.evaluate(() => {
    const match = (document.body?.innerText || '').match(/Entrando como\s+([^\n]+)/i);
    return match ? match[1].trim() : '';
  });
}

async function fillNickname(page, nickname) {
  await dismissStartupModals(page);

  const field = page.locator('#home-nickname');
  const editButton = page.getByRole('button', { name: 'Trocar apelido' });

  // Perfis TELINHA_PROFILE preservam localStorage entre execuções. Quando já há
  // apelido salvo, Home mostra "Entrando como ..." e esconde o input. Reutiliza
  // o valor correto; só abre "Trocar apelido" quando o perfil tem outro nome.
  if (!(await field.isVisible().catch(() => false))) {
    await field.or(editButton).first().waitFor({ state: 'visible', timeout: JOIN_WAIT_MS });
    if (!(await field.isVisible().catch(() => false))) {
      if ((await readSavedNickname(page)) === nickname) return;
      await editButton.click();
    }
  }

  await field.waitFor({ state: 'visible', timeout: JOIN_WAIT_MS });
  await field.fill(nickname);
  await field.press('Enter');

  // O Enter chama confirmNickname(), salva o perfil e volta a exibir o chip.
  await page.waitForFunction((name) => {
    const match = (document.body?.innerText || '').match(/Entrando como\s+([^\n]+)/i);
    return match ? match[1].trim() === name : false;
  }, nickname, { timeout: 5000 });
}

async function waitForRoomReady(page, profileId) {
  // O fluxo atual de entrada cria a sala e abre o StageHome ("O que vamos fazer?").
  // O antigo botão "Sair" não faz parte dessa tela e não é um marcador de entrada válido.
  await page.getByRole('heading', { name: 'O que vamos fazer?' })
    .waitFor({ state: 'visible', timeout: JOIN_WAIT_MS });
  await page.getByRole('button', { name: /^Lives/ })
    .waitFor({ state: 'visible', timeout: JOIN_WAIT_MS });
  console.log(`[relay-bot] ${profileId}: sala pronta, palco disponível`);
}

async function createRoom(page) {
  await fillNickname(page, 'qa-host');
  // Aceita "Criar sala" (site), "Criar sala nova" (app) e os textos antigos.
  await page.getByRole('button', { name: /^Criar sala( agora| nova)?$/i }).click();
  await waitForRoomReady(page, 'host');
}

async function ensureVoiceChannel(page, profileId) {
  const shareButton = page.getByRole('button', { name: /Compartilhar tela/i });
  if (await shareButton.isVisible().catch(() => false)) return;

  // O dock só exibe "Compartilhar tela" depois que o participante entra
  // em um canal de voz. A sala temporária por si só não cria esse canal.
  const createChannel = page.getByRole('button', { name: 'Criar canal de voz' });
  await createChannel.waitFor({ state: 'visible', timeout: JOIN_WAIT_MS });
  await createChannel.click();
  await shareButton.waitFor({ state: 'visible', timeout: JOIN_WAIT_MS });

  console.log(`[relay-bot] ${profileId}: entrou em canal de voz; controle de transmissão disponível`);
}

async function startNativeShare(page) {
  console.log('[relay-bot] host: iniciando seleção da fonte de captura');
  const shareButton = page.getByRole('button', { name: /Compartilhar tela/i });
  await shareButton.waitFor({ state: 'visible', timeout: JOIN_WAIT_MS });
  // O menu lateral só abre com o mouse em cima; fechado, o botão fica inerte.
  await shareButton.evaluate((button) => button.click());
  const telas = page.getByRole('button', { name: 'Telas' });
  await telas.click();
  const monitor = page.locator('button').filter({ has: page.locator('img') }).first();
  await monitor.waitFor({ state: 'visible', timeout: 30_000 });
  // Uma listagem ainda em curso apaga a seleção ao terminar (`DesktopSourcePicker`).
  await page.locator('button:enabled', { hasText: /^Atualizar$/ }).waitFor({ timeout: 30_000 });
  await sleep(300);
  await monitor.click();
  const audioCheckbox = page.getByLabel('Compartilhar áudio');
  try {
    if (await audioCheckbox.isVisible({ timeout: 3000 }) && await audioCheckbox.isChecked()) {
      await audioCheckbox.uncheck();
    }
  } catch {
    // layout alternativo ou VM sem checkbox visível
  }
  await page.getByRole('button', { name: 'Transmitir agora' }).click();
  // Banner antigo de list_capture_sources não invalida o Ok de start_native_transmission.
  // Pelo aviso à sala, não pelo selo na tela: a barra lateral pode estar recolhida.
  await page.waitForFunction(() => window.__relayBot?.sharing === true, null, { timeout: LIVE_WAIT_MS });
  console.log('[relay-bot] host: transmissão nativa AO VIVO');
}

async function joinExistingRoom(page, nickname, roomCode) {
  await dismissStartupModals(page);
  // Reutiliza ou atualiza o apelido salvo; o input não existe quando o perfil
  // já está confirmado na Home ("Entrando como ...").
  await fillNickname(page, nickname);
  const codeField = page.locator('#join-code');
  await codeField.waitFor({ state: 'visible', timeout: JOIN_WAIT_MS });
  const normalized = roomCode.replace(/[-\s]/g, '').toUpperCase();
  await codeField.fill(normalized);
  await page.getByRole('button', { name: /^Entrar( na Sala)?$/i }).click();
  await waitForRoomReady(page, nickname);
}

/**
 * A transmissão da sala temporária fica vinculada ao canal de voz do host.
 * O espectador precisa entrar no mesmo canal para ver a live no palco.
 */
async function joinVoiceChannelByName(page, channelName, profileId) {
  const channel = page.getByRole('button', { name: channelName, exact: true });
  // Desde a v0.1.28 a sala temporária não tem canais de voz: a live vale para a sala toda.
  const hasChannel = await channel.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false);
  if (!hasChannel) {
    console.log(`[relay-bot] ${profileId}: sala sem canais de voz; assiste direto`);
    return;
  }
  if ((await channel.getAttribute('aria-pressed')) !== 'true') {
    await channel.click();
  }
  await page.waitForFunction((name) => (
    [...document.querySelectorAll('button[aria-pressed]')].some((button) => (
      button.textContent?.trim() === name && button.getAttribute('aria-pressed') === 'true'
    ))
  ), channelName, { timeout: JOIN_WAIT_MS });
  console.log(`[relay-bot] ${profileId}: entrou no canal ${channelName}`);
}

/** A sala abre na lista de opções do palco; as lives ficam atrás do cartão "Lives". */
async function openLivesStage(page) {
  const lives = page.getByRole('button', { name: /^Lives/ });
  if (await lives.isVisible({ timeout: 3000 }).catch(() => false)) await lives.click();
}

async function watchActiveLive(page) {
  await dismissPrompts(page);
  console.log('[relay-bot] espectador: abrindo painel de lives');
  await openLivesStage(page);
  // O cartão da live agora se chama "Assistir a live de <nome>" (aceita o antigo "Assistir").
  const watch = page.getByRole('button', { name: /^Assistir( a)?( live( de .+)?)?$/ }).first();
  await watch.waitFor({ state: 'visible', timeout: 60_000 });
  await watch.click();
  console.log('[relay-bot] espectador: solicitou assistir à live');
}

async function waitUntilVideoLive(page, label) {
  const deadline = Date.now() + LIVE_WAIT_MS;
  while (Date.now() < deadline) {
    await dismissPrompts(page);
    if (await videoIsLive(page)) return;
    await sleep(1000);
  }
  throw new Error(`${label}: nenhum vídeo vivo em ${LIVE_WAIT_MS / 1000}s.`);
}

async function videoIsLive(page) {
  return page.evaluate(() => {
    const videos = [...document.querySelectorAll('video')];
    return videos.some((video) => video.readyState >= 2 && video.videoWidth > 0 && !video.ended);
  });
}

/** Quadros novos de verdade: um vídeo congelado mantém readyState >= 2. */
async function videoFramesAdvancing(page, windowMs = 4000) {
  const count = () => page.evaluate(() => {
    let total = 0;
    for (const video of document.querySelectorAll('video')) {
      total += video.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
    }
    return total;
  });
  const before = await count();
  await sleep(windowMs);
  return (await count()) > before;
}

/** Maior intervalo (ms) sem quadro novo em cada página, amostrado a cada 1 s por `durationMs`. */
async function longestFrameGaps(pages, durationMs, sampleMs = SAMPLE_MS) {
  // Trocar o stream zera totalVideoFrames: quadro novo é contagem diferente, não maior.
  const frames = (page) => page.evaluate(() => {
    let total = 0;
    for (const video of document.querySelectorAll('video')) {
      total += video.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
    }
    return total;
  }).catch(() => null);
  const state = {};
  const started = Date.now();
  for (const id of Object.keys(pages)) state[id] = { last: -1, since: started, gap: 0 };
  // Um laço por janela: uma página lenta não pode inflar o intervalo das outras.
  await Promise.all(Object.entries(pages).map(async ([id, page]) => {
    const entry = state[id];
    while (Date.now() - started < durationMs) {
      const count = await frames(page);
      const now = Date.now();
      entry.gap = Math.max(entry.gap, now - entry.since);
      if (count !== null && count !== entry.last) {
        if (now - entry.since >= Math.min(2000, sampleMs * 5)) {
          const at = (ms) => new Date(ms).toISOString().slice(11, 23);
          console.log(`[relay-bot] ${id}: sem quadros de ${at(entry.since)} a ${at(now)}`);
        }
        entry.last = count;
        entry.since = now;
      }
      await sleep(sampleMs);
    }
  }));
  return Object.fromEntries(Object.entries(state).map(([id, entry]) => [id, entry.gap]));
}

/**
 * Sem bloqueio, o host tem de cortar o direto porque o "relay pronto" chegou
 * (não por estourar o prazo). Com bloqueio, o par que falhou não é tentado de novo.
 */
async function validateRelayHandshake() {
  const read = (name) => readFile(join(reportsDir, name), 'utf8').catch(() => '');
  if (!BLACKHOLE) {
    // Com duas lives as pessoas chegam espaçadas e podem nascer atrás do relay: não há direto a trocar.
    if (!DUAL && !(await read('rust-host.log')).includes('motivo=relay-tree-ready')) {
      noteFailure('host não concluiu a troca para o relay (sem motivo=relay-tree-ready no rust-host.log).');
    }
    if (!(await read('console-host.log')).includes('pronto: avisando o host')) {
      noteFailure('o "relay pronto" do espectador não chegou a quem transmite.');
    }
    if (/reoffer para \S+ tentativa/.test(await read('rust-host.log'))) {
      noteFailure('host reofertou o direto durante a troca para o relay.');
    }
    return;
  }
  for (const { id, log } of ISOLATED_PROFILES) {
    if (id === 'host') continue;
    const failures = (await read(log)).match(/relay de \S+ via \S+ não entregou vídeo/g) ?? [];
    const repeated = failures.filter((line, index) => failures.indexOf(line) !== index);
    if (repeated.length > 0) noteFailure(`${log}: par que falhou foi tentado de novo (${repeated[0]}).`);
  }
}

async function hasAiRelayIndicator(page) {
  // O selo usa `uppercase`: o innerText devolve "VIA NÓ RELAY IA". textContent não
  // aplica o text-transform.
  const domText = await page.evaluate(
    () => document.body?.textContent?.toLowerCase().includes('via nó relay ia') ?? false,
  );
  if (domText) return true;
  return page.evaluate(() => {
    try {
      const topology = window.__TELINHA_RELAY_TOPOLOGY__;
      return topology?.mode === 'ai-relay';
    } catch {
      return false;
    }
  });
}

async function revealStats(page) {
  const exportButton = page.getByRole('button', { name: /Exportar (JSON|relatório)/ });
  if (await exportButton.isVisible()) return;
  const stats = page.getByRole('button', { name: /Estatísticas da transmissão/ });
  if (await stats.count()) {
    await stats.first().click({ timeout: 8000 });
    await exportButton.waitFor({ state: 'visible', timeout: 8000 });
    return;
  }
  // As estatísticas ficam no menu da setinha do botão de transmissão (dock).
  const menu = page.getByRole('button', { name: 'Opções da transmissão' });
  await menu.first().waitFor({ state: 'attached', timeout: 8000 });
  // Menu lateral recolhido: o botão existe, mas não aceita o clique do mouse.
  await menu.first().evaluate((button) => button.click());
const item = page.getByRole('menuitem', { name: /Estatísticas da transmissão|Diagnóstico/ }).first();
  await item.waitFor({ state: 'attached', timeout: 8000 });
  await item.evaluate((button) => button.click());
  await exportButton.waitFor({ state: 'visible', timeout: 8000 });
}

async function exportJson(page, destPath, saved) {
  await dismissPrompts(page);
  await revealStats(page);
  const exportButton = page.getByRole('button', { name: /Exportar (JSON|relatório)/ });
  await exportButton.waitFor({ state: 'visible', timeout: 20_000 });
  const exportHandle = await exportButton.elementHandle();
  if (exportHandle) {
    await page.waitForFunction((btn) => !btn.disabled, exportHandle, { timeout: 20_000 });
  }
  const qaExports = () => page.evaluate(() => window.__telinhaRelayQa?.exports?.length ?? 0);
  const qaBefore = await qaExports();
  const before = saved.length;
  await exportButton.click();
  const deadline = Date.now() + 20_000;
  // No app desktop o JSON não vira download (o app abriria o diálogo nativo);
  // com `__telinhaRelayQa` ele fica em `exports` para a esteira ler.
  while (saved.length === before && Date.now() < deadline) {
    if ((await qaExports()) > qaBefore) {
      const json = await page.evaluate(() => {
        const list = window.__telinhaRelayQa?.exports ?? [];
        return list[list.length - 1]?.json ?? '';
      });
      await writeFile(destPath, json);
      return;
    }
    await Promise.all(saved.pending);
    await sleep(200);
  }
  await Promise.all(saved.pending);
  if (saved.length === before) throw new Error('Exportar JSON não gerou download.');
  const latest = saved[saved.length - 1];
  await rename(latest, destPath).catch(async () => {
    const body = await readFile(latest);
    await writeFile(destPath, body);
  });
}

function watchDownloads(page, saved) {
  page.on('download', (download) => {
    const pending = (async () => {
      const suggested = download.suggestedFilename().replace(/[\\/]/g, '_');
      const file = join(reportsDir, `tmp-${Date.now()}-${suggested}`);
      await download.saveAs(file);
      saved.push(file);
    })().catch((error) => {
      saved.failed = error;
    });
    saved.pending.push(pending);
  });
}

async function readRoomCode(hostPage) {
  const fromHook = await hostPage.evaluate(() => window.__relayBot?.roomCode || '');
  if (fromHook && fromHook.length >= 6) return fromHook;
  throw new Error('Não foi possível ler o código da sala no host.');
}

async function saveScreenshot(page, name) {
  if (NO_SCREENSHOTS) return;
  const filePath = join(reportsDir, name);
  await page.bringToFront().catch(() => {});
  try {
    await page.screenshot({
      path: filePath,
      fullPage: true,
      animations: 'disabled',
      timeout: 5000,
    });
    return;
  } catch {
    // Janela em segundo plano: o screenshot do Playwright estoura o timeout.
  }
  const cdp = await page.context().newCDPSession(page);
  try {
    const shot = await Promise.race([
      cdp.send('Page.captureScreenshot', { format: 'png' }),
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error('CDP screenshot timeout')), 5000);
      }),
    ]);
    await writeFile(filePath, Buffer.from(shot.data, 'base64'));
  } finally {
    await cdp.detach().catch(() => {});
  }
}

async function captureCrashScreenshots(sessions, profiles) {
  for (const profile of profiles) {
    const page = sessions[profile.id]?.page;
    if (!page || page.isClosed()) continue;
    const png = `${profile.id}.png`;
    try {
      await saveScreenshot(page, png);
      console.log(`[relay-bot] screenshot de falha: ${png}`);
    } catch (error) {
      noteFailure(
        `Screenshot ${png}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

function makeSavedStore(ids) {
  const store = {};
  for (const id of ids) {
    store[id] = [];
    store[id].pending = [];
    store[id].failed = null;
  }
  return store;
}

async function connectProfiles(profiles, sessions, savedByRole, closeLoggers) {
  for (const profile of profiles) {
    const { browser, page } = await connectProfile(profile.cdp);
    sessions[profile.id] = { browser, page };
    watchDownloads(page, savedByRole[profile.id]);
    closeLoggers.push(attachPageLogs(page, join(reportsDir, profile.log)));
    await reloadPageWithDiagnostics(profile.id, page);
    await sleep(500);
  }
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}: travou por mais de ${ms / 1000}s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const STEP_TIMEOUT_MS = 60_000;

async function exportViewerArtifacts(entries) {
  for (const { page, saved, png, json, optional } of entries) {
    try {
      await withTimeout(saveScreenshot(page, png), STEP_TIMEOUT_MS, `Screenshot ${png}`);
    } catch (error) {
      noteFailure(`Screenshot ${png}: ${error instanceof Error ? error.message : error}`);
    }
    try {
      await withTimeout(exportJson(page, join(reportsDir, json), saved), STEP_TIMEOUT_MS, `Export ${json}`);
    } catch (error) {
      const message = `Export ${json}: ${error instanceof Error ? error.message : error}`;
      // Atrás de relay o espectador pode não ter estatísticas: o relatório dele é
      // informativo, o que valida a esteira é o vídeo vivo, o selo e o JSON do host.
      if (optional) console.warn(`[relay-bot] aviso (não falha): ${message}`);
      else noteFailure(message);
    }
  }
}

async function launchApps(profiles) {
  for (let index = 0; index < profiles.length; index += 1) {
    const profile = profiles[index];
    const extraEnv =
      profiles === ISOLATED_PROFILES && DUAL_FPS[profile.id]
        ? { TELINHA_SYNTHETIC_HOST: '1', ...(DUAL ? { TELINHA_SYNTHETIC_FPS: String(DUAL_FPS[profile.id]) } : {}) }
        : profiles === ISOLATED_PROFILES && BLACKHOLE
          ? { TELINHA_QA_RELAY_BLACKHOLE: '1' }
          : {};
    if (extraEnv.TELINHA_QA_RELAY_BLACKHOLE === '1') {
      console.log(`[relay-bot] ${profile.id}: TELINHA_QA_RELAY_BLACKHOLE=1 (elo relay → filho descartado)`);
    }
    if (extraEnv.TELINHA_SYNTHETIC_HOST === '1') {
      console.log(`[relay-bot] ${profile.id}: TELINHA_SYNTHETIC_HOST=1 (vídeo H.264 + Opus sintético, sem WGC/WASAPI)`);
    }
    launchDesktop(profile.id, profile.cdp, extraEnv);
    await sleep(2000);
  }
}

/** Espectador no navegador: serve o mesmo build do app e abre no Edge, que decodifica H.264. */
async function openWebViewer(closeLoggers) {
  const root = resolve(process.env.RELAY_BOT_WEB_DIST?.trim() || join(repoRoot, 'web', 'dist'));
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const file = resolve(root, `.${path === '/' ? '/index.html' : path}`);
    const body = file.startsWith(root) ? await readFile(file).catch(() => null) : null;
    if (!body) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': types[file.slice(file.lastIndexOf('.'))] ?? 'application/octet-stream' }).end(body);
  });
  await new Promise((done) => server.listen(WEB_PORT, '127.0.0.1', done));
  const browser = await chromium.launch({ channel: 'msedge', args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  await page.addInitScript(qaInitScript());
  closeLoggers.push(attachPageLogs(page, join(reportsDir, 'console-web.log')));
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`);
  return { browser, page };
}

/** Nível de cada espectador no último plano do host: 1 = ligado direto nele. */
async function readTree(hostPage) {
  const plan = await hostPage.evaluate(() => window.__relayBot?.sentPlan ?? null);
  const hostId = await hostPage.evaluate(() => window.__relayBot?.peerId ?? '');
  const parents = new Map((plan?.hops ?? []).map((hop) => [hop.peerId, hop.parentId]));
  const depth = (peerId) => {
    let level = 1;
    for (let at = parents.get(peerId); at && at !== hostId && level < 20; at = parents.get(at)) level += 1;
    return level;
  };
  return { hostId, parents, depth };
}

/** Conexões que o host mantém agora, contadas pelo próprio app nativo. */
async function hostUploads(hostPage) {
  const paths = await hostPage.evaluate(() => window.__TAURI_INTERNALS__.invoke('native_viewer_paths'));
  return paths.length;
}

async function runIsolated() {
  const viewerIds = ISOLATED_PROFILES.filter((profile) => !DUAL_FPS[profile.id]).map((profile) => profile.id);
  console.log(`[relay-bot] modo isolado (host + ${viewerIds.join(' + ')}${WITH_WEB ? ' + web' : ''}, sinalização local)`);

  startSignalingServer();
  await sleep(1500);
  await launchApps(ISOLATED_PROFILES);

  const sessions = {};
  const closeLoggers = [];
  const savedByRole = makeSavedStore(ISOLATED_PROFILES.map((profile) => profile.id));
  await connectProfiles(ISOLATED_PROFILES, sessions, savedByRole, closeLoggers);
  const hostPage = sessions.host.page;

  try {
    await createRoom(hostPage);
    const roomCode = await readRoomCode(hostPage);
    console.log('[relay-bot] sala criada');
    maskRoom(roomCode);
    await ensureVoiceChannel(hostPage, 'host');
    if (DUAL) await joinExistingRoom(sessions.host2.page, 'qa-host2', roomCode);
    await startNativeShare(hostPage);
    if (DUAL) await startNativeShare(sessions.host2.page);

    if (WITH_WEB) {
      sessions.web = await openWebViewer(closeLoggers);
      viewerIds.push('web');
    }
    // Todos na sala primeiro; a live é pedida por todos ao mesmo tempo.
    await Promise.all(viewerIds.map(async (id) => {
      await joinExistingRoom(sessions[id].page, `qa-${id}`, roomCode);
      await joinVoiceChannelByName(sessions[id].page, 'Canal do qa-host', id);
    }));
    await Promise.all(viewerIds.map((id) => watchActiveLive(sessions[id].page)));
    await Promise.all(viewerIds.map((id) => waitUntilVideoLive(sessions[id].page, id)));
    if (DUAL) await Promise.all(viewerIds.map((id) => addOtherLive(sessions[id].page, id)));
  } catch (error) {
    await captureCrashScreenshots(sessions, ISOLATED_PROFILES);
    throw error;
  }

  const pages = Object.fromEntries(viewerIds.map((id) => [id, sessions[id].page]));
  const showGaps = (label, gaps) => console.log(
    `[relay-bot] ${label}: ${Object.entries(gaps).map(([id, gap]) => `${id}=${(gap / 1000).toFixed(1)}s`).join(' ')}`,
  );
  console.log(`[relay-bot] aguardando ${CONVERGE_MS / 1000}s para a árvore P2P convergir…`);
  const gaps = await longestFrameGaps(pages, CONVERGE_MS, 200);
  showGaps('maior intervalo sem quadros na formação da árvore', gaps);

  if (BLACKHOLE) {
    await Promise.all(Object.entries(pages).map(async ([id, page]) => {
      const started = Date.now();
      while (Date.now() - started < BLACKHOLE_RECOVERY_MS) {
        if (await videoFramesAdvancing(page)) return;
      }
      noteFailure(`plano B: ${id} sem quadros novos em ${BLACKHOLE_RECOVERY_MS / 1000}s com o relay bloqueado.`);
    }));
  } else {
    for (const [id, gap] of Object.entries(gaps)) {
      if (gap > MAX_FRAME_GAP_MS) noteFailure(`troca sem corte: ${id} ficou ${(gap / 1000).toFixed(1)}s sem quadros.`);
    }
    const peerIds = Object.fromEntries(await Promise.all(Object.entries(pages).map(async ([id, page]) =>
      [id, await page.evaluate(() => window.__relayBot?.peerId ?? '')])));
    const tree = await readTree(hostPage);
    const uploads = await hostUploads(hostPage);
    const levels = Object.entries(peerIds).map(([id, peerId]) => `${id}=${tree.depth(peerId)}`).join(' ');
    console.log(`[relay-bot] árvore estável: host com ${uploads} envio(s); nível ${levels}`);
    if (uploads > HOST_UPLOADS) noteFailure(`host com ${uploads} envios (máximo ${HOST_UPLOADS}).`);
    if (!Object.values(peerIds).some((peerId) => tree.depth(peerId) >= 2)) {
      noteFailure('nenhum espectador ficou atrás de um relay.');
    }
    await Promise.all(Object.entries(pages).map(async ([id, page]) => {
      if (!(await videoFramesAdvancing(page))) noteFailure(`${id}: vídeo parado após a convergência.`);
    }));
    if (DUAL) {
      const uploads2 = await hostUploads(sessions.host2.page);
      const tree2 = await readTree(sessions.host2.page);
      console.log(`[relay-bot] segunda live: host2 com ${uploads2} envio(s); nível ${Object.entries(peerIds).map(([id, peerId]) => `${id}=${tree2.depth(peerId)}`).join(' ')}`);
      // Cada app tem um nó só, o da primeira live: a segunda pode sair toda direta (um por pessoa, mais o outro host).
      if (uploads2 > viewerIds.length + 1) noteFailure(`host2 com ${uploads2} envios para ${viewerIds.length + 1} pessoas.`);
      await checkBothLives(pages);
    }
    if (STILL) await stillScreenKeepsTree(hostPage);
    if (KILL_RELAY) {
      await killRelayAndMeasure(pages, peerIds, tree, showGaps, sessions);
      if (DUAL) await checkBothLives(Object.fromEntries(Object.entries(pages).filter(([id]) => sessions[id])));
    }
  }

  await exportViewerArtifacts([
    { page: hostPage, saved: savedByRole.host, png: 'host.png', json: 'host-sender.json' },
  ]);
  await validateRelayHandshake();
  return { sessions, closeLoggers };
}

/** Põe no palco a live que ainda não está nele. */
async function addOtherLive(page, id) {
  // A aba some com o mouse parado: mexe o mouse sobre o palco para reexibir os controles.
  const { width, height } = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  await page.mouse.move(width / 2, height / 2);
  const tab = page.getByRole('button', { name: /^Abrir outras lives/ });
  await tab.waitFor({ state: 'visible', timeout: 30_000 });
  // Enquanto os controles estão ocultos, a aba fica com pointer-events: none.
  await page.waitForFunction(() => {
    const button = [...document.querySelectorAll('button')]
      .find((el) => el.getAttribute('aria-label')?.startsWith('Abrir outras lives'));
    return Boolean(button) && getComputedStyle(button).pointerEvents !== 'none';
  }, null, { timeout: 30_000 });
  await tab.click({ timeout: 30_000 });
  const region = page.getByRole('region', { name: 'Menu do palco' });
  await region.getByRole('button', { name: /^Assistir( a)? live( de .+)?$/ }).first().click({ timeout: 30_000 });
  await page.keyboard.press('Escape');
  console.log(`[relay-bot] ${id}: pôs a segunda live no palco`);
}

/** Quadros por segundo de cada vídeo que está andando na tela, do mais rápido ao mais lento. */
async function liveRates(page, windowMs = 6000) {
  return page.evaluate(async (ms) => {
    const read = () => new Map([...document.querySelectorAll('video')].map((video) => [video, video.getVideoPlaybackQuality().totalVideoFrames]));
    const before = read();
    const started = performance.now();
    await new Promise((done) => setTimeout(done, ms));
    const seconds = (performance.now() - started) / 1000;
    return [...read()].map(([video, frames]) => (frames - (before.get(video) ?? 0)) / seconds).filter((rate) => rate > 1).sort((a, b) => b - a);
  }, windowMs);
}

/** Cada espectador precisa ver as duas lives, cada uma no FPS dela: duas iguais são a mesma imagem. */
async function checkBothLives(pages) {
  await Promise.all(Object.entries(pages).map(async ([id, page]) => {
    const rates = await liveRates(page);
    const shown = rates.map((rate) => rate.toFixed(0)).join(' e ') || 'nada';
    console.log(`[relay-bot] duas lives: ${id} vê ${shown} FPS`);
    const middle = (DUAL_FPS.host + DUAL_FPS.host2) / 2;
    if (rates.length !== 2 || rates[0] <= middle || rates[1] >= middle) {
      noteFailure(`duas lives: ${id} vê ${shown} FPS (esperado uma de ${DUAL_FPS.host} e outra de ${DUAL_FPS.host2}).`);
    }
  }));
}

/** Tela parada: o encoder quase não manda quadros, e isso não pode parecer um pai morto. */
async function stillScreenKeepsTree(hostPage) {
  const after = Number(process.env.TELINHA_SYNTHETIC_STILL_AFTER_S || 0) * 1000;
  await sleep(Math.max(0, after - CONVERGE_MS) + 5_000);
  const treeKey = async () => JSON.stringify([...(await readTree(hostPage)).parents].sort());
  let last = await treeKey();
  let changes = 0;
  let maxUploads = 0;
  for (let i = 0; i < 40; i += 1) {
    await sleep(1000);
    const now = await treeKey();
    if (now !== last) changes += 1;
    last = now;
    maxUploads = Math.max(maxUploads, await hostUploads(hostPage));
  }
  console.log(`[relay-bot] tela parada por 40s: ${changes} troca(s) na árvore, até ${maxUploads} envio(s) no host`);
  if (changes > 0) noteFailure(`tela parada: a árvore mudou ${changes} vez(es) sem ninguém entrar nem sair.`);
  if (maxUploads > HOST_UPLOADS) noteFailure(`tela parada: host chegou a ${maxUploads} envios.`);
}

/** Suspende o processo do app: o nó para de repassar e a sinalização dele segue aberta. */
function freezeProcess(pid) {
  const script = `$t = Add-Type -PassThru -Name Nt -Namespace Qa -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h);'; exit $t::NtSuspendProcess((Get-Process -Id ${pid}).Handle)`;
  const { status } = spawnSync('powershell', ['-NoProfile', '-Command', script], { stdio: 'ignore' });
  if (status !== 0) noteFailure(`caos: não foi possível congelar o processo ${pid}.`);
}

/** Caos: encerra na marra o app do nó com mais filhos e mede a tela de quem ficou. */
async function killRelayAndMeasure(pages, peerIds, tree, showGaps, sessions) {
  const childrenOf = (peerId) => Object.keys(peerIds).filter((id) => tree.parents.get(peerIds[id]) === peerId);
  const victim = Object.keys(peerIds)
    .filter((id) => id !== 'web' && tree.depth(peerIds[id]) === 1)
    .sort((a, b) => childrenOf(peerIds[b]).length - childrenOf(peerIds[a]).length)[0];
  const orphans = victim ? childrenOf(peerIds[victim]) : [];
  if (orphans.length === 0) {
    noteFailure('caos: nenhum nó ligado ao host tinha filhos para testar.');
    return;
  }
  const others = Object.fromEntries(Object.entries(pages).filter(([id]) => id !== victim));
  console.log(`[relay-bot] caos: ${KILL_RELAY === 'freeze' ? 'congelando' : 'matando'} ${victim}, que alimenta ${orphans.join(' e ')}`);
  const measuring = longestFrameGaps(others, 15_000, 100);
  await sleep(1000);
  expectedExits.add(victim);
  if (KILL_RELAY === 'freeze') freezeProcess(desktopPids.get(victim));
  else spawnSync('taskkill', ['/pid', String(desktopPids.get(victim)), '/f', '/t'], { stdio: 'ignore' });
  const gaps = await measuring;
  delete sessions[victim];
  showGaps('caos: maior intervalo sem quadros', gaps);
  for (const [id, gap] of Object.entries(gaps)) {
    if (gap > REPARENT_MS) noteFailure(`caos: ${id} ficou ${(gap / 1000).toFixed(1)}s sem quadros.`);
  }
  await Promise.all(Object.entries(others).map(async ([id, page]) => {
    if (!(await videoFramesAdvancing(page))) noteFailure(`caos: ${id} terminou com o vídeo parado.`);
  }));
}

async function runExternal(roomCode) {
  console.log('[relay-bot] modo sala externa (p1 + p2 + p3, sinalização do build)');
  maskRoom(roomCode);

  await launchApps(EXTERNAL_PROFILES);

  const sessions = {};
  const closeLoggers = [];
  const savedByRole = makeSavedStore(['p1', 'p2', 'p3']);

  await connectProfiles(EXTERNAL_PROFILES, sessions, savedByRole, closeLoggers);

  const p1Page = sessions.p1.page;
  const p2Page = sessions.p2.page;
  const p3Page = sessions.p3.page;

  try {
    await joinExistingRoom(p1Page, 'qa-p1', roomCode);
    await watchActiveLive(p1Page);
    await waitUntilVideoLive(p1Page, 'p1');

    await joinExistingRoom(p2Page, 'qa-p2', roomCode);
    await watchActiveLive(p2Page);
    await waitUntilVideoLive(p2Page, 'p2');

    await joinExistingRoom(p3Page, 'qa-p3', roomCode);
    await watchActiveLive(p3Page);
    await waitUntilVideoLive(p3Page, 'p3');
  } catch (error) {
    await captureCrashScreenshots(sessions, EXTERNAL_PROFILES);
    throw error;
  }

  console.log(`[relay-bot] aguardando ${CONVERGE_MS / 1000}s para a árvore P2P convergir…`);
  await sleep(CONVERGE_MS);

  for (const [id, page] of [['p1', p1Page], ['p2', p2Page], ['p3', p3Page]]) {
    if (!(await videoIsLive(page))) {
      noteFailure(`${id}: vídeo não está vivo (readyState >= 2 e videoWidth > 0).`);
    }
  }

  const relayP2 = await hasAiRelayIndicator(p2Page);
  const relayP3 = await hasAiRelayIndicator(p3Page);
  if (!relayP2 && !relayP3) {
    noteFailure('Nenhum nó filho (p2 ou p3) exibe "Via Nó Relay IA" — árvore P2P não ativou.');
  }

  await exportViewerArtifacts([
    { page: p1Page, saved: savedByRole.p1, png: 'p1.png', json: 'p1-receiver.json', optional: true },
    { page: p2Page, saved: savedByRole.p2, png: 'p2.png', json: 'p2-receiver.json', optional: true },
    { page: p3Page, saved: savedByRole.p3, png: 'p3.png', json: 'p3-receiver.json', optional: true },
  ]);

  return { sessions, closeLoggers };
}

const exists = (path) => access(path).then(() => true, () => false);

async function openRoleApp(id, extraEnv) {
  const profile = { id, cdp: ROLE_CDP, log: `console-${id}.log` };
  const sessions = {};
  const closeLoggers = [];
  launchDesktop(id, profile.cdp, extraEnv);
  await connectProfiles([profile], sessions, makeSavedStore([id]), closeLoggers);
  return { profile, sessions, closeLoggers, page: sessions[id].page };
}

/** Relay com filho no plano que o host publicou por último, ou null. */
async function demoteRelay(page) {
  return page.evaluate(async () => {
    const plan = window.__relayBot?.sentPlan;
    const relay = plan?.primaryRelayId;
    if (!relay || !(plan.hops ?? []).some((hop) => hop.parentId === relay)) return null;
    for (let i = 0; i < 300; i += 1) {
      await window.__TAURI_INTERNALS__.invoke('update_peer_telemetry', {
        telemetry: {
          peerId: relay, rttMs: 5000, jitterMs: 500, loss: 1, uploadKbps: 25000, cpuPercent: 10,
          isDesktop: true, activeChildren: 0, isDesktopRelayCapable: true,
        },
      });
    }
    return relay;
  });
}

async function runHostRole() {
  console.log('[relay-bot] papel host (máquina própria, sinalização do build)');
  await rm(STOP_FILE, { force: true });
  const { profile, sessions, closeLoggers, page } = await openRoleApp('host', { TELINHA_SYNTHETIC_HOST: '1' });
  try {
    await createRoom(page);
    const code = await readRoomCode(page);
    roomToRedact = code;
    if (process.env.GITHUB_ACTIONS) maskRoom(code);
    await ensureVoiceChannel(page, 'host');
    await startNativeShare(page);
    // Só entrega o código com a live no ar.
    await mkdir(dirname(ROOM_FILE), { recursive: true });
    await writeFile(join(dirname(ROOM_FILE), 'vivo'), String(Date.now()), 'utf8');
    await writeFile(ROOM_FILE, code, 'utf8');
  } catch (error) {
    await captureCrashScreenshots(sessions, [profile]);
    throw error;
  }
  const deadline = Date.now() + HOST_MS;
  let relayAt = 0;
  let demoted = false;
  while (Date.now() < deadline && !(await exists(STOP_FILE))) {
    // Sinal de vida para a etapa seguinte da esteira.
    await writeFile(join(dirname(ROOM_FILE), 'vivo'), String(Date.now()), 'utf8');
    if (DEMOTE_MS && !demoted) {
      const active = await page.evaluate(() => {
        const plan = window.__relayBot?.sentPlan;
        return !!plan?.primaryRelayId && (plan.hops ?? []).some((hop) => hop.parentId === plan.primaryRelayId);
      });
      if (!active) relayAt = 0;
      else if (!relayAt) relayAt = Date.now();
      else if (Date.now() - relayAt >= DEMOTE_MS) {
        demoted = !!(await demoteRelay(page));
        if (demoted) console.log(`[relay-bot] host: relay piorado de propósito às ${new Date().toISOString().slice(11, 23)}`);
      }
    }
    await sleep(2000);
  }
  console.log('[relay-bot] host: encerrando a live');
  const telemetry = await page.evaluate(() => window.__relayBot?.telemetry ?? []).catch(() => []);
  await writeFile(join(reportsDir, 'host-telemetry.json'), JSON.stringify(telemetry), 'utf8');
  return { sessions, closeLoggers };
}

/** Sai da live pela lista lateral, espera e volta. Devolve em quanto tempo o vídeo andou de novo. */
async function leaveAndReturn(page) {
  const stamp = () => new Date().toISOString().slice(11, 23);
  const left = await page.evaluate(() => {
    const target = [...document.querySelectorAll('button')]
      .find((button) => /^(Deixar de assistir|Parar de assistir|Fechar transmissão$)/.test(button.getAttribute('aria-label') ?? button.textContent?.trim() ?? ''));
    target?.click();
    return !!target;
  });
  if (!left) {
    const labels = await page.evaluate(() => [...document.querySelectorAll('button')].map((button) => button.getAttribute('aria-label') ?? button.textContent?.trim()));
    throw new Error(`botão de deixar de assistir não encontrado: ${labels.slice(0, 12).join(' | ')}`);
  }
  console.log(`[relay-bot] ${BOT_ID}: saiu da live às ${stamp()}`);
  await sleep(REWATCH_AWAY_MS);
  if (await videoIsLive(page)) console.log(`[relay-bot] ${BOT_ID}: ainda há vídeo na tela depois de sair`);
  await watchActiveLive(page);
  const back = Date.now();
  console.log(`[relay-bot] ${BOT_ID}: voltou à live às ${stamp()}`);
  while (Date.now() - back < 45_000) {
    if ((await videoIsLive(page)) && (await videoFramesAdvancing(page, 500))) {
      console.log(`[relay-bot] ${BOT_ID}: vídeo de volta em ${((Date.now() - back) / 1000).toFixed(1)}s`);
      return Date.now() - back;
    }
    await sleep(250);
  }
  console.log(`[relay-bot] ${BOT_ID}: SEM VÍDEO 45s depois de voltar`);
  return null;
}

async function runViewerRole(roomCode) {
  if (!roomCode) throw new Error('RELAY_BOT_ROLE=viewer exige RELAY_BOT_SALA.');
  if (!/^p[234]$/.test(BOT_ID)) throw new Error('RELAY_BOT_ID precisa ser p2, p3 ou p4.');
  roomToRedact = roomCode;
  if (process.env.GITHUB_ACTIONS) maskRoom(roomCode);
  const { profile, sessions, closeLoggers, page } = await openRoleApp(BOT_ID, {});
  const result = { id: BOT_ID, peerId: null, joined: false, askedLive: false, firstVideoMs: null, maxGapMs: null, liveAtEnd: null, watchMs: WATCH_MS, plans: [], error: null };
  try {
    await joinExistingRoom(page, `qa-${BOT_ID}`, roomCode);
    result.joined = true;
    const asked = Date.now();
    await watchActiveLive(page);
    result.askedLive = true;
    await waitUntilVideoLive(page, BOT_ID);
    result.firstVideoMs = Date.now() - asked;
    if (REWATCH_MS) {
      await sleep(REWATCH_MS);
      result.rewatchMs = await leaveAndReturn(page);
    }
    const gaps = await longestFrameGaps({ [BOT_ID]: page }, WATCH_MS);
    result.maxGapMs = gaps[BOT_ID];
    result.liveAtEnd = await videoFramesAdvancing(page);
    console.log(`[relay-bot] ${BOT_ID}: maior intervalo sem quadros ${(result.maxGapMs / 1000).toFixed(1)}s`);
    await saveScreenshot(page, `${BOT_ID}.png`).catch(() => {});
  } catch (error) {
    // O relatório decide o veredito; aqui só fica registrado o que houve.
    result.error = error instanceof Error ? error.message.split('\n')[0] : String(error);
    console.error(`[relay-bot] ${BOT_ID}: ${result.error}`);
    await captureCrashScreenshots(sessions, [profile]);
  }
  const bot = await page.evaluate(() => ({ peerId: window.__relayBot?.peerId, plans: window.__relayBot?.plans })).catch(() => null);
  result.peerId = bot?.peerId || null;
  result.plans = bot?.plans ?? [];
  await writeFile(join(reportsDir, `result-${BOT_ID}.json`), JSON.stringify(result, null, 2), 'utf8');
  // Continua na sala: se este for o relay, sair agora cortaria quem ainda está medindo.
  await sleep(LINGER_MS);
  if (!result.joined) noteFailure(`${BOT_ID} não entrou na sala: ${result.error}`);
  return { sessions, closeLoggers };
}

/** Os artefatos do repositório são públicos: tira o código da sala dos textos. */
let roomToRedact = '';
async function redactReports() {
  if (!roomToRedact) return;
  const code = new RegExp(`${roomToRedact.slice(0, 3)}-?${roomToRedact.slice(3)}`, 'gi');
  for (const name of await readdir(reportsDir)) {
    if (!/\.(log|json|txt)$/.test(name)) continue;
    const file = join(reportsDir, name);
    try {
      const text = await readFile(file, 'utf8');
      const clean = text.replace(code, '******');
      if (clean !== text) await writeFile(file, clean, 'utf8');
    } catch (error) {
      // Sem limpeza garantida o arquivo não pode ser publicado.
      console.error(`[relay-bot] ${name}: descartado, não deu para limpar (${error?.code ?? error})`);
      await rm(file, { force: true }).catch(() => {});
    }
  }
}

async function shutdown(sessions, closeLoggers, crashPages = []) {
  shuttingDown = true;
  for (const [index, page] of crashPages.entries()) {
    if (!page || page.isClosed()) continue;
    await saveScreenshot(page, `crash-${index}.png`).catch(() => {});
  }
  for (const close of closeLoggers) close();
  for (const session of Object.values(sessions)) {
    await withTimeout(Promise.resolve(session.browser?.close()), 5000, 'fechar navegador').catch(() => {});
  }
  for (const child of children) {
    if (!child.killed) {
      try {
        if (child.pid && process.platform === 'win32') {
          // Síncrono: o bot sai logo em seguida e os apps (detached) ficariam abertos.
          spawnSync('taskkill', ['/pid', String(child.pid), '/f', '/t'], { stdio: 'ignore' });
        } else {
          child.kill('SIGTERM');
        }
      } catch {
        // ignore
      }
    }
  }
}

async function main() {
  const runStartedAt = new Date();
  const runId = runStartedAt.toISOString().replace(/[:.]/g, '-');
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('Uso: node scripts/viewer-bot/relay-bot.mjs [--sala CODIGO]');
    console.log('  RELAY_BOT_SALA ou --sala: sala externa sem senha; vazio = isolado no runner.');
    return;
  }

  // Nada na esteira pode segurar o job até o timeout do workflow (35 min).
  const hardMs = Number(process.env.RELAY_BOT_HARD_MS || 15 * 60_000);
  setTimeout(() => {
    console.error(`[relay-bot] FALHA: tempo total esgotado (${hardMs / 60_000} min); encerrando.`);
    for (const child of children) {
      try {
        if (child.pid && process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(child.pid), '/f', '/t'], { stdio: 'ignore' });
        } else {
          child.kill('SIGKILL');
        }
      } catch {
        // ignore
      }
    }
    setTimeout(() => process.exit(1), 2000);
  }, hardMs).unref();

  const externalRoom = resolveRoomCode(args.sala);
  if (ROLE && ROLE !== 'host' && ROLE !== 'viewer') throw new Error('RELAY_BOT_ROLE precisa ser host ou viewer.');
  const roleId = ROLE === 'host' ? 'host' : BOT_ID;
  const profiles = ROLE
    ? [{ id: roleId, cdp: ROLE_CDP, log: `console-${roleId}.log` }]
    : externalRoom ? EXTERNAL_PROFILES : ISOLATED_PROFILES;
  const summaryPath = join(reportsDir, 'relay-bot-summary.txt');
  const runMode = ROLE ? `papel ${roleId}` : externalRoom ? `external room ${externalRoom}` : `isolated host+${VIEWERS}`;

  await mkdir(reportsDir, { recursive: true });
  // Não deixa um FAIL antigo parecer o resultado desta execução.
  await rm(summaryPath, { force: true });
  await writeFile(
    summaryPath,
    [
      'Status: RUNNING',
      `Run ID: ${runId}`,
      `Started (UTC): ${runStartedAt.toISOString()}`,
      `Mode: ${runMode}`,
    ].join('\n') + '\n',
    'utf8',
  );

  for (const profile of profiles) {
    await writeFile(join(reportsDir, profile.log), '', 'utf8');
    const rustLog = RUST_PROCESS_LOG[profile.id] ?? `rust-${profile.id}.log`;
    await writeFile(join(reportsDir, rustLog), '', 'utf8');
  }

  let sessions = {};
  let closeLoggers = [];
  let crashPages = [];

  try {
    if (ROLE === 'host') {
      ({ sessions, closeLoggers } = await runHostRole());
    } else if (ROLE === 'viewer') {
      ({ sessions, closeLoggers } = await runViewerRole(externalRoom));
    } else if (externalRoom) {
      ({ sessions, closeLoggers } = await runExternal(externalRoom));
    } else {
      ({ sessions, closeLoggers } = await runIsolated());
    }
  } catch (error) {
    if (error instanceof Error && error.stack) console.error(error.stack);
    noteFailure(error instanceof Error ? error.message : String(error));
    await captureCrashScreenshots(sessions, profiles);
    crashPages = Object.values(sessions).map((s) => s.page).filter(Boolean);
  } finally {
    await shutdown(sessions, closeLoggers, crashPages);
  }

  const finishedAt = new Date();
  const summaryLines = [
    `Status: ${failures.length > 0 ? 'FAIL' : 'PASS'}`,
    `Run ID: ${runId}`,
    `Started (UTC): ${runStartedAt.toISOString()}`,
    `Finished (UTC): ${finishedAt.toISOString()}`,
    `Duration (s): ${((finishedAt.getTime() - runStartedAt.getTime()) / 1000).toFixed(1)}`,
    `Mode: ${runMode}`,
    '',
    ...(failures.length > 0 ? failures : [ROLE ? 'Papel concluído; o veredito sai no relay-report.' : 'Fase 3b validada com sucesso.']),
  ];
  await writeFile(summaryPath, summaryLines.join('\n') + '\n', 'utf8');
  if (ROLE) {
    await sleep(500);
    await redactReports();
  }

  if (failures.length > 0) {
    console.error('\n[relay-bot] Resumo das falhas:');
    for (const item of failures) console.error(`  - ${item}`);
    process.exit(1);
  }
  console.log(ROLE ? `[relay-bot] papel ${roleId} concluído.` : '[relay-bot] Fase 3b validada com sucesso.');
  // Sem isso o Node espera handles abertos (sockets CDP, pipes dos filhos) e o job fica parado.
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});