import test from 'node:test';
import assert from 'node:assert/strict';
import { createCommands } from '../commands.mjs';

function makeWindow(label) {
  const state = { maximized: false, minimized: false, visible: true, focused: false, size: [1280, 800], pos: [10, 20] };
  const calls = [];
  const sent = [];
  const win = {
    label, state, calls, sent,
    webContents: { send(channel, message) { sent.push({ channel, message }); } },
    close: () => calls.push('close'),
    destroy: () => calls.push('destroy'),
    minimize: () => { state.minimized = true; calls.push('minimize'); },
    restore: () => { state.minimized = false; calls.push('restore'); },
    maximize: () => { state.maximized = true; calls.push('maximize'); },
    unmaximize: () => { state.maximized = false; calls.push('unmaximize'); },
    show: () => { state.visible = true; calls.push('show'); },
    hide: () => { state.visible = false; calls.push('hide'); },
    focus: () => { state.focused = true; calls.push('focus'); },
    isMaximized: () => state.maximized,
    isMinimized: () => state.minimized,
    isFocused: () => state.focused,
    isVisible: () => state.visible,
    isDestroyed: () => false,
    getContentSize: () => state.size,
    getSize: () => state.size,
    getBounds: () => ({ x: state.pos[0], y: state.pos[1], width: state.size[0], height: state.size[1] }),
    getContentBounds: () => ({ x: state.pos[0], y: state.pos[1], width: state.size[0], height: state.size[1] }),
    getPosition: () => state.pos,
    setContentSize: (w, h) => { state.size = [w, h]; calls.push(['setContentSize', w, h]); },
    setPosition: (x, y) => { state.pos = [x, y]; },
  };
  return win;
}

function setup() {
  const windows = new Map([['main', makeWindow('main')], ['pet', makeWindow('pet')]]);
  const backendCalls = [];
  const backend = {
    invoke: async (cmd, args) => { backendCalls.push({ cmd, args }); return { backend: cmd }; },
  };
  const opened = [];
  const shell = { openExternal: async (url) => { opened.push(url); } };
  const app = { quit: () => { app.quitted = true; }, relaunch: (options) => { app.relaunches.push(options); } };
  app.relaunches = [];
  const commands = createCommands({
    windows, backend, shell, app,
    powerMonitor: { getSystemIdleTime: () => 12.5 },
    screen: {
      getCursorScreenPoint: () => ({ x: 100, y: 100 }),
      getDisplayMatching: () => ({ scaleFactor: 1 }),
    },
  });
  const sender = (label = 'main') => ({ webContents: windows.get(label).webContents, label });
  return { windows, backendCalls, opened, shell, app, commands, sender };
}

test('comando do Rust vai ao backend; plugin desconhecido é rejeitado', async () => {
  const { commands, backendCalls, sender } = setup();
  const result = await commands.handle('load_pet_settings', { a: 1 }, sender());
  assert.deepEqual(result, { backend: 'load_pet_settings' });
  assert.equal(backendCalls.length, 1);
  await assert.rejects(commands.handle('plugin:coisa|fazer', {}, sender()), /plugin não suportado/);
});

test('pet indisponível no Linux', async () => {
  const { commands, sender, backendCalls } = setup();
  assert.equal(await commands.handle('get_pet_visible', {}, sender()), false);
  for (const cmd of ['show_pet_window', 'hide_pet_window', 'set_pet_room_active',
    'apply_pet_settings', 'move_pet_to_corner', 'drag_pet_window', 'set_pet_panel', 'open_pet_tool_window']) {
    await assert.rejects(commands.handle(cmd, {}, sender()), /Pet indisponível no Linux/);
  }
  assert.equal(backendCalls.length, 0);
});

test('registro manual de link e global-shortcut rejeitam com mensagem em português', async () => {
  const { commands, sender } = setup();
  assert.equal(await commands.handle('plugin:deep-link|get_current', {}, sender()), null);
  await assert.rejects(commands.handle('plugin:deep-link|register', {}, sender()), /registra telinha/);
  await assert.rejects(commands.handle('plugin:global-shortcut|register', {}, sender()), /Atalho global não está disponível/);
});

test('open_external_url só aceita http e https', async () => {
  const { commands, sender, opened } = setup();
  await commands.handle('open_external_url', { url: 'https://exemplo.test/a' }, sender());
  await commands.handle('open_external_url', { url: 'http://exemplo.test/b' }, sender());
  assert.deepEqual(opened, ['https://exemplo.test/a', 'http://exemplo.test/b']);
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'telinha://x', '', 'http://a b']) {
    await assert.rejects(commands.handle('open_external_url', { url }, sender()), /link recusado/);
  }
});

test('plugin:os e system_idle_ms', async () => {
  const { commands, sender } = setup();
  assert.equal(await commands.handle('plugin:os|platform', {}, sender()), 'linux');
  assert.equal(await commands.handle('plugin:os|os_type', {}, sender()), 'linux');
  assert.equal(await commands.handle('system_idle_ms', {}, sender()), 12500);
});

test('janela principal: mostrar, esconder, modo, borda e sair', async () => {
  const { commands, sender, windows, app } = setup();
  const main = windows.get('main');
  main.state.minimized = true;
  await commands.handle('show_main_window', {}, sender());
  assert.equal(main.state.minimized, false);
  assert.deepEqual(main.calls.slice(-3), ['restore', 'show', 'focus']);
  // Sem bandeja, esconder deixaria o app sem volta.
  await commands.handle('hide_main_window', {}, sender());
  assert.notEqual(main.state.visible, false);
  await commands.handle('set_main_window_mode', { compact: true, mode: 'home' }, sender());
  assert.deepEqual(main.state.size, [820, 620]);
  await commands.handle('set_main_window_mode', { compact: false, mode: 'join-room' }, sender());
  assert.deepEqual(main.state.size, [820, 620]);
  await commands.handle('set_main_window_mode', { compact: false }, sender());
  assert.deepEqual(main.state.size, [1280, 800]);
  assert.equal(await commands.handle('set_window_border_color', { background: [1, 2, 3] }, sender()), null);
  assert.equal(await commands.handle('set_native_titlebar', { native: true }, sender()), null);
  await commands.handle('exit_application', {}, sender());
  assert.equal(app.quitted, true);
});

test('plugin:window comandos básicos', async () => {
  const { commands, sender, windows } = setup();
  const main = windows.get('main');
  await commands.handle('plugin:window|minimize', { label: 'main' }, sender());
  assert.equal(await commands.handle('plugin:window|is_minimized', { label: 'main' }, sender()), true);
  await commands.handle('plugin:window|toggle_maximize', { label: 'main' }, sender());
  assert.equal(await commands.handle('plugin:window|is_maximized', { label: 'main' }, sender()), true);
  await commands.handle('plugin:window|toggle_maximize', { label: 'main' }, sender());
  assert.equal(await commands.handle('plugin:window|is_maximized', { label: 'main' }, sender()), false);
  await commands.handle('plugin:window|maximize', { label: 'main' }, sender());
  await commands.handle('plugin:window|unmaximize', { label: 'main' }, sender());
  await commands.handle('plugin:window|close', { label: 'main' }, sender());
  assert.ok(main.calls.includes('close'));
  assert.equal(await commands.handle('plugin:window|is_visible', { label: 'main' }, sender()), true);
  await assert.rejects(commands.handle('plugin:window|coisa_estranha', { label: 'main' }, sender()), /não suportado/);
});

test('eventos: listen, emit, emit_to entre janelas e unlisten', async () => {
  const { commands, sender, windows } = setup();
  const main = windows.get('main');
  const pet = windows.get('pet');
  const mainId = await commands.handle('plugin:event|listen', { event: 'teste', target: { kind: 'Any' }, handler: 11 }, sender('main'));
  const petId = await commands.handle('plugin:event|listen', { event: 'teste', target: { kind: 'Any' }, handler: 22 }, sender('pet'));

  await commands.handle('plugin:event|emit', { event: 'teste', payload: { n: 1 } }, sender('main'));
  assert.equal(main.sent.length, 1);
  assert.equal(pet.sent.length, 1);
  assert.deepEqual(main.sent[0], {
    channel: 'telinha:event',
    message: { callbackId: 11, eventId: mainId, event: 'teste', payload: { n: 1 } },
  });

  await commands.handle('plugin:event|emit_to', { target: { kind: 'AnyLabel', label: 'pet' }, event: 'teste', payload: { n: 2 } }, sender('main'));
  assert.equal(main.sent.length, 1);
  assert.equal(pet.sent.length, 2);
  assert.equal(pet.sent[1].message.eventId, petId);

  await commands.handle('plugin:event|unlisten', { event: 'teste', eventId: mainId }, sender('main'));
  await commands.handle('plugin:event|emit', { event: 'teste', payload: { n: 3 } }, sender('main'));
  assert.equal(main.sent.length, 1);
  assert.equal(pet.sent.length, 3);
});

test('eventos de janela usam o formato do Tauri e vão só para a janela', async () => {
  const { commands, sender, windows } = setup();
  const main = windows.get('main');
  const pet = windows.get('pet');
  const id = await commands.handle('plugin:event|listen', { event: 'tauri://resize', target: { kind: 'Any' }, handler: 5 }, sender('main'));
  await commands.handle('plugin:event|listen', { event: 'tauri://resize', target: { kind: 'Any' }, handler: 6 }, sender('pet'));
  await commands.handle('plugin:event|listen', { event: 'tauri://focus', target: { kind: 'Any' }, handler: 7 }, sender('main'));
  commands.emitWindowEvent('main', 'tauri://resize', { width: 1280, height: 800 });
  assert.deepEqual(main.sent[0].message, {
    callbackId: 5, eventId: id, event: 'tauri://resize', payload: { width: 1280, height: 800 },
  });
  assert.equal(pet.sent.length, 0);
  commands.emitBackendEvent('tauri://focus', null);
  assert.equal(main.sent.length, 2);
  assert.equal(main.sent[1].message.event, 'tauri://focus');
  assert.equal(main.sent[1].message.payload, null);
  commands.emitWindowEvent('main', 'tauri://blur', null);
  assert.equal(main.sent.length, 2);
});

test('recarregar a página esquece só os ouvintes dela', async () => {
  const { commands, sender } = setup();
  const own = sender();
  await commands.handle('plugin:event|listen', { event: 'x', target: { kind: 'Any' }, handler: 1 }, own);
  commands.forgetListeners({});
  assert.equal(commands.listeners.size, 1);
  commands.forgetListeners(own.webContents);
  assert.equal(commands.listeners.size, 0);
});

test('atualização instalada reabre o app sem argumentos e fecha pelo before-quit', async () => {
  const { windows, commands, sender, app } = setup();
  const result = await commands.handle('install_portable_update', { x: 1 }, sender());
  assert.deepEqual(result, { backend: 'install_portable_update' });
  assert.deepEqual(app.relaunches, [{ args: [] }]);
  assert.equal(app.quitted, true);
  assert.equal(windows.get('main').calls.length, 0);
});

test('falha na atualização não reabre nem fecha o app', async () => {
  const windows = new Map([['main', makeWindow('main')]]);
  const backend = { invoke: async () => { throw new Error('A instalação foi cancelada.'); } };
  const app = { quit: () => { app.quitted = true; }, relaunch: () => { app.relaunched = true; } };
  const commands = createCommands({
    windows, backend, shell: { openExternal: async () => {} }, app,
    powerMonitor: { getSystemIdleTime: () => 0 },
    screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayMatching: () => ({ scaleFactor: 1 }) },
  });
  await assert.rejects(commands.handle('install_portable_update', {}, { webContents: windows.get('main').webContents, label: 'main' }), /cancelada/);
  assert.equal(app.relaunched, undefined);
  assert.equal(app.quitted, undefined);
});
