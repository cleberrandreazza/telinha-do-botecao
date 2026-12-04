import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  queueVisualUpdate,
  reduceDesktopVisualFlags,
  shouldPauseDesktopVisuals,
  takeHeldVisual,
  type HeldVisual,
} from './desktopVisualPause.ts';

test('pausa sem foco ou minimizada, e desenha com foco e janela aberta', () => {
  assert.equal(shouldPauseDesktopVisuals(true, false), false);
  assert.equal(shouldPauseDesktopVisuals(false, false), true);
  assert.equal(shouldPauseDesktopVisuals(true, true), true);
  assert.equal(shouldPauseDesktopVisuals(false, true), true);
});

test('o focus do DOM recupera a interface se o foco do Tauri se perdeu', () => {
  const hidden = reduceDesktopVisualFlags(
    { focused: true, minimized: false },
    { type: 'tauri-focus', focused: false },
  );
  assert.equal(shouldPauseDesktopVisuals(hidden.focused, hidden.minimized), true);
  const back = reduceDesktopVisualFlags(hidden, { type: 'dom-focus', minimized: false });
  assert.deepEqual(back, { focused: true, minimized: false });
  assert.equal(shouldPauseDesktopVisuals(back.focused, back.minimized), false);
});

test('leitura de minimização que falha no focus do DOM não deixa a pausa presa', () => {
  const stuck = { focused: false, minimized: true };
  const back = reduceDesktopVisualFlags(stuck, { type: 'dom-focus', minimized: null });
  assert.equal(shouldPauseDesktopVisuals(back.focused, back.minimized), false);
});

test('minimizada continua pausada mesmo com o focus do DOM', () => {
  const back = reduceDesktopVisualFlags(
    { focused: false, minimized: true },
    { type: 'dom-focus', minimized: true },
  );
  assert.equal(shouldPauseDesktopVisuals(back.focused, back.minimized), true);
  const restored = reduceDesktopVisualFlags(back, { type: 'tauri-resized', minimized: false });
  assert.equal(shouldPauseDesktopVisuals(restored.focused, restored.minimized), false);
});

test('sair da minimização sem foco continua pausada', () => {
  const minimized = reduceDesktopVisualFlags(
    { focused: false, minimized: false },
    { type: 'tauri-resized', minimized: true },
  );
  const restored = reduceDesktopVisualFlags(minimized, { type: 'tauri-resized', minimized: false });
  assert.equal(shouldPauseDesktopVisuals(restored.focused, restored.minimized), true);
});

test('enquanto pausa, só o valor mais recente espera para renderizar', () => {
  const held: HeldVisual<number> = { dirty: false, value: undefined };
  assert.equal(queueVisualUpdate(held, true, 1), false);
  assert.equal(queueVisualUpdate(held, true, 2), false);
  assert.deepEqual(takeHeldVisual(held, true), { ok: false });
  assert.deepEqual(takeHeldVisual(held, false), { ok: true, value: 2 });
  assert.deepEqual(takeHeldVisual(held, false), { ok: false });
  assert.equal(queueVisualUpdate(held, false, 3), true);
  assert.deepEqual(takeHeldVisual(held, false), { ok: false });
});

test('a pausa visual congela só animações contínuas, nunca as de entrada', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
  // `html.visual-pause *` congelava fade-in/slide-in no primeiro quadro (opacidade 0):
  // a coluna "Na sala" e o chat sumiam quando o app abria sem foco.
  const rule = /html\.visual-pause[^{]*\{/.exec(css)?.[0] ?? '';
  assert.ok(rule, 'regra da pausa visual existe');
  for (const entrance of ['fade-in', 'pop-in', 'rise-in', 'slide-in-right']) {
    assert.ok(rule.includes(`:not(.animate-${entrance})`), `${entrance} não pode ser pausada`);
  }
});
