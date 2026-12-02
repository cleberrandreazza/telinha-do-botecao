/** Assinatura das faixas: id, kind e readyState (ordenada por id). */
export function receiverPlaybackTrackSignature(tracks: MediaStreamTrack[]): string {
  return tracks
    .map((track) => `${track.id}\t${track.kind}\t${track.readyState}`)
    .sort()
    .join('\n');
}

/** Assinatura estável de um `MediaStream` em cache. */
export function receiverStreamTrackSignature(source: {
  getTracks(): MediaStreamTrack[];
}): string {
  return receiverPlaybackTrackSignature(source.getTracks());
}

export interface CanonicalReceiverSync {
  stream: MediaStream;
  signature: string;
  instanceReplaced: boolean;
}

/**
 * Cache canônico por transmissor: mesma referência enquanto a assinatura não mudar;
 * nova instância `MediaStream` quando uma faixa nova (ou estado) altera o conjunto — o Chrome
 * precisa de `srcObject` novo para vincular vídeo+áudio juntos.
 */
export function syncCanonicalReceiverStream(
  cached: MediaStream | undefined,
  tracks: MediaStreamTrack[],
): CanonicalReceiverSync {
  const signature = receiverPlaybackTrackSignature(tracks);
  if (tracks.length === 0) {
    throw new Error('syncCanonicalReceiverStream: lista de faixas vazia');
  }
  if (!cached) {
    return {
      stream: new MediaStream(tracks),
      signature,
      instanceReplaced: true,
    };
  }
  if (receiverStreamTrackSignature(cached) === signature) {
    return { stream: cached, signature, instanceReplaced: false };
  }
  return {
    stream: new MediaStream(tracks),
    signature,
    instanceReplaced: true,
  };
}