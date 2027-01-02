#!/usr/bin/env node
// Backend falso para a prova real do Electron: fala o protocolo @telinha por linha.
import readline from 'node:readline';

process.stdout.write(`@telinha ${JSON.stringify({ type: 'ready' })}\n`);

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (!message || typeof message.id !== 'number') return;
  let value = null;
  if (message.cmd === 'prova_echo') {
    value = { cmd: message.cmd, args: message.args ?? {} };
  }
  process.stdout.write(`@telinha ${JSON.stringify({ type: 'response', id: message.id, ok: true, value })}\n`);
});
rl.on('close', () => process.exit(0));
