// Sonda da prévia local: abre no Chrome o mesmo código da janela (nativePreviewStream.ts) e
// troca offer/answer por arquivos com o teste `chrome_plays_the_local_preview` (cargo).
// Precisa do Vite em :3000 e do Chrome instalado. Uso: node scripts/local-preview-probe.mjs <pasta>
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { chromium } = createRequire(new URL('./viewer-bot/package.json', import.meta.url))('playwright');
const dir = process.argv[2];
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  await page.exposeFunction('probeInvoke', async (command, args) => {
    if (command !== 'open_local_preview') return undefined;
    writeFileSync(join(dir, 'offer.tmp'), args.sdp);
    writeFileSync(join(dir, 'offer.ready'), '1');
    const until = Date.now() + 10_000;
    while (!existsSync(join(dir, 'answer.ready'))) {
      if (Date.now() > until) throw new Error('sem answer');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return readFileSync(join(dir, 'answer.sdp'), 'utf8');
  });
  await page.goto('http://localhost:3000/pet-tool-preview.html');
  const result = await page.evaluate(async () => {
    const { startNativePreview } = await import('/src/lib/nativePreviewStream.ts');
    const video = document.createElement('video');
    video.muted = true;
    document.body.append(video);
    return new Promise((resolve) => {
      const stop = startNativePreview({
        invoke: window.probeInvoke,
        createPeer: () => new RTCPeerConnection(),
        createId: () => crypto.randomUUID(),
      }, (stream) => { video.srcObject = stream; void video.play().catch(() => {}); });
      const started = Date.now();
      const timer = setInterval(() => {
        const frames = video.getVideoPlaybackQuality().totalVideoFrames;
        if (frames < 60 && Date.now() - started < 15_000) return;
        clearInterval(timer);
        resolve({ width: video.videoWidth, height: video.videoHeight, frames });
        stop();
      }, 100);
    });
  });
  writeFileSync(join(dir, 'result.txt'), `${result.width}x${result.height} ${result.frames}`);
} finally {
  await browser.close();
}
