/**
 * Espectador-robô para uma sala DESCARTÁVEL e sem senha.
 * Não aponte para uma sala em uso. O JSON cai em reports/ e, no GitHub Actions
 * de um repositório público, fica 7 dias como artefato. O código da sala é
 * mascarado no log (::add-mask::). Este script não envia senha.
 *
 * Uso local, depois de `npm ci --prefix scripts/viewer-bot`:
 *   node scripts/viewer-bot/viewer-bot.mjs --sala AB234C --viewers 1 --minutos 2
 * No Actions a sala, os espectadores e os minutos chegam por VIEWER_BOT_SALA,
 * VIEWER_BOT_VIEWERS e VIEWER_BOT_MINUTOS, para não irem na linha de comando.
 *
 * Seletores por texto:
 * - "Seu apelido"
 * - "Entrar na Sala"
 * - "Sair"
 * - "Ativar áudio"
 * - "Fechar aviso do app desktop"
 * - "Continuar pelo navegador (máx. 720p)"
 * - /Estatísticas da transmissão/
 * - "Exportar JSON"
 * - "Player da live assistida"
 * - "Nenhuma transmissao ativa no momento"
 *
 * Chromium: --headless=new, --autoplay-policy=no-user-gesture-required,
 * --disable-dev-shm-usage. Cada contexto usa acceptDownloads: true.
 */

import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOM_ALPHABET = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
const DEFAULT_ORIGIN = 'https://telinha-do-botecao.vercel.app';
const EXPORT_EVERY_MS = 5 * 60 * 1000;
const LIVE_WAIT_MS = 90_000;
const JOIN_WAIT_MS = 30_000;
const END_GRACE_MS = 8_000;
const MAX_MINUTES = 60;
const FORBIDDEN = new Set(['--password', '--senha', '--senha-sala', '--ticket']);

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const reportsDir = join(repoRoot, 'reports');

function usage() {
  return [
    'Uso: node scripts/viewer-bot/viewer-bot.mjs --sala <CODIGO> --viewers <1-3> --minutos <1-60>',
    'Sala descartável e sem senha. O bot não aceita --senha nem --password.',
    'Exporta o diagnóstico a cada 5 minutos, no fim do tempo e quando a transmissão encerra.',
  ].join('\n');
}

function parseArgs(argv) {
  const fromEnv = argv.length === 0;
  const args = {
    sala: '',
    viewers: undefined,
    minutos: undefined,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (FORBIDDEN.has(arg)) {
      throw new Error('O espectador-robô não entra em sala com senha. Use uma sala descartável e aberta.');
    }
    const next = argv[i + 1];
    if (arg === '--sala') { args.sala = String(next || ''); i += 1; }
    else if (arg === '--viewers') { args.viewers = Number(next); i += 1; }
    else if (arg === '--minutos') { args.minutos = Number(next); i += 1; }
    else if (arg === '--help' || arg === '-h') args.help = true;
    else throw new Error(`Argumento desconhecido: ${arg}\n${usage()}`);
  }
  if (!args.sala && process.env.VIEWER_BOT_SALA) args.sala = process.env.VIEWER_BOT_SALA;
  if (args.viewers === undefined && process.env.VIEWER_BOT_VIEWERS) args.viewers = Number(process.env.VIEWER_BOT_VIEWERS);
  if (args.minutos === undefined && process.env.VIEWER_BOT_MINUTOS) args.minutos = Number(process.env.VIEWER_BOT_MINUTOS);
  if (fromEnv && !args.sala && args.viewers === undefined && args.minutos === undefined) args.help = true;
  return args;
}

function normalizeRoom(raw) {
  return String(raw || '').replace(/[-\s]/g, '').toUpperCase();
}

function requireRoom(raw) {
  const code = normalizeRoom(raw);
  if (!ROOM_ALPHABET.test(code)) {
    throw new Error('O código da sala precisa ter 6 caracteres, sem I, O, 0 ou 1.');
  }
  return code;
}

function requireViewers(value) {
  if (!Number.isInteger(value) || value < 1 || value > 3) {
    throw new Error('--viewers precisa ser 1, 2 ou 3.');
  }
  return value;
}

function requireMinutes(value) {
  if (!Number.isInteger(value) || value < 1 || value > MAX_MINUTES) {
    throw new Error(`--minutos precisa ser um inteiro de 1 a ${MAX_MINUTES}.`);
  }
  return value;
}

function maskRoom(code) {
  console.log(`::add-mask::${code}`);
}

function origin() {
  return (process.env.PUBLIC_WEB_URL || DEFAULT_ORIGIN).replace(/\/$/, '');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-');
}

async function hookPage(context) {
  await context.addInitScript(() => {
    const viewer = { ending: '' };
    window.__telinhaViewer = viewer;
    const Original = window.WebSocket;
    function Wrapped(url, protocols) {
      const socket = protocols === undefined ? new Original(url) : new Original(url, protocols);
      socket.addEventListener('message', (event) => {
        if (typeof event.data !== 'string') return;
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (!message || message.type !== 'sharing-stopped') return;
        viewer.ending = 'sharing-stopped';
        const button = [...document.querySelectorAll('button')].find((item) =>
          item.textContent?.includes('Exportar JSON') && !item.disabled);
        button?.click();
      });
      return socket;
    }
    Wrapped.prototype = Original.prototype;
    Wrapped.CONNECTING = Original.CONNECTING;
    Wrapped.OPEN = Original.OPEN;
    Wrapped.CLOSING = Original.CLOSING;
    Wrapped.CLOSED = Original.CLOSED;
    window.WebSocket = Wrapped;
  });
}

async function dismissPrompts(page) {
  const closeHint = page.getByRole('button', { name: 'Fechar aviso do app desktop' });
  const hints = await closeHint.count();
  for (let i = 0; i < hints; i += 1) {
    const button = closeHint.nth(i);
    if (await button.isVisible()) await button.click();
  }
  const stayOnWeb = page.getByRole('button', { name: 'Continuar pelo navegador (máx. 720p)' });
  if (await stayOnWeb.isVisible()) await stayOnWeb.click();
  const audio = page.getByRole('button', { name: 'Ativar áudio' });
  if (await audio.isVisible()) await audio.click();
}

async function videoIsLive(page) {
  return page.evaluate(() => {
    const videos = [...document.querySelectorAll('video')];
    return videos.some((video) => {
      if (video.readyState < 2 || video.ended) return false;
      const stream = video.srcObject;
      if (!(stream instanceof MediaStream)) return true;
      const tracks = stream.getVideoTracks();
      return tracks.length === 0 || tracks.some((track) => track.readyState === 'live');
    });
  });
}

async function transmissionEnded(page) {
  return page.evaluate(() => {
    if (document.body?.innerText?.includes('Nenhuma transmissao ativa no momento')) return true;
    const videos = [...document.querySelectorAll('video')];
    if (videos.length === 0) return true;
    return videos.every((video) => {
      const stream = video.srcObject;
      if (!(stream instanceof MediaStream)) return false;
      const tracks = stream.getVideoTracks();
      return tracks.length > 0 && tracks.every((track) => track.readyState === 'ended');
    });
  });
}

async function revealChrome(page) {
  const player = page.locator('[aria-label="Player da live assistida"]');
  const tile = page.locator('[aria-label^="Transmissão de"]');
  const target = (await player.count()) ? player.first() : (await tile.count()) ? tile.first() : null;
  if (!target) return;
  const box = await target.boundingBox();
  if (!box) {
    await target.hover();
    return;
  }
  await target.hover({ position: { x: box.width / 2, y: Math.max(box.height - 28, 8) } });
}

async function openStats(page) {
  const exportButton = page.getByRole('button', { name: 'Exportar JSON' });
  if (await exportButton.isVisible()) return;
  await revealChrome(page);
  const stats = page.getByRole('button', { name: /Estatísticas da transmissão/ });
  await stats.first().click({ timeout: 8_000 });
  await exportButton.waitFor({ state: 'visible', timeout: 8_000 });
}

function watchDownloads(page, viewer, saved) {
  page.on('download', (download) => {
    const pending = (async () => {
      const suggested = download.suggestedFilename().replace(/[\\/]/g, '_');
      const file = join(reportsDir, `bot-${viewer}-${stamp()}-${suggested}`);
      await download.saveAs(file);
      saved.push(file);
      console.log(`bot-${viewer} salvou ${file}`);
    })().catch((error) => {
      saved.failed = error;
    });
    saved.pending.push(pending);
  });
}

async function flushDownloads(saved) {
  await Promise.all(saved.pending);
  if (saved.failed) throw saved.failed;
}

async function clickExport(page, saved) {
  await dismissPrompts(page);
  const before = saved.length;
  await openStats(page);
  await exportButtonReady(page);
  await page.getByRole('button', { name: 'Exportar JSON' }).click();
  const deadline = Date.now() + 15_000;
  while (saved.length === before && Date.now() < deadline) {
    await flushDownloads(saved);
    if (saved.length === before) await sleep(200);
  }
  await flushDownloads(saved);
  if (saved.length === before) throw new Error('O botão Exportar JSON não gerou o arquivo.');
}

async function waitUntilLive(page, viewer) {
  const deadline = Date.now() + LIVE_WAIT_MS;
  while (Date.now() < deadline) {
    await dismissPrompts(page);
    if (await videoIsLive(page)) return;
    await sleep(1000);
  }
  throw new Error(`bot-${viewer}: nenhuma transmissão ativa em ${LIVE_WAIT_MS / 1000}s.`);
}

async function exportButtonReady(page) {
  await page.waitForFunction(() => {
    return [...document.querySelectorAll('button')].some((button) =>
      button.textContent?.includes('Exportar JSON') && !button.disabled);
  }, null, { timeout: 20_000 });
}

async function exportIfEnabled(page, saved) {
  const ready = await page.evaluate(() => {
    return [...document.querySelectorAll('button')].some((button) =>
      button.textContent?.includes('Exportar JSON') && !button.disabled);
  });
  if (!ready) return false;
  const before = saved.length;
  await page.getByRole('button', { name: 'Exportar JSON' }).click();
  const deadline = Date.now() + 15_000;
  while (saved.length === before && Date.now() < deadline) {
    await flushDownloads(saved);
    if (saved.length === before) await sleep(200);
  }
  await flushDownloads(saved);
  return saved.length > before;
}

async function watch(page, viewer, minutes, saved) {
  await waitUntilLive(page, viewer);
  await dismissPrompts(page);
  await openStats(page);
  await exportButtonReady(page);
  const started = Date.now();
  const endAt = started + minutes * 60 * 1000;
  let nextExport = started + EXPORT_EVERY_MS;
  let darkSince = 0;
  let otherStopSince = 0;
  let baseline = saved.length;
  console.log(`bot-${viewer} assistindo por ${minutes} min`);

  while (Date.now() < endAt) {
    await dismissPrompts(page);
    const ending = await page.evaluate(() => window.__telinhaViewer?.ending || '');
    const ended = await transmissionEnded(page);
    const live = await videoIsLive(page);
    if (ended) {
      if (!darkSince) {
        darkSince = Date.now();
        await exportIfEnabled(page, saved);
      }
      const endedNow = ending === 'sharing-stopped' || Date.now() - darkSince >= END_GRACE_MS;
      if (endedNow) {
        await flushDownloads(saved);
        if (saved.length === baseline) {
          throw new Error(`bot-${viewer}: a transmissão encerrou sem relatório final.`);
        }
        console.log(`bot-${viewer} transmissão encerrou`);
        return;
      }
    } else if (ending) {
      if (!otherStopSince) otherStopSince = Date.now();
      if (Date.now() - otherStopSince >= END_GRACE_MS) {
        await page.evaluate(() => { window.__telinhaViewer.ending = ''; });
        otherStopSince = 0;
        baseline = saved.length;
      }
      darkSince = 0;
    } else {
      darkSince = 0;
      otherStopSince = 0;
      baseline = saved.length;
    }

    if (Date.now() >= nextExport && Date.now() < endAt) {
      await clickExport(page, saved);
      nextExport += EXPORT_EVERY_MS;
      if (live && !ended) baseline = saved.length;
    }
    const slice = Math.min(1000, Math.max(0, nextExport - Date.now()), Math.max(0, endAt - Date.now()));
    if (slice > 0) await sleep(slice);
  }

  await clickExport(page, saved);
  console.log(`bot-${viewer} encerrou os ${minutes} min`);
}

async function runViewer(browser, viewer, code, minutes) {
  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: { width: 1280, height: 800 },
    locale: 'pt-BR',
  });
  await hookPage(context);
  const page = await context.newPage();
  const saved = [];
  saved.pending = [];
  saved.failed = null;
  watchDownloads(page, viewer, saved);
  try {
    await page.goto(`${origin()}/?sala=${code}`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await page.getByLabel('Seu apelido').fill(`bot-${viewer}`);
    await page.getByRole('button', { name: 'Entrar na Sala' }).click();
    await page.getByRole('button', { name: 'Sair' }).waitFor({ timeout: JOIN_WAIT_MS });
    console.log(`bot-${viewer} entrou na sala`);
    await watch(page, viewer, minutes, saved);
    return saved;
  } finally {
    await flushDownloads(saved).catch(() => {});
    await context.close();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(usage());
    return;
  }
  const code = requireRoom(args.sala);
  const viewers = requireViewers(args.viewers);
  const minutes = requireMinutes(args.minutos);
  maskRoom(code);
  await mkdir(reportsDir, { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--headless=new',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-dev-shm-usage',
    ],
  });
  try {
    const results = await Promise.allSettled(
      Array.from({ length: viewers }, (_, index) => runViewer(browser, index + 1, code, minutes)),
    );
    const failures = results.filter((result) => result.status === 'rejected');
    for (const failure of failures) {
      const message = failure.reason instanceof Error ? failure.reason.message : String(failure.reason);
      console.error(message);
    }
    if (failures.length > 0) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
