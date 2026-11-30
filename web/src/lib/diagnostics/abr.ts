import type { MetricSample } from './types.ts';

export interface AbrState {
  currentMaxBitrate: number;
  initialBitrate: number;
  minBitrate: number;
  lowFpsCount: number;
  highFpsCount: number;
  targetFps: number;
}

export interface AbrDecision {
  action: 'decrease' | 'increase' | 'hold';
  reason: 'low-fps' | 'bandwidth-limited' | 'stable-fps' | 'mid' | 'unavailable' | 'already-min' | 'already-max' | 'capture-stall';
  fps: number | null;
  previousBitrate: number;
  nextBitrate: number;
  state: AbrState;
}

// O teto inicial vem da resolução escolhida (1080p = 8 Mbps). O tamanho real
// da captura não entra aqui: uma janela menor que o alvo não reduz o teto.
//
// Thresholds antigos (60%/85%) causavam espiral de morte: um FPS já baixo
// fazia o ABR cortar bitrate, o Chrome entregava ainda menos FPS, e a cascata
// ia até 0.5 Mbps. O corte só acontece abaixo de 25% do alvo (~7 fps em 30).
// Isso continua valendo com degradation balanced: um mergulho curto não reduz o teto.
// O piso do controlador é 25% do teto, o mesmo `minBitrate` do sender.
//
// A subida não usa 90% do FPS alvo: a fonte real fica perto de 25 fps e o corte
// nunca desfazia. Com `sourceFps`, o patamar é 90% dessa medida. Sem ela, 75% do alvo.
const LOW_FPS_THRESHOLD = 0.25;
const HIGH_FPS_THRESHOLD = 0.90;
const INCREASE_TARGET_RATIO = 0.75;
const DECREASE_STEP = 0.7;
const INCREASE_STEP = 1.15;
const MIN_LOW_POLLS = 5;
const MIN_HIGH_POLLS = 15;
/** Banda medida abaixo disto, em relação ao teto aplicado, é congestionamento. */
const BANDWIDTH_NETWORK_RATIO = 0.9;
/** O Chromium reporta `bandwidth` enquanto a estimativa de banda ainda sobe. */
const BANDWIDTH_GRACE_MS = 12_000;

export interface AbrSignal {
  availableOutgoingBitrate?: number | null;
  targetBitrate?: number | null;
  sourceFps?: number | null;
  /** Idade da conexão, em ms. null não aplica a carência de 12 s. */
  ageMs?: number | null;
}

function positiveBitrate(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

/** `availableOutgoingBitrate` primeiro. `targetBitrate` só quando a outra falta. */
export function measuredLinkBitrate(
  availableOutgoingBitrate: number | null | undefined,
  targetBitrate: number | null | undefined,
): number | null {
  return positiveBitrate(availableOutgoingBitrate) ?? positiveBitrate(targetBitrate);
}

function bandwidthCountsAsNetwork(
  qualityLimitationReason: string | null,
  measured: number | null,
  ceiling: number,
  ageMs: number | null | undefined,
): boolean {
  if (qualityLimitationReason !== 'bandwidth') return false;
  if (typeof ageMs === 'number' && Number.isFinite(ageMs) && ageMs >= 0 && ageMs < BANDWIDTH_GRACE_MS) {
    return false;
  }
  if (measured === null) return true;
  if (!Number.isFinite(ceiling) || ceiling <= 0) return true;
  return measured < ceiling * BANDWIDTH_NETWORK_RATIO;
}

function increaseReady(fps: number, targetFps: number, sourceFps: number | null | undefined): boolean {
  const source = positiveBitrate(sourceFps);
  if (source !== null) return fps / source >= HIGH_FPS_THRESHOLD;
  if (targetFps <= 0) return false;
  return fps / targetFps >= INCREASE_TARGET_RATIO;
}

/** Piso do sender e do ABR: um quarto do teto da resolução escolhida. */
export function senderMinBitrate(maxBitrate: number): number {
  return Math.round(maxBitrate * 0.25);
}

export function initialAbrState(targetFps: number, maxBitrate: number, minBitrate = senderMinBitrate(maxBitrate)): AbrState {
  return {
    currentMaxBitrate: maxBitrate,
    initialBitrate: maxBitrate,
    minBitrate,
    lowFpsCount: 0,
    highFpsCount: 0,
    targetFps,
  };
}

/** FPS outbound usado pelo ABR. FPS inbound do receptor não entra na conta. null = métrica ausente. */
export function outboundFpsForAbr(sample: MetricSample): number | null {
  const outbound = sample.outbound;
  if (!outbound) return null;
  if (outbound.encodedFps !== null) return outbound.encodedFps;
  if (outbound.reportedFps !== null) return outbound.reportedFps;
  return null;
}

export function evaluateAbr(
  state: AbrState,
  fps: number | null,
  qualityLimitationReason: string | null = null,
  signal: AbrSignal = {},
): AbrDecision {
  const next: AbrState = { ...state };
  const hold = (reason: AbrDecision['reason']): AbrDecision => ({
    action: 'hold',
    reason,
    fps,
    previousBitrate: state.currentMaxBitrate,
    nextBitrate: next.currentMaxBitrate,
    state: next,
  });

  if (fps === null || !Number.isFinite(fps) || state.targetFps <= 0) {
    return hold('unavailable');
  }

  const ratio = fps / state.targetFps;
  const measured = measuredLinkBitrate(signal.availableOutgoingBitrate, signal.targetBitrate);
  const bandwidthLimited = bandwidthCountsAsNetwork(
    qualityLimitationReason,
    measured,
    state.currentMaxBitrate,
    signal.ageMs,
  );
  const cpuLimited = qualityLimitationReason === 'cpu';
  // Origem em zero sem banda limitada: a captura parou. Cortar o teto não devolve quadro.
  if (fps <= 0 && !bandwidthLimited) {
    next.lowFpsCount = 0;
    next.highFpsCount = 0;
    return hold('capture-stall');
  }
  if (bandwidthLimited || (ratio < LOW_FPS_THRESHOLD && !cpuLimited)) {
    next.lowFpsCount = state.lowFpsCount + 1;
    next.highFpsCount = 0;
    if (next.lowFpsCount >= MIN_LOW_POLLS) {
      const reduced = Math.max(state.minBitrate, Math.round(state.currentMaxBitrate * DECREASE_STEP));
      next.lowFpsCount = 0;
      if (reduced < state.currentMaxBitrate) {
        next.currentMaxBitrate = reduced;
        return {
          action: 'decrease',
          reason: bandwidthLimited ? 'bandwidth-limited' : 'low-fps',
          fps,
          previousBitrate: state.currentMaxBitrate,
          nextBitrate: reduced,
          state: next,
        };
      }
      return hold('already-min');
    }
    return hold(bandwidthLimited ? 'bandwidth-limited' : 'low-fps');
  }

  if (increaseReady(fps, state.targetFps, signal.sourceFps) && !bandwidthLimited) {
    next.highFpsCount = state.highFpsCount + 1;
    next.lowFpsCount = 0;
    if (next.highFpsCount >= MIN_HIGH_POLLS && state.currentMaxBitrate < state.initialBitrate) {
      const raised = Math.min(state.initialBitrate, Math.round(state.currentMaxBitrate * INCREASE_STEP));
      next.highFpsCount = 0;
      if (raised > state.currentMaxBitrate) {
        next.currentMaxBitrate = raised;
        return {
          action: 'increase',
          reason: 'stable-fps',
          fps,
          previousBitrate: state.currentMaxBitrate,
          nextBitrate: raised,
          state: next,
        };
      }
      return hold('already-max');
    }
    return hold('stable-fps');
  }

  next.lowFpsCount = Math.max(0, state.lowFpsCount - 1);
  next.highFpsCount = Math.max(0, state.highFpsCount - 1);
  return hold('mid');
}

export interface BitrateApplier {
  applyMaxBitrate(bitrate: number): void;
}

export interface AbrChange {
  action: 'decrease' | 'increase';
  from: number;
  to: number;
  fps: number | null;
}

/**
 * Consome amostras já coletadas. Não chama getStats.
 * Avalia a cada 2 amostras para manter o intervalo de 2s com coleta de 1s.
 */
export class AdaptiveBitrateController {
  private state: AbrState;
  private samplesSinceEval = 0;
  private stopped = false;
  private startedAt: number | null;
  private readonly applier: BitrateApplier;
  private readonly onChange?: (change: AbrChange) => void;

  constructor(
    applier: BitrateApplier,
    targetFps: number,
    maxBitrate: number,
    onChange?: (change: AbrChange) => void,
    startedAt: number | null = null,
  ) {
    this.applier = applier;
    this.onChange = onChange;
    this.startedAt = startedAt;
    this.state = initialAbrState(targetFps, maxBitrate, senderMinBitrate(maxBitrate));
  }

  /** Relógio da primeira amostra. Reiniciar o ABR da mesma conexão não zera a carência. */
  startedAtMs(): number | null {
    return this.startedAt;
  }

  onSample(sample: MetricSample) {
    if (this.stopped || sample.role !== 'sender') return;
    if (this.startedAt === null && Number.isFinite(sample.timestamp)) this.startedAt = sample.timestamp;
    this.samplesSinceEval += 1;
    if (this.samplesSinceEval < 2) return;
    this.samplesSinceEval = 0;
    const ageMs = this.startedAt === null || !Number.isFinite(sample.timestamp)
      ? null
      : sample.timestamp - this.startedAt;
    const decision = evaluateAbr(
      this.state,
      outboundFpsForAbr(sample),
      sample.outbound?.qualityLimitationReason ?? null,
      {
        availableOutgoingBitrate: sample.network?.availableOutgoingBitrate ?? null,
        targetBitrate: sample.outbound?.targetBitrate ?? null,
        sourceFps: sample.outbound?.sourceFps ?? null,
        ageMs,
      },
    );
    this.state = decision.state;
    if (decision.action === 'decrease' || decision.action === 'increase') {
      this.applier.applyMaxBitrate(decision.nextBitrate);
      this.onChange?.({
        action: decision.action,
        from: decision.previousBitrate,
        to: decision.nextBitrate,
        fps: decision.fps,
      });
    }
  }

  stop() {
    this.stopped = true;
  }

  getState(): string {
    const pct = Math.round((this.state.currentMaxBitrate / this.state.initialBitrate) * 100);
    return `${(this.state.currentMaxBitrate / 1_000_000).toFixed(1)}Mbps (${pct}%)`;
  }
}
