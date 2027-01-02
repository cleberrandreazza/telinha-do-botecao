import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { PartySubtitle } from '../lib/party/partyTypes';
import {
  EMBEDDED_RETRY_MS, embeddedSubtitleTracks, markEmbeddedRead, mergeEmbeddedCues, nextEmbeddedRequest,
} from '../lib/party/embeddedSubtitles';
import type { EmbeddedSubtitleTrack, TimedText } from '../lib/party/subtitleTranslation';

/** Lista as legendas de texto do arquivo. Erro vira lista vazia, sem aviso. */
export function useEmbeddedSubtitleTracks(src: string): PartySubtitle[] {
  const [state, setState] = useState<{ src: string; tracks: PartySubtitle[] }>({ src: '', tracks: [] });
  useEffect(() => {
    if (!src) {
      setState({ src: '', tracks: [] });
      return;
    }
    let stopped = false;
    void invoke<EmbeddedSubtitleTrack[]>('embedded_subtitles_open', { source: src })
      .then((list) => {
        if (!stopped) setState({ src, tracks: embeddedSubtitleTracks(list ?? []) });
      })
      .catch(() => {
        if (!stopped) setState({ src, tracks: [] });
      });
    return () => { stopped = true; };
  }, [src]);
  return state.src === src ? state.tracks : [];
}

interface EmbeddedReadOptions {
  src: string;
  track: number | null;
  read: () => { position: number; duration: number } | null;
}

/** Lê aos poucos a faixa escolhida, à frente da posição atual do vídeo. */
export function useEmbeddedSubtitle({ src, track, read }: EmbeddedReadOptions): TimedText[] {
  const [state, setState] = useState<{ key: string; cues: TimedText[] }>({ key: '', cues: [] });
  const readRef = useRef(read);
  readRef.current = read;
  const key = src && track !== null ? `${src}|${track}` : '';
  useEffect(() => {
    setState({ key, cues: [] });
    if (!key || track === null) return;
    let stopped = false;
    let spans: Array<[number, number]> = [];
    let cues: TimedText[] = [];
    let lastPosition = -1;
    let lastAt = 0;
    const sleep = (ms: number) => new Promise<void>((resolve) => { window.setTimeout(resolve, ms); });
    void (async () => {
      while (!stopped) {
        const now = readRef.current();
        if (!now || !(now.duration > 0)) {
          await sleep(300);
          continue;
        }
        // Salto: recomeça da posição nova.
        const at = Date.now();
        if (lastAt > 0) {
          const elapsed = (at - lastAt) / 1000;
          if (now.position < lastPosition - 1 || now.position - lastPosition > elapsed * 4 + 3) {
            spans = [];
            cues = [];
            setState({ key, cues });
          }
        }
        lastPosition = now.position;
        lastAt = at;
        const chunk = nextEmbeddedRequest(spans, now.position, now.duration);
        if (!chunk) {
          await sleep(400);
          continue;
        }
        let ready: { from: number; to: number; lines: TimedText[] };
        try {
          ready = await invoke('embedded_subtitles_read', {
            source: src, track, from: chunk[0], to: chunk[1], position: now.position,
          });
        } catch {
          if (stopped) return;
          await sleep(EMBEDDED_RETRY_MS);
          continue;
        }
        if (stopped) return;
        if (!(ready.to > ready.from)) {
          // Nada pronto ainda: o gateway não baixou esse trecho.
          await sleep(EMBEDDED_RETRY_MS);
          continue;
        }
        spans = markEmbeddedRead(spans, ready.from, ready.to);
        if (ready.lines.length > 0) {
          cues = mergeEmbeddedCues(cues, ready.lines);
          setState({ key, cues });
        }
      }
    })();
    return () => { stopped = true; };
  }, [key, src, track]);
  return state.key === key ? state.cues : [];
}
