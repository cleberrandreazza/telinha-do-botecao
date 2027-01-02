// Serve web/dist em http://tauri.localhost, o mesmo endereço do app Windows: o servidor já aceita
// essa origem. O nome nunca sai para a rede; os outros pedidos http seguem o caminho normal.
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';

export const APP_HOST = 'tauri.localhost';
export const APP_ORIGIN = `http://${APP_HOST}`;
export const APP_URL = `${APP_ORIGIN}/index.html`;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
};

/** Resolve a URL para um arquivo real dentro de distDir; null se inválido ou fora. */
export function resolveDistPath(distDir, requestUrl) {
  let url;
  try {
    url = new URL(requestUrl);
  } catch {
    return null;
  }
  if (url.origin !== APP_ORIGIN) return null;
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (pathname.includes('\0')) return null;
  pathname = pathname.replace(/\\/g, '/');
  if (pathname === '' || pathname === '/') pathname = '/index.html';

  const root = path.resolve(distDir);
  const candidate = path.resolve(root, `.${pathname}`);
  if (candidate !== root && !candidate.startsWith(root + path.sep)) return null;
  try {
    if (!fs.statSync(candidate).isFile()) return null;
  } catch {
    return null;
  }
  return candidate;
}

function notFound() {
  return new Response('Não encontrado', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}

/** Handler do protocol.handle para um dado web/dist. */
export function createProtocolHandler(distDir) {
  return async (request) => {
    const file = resolveDistPath(distDir, request?.url);
    if (!file) return notFound();
    const ext = path.extname(file).toLowerCase();
    const headers = { 'content-type': MIME[ext] || 'application/octet-stream' };
    if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
    const body = Readable.toWeb(fs.createReadStream(file));
    return new Response(body, { status: 200, headers });
  };
}

export function attachAppProtocol(protocol, net, distDir) {
  const serveApp = createProtocolHandler(distDir);
  protocol.handle('http', (request) => (
    isAppUrl(request.url) ? serveApp(request) : net.fetch(request, { bypassCustomProtocolHandlers: true })
  ));
}

export function isAppUrl(raw) {
  try {
    return new URL(raw).origin === APP_ORIGIN;
  } catch {
    return false;
  }
}
