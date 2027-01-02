// Monta a pasta pronta para uso do app Linux: Electron + interface + Rust de release.
// Uso: node desktop-linux/pack.mjs <pasta-nova>
// TELINHA_NVIDIA_VAAPI=<pasta do pacote nvidia-vaapi-driver aberto com dpkg-deb -x> leva junto o
// driver (MIT) que faz a NVIDIA decodificar HEVC.
// Antes: npm run build em web/ e cargo build --release --features tauri/custom-protocol.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const out = process.argv[2] && path.resolve(process.argv[2]);
if (!out) throw new Error('Informe a pasta de saída.');
if (fs.existsSync(out)) throw new Error(`A pasta já existe: ${out}`);

const electron = path.join(here, 'node_modules/electron/dist');
const backend = path.join(root, 'src-tauri/target/release/telinha-do-botecao');
const web = path.join(root, 'web/dist');
for (const needed of [electron, backend, path.join(web, 'index.html')]) {
  if (!fs.existsSync(needed)) throw new Error(`Falta gerar: ${needed}`);
}

fs.cpSync(electron, out, { recursive: true, verbatimSymlinks: true });
// Com outro nome no executável o Electron se reconhece como app empacotado.
fs.renameSync(path.join(out, 'electron'), path.join(out, 'telinha'));
const resources = path.join(out, 'resources');
fs.rmSync(path.join(resources, 'default_app.asar'), { force: true });

const app = path.join(resources, 'app');
fs.mkdirSync(app);
// Entra tudo que a casca usa; os scripts de montagem ficam de fora.
const BUILD_ONLY = new Set(['pack.mjs', 'deb.mjs']);
const shell = fs.readdirSync(here).filter((name) => /\.(mjs|cjs)$/.test(name) && !BUILD_ONLY.has(name));
for (const name of [...shell, 'package.json']) {
  fs.copyFileSync(path.join(here, name), path.join(app, name));
}
fs.copyFileSync(path.join(root, 'src-tauri/icons/128x128.png'), path.join(app, 'icon.png'));
// main.mjs procura a interface em ../web/dist.
fs.cpSync(web, path.join(resources, 'web/dist'), { recursive: true });
fs.copyFileSync(backend, path.join(resources, 'telinha-backend'));
fs.chmodSync(path.join(resources, 'telinha-backend'), 0o755);
const translator = path.join(root, 'translator/target/release/telinha-tradutor');
if (fs.existsSync(translator)) {
  fs.copyFileSync(translator, path.join(resources, 'telinha-tradutor'));
  fs.chmodSync(path.join(resources, 'telinha-tradutor'), 0o755);
} else {
  console.warn('Sem tradutor de legendas: rode cargo build --release em translator/.');
}
// FFmpeg LGPL só com áudio: toca AC3, E-AC3 e DTS, que o Chromium não decodifica.
const ffmpeg = process.env.TELINHA_FFMPEG;
if (ffmpeg) {
  fs.copyFileSync(ffmpeg, path.join(resources, 'telinha-ffmpeg'));
  fs.chmodSync(path.join(resources, 'telinha-ffmpeg'), 0o755);
  fs.copyFileSync(path.join(path.dirname(ffmpeg), 'LICENSE-FFMPEG.txt'), path.join(resources, 'LICENSE-FFMPEG.txt'));
} else {
  console.warn('Sem TELINHA_FFMPEG: filmes com áudio AC3, E-AC3 ou DTS ficam mudos.');
}
const vaapi = process.env.TELINHA_NVIDIA_VAAPI;
if (vaapi) {
  const va = path.join(resources, 'va');
  fs.mkdirSync(va);
  fs.copyFileSync(path.join(vaapi, 'usr/lib/x86_64-linux-gnu/dri/nvidia_drv_video.so'), path.join(va, 'nvidia_drv_video.so'));
  fs.copyFileSync(path.join(vaapi, 'usr/share/doc/nvidia-vaapi-driver/copyright'), path.join(va, 'LICENSE'));
} else {
  console.warn('Sem TELINHA_NVIDIA_VAAPI: na NVIDIA, vídeo HEVC depende do driver instalado no sistema.');
}
console.log(out);
