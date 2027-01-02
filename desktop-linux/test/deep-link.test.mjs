import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deepLinksFrom, desktopEntry, registerDeepLink } from '../deep-link.mjs';

test('só links telinha:// saem dos argumentos', () => {
  const link = 'telinha://sala/ACCT22?discord_code=abc';
  assert.deepEqual(deepLinksFrom(['/app/telinha', '--flag', link, 'https://a.b/telinha://x', 'TELINHA://sala/AB234C']),
    [link, 'TELINHA://sala/AB234C']);
  assert.deepEqual(deepLinksFrom([`telinha://${'a'.repeat(3000)}`]), []);
});

test('caminho com espaço e símbolos fica protegido no atalho', () => {
  assert.match(desktopEntry('/home/a b/100%/telinha', '/i.png'), /^Exec="\/home\/a b\/100%%\/telinha" %u$/m);
  assert.match(desktopEntry('/a$b/telinha', '/i.png'), /^Exec="\/a\\\\\$b\/telinha" %u$/m);
});

test('registra o protocolo e atualiza o atalho quando a pasta muda', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'telinha-link-'));
  const calls = [];
  const exec = async (file, args) => { calls.push([file, ...args]); };
  const register = (execPath) => registerDeepLink({ execPath, iconPath: '/i.png', env: { XDG_DATA_HOME: data }, exec });
  try {
    await register('/um/telinha');
    await register('/um/telinha');
    assert.equal(calls.filter(([file]) => file === 'update-desktop-database').length, 1);
    await register('/dois/telinha');
    assert.match(fs.readFileSync(path.join(data, 'applications/telinha-do-botecao.desktop'), 'utf8'), /Exec="\/dois\/telinha" %u/);
    assert.deepEqual(calls.at(-1), ['xdg-mime', 'default', 'telinha-do-botecao.desktop', 'x-scheme-handler/telinha']);
    // Passou para o .deb: o atalho da pasta solta sai e o do sistema aparece.
    await register('/opt/telinha-do-botecao/telinha');
    assert.equal(fs.existsSync(path.join(data, 'applications/telinha-do-botecao.desktop')), false);
    assert.deepEqual(calls.at(-1), ['xdg-mime', 'default', 'telinha-do-botecao.desktop', 'x-scheme-handler/telinha']);
  } finally {
    fs.rmSync(data, { recursive: true, force: true });
  }
});
