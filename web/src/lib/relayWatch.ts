/**
 * Decisões do espectador na árvore de relay: quando o pai novo pode ir para a tela, quando
 * o atual é dado como parado e para onde vai a sinalização. Sem DOM nem WebRTC aqui: quem
 * mede e quem fecha conexão é o `webrtc.ts`. Os prazos são os mesmos de `relay_node.rs`.
 */

/** Quadros válidos que o relay entrega antes de substituir o que está na tela. */
export const RELAY_VALID_FRAMES = 15;
/** Prazo para o primeiro quadro de um pai novo com a tela sem imagem. */
export const RELAY_START_MS = 3_000;
/**
 * O mesmo prazo com o caminho antigo ainda entregando. Entre casas o pai novo leva de 3 a
 * 9 s para começar; desistir dele antes só troca a árvore de lugar à toa.
 */
export const RELAY_START_COVERED_MS = 8_000;
/** Vídeo que já vinha e parou por este tempo: o pai é largado. */
export const RELAY_SILENT_MS = 2_000;
/** O pai responde mas não tem vídeo: quem parou está acima dele. Dá tempo de o ramo se refazer. */
export const RELAY_STARVED_MS = 3_500;
const RELAY_ALIVE_WINDOW_MS = 1_500;
/** Descanso de um pai que falhou, para este espectador e esta live. */
export const RELAY_COOLDOWN_MS = 60_000;
/** Depois de perder o pai, quanto a árvore tem para dar outro antes de pedir o direto. */
export const RELAY_RESCUE_MS = 700;

export interface RelayWatch {
  /** Contador de quadros quando a contagem começou. */
  base: number;
  frames: number;
  framesAt: number;
  bytes: number;
  bytesAt: number;
}

export function openRelayWatch(at: number, frames = 0): RelayWatch {
  return { base: frames, frames, framesAt: at, bytes: 0, bytesAt: Number.NEGATIVE_INFINITY };
}

export function stepRelayWatch(
  watch: RelayWatch,
  sample: { at: number; frames: number; bytes: number },
): RelayWatch {
  const restarted = sample.frames < watch.frames;
  return {
    base: restarted ? 0 : watch.base,
    frames: sample.frames,
    framesAt: sample.frames !== watch.frames ? sample.at : watch.framesAt,
    bytes: sample.bytes,
    bytesAt: sample.bytes !== watch.bytes ? sample.at : watch.bytesAt,
  };
}

export function hasValidFrames(watch: RelayWatch | undefined): boolean {
  return !!watch && watch.frames - watch.base >= RELAY_VALID_FRAMES;
}

export function relayStartLimit(covered: boolean): number {
  return covered ? RELAY_START_COVERED_MS : RELAY_START_MS;
}

/** `covered`: outro caminho ainda põe imagem na tela enquanto este pai não começa. */
export function relayIsSilent(watch: RelayWatch, now: number, covered = false): boolean {
  if (watch.frames === watch.base) return now - watch.framesAt >= relayStartLimit(covered);
  const starved = now - watch.bytesAt < RELAY_ALIVE_WINDOW_MS;
  return now - watch.framesAt >= (starved ? RELAY_STARVED_MS : RELAY_SILENT_MS);
}

/**
 * O "pronto" do espectador vale para o pai que o plano dá a ele agora? O aviso pode ter
 * saído antes de o plano novo chegar lá e falar do pai anterior: aceitá-lo cortava o direto
 * enquanto o pai novo nem tinha começado.
 */
export function relayReadyThrough(
  links: readonly { sharerId: string; parentId: string }[] | undefined,
  sharerId: string,
  parentId: string | undefined,
): boolean {
  return !!parentId && !!links?.some((link) => link.sharerId === sharerId && link.parentId === parentId);
}

/** Pais em descanso, por live. O par vence sozinho: uma falha não condena o pai para sempre. */
export class RelayCooldowns {
  private readonly until = new Map<string, Map<string, number>>();

  add(sharerId: string, parentId: string, now: number) {
    const parents = this.until.get(sharerId) ?? new Map<string, number>();
    parents.set(parentId, now + RELAY_COOLDOWN_MS);
    this.until.set(sharerId, parents);
  }

  active(sharerId: string, parentId: string, now: number): boolean {
    return (this.until.get(sharerId)?.get(parentId) ?? 0) > now;
  }

  links(now: number): { sharerId: string; parentId: string }[] {
    return [...this.until].flatMap(([sharerId, parents]) =>
      [...parents].filter(([, until]) => until > now).map(([parentId]) => ({ sharerId, parentId })));
  }

  clear(sharerId: string) {
    this.until.delete(sharerId);
  }
}

/** Pai na configuração `pai|filho1,filho2` do nó. */
export function relayNodeParent(config: string | undefined): string | null {
  return config === undefined ? null : config.slice(0, config.indexOf('|'));
}

/**
 * Quem recebe a offer (ou o ICE) de um vídeo: o nó relay deste app ou a tela.
 * Com `sharerId` vem de um pai de relay; sem ele, do próprio host.
 */
export function relaySignalTarget(
  me: { desktop: boolean; nodes: ReadonlyMap<string, string> },
  msg: { from: string; sharerId?: string },
): 'node' | 'screen' {
  if (!msg.sharerId || msg.sharerId === msg.from) {
    return relayNodeParent(me.nodes.get(msg.from)) === msg.from ? 'node' : 'screen';
  }
  if (me.nodes.has(msg.sharerId)) return 'node';
  // Um nó por máquina: o loopback da tela é um só.
  return me.desktop && me.nodes.size === 0 ? 'node' : 'screen';
}

/** O espectador já tem o vídeo desta live, e por isso pode ser pai de alguém? */
export function viewerHoldsVideo(
  peerId: string,
  sharerId: string,
  direct: readonly { peerId?: string | null; rttMs: number | null }[],
  announced: { relayVideoSharerIds: readonly string[]; otherRelays?: number } | undefined,
): boolean {
  if ((announced?.otherRelays ?? 0) > 0) return false;
  return !!announced?.relayVideoSharerIds.includes(sharerId)
    || direct.some((report) => report.peerId === peerId && report.rttMs != null);
}
