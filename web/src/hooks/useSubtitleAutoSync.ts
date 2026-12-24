import { useEffect, useRef, useState } from 'react';
import {
  AUTO_SYNC_MAX_HEARD,
  AUTO_SYNC_MIN_HEARD,
  AUTO_SYNC_RESCALE_EVERY,
  AUTO_SYNC_RETRY_EVERY,
  AUTO_SYNC_TRACK_EVERY,
  createSpeechTimeline,
  createSubtitleLocker,
  createSubtitleTracker,
  type SpeechTimeline,
  type SubtitleCueTime,
} from '../lib/party/subtitleAutoSync';
import { formatSubtitleOffset, subtitleScaleLabel, type SubtitleTiming } from '../lib/party/subtitleOffset';
import { partyErrorText, partyLog } from '../lib/party/partyLog';

/** off: chave desligada ou sem legenda baixada. failed: sem confiança ainda (continua tentando) ou sem áudio. */
export type SubtitleAutoSyncState = 'off' | 'listening' | 'locked' | 'failed';

export interface SubtitleAutoSyncSample {
  playing: boolean;
  /**
   * Níveis medidos desde a última leitura, cada um com o tempo do filme em que foi medido
   * (`time`, s). `db` `null` = não deu para medir (não vira silêncio).
   */
  samples: Array<{ time: number; db: number | null }>;
}

interface Options {
  /** Escuta o áudio do filme (há legenda para baixar). Independe da chave: ao ligar, já há o que analisar. */
  collect: boolean;
  /** O filme: a escuta vale enquanto for o mesmo. */
  mediaKey: string;
  /** Chave ligada e legenda baixada ativa: analisa e ajusta, o filme todo. */
  enabled: boolean;
  /** Muda com a legenda escolhida: a análise recomeça, a escuta continua. */
  resetKey: string;
  sample: () => Promise<SubtitleAutoSyncSample | null>;
  loadCues: () => Promise<SubtitleCueTime[]>;
  onTiming: (timing: SubtitleTiming) => void;
  onNotice: (text: string) => void;
  /** Liga/desliga a medição no player (ex.: filtro do mpv). */
  prepare?: () => Promise<void>;
  teardown?: () => void;
  /**
   * Leitura adiantada do áudio (player nativo): lê minutos do vídeo em segundos, a partir de
   * onde se está. Sem ela, o 1º ajuste espera ouvir o filme em tempo real.
   */
  scan?: {
    start: () => Promise<void>;
    poll: () => Promise<{ samples: Array<{ time: number; db: number | null }>; done: boolean }>;
    stop: () => void;
  };
}

const SCAN_POLL_MS = 250;

const SAMPLE_MS = 100;
/** Tocando e sem nenhuma medição por tanto tempo: o áudio não chega até nós. */
const DEAF_LIMIT_MS = 10_000;
/** Sem travar depois do aviso: tenta com menos frequência. */
const SLOW_RETRY_EVERY = 15;

// Escuta por filme, fora do componente: trocar de legenda, desligar e religar a chave ou
// remontar o player não joga fora o que já foi ouvido. Só o filme atual fica guardado.
const timelines = new Map<string, SpeechTimeline>();
export function timelineFor(mediaKey: string): SpeechTimeline {
  let timeline = timelines.get(mediaKey);
  if (!timeline) {
    timelines.clear();
    timeline = createSpeechTimeline();
    timelines.set(mediaKey, timeline);
  }
  return timeline;
}

function timingNotice(prefix: string, timing: SubtitleTiming): string {
  const speed = subtitleScaleLabel(timing.scale);
  return speed
    ? `${prefix}: ${formatSubtitleOffset(timing.offset)} e velocidade ${speed}.`
    : `${prefix}: ${formatSubtitleOffset(timing.offset)}.`;
}

/**
 * Sincronia automática contínua. A escuta roda com o filme (`collect`); a análise liga com
 * `enabled` e usa tudo o que já foi ouvido, então ligar no meio do filme ajusta na hora.
 */
export function useSubtitleAutoSync(options: Options) {
  const [state, setState] = useState<SubtitleAutoSyncState>('off');
  const [heardSeconds, setHeardSeconds] = useState(0);
  const [playing, setPlaying] = useState(true);
  /** Problema da escuta (sem acesso ao áudio / áudio mudo), para a análise avisar. */
  const [audioProblem, setAudioProblem] = useState<string | null>(null);
  /** A leitura adiantada não depende da escuta ao vivo: enquanto lê, ainda dá para travar. */
  const [scanning, setScanning] = useState(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  /** A análise ativa recebe cada novo trecho ouvido. */
  const onHeardRef = useRef<((timeline: SpeechTimeline, heard: number) => void) | null>(null);

  // Escuta: por filme, enquanto houver legenda para baixar.
  useEffect(() => {
    setAudioProblem(null);
    if (!options.collect) return;
    const timeline = timelineFor(options.mediaKey);
    setHeardSeconds(Math.floor(timeline.heardSeconds()));
    let stopped = false;
    let prepared = false;
    let timer = 0;
    let deafSince: number | null = null;
    let busy = false;

    void (async () => {
      try {
        await optionsRef.current.prepare?.();
        prepared = true;
      } catch (reason) {
        if (stopped) return;
        partyLog('legenda: sincronia automática sem acesso ao áudio', { error: partyErrorText(reason) }, 'warn');
        setAudioProblem('Não deu para ouvir o áudio deste vídeo.');
        return;
      }
      // Desligado enquanto ligava a escuta: desliga de novo.
      if (stopped) {
        optionsRef.current.teardown?.();
        prepared = false;
        return;
      }
      timer = window.setInterval(() => {
        if (busy || stopped) return;
        busy = true;
        void optionsRef.current.sample()
          .then((sample) => {
            if (stopped || !sample) return;
            setPlaying(sample.playing);
            if (!sample.playing) {
              deafSince = null;
              return;
            }
            const measured = sample.samples.filter((item) => item.db !== null && Number.isFinite(item.db));
            if (measured.length === 0) {
              // Silêncio no meio do filme é normal; só desiste se nunca ouviu nada.
              if (timeline.heardSeconds() > 0) return;
              deafSince ??= Date.now();
              if (Date.now() - deafSince >= DEAF_LIMIT_MS) {
                // Segue escutando: vídeo que demora a tocar ainda pode dar áudio.
                deafSince = Number.POSITIVE_INFINITY;
                partyLog('legenda: sincronia automática sem áudio', undefined, 'warn');
                setAudioProblem('Não deu para ouvir o áudio deste vídeo.');
              }
              return;
            }
            deafSince = null;
            setAudioProblem(null);
            for (const item of measured) timeline.addSample(item.time, item.db);
            const heard = timeline.heardSeconds();
            setHeardSeconds(Math.floor(heard));
            onHeardRef.current?.(timeline, heard);
          })
          .catch(() => undefined)
          .finally(() => { busy = false; });
      }, SAMPLE_MS);
    })();

    return () => {
      stopped = true;
      window.clearInterval(timer);
      if (prepared) optionsRef.current.teardown?.();
    };
  }, [options.collect, options.mediaKey]);

  // Análise: com a chave ligada e legenda baixada. Recomeça com a legenda; a escuta fica.
  useEffect(() => {
    onHeardRef.current = null;
    if (!options.enabled) {
      setState('off');
      return;
    }
    let stopped = false;
    let scanStop: (() => void) | null = null;
    setState('listening');
    setPlaying(true);
    const mediaKey = options.mediaKey;

    void (async () => {
      let cues: SubtitleCueTime[];
      try {
        cues = await optionsRef.current.loadCues();
        if (stopped) return;
        if (cues.length === 0) throw new Error('legenda sem falas');
      } catch (reason) {
        if (stopped) return;
        partyLog('legenda: sincronia automática não leu a legenda', { error: partyErrorText(reason) }, 'warn');
        setState('failed');
        return;
      }
      const locker = createSubtitleLocker();
      let tracker: ReturnType<typeof createSubtitleTracker> | null = null;
      let nextTry = 0;
      let nextRescale = 0;
      let warned = false;
      // O aviso de sem-confiança conta o que foi ouvido desde que a análise ligou.
      let startedAt: number | null = null;

      const analyze = (timeline: SpeechTimeline, heard: number) => {
        if (stopped || heard < nextTry) return;
        startedAt ??= heard;
        if (!tracker) {
          nextTry = heard + (warned ? SLOW_RETRY_EVERY : AUTO_SYNC_RETRY_EVERY);
          const lock = locker.attempt(timeline, cues);
          if (lock) {
            const timing = { offset: lock.offset, scale: lock.scale };
            tracker = createSubtitleTracker(timing);
            nextTry = heard + AUTO_SYNC_TRACK_EVERY;
            nextRescale = heard + AUTO_SYNC_RESCALE_EVERY;
            setState('locked');
            optionsRef.current.onTiming(timing);
            optionsRef.current.onNotice(timingNotice('Legenda sincronizada', timing));
            partyLog('legenda: sincronia travou', { ...timing, heard, score: lock.score, zScore: lock.zScore, cues: lock.cues });
          } else if (!warned && heard >= AUTO_SYNC_MIN_HEARD && heard - startedAt >= AUTO_SYNC_MAX_HEARD) {
            warned = true;
            setState('failed');
            partyLog('legenda: sincronia sem confiança', { heard }, 'warn');
          }
          return;
        }
        nextTry = heard + AUTO_SYNC_TRACK_EVERY;
        const rescale = heard >= nextRescale;
        if (rescale) nextRescale = heard + AUTO_SYNC_RESCALE_EVERY;
        const before = tracker.applied();
        const next = tracker.update(timeline, cues, rescale);
        if (!next) return;
        optionsRef.current.onTiming(next);
        // Correção pequena é silenciosa; troca de velocidade avisa.
        if (next.scale !== before.scale) optionsRef.current.onNotice(timingNotice('Legenda reajustada', next));
        partyLog('legenda: sincronia reajustou', { from: before, to: next, heard });
      };

      onHeardRef.current = analyze;
      // O que já foi ouvido antes de ligar: tenta na hora.
      const timeline = timelineFor(mediaKey);
      analyze(timeline, timeline.heardSeconds());
      if (tracker || !optionsRef.current.scan) return;

      // Leitura adiantada: vai juntando à escuta e tentando a cada lote, até travar.
      const scan = optionsRef.current.scan;
      try {
        await scan.start();
      } catch (reason) {
        partyLog('legenda: leitura adiantada do áudio falhou', { error: partyErrorText(reason) }, 'warn');
        return;
      }
      if (stopped) {
        scan.stop();
        return;
      }
      scanStop = scan.stop;
      setScanning(true);
      const began = Date.now();
      while (!stopped && !tracker) {
        await new Promise((resolve) => window.setTimeout(resolve, SCAN_POLL_MS));
        if (stopped) break;
        let batch: Awaited<ReturnType<typeof scan.poll>>;
        try {
          batch = await scan.poll();
        } catch {
          break;
        }
        for (const item of batch.samples) timeline.addSample(item.time, item.db);
        const heard = timeline.heardSeconds();
        setHeardSeconds(Math.floor(heard));
        analyze(timeline, heard);
        if (batch.done) {
          partyLog('legenda: leitura adiantada terminou', { heard, segundos: Math.round((Date.now() - began) / 100) / 10, travou: Boolean(tracker) });
          break;
        }
      }
      if (stopped) return;
      if (tracker) scan.stop();
      scanStop = null;
      setScanning(false);
    })();

    return () => {
      stopped = true;
      onHeardRef.current = null;
      scanStop?.();
      setScanning(false);
    };
  }, [options.enabled, options.resetKey, options.mediaKey]);

  // Falha não vira aviso na tela: o estado aparece no menu de legendas.
  return { state: state === 'listening' && audioProblem && !scanning ? 'failed' as const : state, heardSeconds, playing };
}
