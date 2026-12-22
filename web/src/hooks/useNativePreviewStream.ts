import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { startNativePreview } from '../lib/nativePreviewStream';

/**
 * Vídeo real da transmissão nativa enquanto `enabled`; null até o primeiro quadro ou se cair.
 * Mudar `epoch` refaz a conexão na hora.
 */
export function useNativePreviewStream(enabled: boolean, epoch = 0): MediaStream | null {
  const [stream, setStream] = useState<MediaStream | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const stop = startNativePreview({
      invoke,
      createPeer: () => new RTCPeerConnection(),
      createId: () => crypto.randomUUID(),
    }, setStream);
    // Fechar a janela não desmonta o React: avisa o host antes de a página sumir.
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      stop();
      setStream(null);
    };
  }, [enabled, epoch]);
  return stream;
}
