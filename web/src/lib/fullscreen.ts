/**
 * Tela cheia que funciona também no celular.
 *
 * No Safari do iPhone só um `<video>` entra em tela cheia (`webkitEnterFullscreen`); uma `<div>`
 * não tem `requestFullscreen`. Chamar direto lança TypeError e o botão morre. Aqui a escolha do
 * modo fica em um lugar só: 'element' (desktop e Android, a div do player inteira), 'video'
 * (iPhone, só o vídeo) ou 'none' (sem tela cheia: o botão não aparece).
 */

export type FullscreenMode = 'element' | 'video' | 'none';

/** Só o que a escolha precisa: o teste passa objetos falsos no lugar dos elementos reais. */
export interface FullscreenContainer {
  requestFullscreen?: () => unknown;
}

export interface FullscreenVideo {
  /** Existe no <video> real: deixa o tipo "não fraco" e aceita o elemento sem cast. */
  paused?: boolean;
  webkitEnterFullscreen?: () => unknown;
  webkitExitFullscreen?: () => unknown;
  webkitDisplayingFullscreen?: boolean;
}

export interface FullscreenDocument {
  fullscreenEnabled?: boolean;
  fullscreenElement?: unknown;
  exitFullscreen?: () => unknown;
}

function defaultDocument(): FullscreenDocument | undefined {
  return typeof document === 'undefined' ? undefined : document;
}

/** Qual tela cheia este player consegue usar. `video` é o <video> do player, ou null se ele é um iframe. */
export function fullscreenMode(
  container: FullscreenContainer | null | undefined,
  video: FullscreenVideo | null | undefined,
  doc: FullscreenDocument | undefined = defaultDocument(),
): FullscreenMode {
  if (container && typeof container.requestFullscreen === 'function' && doc?.fullscreenEnabled !== false) return 'element';
  if (video && typeof video.webkitEnterFullscreen === 'function') return 'video';
  return 'none';
}

/**
 * Modo que o navegador oferece, sem olhar um player em particular: decide se o botão aparece já no
 * primeiro render, quando os refs ainda são null. `withVideo`: o player tem um <video> próprio.
 */
export function browserFullscreenMode(withVideo: boolean): FullscreenMode {
  if (typeof document === 'undefined') return 'none';
  return fullscreenMode(document.createElement('div'), withVideo ? document.createElement('video') : null);
}

/** Chamada que pode devolver promessa: a recusa (o usuário negou, ou o gesto expirou) não pode ficar solta. */
function settle(result: unknown): void {
  void Promise.resolve(result).catch(() => {});
}

/** Entra ou sai da tela cheia conforme o modo. Nunca lança e nunca deixa promessa rejeitada sem tratamento. */
export function toggleFullscreen(
  container: FullscreenContainer | null | undefined,
  video: FullscreenVideo | null | undefined,
  doc: FullscreenDocument | undefined = defaultDocument(),
): void {
  const mode = fullscreenMode(container, video, doc);
  try {
    if (mode === 'element' && container && doc) {
      if (doc.fullscreenElement) {
        if (typeof doc.exitFullscreen === 'function') settle(doc.exitFullscreen());
      } else {
        settle(container.requestFullscreen?.());
      }
    } else if (mode === 'video' && video) {
      // No iPhone, sair é pedir ao próprio vídeo; o toque no botão alterna nos dois sentidos.
      if (video.webkitDisplayingFullscreen && typeof video.webkitExitFullscreen === 'function') settle(video.webkitExitFullscreen());
      else settle(video.webkitEnterFullscreen?.());
    }
  } catch {
    // O navegador recusou a tela cheia: o player continua na página, sem erro na tela.
  }
}
