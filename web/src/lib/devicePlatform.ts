/**
 * Diz se este aparelho pode rodar o app desktop (.exe, só Windows de PC).
 * Usada para decidir se o convite de baixar o app aparece.
 */

export interface DevicePlatformInput {
  userAgent: string;
  /** Pontos de toque. Não muda a resposta: notebook com tela de toque ainda roda o .exe. */
  maxTouchPoints: number;
}

/**
 * Verdadeiro só para Windows de PC. Android, iPhone, iPad, Mac, Linux e Windows Phone
 * ficam de fora.
 */
export function canRunDesktopApp(input: DevicePlatformInput): boolean {
  const ua = input.userAgent;
  if (/Windows Phone/i.test(ua)) return false;
  if (/Android|iPhone|iPad|iPod|Macintosh|Mac OS X|Linux/i.test(ua)) return false;
  return /Windows NT/i.test(ua);
}

/** Lê o navegador atual. Sem `navigator` (testes, SSR), falso. */
export function currentDeviceCanRunDesktopApp(): boolean {
  if (typeof navigator === 'undefined') return false;
  return canRunDesktopApp({
    userAgent: navigator.userAgent ?? '',
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
  });
}

/** Texto de bloqueio (torrent) quando o aparelho não consegue rodar o app: sem botão de baixar. */
export const WINDOWS_ONLY_SESSION_MESSAGE = 'Esta sessão só abre no app para Windows.';
