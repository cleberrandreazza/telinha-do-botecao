/**
 * Transmissão nativa (Rust + encoder H.264 de hardware).
 * No app desktop é o único modo de transmitir; a reserva, quando o encoder não abre,
 * é a captura do navegador. No site não existe.
 */
export function nativeStreamEnabled(_stored: unknown, desktop: boolean): boolean {
  return desktop;
}

/** No site, gravar outras preferências não apaga o que o app desktop salvou. */
export function nativeStreamToStore(chosen: boolean, previouslyStored: unknown, desktop: boolean): boolean {
  return desktop ? chosen === true : previouslyStored === true;
}
