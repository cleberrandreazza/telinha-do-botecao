/**
 * Prévia com a qualidade real da transmissão nativa.
 *
 * A janela abre uma conexão WebRTC local, só de vídeo, com o host nativo e recebe os mesmos
 * quadros H.264 que os espectadores. Nada passa pela sala nem pelo servidor.
 */
export interface NativePreviewDeps {
  invoke: <T>(command: string, args: Record<string, unknown>) => Promise<T>;
  createPeer: () => RTCPeerConnection;
  createId: () => string;
  retryMs?: number;
  /** Tempo que uma queda do ICE tem para voltar sozinha antes de refazer a conexão. */
  graceMs?: number;
}

/** Mantém a prévia conectada até `stop`. `onStream(null)` avisa que o vídeo caiu. */
export function startNativePreview(
  { invoke, createPeer, createId, retryMs = 2000, graceMs = 3000 }: NativePreviewDeps,
  onStream: (stream: MediaStream | null) => void,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let drop: (() => void) | null = null;

  const schedule = () => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => { void connect(); }, retryMs);
  };

  const connect = async () => {
    // Um id por conexão: o fechamento atrasado de uma nunca derruba a seguinte.
    const id = createId();
    const pc = createPeer();
    let closed = false;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(grace);
      pc.close();
      void invoke('close_local_preview', { id }).catch(() => {});
    };
    const fail = () => {
      if (closed) return;
      close();
      onStream(null);
      schedule();
    };
    drop = close;

    pc.ontrack = ({ track, streams }) => {
      const stream = streams[0] ?? new MediaStream([track]);
      // A faixa nasce muda; só vale trocar o JPEG quando o vídeo começa a chegar.
      const show = () => { if (!closed) onStream(stream); };
      if (track.muted) track.onunmute = show;
      else show();
    };
    pc.onconnectionstatechange = () => {
      clearTimeout(grace);
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') fail();
      else if (pc.connectionState === 'disconnected') grace = setTimeout(fail, graceMs);
    };

    try {
      pc.addTransceiver('video', { direction: 'recvonly' });
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (closed) return;
      // Sem candidatos na offer: o host descobre o endereço local pelo próprio STUN do ICE.
      const answer = await invoke<string>('open_local_preview', { id, sdp: offer.sdp ?? '' });
      if (closed) {
        // Fechou enquanto o host respondia: o pedido anterior pode ter chegado antes da offer.
        void invoke('close_local_preview', { id }).catch(() => {});
        return;
      }
      await pc.setRemoteDescription({ type: 'answer', sdp: answer });
    } catch {
      fail();
    }
  };

  void connect();
  return () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    drop?.();
  };
}
