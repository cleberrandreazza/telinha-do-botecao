// Monta a pasta pronta para uso do app Linux: Electron + interface + Rust de release.
// Uso: node desktop-linux/pack.mjs <pasta-nova>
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
for (const name of ['main.mjs', 'backend.mjs', 'commands.mjs', 'protocol.mjs', 'media.mjs', 'deep-link.mjs', 'preload.cjs', 'package.json']) {
  fs.copyFileSync(path.join(here, name), path.join(app, name));
}
fs.copyFileSync(path.join(root, 'src-tauri/icons/128x128.png'), path.join(app, 'icon.png'));
// main.mjs procura a interface em ../web/dist.
fs.cpSync(web, path.join(resources, 'web/dist'), { recursive: true });
fs.copyFileSync(backend, path.join(resources, 'telinha-backend'));
fs.chmodSync(path.join(resources, 'telinha-backend'), 0o755);
console.log(out);
