/**
 * O que o palco da sala está mostrando. A sala sempre abre em `home`, a lista de opções.
 * `watch` é a live aberta na tela cheia; nas outras telas ela segue no mini player.
 */
export type StageView = 'home' | 'lives' | 'party' | 'watch';

export const DEFAULT_STAGE_VIEW: StageView = 'home';
