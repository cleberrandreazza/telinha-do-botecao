import Hls from 'hls.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { expectedPosition, formatClock, planCorrection } from '../lib/party/partyClock';
import { audioSwitchFlags, audioTrackLines, loadFileAudioTracks, type FileAudioTrack } from '../lib/party/audioTracks';
import { partyLocalAudioFlags, partyLocalSubtitle } from '../lib/party/partyLocal';
import { presentSubtitles, subtitleLanguageName } from '../lib/party/subtitleLabels';
import { isTauriDesktop } from '../lib/utils';
import type { PartyMedia, PartyState } from '../lib/party/partyTypes';
import {
  describeHlsFailure,
  filePlaybackError,
  HLS_LIVE_MESSAGE,
  HLS_UNSUPPORTED_MESSAGE,
  hlsRecovery,
  isConsciousLocalUrl,
  isHlsUrl,
  vetPlaybackUrl,
  type HlsFailure,
} from '../lib/party/playbackSource';
import Button from './ui/Button';
import Icon from './ui/Icon';
import IconButton from './ui/IconButton';
import PartyAudioMenu from './PartyAudioMenu';
import PartySubtitleMenu from './PartySubtitleMenu';

const VOLUME_KEY = 'botecao-party-volume';
const SYNC_INTERVAL_MS = 500;

function loadVolume(): number {
  try {
    const raw = Number(localStorage.getItem(VOLUME_KEY));
    return Number.isFinite(raw) && raw >= 0 && raw <= 1 && localStorage.getItem(VOLUME_KEY) !== null ? raw : 1;
  } catch {
    return 1;
  }
}

function saveVolume(volume: number) {
  try {
    localStorage.setItem(VOLUME_KEY, String(volume));
  } catch {
    // sem armazenamento: o volume vale só agora
  }
}

interface PartyPlayerProps {
  party: PartyState;
  src: string;
  media: PartyMedia;
  myPeerId: string;
  serverNow: () => number;
  forceMuted?: boolean;
  onControl: (playing: boolean, position: number, playbackRate?: number) => void;
  onQueueEnded: (expectedSeq: number, position: number) => void;
  onLeave: () => void;
  onEnd: () => void;
}

/** <video> sem controles nativos: tudo que muda play, pausa ou posição passa pela sala. */
export default function PartyPlayer({
  party,
  src,
  media,
  myPeerId,
  serverNow,
  forceMuted = false,
  onControl,
  onQueueEnded,
  onLeave,
  onEnd,
}: PartyPlayerProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const partyRef = useRef(party);
  const prevPartyRef = useRef<PartyState | null>(null);
  const endedSentRef = useRef(false);
  const [duration, setDuration] = useState(0);
  const [current, setCurrent] = useState(0);
  const [scrub, setScrub] = useState<number | null>(null);
  const [volume, setVolume] = useState(loadVolume);
  const [muted, setMuted] = useState(false);
  const [needsGesture, setNeedsGesture] = useState(false);
  const [playError, setPlayError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [subtitleIndex, setSubtitleIndex] = useState(-1);
  const subtitleOptions = useMemo(() => presentSubtitles(media.subtitles), [media.subtitles]);
  const [renderedSubtitles, setRenderedSubtitles] = useState<PartyMedia['subtitles']>(media.subtitles);
  const [hlsSubtitleTracks, setHlsSubtitleTracks] = useState<Array<{ index: number; label: string }>>([]);
  const [hlsSubtitleIndex, setHlsSubtitleIndex] = useState(-1);
  const [audioTracks, setAudioTracks] = useState<Array<{ id: number; label: string; language: string }>>([]);
  const [audioTrackIndex, setAudioTrackIndex] = useState(-1);
  const [qualityLevels, setQualityLevels] = useState<Array<{ index: number; label: string }>>([]);
  const [qualityIndex, setQualityIndex] = useState(-1);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [subtitlesOpen, setSubtitlesOpen] = useState(false);
  const [audioOpen, setAudioOpen] = useState(false);
  const [fileTracks, setFileTracks] = useState<FileAudioTrack[]>([]);
  const [filePick, setFilePick] = useState<number | null>(null);
  const [hlsAudioTracks, setHlsAudioTracks] = useState<FileAudioTrack[]>([]);
  const [hlsAudioIndex, setHlsAudioIndex] = useState(-1);
  const hlsRef = useRef<Hls | null>(null);
  partyRef.current = party;

  const tryPlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.play().then(() => setNeedsGesture(false)).catch(() => setNeedsGesture(true));
  }, []);

  // Aplica o estado da sala ao vídeo (play, pause e salto).
  const applyState = useCallback(() => {
    const video = videoRef.current;
    const state = partyRef.current;
    if (!video || video.readyState < 1) return;
    const expected = expectedPosition(state, serverNow(), video.duration);
    if (Math.abs(video.currentTime - expected) > 0.25) video.currentTime = expected;
    video.playbackRate = state.playbackRate ?? 1;
    if (state.playing) tryPlay();
    else {
      video.pause();
      video.playbackRate = state.playbackRate ?? 1;
    }
  }, [serverNow, tryPlay]);

  useEffect(() => {
    applyState();
  }, [party.seq, party.partyId, src, applyState]);

  // Aviso de quem mexeu.
  useEffect(() => {
    const prev = prevPartyRef.current;
    prevPartyRef.current = party;
    if (!prev || prev.partyId !== party.partyId || prev.seq === party.seq || party.byId === myPeerId) return;
    const who = party.byName || 'Alguém';
    if (prev.playing !== party.playing) setToast(`${who} ${party.playing ? 'retomou' : 'pausou'}`);
    else setToast(`${who} pulou para ${formatClock(party.position)}`);
    const timer = window.setTimeout(() => setToast(null), 3_000);
    return () => window.clearTimeout(timer);
  }, [party, myPeerId]);

  // Corrige deriva: velocidade de leve para atraso pequeno, salto para o grande.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const video = videoRef.current;
      const state = partyRef.current;
      if (!video || video.readyState < 1) return;
      if (!state.playing) {
        if (!video.paused) video.pause();
        if (video.playbackRate !== 1) video.playbackRate = 1;
        return;
      }
      if (video.paused) {
        if (!video.ended && !needsGesture) tryPlay();
        return;
      }
      const expected = expectedPosition(state, serverNow(), video.duration);
      const correction = planCorrection(video.currentTime - expected, true, expected, video.playbackRate, state.playbackRate ?? 1);
      if (correction.action === 'seek') video.currentTime = correction.to;
      else if (correction.action === 'rate') video.playbackRate = correction.rate;
    }, SYNC_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [needsGesture, serverNow, tryPlay]);

  useEffect(() => {
    const video = videoRef.current;
    if (video) {
      video.volume = volume;
      video.muted = muted || forceMuted;
    }
  }, [volume, muted, forceMuted, src]);

  useEffect(() => {
    setSubtitleIndex(-1);
    setSubtitlesOpen(false);
    setAudioOpen(false);
    setFilePick(null);
    setAudioTrackIndex(-1);
    setAudioTracks([]);
    setQualityLevels([]);
    setQualityIndex(-1);
    setSettingsOpen(false);
  }, [src]);

  // HLS entra no mesmo <video>. Play, pausa e seek continuam nos efeitos da sala.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !src) return;
    let hls: Hls | null = null;
    let stopped = false;
    let recoveries = 0;
    let triedNative = false;
    let triedHls = false;
    let mode: 'file' | 'native-hls' | 'hlsjs' = 'file';
    const allowLocal = isConsciousLocalUrl(src);
    const blocked = { message: '' };

    const destroyHls = () => {
      if (!hls) return;
      hls.destroy();
      hls = null;
    };
    const fail = (message: string) => {
      if (!stopped) setPlayError(message);
    };
    const failureOf = (type: string): HlsFailure => {
      if (type === Hls.ErrorTypes.NETWORK_ERROR) return 'network';
      if (type === Hls.ErrorTypes.MEDIA_ERROR) return 'media';
      if (type === Hls.ErrorTypes.MUX_ERROR) return 'mux';
      return 'other';
    };
    const playFile = (nativeHls: boolean) => {
      destroyHls();
      mode = nativeHls ? 'native-hls' : 'file';
      if (nativeHls) triedNative = true;
      video.src = src;
    };
    const playHlsJs = () => {
      destroyHls();
      if (!Hls.isSupported()) {
        if (video.canPlayType('application/vnd.apple.mpegurl')) playFile(true);
        else fail(HLS_UNSUPPORTED_MESSAGE);
        return;
      }
      mode = 'hlsjs';
      triedHls = true;
      video.removeAttribute('src');
      const instance = new Hls({
        enableWorker: false,
        lowLatencyMode: false,
        xhrSetup: (xhr, requestUrl) => {
          xhr.withCredentials = false;
          const verdict = vetPlaybackUrl(requestUrl, allowLocal);
          if (!verdict.ok) {
            blocked.message = verdict.message;
            throw new Error(verdict.message);
          }
        },
      });
      hls = instance;
      hlsRef.current = instance;
      instance.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, (_event, data) => {
        if (stopped) return;
        const tracks = data.subtitleTracks.map((track, index) => ({
          index,
          label: track.name || track.lang || `Legenda ${index + 1}`,
        }));
        setHlsSubtitleTracks(tracks);
        setHlsSubtitleIndex(instance.subtitleTrack);
      });
      instance.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_event, data) => {
        if (stopped) return;
        setHlsAudioTracks(data.audioTracks.map((track) => listedAudio(track.lang || 'und', track.name || '')));
        setHlsAudioIndex(instance.audioTrack);
      });
      instance.on(Hls.Events.AUDIO_TRACK_SWITCHED, (_event, data) => {
        if (!stopped) setHlsAudioIndex(data.id);
      });
      instance.on(Hls.Events.MANIFEST_PARSED, () => {
        if (stopped) return;
        setQualityLevels(instance.levels.map((level, index) => ({
          index,
          label: level.height ? `${level.height}p` : `${Math.round(level.bitrate / 1000)} kbps`,
        })));
        setQualityIndex(-1);
      });
      instance.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal || stopped) return;
        if (blocked.message) {
          destroyHls();
          fail(blocked.message);
          return;
        }
        const failure = failureOf(data.type);
        const step = hlsRecovery(failure, recoveries);
        if (step === 'retry-network') {
          recoveries += 1;
          instance.startLoad();
          return;
        }
        if (step === 'retry-media') {
          recoveries += 1;
          instance.recoverMediaError();
          return;
        }
        destroyHls();
        if (!triedNative && video.canPlayType('application/vnd.apple.mpegurl')) {
          playFile(true);
          return;
        }
        fail(describeHlsFailure(failure, data.response?.code));
      });
      instance.on(Hls.Events.LEVEL_LOADED, (_event, data) => {
        if (!data.details.live || stopped) return;
        destroyHls();
        fail(HLS_LIVE_MESSAGE);
      });
      instance.attachMedia(video);
      instance.loadSource(src);
    };
    const onVideoError = () => {
      if (stopped) return;
      if (mode === 'native-hls' && !triedHls && Hls.isSupported()) {
        playHlsJs();
        return;
      }
      if (mode === 'hlsjs') return;
      fail(filePlaybackError(video.error?.code));
    };

    setPlayError(null);
    setHlsSubtitleTracks([]);
    setHlsSubtitleIndex(-1);
    endedSentRef.current = false;
    video.addEventListener('error', onVideoError);
    if (!isHlsUrl(src)) playFile(false);
    else playHlsJs();

    return () => {
      stopped = true;
      video.removeEventListener('error', onVideoError);
      destroyHls();
      hlsRef.current = null;
      setQualityLevels([]);
      setQualityIndex(-1);
      setHlsSubtitleTracks([]);
      setHlsSubtitleIndex(-1);
      setHlsAudioTracks([]);
      setHlsAudioIndex(-1);
      video.removeAttribute('src');
      video.load();
    };
  }, [src]);

  useEffect(() => {
    setFileTracks([]);
    if (!src || isHlsUrl(src) || !canScanAudio(src)) return;
    let cancelled = false;
    void loadFileAudioTracks(src).then((tracks) => {
      if (!cancelled) setFileTracks(tracks);
    });
    return () => { cancelled = true; };
  }, [src]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const refreshAudioTracks = () => {
      const tracks = (video as HTMLVideoElement & { audioTracks?: { length: number; [index: number]: { id?: string; label?: string; language?: string; enabled: boolean } } }).audioTracks;
      if (!tracks) { setAudioTracks([]); return; }
      const next = Array.from({ length: tracks.length }, (_, index) => {
        const track = tracks[index];
        return { id: index, label: track?.label || track?.language || `Faixa ${index + 1}`, language: track?.language || '' };
      });
      setAudioTracks(next);
      const active = Array.from({ length: tracks.length }, (_, index) => tracks[index]?.enabled ? index : -1).find((index) => index >= 0) ?? -1;
      setAudioTrackIndex(active);
    };
    refreshAudioTracks();
    video.addEventListener('loadedmetadata', refreshAudioTracks);
    video.addEventListener('loadeddata', refreshAudioTracks);
    return () => {
      video.removeEventListener('loadedmetadata', refreshAudioTracks);
      video.removeEventListener('loadeddata', refreshAudioTracks);
    };
  }, [src]);

  useEffect(() => {
    setSubtitleIndex(-1);
  }, [src]);

  // Só a legenda escolhida é baixada. A lista inteira fica no menu, com o nome da língua.
  useEffect(() => {
    const track = subtitleIndex >= 0 ? subtitleOptions[subtitleIndex] : undefined;
    if (!track) {
      setRenderedSubtitles([]);
      return;
    }
    let cancelled = false;
    const objectUrls: string[] = [];
    void (async () => {
      try {
        let sourceUrl = track.url;
        if (isTauriDesktop() && !sourceUrl.startsWith('http://127.0.0.1:')) {
          const local = await partyLocalSubtitle(track);
          sourceUrl = local.url;
        }
        const response = await fetch(sourceUrl);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body = await response.text();
        let playUrl = sourceUrl;
        if (!/^\uFEFF?\s*WEBVTT(?:\s|$)/i.test(body)) {
          if (!body.includes('-->') || !/\d{2}:\d{2}:\d{2}[,.]\d{3}/.test(body)) {
            if (/\.srt(?:$|[?#])/i.test(sourceUrl)) {
              if (!cancelled) setRenderedSubtitles([]);
              return;
            }
          } else {
            const cues = body.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) =>
              line.includes('-->') ? line.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2') : line,
            ).join('\n');
            const blob = new Blob([`WEBVTT\n\n${cues}\n`], { type: 'text/vtt;charset=utf-8' });
            playUrl = URL.createObjectURL(blob);
            objectUrls.push(playUrl);
          }
        }
        if (!cancelled) setRenderedSubtitles([{ ...track, url: playUrl }]);
      } catch {
        if (!cancelled) setRenderedSubtitles([]);
      }
    })();
    return () => {
      cancelled = true;
      for (const url of objectUrls) URL.revokeObjectURL(url);
    };
  }, [subtitleIndex, subtitleOptions]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const apply = () => {
      const tracks = video.textTracks;
      for (let index = 0; index < tracks.length; index += 1) {
        const track = tracks[index];
        if (track) track.mode = subtitleIndex >= 0 && index === 0 ? 'showing' : 'disabled';
      }
    };
    apply();
    video.textTracks.addEventListener('addtrack', apply);
    return () => video.textTracks.removeEventListener('addtrack', apply);
  }, [subtitleIndex, src, renderedSubtitles]);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === wrapRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const next = !partyRef.current.playing;
    if (next) tryPlay();
    else video.pause();
    onControl(next, video.currentTime);
  }, [onControl, tryPlay]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && (subtitlesOpen || audioOpen)) {
        setSubtitlesOpen(false);
        setAudioOpen(false);
        return;
      }
      if (event.code !== 'Space') return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable || target.closest('[role="dialog"]'))) return;
      event.preventDefault();
      togglePlay();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, subtitlesOpen, audioOpen]);

  const commitSeek = (value: number) => {
    const video = videoRef.current;
    setScrub(null);
    if (!video) return;
    video.currentTime = value;
    onControl(partyRef.current.playing, value);
  };

  const shown = scrub ?? current;
  const effectiveMuted = muted || forceMuted;
  const playbackRate = party.playbackRate ?? 1;
  const elementAudio = audioTracks.map((track) => listedAudio(track.language, track.label));
  const shownAudio = fileTracks.length ? fileTracks : hlsAudioTracks.length ? hlsAudioTracks : elementAudio;
  const audioIndex = fileTracks.length
    ? (filePick ?? Math.max(0, fileTracks.findIndex((track) => track.isDefault)))
    : hlsAudioTracks.length
      ? Math.max(0, hlsAudioIndex)
      : Math.max(0, audioTrackIndex);
  const audioLabel = shownAudio.length ? audioTrackLines(shownAudio[Math.min(audioIndex, shownAudio.length - 1)]!).title : 'Áudio';

  const chooseAudio = (index: number) => {
    if (index === audioIndex) return;
    if (fileTracks.length) {
      const flags = audioSwitchFlags(fileTracks, index);
      if (!flags) return;
      const video = videoRef.current;
      void partyLocalAudioFlags(flags).then(() => {
        setFilePick(index);
        if (!video) return;
        const time = video.currentTime;
        const resume = () => {
          if (Number.isFinite(time) && time > 0) video.currentTime = time;
          if (partyRef.current.playing) tryPlay();
        };
        video.addEventListener('loadedmetadata', resume, { once: true });
        video.src = `${src.split('?')[0]}?a=${index}`;
      }).catch(() => undefined);
      return;
    }
    if (hlsAudioTracks.length) {
      const hls = hlsRef.current;
      if (hls) hls.audioTrack = index;
      setHlsAudioIndex(index);
      return;
    }
    const tracks = (videoRef.current as (HTMLVideoElement & { audioTracks?: { length: number; [index: number]: { enabled: boolean } } }) | null)?.audioTracks;
    if (!tracks) return;
    for (let trackIndex = 0; trackIndex < tracks.length; trackIndex += 1) tracks[trackIndex]!.enabled = trackIndex === index;
    setAudioTrackIndex(index);
  };

  return (
    <div ref={wrapRef} className="relative flex h-full w-full flex-col bg-black">
      <div className="relative min-h-0 flex-1">
        <video
          ref={videoRef}
          crossOrigin={isHlsUrl(src) || src.startsWith('http://127.0.0.1:') ? 'anonymous' : undefined}
          playsInline
          className="h-full w-full cursor-pointer bg-black object-contain"
          onClick={togglePlay}
          onLoadedMetadata={(event) => {
            setDuration(event.currentTarget.duration);
            setPlayError(null);
            applyState();
          }}
          onTimeUpdate={(event) => setCurrent(event.currentTarget.currentTime)}
          onPlaying={() => setNeedsGesture(false)}
          onEnded={(event) => {
            if (endedSentRef.current) return;
            endedSentRef.current = true;
            onQueueEnded(partyRef.current.seq, event.currentTarget.duration);
          }}
          onSeeked={() => {
            endedSentRef.current = false;
          }}
        >
          {renderedSubtitles.map((track, index) => (
            <track key={`${track.url}:${index}`} kind="subtitles" src={track.url} srcLang={trackLang(track.lang)} label={track.label || track.lang} />
          ))}
        </video>

        {needsGesture && !playError && (
          <button
            type="button"
            onClick={() => {
              applyState();
              tryPlay();
            }}
            className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-black/60 text-on-surface"
          >
            <Icon name="play_arrow" size={48} />
            <span className="text-body font-semibold">Toque para entrar na sincronia</span>
          </button>
        )}

        {playError && (
          <div role="alert" className="absolute inset-x-4 top-16 z-20 rounded-xl border border-amber-400/50 bg-black/90 px-4 py-3 text-center text-body text-amber-100 shadow-modal">
            {playError}
          </div>
        )}

        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-4 bg-gradient-to-b from-black/85 via-black/45 to-transparent px-5 pb-10 pt-4">
          <div className="min-w-0">
            <p className="truncate text-lg font-semibold text-white drop-shadow" title={party.source.title}>{party.source.title}</p>
            <p className="mt-1 text-xs text-white/70">
              {party.participants.length} assistindo
              {party.source.kind === 'youtube' ? ' · YouTube' : ''}
              {party.source.kind === 'stream' ? ' · Stream' : ''}
              {party.source.kind === 'url' ? ' · Link direto' : ''}
              {party.source.kind === 'file' && media.links > 0
                ? ` · ${media.links} ${media.links === 1 ? 'par P2P' : 'pares P2P'}`
                : ''}
            </p>
          </div>
          <span className="shrink-0 rounded-full border border-white/20 bg-black/40 px-3 py-1 text-[11px] font-medium uppercase tracking-wide text-white/80">
            {party.source.kind === 'youtube' ? 'YouTube' : party.source.kind === 'stream' ? 'Streaming' : party.source.kind === 'file' ? 'P2P' : 'Vídeo'}
          </span>
        </div>

        {!party.playing && !needsGesture && !playError && (
          <button
            type="button"
            onClick={togglePlay}
            aria-label="Retomar reprodução para todos"
            className="absolute left-1/2 top-1/2 z-10 flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/25 bg-black/65 text-white shadow-xl backdrop-blur transition hover:scale-105 hover:bg-black/80"
          >
            <Icon name="play_arrow" size={34} />
          </button>
        )}

        {audioOpen && shownAudio.length > 0 && (
          <div className="absolute inset-0 z-30 flex items-end justify-center p-3" onClick={() => setAudioOpen(false)}>
            <div
              role="dialog"
              aria-label="Áudio"
              onClick={(event) => event.stopPropagation()}
              className="w-full max-w-md overflow-hidden rounded-2xl border border-line bg-surface/95 p-4 shadow-modal backdrop-blur-xl"
            >
              <PartyAudioMenu
                tracks={shownAudio}
                selectedIndex={audioIndex}
                onSelect={chooseAudio}
                onClose={() => setAudioOpen(false)}
              />
            </div>
          </div>
        )}

        {subtitlesOpen && subtitleOptions.length > 0 && (
          <div className="absolute inset-0 z-30 flex items-end justify-center p-3" onClick={() => setSubtitlesOpen(false)}>
            <div
              role="dialog"
              aria-label="Legendas"
              onClick={(event) => event.stopPropagation()}
              className="h-[min(24rem,70%)] w-full max-w-3xl overflow-hidden rounded-2xl border border-line bg-surface/95 p-4 shadow-modal backdrop-blur-xl"
            >
              <PartySubtitleMenu
                tracks={subtitleOptions}
                selectedIndex={subtitleIndex}
                onSelect={setSubtitleIndex}
                onClose={() => setSubtitlesOpen(false)}
              />
            </div>
          </div>
        )}

        {toast && (
          <div role="status" className="absolute left-1/2 top-14 z-20 -translate-x-1/2 rounded-xl border border-primary/30 bg-surface/95 px-3 py-2 text-label text-on-surface shadow-modal backdrop-blur-xl">
            {toast}
          </div>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-3 border-t border-white/10 bg-black/95 px-4 py-3 text-white">
        <IconButton
          icon={party.playing ? 'pause' : 'play_arrow'}
          label={party.playing ? 'Pausar para todos' : 'Tocar para todos'}
          variant="surface"
          onClick={togglePlay}
        />
        <span className="w-24 shrink-0 text-center text-xs tabular-nums text-white/70">
          {formatClock(shown)} / {formatClock(duration)}
        </span>
        <input
          type="range"
          aria-label="Posição do vídeo"
          min={0}
          max={duration || 0}
          step={0.1}
          value={Math.min(shown, duration || 0)}
          disabled={!duration}
          onChange={(event) => setScrub(Number(event.target.value))}
          onPointerUp={(event) => commitSeek(Number((event.target as HTMLInputElement).value))}
          onKeyUp={(event) => {
            if (event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End') {
              commitSeek(Number((event.target as HTMLInputElement).value));
            }
          }}
          className="min-w-0 flex-1 accent-emerald-400"
        />
        {subtitleOptions.length > 0 && (
          <Button
            variant={subtitlesOpen ? 'primary' : 'secondary'}
            size="sm"
            iconRight="expand_more"
            aria-expanded={subtitlesOpen}
            aria-haspopup="dialog"
            onClick={() => {
              setAudioOpen(false);
              setSettingsOpen(false);
              setSpeedOpen(false);
              setSubtitlesOpen((open) => !open);
            }}
          >
            <span className="block max-w-[9.5rem] truncate">
              {subtitleIndex >= 0 ? subtitleLanguageName(subtitleOptions[subtitleIndex]?.lang ?? '') : 'Legendas'}
            </span>
          </Button>
        )}
        {shownAudio.length > 0 && (
          <Button
            variant={audioOpen ? 'primary' : 'secondary'}
            size="sm"
            iconRight="expand_more"
            aria-expanded={audioOpen}
            aria-haspopup="dialog"
            onClick={() => {
              setSubtitlesOpen(false);
              setSettingsOpen(false);
              setSpeedOpen(false);
              setAudioOpen((open) => !open);
            }}
          >
            <span className="block max-w-[9.5rem] truncate">{audioLabel}</span>
          </Button>
        )}
        {true && (
          <div className="relative shrink-0">
            <IconButton icon="settings" label="Configurações de reprodução" variant={settingsOpen ? 'active' : 'ghost'} onClick={() => { setSubtitlesOpen(false); setAudioOpen(false); setSettingsOpen((open) => !open); }} />
            {settingsOpen && (
              <div className="absolute bottom-12 right-0 z-30 grid min-w-56 gap-3 rounded-xl border border-line bg-surface p-3 shadow-modal">
                {hlsSubtitleTracks.length === 0 && qualityLevels.length <= 1 && (
                  <p className="text-caption text-on-surface-variant">Esta fonte não disponibilizou opções adicionais de qualidade.</p>
                )}
                {hlsSubtitleTracks.length > 0 && (
                  <label className="grid gap-1 text-caption text-on-surface-variant">Legendas da transmissão
                    <select value={String(hlsSubtitleIndex)} onChange={(event) => {
                      const next = Number(event.target.value);
                      const hls = hlsRef.current;
                      if (hls) {
                        hls.subtitleTrack = next;
                        hls.subtitleDisplay = next >= 0;
                      }
                      setHlsSubtitleIndex(next);
                    }} className="rounded-lg border border-line bg-surface-container px-2 py-2 text-label text-on-surface">
                      <option value="-1">Desativadas</option>
                      {hlsSubtitleTracks.map((track) => <option key={track.index} value={String(track.index)}>{track.label}</option>)}
                    </select>
                  </label>
                )}
                {qualityLevels.length > 1 && (
                  <label className="grid gap-1 text-caption text-on-surface-variant">Qualidade
                    <select value={String(qualityIndex)} onChange={(event) => {
                      const next = Number(event.target.value);
                      const instance = hlsRef.current;
                      if (instance) instance.currentLevel = next;
                      setQualityIndex(next);
                    }} className="rounded-lg border border-line bg-surface-container px-2 py-2 text-label text-on-surface">
                      <option value="-1">Automática</option>
                      {qualityLevels.map((level) => <option key={level.index} value={String(level.index)}>{level.label}</option>)}
                    </select>
                  </label>
                )}
              </div>
            )}
          </div>
        )}
        <div className="relative shrink-0">
          <Button variant={speedOpen ? 'secondary' : 'ghost'} size="sm" onClick={() => setSpeedOpen((open) => !open)}>{playbackRate}x</Button>
          {speedOpen && (
            <div className="absolute bottom-12 right-0 z-30 grid min-w-28 gap-1 rounded-xl border border-line bg-surface p-2 shadow-modal">
              {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((rate) => (
                <button key={rate} type="button" onClick={() => { setSpeedOpen(false); onControl(partyRef.current.playing, videoRef.current?.currentTime ?? current, rate); }} className={`rounded-lg px-3 py-2 text-left text-label hover:bg-surface-container ${playbackRate === rate ? 'bg-primary-container text-on-primary-container' : 'text-on-surface'}`}>{rate}x{playbackRate === rate ? ' · atual' : ''}</button>
              ))}
            </div>
          )}
        </div>
        <IconButton
          icon={effectiveMuted || volume === 0 ? 'volume_off' : volume < 0.5 ? 'volume_down' : 'volume_up'}
          label={effectiveMuted ? 'Ligar o som (só para você)' : 'Silenciar (só para você)'}
          variant="ghost"
          onClick={() => setMuted((value) => !value)}
        />
        <input
          type="range"
          aria-label="Volume (só para você)"
          min={0}
          max={1}
          step={0.02}
          value={effectiveMuted ? 0 : volume}
          onChange={(event) => {
            const next = Number(event.target.value);
            setVolume(next);
            setMuted(false);
            saveVolume(next);
          }}
          className="w-24 shrink-0 accent-primary"
        />
        <IconButton
          icon={fullscreen ? 'fullscreen_exit' : 'fullscreen'}
          label={fullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
          variant="ghost"
          onClick={() => {
            if (document.fullscreenElement) void document.exitFullscreen();
            else void wrapRef.current?.requestFullscreen();
          }}
        />
        <Button variant="ghost" size="sm" onClick={onLeave}>Sair</Button>
        {confirmEnd ? (
          <Button
            variant="danger"
            size="sm"
            onClick={() => {
              setConfirmEnd(false);
              onEnd();
            }}
            onBlur={() => setConfirmEnd(false)}
            autoFocus
          >
            Encerrar para todos?
          </Button>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => setConfirmEnd(true)}>Encerrar</Button>
        )}
      </div>
    </div>
  );
}

function canScanAudio(url: string): boolean {
  if (!url || url.startsWith('blob:')) return false;
  try {
    const parsed = new URL(url, window.location.href);
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.origin === window.location.origin;
  } catch {
    return false;
  }
}

function listedAudio(lang: string, name: string): FileAudioTrack {
  return { lang: lang || 'und', name, codec: '', channels: 0, isDefault: false, enabledAt: null, defaultAt: null };
}

function trackLang(lang: string): string {
  return /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$/.test(lang) ? lang : 'und';
}
