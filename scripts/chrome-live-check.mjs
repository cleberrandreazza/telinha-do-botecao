/**
 * Chrome real, live já no ar, espectador entra depois.
 * Mede videoWidth / readyState. Não usa a sala que já estiver aberta.
 */
import { chromium } from './viewer-bot/node_modules/playwright/index.mjs';

const WEB = process.env.TELINHA_WEB || 'http://127.0.0.1:3000';
const SIGNAL = process.env.TELINHA_SIGNAL || 'ws://127.0.0.1:4000';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sampleVideo(page) {
  return page.evaluate(() => {
    const video = document.querySelector('video');
    const pcs = window.__telinhaPcs || [];
    const inbound = [];
    for (const pc of pcs) {
      // preenchido de forma síncrona pelo último poll
    }
    if (!video) {
      return {
        missing: true,
        text: document.body?.innerText?.replace(/\s+/g, ' ').slice(0, 280) || '',
        pcCount: pcs.length,
      };
    }
    const stream = video.srcObject instanceof MediaStream ? video.srcObject : null;
    return {
      missing: false,
      readyState: video.readyState,
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
      currentTime: Number(video.currentTime.toFixed(3)),
      paused: video.paused,
      muted: video.muted,
      networkState: video.networkState,
      trackMuted: stream ? stream.getVideoTracks().map((track) => track.muted) : [],
      trackState: stream ? stream.getVideoTracks().map((track) => track.readyState) : [],
      streamId: stream?.id || null,
      pcCount: pcs.length,
      events: pcs.flatMap((pc) => pc.__telinhaTracks || []).slice(-12),
    };
  });
}

async function readDecoded(page) {
  return page.evaluate(async () => {
    const pcs = window.__telinhaPcs || [];
    const rows = [];
    for (const pc of pcs) {
      const stats = await pc.getStats();
      stats.forEach((report) => {
        if (report.type === 'inbound-rtp' && report.kind === 'video') {
          rows.push({
            decoded: report.framesDecoded || 0,
            received: report.framesReceived || 0,
            key: report.keyFramesDecoded || 0,
            state: pc.connectionState,
          });
        }
      });
    }
    return rows;
  });
}

function painted(sample) {
  return !sample.missing && sample.videoWidth > 0 && sample.readyState >= 2;
}

async function waitPaint(page, ms) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < ms) {
    last = await sampleVideo(page);
    if (painted(last)) return { ok: true, sample: last, waitedMs: Date.now() - started };
    await sleep(250);
  }
  const decoded = await readDecoded(page).catch(() => []);
  return { ok: false, sample: last, decoded, waitedMs: ms };
}

async function holdPicture(page, ms) {
  const samples = [];
  const started = Date.now();
  while (Date.now() - started < ms) {
    samples.push(await sampleVideo(page));
    await sleep(500);
  }
  const widths = samples.map((sample) => sample.videoWidth);
  const times = samples.map((sample) => sample.currentTime);
  const advanced = times[times.length - 1] > times[0];
  const stable = samples.every(painted);
  return { stable, advanced, widths, times };
}

async function installProbe(context) {
  await context.addInitScript(() => {
    const Orig = window.RTCPeerConnection;
    const pcs = [];
    function Wrapped(config) {
      const pc = new Orig(config);
      pc.__telinhaTracks = [];
      pc.addEventListener('track', (event) => {
        const track = event.track;
        pc.__telinhaTracks.push({
          id: track.id.slice(0, 8),
          kind: track.kind,
          muted: track.muted,
          streams: event.streams.length,
          at: Math.round(performance.now()),
        });
        track.addEventListener('unmute', () => {
          pc.__telinhaTracks.push({ id: track.id.slice(0, 8), kind: track.kind, event: 'unmute', at: Math.round(performance.now()) });
        });
        track.addEventListener('mute', () => {
          pc.__telinhaTracks.push({ id: track.id.slice(0, 8), kind: track.kind, event: 'mute', at: Math.round(performance.now()) });
        });
      });
      pcs.push(pc);
      return pc;
    }
    Wrapped.prototype = Orig.prototype;
    window.RTCPeerConnection = Wrapped;
    window.__telinhaPcs = pcs;
  });
}

async function startNativeSender(page, signalUrl) {
  await page.goto(WEB, { waitUntil: 'domcontentloaded' });
  return page.evaluate(async (url) => {
    const state = { code: null, peerId: null, pcs: {}, log: [] };
    window.__enc = state;
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext('2d');
    let frame = 0;
    setInterval(() => {
      frame += 1;
      ctx.fillStyle = frame % 2 ? '#0b3d0b' : '#3d0b0b';
      ctx.fillRect(0, 0, 640, 360);
      ctx.fillStyle = '#ffffff';
      ctx.font = '64px sans-serif';
      ctx.fillText(String(frame), 40, 200);
    }, 50);
    const videoTrack = canvas.captureStream(30).getVideoTracks()[0];
    let audioTrack = null;
    try {
      const audioCtx = new AudioContext();
      await audioCtx.resume();
      const osc = audioCtx.createOscillator();
      const dest = audioCtx.createMediaStreamDestination();
      osc.connect(dest);
      osc.start();
      audioTrack = dest.stream.getAudioTracks()[0];
    } catch (error) {
      state.log.push('audio:' + error.message);
    }
    const media = new MediaStream(audioTrack ? [videoTrack, audioTrack] : [videoTrack]);
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error('socket do transmissor não abriu'));
    });
    ws.onmessage = async (ev) => {
      const msg = JSON.parse(ev.data);
      state.log.push(msg.type + (msg.from ? ':' + msg.from : ''));
      if (msg.type === 'room-created') {
        state.code = msg.code;
        state.peerId = msg.peerId;
        ws.send(JSON.stringify({ type: 'start-sharing' }));
        state.sharing = true;
      }
      if (msg.type === 'stream-requested') await originate(msg.from);
      if (msg.type === 'answer' && state.pcs[msg.from]) {
        try {
          await state.pcs[msg.from].setRemoteDescription(msg.sdp);
          state.log.push('answer-ok:' + msg.from);
        } catch (error) {
          state.log.push('answer-err:' + error.message);
        }
      }
      if (msg.type === 'ice-candidate' && state.pcs[msg.from] && msg.candidate) {
        try { await state.pcs[msg.from].addIceCandidate(msg.candidate); }
        catch (error) { state.log.push('ice-err:' + error.message); }
      }
    };
    async function originate(viewerId) {
      if (state.pcs[viewerId]) return;
      const pc = new RTCPeerConnection({ iceServers: [] });
      state.pcs[viewerId] = pc;
      pc.addTrack(videoTrack, media);
      if (audioTrack) pc.addTrack(audioTrack, media);
      const video = pc.getTransceivers().find((item) => item.sender.track && item.sender.track.kind === 'video');
      const caps = RTCRtpSender.getCapabilities('video');
      if (video && caps) {
        const h264 = caps.codecs.filter((codec) => codec.mimeType.toLowerCase() === 'video/h264');
        const rest = caps.codecs.filter((codec) => codec.mimeType.toLowerCase() !== 'video/h264');
        try { video.setCodecPreferences(h264.concat(rest)); } catch (error) { state.log.push('codec:' + error.message); }
      }
      pc.onicecandidate = (event) => {
        if (!event.candidate) return;
        ws.send(JSON.stringify({
          type: 'ice-candidate',
          to: viewerId,
          candidate: event.candidate.toJSON(),
          linkRole: 'receiver',
        }));
      };
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const sdp = pc.localDescription.sdp || '';
      state.log.push('offer-video:' + ((sdp.match(/m=video.*/) || [])[0] || ''));
      state.log.push('offer-dir:' + (sdp.includes('a=sendrecv') ? 'sendrecv' : 'other') + ' h264=' + /H264/i.test(sdp));
      ws.send(JSON.stringify({ type: 'offer', to: viewerId, sdp: pc.localDescription }));
    }
    ws.send(JSON.stringify({ type: 'create-room', nickname: 'nativo-teste' }));
    const started = Date.now();
    while (!state.sharing && Date.now() - started < 8000) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!state.sharing) throw new Error('a sala de teste não abriu: ' + state.log.join(','));
    return state.code;
  }, signalUrl);
}

async function joinRoom(page, nick, code) {
  await page.goto(WEB, { waitUntil: 'domcontentloaded' });
  await page.locator('#home-nickname').fill(nick);
  await page.locator('#join-code').fill(code);
  await page.getByRole('button', { name: 'Entrar na Sala' }).click();
  await page.waitForFunction(() => {
    const text = document.body?.innerText || '';
    return text.includes('Conectando à transmissão') || !!document.querySelector('[aria-label="Player da live assistida"]') || !!document.querySelector('[aria-label="Compartilhar Tela"]');
  }, null, { timeout: 20000 });
}

async function localMatrix(page) {
  return page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const ctx = canvas.getContext('2d');
    let n = 0;
    setInterval(() => {
      n += 1;
      ctx.fillStyle = n % 2 ? '#123' : '#321';
      ctx.fillRect(0, 0, 320, 180);
    }, 40);
    const track = canvas.captureStream(20).getVideoTracks()[0];

    async function run(name, mutate) {
      const video = document.createElement('video');
      video.muted = true;
      video.autoplay = true;
      video.playsInline = true;
      document.body.appendChild(video);
      const sender = new RTCPeerConnection();
      const receiver = new RTCPeerConnection();
      sender.onicecandidate = (event) => { if (event.candidate) receiver.addIceCandidate(event.candidate); };
      receiver.onicecandidate = (event) => { if (event.candidate) sender.addIceCandidate(event.candidate); };
      const stream = new MediaStream([track]);
      sender.addTrack(track, stream);
      const transceiver = sender.getTransceivers()[0];
      const caps = RTCRtpSender.getCapabilities('video');
      if (caps) {
        const h264 = caps.codecs.filter((codec) => codec.mimeType.toLowerCase() === 'video/h264');
        const rest = caps.codecs.filter((codec) => codec.mimeType.toLowerCase() !== 'video/h264');
        try { transceiver.setCodecPreferences(h264.concat(rest)); } catch { /* segue */ }
      }
      let bound = null;
      receiver.ontrack = (event) => { bound = mutate(event, video, receiver); };
      const offer = await sender.createOffer();
      await sender.setLocalDescription(offer);
      await receiver.setRemoteDescription(offer);
      const answer = await receiver.createAnswer();
      const applied = mutate.answer ? mutate.answer(answer.sdp || '') : answer.sdp;
      const local = new RTCSessionDescription({ type: 'answer', sdp: applied.local });
      const remote = new RTCSessionDescription({ type: 'answer', sdp: applied.remote });
      await receiver.setLocalDescription(local);
      await sender.setRemoteDescription(remote);
      await new Promise((resolve) => setTimeout(resolve, 2500));
      const result = {
        name,
        width: video.videoWidth,
        ready: video.readyState,
        time: Number(video.currentTime.toFixed(2)),
        bound,
      };
      sender.close();
      receiver.close();
      video.remove();
      return result;
    }

    const recvonly = (sdp) => sdp.replace(/a=sendrecv/g, 'a=recvonly').replace(/a=sendonly/g, 'a=recvonly');
    const same = (sdp) => ({ local: sdp, remote: sdp });
    const split = (sdp) => ({ local: sdp, remote: recvonly(sdp) });
    const bothRecv = (sdp) => ({ local: recvonly(sdp), remote: recvonly(sdp) });

    const useEvent = (event, video) => {
      video.srcObject = event.streams[0] || new MediaStream([event.track]);
      return 'event';
    };
    const useCopy = (event, video) => {
      video.srcObject = new MediaStream([event.track]);
      return 'copy';
    };
    const useEventThenDirection = (event, video, receiver) => {
      video.srcObject = event.streams[0] || new MediaStream([event.track]);
      for (const item of receiver.getTransceivers()) {
        if (item.receiver.track && item.receiver.track.kind === 'video') item.direction = 'recvonly';
      }
      return 'event+direction';
    };

    useEvent.answer = same;
    useCopy.answer = same;
    useEventThenDirection.answer = same;
    const eventSplit = (event, video) => useEvent(event, video);
    eventSplit.answer = split;
    const eventLocalRecv = (event, video) => useEvent(event, video);
    eventLocalRecv.answer = bothRecv;

    const rows = [];
    rows.push(await run('stream do ontrack', useEvent));
    rows.push(await run('cópia da faixa', useCopy));
    rows.push(await run('troca direção recvonly', useEventThenDirection));
    rows.push(await run('recvonly só no SDP remoto', eventSplit));
    rows.push(await run('recvonly também no setLocal', eventLocalRecv));
    return rows;
  });
}

async function main() {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
    ],
  });
  const report = [];
  try {
    const probe = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const matrixPage = await probe.newPage();
    await matrixPage.goto('about:blank');
    const matrix = await localMatrix(matrixPage);
    console.log('MATRIZ', JSON.stringify(matrix));
    report.push({ step: 'matriz local no Chrome', matrix });
    await probe.close();

    const hostContext = await browser.newContext();
    const host = await hostContext.newPage();
    const code = await startNativeSender(host, SIGNAL);
    await sleep(1500);
    report.push({ step: 'live nativa simulada já no ar', code });

    const viewerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await installProbe(viewerContext);
    const viewer = await viewerContext.newPage();
    const logs = [];
    viewer.on('console', (msg) => {
      const text = msg.text();
      if (text.includes('[WebRTC]') || text.includes('AbortError') || text.includes('play()')) logs.push(text);
    });
    await joinRoom(viewer, 'chrome-tarde', code);
    const first = await waitPaint(viewer, 20000);
    const hold = first.ok ? await holdPicture(viewer, 6000) : null;
    const decoded = await readDecoded(viewer).catch(() => []);
    const encLog = await host.evaluate(() => window.__enc.log);
    report.push({ step: 'chrome entra com a live já no ar', first, hold, decoded, encLog, logs: logs.slice(-20) });
    console.log('ENTRADA', JSON.stringify({ first, hold, decoded, encLog, logs: logs.slice(-20) }));

    const viewer2 = await viewerContext.newPage();
    await joinRoom(viewer2, 'chrome-2', code);
    const second = await waitPaint(viewer2, 20000);
    const still = await sampleVideo(viewer);
    report.push({ step: 'segundo chrome na mesma live', second, firstStillPainted: painted(still), still });
    console.log('SEGUNDO', JSON.stringify({ second, firstStillPainted: painted(still) }));

    await viewer.reload({ waitUntil: 'domcontentloaded' });
    const afterReload = await waitPaint(viewer, 20000);
    report.push({ step: 'chrome recarrega e entra de novo', afterReload });
    console.log('RELOAD', JSON.stringify(afterReload));

    const web = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await installProbe(web);
    const sharer = await web.newPage();
    const watcher = await web.newPage();
    await sharer.goto(WEB, { waitUntil: 'domcontentloaded' });
    await sharer.locator('#home-nickname').fill('web-host');
    await sharer.getByRole('button', { name: 'Criar Sala Agora' }).click();
    await sharer.waitForFunction(() => !!sessionStorage.getItem('telinha-room-session'), null, { timeout: 20000 });
    const webCode = await sharer.evaluate(() => {
      const raw = sessionStorage.getItem('telinha-room-session');
      if (!raw) return '';
      try { return JSON.parse(raw).code || ''; } catch { return ''; }
    });
    await sharer.locator('[aria-label="Compartilhar Tela"]').click();
    await sharer.getByRole('button', { name: 'Compartilhar', exact: true }).click();
    await sleep(1500);
    await joinRoom(watcher, 'web-tarde', webCode);
    const webPaint = await waitPaint(watcher, 20000);
    report.push({ step: 'web entra com compartilhamento web já no ar', webCode, webPaint });
    await web.close();
    await viewerContext.close();
    await hostContext.close();
  } finally {
    await browser.close();
  }

  const failed = [];
  const matrix = report[0].matrix || [];
  for (const row of matrix) {
    if (row.name === 'troca direção recvonly') continue;
    if (!(row.width > 0 && row.ready >= 2)) failed.push(`matriz: ${row.name}`);
  }
  for (const item of report.slice(1)) {
    if (item.first && !item.first.ok) failed.push(item.step);
    if (item.hold && !item.hold.stable) failed.push(`${item.step} instável`);
    if (item.hold && !item.hold.advanced) failed.push(`${item.step} relógio parado`);
    if (item.second && !item.second.ok) failed.push(item.step);
    if (item.firstStillPainted === false) failed.push('primeiro chrome perdeu a imagem');
    if (item.afterReload && !item.afterReload.ok) failed.push(item.step);
    if (item.webPaint && !item.webPaint.ok) failed.push(item.step);
  }
  console.log(JSON.stringify({ failed, report }, null, 2));
  if (failed.length) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
