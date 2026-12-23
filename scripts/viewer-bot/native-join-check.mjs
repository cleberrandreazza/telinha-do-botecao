/**
 * Entrada numa sessão em andamento com o player nativo (mpv), sem abrir o app.
 *
 * Um mpv de verdade abre um vídeo por HTTP numa fonte lenta e segue o relógio de uma sala
 * que já está em 5:00, com as mesmas funções de sincronia que o app usa (nativeMpvSync).
 *
 * Uso:   node --experimental-strip-types native-join-check.mjs [--cenario rapida,lenta6,...] [--log]
 * Requer mpv (variável MPV ou PATH) e ffmpeg (gera o vídeo de teste, o mesmo do party-join-check).
 */
import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expectedPosition } from '../../web/src/lib/party/partyClock.ts';
import { ENTRY_MAX_SEEKS, entryAligned } from '../../web/src/lib/party/partyEntry.ts';
import { nativeStartPosition, noteNativeSeekLanded, planNativeMpvSync } from '../../web/src/lib/party/nativeMpvSync.ts';

const WORK = process.env.PARTY_JOIN_DIR || join(tmpdir(), 'telinha-party-join');
const VIDEO = join(WORK, 'video.webm');
const ROOM_AT = 300;
const TICK_MS = 500;
const TOLERANCE_S = 1.5;

/** `delay`: espera de cada trecho pedido longe do começo. `kbps`: banda (o vídeo tem ~950). */
const SCENARIOS = {
  rapida: { delay: 50, kbps: 20_000, seconds: 15 },
  lenta3: { delay: 3_000, kbps: 5_000, seconds: 30 },
  lenta6: { delay: 6_000, kbps: 2_500, seconds: 45 },
  lenta12: { delay: 12_000, kbps: 5_000, seconds: 60 },
  pausada: { delay: 6_000, kbps: 2_500, seconds: 30, paused: true },
  pausaNoMeio: { delay: 6_000, kbps: 2_500, seconds: 45, at: 3, change: (room, now) => ({ ...room, playing: false, position: now }) },
  saltoDepois: { delay: 3_000, kbps: 5_000, seconds: 45, at: 15, change: (room, now) => ({ ...room, position: now + 150 }) },
};

const argv = process.argv.slice(2);
const option = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
const verbose = argv.includes('--log');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function prepare() {
  mkdirSync(WORK, { recursive: true });
  if (existsSync(VIDEO)) return;
  const made = spawnSync('ffmpeg', ['-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=15:duration=600', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=600',
    '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '900k', '-minrate', '900k', '-maxrate', '900k', '-bufsize', '900k',
    '-g', '30', '-c:a', 'libopus', '-b:a', '48k', '-cues_to_front', '1', '-reserve_index_space', '200k', VIDEO], { stdio: 'inherit' });
  if (made.status !== 0) throw new Error('O ffmpeg não gerou o vídeo de teste.');
}

/** Como o gateway do app: o cabeçalho sai na hora e o corpo quando o trecho chega. */
function slowSource({ delay, kbps }) {
  const { size } = statSync(VIDEO);
  const server = createServer(async (req, res) => {
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    res.writeHead(range ? 206 : 200, {
      'Content-Type': 'video/webm', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    });
    res.flushHeaders();
    if (start > 1_000_000) await sleep(delay);
    const began = Date.now();
    let sent = 0;
    const file = createReadStream(VIDEO, { start, end, highWaterMark: 16_384 });
    res.on('close', () => file.destroy());
    try {
      for await (const chunk of file) {
        if (res.destroyed) break;
        if (!res.write(chunk)) await new Promise((resolve) => { res.once('drain', resolve); res.once('close', resolve); });
        sent += chunk.length;
        const ahead = (sent * 8) / kbps - (Date.now() - began);
        if (ahead > 0) await sleep(ahead);
      }
    } catch {
      // o player fechou a conexão
    }
    res.end();
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function openMpv(name, url, start) {
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\telinha-${process.pid}-${name}` : join(WORK, `${name}.sock`);
  const child = spawn(process.env.MPV || 'mpv', ['--no-config', '--terminal=no', '--vo=null', '--ao=null', '--keep-open=yes', '--idle=yes', '--pause',
    '--demuxer-max-bytes=256MiB', '--demuxer-max-back-bytes=16MiB', '--cache-secs=120', '--sid=no',
    ...(start === null ? [] : [`--start=${start.toFixed(3)}`]), `--input-ipc-server=${pipe}`, url], { stdio: 'ignore' });
  let missing = null;
  child.on('error', (error) => { missing = error; });
  let socket = null;
  for (let i = 0; i < 100 && !socket; i += 1) {
    await sleep(100);
    if (missing) throw new Error(`O mpv não abriu: ${missing.message}`);
    socket = await new Promise((resolve) => { const s = net.connect(pipe, () => resolve(s)); s.on('error', () => resolve(null)); });
  }
  if (!socket) { child.kill(); throw new Error('O mpv não respondeu.'); }
  const waiting = new Map();
  let id = 0;
  let text = '';
  socket.on('data', (data) => {
    text += data;
    for (let cut = text.indexOf('\n'); cut >= 0; cut = text.indexOf('\n')) {
      const reply = JSON.parse(text.slice(0, cut));
      text = text.slice(cut + 1);
      waiting.get(reply.request_id)?.(reply.data ?? null);
      waiting.delete(reply.request_id);
    }
  });
  const command = (...args) => new Promise((resolve) => { id += 1; waiting.set(id, resolve); socket.write(`${JSON.stringify({ command: args, request_id: id })}\n`); });
  return { command, get: (property) => command('get_property', property), close: () => { socket.destroy(); child.kill(); } };
}

async function run(name) {
  const scenario = SCENARIOS[name];
  if (!scenario) throw new Error('cenário desconhecido');
  const server = await slowSource(scenario);
  let room = { playing: !scenario.paused, position: ROOM_AT, serverTs: Date.now(), playbackRate: 1 };
  const began = Date.now();
  const start = nativeStartPosition({ playing: room.playing, ended: false, expected: ROOM_AT, baseRate: 1 });
  let last = start === null ? null : { at: began, target: start };
  let pending = last && { startedAt: began, target: last.target };
  const mpv = await openMpv(name, `http://127.0.0.1:${server.address().port}/video.webm`, start);
  let latency = 0;
  let speed = 1;
  let seeks = 0;
  let changed = false;
  let revealedAt = null;
  let revealedWrong = false;
  const drifts = [];
  try {
    while (Date.now() - began < scenario.seconds * 1_000) {
      if (scenario.change && !changed && Date.now() - began > scenario.at * 1_000) {
        changed = true;
        room = { ...scenario.change(room, expectedPosition(room, Date.now())), serverTs: Date.now() };
      }
      const [paused, timePos, duration, cachePause, seeking, cacheEnd] = await Promise.all(['pause', 'time-pos', 'duration', 'paused-for-cache', 'seeking', 'demuxer-cache-time'].map(mpv.get));
      const now = Date.now();
      const buffering = cachePause === true || seeking === true;
      if (pending) {
        const measured = noteNativeSeekLanded(pending, { timePos, buffering }, now, latency);
        if (measured !== null) { latency = measured; pending = null; }
      }
      const expected = expectedPosition(room, now, duration ?? undefined);
      const drift = timePos === null ? null : timePos - expected;
      if (revealedAt === null && duration && entryAligned({ playing: room.playing, ended: false, expected, timePos, buffering })) {
        revealedAt = now - began;
        revealedWrong = buffering;
      }
      drifts.push({ at: now - began, drift, moving: !buffering && (!room.playing || paused === false) });
      const plan = planNativeMpvSync({
        playing: room.playing, ended: false, timePos, duration, buffering, cacheEnd, paused: paused === true, expected, now,
        lastSeekAt: room.playing && revealedAt === null && !pending && seeks < ENTRY_MAX_SEEKS ? 0 : last?.at ?? 0,
        lastSeekTarget: last?.target ?? null, seekLatencyS: latency, currentSpeed: speed, baseRate: 1,
      });
      if (verbose) console.log(name, ((now - began) / 1_000).toFixed(1), 'pos', timePos?.toFixed(1), 'dif', drift?.toFixed(2), 'carregando', buffering, 'espera', latency.toFixed(1), JSON.stringify(plan));
      if (plan.seek !== null) {
        seeks += 1;
        last = { at: now, target: plan.seek };
        pending = { startedAt: now, target: plan.seek };
        await mpv.command('seek', plan.seek, 'absolute+exact');
      }
      if (plan.speed !== null) { speed = plan.speed; await mpv.command('set_property', 'speed', speed); }
      if (plan.pause !== null) await mpv.command('set_property', 'pause', plan.pause);
      await sleep(TICK_MS);
    }
  } finally {
    mpv.close();
    server.close();
    server.closeAllConnections();
  }
  const tail = drifts.filter((item) => item.at > scenario.seconds * 1_000 - 5_000);
  const worst = tail.reduce((max, item) => Math.max(max, item.drift === null ? Infinity : Math.abs(item.drift)), 0);
  const fails = [];
  if (revealedAt === null) fails.push('nunca alinhou com a sala');
  if (revealedWrong) fails.push('apareceu ainda carregando');
  if (worst > TOLERANCE_S) fails.push(`terminou a ${worst.toFixed(1)}s da sala`);
  if (!tail.every((item) => item.moving)) fails.push('terminou parado ou carregando');
  return { result: { cenario: name, alinhouMs: revealedAt, saltos: seeks, piorNoFim: Number(worst.toFixed(2)) }, fails };
}

prepare();
const chosen = (option('--cenario') || Object.keys(SCENARIOS).join(',')).split(',');
const done = await Promise.all(chosen.map((name) => run(name).catch((error) => ({ result: { cenario: name }, fails: [error.message] }))));
for (const { result, fails } of done) {
  console.log(`${fails.length ? 'FALHOU' : 'ok    '} ${JSON.stringify(result)}`);
  for (const fail of fails) console.log(`         - ${fail}`);
}
process.exit(done.some(({ fails }) => fails.length) ? 1 : 0);
