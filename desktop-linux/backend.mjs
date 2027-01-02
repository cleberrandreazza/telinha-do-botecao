// Ponte com o processo filho do Rust (`<binário> --electron-bridge`).
// Protocolo: uma mensagem JSON por linha; só linhas com prefixo "@telinha " valem.
import { spawn as nodeSpawn } from 'node:child_process';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_BACKEND_PATH = path.resolve(__dirname, '../src-tauri/target/debug/telinha-do-botecao');
export const PREFIX = '@telinha ';

function decodeBytes(value) {
  if (Array.isArray(value)) return value.map(decodeBytes);
  if (!value || typeof value !== 'object') return value;
  if (typeof value.$bytes === 'string' && Object.keys(value).length === 1) {
    const buffer = Buffer.from(value.$bytes, 'base64');
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }
  const out = {};
  for (const [key, item] of Object.entries(value)) out[key] = decodeBytes(item);
  return out;
}

export function createBackend(options = {}) {
  const {
    binaryPath = process.env.TELINHA_BACKEND || DEFAULT_BACKEND_PATH,
    spawnImpl = nodeSpawn,
    shutdownTimeoutMs = 5000,
    readyTimeoutMs = 20000,
    onEvent = () => {},
    stderr = process.stderr,
  } = options;

  let child = null;
  let ready = false;
  let dead = false;
  let closing = false;
  let readyTimer = null;
  let buffer = '';
  // Um acento pode chegar cortado entre dois blocos.
  const decoder = new StringDecoder('utf8');
  let nextId = 1;
  const pending = new Map();
  const queue = [];

  const deadError = () => new Error('O processo de backend do Telinha não está disponível.');

  function failAll(message) {
    const error = new Error(message);
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
    queue.length = 0;
  }

  function handleLine(line) {
    const clean = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (!clean.startsWith(PREFIX)) return;
    let message;
    try {
      message = JSON.parse(clean.slice(PREFIX.length));
    } catch {
      return;
    }
    if (!message || typeof message !== 'object') return;
    if (message.type === 'ready') {
      ready = true;
      clearTimeout(readyTimer);
      for (const msg of queue.splice(0)) write(msg);
      return;
    }
    if (message.type === 'response') {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      if (message.ok === true) entry.resolve(decodeBytes(message.value === undefined ? null : message.value));
      else {
        const raw = message.error ?? 'Erro no backend.';
        const error = new Error(typeof raw === 'string' ? raw : JSON.stringify(raw));
        // O Tauri rejeita com o valor original do comando, não com um Error.
        error.commandError = raw;
        entry.reject(error);
      }
      return;
    }
    if (message.type === 'event' && typeof message.event === 'string') {
      onEvent(message.event, decodeBytes(message.payload));
    }
  }

  function onData(chunk) {
    buffer += decoder.write(chunk);
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      handleLine(line);
      index = buffer.indexOf('\n');
    }
  }

  function onChildGone() {
    if (dead) return;
    dead = true;
    ready = false;
    clearTimeout(readyTimer);
    failAll(closing
      ? 'O backend do Telinha foi encerrado.'
      : 'O processo de backend do Telinha encerrou inesperadamente.');
  }

  function write(message) {
    const entry = pending.get(message.id);
    try {
      child.stdin.write(JSON.stringify(message) + '\n');
    } catch {
      pending.delete(message.id);
      entry?.reject(deadError());
    }
  }

  function start() {
    if (child) return;
    try {
      child = spawnImpl(binaryPath, ['--electron-bridge'], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      dead = true;
      return;
    }
    child.stdout.on('data', onData);
    child.stderr?.on('data', (chunk) => stderr.write(chunk));
    child.on('error', () => onChildGone());
    child.on('exit', () => onChildGone());
    child.stdin.on('error', () => {});
    // Sem o aviso de pronto, os pedidos ficariam na fila para sempre.
    readyTimer = setTimeout(() => {
      onChildGone();
      try { child.kill('SIGTERM'); } catch { /* já saiu */ }
    }, readyTimeoutMs);
    readyTimer.unref?.();
  }

  function invoke(cmd, args = {}) {
    if (dead || closing) return Promise.reject(deadError());
    if (!child) start();
    if (dead) return Promise.reject(deadError());
    const id = nextId++;
    const message = { id, cmd, args };
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      if (ready) write(message);
      else queue.push(message);
    });
  }

  function shutdown() {
    if (!child || dead) {
      closing = true;
      return Promise.resolve();
    }
    closing = true;
    failAll('O backend do Telinha foi encerrado.');
    return new Promise((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch { /* já saiu */ }
        finish();
      }, shutdownTimeoutMs);
      child.once('exit', finish);
      try { child.stdin.end(); } catch { finish(); }
    });
  }

  return { start, invoke, shutdown };
}
