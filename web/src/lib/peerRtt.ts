/**
 * RTT (ms) do caminho escolhido de uma conexão WebRTC, lido de `getStats`.
 *
 * Privacidade: lê apenas campos numéricos do par de candidatos (`currentRoundTripTime`). Nunca acessa
 * `address`, `ip`, `port`, `relatedAddress` nem `url` de candidato, e devolve só o número: o endereço de
 * quem está do outro lado não sai deste módulo (nem para a tela, nem para log, nem para exportação).
 */
export function selectedPairRttMs(report: { forEach(cb: (stat: Record<string, unknown>) => void): void }): number | null {
  let selectedId: string | null = null;
  const pairs: Record<string, unknown>[] = [];
  report.forEach((stat) => {
    if (stat.type === 'transport' && typeof stat.selectedCandidatePairId === 'string') {
      selectedId = stat.selectedCandidatePairId;
    } else if (stat.type === 'candidate-pair') {
      pairs.push(stat);
    }
  });
  const pair =
    pairs.find((p) => selectedId != null && p.id === selectedId) ??
    pairs.find((p) => p.selected === true) ??
    pairs.find((p) => p.nominated === true && p.state === 'succeeded');
  const rtt = pair?.currentRoundTripTime;
  return typeof rtt === 'number' && Number.isFinite(rtt) && rtt >= 0 ? Math.round(rtt * 1000) : null;
}
