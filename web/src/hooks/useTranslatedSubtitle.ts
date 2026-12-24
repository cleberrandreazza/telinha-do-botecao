import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { partyLocalSubtitle } from '../lib/party/partyLocal';
import { partyErrorText, partyLog } from '../lib/party/partyLog';
import type { PartySubtitle } from '../lib/party/partyTypes';
import { alignSubtitleCues } from '../lib/party/subtitleReference';
import { subtitleLanguageKey } from '../lib/party/subtitleLabels';
import {
  addSpan, coveredUntil, cueVisible, firstHole, looksEnglish, nextChunk, parseTimedText, pickEnglishTrack, pickReferenceTrack,
  placeUnit, planUnits, shouldPublish, toSrt, unlabelledTracks, type EmbeddedSubtitleTrack, type TimedText,
} from '../lib/party/subtitleTranslation';

/** De onde vem o inglês. */
export type TranslationSource =
  | { kind: 'embedded'; track: number }
  /** Legenda baixada. `aligned`: horários já acertados pela legenda do próprio arquivo. */
  | { kind: 'download'; cues: TimedText[]; aligned: boolean };

export type TranslationState = 'idle' | 'installing' | 'working' | 'ready' | 'failed';

interface Options {
  /** Vídeo aberto e sem legenda pt-BR própria: vale procurar o inglês. */
  enabled: boolean;
  /** A pessoa quer ver a tradução (ou ninguém escolheu outra coisa). */
  wanted: boolean;
  src: string;
  /** Muda quando o player reabre o mesmo vídeo: a legenda precisa entrar de novo. */
  instance: string;
  /** Legendas dos addons. Só as em inglês interessam, e só sem inglês no arquivo. */
  external: PartySubtitle[];
  /** Posição, duração e até onde o vídeo já chegou, em segundos. */
  read: () => { position: number; duration: number; ready: number } | null;
  /** A legenda entrou ou foi atualizada no player. */
  onPublished: () => void;
  /** Entrou depois de a pessoa já ter escolhido outra: devolve a escolha dela. */
  onStale: () => void;
}

/** O que já se sabe do filme atual. Fica fora do componente: remontar o player não refaz nada. */
interface Job {
  src: string;
  tracks: Promise<EmbeddedSubtitleTrack[]> | null;
  source: TranslationSource | null;
  spans: Array<[number, number]>;
  cues: TimedText[];
  memory: Map<string, string>;
}

let currentJob: Job | null = null;
function jobFor(src: string): Job {
  if (currentJob?.src !== src) currentJob = { src, tracks: null, source: null, spans: [], cues: [], memory: new Map() };
  return currentJob;
}

const MAX_DOWNLOADS = 5;
const TRANSLATE_BATCH = 64;
/** O app recusa o pedido inteiro se uma frase passar disto (`MAX_LINE_CHARS` no Rust). */
const MAX_SENTENCE_CHARS = 2_000;
/** O vídeo costuma estar um pouco à frente das outras faixas no que já foi lido. */
const READY_MARGIN = 1;
const wait = (ms: number) => new Promise<void>((resolve) => { window.setTimeout(resolve, ms); });

function openTracks(job: Job): Promise<EmbeddedSubtitleTrack[]> {
  job.tracks ??= invoke<EmbeddedSubtitleTrack[]>('embedded_subtitles_open', { source: job.src }).catch((reason) => {
    // MP4 e afins: sem leitura da legenda embutida, segue para a baixada.
    partyLog('legenda: não li as faixas do arquivo', { error: partyErrorText(reason) }, 'warn');
    return [];
  });
  return job.tracks;
}

/** O que deu para ler de `[from, to)`: só o que já foi baixado, para não tirar banda do filme. */
interface ReadyLines { from: number; to: number; lines: TimedText[] }

async function readEmbedded(job: Job, track: number, from: number, to: number, position: number): Promise<ReadyLines> {
  if (!(to > from)) return { from, to: from, lines: [] };
  const read = () => invoke<ReadyLines>('embedded_subtitles_read', { source: job.src, track, from, to, position });
  try {
    return await read();
  } catch {
    // O player remontou e fechou o arquivo: abre de novo e tenta mais uma vez.
    await invoke('embedded_subtitles_open', { source: job.src });
    return read();
  }
}

/** Horários das falas de uma legenda do próprio arquivo, para acertar as baixadas. */
async function fileTimeline(job: Job, tracks: EmbeddedSubtitleTrack[]): Promise<Array<{ start: number; end: number }>> {
  const reference = pickReferenceTrack(tracks);
  if (!reference) return [];
  const spans = await invoke<Array<[number, number]>>('embedded_subtitles_timeline', { source: job.src, track: reference.number }).catch(() => []);
  return spans.map(([start, end]) => ({ start, end }));
}

/** Atraso e velocidade que acertam uma legenda baixada pelos horários do arquivo; `null` sem certeza. */
export async function alignToFile(src: string, cues: TimedText[]): Promise<{ offset: number; scale: number } | null> {
  const job = jobFor(src);
  const fit = alignSubtitleCues(await fileTimeline(job, await openTracks(job)), cues);
  partyLog('legenda: baixada comparada com o arquivo', { combina: fit ? Math.round(fit.matched * 100) : null, atraso: fit?.offset, velocidade: fit?.scale, certo: fit?.confident ?? false });
  return fit?.confident ? { offset: fit.offset, scale: fit.scale } : null;
}

/** Baixa as legendas em inglês e fica com a que melhor bate com os horários do arquivo. */
async function downloadEnglish(job: Job, tracks: EmbeddedSubtitleTrack[], external: PartySubtitle[], cancelled: () => boolean): Promise<TranslationSource | null> {
  const candidates = external
    .filter((item) => subtitleLanguageKey(item.lang) === 'en')
    .sort((a, b) => Number(Boolean(b.matched)) - Number(Boolean(a.matched)))
    .slice(0, MAX_DOWNLOADS);
  const timeline = await fileTimeline(job, tracks);
  let first: TimedText[] | null = null;
  let best: { cues: TimedText[]; matched: number } | null = null;
  for (const item of candidates) {
    if (cancelled()) return null;
    try {
      const local = await partyLocalSubtitle(item);
      const response = await fetch(local.url);
      if (!response.ok) continue;
      const cues = parseTimedText(await response.text());
      if (cues.length < 20 || looksEnglish(cues.slice(0, 200).map((cue) => cue.text)) === false) continue;
      first ??= cues;
      // Sem referência não dá para comparar: a 1ª já é a que combina com o arquivo, se houver.
      if (timeline.length === 0) break;
      const fit = alignSubtitleCues(timeline, cues);
      partyLog('legenda: inglês baixado comparado com o arquivo', { combina: fit ? Math.round(fit.matched * 100) : null, atraso: fit?.offset, velocidade: fit?.scale, certo: fit?.confident ?? false });
      if (!fit?.confident || fit.matched <= (best?.matched ?? 0)) continue;
      best = { matched: fit.matched, cues: cues.map((cue) => ({ ...cue, start: cue.start * fit.scale + fit.offset, end: cue.end * fit.scale + fit.offset })) };
      if (fit.matched >= 0.85) break;
    } catch (reason) {
      partyLog('legenda: inglês não baixou', { error: partyErrorText(reason) }, 'warn');
    }
  }
  if (best) return { kind: 'download', cues: best.cues, aligned: true };
  return first ? { kind: 'download', cues: first, aligned: false } : null;
}

async function translateSentences(job: Job, sentences: string[]): Promise<void> {
  // Frase absurda fica no original: recusada, ela travaria a tradução do filme inteiro.
  for (const sentence of sentences) if (sentence.length > MAX_SENTENCE_CHARS) job.memory.set(sentence, '');
  const missing = [...new Set(sentences)].filter((sentence) => !job.memory.has(sentence));
  for (let at = 0; at < missing.length; at += TRANSLATE_BATCH) {
    const lines = missing.slice(at, at + TRANSLATE_BATCH);
    const translated = await invoke<string[]>('subtitle_translate', { lines });
    lines.forEach((line, index) => job.memory.set(line, translated[index] ?? ''));
  }
}

/**
 * Legenda em pt-BR traduzida no PC. Com inglês no arquivo, traduz o que o player já baixou,
 * sempre à frente; com inglês do OpenSubtitles, traduz o arquivo todo de uma vez, começando
 * de onde se está. Nada disso passa pela sala: cada PC traduz o seu.
 */
export function useTranslatedSubtitle(options: Options) {
  const [source, setSource] = useState<TranslationSource | null>(null);
  const [state, setState] = useState<TranslationState>('idle');
  const [progress, setProgress] = useState<number | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  // Filme trocado ou fechado: o tradutor devolve a memória.
  useEffect(() => {
    const { src } = options;
    setSource(currentJob?.src === src ? currentJob.source : null);
    setState('idle');
    setPath(null);
    return () => { void invoke('subtitle_translator_stop', { source: src }).catch(() => undefined); };
  }, [options.src]);

  // 1. Acha o inglês: no arquivo; sem idioma marcado, lendo; por fim, no OpenSubtitles.
  useEffect(() => {
    if (!options.enabled) return;
    const job = jobFor(options.src);
    if (job.source) {
      setSource(job.source);
      return;
    }
    let stopped = false;
    const found = (next: TranslationSource, detail: Record<string, unknown>) => {
      job.source = next;
      partyLog('legenda: inglês para traduzir', detail);
      if (!stopped) setSource(next);
    };
    void (async () => {
      const tracks = await openTracks(job);
      const english = pickEnglishTrack(tracks);
      if (english) {
        found({ kind: 'embedded', track: english.number }, { de: 'arquivo', faixa: english.number, falas: english.indexed });
        return;
      }
      let unknown = unlabelledTracks(tracks).slice(0, 2);
      let tried = '';
      const began = Date.now();
      while (!stopped) {
        for (const track of unknown) {
          const now = optionsRef.current.read();
          if (!now || stopped) break;
          const near = await readEmbedded(job, track.number, Math.max(0, now.position - 10), Math.min(now.ready - READY_MARGIN, now.position + 300), now.position).catch(() => null);
          const verdict = looksEnglish((near?.lines ?? []).map((line) => line.text));
          if (verdict) {
            found({ kind: 'embedded', track: track.number }, { de: 'arquivo, sem idioma marcado', faixa: track.number });
            return;
          }
          if (verdict === false) unknown = unknown.filter((item) => item !== track);
        }
        // A lista dos addons pode chegar depois; só tenta de novo quando ela muda.
        const external = optionsRef.current.external;
        const key = external.map((item) => item.url).join('\n');
        if (external.length > 0 && key !== tried && (unknown.length === 0 || Date.now() - began > 20_000)) {
          tried = key;
          const download = await downloadEnglish(job, tracks, external, () => stopped);
          if (stopped) return;
          if (download?.kind === 'download') {
            found(download, { de: 'OpenSubtitles', falas: download.cues.length, horariosAcertados: download.aligned });
            return;
          }
        }
        await wait(2_000);
      }
    })();
    return () => { stopped = true; };
  }, [options.enabled, options.src]);

  // 2. Traduz e entrega ao player, enquanto a pessoa quiser essa legenda.
  useEffect(() => {
    if (!options.enabled || !options.wanted || !source) {
      setState('idle');
      return;
    }
    const job = jobFor(options.src);
    let stopped = false;
    let shown: Array<[number, number]> = [];
    let shownCues: TimedText[] = [];
    let announced = false;
    /** Logo antes de onde a pessoa pulou: não foi baixado, e só faz falta se ela voltar. */
    let skipped: [number, number] | null = null;

    const install = async () => {
      setState('installing');
      const unlisten = await listen<{ received: number; total: number }>('subtitle-translator-progress', ({ payload }) => {
        if (!stopped && payload.total > 0) setProgress(Math.min(100, Math.floor((payload.received / payload.total) * 100)));
      });
      try {
        if (await invoke<boolean>('subtitle_translator_ensure')) partyLog('legenda: tradutor instalado');
      } finally {
        unlisten();
        setProgress(null);
      }
    };

    const step = async (): Promise<boolean> => {
      const now = optionsRef.current.read();
      if (!now || !(now.duration > 0)) return false;
      const ready = source.kind === 'embedded'
        ? (now.ready >= now.duration - READY_MARGIN ? now.duration : now.ready - READY_MARGIN)
        : now.duration;
      if (skipped && now.position < skipped[1]) skipped = null;
      const done = skipped ? addSpan(job.spans, skipped[0], skipped[1]) : job.spans;
      const chunk = nextChunk(done, now.position, ready, now.duration)
        ?? (source.kind === 'download' ? firstHole(job.spans, now.duration) : null);
      if (chunk) {
        const found = source.kind === 'embedded'
          ? await readEmbedded(job, source.track, chunk[0], chunk[1], now.position)
          : { from: chunk[0], to: chunk[1], lines: source.cues.filter((cue) => cue.start >= chunk[0] && cue.start < chunk[1]) };
        if (stopped) return false;
        const { from, lines } = found;
        let { to } = found;
        // Ainda não chegou: tenta de novo daqui a pouco.
        if (!(to > from)) return false;
        if (from > chunk[0]) skipped = [chunk[0], from];
        const plan = planUnits(lines);
        // Frase cortada no fim do trecho: espera a próxima fala, se houver tempo.
        const last = plan.units[plan.units.length - 1];
        if (plan.open && plan.units.length > 1 && last && to < now.duration && last.cues[0]!.start - now.position > 6) {
          plan.units.pop();
          to = last.cues[0]!.start;
        }
        await translateSentences(job, plan.units.flatMap((unit) => unit.sentences));
        const placed = plan.units.flatMap((unit) => placeUnit(unit, unit.sentences.map((sentence) => job.memory.get(sentence) ?? '')));
        job.cues = [...job.cues.filter((cue) => cue.start < from || cue.start >= to), ...placed].sort((a, b) => a.start - b.start);
        job.spans = addSpan(job.spans, from, to);
      }
      if (stopped) return false;
      const { position } = optionsRef.current.read() ?? now;
      const left = coveredUntil(shown, position) - position;
      // Trocar com uma fala na tela pode piscar: espera o intervalo, se houver folga.
      if (shouldPublish(shown, job.spans, position, now.duration) && !(left > 8 && cueVisible(shownCues, position))) {
        const spans = job.spans;
        const cues = job.cues;
        // Trecho sem falas (abertura do filme): o mpv recusa uma legenda vazia (código -12).
        if (cues.length === 0) {
          shown = spans;
          return chunk !== null;
        }
        const file = await invoke<string>('native_mpv_set_generated_subtitle', { text: toSrt(cues), title: 'Português (Brasil)', lang: 'pt-BR' });
        if (stopped) {
          optionsRef.current.onStale();
          return false;
        }
        shown = spans;
        shownCues = cues;
        setPath(file);
        setState('ready');
        optionsRef.current.onPublished();
        if (!announced) {
          announced = true;
          partyLog('legenda: tradução entrou', { falas: cues.length, ate: Math.round(coveredUntil(spans, position)), posicao: Math.round(position) });
        }
      }
      return chunk !== null;
    };

    void (async () => {
      let failures = 0;
      let installed = false;
      while (!stopped) {
        try {
          if (!installed) {
            await install();
            installed = true;
            if (stopped) return;
            setState('working');
          }
          const busy = await step();
          failures = 0;
          if (!busy) await wait(500);
        } catch (reason) {
          if (stopped) return;
          failures += 1;
          partyLog('legenda: tradução falhou', { error: partyErrorText(reason), vez: failures }, 'warn');
          if (failures >= 3) setState('failed');
          await wait(Math.min(30_000, 2_000 * 2 ** failures));
        }
      }
    })();
    return () => { stopped = true; };
  }, [options.enabled, options.wanted, options.src, options.instance, source]);

  return { source, state, progress, path };
}
