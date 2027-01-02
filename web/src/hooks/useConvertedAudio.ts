import { useEffect, useRef } from 'react';
import {
  audioShouldPlay,
  convertedAudioUrl,
  isConvertibleSource,
  quietWait,
  reopenStep,
  SEEK_GROUP_MS,
  SYNC_TICK_MS,
  syncAction,
} from '../lib/party/convertedAudio';
import { partyLog } from '../lib/party/partyLog';
import { createElementVolumeGraph, type StreamVolumeGraph } from '../lib/streamVolumeGraph';

export interface ConvertedAudioOptions {
  /** Só o app Linux usa a rota convertida. */
  enabled: boolean;
  video: HTMLVideoElement | null;
  src: string;
  /** Índice da faixa convertida; null quando a rota é a nativa (nada é criado). */
  track: number | null;
  /** Volume e mudo da pessoa, já com o mudo forçado da sala. */
  volume: number;
  muted: boolean;
}

/**
 * Toca a faixa convertida num <audio> escondido, sincronizado com o <video> (o relógio mestre).
 * Sem rota, não existe <audio>. Ao mudar de filme, faixa ou desmontar, a conexão fecha.
 */
export function useConvertedAudio({ enabled, video, src, track, volume, muted }: ConvertedAudioOptions) {
  const active = enabled && video !== null && track !== null && isConvertibleSource(src);
  const graphRef = useRef<StreamVolumeGraph | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!active || !video || track === null) return;
    const audio = document.createElement('audio');
    audio.preload = 'auto';
    audioRef.current = audio;
    graphRef.current = createElementVolumeGraph(audio);

    let start = 0; // início do filme que o áudio atual cobre
    let count = 0; // tentativas de reabrir sem calma
    let lastRetry = 0;
    let giveUp = false;
    let stalled = false; // o vídeo espera dados
    let seekAt = 0;
    let pending = false; // uma reabertura já está agendada
    let timer = 0;
    let disposed = false;

    const schedule = (ms: number, run: () => void) => {
      window.clearTimeout(timer);
      pending = true;
      timer = window.setTimeout(run, ms);
    };
    const play = () => {
      if (audioShouldPlay(video.paused, video.ended, stalled)) void audio.play().catch(() => undefined);
      else audio.pause();
    };
    const open = (at: number) => {
      pending = false;
      start = at;
      audio.src = convertedAudioUrl(src, track, at);
      audio.playbackRate = video.playbackRate;
      play();
    };
    const checkSeek = () => {
      if (disposed) return;
      const wait = quietWait(seekAt, Date.now());
      if (wait > 0) return schedule(wait, checkSeek);
      // Salto da pessoa ou da sala: recomeça a conta e tenta de novo, se preciso.
      giveUp = false;
      count = 0;
      open(video.currentTime);
    };
    const retry = (reason: string) => {
      if (giveUp || pending || disposed) return;
      const step = reopenStep(count, lastRetry, Date.now());
      if (step.giveUp) {
        giveUp = true;
        audio.pause();
        partyLog('áudio convertido: desisti de reabrir', { faixa: track, motivo: reason, tentativas: count }, 'error');
        return;
      }
      count = step.count;
      lastRetry = Date.now();
      schedule(step.wait, () => open(video.currentTime));
    };
    const tick = () => {
      if (disposed || giveUp || pending || video.seeking) return;
      if (audio.paused || audio.readyState < 2) return;
      const action = syncAction(video.currentTime, start + audio.currentTime, video.playbackRate);
      if (action.kind === 'reopen') return retry('desvio');
      audio.playbackRate = action.rate;
    };
    const onWaiting = () => { stalled = true; play(); };
    const onPlaying = () => { stalled = false; play(); };
    const onPlayState = () => play();
    const onRate = () => { audio.playbackRate = video.playbackRate; };
    const onSeeking = () => {
      seekAt = Date.now();
      schedule(SEEK_GROUP_MS, checkSeek);
    };
    const onAudioError = () => {
      if (audio.getAttribute('src')) retry('erro no áudio');
    };
    const events: Array<[EventTarget, string, () => void]> = [
      [video, 'play', onPlayState],
      [video, 'pause', onPlayState],
      [video, 'ended', onPlayState],
      [video, 'waiting', onWaiting],
      [video, 'playing', onPlaying],
      [video, 'ratechange', onRate],
      [video, 'seeking', onSeeking],
      [audio, 'error', onAudioError],
    ];
    events.forEach(([target, name, handler]) => target.addEventListener(name, handler));
    const interval = window.setInterval(tick, SYNC_TICK_MS);
    open(video.currentTime);

    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.clearInterval(interval);
      events.forEach(([target, name, handler]) => target.removeEventListener(name, handler));
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      graphRef.current?.destroy();
      graphRef.current = null;
      audioRef.current = null;
    };
  }, [active, video, src, track]);

  // Volume e mudo valem para o áudio convertido, inclusive acima de 100% (ganho do grafo).
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const graph = graphRef.current;
    if (graph) {
      graph.setForceMuted(muted);
      graph.setGain(volume);
      void graph.resume();
      return;
    }
    audio.volume = Math.min(1, volume);
    audio.muted = muted;
  }, [active, video, src, track, volume, muted]);

  return { graphRef };
}
