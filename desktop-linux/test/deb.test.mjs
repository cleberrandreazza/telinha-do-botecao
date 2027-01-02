import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  apparmorProfile, buildDeb, controlFile, copyrightText, debName, dependsFromLdd,
  dependsList, desktopFile, normalizeTree, postinstScript, postrmScript, versionFromTauriConf,
  glibcFromSymbols,
} from '../deb.mjs';

test('versão vem do tauri.conf.json e nome do arquivo segue o contrato', () => {
  assert.equal(versionFromTauriConf('{"version":"0.1.51"}'), '0.1.51');
  assert.equal(debName('0.1.51'), 'telinha-do-botecao_0.1.51_amd64.deb');
  assert.throws(() => versionFromTauriConf('{"version":"a b"}'));
});

test('perfil do AppArmor tem abi, include e flags unconfined', () => {
  const p = apparmorProfile();
  assert.match(p, /^abi <abi\/4\.0>,$/m);
  assert.match(p, /^include <tunables\/global>$/m);
  assert.match(p, /^profile telinha-do-botecao \/opt\/telinha-do-botecao\/telinha flags=\(unconfined\) \{$/m);
  assert.match(p, /^\s+userns,$/m);
  // O AppArmor 4.0 do Ubuntu 24.04 não conhece exec_path e recusaria o perfil inteiro.
  assert.doesNotMatch(p, /@\{/);
  assert.match(p, /^\s+include if exists <local\/telinha-do-botecao>$/m);
});

test('atalho .desktop aponta para o executável e declara o esquema', () => {
  const d = desktopFile();
  assert.match(d, /^Name=Telinha do Botecão$/m);
  assert.match(d, /^Exec=\/opt\/telinha-do-botecao\/telinha %u$/m);
  assert.match(d, /^Icon=telinha-do-botecao$/m);
  assert.match(d, /^Categories=Network;AudioVideo;$/m);
  assert.match(d, /^StartupWMClass=telinha-do-botecao$/m);
  assert.match(d, /^MimeType=x-scheme-handler\/telinha;$/m);
});

test('dependências base e extras do ldd do backend (webkit2gtk)', () => {
  const base = dependsList('');
  assert.ok(base.includes('libgtk-3-0 | libgtk-3-0t64'));
  assert.ok(base.includes('libasound2 | libasound2t64'));
  assert.ok(base.includes('libatspi2.0-0 | libatspi2.0-0t64'));
  assert.ok(base.some((d) => d === 'pipewire-bin') === false);
  const ldd = '\tlibwebkit2gtk-4.1.so.0 => /usr/lib/libwebkit2gtk-4.1.so.0 (0x1)\n\tlibgtk-3.so.0 => /usr/lib/libgtk-3.so.0 (0x2)\n';
  assert.deepEqual(dependsFromLdd(ldd), ['libwebkit2gtk-4.1-0']);
  assert.ok(dependsList(ldd).includes('libwebkit2gtk-4.1-0'));
  assert.equal(dependsList(ldd).filter((d) => d === 'libwebkit2gtk-4.1-0').length, 1);
});

test('control traz pacote, arquitetura, Depends, Recommends e tamanho', () => {
  const c = controlFile({ version: '0.1.51', installedKb: 1234, backendLdd: 'libwebkit2gtk-4.1.so.0 => /x (0x1)' });
  assert.match(c, /^Package: telinha-do-botecao$/m);
  assert.match(c, /^Version: 0\.1\.51$/m);
  assert.match(c, /^Architecture: amd64$/m);
  assert.match(c, /^Installed-Size: 1234$/m);
  assert.match(c, /^Depends: .*libwebkit2gtk-4\.1-0$/m);
  assert.match(c, /^Recommends: pipewire-bin, libpipewire-0\.3-0t64, libegl1, libgles2, libgstreamer-plugins-bad1\.0-0$/m);
});

test('postinst só carrega o perfil se AppArmor estiver ligado e aceitar o perfil', () => {
  const s = postinstScript();
  assert.match(s, /^#!\/bin\/sh\nset -e/m);
  assert.match(s, /aa-enabled/);
  assert.match(s, /apparmor_parser --skip-kernel-load --debug \/etc\/apparmor\.d\/telinha-do-botecao/);
  assert.match(s, /apparmor_parser -r -T -W \/etc\/apparmor\.d\/telinha-do-botecao/);
  assert.match(s, /update-desktop-database/);
  assert.match(s, /gtk-update-icon-cache/);
  assert.doesNotMatch(s, /apt|curl|wget/);
});

test('postrm descarrega o perfil e apaga no purge', () => {
  const s = postrmScript();
  assert.match(s, /^#!\/bin\/sh\nset -e/m);
  assert.match(s, /apparmor_parser -R/);
  assert.ok(s.includes('"$1" = purge'));
  assert.match(s, /rm -f \/etc\/apparmor\.d\/telinha-do-botecao/);
});

test('copyright traz MIT e menção às licenças do Electron', () => {
  const c = copyrightText('MIT License\n\nCopyright (c) 2026\n');
  assert.match(c, /^MIT License/);
  assert.match(c, /LICENSE/);
  assert.match(c, /LICENSES\.chromium\.html/);
});

test('normalizeTree deixa executável 0755, comum 0644 e chrome-sandbox 4755', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telinha-perm-'));
  try {
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(dir, 'run'), 'x', { mode: 0o775 });
    fs.writeFileSync(path.join(dir, 'sub/data'), 'x', { mode: 0o666 });
    fs.writeFileSync(path.join(dir, 'chrome-sandbox'), 'x', { mode: 0o755 });
    normalizeTree(dir);
    assert.equal(fs.statSync(path.join(dir, 'sub')).mode & 0o7777, 0o755);
    assert.equal(fs.statSync(path.join(dir, 'run')).mode & 0o7777, 0o755);
    assert.equal(fs.statSync(path.join(dir, 'sub/data')).mode & 0o7777, 0o644);
    assert.equal(fs.statSync(path.join(dir, 'chrome-sandbox')).mode & 0o7777, 0o4755);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('monta um .deb pequeno de verdade e confere estrutura e permissões', { skip: !fs.existsSync('/usr/bin/dpkg-deb') }, () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'telinha-debtest-'));
  try {
    const app = path.join(work, 'app');
    fs.mkdirSync(path.join(app, 'resources'), { recursive: true });
    fs.writeFileSync(path.join(app, 'telinha'), '#!/bin/sh\n', { mode: 0o775 });
    fs.writeFileSync(path.join(app, 'chrome-sandbox'), 'x', { mode: 0o755 });
    fs.writeFileSync(path.join(app, 'resources/telinha-backend'), '#!/bin/sh\n', { mode: 0o775 });
    const out = path.join(work, 'out');
    const file = buildDeb(app, out);
    assert.equal(path.basename(file), debName(versionFromTauriConf(fs.readFileSync(path.join(import.meta.dirname, '../../src-tauri/tauri.conf.json'), 'utf8'))));
    const contents = execFileSync('dpkg-deb', ['-c', file], { encoding: 'utf8' });
    assert.match(contents, / \.\/opt\/telinha-do-botecao\/chrome-sandbox$/m);
    const sandboxLine = contents.split('\n').find((l) => l.endsWith('./opt/telinha-do-botecao/chrome-sandbox'));
    assert.match(sandboxLine, /^-rwsr-xr-x root\/root/);
    assert.match(contents, / \.\/usr\/bin\/telinha-do-botecao -> \/opt\/telinha-do-botecao\/telinha$/m);
    assert.match(contents, / \.\/etc\/apparmor\.d\/telinha-do-botecao$/m);
    assert.match(contents, / \.\/usr\/share\/applications\/telinha-do-botecao\.desktop$/m);
    assert.match(contents, / \.\/usr\/share\/icons\/hicolor\/128x128\/apps\/telinha-do-botecao\.png$/m);
    assert.match(contents, / \.\/usr\/share\/doc\/telinha-do-botecao\/copyright$/m);
    const control = execFileSync('dpkg-deb', ['-f', file], { encoding: 'utf8' });
    assert.match(control, /^Package: telinha-do-botecao$/m);
    const conffiles = execFileSync('dpkg-deb', ['--ctrl-tarfile', file], { encoding: 'buffer' });
    assert.ok(conffiles.length > 0);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test('o pacote exige a maior glibc pedida pelos binários', () => {
  assert.equal(glibcFromSymbols('(GLIBC_2.4) a\n(GLIBC_2.39) b\n(GLIBCXX_3.4.30) c\n(GLIBC_2.38) d'), '2.39');
  assert.equal(glibcFromSymbols(''), null);
  assert.match(controlFile({ version: '1.0.0', installedKb: '1', glibc: '2.39' }), /^Depends: libc6 \(>= 2\.39\), /m);
});

test('atualizar o pacote não descarrega o perfil do app aberto', () => {
  const script = postrmScript();
  assert.ok(script.indexOf('exit 0') < script.indexOf('apparmor_parser -R'));
});
