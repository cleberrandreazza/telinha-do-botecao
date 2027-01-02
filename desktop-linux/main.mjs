// Ciclo principal da casca Electron no Linux.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { app, BrowserWindow, desktopCapturer, dialog, ipcMain, net, powerMonitor, protocol, screen, session, shell } = require('electron');
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_URL, attachAppProtocol, isAppUrl } from './protocol.mjs';
import { createBackend } from './backend.mjs';
import { createCommands } from './commands.mjs';
import { deepLinksFrom, registerDeepLink } from './deep-link.mjs';
import { gpuVendors, videoDecodeEnv } from './video-decode.mjs';
import { createDisplayMediaHandler, installEmbedReferer } from './media.mjs';
import { createSystemAudio } from './system-audio.mjs';
import { createNativeShare } from './native-share.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ALLOWED_PERMISSIONS = new Set([
  'media', 'display-capture', 'fullscreen', 'clipboard-sanitized-write', 'notifications',
]);

app.commandLine.appendSwitch('enable-features', 'VaapiOnNvidiaGPUs');
// O processo da placa nasce antes deste arquivo e guarda o ambiente antigo: se falta o driver
// de vídeo, o app reabre uma única vez já com ele (a segunda vez cai no `env` preenchido).
const decodeEnv = videoDecodeEnv({
  vendors: gpuVendors(),
  bundledDir: path.join(process.resourcesPath, 'va'),
  env: process.env,
});

// Na live, o vídeo decodificado por esse driver pisca no Wayland. O processador abre 1080p60 sem
// esforço; a placa continua nos filmes, onde o HEVC depende dela.
if (process.env.LIBVA_DRIVER_NAME === 'nvidia') {
  app.commandLine.appendSwitch('disable-features', 'webrtc-hw-decoding');
  // Com o atalho de memória da placa, a tela converte BT.709 como BT.601 (vermelho 233, não 255).
  app.commandLine.appendSwitch('disable-gpu-memory-buffer-video-frames');
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else if (Object.keys(decodeEnv).length) {
  Object.assign(process.env, decodeEnv);
  app.relaunch();
  app.exit(0);
} else {
  const windows = new Map();
  let mainWindow = null;
  let backend = null;
  let commands = null;
  let quitting = false;
  // Som do PC: o nó virtual vive enquanto houver captura com áudio (ver system-audio.mjs).
  const systemAudio = createSystemAudio({ rootPid: process.pid });
  const nativeShare = createNativeShare(systemAudio);

  function labelOf(webContents) {
    for (const [label, win] of windows) {
      if (!win.isDestroyed() && win.webContents === webContents) return label;
    }
    return null;
  }

  // O Rust guarda o link até a página perguntar; com ela aberta, avisa na hora.
  function openDeepLinks(argv) {
    for (const url of deepLinksFrom(argv)) {
      backend.invoke('accept_deep_link', { url }).catch((error) => {
        console.error('[telinha] link não aberto:', error.message);
      });
    }
  }

  function isTrustedSender(event) {
    try {
      const frame = event.senderFrame;
      if (!frame || !event.sender || frame !== event.sender.mainFrame) return false;
      return isAppUrl(frame.url);
    } catch {
      return false;
    }
  }

  function createMainWindow() {
    mainWindow = new BrowserWindow({
      width: 1280,
      height: 800,
      // Barra do sistema: no Wayland o app não consegue mover a própria janela.
      title: 'Telinha do Botecão',
      icon: path.join(__dirname, app.isPackaged ? 'icon.png' : '../src-tauri/icons/128x128.png'),
      backgroundColor: '#0f0f12',
      show: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        // As mesmas opções da janela do Windows (tauri.conf.json).
        autoplayPolicy: 'no-user-gesture-required',
        backgroundThrottling: false,
        enableBlinkFeatures: 'AudioVideoTracks',
      },
    });
    mainWindow.removeMenu();
    windows.set('main', mainWindow);
    const wc = mainWindow.webContents;

    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    // Página nova numera os ouvintes do zero: os antigos chamariam a função errada.
    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) {
        commands.forgetListeners(wc);
        // Recarregar a página derruba a captura dela: o nó do som do PC também sai.
        systemAudio.stop();
        nativeShare.forget();
        void backend.invoke('stop_native_transmission').catch(() => {});
      }
    });
    wc.on('will-navigate', (event, url) => {
      if (isAppUrl(url)) return;
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    });

    const emitResize = () => {
      if (mainWindow.isDestroyed()) return;
      let scale = 1;
      try { scale = screen.getDisplayMatching(mainWindow.getBounds()).scaleFactor || 1; } catch { /* monitor sumiu */ }
      const [width, height] = mainWindow.getContentSize();
      commands.emitWindowEvent('main', 'tauri://resize', {
        width: Math.round(width * scale),
        height: Math.round(height * scale),
      });
    };
    mainWindow.on('resize', emitResize);
    mainWindow.on('focus', () => commands.emitWindowEvent('main', 'tauri://focus', null));
    mainWindow.on('blur', () => commands.emitWindowEvent('main', 'tauri://blur', null));
    mainWindow.on('closed', () => {
      windows.delete('main');
      mainWindow = null;
    });

    const query = (process.env.TELINHA_START_QUERY || '').startsWith('?') ? process.env.TELINHA_START_QUERY : '';
    void mainWindow.loadURL(APP_URL + query);
  }

  async function setup() {
    const distDir = path.resolve(process.env.TELINHA_DIST || path.join(__dirname, '../web/dist'));
    attachAppProtocol(protocol, net, distDir);

    const ses = session.defaultSession;
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      const origin = details?.requestingUrl || details?.securityOrigin || wc?.getURL() || '';
      callback(ALLOWED_PERMISSIONS.has(permission) && isAppUrl(origin));
    });
    ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
      const origin = requestingOrigin || details?.requestingUrl || details?.securityOrigin || wc?.getURL() || '';
      return ALLOWED_PERMISSIONS.has(permission) && isAppUrl(origin);
    });
    ses.setDisplayMediaRequestHandler(createDisplayMediaHandler({
      desktopCapturer, dialog, getWindow: () => mainWindow, isAppUrl,
    }));
    installEmbedReferer(ses);

    const binaryPath = process.env.TELINHA_BACKEND || (app.isPackaged
      ? path.join(process.resourcesPath, 'telinha-backend')
      : path.resolve(__dirname, '../src-tauri/target/debug/telinha-do-botecao'));
    backend = createBackend({
      binaryPath,
      onEvent: (name, payload) => {
        if (name === 'native-share-ended') nativeShare.ended();
        commands?.emitBackendEvent(name, payload);
      },
    });
    backend.start();
    openDeepLinks(process.argv);
    if (app.isPackaged) {
      registerDeepLink({ execPath: process.execPath, iconPath: path.join(__dirname, 'icon.png') })
        .catch((error) => console.error('[telinha] telinha:// não registrado:', error.message));
    }

    commands = createCommands({ windows, backend, shell, powerMonitor, screen, app });

    ipcMain.handle('telinha:system-audio', (event, action) => {
      if (!isTrustedSender(event) || labelOf(event.sender) !== 'main') throw new Error('Origem não autorizada.');
      return action === 'release' ? systemAudio.release() : systemAudio.retain();
    });

    ipcMain.handle('telinha:ipc', async (event, cmd, args) => {
      if (!isTrustedSender(event)) throw new Error('Origem não autorizada.');
      const label = labelOf(event.sender);
      if (!label) throw new Error('Janela não autorizada.');
      // O Electron embrulha exceções com texto próprio; o erro original viaja como valor.
      try {
        const run = (finalArgs) => commands.handle(cmd, finalArgs, { webContents: event.sender, label });
        return { ok: true, value: await nativeShare.handle(cmd, args || {}, run) };
      } catch (error) {
        return { ok: false, error: error?.commandError ?? error?.message ?? String(error) };
      }
    });

    createMainWindow();
  }

  app.on('second-instance', (_event, argv) => {
    if (backend) openDeepLinks(argv);
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  void app.whenReady().then(setup).catch((error) => {
    console.error('[telinha] falha ao iniciar:', error);
    app.exit(1);
  });

  app.on('window-all-closed', () => app.quit());

  app.on('before-quit', (event) => {
    systemAudio?.stop();
    if (quitting || !backend) return;
    event.preventDefault();
    quitting = true;
    backend.shutdown().finally(() => app.quit());
  });
}
