import { useCallback, useEffect, useRef, useState } from 'react';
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
  const canSelect = Boolean(ui?.canEditQueue && !next);
  const acts = canReplay || (canNext && Boolean(onNext)) || canSelect;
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
      {acts ? (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          {canNext && onNext && <Button variant="primary" icon="play_arrow" onClick={onNext}>Tocar o próximo</Button>}
          {canSelect && <Button variant="primary" icon="add" onClick={ui?.selectContent}>Selecionar conteúdo</Button>}
          {canReplay && <Button variant="secondary" icon="replay" onClick={onReplay}>Ver de novo</Button>}
        </div>
      ) : (
        <p className="mt-3 text-label text-white/75">Esperando quem conduz a sessão escolher.</p>
      )}
    </div>
  );
}
