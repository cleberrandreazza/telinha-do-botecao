import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { expectedPosition, formatClock } from '../lib/party/partyClock';
import type { PartyMedia, PartyState } from '../lib/party/partyTypes';
import { partyEventTitle } from '../lib/party/partyPoster';
import { SessionPlayerHeader } from './PartySessionExit';
import { PlayerControlsBar } from './ui/PlayerControlsBar';
import { PlayerErrorState } from './ui/PlayerErrorState';
import Icon from './ui/Icon';

interface NativeMpvStatus {
  paused: boolean;
  time_pos: number | null;
  duration: number | null;
  eof_reached: boolean;
}

interface NativeMpvPartyPlayerProps {
  party: PartyState;
  src: string;
  media: PartyMedia;
  serverNow: () => number;
  onControl: (playing: boolean, position: number, playbackRate?: number) => void;
  onReadyChange?: (partyId: string, ready: boolean | null) => void;
  onQueueEnded: (expectedSeq: number, position: number) => void;
  onLeave: () => void;
  onEnd: () => void;
  canEnd?: boolean;
  canSteer?: boolean;
  canStart?: boolean;
  topActions?: React.ReactNode;
  hidden?: boolean;
}

export default function NativeMpvPartyPlayer({
  party, src, media, serverNow, onControl, onReadyChange, onQueueEnded,
  onLeave, onEnd, canEnd = false, canSteer = true, canStart = true,
  topActions, hidden = false,
}: NativeMpvPartyPlayerProps) {
  const [status, setStatus] = useState<NativeMpvStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(true);
  const [volume, setVolume] = useState(100);
  const [muted, setMuted] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [seeking, setSeeking] = useState<number | null>(null);
  const [speedOpen, setSpeedOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const partyRef = useRef(party);
  const statusRef = useRef<NativeMpvStatus | null>(null);
  const endedRef = useRef(false);
  const lastCorrectionRef = useRef(0);
  partyRef.current = party;
  statusRef.current = status;

  const stop = useCallback(async () => {
    try { await invoke('native_mpv_stop'); } catch { /* já encerrado */ }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setStarting(true);
    setError(null);
    setStatus(null);
    endedRef.current = false;
    void (async () => {
      try {
        await invoke('native_mpv_start', { source: src });
        if (cancelled) {
          await stop();
          return;
        }
        setStarting(false);
        onReadyChange?.(party.partyId, true);
      } catch (reason) {
        if (cancelled) return;
        setStarting(false);
        setError(String(reason));
        onReadyChange?.(party.partyId, false);
      }
    })();
    return () => {
      cancelled = true;
      onReadyChange?.(party.partyId, null);
      void stop();
    };
  }, [src, party.partyId, onReadyChange, stop]);

  useEffect(() => {
    if (starting || error || !src) return;
    let cancelled = false;
    let polling = false;
    const poll = async () => {
      if (polling || cancelled) return;
      polling = true;
      try {
        const next = await invoke<NativeMpvStatus>('native_mpv_get_status');
        if (cancelled) return;
        statusRef.current = next;
        setStatus(next);
        if (next.eof_reached && !endedRef.current) {
          endedRef.current = true;
          onQueueEnded(partyRef.current.seq, next.duration ?? next.time_pos ?? 0);
        }
      } catch (reason) {
        if (!cancelled) setError(String(reason));
      } finally {
        polling = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 300);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [starting, error, src, onQueueEnded]);

  // O relógio da sala continua autoritativo. O mpv só executa play/pause/seek.
  useEffect(() => {
    if (starting || error || !status) return;
    const state = party;
    const expected = expectedPosition(state, serverNow(), status.duration ?? Number.POSITIVE_INFINITY);
    if (state.ended && !state.playing) {
      if (!status.paused) void invoke('native_mpv_set_pause', { paused: true }).catch(setError);
      return;
    }
    if (status.paused === state.playing) {
      void invoke('native_mpv_set_pause', { paused: !state.playing }).catch(setError);
    }
    if (state.playing && Number.isFinite(expected) && status.time_pos !== null) {
      const drift = status.time_pos - expected;
      const now = Date.now();
      if (Math.abs(drift) > 1.5 && now - lastCorrectionRef.current > 2500) {
        lastCorrectionRef.current = now;
        void invoke('native_mpv_seek', { seconds: Math.max(0, expected) }).catch(setError);
      }
    }
  }, [party.playing, party.position, party.serverTs, party.seq, party.ended, party.playbackRate, status, starting, error, serverNow]);

  useEffect(() => {
    if (starting || error) return;
    void invoke('native_mpv_set_speed', { speed: party.playbackRate ?? 1 }).catch(setError);
  }, [party.playbackRate, starting, error]);

  useEffect(() => {
    if (starting || error) return;
    void invoke('native_mpv_set_volume', { volume: muted ? 0 : volume }).catch(setError);
  }, [volume, muted, starting, error]);

  const togglePlay = () => {
    if (!status || (party.playing ? !canSteer : !canStart)) return;
    const next = !party.playing;
    const position = status.time_pos ?? party.position;
    void invoke('native_mpv_set_pause', { paused: !next }).catch(setError);
    onControl(next, position);
  };

  const commitSeek = (position: number) => {
    const duration = status?.duration ?? 0;
    const target = Math.max(0, duration > 0 ? Math.min(position, duration) : position);
    setSeeking(null);
    endedRef.current = false;
    void invoke('native_mpv_seek', { seconds: target }).catch(setError);
    onControl(partyRef.current.playing, target);
  };

  const current = status?.time_pos ?? 0;
  const duration = status?.duration ?? 0;
  const playbackLocked = party.playing ? !canSteer : !canStart;

  return (
    <div ref={wrapperRef} className="relative h-full w-full overflow-hidden bg-black" onMouseMove={() => undefined}>
      <SessionPlayerHeader
        title={partyEventTitle(party)}
        onBack={onLeave}
        canEnd={canEnd}
        onEnd={onEnd}
        actions={topActions}
        hidden={fullscreen}
      />
      {starting && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-black/70 text-white">
          <Icon name="progress_activity" size={28} className="animate-spin" />
          <p className="text-label">Abrindo reprodução nativa…</p>
        </div>
      )}
      {error && <div className="absolute inset-0 z-20 flex items-center justify-center bg-black p-6"><PlayerErrorState message={error} /></div>}
      {!error && !starting && !party.playing && (
        <div className="pointer-events-none absolute inset-x-0 bottom-20 z-10 bg-gradient-to-t from-black/80 to-transparent px-6 pb-6 pt-16">
          <p className="text-title font-bold text-white">{party.source.title}</p>
          <p className="mt-1 text-label text-white/65">Reprodução nativa · libmpv</p>
        </div>
      )}
      {!error && !starting && (
        <div className="player-chrome player-scrim absolute inset-x-0 bottom-0 z-30">
          <PlayerControlsBar
            playing={party.playing}
            onTogglePlay={togglePlay}
            currentTime={seeking ?? current}
            duration={duration}
            seek={{
              value: seeking ?? current,
              max: duration,
              disabled: !duration || !canSteer,
              label: 'Posição do vídeo',
              onPreview: setSeeking,
              onCommit: commitSeek,
            }}
            volume={{
              muted,
              value: volume / 100,
              gainMax: 1,
              label: 'Volume local',
              onToggleMute: () => setMuted((value) => !value),
              onChange: (value) => { setVolume(Math.round(value * 100)); setMuted(false); },
            }}
            fullscreen={{
              active: fullscreen,
              onToggle: () => {
                if (document.fullscreenElement) void document.exitFullscreen();
                else void wrapperRef.current?.requestFullscreen();
                setFullscreen(Boolean(!document.fullscreenElement));
              },
            }}
            extras={(
              <div className="relative">
                <button type="button" className="rounded-lg px-3 py-2 text-label text-white hover:bg-white/10" onClick={() => setSpeedOpen((open) => !open)}>
                  {party.playbackRate ?? 1}x
                </button>
                {speedOpen && (
                  <div className="absolute bottom-12 right-0 z-40 grid min-w-24 gap-1 rounded-xl border border-white/15 bg-[#17191f] p-2">
                    {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((rate) => (
                      <button key={rate} type="button" className="rounded px-3 py-2 text-left text-label text-white hover:bg-white/10" onClick={() => { setSpeedOpen(false); onControl(partyRef.current.playing, current, rate); }}>
                        {rate}x
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          />
        </div>
      )}
    </div>
  );
}
