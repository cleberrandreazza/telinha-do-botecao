#!/usr/bin/env node
// Posta o release note (docs/release-notes/<versão>.md) no canal do Discord, usando o bot.
//
//   node scripts/post-release-note.mjs --tag v0.1.22 [--dry-run]
//
// Variáveis: DISCORD_BOT_TOKEN e DISCORD_RELEASE_CHANNEL_ID (ID numérico do canal).
// Sem elas, o script avisa e sai com sucesso para não derrubar a release.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildPayloads, postReleaseNote, versionFromTag } from '../server/release-note.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const tagIndex = args.indexOf('--tag');
const tag = tagIndex >= 0 ? args[tagIndex + 1] : process.env.GITHUB_REF_NAME;
const version = versionFromTag(tag);
if (!version) {
  console.error(`Tag inválida: "${tag ?? ''}". Use algo como v0.1.22.`);
  process.exit(1);
}

let markdown;
try {
  markdown = await readFile(join(root, 'docs', 'release-notes', `${version}.md`), 'utf8');
} catch {
  console.log(`Sem release note em docs/release-notes/${version}.md; nada a postar.`);
  process.exit(0);
}

const repo = process.env.GITHUB_REPOSITORY;
const releaseUrl = repo ? `https://github.com/${repo}/releases/tag/v${version}` : undefined;

if (dryRun) {
  for (const [index, payload] of buildPayloads(markdown, { releaseUrl }).entries()) {
    console.log(`--- mensagem ${index + 1} (${payload.content.length} caracteres) ---\n${payload.content}\n`);
  }
  process.exit(0);
}

const token = process.env.DISCORD_BOT_TOKEN;
const channelId = process.env.DISCORD_RELEASE_CHANNEL_ID;
if (!token || !channelId) {
  console.log('DISCORD_BOT_TOKEN ou DISCORD_RELEASE_CHANNEL_ID não configurados; release note não postado.');
  process.exit(0);
}

try {
  const ids = await postReleaseNote({ token, channelId, markdown, releaseUrl });
  console.log(`Release note ${version} postado (${ids.length} mensagem(ns)).`);
} catch (error) {
  console.error(`Não consegui postar o release note: ${error.message}`);
  process.exit(1);
}
