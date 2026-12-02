/**
 * Espectador Chrome para o probe do str0m.
 * O teste Rust escreve a offer na pasta recebida por argumento.
 */
import { chromium } from './viewer-bot/node_modules/playwright/index.mjs';
import { readFile, writeFile, appendFile } from 'node:fs/promises';

const dir = process.argv[2];
const WEB = 'http://127.0.0.1:3000';
const SIGNAL = 'ws://127.0.0.1:4000';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function exists(path) {
  try {
    const text = await readFile(path, 'utf8');
    return text;
  } catch {
    return null;
  }
}

async function main() {
  if (!dir) throw new Error('faltou a pasta do probe');
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  const host = await browser.newPage();
  await host.goto(WEB, { waitUntil: 'domcontentloaded' });
  const code = await host.evaluate(async (url) => {
    const state = { log: [] };
    window.__enc = state;
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error('socket não abriu'));
    });
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      state.log.push(msg.type);
      if (msg.type === 'room-created') {
        state.code = msg.code;
        state.peerId = msg.peerId;
        ws.send(JSON.stringify({ type: 'start-sharing' }));
      }
      if (msg.type === 'stream-requested' && !state.viewer) {
        state.viewer = msg.from;
      }
      if (msg.type === 'answer' && msg.sdp) {
        state.answer = msg.sdp.sdp || '';
      }
      if (msg.type === 'ice-candidate' && msg.candidate?.candidate) {
        state.ice = state.ice || [];
        state.ice.push(msg.candidate.candidate);
      }
    };
    window.__encSend = (payload) => ws.send(JSON.stringify(payload));
    ws.send(JSON.stringify({ type: 'create-room', nickname: 'str0m-teste' }));
    const started = Date.now();
    while (!state.code && Date.now() - started < 8000) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    return state.code || '';
  }, SIGNAL);
  if (!code) throw new Error('sala do str0m não abriu');

  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript(() => {
    const Orig = window.RTCPeerConnection;
    const pcs = [];
    function Wrapped(config) {
      const pc = new Orig(config);
      pc.__telinhaTracks = [];
      pc.addEventListener('track', (event) => {
        pc.__telinhaTracks.push({
          id: event.track.id.slice(0, 8),
          kind: event.track.kind,
          muted: event.track.muted,
          streams: event.streams.length,
        });
      });
      pcs.push(pc);
      return pc;
    }
    Wrapped.prototype = Orig.prototype;
    window.RTCPeerConnection = Wrapped;
    window.__telinhaPcs = pcs;
  });
  const viewer = await context.newPage();
  const logs = [];
  viewer.on('console', (msg) => {
    const text = msg.text();
    if (text.includes('[WebRTC]')) logs.push(text);
  });
  await viewer.goto(WEB, { waitUntil: 'domcontentloaded' });
  await viewer.locator('#home-nickname').fill('chrome-str0m');
  await viewer.locator('#join-code').fill(code);
  await viewer.getByRole('button', { name: 'Entrar na Sala' }).click();

  const viewerId = await host.waitForFunction(() => window.__enc && window.__enc.viewer, { timeout: 20000 })
    .then(() => host.evaluate(() => window.__enc.viewer));
  await writeFile(`${dir}/viewer.txt`, viewerId);

  const readyAt = Date.now();
  let offer = null;
  while (!offer && Date.now() - readyAt < 20000) {
    if (await exists(`${dir}/offer.ready`)) offer = await readFile(`${dir}/offer.sdp`, 'utf8');
    else await sleep(40);
  }
  if (!offer) throw new Error('o str0m não entregou a offer');
  const mid = (await readFile(`${dir}/offer.mid`, 'utf8')).trim();
  const candidates = (await readFile(`${dir}/offer.candidates`, 'utf8')).split('\n').filter(Boolean);
  await host.evaluate(({ viewerId, offer, mid, candidates }) => {
    window.__encSend({ type: 'offer', to: viewerId, sdp: { type: 'offer', sdp: offer } });
    for (const candidate of candidates) {
      window.__encSend({
        type: 'ice-candidate',
        to: viewerId,
        candidate: { candidate, sdpMid: mid, sdpMLineIndex: 0 },
        linkRole: 'receiver',
      });
    }
  }, { viewerId, offer, mid, candidates });

  const answerAt = Date.now();
  let answer = '';
  let iced = 0;
  while (Date.now() - answerAt < 20000) {
    const snap = await host.evaluate(() => ({
      answer: window.__enc.answer || '',
      ice: window.__enc.ice || [],
    }));
    if (snap.answer && !answer) {
      answer = snap.answer;
      await writeFile(`${dir}/answer.sdp`, answer);
    }
    if (snap.ice.length > iced) {
      await appendFile(`${dir}/remote-ice.txt`, `${snap.ice.slice(iced).join('\n')}\n`);
      iced = snap.ice.length;
    }
    const sample = await viewer.evaluate(() => {
      const video = document.querySelector('video');
      if (!video) return null;
      return {
        width: video.videoWidth,
        ready: video.readyState,
        time: video.currentTime,
      };
    });
    if (sample) {
      const extra = await viewer.evaluate(async () => {
        const pcs = window.__telinhaPcs || [];
        let decoded = 0;
        let state = '';
        for (const pc of pcs) {
          state = pc.connectionState;
          const stats = await pc.getStats();
          stats.forEach((report) => {
            if (report.type === 'inbound-rtp' && report.kind === 'video') decoded = report.framesDecoded || 0;
          });
        }
        const video = document.querySelector('video');
        const stream = video?.srcObject instanceof MediaStream ? video.srcObject : null;
        const track = stream?.getVideoTracks?.()[0];
        return {
          decoded,
          state,
          tracks: pcs.reduce((sum, pc) => sum + (pc.__telinhaTracks?.length || 0), 0),
          muted: track ? track.muted : null,
        };
      });
      await writeFile(
        `${dir}/sample.txt`,
        `${sample.width} ${sample.ready} ${sample.time.toFixed(3)} decoded=${extra.decoded} pc=${extra.state} ontrack=${extra.tracks} muted=${extra.muted} ${logs.at(-1) || ''}`,
      );
    }
    if (sample && sample.width > 0 && sample.ready >= 2) {
      const events = await viewer.evaluate(() => (window.__telinhaPcs || []).flatMap((pc) => pc.__telinhaTracks || []));
      await writeFile(
        `${dir}/result.txt`,
        `${sample.width} ${sample.ready} ${sample.time.toFixed(3)} tracks=${events.length} ${logs.join(' | ')}`,
      );
      await browser.close();
      return;
    }
    await sleep(100);
  }
  const sample = await viewer.evaluate(() => {
    const video = document.querySelector('video');
    const text = document.body?.innerText?.replace(/\s+/g, ' ').slice(0, 240) || '';
    if (!video) return { width: 0, ready: 0, time: 0, text };
    return { width: video.videoWidth, ready: video.readyState, time: video.currentTime, text };
  }).catch(() => ({ width: 0, ready: 0, time: 0, text: 'sem pagina' }));
  await writeFile(
    `${dir}/result.txt`,
    `${sample.width} ${sample.ready} ${sample.time} ${sample.text} ${logs.join(' | ')}`,
  );
  await browser.close();
}

main().catch(async (error) => {
  console.error(error);
  if (dir) {
    await writeFile(`${dir}/result.txt`, `0 0 0 ${error.message}`).catch(() => {});
  }
  process.exit(1);
});
