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
for (const name of ['main.mjs', 'backend.mjs', 'commands.mjs', 'protocol.mjs', 'media.mjs', 'deep-link.mjs', 'video-decode.mjs', 'preload.cjs', 'package.json']) {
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
