import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDisplayMediaHandler } from '../media.mjs';
import { isAppUrl } from '../protocol.mjs';

const APP = 'telinha-app://tauri.localhost';

async function ask({ sources = [], response = 0, origin = APP }) {
  let dialogs = 0;
  const handler = createDisplayMediaHandler({
    desktopCapturer: { getSources: async () => { if (sources === 'erro') throw new Error('portal'); return sources; } },
    dialog: { showMessageBox: async () => { dialogs += 1; return { response }; } },
    getWindow: () => null,
    isAppUrl,
  });
  let reply;
  await handler({ securityOrigin: origin }, (value) => { reply = value; });
  return { reply, dialogs };
}

test('Wayland: a fonte única do seletor do sistema vai direto', async () => {
  const one = { id: 'screen:1', name: 'Tela' };
  assert.deepEqual(await ask({ sources: [one] }), { reply: { video: one }, dialogs: 0 });
});

test('X11: a pessoa escolhe na lista e pode cancelar', async () => {
  const sources = [{ id: 'screen:1', name: 'Tela' }, { id: 'window:2', name: 'Jogo' }];
  assert.deepEqual(await ask({ sources, response: 1 }), { reply: { video: sources[1] }, dialogs: 1 });
  assert.deepEqual(await ask({ sources, response: 2 }), { reply: null, dialogs: 1 });
});

test('cancelar, falhar ou pedir de outra origem não entrega captura', async () => {
  assert.equal((await ask({ sources: [] })).reply, null);
  assert.equal((await ask({ sources: 'erro' })).reply, null);
  assert.equal((await ask({ sources: [{ id: 's', name: 'T' }], origin: 'https://www.youtube.com' })).reply, null);
});
