/**
 * Aviso antes de exportar o ZIP de diagnóstico.
 *
 * Sem coleta ligada e sem registro guardado, o ZIP sairia vazio. Valor
 * ausente (`saved === null`, ainda carregando ou leitura falhou) nunca vira
 * zero: nesse caso não há aviso.
 */

export interface DiagnosticsExportState {
  recording: boolean;
  saved: number | null;
}

export const EMPTY_DIAGNOSTICS_EXPORT_WARNING =
  'A coleta está desligada e não há registros guardados: o ZIP sairia vazio. Ligue a coleta, repita a live e exporte de novo.';

export function diagnosticsExportWarning({ recording, saved }: DiagnosticsExportState): string | null {
  if (saved === null || saved > 0) return null;
  if (recording) return null;
  return EMPTY_DIAGNOSTICS_EXPORT_WARNING;
}
