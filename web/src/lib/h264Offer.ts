/** Perfil H.264 que o navegador declara saber decodificar. */
export interface H264CodecCapability {
  mimeType: string;
  sdpFmtpLine?: string;
}

/**
 * Tira da offer os H.264 que este navegador não decodifica.
 *
 * O transmissor oferece High e Constrained High no mesmo vídeo. Quem só
 * decodifica um dos dois não precisa ver o outro. Se não decodifica nenhum,
 * a offer fica como chegou.
 */
export function offerWithDecodableH264(
  sdp: string,
  codecs: readonly H264CodecCapability[] | null | undefined,
): string {
  if (!sdp || !codecs?.length) return sdp;

  const decodable = new Set<string>();
  for (const codec of codecs) {
    if (!codec.mimeType.toLowerCase().includes('h264')) continue;
    const fmtp = codec.sdpFmtpLine ?? '';
    const profile = fmtp.match(/profile-level-id=([0-9a-fA-F]{6})/i)?.[1]?.toLowerCase();
    const mode = fmtp.match(/packetization-mode=(\d)/)?.[1] ?? '0';
    if (profile && mode === '1') decodable.add(profile);
  }
  if (decodable.size === 0) return sdp;

  const lines = sdp.split(/\r?\n/);
  const profileByPt = new Map<string, string>();
  const aptByPt = new Map<string, string>();
  for (const line of lines) {
    const fmtp = line.match(/^a=fmtp:(\d+)\s+(.+)$/i);
    if (!fmtp) continue;
    const profile = fmtp[2].match(/profile-level-id=([0-9a-fA-F]{6})/i)?.[1]?.toLowerCase();
    if (profile) profileByPt.set(fmtp[1], profile);
    const apt = fmtp[2].match(/(?:^|;)\s*apt=(\d+)/)?.[1];
    if (apt) aptByPt.set(fmtp[1], apt);
  }

  const drop = new Set<string>();
  for (const [pt, profile] of profileByPt) {
    if (!decodable.has(profile)) drop.add(pt);
  }
  for (const [pt, apt] of aptByPt) {
    if (drop.has(apt)) drop.add(pt);
  }
  if (drop.size === 0) return sdp;
  if ([...profileByPt.keys()].every((pt) => drop.has(pt))) return sdp;

  return rewriteVideoPayloads(sdp, drop);
}

/**
 * A answer de quem assiste fica recvonly no vídeo sem trocar a direção do
 * transceiver. Trocar a direção no Chrome substitui a faixa: o decoder segue
 * e o elemento não pinta.
 */
export function videoAnswerRecvonly(sdp: string): string {
  const newline = sdp.includes('\r\n') ? '\r\n' : '\n';
  let video = false;
  const next = sdp.split(/\r?\n/).map((line) => {
    if (line.startsWith('m=')) video = line.startsWith('m=video');
    if (video && (line === 'a=sendrecv' || line === 'a=sendonly')) return 'a=recvonly';
    return line;
  });
  return next.join(newline);
}

function rewriteVideoPayloads(sdp: string, drop: Set<string>): string {
  const newline = sdp.includes('\r\n') ? '\r\n' : '\n';
  const next = sdp.split(/\r?\n/).flatMap((line) => {
    if (line.startsWith('m=video')) {
      const parts = line.split(' ');
      const payloads = parts.slice(3).filter((pt) => !drop.has(pt));
      return [`${parts.slice(0, 3).join(' ')} ${payloads.join(' ')}`.trim()];
    }
    const pt = line.match(/^a=(?:rtpmap|fmtp|rtcp-fb):(\d+)\b/i)?.[1];
    if (pt && drop.has(pt)) return [];
    return [line];
  });
  return next.join(newline);
}
