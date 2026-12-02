const STALL_MS = 15000;

export const P2P_ROUTE_BLOCKED_MESSAGE =
  'O navegador bloqueou a rota P2P direta (candidatos locais) ou o TURN não alocou. '
  + 'No Brave, abra Configurações → Shields → Impressão digital do dispositivo e ajuste a política '
  + '"WebRTC IP handling" para permitir interfaces locais, ou use Chrome/Edge. '
  + 'Atualize a página ou use Reconectar para tentar de novo.';

export function receiverPathStalled(
  probe: {
    trackMuted: boolean;
    iceConnectionState: string | null;
    hasPicture: boolean;
    elapsedMs: number;
  },
): boolean {
  if (probe.hasPicture) return false;
  if (probe.elapsedMs < STALL_MS) return false;
  const ice = probe.iceConnectionState;
  if (ice === 'connected' || ice === 'completed') return false;
  if (probe.trackMuted) return true;
  return ice === 'checking' || ice === 'failed';
}

export const RECEIVER_PATH_STALL_MS = STALL_MS;