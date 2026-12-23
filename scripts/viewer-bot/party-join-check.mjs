/**
 * Entrada num evento da Watch Party que já está rolando.
 *
 * Sobe tudo em portas próprias (sinalização, site compilado e o vídeo), cria uma sala
 * descartável e mede, a cada 50 ms, onde cada pessoa está em relação ao relógio da sala.
 *   A: anfitrião, só WebSocket (manda play, pause e posição).
 *   B: navegador que já assiste. Não pode pausar nem saltar quando C chega.
 *   C: navegador que entra no meio.
 * Nos cenários salto e salto-pausado, A pula para longe depois da entrada: B e C têm que ir junto.
 *
 * Uso:   node party-join-check.mjs [--cenario tocando,lenta,pausa,pausado,condutor,atraso,salto,salto-pausado]
 *                                  [--sem-build] [--fonte youtube:ID | vimeo:ID] [--simulado] [--fotos]
 * `--simulado` troca a API do YouTube/Vimeo pela do embed-sim.js: sem internet, com o vídeo local.
 * Requer ffmpeg no PATH (gera um vídeo de teste de 10 min) e o Chromium do Playwright.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const WORK = process.env.PARTY_JOIN_DIR || join(tmpdir(), 'telinha-party-join');
const DIST = join(WORK, 'dist');
const VIDEO = join(WORK, 'video.webm');
const SIGNAL_PORT = Number(process.env.PARTY_JOIN_SIGNAL_PORT || 4137);
const WEB_PORT = SIGNAL_PORT + 1;
const START_AT = 300;
const TOLERANCE_S = 0.5;
const ENTRY_LIMIT_MS = 20_000;
const GROUP = 4;

const argv = process.argv.slice(2);
const option = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round = (value) => Math.round(value * 100) / 100;
const embed = option('--fonte');
const simulated = argv.includes('--simulado');
/** Vídeo de verdade no YouTube ou no Vimeo. */
const remote = embed && !simulated;
const chosen = (option('--cenario') || (remote ? 'tocando,condutor' : embed ? 'tocando,lenta,pausa,pausado,condutor,condutor-pausado' : 'tocando,lenta,pausa,pausado,condutor,atraso,salto,salto-pausado')).split(',');

function prepare() {
  mkdirSync(WORK, { recursive: true });
  if (!remote && !existsSync(VIDEO)) {
    const made = spawnSync('ffmpeg', ['-y', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=15:duration=600', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=600',
      '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '900k', '-minrate', '900k', '-maxrate', '900k', '-bufsize', '900k',
      '-g', '30', '-c:a', 'libopus', '-b:a', '48k', '-cues_to_front', '1', '-reserve_index_space', '200k', VIDEO], { stdio: 'inherit' });
    if (made.status !== 0) throw new Error('O ffmpeg não gerou o vídeo de teste.');
  }
  if (argv.includes('--sem-build') && existsSync(join(DIST, 'index.html'))) return;
  const built = spawnSync(process.execPath, [join(ROOT, 'web/node_modules/vite/bin/vite.js'), 'build', '--outDir', DIST, '--emptyOutDir', '--logLevel', 'error'], {
    cwd: join(ROOT, 'web'), stdio: 'inherit', env: { ...process.env, VITE_SIGNAL_HOST: `localhost:${SIGNAL_PORT}` },
  });
  if (built.status !== 0) throw new Error('O site não compilou.');
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

/** Site compilado e, no host do vídeo, o arquivo com Range. */
function serve() {
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    const isVideo = path === '/video.webm';
    let file = isVideo ? VIDEO : join(DIST, normalize(path));
    if (!isVideo && (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory())) file = join(DIST, 'index.html');
    const { size } = statSync(file);
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size) { res.writeHead(416).end(); return; }
    res.writeHead(range ? 206 : 200, {
      'Content-Type': isVideo ? 'video/webm' : TYPES[extname(file)] || 'application/octet-stream',
      'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*',
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    });
    const stream = createReadStream(file, { start, end });
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  });
  return new Promise((resolve) => server.listen(WEB_PORT, () => resolve(server)));
}

async function startSignal() {
  const child = spawn(process.execPath, ['index.mjs'], {
    cwd: join(ROOT, 'server'), stdio: ['ignore', 'pipe', 'pipe'],
    // Sem banco nem Discord: a sala de teste não encosta em nada de fora.
    env: { ...process.env, PORT: String(SIGNAL_PORT), DATABASE_URL: '', DISCORD_BOT_TOKEN: '', DISCORD_CLIENT_ID: '', DISCORD_CLIENT_SECRET: '' },
  });
  child.log = '';
  child.stdout.on('data', (data) => { child.log += data; });
  child.stderr.on('data', (data) => { child.log += data; });
  for (let i = 0; i < 60; i += 1) {
    if (await fetch(`http://localhost:${SIGNAL_PORT}/health`).then((r) => r.ok, () => false)) return child;
    await sleep(100);
  }
  child.kill();
  throw new Error(`A sinalização não subiu.\n${child.log}`);
}

/** A: anfitrião sem navegador. */
async function openHost() {
  const ws = new WebSocket(`ws://localhost:${SIGNAL_PORT}`);
  const host = { party: null, seqs: [], code: '' };
  const send = (message) => ws.send(JSON.stringify(message));
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.type === 'room-created') host.code = message.code;
    if (message.type === 'error') console.log('  A recebeu erro:', message.message);
    if (message.type !== 'parties-state') return;
    host.party = message.parties[0] ?? null;
    if (host.party && host.seqs.at(-1)?.seq !== host.party.seq) {
      host.seqs.push({ seq: host.party.seq, playing: host.party.playing, position: round(host.party.position), by: host.party.byName });
    }
  });
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  send({ type: 'hello', isDesktop: false, clientType: 'web' });
  send({ type: 'create-room', nickname: 'A-anfitriao', isDesktop: false });
  await until(() => host.code, 'a sala');
  const beat = setInterval(() => send({ type: 'heartbeat' }), 10_000);
  host.send = send;
  host.expected = () => host.party.position + (host.party.playing ? (Date.now() - host.party.serverTs) / 1000 : 0);
  host.control = async (playing, position = host.expected()) => {
    const { seq } = host.party;
    send({ type: 'party-control', partyId: host.party.partyId, playing, position, playbackRate: 1 });
    const start = Date.now();
    while (host.party.seq === seq && Date.now() - start < 1_500) await sleep(10);
    return host.party.seq > seq && host.party.playing === playing;
  };
  host.close = () => { clearInterval(beat); ws.close(); };
  return host;
}

async function until(check, what, timeout = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await check();
    if (value) return value;
    await sleep(50);
  }
  throw new Error(`Tempo esgotado esperando ${what}.`);
}

/** Dentro da página: guarda o que saiu pelo WebSocket e onde o vídeo está. */
function probe() {
  const log = { samples: [], sent: [], party: null };
  window.__join = log;
  const nativeSend = WebSocket.prototype.send;
  WebSocket.prototype.send = function send(data) {
    if (typeof data === 'string' && /"type":"party-/.test(data)) log.sent.push({ at: Date.now(), ...JSON.parse(data) });
    if (!this.__seen) {
      this.__seen = true;
      this.addEventListener('message', (event) => {
        if (typeof event.data !== 'string' || !event.data.includes('"parties-state"')) return;
        log.party = JSON.parse(event.data).parties[0] ?? null;
      });
    }
    return nativeSend.call(this, data);
  };
  setInterval(() => {
    const video = document.querySelector('.party-videojs-mount video') ?? log.embed ?? null;
    const joined = log.sent.some((item) => item.type === 'party-join');
    if (!joined || !log.party) return;
    const now = Date.now();
    const { playing, position, serverTs } = log.party;
    const root = document.querySelector('.party-videojs-mount, iframe[title="YouTube"], iframe[title="Vimeo"]');
    // Aparece de verdade: nada opaco ou de abertura por cima do centro do vídeo.
    let shown = false;
    if (root) {
      const box = root.getBoundingClientRect();
      const top = document.elementsFromPoint(box.left + box.width / 2, box.top + box.height * 0.3);
      shown = !document.querySelector('[data-party-entering]')
        && !top.some((el) => el.classList.contains('party-center') && !el.classList.contains('pointer-events-none'));
    }
    const text = document.querySelector('[data-party-entering]')?.textContent ?? '';
    log.samples.push({
      at: now, expected: position + (playing ? (now - serverTs) / 1000 : 0), roomPlaying: playing,
      time: video ? video.currentTime : null, paused: video ? video.paused : null, muted: video ? video.muted : null,
      ready: video ? video.readyState : null, shown: shown && (!video || video.readyState >= 2), text,
    });
  }, 50);
}

async function openViewer(browser, name, code) {
  const context = await browser.newContext({ locale: 'pt-BR', viewport: { width: 1280, height: 800 } });
  await context.addInitScript(probe);
  if (simulated) {
    await context.route(/^https:\/\/(www\.youtube\.com\/iframe_api|player\.vimeo\.com\/api\/player\.js)/, (route) => route.fulfill({ path: join(HERE, 'embed-sim.js'), contentType: 'text/javascript' }));
    await context.route(/^https:\/\/(www\.youtube(-nocookie)?\.com\/embed|player\.vimeo\.com\/video)\//, (route) => route.fulfill({ body: '', contentType: 'text/html' }));
  }
  const page = await context.newPage();
  page.on('pageerror', (error) => console.log(`  ${name} erro na página:`, error.message));
  await page.goto(`http://localhost:${WEB_PORT}/?sala=${code}`, { waitUntil: 'domcontentloaded' });
  page.setDefaultTimeout(10_000);
  await page.locator('#home-nickname').fill(name);
  await page.locator('#join-code').fill(code);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.getByRole('button', { name: /^Eventos/ }).first().waitFor();
  return { name, context, page };
}

async function enterEvent({ page }) {
  await page.getByRole('button', { name: /^Eventos/ }).first().click();
  await page.getByRole('button', { name: /Teste de entrada/ }).first().click();
  await page.waitForFunction(() => window.__join.sent.some((item) => item.type === 'party-join'), null, { timeout: 10_000 });
}

/** YouTube e Vimeo: o `<video>` está dentro do iframe. Copia o estado dele para a página. */
async function mirrorEmbed({ page }) {
  while (!page.isClosed()) {
    const frame = page.frames().find((item) => /youtube(-nocookie)?\.com|player\.vimeo\.com/.test(item.url()));
    const state = await frame?.evaluate(() => {
      const video = document.querySelector('video');
      return video && { currentTime: video.currentTime, paused: video.paused, muted: video.muted || video.volume === 0, readyState: video.readyState, at: Date.now() };
    }).catch(() => null);
    if (state) await page.evaluate((value) => {
      window.__join.embed = { ...value, get currentTime() { return value.currentTime + (value.paused || value.readyState < 3 ? 0 : (Date.now() - value.at) / 1000); } };
    }, state).catch(() => {});
    await sleep(100);
  }
}

const read = ({ page }) => page.evaluate(() => window.__join);

/** Resumo de quem já assistia: pausas e saltos depois que C chegou. */
function disturbance(log, since) {
  const samples = log.samples.filter((item) => item.at >= since && item.time !== null);
  let jumps = 0;
  let stalls = 0;
  for (let i = 1; i < samples.length; i += 1) {
    const wall = (samples[i].at - samples[i - 1].at) / 1000;
    if (Math.abs(samples[i].time - samples[i - 1].time - (samples[i - 1].paused ? 0 : wall)) > 0.7) jumps += 1;
    if (samples[i].roomPlaying && samples[i - 1].roomPlaying && samples[i].paused && !samples[i - 1].paused) stalls += 1;
  }
  return { jumps, stalls };
}

async function run(browser, scenario) {
  const host = await openHost();
  const viewers = [];
  const fails = [];
  try {
    const [kind, id] = (embed || '').split(':');
    const source = embed
      ? { kind, videoId: id, title: 'Teste de entrada', ...(kind === 'youtube' ? { url: `https://www.youtube.com/watch?v=${id}` } : {}) }
      : { kind: 'url', url: 'http://video.teste.example/video.webm', title: 'Teste de entrada' };
    host.send({ type: 'party-start', source, name: 'Teste de entrada', voiceChannel: false, viewersCanPlay: scenario.startsWith('condutor') });
    await until(() => host.party, 'o evento');
    const [b, c] = await Promise.all([openViewer(browser, 'B', host.code), openViewer(browser, 'C', host.code)]);
    viewers.push(b, c);
    if (remote) for (const viewer of viewers) void mirrorEmbed(viewer);
    await enterEvent(b);
    await until(() => host.party.readyPeerIds.length > 0, 'B carregar', 30_000);
    await sleep(200);
    const at = remote ? 60 : START_AT;
    if (!await host.control(true, at)) throw new Error('A não conseguiu dar play.');
    await sleep(6_000);
    if (scenario.endsWith('pausado')) await host.control(false);

    if (scenario === 'lenta' || scenario === 'pausa') {
      const cdp = await c.context.newCDPSession(c.page);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: (1_400 * 1024) / 8, uploadThroughput: 1e6 });
    }
    // Segundo caso de rede ruim: cada pedaço do vídeo demora 2,5 s para começar.
    if (scenario === 'atraso') await c.page.route('**/video.webm', async (route) => { await sleep(2_500); await route.continue().catch(() => {}); });

    const seqBefore = host.party.seq;
    const since = Date.now();
    await enterEvent(c);
    if (argv.includes('--fotos')) { await sleep(400); await c.page.screenshot({ path: join(WORK, `${scenario}-entrando.png`) }); }

    let playback = null;
    if (scenario === 'pausa') {
      await until(() => [...(host.party.readyPendingIds ?? []), ...(host.party.readyLateIds ?? [])].length > 0, 'C aparecer carregando');
      await host.control(false);
      await sleep(300);
      playback = await host.control(true);
      if (!playback) fails.push('A deu play e o servidor recusou porque C carregava');
    }
    await sleep(['lenta', 'atraso', 'pausa'].includes(scenario) ? 24_000 : 9_000);
    const jumped = scenario.startsWith('salto');
    if (jumped) {
      await host.control(scenario === 'salto', 30);
      await sleep(10_000);
    }
    if (argv.includes('--fotos')) await c.page.screenshot({ path: join(WORK, `${scenario}-dentro.png`) });

    const [logB, logC] = [await read(b), await read(c)];
    writeFileSync(join(WORK, `${scenario}.json`), JSON.stringify({ host: host.seqs, B: logB, C: logC }));
    const samples = logC.samples;
    const joinedAt = logC.sent.find((item) => item.type === 'party-join').at;
    const first = samples.find((item) => item.shown);
    const result = { cenario: scenario, loadingMs: first ? first.at - joinedAt : null };
    if (!first) fails.push('o vídeo não apareceu para C');
    if (first && first.time !== null) {
      const seen = samples.filter((item) => item.shown);
      result.diferencaAoAparecer = round(first.time - first.expected);
      if (Math.abs(seen.at(-1).time - seen.at(-1).expected) > TOLERANCE_S) fails.push('C terminou longe da sala');
      result.piorDiferencaVista = round(seen.reduce((worst, item) => (Math.abs(item.time - item.expected) > Math.abs(worst) ? item.time - item.expected : worst), 0));
      result.diferencaNoFim = round(seen.at(-1).time - seen.at(-1).expected);
      const late = result.loadingMs >= ENTRY_LIMIT_MS - 1_000;
      // Uma amostra só (50 ms) é o React trocando a tela no mesmo instante do play.
      result.somAntesDeAparecer = samples.filter((item) => item.at < first.at && item.paused === false && item.muted === false).length > 1;
      if (Math.abs(result.diferencaAoAparecer) > TOLERANCE_S && !late) fails.push(`C apareceu a ${result.diferencaAoAparecer}s da sala`);
      if (embed && seen.at(-1).muted) fails.push('C entrou e continuou sem som');
      if (result.somAntesDeAparecer) fails.push('som antes de o vídeo aparecer');
      if (scenario.endsWith('pausado') && !seen.at(-1).paused) fails.push('sala pausada e C tocando');
      if (!scenario.endsWith('pausado') && !late && seen.at(-1).paused) fails.push('sala tocando e C parado');
    }
    if (result.loadingMs > ENTRY_LIMIT_MS + 3_000) fails.push('loading passou do limite');
    const commands = logC.sent.filter((item) => item.type === 'party-control' || item.type === 'party-queue-ended');
    result.comandosDeC = commands.length;
    if (commands.length) fails.push(`C mandou ${commands.length} comando(s) sozinho`);
    const others = host.seqs.filter((item) => item.seq > seqBefore && item.by !== 'A-anfitriao');
    if (others.length) fails.push('outra pessoa mudou o relógio da sala');
    const b2 = disturbance(logB, since);
    result.saltosDeB = b2.jumps;
    result.pausasDeB = b2.stalls;
    if (jumped) {
      const lastB = logB.samples.filter((item) => item.time !== null).at(-1);
      result.diferencaDeB = round(lastB.time - lastB.expected);
      if (Math.abs(result.diferencaDeB) > TOLERANCE_S) fails.push('B não acompanhou o salto');
    } else if (b2.jumps || b2.stalls) fails.push(`B sentiu: ${b2.jumps} salto(s), ${b2.stalls} pausa(s)`);
    if (playback !== null) result.playComCCarregando = playback;
    return { result, fails };
  } finally {
    await Promise.all(viewers.map((viewer) => viewer.context.close().catch(() => {})));
    host.close();
  }
}

prepare();
const web = await serve();
let signal = null;
let browser = null;
try {
  signal = await startSignal();
  browser = await chromium.launch({
    headless: true,
    // YouTube e Vimeo não carregam no Chromium do Playwright: usa o Chrome instalado.
    ...(remote ? { channel: 'chrome' } : {}),
    args: ['--headless=new', '--disable-dev-shm-usage', '--mute-audio', `--host-resolver-rules=MAP video.teste.example:80 127.0.0.1:${WEB_PORT}`],
  });
  // Cada cenário tem sala própria: rodam em paralelo, em grupos. Com muitas páginas tocando ao
  // mesmo tempo o Chromium congela o vídeo por segundos ("tocando" sem andar) e acusa falha falsa.
  const done = [];
  for (let i = 0; i < chosen.length; i += GROUP) {
    done.push(...await Promise.all(chosen.slice(i, i + GROUP).map((name) => run(browser, name).catch((error) => ({ result: { cenario: name }, fails: [error.message] })))));
  }
  for (const { result, fails } of done) {
    console.log(`${fails.length ? 'FALHOU' : 'ok    '} ${JSON.stringify(result)}`);
    for (const fail of fails) console.log(`         - ${fail}`);
    if (fails.length) process.exitCode = 1;
  }
  console.log(`Amostras em ${WORK}`);
} finally {
  await browser?.close();
  signal?.kill();
  web.close();
  web.closeAllConnections();
}
