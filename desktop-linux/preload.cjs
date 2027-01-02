'use strict';
// Instala window.__TAURI_INTERNALS__ no mundo da página só no quadro principal do app.
const { contextBridge, ipcRenderer } = require('electron');

const isAppFrame = window.top === window
  && location.origin === 'http://tauri.localhost';

if (isAppFrame) {
  const bridge = {
    invoke(cmd, args) {
      return ipcRenderer.invoke('telinha:ipc', cmd, args ?? {});
    },
    onEvent(handler) {
      ipcRenderer.on('telinha:event', (_event, message) => handler(message));
    },
  };

  const osInfo = {
    platform: 'linux',
    os_type: 'linux',
    family: 'unix',
    eol: '\n',
    version: '',
    arch: (typeof process !== 'undefined' && process.arch) || 'x64',
    exe_extension: '',
  };

  contextBridge.exposeInMainWorld('__telinha_bridge', bridge);
  // Som do PC: liga o nó virtual (retain) e solta o uso quando a captura acaba (release).
  contextBridge.exposeInMainWorld('__telinha_system_audio', {
    retain: () => ipcRenderer.invoke('telinha:system-audio', 'retain'),
    release: () => ipcRenderer.invoke('telinha:system-audio', 'release'),
  });
  contextBridge.executeInMainWorld({
    func: (os) => {
      const api = window.__telinha_bridge;
      const callbacks = new Map();
      // O id do evento vem do processo principal; o do callback recomeça a cada página.
      const callbackOfEvent = new Map();
      let nextCallbackId = 1;

      window.__TAURI_INTERNALS__ = {
        async invoke(cmd, args = {}, _options) {
          const reply = await api.invoke(cmd, args);
          if (!reply.ok) throw reply.error;
          if (cmd === 'plugin:event|listen') callbackOfEvent.set(reply.value, args.handler);
          return reply.value;
        },
        transformCallback(callback, once = false) {
          const id = nextCallbackId++;
          callbacks.set(id, (data) => {
            if (once) callbacks.delete(id);
            return typeof callback === 'function' ? callback(data) : undefined;
          });
          return id;
        },
        unregisterCallback(id) {
          callbacks.delete(id);
        },
        convertFileSrc(filePath, protocol = 'asset') {
          return `${protocol}://localhost/${encodeURIComponent(filePath)}`;
        },
        metadata: {
          currentWindow: { label: 'main' },
          currentWebview: { label: 'main', windowLabel: 'main' },
        },
      };

      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
        unregisterListener(_event, eventId) {
          callbacks.delete(callbackOfEvent.get(eventId));
          callbackOfEvent.delete(eventId);
        },
      };
      window.__TAURI_OS_PLUGIN_INTERNALS__ = os;

      api.onEvent((message) => {
        const callback = callbacks.get(message.callbackId);
        if (!callback) return;
        callback({ event: message.event, id: message.eventId, payload: message.payload });
      });
    },
    args: [osInfo],
  });
}
