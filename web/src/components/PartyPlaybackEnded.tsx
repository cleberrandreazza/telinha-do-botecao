import { useCallback, useEffect, useRef, useState } from 'react';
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

/** Escolha no fim do vídeo: recomeçar do zero ou passar para o próximo da fila. */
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
  return (
    <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-black/75 px-6 text-center">
      <p className="text-title font-bold text-white">O vídeo acabou</p>
      {(canReplay || canNext) ? (
        <div className="flex flex-wrap items-center justify-center gap-3">
          {canReplay && (
            <Button variant="primary" size="lg" icon="replay" onClick={onReplay}>Tocar de novo</Button>
          )}
          {canNext && onNext && (
            <Button variant="secondary" size="lg" icon="skip_next" onClick={onNext}>Próximo</Button>
          )}
        </div>
      ) : (
        <p className="text-label text-white/75">Esperando quem controla a sessão.</p>
      )}
    </div>
  );
}
