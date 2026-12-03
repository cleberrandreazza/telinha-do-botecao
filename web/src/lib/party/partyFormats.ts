const RISKY_EXTENSIONS = ['mkv', 'avi', 'wmv', 'flv', 'ts', 'm2ts', 'rmvb', 'mpg', 'mpeg', 'divx'];
const RISKY_NAME_HINTS = /\b(hevc|x265|h\.?265|10bit|10-bit)\b/i;

/**
 * O app toca o que o WebView2/Chromium decodifica: MP4 (H.264/AAC) e WebM (VP9/AV1/Opus).
 * Devolve um aviso quando o arquivo provavelmente não vai tocar; null quando parece seguro.
 */
export function formatWarning(fileName: string): string | null {
  const extension = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';
  if (RISKY_EXTENSIONS.includes(extension)) {
    return `Arquivos .${extension} costumam não tocar aqui. Prefira MP4 (H.264/AAC) ou WebM.`;
  }
  if (RISKY_NAME_HINTS.test(fileName)) {
    return 'Vídeo HEVC/x265 ou 10-bit pode não tocar. Prefira H.264 (MP4) ou WebM.';
  }
  return null;
}
