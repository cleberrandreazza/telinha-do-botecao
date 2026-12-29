import { useCallback, useEffect, useRef, useState } from 'react';
import { NEXT_IN_QUEUE_MS, nextCountdownKey, secondsUntilNext } from '../lib/party/nextCountdown';
import { watchHeading } from '../lib/party/partySessionView';
import { usePartySessionUi } from './PartySessionUi';
import Button from './ui/Button';

/** O vídeo chegou ao fim neste player, até a sala começar de novo ou trocar a fonte. */
export function usePlaybackFinished(party: { seq: number; playing: boolean; position: number; ended?: boolean }) {
  const [local, setLocal] = useState(false);
  const localRef = useRef(false);
  const replayingRef = useRef(false);
  const seqRef = useRef(party.seq);
  const mark = useCallback(() => {
    localRef.current = true;
    setLocal(true);
  }, []);
  const beginReplay = useCallback(() => {
    replayingRef.current = true;
    localRef.current = false;
    setLocal(false);
  }, []);
  useEffect(() => {
    if (party.playing) replayingRef.current = false;
  }, [party.playing, party.seq]);
  useEffect(() => {
    if (seqRef.current === party.seq) return;
    seqRef.current = party.seq;
    if (party.playing || party.position < 1) {
      localRef.current = false;
      setLocal(false);
    }
  }, [party.seq, party.playing, party.position]);
  return {
    showing: !party.playing && !replayingRef.current && (party.ended === true || local),
    mark,
    beginReplay,
    localRef,
    replayingRef,
  };
}

/** Segundos até o próximo da fila começar sozinho, ou nulo quando não há contagem. */
function useNextCountdown(key: string | null, onDone: () => void): number | null {
  const [left, setLeft] = useState<{ key: string; seconds: number } | null>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  useEffect(() => {
    if (!key) return;
    const deadline = Date.now() + NEXT_IN_QUEUE_MS;
    // Pela hora, e não contando voltas: janela em segundo plano atrasa os timers.
    const tick = () => {
      const seconds = secondsUntilNext(deadline, Date.now());
      setLeft({ key, seconds });
      // Em zero, repete a cada volta até a tela trocar: o servidor só aceita o primeiro.
      if (seconds === 0) onDoneRef.current();
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [key]);
  if (!key) return null;
  return left?.key === key ? left.seconds : secondsUntilNext(NEXT_IN_QUEUE_MS, 0);
}

/** Fim do vídeo: o próximo da fila em destaque, ou a escolha do que ver agora. */
export default function PartyPlaybackEnded({
  canReplay,
  canNext,
  onReplay,
  onNext,
}: {
  canReplay: boolean;
  canNext: boolean;
  onReplay: () => void;
  onNext?: () => void;
}) {
  const ui = usePartySessionUi();
  const next = ui?.queue[0];
  const heading = next ? watchHeading(next.source.title) : null;
  const endedSeq = ui?.endedSeq ?? null;
  // No clique e na contagem vai a sequência deste fim: se outra pessoa já avançou, o servidor recusa.
  const playNext = () => {
    if (ui && endedSeq !== null) ui.playNextAfter(endedSeq);
    else onNext?.();
  };
  // Quem só assiste também vê a contagem: o avanço automático no zero pode partir de qualquer um.
  const seconds = useNextCountdown(
    nextCountdownKey({ hasNext: Boolean(next), endedSeq, nextId: next?.id }),
    playNext,
  );
  const canSelect = Boolean(ui?.canEditQueue && !next);
  const acts = canReplay || (canNext && Boolean(onNext)) || canSelect;
  const showTimer = Boolean(next) && seconds !== null;
  const timerInButton = Boolean(next) && seconds !== null && canNext && Boolean(onNext);
  return (
    <div className="party-center absolute inset-0 z-20 flex flex-col items-center justify-center bg-black/75 px-6 text-center text-white">
      <p className="text-hero font-bold">Fim do vídeo</p>
      {heading ? (
        <div className="mt-5 max-w-md rounded-xl bg-surface/85 px-4 py-3">
          <p className="text-caption text-subtle">A seguir</p>
          <p className="line-clamp-2 break-words text-callout font-semibold">{heading.episode || heading.main}</p>
        </div>
      ) : (
        <p className="mt-3 text-body text-white/75">{canSelect ? 'A fila está vazia. Escolha o que a sala vai ver agora.' : 'A fila está vazia.'}</p>
      )}
      {acts || showTimer ? (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          {canNext && onNext && (
            <Button variant="primary" icon="play_arrow" aria-label="Tocar o próximo" onClick={playNext}>
              Tocar o próximo
              {timerInButton && <span className="min-w-4 text-center tabular-nums">{seconds}</span>}
            </Button>
          )}
          {showTimer && !timerInButton && (
            <p role="timer" className="flex h-10 items-center gap-1.5 rounded-lg bg-surface/85 px-4 text-label font-semibold text-on-surface">
              Próximo em <span className="min-w-4 text-center tabular-nums">{seconds}</span> s
            </p>
          )}
          {canSelect && <Button variant="primary" icon="add" onClick={ui?.selectContent}>Selecionar conteúdo</Button>}
          {canReplay && <Button variant="secondary" icon="replay" onClick={onReplay}>Ver de novo</Button>}
        </div>
      ) : (
        <p className="mt-3 text-label text-white/75">{next ? 'Esperando o próximo começar.' : 'Esperando quem conduz a sessão escolher.'}</p>
      )}
    </div>
  );
}
