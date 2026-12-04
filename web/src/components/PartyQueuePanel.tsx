import { useState } from 'react';
import type { PartyQueueItem, PartyState } from '../lib/party/partyTypes';
import { youtubeDisplayTitle } from '../lib/party/youtube';
import Button from './ui/Button';

interface PartyQueuePanelProps {
  party: PartyState;
  myPeerId: string;
  error?: string | null;
  onAddUrl: (url: string, position: 'next' | 'end') => void;
  onRemove: (itemId: string) => void;
  onMove: (itemId: string, toIndex: number) => void;
  onClear: () => void;
  onNext: () => void;
  onPlayNow: (itemId: string) => void;
  onClearError: () => void;
  onBrowseAddons: () => void;
}

function sourceLabel(item: PartyQueueItem): string {
  if (item.source.kind === 'youtube') return 'YouTube';
  if (item.source.kind === 'stream') return 'Vídeo / Addon';
  return 'Link';
}

export default function PartyQueuePanel({
  party,
  myPeerId,
  error,
  onAddUrl,
  onRemove,
  onMove,
  onClear,
  onNext,
  onPlayNow,
  onClearError,
  onBrowseAddons,
}: PartyQueuePanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [url, setUrl] = useState('');
  const queue = party.queue ?? [];
  const isHost = party.hostId === myPeerId || party.createdById === myPeerId;

  const addUrl = (position: 'next' | 'end') => {
    if (!url.trim()) return;
    onAddUrl(url.trim(), position);
    setUrl('');
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    addUrl('end');
  };

  return (
    <section className="shrink-0 border-t border-line bg-surface">
      <div className="flex items-center gap-2 px-3 py-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="flex min-w-0 flex-1 items-center gap-2 text-label font-semibold text-on-surface hover:text-primary"
        >
          <span>{expanded ? '▾' : '▸'}</span>
          <span>Fila da sala</span>
          <span className="rounded-full bg-surface-container-high px-2 py-0.5 text-caption tabular-nums">{queue.length}</span>
        </button>
        {isHost && queue.length > 0 && (
          <Button size="sm" variant="secondary" onClick={onNext}>Pular para próximo</Button>
        )}
        {isHost && queue.length > 0 && (
          <Button size="sm" variant="ghost" onClick={onClear}>Limpar</Button>
        )}
      </div>
      {error && <p role="alert" className="px-3 pb-2 text-caption text-red-300">{error}</p>}
      {expanded && (
        <div className="max-h-64 overflow-y-auto border-t border-line px-3 py-3">
          <div className="mb-2 flex justify-end">
            <Button size="sm" variant="secondary" onClick={onBrowseAddons}>Explorar addons</Button>
          </div>
          <form onSubmit={submit} className="flex flex-wrap gap-2">
            <input
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              onFocus={onClearError}
              placeholder="Cole um link do YouTube ou de vídeo"
              aria-label="Link para adicionar à fila"
              className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-surface-container px-3 text-label text-on-surface placeholder:text-subtle"
            />
            <Button type="button" size="sm" variant="secondary" disabled={!url.trim() || queue.length >= 50} onClick={() => addUrl('next')}>Tocar em seguida</Button>
            <Button type="submit" size="sm" variant="primary" disabled={!url.trim() || queue.length >= 50}>Adicionar ao final</Button>
          </form>
          {queue.length === 0 ? (
            <p className="py-5 text-center text-label text-on-surface-variant">A fila está vazia. Adicione um link para o próximo vídeo.</p>
          ) : (
            <ol className="mt-3 flex flex-col gap-1">
              {queue.map((item, index) => {
                const label = youtubeDisplayTitle(item.source.title, item.source.kind === 'youtube' ? item.source.videoId : undefined);
                return (
                <li key={item.id} className="flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-surface-container">
                  <span className="w-5 shrink-0 text-caption tabular-nums text-subtle">{index + 1}.</span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-label font-semibold text-on-surface" title={label}>{label}</p>
                    <p className="text-caption text-on-surface-variant">{sourceLabel(item)} · adicionado por {item.addedByName}</p>
                  </div>
                  {isHost && (
                    <div className="flex shrink-0 items-center gap-1">
                      <button type="button" aria-label={`Tocar agora: ${label}`} title="Tocar agora" onClick={() => onPlayNow(item.id)} className="rounded px-1.5 py-1 text-label text-primary hover:bg-surface-container-high">▶</button>
                      <button type="button" aria-label="Mover item para cima" disabled={index === 0} onClick={() => onMove(item.id, index - 1)} className="rounded px-1.5 py-1 text-label text-on-surface-variant hover:bg-surface-container-high disabled:opacity-30">↑</button>
                      <button type="button" aria-label="Mover item para baixo" disabled={index === queue.length - 1} onClick={() => onMove(item.id, index + 1)} className="rounded px-1.5 py-1 text-label text-on-surface-variant hover:bg-surface-container-high disabled:opacity-30">↓</button>
                      <button type="button" aria-label={`Remover ${label}`} onClick={() => onRemove(item.id)} className="rounded px-1.5 py-1 text-label text-red-300 hover:bg-red-950/40">×</button>
                    </div>
                  )}
                </li>
                );
              })}
            </ol>
          )}
          <p className="mt-2 text-caption text-subtle">
            Todos podem adicionar links. Só o anfitrião pode reorganizar ou remover itens. Vídeos e anúncios continuam sendo carregados diretamente de suas fontes.
          </p>
        </div>
      )}
    </section>
  );
}
