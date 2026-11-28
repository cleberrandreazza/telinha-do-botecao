/** Link http(s) de outro site. Endereço do próprio app fica na janela. */
export function externalBrowserUrl(href: string, pageUrl: string): string | null {
  let page: URL;
  let target: URL;
  try {
    page = new URL(pageUrl);
    target = new URL(href, page);
  } catch {
    return null;
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return null;
  if (target.origin === page.origin) return null;
  return target.toString();
}

async function openInBrowser(url: string): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('open_external_url', { url });
}

/** No WebView, `target="_blank"` não cria janela. O clique vai para o navegador. */
export function installExternalLinkOpener(): void {
  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const anchor = event.target.closest('a[href]');
    if (!(anchor instanceof HTMLAnchorElement)) return;
    const url = externalBrowserUrl(anchor.href, window.location.href);
    if (!url) return;
    event.preventDefault();
    void openInBrowser(url);
  }, true);
}
