// Comandos tratados no Electron (janela, eventos, SO, pet) e roteamento para o Rust.
const PET_UNAVAILABLE = 'Pet indisponível no Linux';
const PET_COMMANDS = new Set(['show_pet_window', 'hide_pet_window', 'set_pet_room_active',
  'apply_pet_settings', 'move_pet_to_corner', 'drag_pet_window', 'set_pet_panel', 'open_pet_tool_window']);
const NOOP_COMMANDS = new Set(['set_window_border_color', 'set_native_titlebar']);

function httpOnly(raw) {
  if (typeof raw !== 'string') return null;
  const url = raw.trim();
  if (!url || url.length > 2048) return null;
  if (/[\u0000-\u001f\u007f]/.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return url;
  } catch {
    return null;
  }
}

export function createCommands({ windows, backend, shell, powerMonitor, screen, app }) {
  const listeners = new Map();
  let nextEventId = 1;

  function targetLabelOf(target) {
    if (!target || target.kind === 'Any') return undefined;
    if (target.kind === 'App') return null;
    return typeof target.label === 'string' ? target.label : undefined;
  }

  function deliver(event, payload, targetLabel) {
    if (targetLabel === null) return;
    for (const listener of [...listeners.values()]) {
      if (listener.event !== event) continue;
      if (typeof targetLabel === 'string' && listener.label !== targetLabel) continue;
      try {
        listener.wc.send('telinha:event', {
          callbackId: listener.callbackId,
          eventId: listener.eventId,
          event,
          payload,
        });
      } catch { /* janela fechando */ }
    }
  }

  function emitWindowEvent(label, event, payload) { deliver(event, payload, label); }
  function emitBackendEvent(event, payload) { deliver(event, payload); }

  function windowFor(args, sender) {
    const label = typeof args?.label === 'string' ? args.label : sender.label;
    const win = windows.get(label);
    if (!win) throw new Error('Janela indisponível.');
    return win;
  }

  function mainWindow() {
    const win = windows.get('main');
    if (!win) throw new Error('Janela principal indisponível.');
    return win;
  }

  function forgetListeners(webContents) {
    for (const [id, listener] of listeners) if (listener.wc === webContents) listeners.delete(id);
  }

  function scaleOf(win) {
    try {
      return screen.getDisplayMatching(win.getBounds()).scaleFactor || 1;
    } catch {
      return 1;
    }
  }

  function windowCommand(name, args, sender) {
    const win = windowFor(args, sender);
    switch (name) {
      case 'close': win.close(); break;
      case 'destroy': win.destroy?.(); break;
      case 'minimize': win.minimize(); break;
      case 'unminimize':
        if (typeof win.restore === 'function') win.restore();
        else win.unminimize?.();
        break;
      case 'maximize': win.maximize(); break;
      case 'unmaximize': win.unmaximize(); break;
      case 'toggle_maximize':
        if (win.isMaximized()) win.unmaximize();
        else win.maximize();
        break;
      case 'show': win.show(); break;
      case 'hide': win.hide(); break;
      case 'set_focus': win.focus(); break;
      case 'center': win.center?.(); break;
      // Quem arrasta é a barra do sistema.
      case 'start_dragging': break;
      case 'is_maximized': return win.isMaximized();
      case 'is_minimized': return win.isMinimized();
      case 'is_focused': return win.isFocused();
      case 'is_visible': return win.isVisible();
      case 'is_fullscreen': return win.isFullScreen?.() ?? false;
      case 'is_decorated': return true;
      case 'is_resizable': return win.isResizable?.() ?? true;
      case 'is_maximizable': return win.isMaximizable?.() ?? true;
      case 'is_minimizable': return win.isMinimizable?.() ?? true;
      case 'is_closable': return win.isClosable?.() ?? true;
      case 'scale_factor': return scaleOf(win);
      case 'inner_size': {
        const scale = scaleOf(win);
        const [width, height] = win.getContentSize();
        return { width: Math.round(width * scale), height: Math.round(height * scale) };
      }
      case 'outer_size': {
        const scale = scaleOf(win);
        const [width, height] = win.getSize();
        return { width: Math.round(width * scale), height: Math.round(height * scale) };
      }
      case 'inner_position': {
        const b = win.getContentBounds();
        return { x: b.x, y: b.y };
      }
      case 'outer_position': {
        const [x, y] = win.getPosition();
        return { x, y };
      }
      case 'set_size': win.setContentSize(Math.round(args.width), Math.round(args.height)); break;
      case 'set_position': win.setPosition(Math.round(args.x), Math.round(args.y)); break;
      case 'set_min_size': win.setMinimumSize?.(Math.round(args.width), Math.round(args.height)); break;
      case 'set_max_size': win.setMaximumSize?.(Math.round(args.width), Math.round(args.height)); break;
      case 'set_resizable': win.setResizable?.(Boolean(args.value)); break;
      case 'set_maximizable': win.setMaximizable?.(Boolean(args.value)); break;
      case 'set_minimizable': win.setMinimizable?.(Boolean(args.value)); break;
      case 'set_closable': win.setClosable?.(Boolean(args.value)); break;
      case 'set_title': win.setTitle?.(String(args.title ?? '')); break;
      case 'set_fullscreen': win.setFullScreen?.(Boolean(args.value)); break;
      case 'set_always_on_top': win.setAlwaysOnTop?.(Boolean(args.value)); break;
      case 'set_decorations': break;
      case 'set_shadow': break;
      case 'set_skip_taskbar': break;
      case 'set_focusable': break;
      case 'set_ignore_cursor_events': win.setIgnoreMouseEvents?.(Boolean(args.value)); break;
      case 'set_content_protected': win.setContentProtection?.(Boolean(args.value)); break;
      case 'set_background_color': break;
      case 'set_theme': break;
      default:
        throw new Error(`Comando de janela não suportado no Linux: ${name}`);
    }
    return null;
  }

  function eventCommand(name, args, sender) {
    if (name === 'listen') {
      const eventId = nextEventId++;
      listeners.set(eventId, {
        eventId,
        event: String(args.event),
        callbackId: args.handler,
        wc: sender.webContents,
        label: sender.label,
      });
      return eventId;
    }
    if (name === 'unlisten') {
      const entry = listeners.get(args.eventId);
      if (entry && entry.event === args.event && entry.wc === sender.webContents) listeners.delete(args.eventId);
      return null;
    }
    if (name === 'emit') {
      deliver(String(args.event), args.payload, undefined);
      return null;
    }
    if (name === 'emit_to') {
      deliver(String(args.event), args.payload, targetLabelOf(args.target));
      return null;
    }
    throw new Error(`Comando de evento não suportado no Linux: ${name}`);
  }

  function osCommand(name) {
    if (name === 'platform' || name === 'os_type' || name === 'type') return 'linux';
    throw new Error(`Comando de sistema não suportado no Linux: ${name}`);
  }

  async function handle(cmd, args = {}, sender = {}) {
    if (typeof cmd !== 'string') throw new Error('Comando inválido.');
    if (cmd.startsWith('plugin:')) {
      if (cmd.startsWith('plugin:window|')) return windowCommand(cmd.slice(14), args, sender);
      if (cmd.startsWith('plugin:event|')) return eventCommand(cmd.slice(13), args, sender);
      if (cmd.startsWith('plugin:os|')) return osCommand(cmd.slice(10));
      // Os links chegam pelo Rust (`telinha-join`, `take_pending_join`), não pelo plugin.
      if (cmd === 'plugin:deep-link|get_current') return null;
      if (cmd.startsWith('plugin:deep-link|')) throw new Error('O app registra telinha:// sozinho no Linux.');
      if (cmd.startsWith('plugin:global-shortcut|')) throw new Error('Atalho global não está disponível no Linux nesta versão.');
      throw new Error(`Comando de plugin não suportado: ${cmd}`);
    }
    if (PET_COMMANDS.has(cmd)) throw new Error(PET_UNAVAILABLE);
    if (cmd === 'get_pet_visible') return false;
    if (NOOP_COMMANDS.has(cmd)) return null;
    if (cmd === 'open_external_url') {
      const url = httpOnly(args.url);
      if (!url) throw new Error('link recusado');
      await shell.openExternal(url);
      return null;
    }
    if (cmd === 'system_idle_ms') return Math.round(powerMonitor.getSystemIdleTime() * 1000);
    if (cmd === 'show_main_window') {
      const win = mainWindow();
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      return null;
    }
    if (cmd === 'hide_main_window') {
      // Sem bandeja nem pet, esconder deixaria o app aberto e sem como voltar.
      return null;
    }
    if (cmd === 'set_main_window_mode') {
      if (args.mode === 'join-room') return null;
      mainWindow().setContentSize(args.compact ? 820 : 1280, args.compact ? 620 : 800);
      return null;
    }
    if (cmd === 'exit_application') {
      app.quit();
      return null;
    }
    if (cmd === 'install_portable_update') {
      const result = await backend.invoke(cmd, args);
      // Instalado o .deb: fecha o backend (before-quit de main.mjs) e reabre sem argumentos,
      // para não repetir um link telinha:// de quando o app abriu. Falha não chega aqui.
      app.relaunch({ args: [] });
      app.quit();
      return result;
    }
    return backend.invoke(cmd, args);
  }

  return { handle, emitWindowEvent, emitBackendEvent, forgetListeners, listeners };
}
