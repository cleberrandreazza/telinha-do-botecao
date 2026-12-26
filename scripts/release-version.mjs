#!/usr/bin/env node
// Versão do app na branch de release.
//
//   node scripts/release-version.mjs prepare 0.1.43   grava a versão e cria a nota em branco
//   node scripts/release-version.mjs check 0.1.43     falha se versão ou nota não estiverem prontas
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const [command, version] = process.argv.slice(2);
if (!['prepare', 'check'].includes(command) || !/^\d+\.\d+\.\d+$/.test(version ?? '')) {
  console.error('Uso: node scripts/release-version.mjs prepare|check X.Y.Z');
  process.exit(1);
}

/** Onde a versão fica. O grupo 1 é o que vem antes do número. */
const FILES = [
  ['package.json', /^(\{\s*"name": "telinha-do-botecao",\s*"version": ")([^"]+)/],
  ['src-tauri/tauri.conf.json', /^([\s\S]*?\n  "version": ")([^"]+)/],
  ['src-tauri/Cargo.toml', /^(\[package\]\s+name = "telinha-do-botecao"\s+version = ")([^"]+)/],
  ['src-tauri/Cargo.lock', /(\nname = "telinha-do-botecao"\r?\nversion = ")([^"]+)/],
];
const PLACEHOLDER = '<!-- preencher antes de lançar -->';
const notePath = `docs/release-notes/${version}.md`;
const problems = [];

for (const [file, pattern] of FILES) {
  const text = readFileSync(join(root, file), 'utf8');
  const found = text.match(pattern)?.[2];
  if (!found) problems.push(`${file}: versão não encontrada`);
  else if (command === 'prepare') writeFileSync(join(root, file), text.replace(pattern, (_, before) => before + version));
  else if (found !== version) problems.push(`${file}: está em ${found}, esperado ${version}`);
}

const note = join(root, notePath);
if (command === 'prepare') {
  if (!existsSync(note)) writeFileSync(note, `# Telinha do Botecão ${version}\n\n${PLACEHOLDER}\n`);
} else if (!existsSync(note)) problems.push(`${notePath}: a nota não existe`);
else {
  const text = readFileSync(note, 'utf8');
  if (text.includes(PLACEHOLDER) || !text.replace(/^#.*$/gm, '').trim()) problems.push(`${notePath}: a nota está em branco`);
}

if (problems.length) {
  for (const problem of problems) console.error(`::error::${problem}`);
  process.exit(1);
}
console.log(command === 'prepare' ? `Versão ${version} gravada.` : `Versão ${version} pronta para lançar.`);
