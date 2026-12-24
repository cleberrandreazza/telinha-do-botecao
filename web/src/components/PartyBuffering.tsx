import { useEffect, useState } from 'react';
import { localStatusCopy } from '../lib/party/localStatus';
import { partyLocalStatus } from '../lib/party/partyLocal';
import Icon from './ui/Icon';

/** Parada curta não merece aviso: piscaria a cada salto dentro do que já foi baixado. */
const SHOW_AFTER_MS = 500;

/** Aviso de que o filme parou para carregar (salto ou rede lenta). Em torrent, diz de quantos peers e a que velocidade. */
export function PartyBuffering({ src, title = 'Carregando este trecho…' }: { src: string; title?: string }) {
  const [visible, setVisible] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  useEffect(() => {
    const startedAt = Date.now();
    let stopped = false;
    const poll = async () => {
      const copy = localStatusCopy(await partyLocalStatus(src), Date.now() - startedAt);
      if (!stopped) setLine(copy?.line ?? null);
    };
    const show = window.setTimeout(() => setVisible(true), SHOW_AFTER_MS);
    void poll();
    const timer = window.setInterval(() => void poll(), 1_000);
    return () => {
      stopped = true;
      window.clearTimeout(show);
      window.clearInterval(timer);
    };
  }, [src]);
  if (!visible) return null;
  return (
    <div role="status" className="flex max-w-md flex-col items-center gap-2 rounded-xl bg-black/70 px-6 py-4 text-center text-white">
      <Icon name="progress_activity" size={36} className="animate-spin" />
      <p className="text-body font-medium">{title}</p>
      {line && <p className="text-label text-white/70">{line}</p>}
    </div>
  );
}
