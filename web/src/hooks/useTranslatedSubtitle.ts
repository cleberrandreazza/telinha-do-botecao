import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { partyLocalSubtitle } from '../lib/party/partyLocal';
import { partyErrorText, partyLog } from '../lib/party/partyLog';
import type { PartySubtitle } from '../lib/party/partyTypes';
import { createSpeechTimeline, SPEECH_BIN_SECONDS } from '../lib/party/subtitleAutoSync';
import { followsRoom, pickSubtitleByAudio, PROBE_EVERY_SECONDS, PROBE_FIRST_SECONDS, PROBE_WINDOW_SECONDS, probeWindows, retimeCues, type RoomTiming } from '../lib/party/subtitlePick';
import { alignSubtitleCues } from '../lib/party/subtitleReference';
import { subtitleLanguageKey } from '../lib/party/subtitleLabels';
import {
  addSpan, coveredUntil, cueVisible, firstHole, looksEnglish, nextChunk, parseTimedText, pickEnglishTrack, pickReferenceTrack,
  placeUnit, planUnits, shouldPublish, toSrt, unlabelledTracks, type EmbeddedSubtitleTrack, type TimedText,
} from '../lib/party/subtitleTranslation';
import { createTranslationMemory, translationDone } from '../lib/party/translationMemory';
import { timelineFor } from './useSubtitleAutoSync';

/** De onde vem o inglês. */
export type TranslationSource =
  | { kind: 'embedded'; track: number }
  /**
   * Legenda baixada. `aligned`: horários já certos. `timing`: o ajuste que este PC mediu, para
   * a sala usar o mesmo. `room`: veio do ajuste da sala (`roomKeyOf`). `bundled`: veio no mesmo torrent.
   */
  | { kind: 'download'; url: string; cues: TimedText[]; aligned: boolean; timing?: { offset: number; scale: number }; room?: string; bundled?: true };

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
  /** Legendas que vieram no mesmo torrent: horários certos, valem antes das dos addons. */
  bundled: PartySubtitle[];
  /** Ajuste que alguém da sala já achou para uma das legendas dos addons. */
  room: RoomTiming | null;
  /** Ajuste que a sincronia durante o filme achou aqui para a traduzida. */
  locked: RoomTiming | null;
  /** Ninguém mexeu nos tempos aqui: pode trocar pelo ajuste da sala. */
  followRoom: boolean;
  /** Pode ler o áudio adiantado para conferir (antes do play, com a sincronia ligada). */
  mayListen: () => boolean;
  /** Os tempos da sala entraram no lugar dos daqui: zera atraso e velocidade do player. */
  onRetimed: () => void;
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
}

const memory = createTranslationMemory();
let currentJob: Job | null = null;
function jobFor(src: string): Job {
  if (currentJob?.src !== src) currentJob = { src, tracks: null, source: null, spans: [], cues: [] };
  return currentJob;
}

const MAX_DOWNLOADS = 5;
/** Conferir as candidatas segura o play: passou disto, segue sem certeza. */
const PICK_LIMIT_MS = 18_000;
/** Nenhuma legenda dos addons até aqui: não há o que conferir, libera o play. */
const NO_CANDIDATE_MS = 6_000;
const BESIDE_LIMIT_MS = 6_000;
/** Teto por trecho lido: num remux 4K, um minuto seriam centenas de MB. */
const PROBE_WINDOW_MB = 48;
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

interface Candidate { url: string; cues: TimedText[] }

async function readSubtitle(item: PartySubtitle): Promise<TimedText[]> {
  const response = await fetch((await partyLocalSubtitle(item)).url);
  return response.ok ? parseTimedText(await response.text()) : [];
}

async function loadCandidate(item: PartySubtitle): Promise<Candidate | null> {
  try {
    const cues = await readSubtitle(item);
    if (cues.length < 20 || looksEnglish(cues.slice(0, 200).map((cue) => cue.text)) === false) return null;
    return { url: item.url, cues };
  } catch (reason) {
    partyLog('legenda: inglês não baixou', { error: partyErrorText(reason) }, 'warn');
    return null;
  }
}

/** Horários certos deste vídeo: de uma legenda dentro do arquivo ou de outra língua no torrent. */
async function videoTimeline(job: Job, tracks: EmbeddedSubtitleTrack[], bundled: PartySubtitle[]): Promise<Array<{ start: number; end: number }>> {
  const own = await fileTimeline(job, tracks);
  const beside = own.length === 0 ? bundled.find((item) => item.lang === 'other') : undefined;
  if (!beside) return own;
  // Pode esperar peers: passou disto, o áudio decide.
  return Promise.race([
    readSubtitle(beside).catch(() => []),
    wait(BESIDE_LIMIT_MS).then(() => []),
  ]);
}

interface Probe {
  /** Áudio ouvido até agora; `done` quando não vem mais nada. */
  poll: () => Promise<{ levels: Map<number, number>; done: boolean }>;
  stop: () => Promise<void>;
}

/** Lê trechos do miolo do filme em paralelo. `null` quando não dá. */
async function startProbe(src: string, duration: number): Promise<Probe | null> {
  const from = probeWindows(duration);
  if (from.length === 0) return null;
  try {
    await invoke('native_mpv_scan_start', { source: src, from, maxSeconds: PROBE_WINDOW_SECONDS, maxMegabytes: PROBE_WINDOW_MB });
  } catch (reason) {
    partyLog('legenda: leitura do miolo do filme falhou', { error: partyErrorText(reason) }, 'warn');
    return null;
  }
  const heard = createSpeechTimeline();
  // Sem certeza agora, o que foi ouvido ainda serve à sincronia durante o filme.
  const shared = timelineFor(src);
  return {
    poll: async () => {
      const result = await invoke<{ samples: Array<{ t: number; db: number | null }>; done: boolean }>('native_mpv_scan_poll');
      for (const item of result.samples) {
        heard.addSample(item.t, item.db);
        shared.addSample(item.t, item.db);
      }
      return { levels: heard.levels(), done: result.done };
    },
    stop: () => invoke<void>('native_mpv_scan_stop').catch(() => undefined),
  };
}

/** Ouve até uma candidata casar com o áudio, o tempo acabar ou a sala já ter a resposta. */
async function listenForMatch(probe: Probe, candidates: Candidate[], until: number, giveUp: () => boolean): Promise<TranslationSource | null> {
  let analysed = 0;
  let next = PROBE_FIRST_SECONDS;
  const began = Date.now();
  while (!giveUp()) {
    const { levels, done } = await probe.poll();
    const last = done || Date.now() >= until;
    const heard = levels.size * SPEECH_BIN_SECONDS;
    if (heard >= next || (last && heard > analysed)) {
      analysed = heard;
      next = heard + PROBE_EVERY_SECONDS;
      const pick = pickSubtitleByAudio(levels, candidates.map((item) => item.cues));
      if (pick) {
        const { url, cues } = candidates[pick.index]!;
        const timing = { offset: pick.offset, scale: pick.scale };
        partyLog('legenda: acertada pelo áudio antes do play', { ...pick, candidatas: candidates.length, ouvidoS: Math.round(heard), segundos: Math.round((Date.now() - began) / 100) / 10 });
        return { kind: 'download', url, cues: retimeCues(cues, timing), aligned: true, timing };
      }
    }
    if (last) break;
    await wait(250);
  }
  partyLog('legenda: áudio não confirmou nenhuma antes do play', { candidatas: candidates.length, ouvidoS: Math.round(analysed) }, 'warn');
  return null;
}

const roomKeyOf = (room: RoomTiming | null) => (room ? `${room.url}|${room.offset}|${room.scale}` : '');

/** A candidata que alguém da sala já acertou, nos mesmos tempos. */
async function roomSource(external: PartySubtitle[], room: RoomTiming | null): Promise<TranslationSource | null> {
  const item = room && external.find((entry) => entry.url === room.url);
  const found = item ? await loadCandidate(item) : null;
  return room && found ? { kind: 'download', url: found.url, cues: retimeCues(found.cues, room), aligned: true, room: roomKeyOf(room) } : null;
}

/**
 * Qual inglês baixado é o deste vídeo: a que a sala já acertou; a que bate com os horários de
 * outra legenda do vídeo; a que bate com o áudio. Sem certeza, a 1ª, marcada como não acertada.
 */
async function downloadEnglish(job: Job, tracks: EmbeddedSubtitleTrack[], options: () => Options, until: number, cancelled: () => boolean): Promise<TranslationSource | null> {
  const { external, bundled } = options();
  const items = external
    .filter((item) => subtitleLanguageKey(item.lang) === 'en')
    .sort((a, b) => Number(Boolean(b.matched)) - Number(Boolean(a.matched)))
    .slice(0, MAX_DOWNLOADS);
  if (items.length === 0) return null;
  const shared = await roomSource(external, options().room);
  if (shared) return shared;
  const timeline = await videoTimeline(job, tracks, bundled);
  const mayListen = () => !cancelled() && options().mayListen() && Date.now() < until;
  // Sem régua, o áudio decide: começa a ler já, enquanto as legendas baixam.
  let probe = timeline.length === 0 && mayListen() ? await startProbe(job.src, options().read()?.duration ?? 0) : null;
  try {
    const loaded: Candidate[] = [];
    let best: { matched: number; source: TranslationSource } | null = null;
    for (const item of items) {
      if (cancelled()) return null;
      // Internet lenta aqui e outra pessoa já acertou: não baixa o resto.
      const ready = await roomSource(external, options().room);
      if (ready) return ready;
      const candidate = await loadCandidate(item);
      if (!candidate) continue;
      loaded.push(candidate);
      if (timeline.length === 0) {
        // Nada com que comparar: a 1ª já é a que combina com o arquivo, se houver.
        if (!probe) break;
        continue;
      }
      const fit = alignSubtitleCues(timeline, candidate.cues);
      partyLog('legenda: inglês baixado comparado com o arquivo', { combina: fit ? Math.round(fit.matched * 100) : null, atraso: fit?.offset, velocidade: fit?.scale, certo: fit?.confident ?? false });
      if (!fit?.confident || fit.matched <= (best?.matched ?? 0)) continue;
      const timing = { offset: fit.offset, scale: fit.scale };
      best = { matched: fit.matched, source: { kind: 'download', url: candidate.url, cues: retimeCues(candidate.cues, timing), aligned: true, timing } };
      if (fit.matched >= 0.85) break;
    }
    if (best) return best.source;
    if (loaded.length === 0) return null;
    if (!probe && mayListen()) probe = await startProbe(job.src, options().read()?.duration ?? 0);
    if (probe) {
      const heard = await listenForMatch(probe, loaded, until, () => cancelled() || options().room !== null).catch(() => null);
      if (heard) return heard;
      const late = await roomSource(external, options().room);
      if (late) return late;
    }
    return { kind: 'download', url: loaded[0]!.url, cues: loaded[0]!.cues, aligned: false };
  } finally {
    // Espera parar: a leitura da sincronia usa o mesmo lugar logo em seguida.
    await probe?.stop();
  }
}

/** Inglês que veio no mesmo torrent. O nome pode não dizer a língua: aí o texto precisa provar. */
async function readBundledEnglish(bundled: PartySubtitle[], cancelled: () => boolean): Promise<TranslationSource | null> {
  const candidates = [...bundled.filter((item) => item.lang === 'en'), ...bundled.filter((item) => item.lang === 'und')].slice(0, 3);
  for (const item of candidates) {
    if (cancelled()) return null;
    try {
      const cues = await readSubtitle(item);
      const english = looksEnglish(cues.slice(0, 200).map((cue) => cue.text));
      if (cues.length >= 20 && (item.lang === 'en' ? english !== false : english === true)) return { kind: 'download', url: item.url, cues, aligned: true, bundled: true };
    } catch (reason) {
      // As outras viriam dos mesmos peers: não vale outra espera, segue para o OpenSubtitles.
      partyLog('legenda: a do torrent não baixou', { error: partyErrorText(reason) }, 'warn');
      return null;
    }
  }
  return null;
}

async function translateSentences(sentences: string[]): Promise<void> {
  // Frase absurda fica no original: recusada, ela travaria a tradução do filme inteiro.
  for (const sentence of sentences) if (sentence.length > MAX_SENTENCE_CHARS) memory.set(sentence, '');
  const missing = [...new Set(sentences)].filter((sentence) => !memory.has(sentence));
  for (let at = 0; at < missing.length; at += TRANSLATE_BATCH) {
    const lines = missing.slice(at, at + TRANSLATE_BATCH);
    const translated = await invoke<string[]>('subtitle_translate', { lines });
    lines.forEach((line, index) => memory.set(line, translated[index] ?? ''));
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
  /** Já se sabe qual inglês vale (ou que não há certeza): o play não precisa mais esperar. */
  const [settled, setSettled] = useState(false);
  /** Legenda trocada pela da sala: a antiga ainda está no player até a nova entrar. */
  const [swapping, setSwapping] = useState(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  // Filme trocado ou fechado: o tradutor devolve a memória.
  useEffect(() => {
    const { src } = options;
    const known = currentJob?.src === src ? currentJob.source : null;
    setSource(known);
    setSettled(known !== null);
    setSwapping(false);
    setState('idle');
    setPath(null);
    return () => { void invoke('subtitle_translator_stop', { source: src }).catch(() => undefined); };
  }, [options.src]);

  // 1. Acha o inglês: no arquivo; junto dele no torrent; sem idioma marcado, lendo; por fim, no OpenSubtitles.
  useEffect(() => {
    if (!options.enabled) return;
    const job = jobFor(options.src);
    if (job.source) {
      setSource(job.source);
      setSettled(true);
      return;
    }
    let stopped = false;
    const settle = () => { if (!stopped) setSettled(true); };
    const opened = Date.now();
    const found = (next: TranslationSource, detail: Record<string, unknown>) => {
      job.source = next;
      partyLog('legenda: inglês para traduzir', detail);
      if (stopped) return;
      setSource(next);
      setSettled(true);
    };
    void (async () => {
      const tracks = await openTracks(job);
      const english = pickEnglishTrack(tracks);
      if (english) {
        found({ kind: 'embedded', track: english.number }, { de: 'arquivo', faixa: english.number, falas: english.indexed });
        return;
      }
      const beside = await readBundledEnglish(optionsRef.current.bundled, () => stopped);
      if (stopped) return;
      if (beside?.kind === 'download') {
        found(beside, { de: 'torrent, junto do vídeo', falas: beside.cues.length });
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
          const download = await downloadEnglish(job, tracks, () => optionsRef.current, opened + PICK_LIMIT_MS, () => stopped);
          if (stopped) return;
          if (download?.kind === 'download') {
            found(download, { de: 'OpenSubtitles', falas: download.cues.length, horariosAcertados: download.aligned });
            return;
          }
        }
        const listed = optionsRef.current.external;
        const none = listed.length > 0 ? !listed.some((item) => subtitleLanguageKey(item.lang) === 'en') : Date.now() - opened >= NO_CANDIDATE_MS;
        if (tried !== '' || (none && unknown.length === 0)) settle();
        await wait(tried === '' && unknown.length === 0 ? 500 : 2_000);
      }
    })();
    return () => { stopped = true; };
  }, [options.enabled, options.src]);

  // Alguém da sala acertou depois: quem está com a legenda ainda solta passa para a mesma.
  // Dois PCs que acertaram quase juntos também: vale o que o servidor guardou primeiro.
  const roomKey = roomKeyOf(options.room);
  const mine = options.locked ?? (source?.kind === 'download' && source.timing ? { url: source.url, ...source.timing } : null);
  const behind = options.room !== null && source?.kind === 'download' && !source.bundled && source.room !== roomKey
    && !followsRoom(mine, options.room);
  useEffect(() => {
    if (!options.enabled || !options.followRoom || !behind) return;
    let stopped = false;
    const { external, room, onRetimed } = optionsRef.current;
    void (async () => {
      let next = await roomSource(external, room);
      for (let attempt = 0; !next && !stopped && attempt < 3; attempt += 1) {
        await wait(3_000);
        if (!stopped) next = await roomSource(external, room);
      }
      if (stopped || !next) return;
      // As frases já traduzidas continuam valendo; as falas e os tempos são outros.
      currentJob = { ...jobFor(options.src), source: next, spans: [], cues: [] };
      partyLog('legenda: ajuste da sala', { atraso: room?.offset, velocidade: room?.scale });
      setSwapping(true);
      setSource(next);
      onRetimed();
    })();
    return () => { stopped = true; };
  }, [options.enabled, options.followRoom, options.src, behind, roomKey]);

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
    let released = false;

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
      // Terminou: fecha só o tradutor e devolve a memória. Se faltar algo depois, ele abre de novo.
      if (translationDone(chunk, ready, now.duration) && !released) {
        released = true;
        void invoke('subtitle_translator_stop', { source: '' }).catch(() => undefined);
        partyLog('legenda: tradução completa');
      }
      if (chunk) {
        released = false;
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
        await translateSentences(plan.units.flatMap((unit) => unit.sentences));
        const placed = plan.units.flatMap((unit) => placeUnit(unit, unit.sentences.map((sentence) => memory.get(sentence))));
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
        setSwapping(false);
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

  return { source, state, progress, path, settled, swapping };
}
