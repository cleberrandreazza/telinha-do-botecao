/** Estado que o menu inferior fechado (só a foto de perfil) precisa avisar. */
export interface DockStatus {
  isSharing: boolean;
  camOn: boolean;
  micMuted: boolean;
  audioMuted: boolean;
}

export interface DockBadges {
  /** Selo de cima: transmissão vence a câmera. */
  top: 'sharing' | 'camera' | null;
  /** Selo de baixo: fone mudo vence o microfone mudo. */
  bottom: 'audio' | 'mic' | null;
  /** Nome acessível (leitor de tela): diz tudo, inclusive o que não coube nos selos. */
  label: string;
}

/** No máximo dois selos, para não tapar o rosto na foto de 40px. */
export function dockBadges({ isSharing, camOn, micMuted, audioMuted }: DockStatus): DockBadges {
  const notes = [
    isSharing && 'transmitindo',
    camOn && 'câmera ligada',
    micMuted && 'microfone mudo',
    audioMuted && 'áudio da sala mudo',
  ].filter(Boolean);
  return {
    top: isSharing ? 'sharing' : camOn ? 'camera' : null,
    bottom: audioMuted ? 'audio' : micMuted ? 'mic' : null,
    label: ['Abrir controles', notes.join(', ')].filter(Boolean).join(' · '),
  };
}
