import { useLayoutEffect, useState, type ReactNode } from 'react';
import { splitWatchTitle } from '../lib/party/titleShape';
import type { PartyState } from '../lib/party/partyTypes';
import { PartyEnteringLabel } from './PartyEnteringLabel';
import { usePartySessionUi } from './PartySessionUi';
import Icon from './ui/Icon';

const DETAIL_AFTER_MS = 10_000;
/** A busca do vídeo e o player nativo são componentes diferentes: a troca entre eles não zera a espera. */
const HANDOVER_MS = 2_000;
let lastScene: { key: string; since: number; leftAt: number } | null = null;

/**
 * Cena única de carregamento do filme: fundo sem escurecer, logo no centro e
 * loader no canto de baixo à esquerda, com o texto ao lado só quando demora.
 */
export function PartyOpeningScene({ party, serverNow, cinema, detail, urgent = false, children }: {
  party: PartyState;
  serverNow: () => number;
  cinema?: { background?: string; logo?: string };
  detail: string;
  /** Aviso que não espera os 10 s (ex.: download parado). */
  urgent?: boolean;
  children?: ReactNode;
}) {
  const ui = usePartySessionUi();
  const key = `${party.partyId}:${party.currentQueueItemId ?? ''}:${party.source.title}`;
  const [slow, setSlow] = useState(false);
  useLayoutEffect(() => {
    const now = Date.now();
    const since = lastScene?.key === key && now - lastScene.leftAt < HANDOVER_MS ? lastScene.since : now;
    const left = since + DETAIL_AFTER_MS - now;
    setSlow(left <= 0);
    const timer = left > 0 ? window.setTimeout(() => setSlow(true), left) : undefined;
    return () => {
      window.clearTimeout(timer);
      lastScene = { key, since, leftAt: Date.now() };
    };
  }, [key]);

  return (
    // Opaca: o quadro parado de antes de alinhar não pode aparecer.
    <div data-party-entering className="party-center absolute inset-0 z-10 flex items-center justify-center bg-black px-8 text-center text-white">
      {cinema?.background && <img src={cinema.background} alt="" referrerPolicy="no-referrer" className="pointer-events-none absolute inset-0 h-full w-full object-cover" />}
      <div className="relative z-[1] flex flex-col items-center">
        {cinema?.logo
          ? <img src={cinema.logo} alt="" referrerPolicy="no-referrer" className="max-h-40 max-w-md object-contain" />
          : <p className="max-w-xl text-hero font-bold">{ui?.heading.main ?? splitWatchTitle(party.source.title).title}</p>}
        {children}
        <PartyEnteringLabel party={party} serverNow={serverNow} className="mt-4" />
      </div>
      <div role="status" aria-label={detail} className="absolute bottom-6 left-6 z-[1] flex items-center gap-3">
        <Icon name="progress_activity" size={28} className="shrink-0 animate-spin" />
        {(slow || urgent) && <p className={`text-left text-label ${urgent ? 'text-amber-200' : 'text-white/70'}`}>{detail}</p>}
      </div>
    </div>
  );
}
