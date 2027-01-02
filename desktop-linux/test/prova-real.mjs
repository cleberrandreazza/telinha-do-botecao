// Prova real: Electron + web/dist + backend falso em Node + ?mock. Limite de 40 s.
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, '..');
const cacheRoot = path.join(os.homedir(), '.cache', 'telinha-linux-shell');
fs.mkdirSync(cacheRoot, { recursive: true });
const userData = fs.mkdtempSync(path.join(cacheRoot, 'prova-'));
const fakeBackend = path.join(__dirname, 'fake-backend.mjs');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let child = null;
const deadline = setTimeout(() => {
  console.error('FALHA: tempo limite de 40 s');
  try { child?.kill('SIGKILL'); } catch { /* já saiu */ }
  cleanup();
  process.exit(2);
}, 40000);
deadline.unref();

function cleanup() {
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* já apagado */ }
}

async function main() {
  const port = await freePort();
  const stderrChunks = [];
  const env = { ...process.env, TELINHA_BACKEND: fakeBackend, TELINHA_START_QUERY: '?mock' };
  delete env.ELECTRON_RUN_AS_NODE;
  child = spawn(electronPath, [
    '.',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userData}`,
    // Garante que a prova não toque no servidor de produção (TURN).
    '--host-resolver-rules=MAP telinha-do-botecao.onrender.com ~NOTFOUND',
  ], {
    cwd: appDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (chunk) => stderrChunks.push(chunk.toString()));
  child.stdout.on('data', () => {});

  let target = null;
  for (let i = 0; i < 100 && !target; i += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await response.json();
      target = list.find((item) => item.type === 'page' && String(item.url).startsWith('telinha-app://tauri.localhost/'));
    } catch { /* ainda subindo */ }
    if (!target) await sleep(150);
  }
  if (!target) throw new Error(`página não abriu; stderr: ${stderrChunks.join('').slice(-800)}`);

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let nextId = 1;
  const waiting = new Map();
  const pageErrors = [];
  const networkNotes = [];
  const eventWaiters = new Map();
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && waiting.has(msg.id)) {
      const { resolve, reject } = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      pageErrors.push(`exception: ${msg.params?.exceptionDetails?.text || 'sem texto'}`);
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      const text = (msg.params.args || []).map((arg) => arg.value ?? arg.description ?? '').join(' ');
      pageErrors.push(`console.error: ${text}`);
    }
    if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
      // Falha de rede do Chromium (ex.: TURN bloqueado na prova) não é exceção da página.
      networkNotes.push(msg.params.entry.text);
    }
    const waiters = eventWaiters.get(msg.method);
    if (waiters?.length) waiters.shift()(msg.params);
  });

  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const waitEvent = (method) => new Promise((resolve) => {
    const list = eventWaiters.get(method) || [];
    list.push(resolve);
    eventWaiters.set(method, list);
  });

  await call('Runtime.enable');
  await call('Log.enable');
  await call('Page.enable');
  const loaded = waitEvent('Page.loadEventFired');
  await call('Page.reload', { ignoreCache: true });
  await Promise.race([loaded, sleep(10000)]);

  const expression = `(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    for (let i = 0; i < 100; i++) {
      if (document.querySelector('#root')?.childElementCount > 0) break;
      await wait(100);
    }
    await wait(400);
    const internals = window.__TAURI_INTERNALS__;
    const hasInternals = typeof internals === 'object' && typeof internals.invoke === 'function';
    const echo = await internals.invoke('prova_echo', { n: 7 });
    await internals.invoke('plugin:window|minimize', { label: 'main' });
    await wait(250);
    const minimized = await internals.invoke('plugin:window|is_minimized', { label: 'main' });
    await internals.invoke('plugin:window|unminimize', { label: 'main' });
    const root = document.querySelector('#root');
    return {
      href: location.href,
      rootChildren: root ? root.childElementCount : 0,
      rootText: root ? (root.textContent || '').trim().slice(0, 60) : '',
      hasInternals,
      label: internals?.metadata?.currentWindow?.label,
      echo,
      minimized,
    };
  })()`;
  const evaluated = await call('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  const result = evaluated?.result?.value;
  if (!result) throw new Error(`avaliação falhou: ${JSON.stringify(evaluated)}`);

  const checks = [
    ['#root tem conteúdo', result.rootChildren > 0, `filhos=${result.rootChildren} texto="${result.rootText}"`],
    ['window.__TAURI_INTERNALS__ existe', result.hasInternals && result.label === 'main', `label=${result.label}`],
    ['invoke ao backend falso responde', result.echo?.cmd === 'prova_echo' && result.echo?.args?.n === 7, JSON.stringify(result.echo)],
    ['minimize funciona', result.minimized === true, `is_minimized=${result.minimized}`],
    ['sem erro não tratado no console', pageErrors.length === 0, pageErrors.join(' | ') || 'nenhum'],
  ];
  let failed = false;
  console.log(`URL: ${result.href}`);
  for (const [name, ok, detail] of checks) {
    console.log(`${ok ? 'OK' : 'FALHA'} - ${name}: ${detail}`);
    if (!ok) failed = true;
  }
  if (networkNotes.length) console.log(`Rede (bloqueada/esperada): ${networkNotes.join(' | ')}`);
  if (failed) {
    console.error(`stderr do Electron: ${stderrChunks.join('').slice(-1000)}`);
  }

  try {
    await call('Runtime.evaluate', { expression: `window.__TAURI_INTERNALS__.invoke('exit_application')` });
  } catch { /* pode encerrar antes de responder */ }
  ws.close();
  await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, 3000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
  });
  return failed ? 1 : 0;
}

main().then((code) => {
  clearTimeout(deadline);
  cleanup();
  process.exit(code);
}).catch((error) => {
  clearTimeout(deadline);
  try { child?.kill('SIGKILL'); } catch { /* já saiu */ }
  cleanup();
  console.error('FALHA:', error?.message || error);
  process.exit(1);
});
