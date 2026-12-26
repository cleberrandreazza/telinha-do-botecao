import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserFullscreenMode, fullscreenMode, toggleFullscreen, type FullscreenDocument } from './fullscreen.ts';

/** Div de desktop: tem requestFullscreen e registra as chamadas. */
function desktopContainer(result?: unknown) {
  const calls = { request: 0 };
  return {
    calls,
    requestFullscreen: () => {
      calls.request += 1;
      return result;
    },
  };
}

/** Div do iPhone: não tem requestFullscreen. */
const iphoneContainer = {};

/** <video> com a tela cheia nativa do iOS. */
function videoWithNative(displaying = false) {
  const calls = { enter: 0, exit: 0 };
  return {
    calls,
    webkitDisplayingFullscreen: displaying,
    webkitEnterFullscreen: () => {
      calls.enter += 1;
    },
    webkitExitFullscreen: () => {
      calls.exit += 1;
    },
  };
}

/** Document falso: começa fora da tela cheia; `inFullscreen` marca quem está em tela cheia. */
function fakeDoc(overrides: Partial<FullscreenDocument> & { inFullscreen?: unknown } = {}) {
  const calls = { exit: 0 };
  const doc = {
    fullscreenEnabled: true,
    fullscreenElement: overrides.inFullscreen ?? null,
    exitFullscreen: () => {
      calls.exit += 1;
      return undefined;
    },
    ...overrides,
  };
  return { doc, calls };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test('modo element: div com requestFullscreen e document habilitado', () => {
  const { doc } = fakeDoc();
  assert.equal(fullscreenMode(desktopContainer(), null, doc), 'element');
});

test('modo element tem prioridade sobre o vídeo quando os dois servem', () => {
  const { doc } = fakeDoc();
  assert.equal(fullscreenMode(desktopContainer(), videoWithNative(), doc), 'element');
});

test('document.fullscreenEnabled === false tira o modo element e cai no vídeo', () => {
  const { doc } = fakeDoc({ fullscreenEnabled: false });
  assert.equal(fullscreenMode(desktopContainer(), videoWithNative(), doc), 'video');
});

test('modo video: iPhone, div sem requestFullscreen e <video> com webkitEnterFullscreen', () => {
  const { doc } = fakeDoc();
  assert.equal(fullscreenMode(iphoneContainer, videoWithNative(), doc), 'video');
});

test('modo none: sem div com requestFullscreen e sem vídeo nativo (iframe)', () => {
  const { doc } = fakeDoc();
  assert.equal(fullscreenMode(iphoneContainer, null, doc), 'none');
  assert.equal(fullscreenMode(null, null, doc), 'none');
  assert.equal(fullscreenMode(iphoneContainer, {}, doc), 'none');
});

test('toggle no modo element entra na tela cheia pelo container', () => {
  const container = desktopContainer();
  const { doc, calls } = fakeDoc();
  toggleFullscreen(container, null, doc);
  assert.equal(container.calls.request, 1);
  assert.equal(calls.exit, 0);
});

test('toggle no modo element sai da tela cheia quando ela já está ativa', () => {
  const container = desktopContainer();
  const { doc, calls } = fakeDoc({ inFullscreen: container });
  toggleFullscreen(container, null, doc);
  assert.equal(calls.exit, 1);
  assert.equal(container.calls.request, 0);
});

test('toggle no modo video entra pelo webkitEnterFullscreen do vídeo', () => {
  const video = videoWithNative(false);
  const { doc } = fakeDoc();
  toggleFullscreen(iphoneContainer, video, doc);
  assert.equal(video.calls.enter, 1);
  assert.equal(video.calls.exit, 0);
});

test('toggle no modo video sai pelo webkitExitFullscreen quando o iOS já mostra o vídeo', () => {
  const video = videoWithNative(true);
  const { doc } = fakeDoc();
  toggleFullscreen(iphoneContainer, video, doc);
  assert.equal(video.calls.exit, 1);
  assert.equal(video.calls.enter, 0);
});

test('toggle no modo none não lança e não faz nada', () => {
  const { doc, calls } = fakeDoc();
  toggleFullscreen(iphoneContainer, null, doc); // sem lançar: qualquer erro derruba o teste
  assert.equal(calls.exit, 0);
});

test('promessa de requestFullscreen recusada não fica solta', async () => {
  let handled = false;
  const container = desktopContainer(
    Promise.reject(new Error('gesto expirou')).catch((error: Error) => {
      handled = true;
      throw error;
    }),
  );
  const { doc } = fakeDoc();
  toggleFullscreen(container, null, doc); // sem lançar: qualquer erro derruba o teste
  await flush();
  assert.equal(handled, true);
});

test('recusa síncrona do navegador não sobe como erro', () => {
  const container = {
    requestFullscreen: () => {
      throw new TypeError('Permissions check failed');
    },
  };
  const { doc } = fakeDoc();
  toggleFullscreen(container, null, doc); // sem lançar: qualquer erro derruba o teste
});

test('promessa de exitFullscreen recusada também não fica solta', async () => {
  let handled = false;
  const exitPromise = Promise.reject(new Error('já saiu')).catch((error: Error) => {
    handled = true;
    throw error;
  });
  const container = desktopContainer();
  const { doc } = fakeDoc({ inFullscreen: container, exitFullscreen: () => exitPromise });
  toggleFullscreen(container, null, doc); // sem lançar: qualquer erro derruba o teste
  await flush();
  assert.equal(handled, true);
});

test('sem document (ambiente sem DOM) o modo element não é escolhido por engano', () => {
  // Sem document, fullscreenEnabled não é lido: a div ainda serve, então o modo element vale.
  assert.equal(fullscreenMode(desktopContainer(), null, undefined), 'element');
  assert.equal(fullscreenMode(iphoneContainer, null, undefined), 'none');
});

test('sem DOM (teste em Node) o navegador não oferece tela cheia', () => {
  assert.equal(browserFullscreenMode(true), 'none');
  assert.equal(browserFullscreenMode(false), 'none');
});
