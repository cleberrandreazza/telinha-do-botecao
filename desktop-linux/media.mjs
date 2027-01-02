// Captura de tela: usa o desktopCapturer do Electron (no Wayland abre o seletor do sistema).
export function installDisplayMedia(ses, desktopCapturer) {
  if (!ses || !desktopCapturer) return;
  ses.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      if (!Array.isArray(sources) || sources.length === 0) {
        callback(null);
        return;
      }
      // Nesta fase só vídeo; áudio do sistema não é pedido.
      callback({ video: sources[0] });
    } catch {
      try {
        callback(null);
      } catch { /* captura já encerrada */ }
    }
  });
}

/** O YouTube recusa (erro 153) o player sem Referer; app se identifica pelo próprio id. */
export const APP_REFERER = 'https://com.botecao.telinha/';
const EMBEDS = ['https://www.youtube.com/embed/*', 'https://www.youtube-nocookie.com/embed/*'];

export function installEmbedReferer(ses) {
  ses.webRequest.onBeforeSendHeaders({ urls: EMBEDS }, (details, callback) => {
    const requestHeaders = { ...details.requestHeaders };
    if (!requestHeaders.Referer) requestHeaders.Referer = APP_REFERER;
    callback({ requestHeaders });
  });
}
