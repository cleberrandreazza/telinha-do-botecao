import { triggerBlobDownload } from './chatFileProtocol';
import { isTauriDesktop } from './utils';

/** Cabeçalho HTTP só aceita ASCII: o nome vai em UTF-8 dentro de Base64. */
function encodeFileName(name: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(name)));
}

/**
 * Salva o arquivo recebido. No desktop vai para a pasta Downloads pelo lado nativo (o WebView2
 * bloqueia download por `blob:`) e devolve o caminho; no navegador, que não diz onde salvou, null.
 */
export async function saveChatFile(name: string, blob: Blob): Promise<string | null> {
  if (!isTauriDesktop()) {
    triggerBlobDownload(name, blob);
    return null;
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<string>('save_chat_file', new Uint8Array(await blob.arrayBuffer()), {
    headers: { 'x-file-name': encodeFileName(name) },
  });
}

/** Abre a pasta com o arquivo selecionado. Só vale para o que o app salvou nesta sessão. */
export async function revealChatFile(path: string): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('reveal_chat_file', { path });
}
