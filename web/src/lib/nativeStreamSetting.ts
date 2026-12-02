/**
 * Preferência "Transmissão nativa (beta)".
 * Só vale no app desktop e só quando a pessoa ligou. No site fica desligada.
 */
export function nativeStreamEnabled(stored: unknown, desktop: boolean): boolean {
  return desktop && stored === true;
}

/** No site, gravar outras preferências não apaga o que o app desktop salvou. */
export function nativeStreamToStore(chosen: boolean, previouslyStored: unknown, desktop: boolean): boolean {
  return desktop ? chosen === true : previouslyStored === true;
}
