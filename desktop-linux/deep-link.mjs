// Links `telinha://` no Linux: o sistema abre o app com o link no argumento.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DESKTOP_FILE = 'telinha-do-botecao.desktop';
const MIME = 'x-scheme-handler/telinha';

/** Só links do app; o Rust confere código, ticket e convite. */
export function deepLinksFrom(argv) {
  return argv.filter((arg) => /^telinha:/i.test(arg) && arg.length <= 2048);
}

/** Valor entre aspas na linha Exec, como pede a especificação dos arquivos .desktop. */
function quoteExec(value) {
  return `"${value.replace(/(["`$\\])/g, '\\$1').replace(/\\/g, '\\\\').replace(/%/g, '%%')}"`;
}

export function desktopEntry(execPath, iconPath) {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Telinha do Botecão',
    'Comment=Assistir e compartilhar a tela com os amigos',
    `Exec=${quoteExec(execPath)} %u`,
    `Icon=${iconPath}`,
    'Terminal=false',
    'Categories=Network;AudioVideo;',
    'StartupWMClass=telinha-do-botecao',
    `MimeType=${MIME};`,
    '',
  ].join('\n');
}

const run = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: 10_000 }, (error) => (error ? reject(error) : resolve()));
});

/** Registra o app como dono de `telinha://` a cada abertura: a pasta pode ter mudado de lugar. */
export async function registerDeepLink({ execPath, iconPath, env = process.env, exec = run }) {
  const data = env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share');
  const dir = path.join(data, 'applications');
  const file = path.join(dir, DESKTOP_FILE);
  const entry = desktopEntry(execPath, iconPath);
  // Instalado pelo .deb, quem manda é o atalho do sistema; um nosso, de uma pasta solta, o esconderia.
  if (execPath.startsWith('/opt/telinha-do-botecao/')) {
    fs.rmSync(file, { force: true });
    await exec('xdg-mime', ['default', DESKTOP_FILE, MIME]);
    return;
  }
  let current = null;
  try { current = fs.readFileSync(file, 'utf8'); } catch { /* primeira abertura */ }
  if (current !== entry) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, entry);
    // Alguns ambientes só enxergam o atalho pelo índice; sem a ferramenta, o padrão abaixo basta.
    await exec('update-desktop-database', [dir]).catch(() => {});
  }
  await exec('xdg-mime', ['default', DESKTOP_FILE, MIME]);
}
