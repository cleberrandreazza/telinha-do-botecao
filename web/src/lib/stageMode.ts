/**
 * O que o palco da sala está mostrando. A sala sempre abre em `home`, a lista de opções.
 * `watch` é a live aberta na tela cheia. O mini player só aparece no PiP;
 * voltar da live deixa a lista sem miniatura.
 */
export type StageView = 'home' | 'lives' | 'party' | 'watch';

export const DEFAULT_STAGE_VIEW: StageView = 'home';
