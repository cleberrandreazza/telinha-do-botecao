import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// Cada janela solta tem a propria entrada: sem o CSS global ela abre sem estilo nenhum.
for (const entry of ['main.tsx', 'pet-tool-main.tsx', 'pet-tool-chat.tsx']) {
  test(`a entrada ${entry} importa o CSS global`, () => {
    const source = readFileSync(new URL(`../${entry}`, import.meta.url), 'utf8');
    assert.ok(/^import '\.\/index\.css';/m.test(source));
  });
}
