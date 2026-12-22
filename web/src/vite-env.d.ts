/// <reference types="vite/client" />

/** Versão gravada no bundle. O build também publica o mesmo valor em `/version.json`. */
declare const __APP_VERSION__: string

/** Versão do executável, lida de `tauri.conf.json` no build. */
declare const __DESKTOP_VERSION__: string

interface ImportMetaEnv {
  readonly VITE_SIGNAL_HOST?: string;
  /** URL completa do WebSocket. Só o app desktop em produção usa este valor. */
  readonly VITE_SIGNALING_URL?: string;
  readonly VITE_GIPHY_API_KEY?: string;
  /** `1` publica a árvore de relay. Só para build de teste. */
  readonly VITE_RELAY_TREE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
