import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

/** Identidade deste build. O bundle e o `version.json` usam o mesmo valor. */
const appVersion = new Date().toISOString()

/** Versão do aplicativo, a mesma de `tauri.conf.json`. O site não usa isto no cache. */
function desktopVersion(): string {
  try {
    const confPath = join(dirname(fileURLToPath(import.meta.url)), '../src-tauri/tauri.conf.json')
    const conf = JSON.parse(readFileSync(confPath, 'utf8')) as { version?: unknown }
    if (typeof conf.version === 'string' && conf.version.trim()) return conf.version.trim()
  } catch { /* o site segue sem a versão do executável */ }
  return '0.0.0'
}

function versionManifest(version: string): Plugin {
  return {
    name: 'telinha-version',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: `${JSON.stringify({ version })}\n`,
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), versionManifest(appVersion)],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __DESKTOP_VERSION__: JSON.stringify(desktopVersion()),
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
    open: true,
    headers: {
      'Cache-Control': 'no-store',
    },
  },
  build: {
    rollupOptions: {
      input: {
        main: resolve(dirname(fileURLToPath(import.meta.url)), 'index.html'),
        petToolPreview: resolve(dirname(fileURLToPath(import.meta.url)), 'pet-tool-preview.html'),
        petToolDiagnostics: resolve(dirname(fileURLToPath(import.meta.url)), 'pet-tool-diagnostics.html'),
        petToolChat: resolve(dirname(fileURLToPath(import.meta.url)), 'pet-tool-chat.html'),
      },
    },
  },
})
