/** A transmissão nativa fica em 30 até a etapa de 60 FPS. */
export function frameRateForNative(native: boolean, requested: 30 | 60): 30 | 60 {
  return native ? 30 : requested;
}

/** O que a pessoa vê. O nome do encoder fica no diagnóstico, não neste rótulo. */
export const NATIVE_SHARE_LABEL = 'Transmissão nativa ativa';
export const COMPATIBLE_SHARE_LABEL = 'Modo compatível';

/** O Rust manda este prefixo quando NVENC e Media Foundation não abrem. */
const COMPATIBLE_PREFIX = 'modo-compativel';

export function isCompatibleFallback(message: string): boolean {
  return message.toLowerCase().includes(COMPATIBLE_PREFIX);
}

/** Pedido, answer e ICE de quem assiste a live nativa. Quem o app assiste, e o relay, ficam no navegador. */
export function isNativeHostSignal(msg: { type: string; purpose?: string; linkRole?: string }): boolean {
  if (msg.type === 'stream-requested' || msg.type === 'peer-left') return true;
  if (msg.type === 'answer') return msg.purpose !== 'relay-fanout';
  if (msg.type === 'ice-candidate') return msg.linkRole !== 'relay' && msg.linkRole !== 'receiver';
  return false;
}

export function shareErrorText(cause: unknown): string {
  if (typeof cause === 'string' && cause) return cause;
  if (cause instanceof Error && cause.message) return cause.message;
  if (cause && typeof cause === 'object' && 'message' in cause) {
    const message = (cause as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return 'Não foi possível iniciar a captura.';
}
