/**
 * Estado do motor local (torrent) durante o carregamento, vindo de
 * `party_local_status` no desktop. Vira uma linha de texto para a tela de abertura.
 */
export interface PartyLocalStatus {
  torrent: boolean;
  peersLive: number;
  peersConnecting: number;
  peersSeen: number;
  /** MiB/s. */
  downloadMibps: number;
  fileDone: number;
  fileTotal: number;
}

/** Sem nenhum peer enviando depois disso, a tela sugere outra fonte. */
export const NO_PEERS_HINT_MS = 45_000;

export interface LocalStatusCopy {
  line: string;
  /** Nenhum peer manda dados há tempo demais: a fonte provavelmente está morta. */
  stalled: boolean;
}

function speedLabel(mibps: number): string {
  if (!Number.isFinite(mibps) || mibps <= 0) return '';
  if (mibps < 1) return `${Math.max(1, Math.round(mibps * 1024))} KB/s`;
  return `${mibps.toFixed(1).replace('.', ',')} MB/s`;
}

export function localStatusCopy(status: PartyLocalStatus | null, waitedMs: number): LocalStatusCopy | null {
  if (!status || !status.torrent) return null;
  const percent = status.fileTotal > 0 ? Math.min(100, Math.floor((status.fileDone / status.fileTotal) * 100)) : 0;
  const speed = speedLabel(status.downloadMibps);
  if (status.peersLive > 0) {
    const peers = status.peersLive === 1 ? '1 peer' : `${status.peersLive} peers`;
    const parts = [`Baixando de ${peers}`, speed, percent > 0 ? `${percent}% do arquivo` : ''].filter(Boolean);
    return { line: parts.join(' · '), stalled: false };
  }
  const stalled = waitedMs >= NO_PEERS_HINT_MS;
  if (stalled) {
    return {
      line: status.peersSeen > 0
        ? `Nenhum dos ${status.peersSeen} peers encontrados está enviando este arquivo. Tente outra fonte.`
        : 'Nenhum peer encontrado para este torrent. Tente outra fonte.',
      stalled: true,
    };
  }
  if (status.peersConnecting > 0 || status.peersSeen > 0) {
    const seen = status.peersSeen === 1 ? '1 encontrado' : `${status.peersSeen} encontrados`;
    return { line: `Conectando aos peers (${seen})…`, stalled: false };
  }
  return { line: 'Procurando peers para este torrent…', stalled: false };
}
