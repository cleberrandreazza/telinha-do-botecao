// Captura de tela pelo desktopCapturer. No Wayland quem escolhe é o seletor do sistema, que
// devolve uma fonte só; no X11 vêm todas e a pessoa escolhe na lista.
const MAX_CHOICES = 12;

async function pickSource(sources, dialog, window) {
  if (sources.length <= 1) return sources[0] ?? null;
  const shown = sources.slice(0, MAX_CHOICES);
  const cancelId = shown.length;
  const { response } = await dialog.showMessageBox(window, {
    type: 'question',
    message: 'O que você quer compartilhar?',
    buttons: [...shown.map((source) => source.name.slice(0, 60)), 'Cancelar'],
    cancelId,
    defaultId: cancelId,
  });
  return shown[response] ?? null;
}

export function createDisplayMediaHandler({ desktopCapturer, dialog, getWindow, isAppUrl }) {
  return async (request, callback) => {
    let source = null;
    try {
      if (isAppUrl(request.securityOrigin)) {
        source = await pickSource(await desktopCapturer.getSources({ types: ['screen', 'window'] }), dialog, getWindow());
      }
    } catch { /* seletor fechado ou portal indisponível: vale como cancelar */ }
    // Nesta fase só vídeo; áudio do sistema não é pedido.
    callback(source ? { video: source } : null);
  };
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
