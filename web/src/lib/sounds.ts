/**
 * Sons de evento da sala.
 *
 * Tudo é sintetizado com WebAudio (osciladores curtos): nenhum arquivo
 * externo, nenhuma licença, nada para baixar. O timbre é curto e "de
 * boteco" para não atrapalhar o áudio da live.
 *
 * Regras que valem para todos os sons:
 * - o som da MENSAGEM toca mesmo com o chat aberto e em foco (decisão do
 *   Cleber): por isso o volume dele é baixo — é um aviso, não um susto;
 * - a mensagem PRÓPRIA nunca toca;
 * - o HISTÓRICO nunca toca (chega inteiro quando a aba entra na sala: seria
 *   uma avalanche de bipes).
 *
 * O mute é o toggle "Sons de eventos" da SettingsModal (M11): a preferência é
 * persistida em `botecao-settings` e aplicada com `setSoundsEnabled` — o
 * motor não muda.
 */

export type SoundKind = 'message' | 'peer-joined' | 'peer-left' | 'stream-started' | 'discord-offer' | 'pet-tap' | 'pet-copy' | 'pet-sad';

/** Ordem e nome de cada som na tela de Configurações. */
export const SOUND_KINDS: SoundKind[] = ['peer-joined', 'peer-left', 'stream-started', 'message', 'discord-offer'];

export const SOUND_LABELS: Record<SoundKind, string> = {
  'peer-joined': 'Entrou no canal',
  'peer-left': 'Saiu do canal',
  'stream-started': 'Começou a transmitir',
  message: 'Mensagem',
  'discord-offer': 'Canal do Discord disponível',
  'pet-tap': 'Toque do Pet',
  'pet-copy': 'Confirmação do Pet',
  'pet-sad': 'Pet triste',
};

/** Volume de cada som em % do volume padrão dele (0 a 200; 100 é o padrão). */
export type SoundVolumes = Record<SoundKind, number>;

export const DEFAULT_SOUND_VOLUMES: SoundVolumes = {
  'peer-joined': 100,
  'peer-left': 100,
  'stream-started': 100,
  message: 100,
  'discord-offer': 100,
  'pet-tap': 100,
  'pet-copy': 100,
  'pet-sad': 100,
};

export function normalizeSoundVolumes(raw: unknown): SoundVolumes {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const next = { ...DEFAULT_SOUND_VOLUMES };
  for (const kind of SOUND_KINDS) {
    const value = Number(source[kind]);
    if (source[kind] !== undefined && source[kind] !== null && Number.isFinite(value)) {
      next[kind] = Math.min(200, Math.max(0, Math.round(value)));
    }
  }
  return next;
}

/** Eventos da sala que podem tocar um som. */
export type RoomSoundEvent =
  | { type: 'peer-joined' }
  | { type: 'peer-left' }
  | { type: 'sharing-started' }
  | { type: 'chat-message'; own: boolean; history: boolean };

/**
 * Mapeamento evento → som (função pura: decide, não toca).
 *
 * `own` = a mensagem é minha; `history` = a mensagem veio do histórico.
 */
/**
 * Som ao mudar de canal de voz. Fora de um canal, ou no Ausente, não conta.
 * Trocar de um canal para outro toca a entrada no canal novo.
 */
export function voicePresenceSounds(
  previousChannelId: string | null | undefined,
  nextChannelId: string | null | undefined,
  awayChannelIds: ReadonlySet<string> = new Set(),
): Array<'peer-joined' | 'peer-left'> {
  const inVoice = (channelId: string | null | undefined) => Boolean(channelId) && !awayChannelIds.has(channelId as string);
  const before = inVoice(previousChannelId);
  const after = inVoice(nextChannelId);
  if (before === after && (previousChannelId || null) === (nextChannelId || null)) return [];
  if (!before && after) return ['peer-joined'];
  if (before && !after) return ['peer-left'];
  if (before && after) return ['peer-joined'];
  return [];
}

export function soundForEvent(event: RoomSoundEvent): SoundKind | null {
  switch (event.type) {
    case 'peer-joined':
      return 'peer-joined';
    case 'peer-left':
      return 'peer-left';
    case 'sharing-started':
      return 'stream-started';
    case 'chat-message':
      if (event.own) return null;
      if (event.history) return null;
      return 'message';
  }
}

interface Tone {
  /** Frequência em Hz. */
  freq: number;
  /** Duração do tom em segundos. */
  duration: number;
  /** Atraso antes do tom começar. */
  delay: number;
  type: OscillatorType;
}

/** Volume de cada som (0..1). O da mensagem é baixo de propósito. */
const SOUND_VOLUME: Record<SoundKind, number> = {
  message: 0.1,
  'peer-joined': 0.22,
  'peer-left': 0.18,
  'stream-started': 0.24,
  'discord-offer': 0.2,
  'pet-tap': 0.08,
  'pet-copy': 0.12,
  'pet-sad': 0.1,
};

const SOUND_TONES: Record<SoundKind, Tone[]> = {
  message: [{ freq: 880, duration: 0.1, delay: 0, type: 'sine' }],
  'peer-joined': [
    { freq: 523.25, duration: 0.09, delay: 0, type: 'triangle' },
    { freq: 783.99, duration: 0.13, delay: 0.08, type: 'triangle' },
  ],
  'peer-left': [
    { freq: 392, duration: 0.1, delay: 0, type: 'triangle' },
    { freq: 261.63, duration: 0.15, delay: 0.09, type: 'triangle' },
  ],
  'stream-started': [
    { freq: 659.25, duration: 0.08, delay: 0, type: 'sine' },
    { freq: 987.77, duration: 0.12, delay: 0.07, type: 'sine' },
  ],
  // Três notas curtas e agudas: distingue o convite do Discord dos sons de entrada e saída.
  'discord-offer': [
    { freq: 587.33, duration: 0.08, delay: 0, type: 'sine' },
    { freq: 880, duration: 0.08, delay: 0.08, type: 'sine' },
    { freq: 1174.66, duration: 0.14, delay: 0.16, type: 'sine' },
  ],
  'pet-tap': [{ freq: 740, duration: 0.045, delay: 0, type: 'sine' }],
  'pet-copy': [
    { freq: 740, duration: 0.055, delay: 0, type: 'sine' },
    { freq: 1046.5, duration: 0.07, delay: 0.045, type: 'sine' },
  ],
  'pet-sad': [
    { freq: 587.33, duration: 0.09, delay: 0, type: 'sine' },
    { freq: 392, duration: 0.14, delay: 0.075, type: 'sine' },
  ],
};

let context: AudioContext | null = null;
let unlockInstalled = false;
let enabled = true;
let volumes: SoundVolumes = { ...DEFAULT_SOUND_VOLUMES };

/**
 * Lê o valor persistido de "Sons de eventos".
 *
 * A preferência só está desligada quando a pessoa salva `false` de fato:
 * chave ausente (primeiro uso, config antiga) ou valor corrompido significam
 * ligado, que é o comportamento padrão do app.
 */
export function resolveEventSounds(value: unknown): boolean {
  return value !== false;
}

/** Volume que o browser aplicaria: 0 desliga os sons de uma vez. */
export function setSoundsEnabled(next: boolean): void {
  enabled = next;
}

/** Aplica os volumes salvos em Configurações a todo som tocado daqui em diante. */
export function setSoundVolumes(next: unknown): void {
  volumes = normalizeSoundVolumes(next);
}

/** Ganho final de um som: volume padrão dele × a porcentagem escolhida, com teto para não estourar. */
export function soundGainFor(kind: SoundKind, percent: number): number {
  const base = SOUND_VOLUME[kind] ?? 0.2;
  return Math.min(0.6, Math.max(0, base * (percent / 100)));
}

export function areSoundsEnabled(): boolean {
  return enabled;
}

function getContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (context) return context;
  const scope = window as unknown as { webkitAudioContext?: typeof AudioContext };
  const Ctor = window.AudioContext ?? scope.webkitAudioContext;
  if (!Ctor) return null;
  try {
    context = new Ctor();
  } catch {
    context = null;
  }
  return context;
}

/**
 * Libera o áudio no primeiro gesto do usuário.
 *
 * O browser começa o AudioContext suspenso e só deixa tocar depois de um
 * clique/tecla. Esta função é idempotente: chame uma vez no mount.
 */
export function installAudioUnlock(): void {
  if (unlockInstalled || typeof window === 'undefined') return;
  unlockInstalled = true;
  const unlock = () => {
    const ctx = getContext();
    if (ctx && ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
  };
  window.addEventListener('pointerdown', unlock, { once: true });
  window.addEventListener('keydown', unlock, { once: true });
}

/**
 * Toca o som de um evento (ou não, conforme o mapeamento).
 * Silencioso quando os sons estão desligados ou quando não há áudio no browser.
 */
export function playSound(kind: SoundKind, options: { force?: boolean; volumePercent?: number } = {}): void {
  if (!enabled && !options.force) return;
  const ctx = getContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {});

  const tones = SOUND_TONES[kind];
  if (!tones || tones.length === 0) return;
  const volume = soundGainFor(kind, options.volumePercent ?? volumes[kind]);
  if (volume <= 0) return;
  const now = ctx.currentTime;

  for (const tone of tones) {
    const start = now + tone.delay;
    const oscillator = ctx.createOscillator();
    oscillator.type = tone.type;
    oscillator.frequency.setValueAtTime(tone.freq, start);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(volume, start + 0.012);
    gain.gain.linearRampToValueAtTime(0, start + tone.duration);

    oscillator.connect(gain);
    gain.connect(ctx.destination);
    oscillator.start(start);
    oscillator.stop(start + tone.duration + 0.02);
  }
}

/** Pré-escuta em Configurações: toca no volume pedido mesmo com os sons desligados. */
export function previewSound(kind: SoundKind, volumePercent: number): void {
  playSound(kind, { force: true, volumePercent });
}
