// Prova de abertura: sobe o app instalado e confere, pela porta de depuração, que a interface
// carregou, que a ponte com o Rust responde e que um segundo clique (link telinha://) não abre
// outra janela, e que fechar encerra tudo. Não fala com o servidor oficial.
// Uso: node desktop-linux/smoke.mjs <executável>
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const exe = process.argv[2];
if (!exe) throw new Error('Informe o executável do app.');
const PORT = 9333;
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'telinha-smoke-'));
const env = { ...process.env };
for (const name of ['CONFIG', 'DATA', 'CACHE']) env[`XDG_${name}_HOME`] = path.join(home, name.toLowerCase());
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function launch(...extra) {
  const child = spawn(exe, [
    `--user-data-dir=${path.join(home, 'perfil')}`,
    '--host-resolver-rules=MAP *.onrender.com ~NOTFOUND',
    ...extra,
  ], { env, stdio: ['ignore', 'inherit', 'inherit'], detached: true });
  child.done = new Promise((resolve) => {
    child.on('exit', (code) => resolve(code));
    child.on('error', (error) => { console.error(error.message); resolve(-1); });
  });
  return child;
}

/** Processos desta prova: os que herdaram a pasta de dados dela. */
function ownProcesses() {
  return fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid).filter((pid) => {
    try {
      return fs.readFileSync(`/proc/${pid}/environ`, 'utf8').includes(`XDG_DATA_HOME=${path.join(home, 'data')}`)
        && !/\) [ZX] /.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'));
    } catch {
      return false;
    }
  }).map(Number);
}

const pages = async () => (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).filter((item) => item.type === 'page');

async function evaluate(page, expression) {
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('a janela não respondeu')), 10_000);
      socket.onerror = () => reject(new Error('sem conexão com a janela'));
      socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      socket.onmessage = (event) => {
        clearTimeout(timer);
        resolve(JSON.parse(event.data).result?.result?.value);
      };
    });
  } finally {
    socket.close();
  }
}

// O comando recusa este endereço: a mensagem prova que o pedido foi e voltou do Rust.
const PROBE = `(async () => ({
  titulo: document.title,
  botoes: document.querySelectorAll('button').length,
  som: Boolean(window.__telinha_system_audio),
  rust: await window.__TAURI_INTERNALS__.invoke('embedded_subtitles_open', { source: 'teste' }).then(() => 'aceitou', String),
}))()`;

const app = launch(`--remote-debugging-port=${PORT}`);
let failure = null;
try {
  let state = null;
  for (let attempt = 0; attempt < 40 && !(state?.botoes > 0); attempt += 1) {
    // Código 0: na NVIDIA o app se reabre uma vez, com outro pid.
    if (app.exitCode) throw new Error(`o app fechou sozinho (código ${app.exitCode})`);
    await sleep(1000);
    state = await pages().then(([page]) => page && evaluate(page, PROBE)).catch((error) => ({ erro: error.message }));
  }
  console.log(state);
  if (!(state?.botoes > 0) || !/Telinha/.test(state.titulo)) throw new Error('a interface não carregou');
  if (!state.som) throw new Error('a ponte do som do PC não existe');
  if (!/gateway local/.test(state.rust)) throw new Error(`o Rust não respondeu como esperado: ${state.rust}`);

  const before = (await pages()).length;
  const code = await Promise.race([launch('telinha://join/ABC234').done, sleep(15_000).then(() => 'preso')]);
  if (code !== 0) throw new Error(`o link telinha:// deveria ir para o app aberto (resultado: ${code})`);
  if ((await pages()).length !== before) throw new Error('o link telinha:// abriu outra janela');
  console.log('link telinha:// entregue ao app aberto');
} catch (error) {
  failure = error;
} finally {
  const [page] = await pages().catch(() => []);
  if (page) await evaluate(page, 'window.close()').catch(() => undefined);
  let left = [];
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await sleep(500);
    left = ownProcesses();
    if (left.length === 0) break;
  }
  if (left.length > 0) {
    failure ??= new Error(`sobraram ${left.length} processos depois de fechar`);
    for (const pid of left) try { process.kill(pid, 'SIGKILL'); } catch { /* já saiu */ }
    await sleep(500);
  }
  fs.rmSync(home, { recursive: true, force: true });
}
if (failure) {
  console.error('FALHOU:', failure.message);
  process.exit(1);
}
console.log('ABRIU');
