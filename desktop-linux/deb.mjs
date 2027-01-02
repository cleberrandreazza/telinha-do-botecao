// Transforma a pasta montada por pack.mjs num pacote .deb (dpkg-deb).
// Uso: node desktop-linux/deb.mjs <pasta-do-app> <pasta-de-saida>
// Imprime o caminho do .deb gerado.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
export const PACKAGE = 'telinha-do-botecao';
export const APP_DIR = '/opt/telinha-do-botecao';
export const PROFILE_PATH = `/etc/apparmor.d/${PACKAGE}`;

export function versionFromTauriConf(jsonText) {
  const version = JSON.parse(jsonText).version;
  if (!version || !/^[0-9][0-9A-Za-z.+~-]*$/.test(version)) {
    throw new Error(`Versão inválida no tauri.conf.json: ${version}`);
  }
  return version;
}

export function debName(version) {
  return `${PACKAGE}_${version}_amd64.deb`;
}

export function apparmorProfile() {
  return [
    'abi <abi/4.0>,',
    'include <tunables/global>',
    `profile ${PACKAGE} ${APP_DIR}/telinha flags=(unconfined) {`,
    '  userns,',
    `  include if exists <local/${PACKAGE}>`,
    '}',
    '',
  ].join('\n');
}

export function desktopFile() {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Telinha do Botecão',
    'Comment=Assistir e compartilhar a tela com os amigos',
    `Exec=${APP_DIR}/telinha %u`,
    `Icon=${PACKAGE}`,
    'Terminal=false',
    'Categories=Network;AudioVideo;',
    `StartupWMClass=${PACKAGE}`,
    'MimeType=x-scheme-handler/telinha;',
    '',
  ].join('\n');
}

// Libs do ldd que as dependências base não cobrem, mapeadas para o pacote Debian.
const SONAME_DEPS = [
  [/^libwebkit2gtk-4\.1\.so\./, 'libwebkit2gtk-4.1-0'],
  [/^libwebkit2gtk-4\.0\.so\./, 'libwebkit2gtk-4.0-37'],
  [/^libsoup-3\.0\.so\./, 'libsoup-3.0-0'],
];

export function baseDepends() {
  return [
    'libgtk-3-0 | libgtk-3-0t64',
    'libnss3',
    'libasound2 | libasound2t64',
    'libgbm1',
    'libxss1',
    'libxtst6',
    'libnotify4',
    'xdg-utils',
    'libgomp1',
    'libstdc++6',
    'libatspi2.0-0 | libatspi2.0-0t64',
  ];
}

/** Dependências Extras a partir da saída do `ldd` (sonames das linhas). */
export function dependsFromLdd(lddOutput) {
  const deps = [];
  for (const line of lddOutput.split('\n')) {
    const soname = line.trim().split(/\s+/)[0];
    for (const [re, pkg] of SONAME_DEPS) {
      if (re.test(soname) && !deps.includes(pkg)) deps.push(pkg);
    }
  }
  return deps;
}

export function dependsList(lddOutput) {
  return [...baseDepends(), ...dependsFromLdd(lddOutput).filter((d) => !baseDepends().includes(d))];
}

/** Maior glibc pedida pelos binários: num sistema mais antigo eles nem abrem, então o pacote recusa. */
export function glibcFromSymbols(text) {
  const versions = [...text.matchAll(/\bGLIBC_2\.(\d+)/g)].map((match) => Number(match[1]));
  return versions.length ? `2.${Math.max(...versions)}` : null;
}

export function controlFile({ version, installedKb, backendLdd = '', glibc = null }) {
  const depends = [...(glibc ? [`libc6 (>= ${glibc})`] : []), ...dependsList(backendLdd)];
  return [
    `Package: ${PACKAGE}`,
    `Version: ${version}`,
    'Architecture: amd64',
    'Maintainer: Telinha do Botecão <cleberrandreazza@users.noreply.github.com>',
    'Section: video',
    'Priority: optional',
    `Installed-Size: ${installedKb}`,
    `Depends: ${depends.join(', ')}`,
    // gst: o driver que decodifica HEVC na NVIDIA precisa dela.
    'Recommends: pipewire-bin, libpipewire-0.3-0t64, libegl1, libgles2, libgstreamer-plugins-bad1.0-0',
    'Homepage: https://github.com/cleberrandreazza/telinha-do-botecao',
    'Description: Telinha do Botecão',
    ' Assistir e compartilhar a tela entre amigos pela rede, sem conta.',
    '',
  ].join('\n');
}

export function postinstScript() {
  return `#!/bin/sh
set -e
if command -v apparmor_parser >/dev/null 2>&1 && command -v aa-enabled >/dev/null 2>&1; then
  if aa-enabled >/dev/null 2>&1 && apparmor_parser --skip-kernel-load --debug ${PROFILE_PATH} >/dev/null 2>&1; then
    apparmor_parser -r -T -W ${PROFILE_PATH} >/dev/null 2>&1 || true
  fi
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t /usr/share/icons/hicolor >/dev/null 2>&1 || true
fi
exit 0
`;
}

export function postrmScript() {
  return `#!/bin/sh
set -e
# Na atualização o perfil fica: o app aberto ainda usa.
if [ "$1" != remove ] && [ "$1" != purge ]; then
  exit 0
fi
if command -v apparmor_parser >/dev/null 2>&1 && command -v aa-enabled >/dev/null 2>&1; then
  if aa-enabled >/dev/null 2>&1 && [ -f ${PROFILE_PATH} ]; then
    apparmor_parser -R ${PROFILE_PATH} >/dev/null 2>&1 || true
  fi
fi
if [ "$1" = purge ]; then
  rm -f ${PROFILE_PATH}
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t /usr/share/icons/hicolor >/dev/null 2>&1 || true
fi
exit 0
`;
}

export function copyrightText(licenseText) {
  const mit = licenseText.trimEnd();
  return `${mit}

---
Arquivos de terceiros levados junto em ${APP_DIR}:
- LICENSE: licença MIT do Electron.
- LICENSES.chromium.html: licenças do Chromium embutido no Electron.
- resources/LICENSE-FFMPEG.txt: FFmpeg (LGPL 2.1 ou posterior) e Opus (BSD), no programa telinha-ffmpeg.
- resources/va/LICENSE: nvidia-vaapi-driver (MIT).
- resources/telinha-tradutor: CTranslate2 (MIT) e oneDNN (Apache 2.0).
`;
}

/** Normaliza permissões: dirs 0755, executáveis 0755, demais 0644; chrome-sandbox 4755. */
export function normalizeTree(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      fs.chmodSync(full, 0o755);
      normalizeTree(full);
    } else if (entry.name === 'chrome-sandbox') {
      fs.chmodSync(full, 0o4755);
    } else {
      const mode = fs.statSync(full).mode;
      fs.chmodSync(full, mode & 0o111 ? 0o755 : 0o644);
    }
  }
}

function copyApp(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(src, dest, { recursive: true, verbatimSymlinks: true, force: true });
  normalizeTree(dest);
  const sandbox = path.join(dest, 'chrome-sandbox');
  if (!fs.existsSync(sandbox)) throw new Error(`Falta ${sandbox}`);
  fs.chmodSync(sandbox, 0o4755);
}

function readLdd(binary) {
  try {
    return execFileSync('ldd', [binary], { encoding: 'utf8' });
  } catch (error) {
    return `${error.stdout || ''}${error.stderr || ''}`;
  }
}

function readSymbols(files) {
  const isElf = (file) => fs.existsSync(file) && fs.readFileSync(file).subarray(1, 4).toString() === 'ELF';
  return files.filter(isElf)
    .map((file) => execFileSync('objdump', ['-T', file], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })).join('\n');
}

export function buildDeb(appDir, outDir) {
  appDir = path.resolve(appDir);
  outDir = path.resolve(outDir);
  for (const needed of ['telinha', 'chrome-sandbox', 'resources/telinha-backend']) {
    if (!fs.existsSync(path.join(appDir, needed))) throw new Error(`Pasta de app inválida, falta: ${needed}`);
  }
  const icon = path.join(root, 'src-tauri/icons/128x128.png');
  const iconFallback = path.join(appDir, 'resources/app/icon.png');
  const iconSrc = fs.existsSync(icon) ? icon : iconFallback;
  if (!fs.existsSync(iconSrc)) throw new Error('Falta o ícone 128x128.png');
  const version = versionFromTauriConf(fs.readFileSync(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
  const license = fs.readFileSync(path.join(root, 'LICENSE'), 'utf8');
  const backendLdd = readLdd(path.join(appDir, 'resources/telinha-backend'));

  const glibc = glibcFromSymbols(readSymbols(['telinha', 'resources/telinha-backend', 'resources/telinha-tradutor', 'resources/telinha-ffmpeg']
    .map((file) => path.join(appDir, file))));

  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'telinha-deb-'));
  try {
    copyApp(appDir, path.join(stage, 'opt/telinha-do-botecao'));
    const mk = (rel) => path.join(stage, rel);
    fs.mkdirSync(mk('DEBIAN'), { recursive: true });
    const installedKb = execFileSync('du', ['-sk', mk('opt/telinha-do-botecao')], { encoding: 'utf8' }).split(/\s+/)[0];
    fs.writeFileSync(mk('DEBIAN/control'), controlFile({ version, installedKb, backendLdd, glibc }));
    fs.writeFileSync(mk('DEBIAN/conffiles'), `${PROFILE_PATH}\n`);
    fs.writeFileSync(mk('DEBIAN/postinst'), postinstScript(), { mode: 0o755 });
    fs.writeFileSync(mk('DEBIAN/postrm'), postrmScript(), { mode: 0o755 });
    fs.mkdirSync(mk('etc/apparmor.d'), { recursive: true });
    fs.writeFileSync(mk(PROFILE_PATH.slice(1)), apparmorProfile());
    fs.mkdirSync(mk('usr/bin'), { recursive: true });
    fs.symlinkSync(`${APP_DIR}/telinha`, mk(`usr/bin/${PACKAGE}`));
    fs.mkdirSync(mk('usr/share/applications'), { recursive: true });
    fs.writeFileSync(mk(`usr/share/applications/${PACKAGE}.desktop`), desktopFile());
    fs.mkdirSync(mk('usr/share/icons/hicolor/128x128/apps'), { recursive: true });
    fs.copyFileSync(iconSrc, mk(`usr/share/icons/hicolor/128x128/apps/${PACKAGE}.png`));
    fs.mkdirSync(mk(`usr/share/doc/${PACKAGE}`), { recursive: true });
    fs.writeFileSync(mk(`usr/share/doc/${PACKAGE}/copyright`), copyrightText(license));
    fs.chmodSync(stage, 0o755);
    normalizeTree(stage);
    fs.mkdirSync(outDir, { recursive: true });
    const finalPath = path.join(outDir, debName(version));
    fs.rmSync(finalPath, { force: true });
    execFileSync('dpkg-deb', ['--root-owner-group', '-Zxz', '-b', stage, finalPath], { stdio: ['ignore', 'ignore', 'inherit'] });
    return finalPath;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [appDir, outDir] = process.argv.slice(2);
  if (!appDir || !outDir) {
    console.error('Uso: node desktop-linux/deb.mjs <pasta-do-app> <pasta-de-saida>');
    process.exit(1);
  }
  const started = Date.now();
  const file = buildDeb(appDir, outDir);
  const stats = fs.statSync(file);
  console.log(file);
  console.error(`Tamanho: ${(stats.size / 1024 / 1024).toFixed(1)} MiB em ${((Date.now() - started) / 1000).toFixed(1)} s`);
}
